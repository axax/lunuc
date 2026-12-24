/*
 * Git adapter of the version control layer (api/util/vcs/index.mjs). Paths are relative to the repository
 * root with "/" and checked by the caller (api/resolver/git.mjs); they are passed as literal pathspecs after "--".
 */
import path from 'path'
import {promises as fs} from 'fs'
import {runGit, git, COMMIT_FORMAT, parseCommits} from '../git.mjs'

const MAX_STATUS_FILES = 2000
const FETCH_TIMEOUT = 30000
const REMOTE_TIMEOUT = 120000
const SEP = '\x1f'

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
    // all: every new file is listed on its own (also inside new folders), so it can be opened / diffed;
    // ignored files stay hidden and MAX_STATUS_FILES limits huge new folders
    const out = (await runGit(root, ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all'])).toString('utf8')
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

/*
 * auth: {config, env, secrets} of a stored token (./credentials.mjs), only for the commands that talk to the
 * remote (fetch, push, pull)
 */
const status = async (root, {fetch, auth} = {}) => {
    let fetchError = null
    if (fetch) {
        await git(root, ['fetch', '--quiet'], {timeout: FETCH_TIMEOUT, ...auth}).catch(e => {
            fetchError = e.message
        })
    }
    return {...await readStatus(root), fetchError}
}

// ref: 'HEAD', a hash or "hash^" (first parent)
const fileAt = (root, ref, file) => runGit(root, ['show', ref + ':./' + file])

const headMessage = (root) => git(root, ['log', '-1', '--pretty=format:%B', 'HEAD']).catch(() => '')

// changed files of a commit (against its first parent)
const commitFiles = async (root, hash) => {
    const parents = (await git(root, ['rev-list', '--parents', '-n', '1', hash])).split(' ').slice(1)
    const args = ['diff-tree', '--no-commit-id', '-r', '-M', '-z', '--name-status', ...(parents.length ? [parents[0], hash] : ['--root', hash])]
    const parts = (await runGit(root, args)).toString('utf8').split('\0').filter(p => p !== '')
    const files = []
    for (let i = 0; i < parts.length; i++) {
        const code = parts[i]
        if (/^[RC]/.test(code)) {
            files.push({status: code[0], origPath: parts[i + 1], path: parts[i + 2]})
            i += 2
        } else {
            files.push({status: code[0], path: parts[i + 1]})
            i += 1
        }
    }
    return files
}

// local branches (newest first) and remote branches
const branches = async (root) => {
    const out = await git(root, ['for-each-ref', '--sort=-committerdate',
        '--format=%(refname)%00%(refname:short)%00%(upstream:short)%00%(HEAD)%00%(objectname)', 'refs/heads', 'refs/remotes'])
    return out ? out.split('\n').map(line => {
        const [ref, name, upstream, head, hash] = line.split('\0')
        return {name, upstream: upstream || null, current: head === '*', remote: ref.startsWith('refs/remotes/'), head: hash}
    }).filter(b => !(b.remote && b.name.endsWith('/HEAD'))) : []
}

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

// diff of tracked files with one line of context (new files are added by the caller)
const diff = async (root, files, initial) => {
    if (!files.length) return ''
    const base = initial ? ['diff', '--cached'] : ['diff', 'HEAD']
    return git(root, ['--literal-pathspecs', ...base, '--no-color', '-M', '-U1', '--', ...files], {timeout: 20000})
}

// is the last commit part of the remote branch (as of the last fetch)? false without upstream
const isHeadPushed = (root) => git(root, ['merge-base', '--is-ancestor', 'HEAD', '@{u}']).then(() => true, () => false)

const commit = async (root, {files, message, amend}) => {
    // the amended commit would replace one that the remote keeps: the next pull conflicts with itself
    if (amend && await isHeadPushed(root)) {
        throw new Error('The last commit is pushed already and cannot be amended')
    }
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
    return parseCommits(await git(root, ['log', '-1', `--pretty=format:${COMMIT_FORMAT}`, 'HEAD']))[0]
}

/*
 * copies of the files before a discard: blobs in the object database (git hash-object -w, no filters).
 * No commit, no stash, nothing visible: unreferenced objects are removed by git gc after about two weeks.
 */
const backup = async (root, files) => {
    if (!files.length) return []
    return (await git(root, ['hash-object', '-w', '--no-filters', '--', ...files])).split('\n')
}
const readBackup = (root, hash) => runGit(root, ['cat-file', 'blob', hash])

// files in HEAD are reset (index + working tree), the others leave the index -> {restored, removed}
const discard = async (root, files) => {
    const inHead = await Promise.all(files.map(f => runGit(root, ['cat-file', '-e', 'HEAD:./' + f]).then(() => true, () => false)))
    const restored = files.filter((f, i) => inHead[i]), removed = files.filter((f, i) => !inHead[i])
    if (restored.length) {
        await git(root, ['--literal-pathspecs', 'checkout', 'HEAD', '--', ...restored])
    }
    if (removed.length) {
        // -f: the staged content differs from HEAD (it is not in HEAD at all), only the index entry is removed
        await git(root, ['--literal-pathspecs', 'rm', '--cached', '-f', '--ignore-unmatch', '-q', '--', ...removed])
    }
    return {restored, removed}
}

const checkout = async (root, branch, create) => {
    await git(root, ['check-ref-format', '--branch', branch]).catch(() => {
        throw new Error('Invalid branch name')
    })
    return git(root, create ? ['checkout', '-b', branch] : ['checkout', branch, '--'])
}

// pattern of the panel ("/file", "/folder/", "*.ext") -> line of .gitignore (the same syntax)
const ignore = {file: '.gitignore', line: (pattern) => pattern}

// is a rebase stopped (conflict)? -> .git/rebase-merge or .git/rebase-apply exists
const rebaseInProgress = async (root) => {
    for (const name of ['rebase-merge', 'rebase-apply']) {
        const p = await git(root, ['rev-parse', '--git-path', name]).catch(() => null)
        if (p && await fs.lstat(path.resolve(root, p)).then(() => true, () => false)) {
            return true
        }
    }
    return false
}

/*
 * A pushed commit was amended locally: the remote has the old version, the branch the new one, a rebase
 * applies the same changes twice. Only if this is certain:
 * - the pushed commit is the only one that is not local
 * - it was amended in this repository (reflog), so the local version is the newer one
 * - its replacement is part of the branch (same parent, amend keeps author and author date), no merges
 * -> {head, pushed, commits: [local commits, the replacement first]} or null
 */
const findAmended = async (root) => {
    const list = (range) => git(root, ['log', '--reverse', `--format=%H${SEP}%P${SEP}%T${SEP}%an${SEP}%ae${SEP}%ad`, '--date=raw', range])
        .then(out => out ? out.split('\n').map(line => {
            const [hash, parents, tree, name, email, date] = line.split(SEP)
            return {hash, parents, tree, name, email, date}
        }) : [])
    try {
        const [missing, commits, head] = await Promise.all([list('HEAD..@{u}'), list('@{u}..HEAD'), git(root, ['rev-parse', 'HEAD'])])
        if (missing.length !== 1 || !commits.length) return null
        const pushed = missing[0], first = commits[0]
        if (!pushed.parents || [pushed, ...commits].some(c => c.parents.includes(' ')) ||
            ['parents', 'name', 'email', 'date'].some(key => first[key] !== pushed[key])) return null
        // newest first: the entry before an amend is the commit it replaced
        const reflog = (await git(root, ['log', '-g', '-n1000', `--format=%H${SEP}%gs`, 'HEAD'])).split('\n').map(line => line.split(SEP))
        const amended = reflog.some(([, action], i) => action.startsWith('commit (amend)') && reflog[i + 1] && reflog[i + 1][0] === pushed.hash)
        return amended ? {head, pushed, commits} : null
    } catch (e) {
        // e.g. no upstream
        return null
    }
}

/*
 * puts the local commits on top of the pushed one (see findAmended). Every commit keeps its content, message
 * and author, only the parent changes: no conflicts, index and working tree are not touched.
 */
const repairAmended = async (root) => {
    const found = await findAmended(root)
    if (!found) {
        throw new Error('The last pushed commit was not amended, nothing was changed')
    }
    let parent = found.pushed.hash, tree = found.pushed.tree
    for (const c of found.commits) {
        // only the message was amended: nothing left to commit
        if (c === found.commits[0] && c.tree === tree) continue
        const message = await git(root, ['log', '-1', '--format=%B', c.hash])
        parent = await git(root, ['commit-tree', c.tree, '-p', parent], {
            input: message + '\n',
            env: {GIT_AUTHOR_NAME: c.name, GIT_AUTHOR_EMAIL: c.email, GIT_AUTHOR_DATE: c.date}
        })
    }
    // fails if HEAD has changed meanwhile; the old commit stays in the reflog
    await git(root, ['update-ref', '-m', 'repair amend: commits moved onto the pushed one', 'HEAD', parent, found.head])
    return git(root, ['log', '-1', '--format=%h %s', parent])
}

/*
 * fast-forward if possible, otherwise the local (not yet pushed) commits are rebased onto the remote branch
 * (no merge commit). Local changes are stashed and restored (--autostash).
 * On a conflict the rebase is aborted: the repository is exactly as before and the error says so.
 */
const pull = async (root, auth) => {
    try {
        return await git(root, ['pull', '--rebase', '--autostash'], {timeout: REMOTE_TIMEOUT, ...auth})
    } catch (e) {
        if (await rebaseInProgress(root)) {
            await git(root, ['rebase', '--abort']).catch(() => {})
            if (await findAmended(root)) {
                // the text is recognized by the panel (isGitAmendedError in client/components/files/util.js)
                throw new Error('Pull aborted: a pushed commit was amended locally. Nothing was changed.')
            }
            throw new Error('Pull aborted: your local commits conflict with the remote changes. ' +
                'Nothing was changed. Resolve it in a terminal (git pull --rebase).\n\n' + e.message)
        }
        throw e
    }
}

// the remote has commits that are not local (push rejected as non fast-forward)
const isBehindError = (message) => /non-fast-forward|fetch first|\[rejected\]|Updates were rejected/i.test(message || '')

const push = async (root, auth) => {
    let hasUpstream = true
    await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => {
        hasUpstream = false
    })
    if (hasUpstream) {
        try {
            return await git(root, ['push'], {timeout: REMOTE_TIMEOUT, ...auth})
        } catch (e) {
            if (!isBehindError(e.message)) throw e
            // remote is ahead: get its commits first (rebase), then push again
            const pulled = await pull(root, auth)
            const pushed = await git(root, ['push'], {timeout: REMOTE_TIMEOUT, ...auth})
            return [pulled, pushed].filter(s => s).join('\n')
        }
    }
    // first push of a new branch
    const remotes = (await git(root, ['remote'])).split('\n').filter(r => r)
    if (!remotes.length) {
        throw new Error('No remote configured')
    }
    const remote = remotes.indexOf('origin') >= 0 ? 'origin' : remotes[0]
    return git(root, ['push', '-u', remote, 'HEAD'], {timeout: REMOTE_TIMEOUT, ...auth})
}

/*
 * history with parents for the graph: all branches (local, remote, tags) or one branch, newest first in
 * topological order. refs: labels of the commit (branch, remote branch, tag, head = checked out)
 */
const graph = async (root, {branch, limit, skip}) => {
    const remotes = new Set((await git(root, ['remote']).catch(() => '')).split('\n').filter(r => r))
    const range = branch ? ['--end-of-options', branch] : ['--branches', '--remotes', '--tags', 'HEAD']
    const out = await git(root, ['log', '--topo-order', `-n${limit}`, `--skip=${skip}`, '--decorate=short',
        `--format=%H${SEP}%P${SEP}%an${SEP}%aI${SEP}%s${SEP}%D`, ...range], {timeout: 30000}).catch(() => '')
    const head = await git(root, ['rev-parse', 'HEAD']).catch(() => null)
    const commits = out ? out.split('\n').map(line => {
        const [hash, parents, author, date, subject, decoration] = line.split(SEP)
        const refs = []
        ;(decoration || '').split(', ').filter(d => d).forEach(d => {
            if (d === 'HEAD') return
            if (d.startsWith('HEAD -> ')) {
                refs.push({name: d.substring(8), type: 'branch', current: true})
            } else if (d.startsWith('tag: ')) {
                refs.push({name: d.substring(5), type: 'tag'})
            } else if (remotes.has(d.split('/')[0])) {
                if (!d.endsWith('/HEAD')) refs.push({name: d, type: 'remote'})
            } else {
                refs.push({name: d, type: 'branch'})
            }
        })
        return {hash, shortHash: hash.substring(0, 8), parents: parents ? parents.split(' ') : [], author, date, subject, refs}
    }) : []
    return {commits, head}
}

// details for the info dialog
const fileInfo = async (root, file) => {
    const [tracked, ignored, code] = await Promise.all([
        git(root, ['ls-files', '--error-unmatch', '--', file]).then(() => true, () => false),
        git(root, ['check-ignore', '-q', '--', file]).then(() => true, () => false),
        runGit(root, ['status', '--porcelain=v1', '-z', '--', file]).then(b => b.toString('utf8').substring(0, 2), () => '')
    ])
    const info = {tracked, ignored, status: code.trim() ? code : null}
    if (tracked) {
        const [log, count] = await Promise.all([
            git(root, ['log', '-1', `--pretty=format:${COMMIT_FORMAT}`, '--', file], {timeout: 10000}).catch(() => ''),
            git(root, ['rev-list', '--count', 'HEAD', '--', file], {timeout: 10000}).catch(() => '')
        ])
        info.lastCommit = parseCommits(log)[0] || null
        info.commits = parseInt(count) || 0
    }
    return info
}

// all files (quick open): tracked and new, not ignored
const listFiles = async (root) =>
    (await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {timeout: 20000})).split('\0').filter(p => p)

export default {
    type: 'git', status, fileAt, headMessage, commitFiles, branches, expandFolders, diff, commit,
    backup, readBackup, discard, checkout, ignore, push, pull, repairAmended, graph, fileInfo, listFiles
}
