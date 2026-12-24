/*
 * Version control panel of the file browser (/admin/files, client/components/files/GitPanel.js) for git and
 * mercurial: the work is done by the adapters in api/util/vcs/ (same functions for both systems).
 * Only for spaces whose root is a repository (see getSpaces in ./files.mjs), admins only.
 * Commands run without shell, paths are checked with resolvePath and passed as literal paths,
 * the commit message goes through stdin.
 */
import path from 'path'
import {promises as fs} from 'fs'
import {getVcs} from '../util/vcs/index.mjs'
import {splitDiff, compactDiff} from '../util/vcs/compactDiff.mjs'
import {gitAuth, credentialInfo, setCredential} from '../util/vcs/credentials.mjs'
import {checkFileAccess, getSpaces, resolvePath, isBinary, MAX_EDIT_SIZE} from './files.mjs'

const MAX_MESSAGE_LENGTH = 10000
const MAX_GRAPH = 500
// diff for the ai commit message: a longer one takes noticeably longer (local models) without a better message
const MAX_DIFF_TEXT = 12000
const MAX_NEW_FILES = 100

const HASH_REGEX = /^[0-9a-f]{40}([0-9a-f]{24})?$/
// commit of the history (full or abbreviated hash), optionally its first parent (^)
const REF_REGEX = /^([0-9a-f]{7,64}\^?|HEAD)$/

// root and adapter of the repository of a space
const repository = async (space) => {
    const found = (await getSpaces()).find(s => s.value === space)
    if (!found || !found.vcs) {
        throw new Error('Not a repository')
    }
    return {root: found.root, vcs: getVcs(found.vcs)}
}

// stored access token of the remote (git only), passed to fetch / push / pull
const remoteAuth = (db, context, root, vcs) => vcs.type === 'git' ? gitAuth(db, context, root) : undefined

const gitRepository = async (space) => {
    const result = await repository(space)
    if (result.vcs.type !== 'git') {
        throw new Error('Only for git repositories')
    }
    return result
}

// path relative to the repository, with "/" -> error if it leaves the space
const repoPath = (root, rel) => {
    const {abs} = resolvePath(root, rel)
    const result = path.relative(root, abs).split(path.sep).join('/')
    if (!result) {
        throw new Error('Invalid path')
    }
    return result
}

const checkRef = (ref) => {
    if (!REF_REGEX.test(ref || '')) {
        throw new Error('Invalid commit')
    }
    return ref
}

// first bytes of a file, enough for the shortened diff
const readStart = async (abs) => {
    const handle = await fs.open(abs, 'r')
    try {
        const {buffer, bytesRead} = await handle.read(Buffer.alloc(MAX_DIFF_TEXT), 0, MAX_DIFF_TEXT, 0)
        return buffer.subarray(0, bytesRead)
    } finally {
        await handle.close()
    }
}

// diff of the selected files (base of the ai commit message), new files with their content, shortened
const diffText = async (root, vcs, paths) => {
    const status = await vcs.status(root)
    const byPath = new Map(status.files.map(f => [f.path.replace(/\/$/, ''), f]))
    // a new folder: all files in it count as new
    const files = await vcs.expandFolders(root, paths)
    const isNew = (f) => {
        const entry = byPath.get(f)
        if (entry) return entry.index === '?'
        return [...byPath.keys()].some(k => byPath.get(k).index === '?' && f.indexOf(k + '/') === 0)
    }
    const [text, added] = await Promise.all([
        vcs.diff(root, files.filter(f => byPath.has(f) && !isNew(f)), status.initial),
        Promise.all(files.filter(isNew).slice(0, MAX_NEW_FILES).map(async f => {
            const start = await readStart(path.join(root, f)).catch(() => Buffer.alloc(0))
            return `diff b/${f} (new file)\n` + (isBinary(start) ? '(binary)' : start.toString('utf8').replace(/^/gm, '+'))
        }))
    ])
    return compactDiff([...splitDiff(text), ...added], MAX_DIFF_TEXT)
}

// copies of the files before a discard (only files on disk: a missing file has nothing to keep)
const backupFiles = async (root, vcs, files) => {
    const stats = await Promise.all(files.map(f => fs.lstat(path.join(root, f)).catch(() => null)))
    const existing = files.filter((f, i) => stats[i] && stats[i].isFile())
    const hashes = await vcs.backup(root, existing)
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

export const gitResolver = (db) => ({
    Query: {
        gitStatus: async ({space, fetch}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            const auth = fetch ? await remoteAuth(db, context, root, vcs) : undefined
            return {...await vcs.status(root, {fetch: !!fetch, auth}), vcs: vcs.type}
        },
        // access token of the https remote: only whether one is stored (and a mask), never the token
        gitCredential: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {root} = await gitRepository(space)
            return credentialInfo(db, context, root)
        },
        // content of the file in HEAD or a commit (base of the diff in the editor / history)
        gitFileBase: async ({space, path: rel, ref}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            const file = repoPath(root, rel)
            let buffer
            try {
                buffer = await vcs.fileAt(root, ref ? checkRef(ref) : 'HEAD', file)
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
        // commits for the history graph (one branch or all), see api/util/vcs/*.mjs graph
        gitGraph: async ({space, branch, limit, skip}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            if (branch && (/[\r\n\0]/.test(branch) || branch[0] === '-')) {
                throw new Error('Invalid branch name')
            }
            const n = Math.min(Math.max(parseInt(limit) || 100, 1), MAX_GRAPH)
            return {...await vcs.graph(root, {branch: branch || null, limit: n, skip: Math.max(parseInt(skip) || 0, 0)}), vcs: vcs.type}
        },
        // last commit message (amend); commits: see gitGraph
        gitLog: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            return {commits: [], headMessage: await vcs.headMessage(root)}
        },
        // changed files of a commit (against its first parent)
        gitCommitFiles: async ({space, hash}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            return vcs.commitFiles(root, checkRef(hash))
        },
        gitBranches: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            return vcs.branches(root)
        },
        gitDiffText: async ({space, paths}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            if (!paths || !paths.length) return ''
            return diffText(root, vcs, [...new Set(paths.map(p => repoPath(root, p)))])
        }
    },
    Mutation: {
        gitCommit: async ({space, paths, message, push: doPush, amend}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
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
            const commit = await vcs.commit(root, {files, message, amend: !!amend})

            const result = {commit, pushed: false, pushError: null}
            if (doPush) {
                // the commit is done even if the push fails -> error as part of the result
                try {
                    await vcs.push(root, await remoteAuth(db, context, root, vcs))
                    result.pushed = true
                } catch (e) {
                    result.pushError = e.message
                }
            }
            return result
        },
        /*
         * resets files to the last commit. Files that are not in it (new) are deleted. Every file gets a copy
         * first (gitRestoreBackup). A rename needs both paths (old one restored, new one deleted).
         */
        gitDiscard: async ({space, paths}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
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
            const files = await vcs.expandFolders(root, given)
            if (!files.length) {
                return {restored: [], removed: [], backup: []}
            }
            // nothing is discarded without a copy to undo it (also new files that were never committed)
            const backup = await backupFiles(root, vcs, files)
            const {restored, removed} = await vcs.discard(root, files)

            // new files: deleted from disk (never a folder)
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
            return {restored, removed, backup}
        },
        // undo of gitDiscard: writes the copies back (a file without copy did not exist -> deleted again)
        gitRestoreBackup: async ({space, files}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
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
                        const content = await vcs.readBackup(root, hash)
                        await fs.mkdir(path.dirname(abs), {recursive: true})
                        await fs.writeFile(abs, content)
                        if (mode) {
                            await fs.chmod(abs, parseInt(mode, 8) & 0o777)
                        }
                    }
                    restored.push(file)
                } catch (e) {
                    // e.g. the copy was removed meanwhile (git gc / older than two weeks)
                    failed.push(file)
                }
            }
            return {restored, failed}
        },
        // switches to an existing branch or creates a new one; local changes are kept
        gitCheckout: async ({space, branch, create}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            branch = (branch || '').trim()
            if (!branch || branch[0] === '-' || /[\r\n\0]/.test(branch)) {
                throw new Error('Invalid branch name')
            }
            return {status: 'ok', output: await vcs.checkout(root, branch, !!create)}
        },
        // adds a pattern ("/file", "/folder/", "*.ext") to the ignore file of the repository, if it is not there yet
        gitIgnore: async ({space, pattern}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            pattern = (pattern || '').trim()
            if (!pattern || /[\r\n]/.test(pattern) || pattern.length > 500) {
                throw new Error('Invalid pattern')
            }
            const line = vcs.ignore.line(pattern)
            const file = path.join(root, vcs.ignore.file)
            const current = await fs.readFile(file, 'utf8').catch(() => '')
            if (current.split(/\r?\n/).some(l => l.trim() === line)) {
                return {status: 'exists', output: line}
            }
            await fs.appendFile(file, (current && !current.endsWith('\n') ? '\n' : '') + line + '\n')
            return {status: 'ok', output: line}
        },
        gitPush: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            return {status: 'ok', output: await vcs.push(root, await remoteAuth(db, context, root, vcs))}
        },
        gitPull: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await repository(space)
            return {status: 'ok', output: await vcs.pull(root, await remoteAuth(db, context, root, vcs))}
        },
        // a pushed commit was amended: the local commits are put on top of it (git only)
        gitRepairAmended: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {root, vcs} = await gitRepository(space)
            return {status: 'ok', output: await vcs.repairAmended(root)}
        },
        // stores the token for the host of the remote (empty token: removes it)
        gitSetCredential: async ({space, username, token}, {context}) => {
            await checkFileAccess(db, context)
            const {root} = await gitRepository(space)
            return setCredential(db, context, root, {username, token})
        }
    }
})
