/*
 * Mercurial adapter of the version control layer (api/util/vcs/index.mjs), same functions as ./git.mjs.
 * hg runs without shell, HGPLAIN (no aliases / user output settings), files are passed as "path:" patterns
 * (literal, never read as option). The status is mapped to the two letters of git (index, worktree),
 * so the panel works the same for both.
 */
import path from 'path'
import crypto from 'crypto'
import {promises as fs} from 'fs'
import {runTool, parseCommits} from '../git.mjs'

const MAX_STATUS_FILES = 2000
const REMOTE_TIMEOUT = 120000
const BACKUP_DIR = 'lunuc-backup'
const BACKUP_MAX_AGE = 14 * 24 * 60 * 60 * 1000
const NULL_NODE = /^0+$/
const SEP = '\\x1f'
const COMMIT_TEMPLATE = `{node}${SEP}{node|short}${SEP}{date|rfc3339date}${SEP}{author|person}${SEP}{desc|firstline}\\n`

const runHg = (root, args, options = {}) => runTool('hg', root, ['-R', root, '--config', 'ui.interactive=false', ...args], {
    ...options, env: {HGPLAIN: '1', HGENCODING: 'utf-8'}
})
const hg = (root, args, options) => runHg(root, args, options).then(b => b.toString('utf8').trim())
const literal = (files) => files.map(f => 'path:' + f)
// string in a revset
const revsetString = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'

// status letter of hg -> index / worktree letters of git (see gitCode in the client)
const STATUS_MAP = {M: [' ', 'M'], A: ['A', ' '], R: ['D', ' '], '!': [' ', 'D'], '?': ['?', '?'], I: ['!', '!']}

const statusJson = async (root, args) => JSON.parse((await hg(root, ['status', '-C', '-Tjson', ...args])) || '[]')

// remote counts are only known after a fetch (they need the network): kept per repository
const remoteCounts = new Map()

const status = async (root, {fetch} = {}) => {
    const [entries, branch, parent, defaultPath] = await Promise.all([
        statusJson(root, []),
        hg(root, ['branch']),
        hg(root, ['log', '-r', '.', '-T', '{node}']).catch(() => ''),
        hg(root, ['paths', 'default']).catch(() => '')
    ])
    // a rename is "A new (source old)" plus "R old"
    const renamedFrom = new Set(entries.filter(e => e.status === 'A' && e.source).map(e => e.source))
    const files = []
    let truncated = false
    for (const e of entries) {
        if (e.status === 'R' && renamedFrom.has(e.path)) continue
        if (files.length >= MAX_STATUS_FILES) {
            truncated = true
            break
        }
        const [index, worktree] = STATUS_MAP[e.status] || [' ', 'M']
        const file = {index, worktree, path: e.path}
        if (e.status === 'A' && e.source && entries.some(x => x.status === 'R' && x.path === e.source)) {
            file.index = 'R'
            file.origPath = e.source
        }
        files.push(file)
    }
    const result = {
        branch, upstream: defaultPath ? 'default' : null, files, truncated,
        initial: !parent || NULL_NODE.test(parent), ahead: 0, behind: 0, fetchError: null
    }
    if (fetch && defaultPath) {
        const count = (args) => hg(root, args, {timeout: REMOTE_TIMEOUT, okCodes: [0, 1]}).then(out => out ? out.split('\n').length : 0)
        try {
            const [ahead, behind] = await Promise.all([
                count(['outgoing', '-q', '-b', branch, '-T', '{node}\\n']),
                count(['incoming', '-q', '-b', branch, '-T', '{node}\\n'])
            ])
            remoteCounts.set(root, {ahead, behind})
        } catch (e) {
            result.fetchError = e.message
        }
    }
    Object.assign(result, remoteCounts.get(root) || {})
    return result
}

// ref: 'HEAD' (= working directory parent), a node or "node^" (first parent)
const toRev = (ref) => ref === 'HEAD' ? '.' : ref.endsWith('^') ? `p1(${ref.slice(0, -1)})` : ref
const fileAt = (root, ref, file) => runHg(root, ['cat', '-r', toRev(ref), 'path:' + file])

const headMessage = (root) => hg(root, ['log', '-r', '.', '-T', '{desc}']).catch(() => '')

const commitFiles = async (root, hash) => {
    const entries = await statusJson(root, ['--change', hash])
    const renamedFrom = new Set(entries.filter(e => e.status === 'A' && e.source).map(e => e.source))
    return entries.filter(e => !(e.status === 'R' && renamedFrom.has(e.path))).map(e => {
        if (e.status === 'A' && e.source && entries.some(x => x.status === 'R' && x.path === e.source)) {
            return {status: 'R', path: e.path, origPath: e.source}
        }
        return {status: e.status === 'R' ? 'D' : e.status, path: e.path}
    })
}

// named branches incl. closed ones (closed: shown separately in the history)
const branches = async (root) => {
    const out = await hg(root, ['branches', '-c', '-T', `{branch}${SEP}{node}${SEP}{closed}${SEP}{current}\\n`])
    return out ? out.split('\n').map(line => {
        const [name, node, closed, current] = line.split('\x1f')
        return {name, head: node, closed: closed === 'True', current: current === 'True', remote: false, upstream: null}
    }) : []
}

const expandFolders = async (root, paths) => {
    const result = []
    for (const p of paths) {
        const stat = await fs.lstat(path.join(root, p)).catch(() => null)
        if (!stat || !stat.isDirectory()) {
            result.push(p)
            continue
        }
        // modified, added, removed, missing and new files in the folder (not ignored, not clean)
        const out = (await runHg(root, ['status', '-n', '-0', 'path:' + p])).toString('utf8')
        result.push(...out.split('\0').filter(f => f))
    }
    return [...new Set(result)]
}

const diff = (root, files) => files.length ? hg(root, ['diff', '--git', '-U', '1', ...literal(files)], {timeout: 20000}) : Promise.resolve('')

const commit = async (root, {files, message, amend}) => {
    if (files.length) {
        // new files are added, missing ones removed (like git add -A)
        const entries = await statusJson(root, literal(files))
        const add = entries.filter(e => e.status === '?').map(e => e.path)
        const remove = entries.filter(e => e.status === '!').map(e => e.path)
        if (add.length) await hg(root, ['add', ...literal(add)])
        if (remove.length) await hg(root, ['remove', '--after', ...literal(remove)])
    }
    // amend without files: everything excluded -> only the message changes
    const args = ['commit', '-l', '-', ...(amend ? ['--amend'] : []), ...(files.length ? literal(files) : (amend ? ['-X', 'glob:**'] : []))]
    await hg(root, args, {input: message})
    return parseCommits(await hg(root, ['log', '-r', '.', '-T', COMMIT_TEMPLATE]))[0]
}

/*
 * copies before a discard: files in .hg/lunuc-backup named by the sha1 of the content (inside the repository
 * metadata, never part of a commit). Copies older than two weeks are removed with the next backup.
 */
const backup = async (root, files) => {
    const dir = path.join(root, '.hg', BACKUP_DIR)
    await fs.mkdir(dir, {recursive: true})
    const now = Date.now()
    for (const name of await fs.readdir(dir).catch(() => [])) {
        const stat = await fs.stat(path.join(dir, name)).catch(() => null)
        if (stat && now - stat.mtimeMs > BACKUP_MAX_AGE) await fs.unlink(path.join(dir, name)).catch(() => {})
    }
    const hashes = []
    for (const f of files) {
        const content = await fs.readFile(path.join(root, f))
        const hash = crypto.createHash('sha1').update(content).digest('hex')
        await fs.writeFile(path.join(dir, hash), content)
        hashes.push(hash)
    }
    return hashes
}
const readBackup = (root, hash) => fs.readFile(path.join(root, '.hg', BACKUP_DIR, hash))

const discard = async (root, files) => {
    const entries = await statusJson(root, literal(files))
    const byPath = new Map(entries.map(e => [e.path, e.status]))
    const restored = files.filter(f => ['M', 'R', '!'].indexOf(byPath.get(f)) >= 0)
    const added = files.filter(f => byPath.get(f) === 'A')
    const removed = files.filter(f => byPath.get(f) === 'A' || byPath.get(f) === '?')
    if (restored.length) await hg(root, ['revert', '--no-backup', ...literal(restored)])
    if (added.length) await hg(root, ['forget', ...literal(added)])
    return {restored, removed}
}

const checkout = async (root, branch, create) => {
    if (/[:\n\r]/.test(branch) || ['tip', '.', 'null'].indexOf(branch) >= 0 || /^\d+$/.test(branch)) {
        throw new Error('Invalid branch name')
    }
    if (create) {
        // a named branch exists with its first commit
        return hg(root, ['branch', branch])
    }
    // only known branches (the name is used as revision)
    if (!(await branches(root)).some(b => b.name === branch)) {
        throw new Error('Unknown branch')
    }
    return hg(root, ['update', '-r', `max(branch(${revsetString('literal:' + branch)}))`])
}

// "/file" and "/folder/" are rooted paths, "*.ext" a glob (.hgignore allows the syntax per line)
const ignore = {
    file: '.hgignore',
    line: (pattern) => pattern.startsWith('/') ? 'path:' + pattern.replace(/^\/|\/$/g, '') : 'glob:' + pattern
}

// -r .: the current branch; exit code 1 = nothing to push
const push = (root) => hg(root, ['push', '-r', '.', '--new-branch'], {timeout: REMOTE_TIMEOUT, okCodes: [0, 1]})
const pull = (root) => hg(root, ['pull', '-u'], {timeout: REMOTE_TIMEOUT})

const graph = async (root, {branch, limit, skip}) => {
    // a branch shows its whole history (like git log <branch>): ancestors of its heads, including the commits
    // before the branch was created - branch() alone would stop at the first commit on the named branch
    const set = branch ? `ancestors(heads(branch(${revsetString('literal:' + branch)})))` : 'all()'
    const template = `{node}${SEP}{p1node}${SEP}{p2node}${SEP}{author|person}${SEP}{date|rfc3339date}${SEP}{desc|firstline}${SEP}` +
        `{branch}${SEP}{tags}${SEP}{bookmarks}${SEP}{rev}${SEP}{get(extras, "close")}\\n`
    const [out, head, heads] = await Promise.all([
        hg(root, ['log', '-r', `limit(sort(${set}, -rev), ${limit}, ${skip})`, '-T', template], {timeout: 30000}).catch(() => ''),
        hg(root, ['log', '-r', '.', '-T', '{node}']).catch(() => null),
        branches(root).catch(() => [])
    ])
    const currentBranch = heads.find(b => b.current)
    const commits = out ? out.split('\n').map(line => {
        const [hash, p1, p2, author, date, subject, branchName, tags, bookmarks, rev, close] = line.split('\x1f')
        const refs = []
        heads.filter(b => b.head === hash).forEach(b => refs.push({name: b.name, type: 'branch', current: b === currentBranch, closed: b.closed}))
        ;(bookmarks || '').split(' ').filter(b => b).forEach(b => refs.push({name: b, type: 'bookmark'}))
        ;(tags || '').split(' ').filter(t => t && t !== 'tip').forEach(t => refs.push({name: t, type: 'tag'}))
        return {
            hash, shortHash: hash.substring(0, 12), parents: [p1, p2].filter(p => p && !NULL_NODE.test(p)),
            author, date, subject, branch: branchName, rev: parseInt(rev), closes: close === '1', refs
        }
    }) : []
    return {commits, head: head && !NULL_NODE.test(head) ? head : null}
}

// status of hg -> two letters like git porcelain (info dialog)
const PORCELAIN = {M: ' M', A: 'A ', R: 'D ', '!': ' D', '?': '??', I: '!!'}

const fileInfo = async (root, file) => {
    const [tracked, ignored, entries] = await Promise.all([
        hg(root, ['files', 'path:' + file]).then(out => !!out, () => false),
        hg(root, ['status', '-i', '-n', 'path:' + file]).then(out => !!out, () => false),
        statusJson(root, ['path:' + file]).catch(() => [])
    ])
    const info = {tracked, ignored, status: entries.length ? PORCELAIN[entries[0].status] || null : null}
    if (tracked) {
        const [log, all] = await Promise.all([
            hg(root, ['log', '-l', '1', '-T', COMMIT_TEMPLATE, 'path:' + file], {timeout: 10000}).catch(() => ''),
            hg(root, ['log', '-T', 'x', 'path:' + file], {timeout: 10000}).catch(() => '')
        ])
        info.lastCommit = parseCommits(log)[0] || null
        info.commits = all.length
    }
    return info
}

const listFiles = async (root) => {
    const [tracked, unknown] = await Promise.all([
        runHg(root, ['files', '-0'], {timeout: 20000}).then(b => b.toString('utf8')),
        runHg(root, ['status', '-un0'], {timeout: 20000}).then(b => b.toString('utf8'))
    ])
    return [...new Set((tracked + '\0' + unknown).split('\0').filter(p => p))]
}

export default {
    type: 'hg', status, fileAt, headMessage, commitFiles, branches, expandFolders, diff, commit,
    backup, readBackup, discard, checkout, ignore, push, pull, graph, fileInfo, listFiles
}
