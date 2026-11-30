/*
 * Git panel of the file browser (/admin/files, client/components/files/GitPanel.js).
 * Only for spaces whose root is a git repository (see getSpaces in ./files.mjs), admins only.
 * git runs without a shell (api/util/git.mjs); paths are checked with resolvePath and passed as
 * literal pathspecs after "--", the commit message goes through stdin.
 */
import path from 'path'
import {promises as fs} from 'fs'
import {runGit, git, COMMIT_FORMAT, parseCommits} from '../util/git.mjs'
import {checkFileAccess, getSpaces, resolvePath, isBinary, MAX_EDIT_SIZE} from './files.mjs'

const MAX_STATUS_FILES = 2000
const MAX_MESSAGE_LENGTH = 10000
const FETCH_TIMEOUT = 30000
const REMOTE_TIMEOUT = 120000

const gitRoot = async (space) => {
    const found = (await getSpaces()).find(s => s.value === space)
    if (!found || !found.git) {
        throw new Error('Not a git repository')
    }
    return found.root
}

// path relative to the repository, with "/" (git) -> error if it leaves the space
const repoPath = (root, rel) => {
    const {abs} = resolvePath(root, rel)
    const result = path.relative(root, abs).split(path.sep).join('/')
    if (!result) {
        throw new Error('Invalid path')
    }
    return result
}

// "## main...origin/main [ahead 1, behind 2]"
const parseBranch = (line) => {
    const result = {ahead: 0, behind: 0}
    let head = line.substring(3)
    const counts = head.match(/ \[(.*)\]$/)
    if (counts) {
        const ahead = counts[1].match(/ahead (\d+)/), behind = counts[1].match(/behind (\d+)/)
        result.ahead = ahead ? parseInt(ahead[1]) : 0
        result.behind = behind ? parseInt(behind[1]) : 0
        head = head.substring(0, counts.index)
    }
    if (head.startsWith('No commits yet on ') || head.startsWith('Initial commit on ')) {
        result.initial = true
        result.branch = head.substring(head.lastIndexOf(' ') + 1)
    } else if (head.startsWith('HEAD (no branch)')) {
        result.detached = true
    } else {
        const [branch, upstream] = head.split('...')
        result.branch = branch
        result.upstream = upstream || null
    }
    return result
}

const readStatus = async (root) => {
    // normal: a folder that only contains new files is one entry ("logs/") instead of every file in it
    // (much faster with many untracked files, e.g. logs or caches)
    const out = (await runGit(root, ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=normal'])).toString('utf8')
    const parts = out.split('\0')
    const result = parts[0].startsWith('## ') ? parseBranch(parts[0]) : {}
    const files = []
    for (let i = 1; i < parts.length; i++) {
        const part = parts[i]
        if (part.length < 4) continue
        const file = {index: part[0], worktree: part[1], path: part.substring(3)}
        // rename / copy: the next entry is the old path
        if (file.index === 'R' || file.index === 'C') {
            file.origPath = parts[++i]
        }
        if (files.length >= MAX_STATUS_FILES) {
            result.truncated = true
            break
        }
        files.push(file)
    }
    result.files = files
    return result
}

const HASH_REGEX = /^[0-9a-f]{40}([0-9a-f]{24})?$/
// commit of the history (full or abbreviated hash), optionally its first parent (^)
const REF_REGEX = /^([0-9a-f]{7,64}\^?|HEAD)$/
const MAX_LOG = 200
const MAX_DIFF_TEXT = 40000
const MAX_UNTRACKED_LINES = 200

const checkRef = (ref) => {
    if (!REF_REGEX.test(ref || '')) {
        throw new Error('Invalid commit')
    }
    return ref
}

// diff of the selected files (base of the ai commit message), shortened
/*
 * folders -> the changed files in them (modified / deleted against HEAD and new, not ignored files).
 * Folders appear as "dir/" in the status (new folder) or can be passed as path; files stay as they are.
 */
const expandFolders = async (root, paths) => {
    const result = []
    for (const p of paths) {
        const stat = await fs.lstat(path.join(root, p)).catch(() => null)
        if (!stat || !stat.isDirectory()) {
            result.push(p)
            continue
        }
        const [changed, untracked] = await Promise.all([
            runGit(root, ['--literal-pathspecs', 'diff', '--name-only', '-z', 'HEAD', '--', p]).then(b => b.toString('utf8'), () => ''),
            runGit(root, ['--literal-pathspecs', 'ls-files', '-z', '--others', '--exclude-standard', '--', p]).then(b => b.toString('utf8'), () => '')
        ])
        result.push(...(changed + '\0' + untracked).split('\0').filter(f => f))
    }
    return [...new Set(result)]
}

const diffText = async (root, paths) => {
    const status = await readStatus(root)
    const byPath = new Map(status.files.map(f => [f.path.replace(/\/$/, ''), f]))
    // a new folder: all files in it count as new
    const files = await expandFolders(root, paths)
    const isNew = (f) => {
        const entry = byPath.get(f)
        if (entry) return entry.index === '?'
        return [...byPath.keys()].some(k => byPath.get(k).index === '?' && f.indexOf(k + '/') === 0)
    }
    const tracked = files.filter(f => byPath.has(f) && !isNew(f))
    const untracked = files.filter(f => isNew(f))
    let text = ''
    if (tracked.length) {
        const base = status.initial ? ['diff', '--cached'] : ['diff', 'HEAD']
        text += await git(root, ['--literal-pathspecs', ...base, '--no-color', '-M', '--', ...tracked], {timeout: 20000})
    }
    for (const f of untracked) {
        if (text.length > MAX_DIFF_TEXT) break
        const content = await fs.readFile(path.join(root, f), 'utf8').catch(() => '')
        const lines = content.split('\n')
        text += `\n--- /dev/null\n+++ b/${f} (new file)\n` + lines.slice(0, MAX_UNTRACKED_LINES).map(l => '+' + l).join('\n') +
            (lines.length > MAX_UNTRACKED_LINES ? `\n+... (${lines.length - MAX_UNTRACKED_LINES} more lines)` : '')
    }
    return text.length > MAX_DIFF_TEXT ? text.substring(0, MAX_DIFF_TEXT) + '\n... (diff shortened)' : text
}

/*
 * writes the current content of the files into the object database (git hash-object -w, no filters:
 * the exact bytes). No commit, no stash, nothing visible: unreferenced objects are removed by git gc.
 */
const backupFiles = async (root, files) => {
    const stats = await Promise.all(files.map(f => fs.lstat(path.join(root, f)).catch(() => null)))
    const existing = files.filter((f, i) => stats[i] && stats[i].isFile())
    const hashes = existing.length ?
        (await git(root, ['hash-object', '-w', '--no-filters', '--', ...existing])).split('\n') : []
    if (hashes.length !== existing.length) {
        throw new Error('Backup failed, nothing was discarded')
    }
    return files.map((f, i) => {
        const stat = stats[i]
        if (!stat || !stat.isFile()) {
            return {path: f, hash: null, mode: null}
        }
        return {path: f, hash: hashes[existing.indexOf(f)], mode: (stat.mode & 0o777).toString(8)}
    })
}

const push = async (root) => {
    let hasUpstream = true
    await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => {
        hasUpstream = false
    })
    if (hasUpstream) {
        return git(root, ['push'], {timeout: REMOTE_TIMEOUT})
    }
    // first push of a new branch
    const remotes = (await git(root, ['remote'])).split('\n').filter(r => r)
    if (!remotes.length) {
        throw new Error('No remote configured')
    }
    const remote = remotes.indexOf('origin') >= 0 ? 'origin' : remotes[0]
    return git(root, ['push', '-u', remote, 'HEAD'], {timeout: REMOTE_TIMEOUT})
}

export const gitResolver = (db) => ({
    Query: {
        gitStatus: async ({space, fetch}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            let fetchError = null
            if (fetch) {
                await git(root, ['fetch', '--quiet'], {timeout: FETCH_TIMEOUT}).catch(e => {
                    fetchError = e.message
                })
            }
            return {...await readStatus(root), fetchError}
        },
        // content of the file in HEAD (base of the diff in the editor)
        gitFileBase: async ({space, path: rel, ref}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            const file = repoPath(root, rel)
            const commit = ref ? checkRef(ref) : 'HEAD'
            let buffer
            try {
                // "./": relative to the root, a path starting with ":" or "-" can not be misread
                buffer = await runGit(root, ['show', commit + ':./' + file])
            } catch (e) {
                // new file or no commit yet
                return {path: rel, exists: false, content: ''}
            }
            if (buffer.length > MAX_EDIT_SIZE) {
                return {path: rel, exists: true, tooLarge: true}
            }
            if (isBinary(buffer)) {
                return {path: rel, exists: true, binary: true}
            }
            return {path: rel, exists: true, content: buffer.toString('utf8')}
        },
        gitLog: async ({space, limit, skip}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            const n = Math.min(Math.max(parseInt(limit) || 50, 1), MAX_LOG)
            const args = ['log', `-n${n}`, `--skip=${Math.max(parseInt(skip) || 0, 0)}`, `--pretty=format:${COMMIT_FORMAT}`, 'HEAD']
            // no commit yet -> empty history
            const commits = parseCommits(await git(root, args).catch(() => ''))
            const headMessage = commits.length ? await git(root, ['log', '-1', '--pretty=format:%B', 'HEAD']) : ''
            return {commits, headMessage}
        },
        // changed files of a commit (against its first parent)
        gitCommitFiles: async ({space, hash}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            checkRef(hash)
            const parents = (await git(root, ['rev-list', '--parents', '-n', '1', hash])).split(' ').slice(1)
            const args = ['diff-tree', '--no-commit-id', '-r', '-M', '-z', '--name-status',
                ...(parents.length ? [parents[0], hash] : ['--root', hash])]
            const parts = (await runGit(root, args)).toString('utf8').split('\0').filter(p => p !== '')
            const files = []
            for (let i = 0; i < parts.length; i++) {
                const status = parts[i]
                if (/^[RC]/.test(status)) {
                    files.push({status: status[0], origPath: parts[i + 1], path: parts[i + 2]})
                    i += 2
                } else {
                    files.push({status: status[0], path: parts[i + 1]})
                    i += 1
                }
            }
            return files
        },
        gitBranches: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            const out = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%00%(upstream:short)%00%(HEAD)', 'refs/heads'])
            return out ? out.split('\n').map(line => {
                const [name, upstream, head] = line.split('\0')
                return {name, upstream: upstream || null, current: head === '*'}
            }) : []
        },
        gitDiffText: async ({space, paths}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            if (!paths || !paths.length) return ''
            return diffText(root, [...new Set(paths.map(p => repoPath(root, p)))])
        }
    },
    Mutation: {
        gitCommit: async ({space, paths, message, push: doPush, amend}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            message = (message || '').trim()
            if (!message) {
                throw new Error('Commit message is empty')
            }
            if (message.length > MAX_MESSAGE_LENGTH) {
                throw new Error('Commit message is too long')
            }
            if ((!paths || !paths.length) && !amend) {
                throw new Error('No files selected')
            }
            const files = [...new Set((paths || []).map(p => repoPath(root, p)))]

            // only the selected files are committed (--only), whatever else is staged stays staged.
            // add fails on paths that are neither on disk nor in the index (e.g. old path of a staged rename)
            const onDisk = await Promise.all(files.map(f => fs.lstat(path.join(root, f)).then(() => true, () => false)))
            const added = files.filter((f, i) => onDisk[i]), removed = files.filter((f, i) => !onDisk[i])
            if (added.length) {
                await git(root, ['--literal-pathspecs', 'add', '-A', '--', ...added])
            }
            if (removed.length) {
                await git(root, ['--literal-pathspecs', 'rm', '--cached', '--ignore-unmatch', '-q', '--', ...removed])
            }
            // amend without files: only the message of the last commit changes
            await git(root, ['--literal-pathspecs', 'commit', '-F', '-', ...(amend ? ['--amend'] : []), '--only',
                ...(files.length ? ['--', ...files] : [])], {input: message})
            const commit = parseCommits(await git(root, ['log', '-1', `--pretty=format:${COMMIT_FORMAT}`, 'HEAD']))[0]

            const result = {commit, pushed: false, pushError: null}
            if (doPush) {
                // the commit is done even if the push fails -> error as part of the result
                try {
                    await push(root)
                    result.pushed = true
                } catch (e) {
                    result.pushError = e.message
                }
            }
            return result
        },
        /*
         * resets files to HEAD (index and working tree). Files that are not in HEAD (new / untracked)
         * are removed from the index and deleted. A rename needs both paths (old one restored, new one deleted).
         */
        gitDiscard: async ({space, paths}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            if (!paths || !paths.length) {
                throw new Error('No files selected')
            }
            // folders: every changed / new file in it (each one gets a copy, ignored files stay)
            const folders = new Set()
            const given = [...new Set(paths.map(p => repoPath(root, p)))]
            await Promise.all(given.map(async p => {
                const stat = await fs.lstat(path.join(root, p)).catch(() => null)
                if (stat && stat.isDirectory()) folders.add(p)
            }))
            const files = await expandFolders(root, given)
            if (!files.length) {
                return {restored: [], removed: [], backup: []}
            }
            // nothing is discarded without a copy to undo it (also new files that were never committed)
            const backup = await backupFiles(root, files)
            const inHead = await Promise.all(files.map(f => runGit(root, ['cat-file', '-e', 'HEAD:./' + f]).then(() => true, () => false)))
            const restored = files.filter((f, i) => inHead[i]), removed = files.filter((f, i) => !inHead[i])

            if (restored.length) {
                await git(root, ['--literal-pathspecs', 'checkout', 'HEAD', '--', ...restored])
            }
            if (removed.length) {
                // -f: the staged content differs from HEAD (it is not in HEAD at all), only the index entry is removed
                await git(root, ['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', ...removed])
                // only files: a path is never a directory here (git lists files), but be sure not to remove a folder
                await Promise.all(removed.map(async f => {
                    const abs = path.join(root, f)
                    const stat = await fs.lstat(abs).catch(() => null)
                    if (stat && !stat.isDirectory()) {
                        await fs.unlink(abs)
                    }
                }))
                // folders that are empty now are removed too (deepest first; rmdir fails if something is left)
                const dirs = new Set()
                removed.forEach(f => {
                    let d = path.dirname(f)
                    while (d && d !== '.' && [...folders].some(folder => d === folder || d.indexOf(folder + '/') === 0)) {
                        dirs.add(d)
                        d = path.dirname(d)
                    }
                })
                for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
                    await fs.rmdir(path.join(root, d)).catch(() => {})
                }
            }
            return {restored, removed, backup}
        },
        // undo of gitDiscard: writes the copies back (a file without copy did not exist -> deleted again)
        gitRestoreBackup: async ({space, files}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            if (!files || !files.length) {
                throw new Error('No files')
            }
            const checked = files.map(f => {
                if (f.hash && !HASH_REGEX.test(f.hash)) {
                    throw new Error('Invalid hash')
                }
                return {...f, file: repoPath(root, f.path)}
            })
            const restored = [], failed = []
            for (const {file, hash, mode} of checked) {
                const abs = path.join(root, file)
                try {
                    const stat = await fs.lstat(abs).catch(() => null)
                    if (stat && !stat.isFile()) {
                        throw new Error('Not a file')
                    }
                    if (!hash) {
                        if (stat) await fs.unlink(abs)
                    } else {
                        const content = await runGit(root, ['cat-file', 'blob', hash])
                        await fs.mkdir(path.dirname(abs), {recursive: true})
                        await fs.writeFile(abs, content)
                        if (mode) {
                            await fs.chmod(abs, parseInt(mode, 8) & 0o777)
                        }
                    }
                    restored.push(file)
                } catch (e) {
                    // e.g. the copy was removed by git gc
                    failed.push(file)
                }
            }
            return {restored, failed}
        },
        // switches to an existing branch or creates a new one (from HEAD); local changes are kept by git
        gitCheckout: async ({space, branch, create}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            branch = (branch || '').trim()
            if (!branch || branch[0] === '-') {
                throw new Error('Invalid branch name')
            }
            await git(root, ['check-ref-format', '--branch', branch]).catch(() => {
                throw new Error('Invalid branch name')
            })
            const output = await git(root, create ? ['checkout', '-b', branch] : ['checkout', branch, '--'])
            return {status: 'ok', output}
        },
        // adds a line to the .gitignore of the repository (e.g. a file or "folder/"), if it is not there yet
        gitIgnore: async ({space, pattern}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            pattern = (pattern || '').trim()
            if (!pattern || /[\r\n]/.test(pattern) || pattern.length > 500) {
                throw new Error('Invalid pattern')
            }
            const file = path.join(root, '.gitignore')
            const current = await fs.readFile(file, 'utf8').catch(() => '')
            if (current.split(/\r?\n/).some(line => line.trim() === pattern)) {
                return {status: 'exists', output: pattern}
            }
            await fs.appendFile(file, (current && !current.endsWith('\n') ? '\n' : '') + pattern + '\n')
            return {status: 'ok', output: pattern}
        },
        gitPush: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            return {status: 'ok', output: await push(root)}
        },
        gitPull: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const root = await gitRoot(space)
            // never creates a merge commit; diverged branches have to be solved in a terminal
            return {status: 'ok', output: await git(root, ['pull', '--ff-only'], {timeout: REMOTE_TIMEOUT})}
        }
    }
})
