import Util from '../util/index.mjs'
import config from '../../gensrc/config.mjs'
import {CAPABILITY_RUN_COMMAND} from '../../util/capabilities.mjs'
import {promises as fs, constants as fsConstants} from 'fs'
import path from 'path'
import {spawn} from 'child_process'
import {detectVcs, getVcs} from '../util/vcs/index.mjs'
import jwt from 'jsonwebtoken'
import {SECRET_KEY} from '../constants/index.mjs'

/*
 * File browser of the admin (/admin/files, client/containers/FilesContainer.js).
 * Works with fs instead of shell commands: no parsing of `ls`, no quoting of file names
 * or search texts (command injection), atomic writes with a backup.
 * Every path has to stay inside one of the roots of FILE_SPACES.
 */

export const MAX_EDIT_SIZE = 1024 * 1024 // bigger files are offered as download
const MAX_LIST_ENTRIES = 5000
const MAX_SEARCH_HITS = 500
const MAX_INDEX_FILES = 50000
// lifetime of a download / preview link of the file browser
const FILE_TOKEN_EXPIRES = '2m'
const INDEX_MAX_DEPTH = 12
const SEARCH_TIMEOUT = 20000
// only for spaces that are no git repository (git grep respects .gitignore)
const SEARCH_EXCLUDE_DIRS = ['node_modules', '.git', '.hg', 'bower_components', 'build', 'build_api', 'local_tmp', 'uploads', 'backups', 'mongodb_tmp']

// system: files there are system configuration -> explicit save and backup (client)
const FILE_SPACES = [
    {value: '.', name: 'Application', root: process.cwd()},
    {value: config.HOSTRULES_ABSPATH, name: 'Hostrules'},
    {value: config.WEBROOT_ABSPATH, name: 'Webroot'},
    {value: config.CONFIG_ABSPATH || '/etc/lunuc', name: 'Config (etc)', system: true},
    {value: '/etc/systemd/system', name: 'Systemd services', system: true}
].filter(space => space.value).map(space => ({...space, root: path.resolve(space.root || space.value)}))

/*
 * project folders (e.g. git repositories to edit and commit), from the config option FILE_PROJECTS (array)
 * and / or the env variable LUNUC_FILE_PROJECTS (paths separated by ":").
 * A path ending with "/*" adds every git / mercurial repository directly inside that folder (e.g. ~/projects/*).
 */
const PROJECT_PATTERNS = [
    ...(Array.isArray(config.FILE_PROJECTS) ? config.FILE_PROJECTS : []),
    ...(process.env.LUNUC_FILE_PROJECTS || '').split(path.delimiter)
].map(p => p && p.trim()).filter(p => p)
const SPACES_CACHE_MS = 30000

/*
 * projects added in the admin (project switcher > "Add project"), stored as JSON array of absolute paths in the
 * KeyValueGlobal FILE_PROJECTS_KEY. Loaded in checkFileAccess, changed only by fileProjectAdd / fileProjectRemove.
 */
const FILE_PROJECTS_KEY = 'FileProjects'
let storedProjects = null
const loadStoredProjects = async (db) => {
    if (storedProjects === null) {
        const value = await Util.getKeyValueGlobal(db, null, FILE_PROJECTS_KEY, true)
        storedProjects = Array.isArray(value) ? value.filter(p => typeof p === 'string' && path.isAbsolute(p)) : []
    }
}
const saveStoredProjects = async (db, context, list) => {
    await Util.setKeyValueGlobal(db, context, FILE_PROJECTS_KEY, JSON.stringify(list), {skipCheck: true})
    storedProjects = list
    spacesCache = {time: 0, spaces: null, promise: null}
}

const isInside = (root, target) => target === root || target.startsWith(root + path.sep)

const exists = (p) => fs.access(p).then(() => true, () => false)

// a symlink is removed itself, not its target
const removePaths = (targets) => Promise.all(targets.map(abs => fs.rm(abs, {recursive: true})))

const expandHome = (p) => p === '~' || p.startsWith('~/') ? path.join(process.env.HOME || '', p.substring(1)) : p

const readProjectSpaces = async () => {
    const roots = []
    for (const pattern of PROJECT_PATTERNS) {
        if (pattern.endsWith('/*')) {
            const parent = path.resolve(expandHome(pattern.slice(0, -2)))
            const dirents = await fs.readdir(parent, {withFileTypes: true}).catch(() => [])
            const repos = await Promise.all(dirents.filter(d => d.isDirectory() && d.name[0] !== '.')
                .map(async d => await detectVcs(path.join(parent, d.name)) ? path.join(parent, d.name) : null))
            repos.filter(r => r).sort(collator.compare).forEach(r => roots.push(r))
        } else {
            roots.push(path.resolve(expandHome(pattern)))
        }
    }
    const configured = new Set(roots)
    ;(storedProjects || []).forEach(r => roots.push(r))
    return [...new Set(roots)].map(root => ({
        value: root, name: path.basename(root), root, project: true,
        // only projects added in the admin can be removed there again
        removable: !configured.has(root) && (storedProjects || []).includes(root)
    }))
}

// spaces that exist on this host (e.g. no systemd on macOS); git: the root is a git repository
let spacesCache = {time: 0, spaces: null, promise: null}
let knownSpaces = FILE_SPACES
export const getSpaces = async () => {
    if (spacesCache.spaces && Date.now() - spacesCache.time < SPACES_CACHE_MS) {
        return spacesCache.spaces
    }
    if (!spacesCache.promise) {
        spacesCache.promise = (async () => {
            const projects = await readProjectSpaces()
            // a project inside the application root would be listed twice
            const all = [...FILE_SPACES, ...projects.filter(p => !FILE_SPACES.some(s => s.root === p.root))]
            const flags = await Promise.all(all.map(async space => {
                if (!await exists(space.root)) return null
                // vcs: 'git' / 'hg' (api/util/vcs), git: flag of the client for "is a repository"
                const vcs = await detectVcs(space.root)
                return {...space, vcs, git: !!vcs}
            }))
            const spaces = flags.filter(s => s)
            knownSpaces = [...FILE_SPACES, ...spaces.filter(s => s.project)]
            spacesCache = {time: Date.now(), spaces, promise: null}
            return spaces
        })().catch(e => {
            spacesCache.promise = null
            throw e
        })
    }
    return spacesCache.promise
}

/*
 * space: value of a space or a directory inside one (e.g. './build/' of the ResourceEditor)
 * rel: path relative to the space ('' = the space itself)
 * -> {base, abs, root} or an error if the path leaves the roots
 */
export const resolvePath = (space, rel) => {
    const base = path.resolve(space || '.')
    const root = knownSpaces.find(s => isInside(s.root, base))
    if (!root) {
        throw new Error('Path is not inside an allowed space')
    }
    const abs = path.resolve(base, '.' + path.sep + (rel || ''))
    if (!isInside(root.root, abs)) {
        throw new Error('Path is not inside an allowed space')
    }
    return {base, abs, root: root.root, rel: path.relative(base, abs)}
}

const checkName = (name) => {
    if (!name || name === '.' || name === '..' || name.length > 255 || /[/\\\0]/.test(name)) {
        throw new Error('Invalid name')
    }
    return name
}

const modeString = (mode) => (mode & 0o7777).toString(8).padStart(3, '0')

const entryType = (stat) => stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : stat.isSymbolicLink() ? 'link' : 'other'

// user and group names (/etc/passwd, /etc/group), read once; numeric ids where unknown (e.g. macOS)
let idNames
const readIdNames = async (file) => {
    const names = {}
    try {
        const text = await fs.readFile(file, 'utf8')
        text.split('\n').forEach(line => {
            const parts = line.split(':')
            if (parts.length > 2 && line[0] !== '#') {
                names[parts[2]] = parts[0]
            }
        })
    } catch (e) {
        // not readable -> numeric ids
    }
    return names
}
const ownerString = async (stat) => {
    if (!idNames) {
        const [users, groups] = await Promise.all([readIdNames('/etc/passwd'), readIdNames('/etc/group')])
        idNames = {users, groups}
    }
    return `${idNames.users[stat.uid] || stat.uid}:${idNames.groups[stat.gid] || stat.gid}`
}

export const isBinary = (buffer) => {
    const length = Math.min(buffer.length, 8000)
    for (let i = 0; i < length; i++) {
        if (buffer[i] === 0) {
            return true
        }
    }
    return false
}

const listEntry = async (dir, dirent) => {
    const full = path.join(dir, dirent.name)
    const entry = {name: dirent.name, type: 'other'}
    try {
        const stat = await fs.lstat(full)
        entry.type = entryType(stat)
        entry.size = stat.size
        entry.mtime = stat.mtimeMs
        entry.mode = modeString(stat.mode)
        if (entry.type === 'link') {
            entry.target = await fs.readlink(full)
            try {
                const targetStat = await fs.stat(full)
                entry.targetType = entryType(targetStat)
                entry.size = targetStat.size
            } catch (e) {
                entry.targetType = 'broken'
            }
        }
    } catch (e) {
        // removed while listing or no permission -> listed without details
    }
    return entry
}

const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'})
const isDirEntry = (entry) => entry.type === 'dir' || entry.targetType === 'dir'

/*
 * full text search without shell (the search text is an argument), streamed: stops after MAX_SEARCH_HITS files
 * or SEARCH_TIMEOUT. One hit per file (first line) with the number of matching lines.
 * git repositories: git grep (only tracked and untracked, not ignored files: no node_modules, uploads, builds...),
 * otherwise grep with SEARCH_EXCLUDE_DIRS.
 * -> {hits: [{path (relative to base), line, text, count}], truncated, timedOut}
 */
const searchFiles = (base, absDir, text, isGitRepo) => new Promise((resolve, reject) => {
    let cmd, args, cwd, toRelative
    if (isGitRepo) {
        cmd = 'git'
        cwd = base
        const rel = path.relative(base, absDir) || '.'
        args = ['-c', `safe.directory=${base}`, '-c', 'core.fsmonitor=false', '--literal-pathspecs', 'grep', '-n', '-I', '-i', '-F', '-z', '--untracked',
            '-e', text, '--', rel]
        toRelative = (p) => p
    } else {
        cmd = 'grep'
        cwd = absDir
        args = ['-rIinF', '--null']
        SEARCH_EXCLUDE_DIRS.forEach(dir => args.push('--exclude-dir=' + dir))
        args.push('-e', text, '--', absDir)
        toRelative = (p) => path.relative(base, p)
    }

    const child = spawn(cmd, args, {cwd})
    const byPath = new Map()
    let rest = '', truncated = false, timedOut = false, finished = false

    const finish = () => {
        if (!finished) {
            finished = true
            clearTimeout(timer)
            resolve({hits: [...byPath.values()], truncated, timedOut})
        }
    }
    const timer = setTimeout(() => {
        truncated = timedOut = true
        child.kill()
        finish()
    }, SEARCH_TIMEOUT)

    child.stdout.on('data', (chunk) => {
        const lines = (rest + chunk.toString()).split('\n')
        rest = lines.pop()
        for (const line of lines) {
            // grep: path\0line:text, git grep -z: path\0line\0text
            const nul = line.indexOf('\0')
            if (nul < 0) continue
            const filePath = line.substring(0, nul)
            const existing = byPath.get(filePath)
            if (existing) {
                existing.count++
                continue
            }
            if (byPath.size >= MAX_SEARCH_HITS) {
                truncated = true
                child.kill()
                finish()
                return
            }
            const after = line.substring(nul + 1)
            const sep = isGitRepo ? after.indexOf('\0') : after.indexOf(':')
            byPath.set(filePath, {
                path: toRelative(filePath),
                line: parseInt(after.substring(0, sep)) || null,
                text: after.substring(sep + 1).trim().substring(0, 200),
                count: 1
            })
        }
    })
    child.on('error', (e) => {
        if (!finished) {
            finished = true
            clearTimeout(timer)
            reject(e)
        }
    })
    // exit code 1 = nothing found, 2 = some files not readable -> the hits are still valid
    child.on('close', finish)
})

// rwxr-xr-x (with s/t bits) like ls -l
const permissionString = (mode, type) => {
    const chars = 'rwxrwxrwx'.split('').map((c, i) => (mode & (1 << (8 - i))) ? c : '-')
    if (mode & 0o4000) chars[2] = chars[2] === 'x' ? 's' : 'S'
    if (mode & 0o2000) chars[5] = chars[5] === 'x' ? 's' : 'S'
    if (mode & 0o1000) chars[8] = chars[8] === 'x' ? 't' : 'T'
    return ({dir: 'd', link: 'l', file: '-'}[type] || '?') + chars.join('')
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'tif', 'tiff', 'svg']
const MAX_IMAGE_INFO_SIZE = 100 * 1024 * 1024

let mimeLookup
const lookupMime = async (name) => {
    if (mimeLookup === undefined) {
        // mime-types comes with express; without it there is no mime type in the info
        mimeLookup = await import('mime-types').then(m => (m.default || m).lookup, () => null)
    }
    return mimeLookup ? (mimeLookup(name) || null) : null
}

// size of a folder with du (in bytes), null if not possible within the time limit
const folderSize = (abs) => new Promise(resolve => {
    const du = spawn('du', ['-sk', '--', abs])
    let out = ''
    const timer = setTimeout(() => du.kill(), 20000)
    du.stdout.on('data', chunk => out += chunk)
    du.on('error', () => resolve(null))
    du.on('close', () => {
        clearTimeout(timer)
        const kb = parseInt(out)
        resolve(isNaN(kb) ? null : kb * 1024)
    })
})

// vcs: type of the repository of the space or null
const fileInfo = async (base, rel, abs, vcs, withDirSize) => {
    const lstat = await fs.lstat(abs)
    const type = entryType(lstat)
    const info = {
        path: rel, absPath: abs, name: path.basename(abs), type,
        size: lstat.size, mode: modeString(lstat.mode), permissions: permissionString(lstat.mode, type),
        owner: await ownerString(lstat),
        created: lstat.birthtimeMs || null, modified: lstat.mtimeMs, accessed: lstat.atimeMs, changed: lstat.ctimeMs
    }
    let stat = lstat
    if (type === 'link') {
        info.target = await fs.readlink(abs)
        stat = await fs.stat(abs).catch(() => null)
        info.targetType = stat ? entryType(stat) : 'broken'
        if (stat) info.size = stat.size
    }
    if (stat && stat.isDirectory()) {
        info.entries = (await fs.readdir(abs).catch(() => [])).length
        if (withDirSize) info.dirSize = await folderSize(abs)
    } else if (stat && stat.isFile()) {
        info.mime = await lookupMime(info.name)
        if (stat.size <= MAX_EDIT_SIZE) {
            const buffer = await fs.readFile(abs)
            if (!isBinary(buffer)) {
                const text = buffer.toString('utf8')
                info.encoding = text.indexOf('\uFFFD') >= 0 ? 'binary / not UTF-8' : (buffer[0] === 0xEF && buffer[1] === 0xBB ? 'UTF-8 (BOM)' : 'UTF-8')
                info.lines = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0
                const crlf = text.indexOf('\r\n') >= 0, lf = /[^\r]\n/.test(text) || text[0] === '\n'
                info.lineEnding = crlf && lf ? 'mixed' : crlf ? 'CRLF' : lf ? 'LF' : null
            }
        }
        const ext = path.extname(info.name).substring(1).toLowerCase()
        if (IMAGE_EXTENSIONS.indexOf(ext) >= 0 && stat.size <= MAX_IMAGE_INFO_SIZE) {
            try {
                const sharp = (await import('sharp')).default
                const meta = await sharp(abs).metadata()
                info.width = meta.width
                info.height = meta.height
            } catch (e) {
                // no image or format not supported
            }
        }
    }
    if (vcs && path.relative(base, abs)) {
        info.git = await getVcs(vcs).fileInfo(base, path.relative(base, abs).split(path.sep).join('/')).catch(() => null)
    }
    return info
}

/*
 * all files of a space for the quick open (paths relative to the space).
 * git repositories: git ls-files (tracked + untracked, not ignored), otherwise a walk without SEARCH_EXCLUDE_DIRS
 */
const indexFiles = async (root, vcs) => {
    if (vcs) {
        const paths = await getVcs(vcs).listFiles(root)
        return {paths: paths.slice(0, MAX_INDEX_FILES), truncated: paths.length > MAX_INDEX_FILES}
    }
    const paths = []
    const walk = async (dir, depth) => {
        if (paths.length >= MAX_INDEX_FILES || depth > INDEX_MAX_DEPTH) return
        const dirents = await fs.readdir(dir, {withFileTypes: true}).catch(() => [])
        for (const d of dirents) {
            if (paths.length >= MAX_INDEX_FILES) return
            const full = path.join(dir, d.name)
            if (d.isDirectory()) {
                if (SEARCH_EXCLUDE_DIRS.indexOf(d.name) < 0) await walk(full, depth + 1)
            } else if (d.isFile() || d.isSymbolicLink()) {
                paths.push(path.relative(root, full))
            }
        }
    }
    await walk(root, 0)
    return {paths, truncated: paths.length >= MAX_INDEX_FILES}
}

/*
 * writes to a temp file in the same directory and renames it over the file, so a file is never
 * half written. Mode and owner are kept; symlinks are written through (the link stays a link).
 */
const writeAtomic = async (abs, content, backup) => {
    let target = abs, stat = null
    try {
        target = await fs.realpath(abs)
        stat = await fs.stat(target)
    } catch (e) {
        // new file
    }
    if (stat && !stat.isFile()) {
        throw new Error('Not a file')
    }

    let backupWritten = false
    if (backup && stat) {
        await fs.copyFile(target, target + '.bak')
        backupWritten = true
    }

    if (!stat) {
        await fs.writeFile(target, content, {flag: 'wx'})
        return backupWritten
    }

    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.lunuc-${process.pid}-${Date.now()}.tmp`)
    try {
        await fs.writeFile(tmp, content, {mode: stat.mode & 0o7777, flag: 'wx'})
    } catch (e) {
        // directory not writable (only the file is) -> write in place
        await fs.writeFile(target, content)
        return backupWritten
    }
    try {
        // mode is masked by umask at creation
        await fs.chmod(tmp, stat.mode & 0o7777)
        if (process.getuid && (process.getuid() === 0 || process.getuid() === stat.uid)) {
            await fs.chown(tmp, stat.uid, stat.gid).catch(() => {})
        }
        await fs.rename(tmp, target)
    } catch (e) {
        await fs.unlink(tmp).catch(() => {})
        throw e
    }
    return backupWritten
}

// admins only; loads the spaces first, so resolvePath knows the project folders
export const checkFileAccess = async (db, context) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
    await loadStoredProjects(db)
    await getSpaces()
}

export const filesResolver = (db) => ({
    Query: {
        fileSpaces: async ({}, {context}) => {
            await checkFileAccess(db, context)
            return getSpaces()
        },
        // folder browser of the "Add project" dialog: sub folders of any directory of this host (admins only)
        fileDirs: async ({path: dirPath}, {context}) => {
            await checkFileAccess(db, context)
            const home = process.env.HOME || path.parse(process.cwd()).root
            let abs = path.resolve(expandHome((dirPath || '').trim() || (await exists(path.join(home, 'projects')) ? '~/projects' : '~')))
            // a path to a file or a typo: the nearest existing folder
            while (!(await fs.stat(abs).then(st => st.isDirectory(), () => false)) && abs !== path.dirname(abs)) {
                abs = path.dirname(abs)
            }
            const dirents = await fs.readdir(abs, {withFileTypes: true}).catch(() => [])
            const dirs = await Promise.all(dirents.filter(d => d.name[0] !== '.' && (d.isDirectory() || d.isSymbolicLink()))
                .map(async d => {
                    const full = path.join(abs, d.name)
                    if (!await fs.stat(full).then(st => st.isDirectory(), () => false)) return null
                    return {name: d.name, path: full, vcs: await detectVcs(full)}
                }))
            const parent = path.dirname(abs)
            return {
                path: abs,
                parent: parent !== abs ? parent : null,
                home,
                vcs: await detectVcs(abs),
                dirs: dirs.filter(d => d).sort((a, b) => collator.compare(a.name, b.name))
            }
        },
        listFiles: async ({space, dir}, {context}) => {
            await checkFileAccess(db, context)
            const {abs, base} = resolvePath(space, dir)
            const dirents = await fs.readdir(abs, {withFileTypes: true})
            const truncated = dirents.length > MAX_LIST_ENTRIES
            const entries = await Promise.all(dirents.slice(0, MAX_LIST_ENTRIES).map(dirent => listEntry(abs, dirent)))

            entries.sort((a, b) => (isDirEntry(b) - isDirEntry(a)) || collator.compare(a.name, b.name))
            return {dir: path.relative(base, abs), entries, truncated}
        },
        readFile: async ({space, path: rel, backup}, {context}) => {
            await checkFileAccess(db, context)
            const {abs} = resolvePath(space, rel)
            const file = backup ? abs + '.bak' : abs
            const stat = await fs.stat(file)
            if (!stat.isFile()) {
                throw new Error('Not a file')
            }
            const [owner, writable, hasBackup] = await Promise.all([
                ownerString(stat),
                fs.access(file, fsConstants.W_OK).then(() => true, () => false),
                backup ? false : exists(abs + '.bak')
            ])
            const result = {
                path: rel, size: stat.size, mtime: stat.mtimeMs, mode: modeString(stat.mode), owner, writable, hasBackup
            }
            if (stat.size > MAX_EDIT_SIZE) {
                result.tooLarge = true
                return result
            }
            const buffer = await fs.readFile(file)
            if (isBinary(buffer)) {
                result.binary = true
            } else {
                result.content = buffer.toString('utf8')
            }
            return result
        },
        fileIndex: async ({space}, {context}) => {
            await checkFileAccess(db, context)
            const {base} = resolvePath(space, '')
            const spaceInfo = (await getSpaces()).find(s => s.root === base)
            return indexFiles(base, spaceInfo ? spaceInfo.vcs : null)
        },
        /*
         * link to download / show a file of a space without login, see server/util/tokenLink.mjs.
         * Short lived (the link is used right away). inline only for images (preview), everything else is
         * sent as download, so an html file never runs on the origin of the admin.
         */
        fileTokenLink: async ({space, path: rel}, {context}) => {
            await checkFileAccess(db, context)
            const {abs, root} = resolvePath(space, rel)
            const stat = await fs.stat(abs)
            if (!stat.isFile()) {
                throw new Error('Not a file')
            }
            // a symlink must not lead out of the space
            const [real, realRoot] = await Promise.all([fs.realpath(abs), fs.realpath(root)])
            if (!isInside(realRoot, real)) {
                throw new Error('Path is not inside an allowed space')
            }
            const inline = IMAGE_EXTENSIONS.indexOf(path.extname(abs).substring(1).toLowerCase()) >= 0
            return {token: jwt.sign({absPath: real, inline}, SECRET_KEY, {expiresIn: FILE_TOKEN_EXPIRES})}
        },
        fileInfo: async ({space, path: rel, dirSize}, {context}) => {
            await checkFileAccess(db, context)
            const {abs, base} = resolvePath(space, rel)
            const spaceInfo = (await getSpaces()).find(s => s.root === base)
            return fileInfo(base, rel, abs, spaceInfo ? spaceInfo.vcs : null, !!dirSize)
        },
        searchFiles: async ({space, dir, text}, {context}) => {
            await checkFileAccess(db, context)
            if (!text) {
                return {hits: [], truncated: false}
            }
            const {abs, base} = resolvePath(space, dir)
            // git grep only where the space itself is the repository (paths relative to the space)
            const spaceInfo = (await getSpaces()).find(s => s.root === base)
            // git grep for git repositories, grep (with SEARCH_EXCLUDE_DIRS) otherwise
            return searchFiles(base, abs, text, !!(spaceInfo && spaceInfo.vcs === 'git'))
        }
    },
    Mutation: {
        // adds a folder to the project list (project switcher); returns the space value to switch to
        fileProjectAdd: async ({path: dirPath}, {context}) => {
            await checkFileAccess(db, context)
            const root = path.resolve(expandHome((dirPath || '').trim()))
            if (!path.isAbsolute(root) || !await fs.stat(root).then(st => st.isDirectory(), () => false)) {
                throw new Error('NOT_A_DIRECTORY')
            }
            const spaces = await getSpaces()
            if (!spaces.some(s => s.root === root)) {
                await saveStoredProjects(db, context, [...(storedProjects || []), root])
                await getSpaces()
            }
            return {status: 'ok', path: root}
        },
        fileProjectRemove: async ({path: dirPath}, {context}) => {
            await checkFileAccess(db, context)
            const root = path.resolve(dirPath || '')
            if (!(storedProjects || []).includes(root)) {
                throw new Error('Project was not added in the admin')
            }
            // only the entry of the list, the folder itself is never touched
            await saveStoredProjects(db, context, storedProjects.filter(p => p !== root))
            return {status: 'ok', path: root}
        },
        writeFile: async ({space, path: rel, content, expectedMtime, backup, force}, {context}) => {
            await checkFileAccess(db, context)
            const {abs} = resolvePath(space, rel)
            if (expectedMtime && !force) {
                const stat = await fs.stat(abs).catch(() => null)
                // changed by someone else since it was loaded
                if (stat && Math.abs(stat.mtimeMs - expectedMtime) > 1) {
                    throw new Error('FILE_CHANGED')
                }
            }
            const backupWritten = await writeAtomic(abs, content, backup)
            const stat = await fs.stat(abs)
            return {path: rel, mtime: stat.mtimeMs, size: stat.size, backup: backupWritten}
        },
        // target: folder (relative to the space) for operation 'move'
        fileOperation: async ({space, path: rel, operation, newName, target}, {context}) => {
            await checkFileAccess(db, context)
            const {abs, base} = resolvePath(space, rel)
            const sibling = () => {
                const target = resolvePath(space, path.join(path.dirname(path.relative(base, abs)), checkName(newName)))
                return target.abs
            }

            if (operation === 'mkdir' || operation === 'touch') {
                checkName(path.basename(abs))
                if (operation === 'mkdir') {
                    await fs.mkdir(abs)
                } else {
                    await fs.writeFile(abs, '', {flag: 'wx'})
                }
                return {status: 'ok', path: rel}
            }

            if (abs === base) {
                throw new Error('Not allowed on the space itself')
            }

            if (operation === 'rename') {
                const target = sibling()
                if (await exists(target)) {
                    throw new Error('Target already exists')
                }
                await fs.rename(abs, target)
                return {status: 'ok', path: path.relative(base, target)}
            } else if (operation === 'copy') {
                const target = sibling()
                await fs.cp(abs, target, {recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true})
                return {status: 'ok', path: path.relative(base, target)}
            } else if (operation === 'move') {
                const {abs: targetDir} = resolvePath(space, target || '')
                if (!(await fs.stat(targetDir)).isDirectory()) {
                    throw new Error('Target is not a folder')
                }
                const dest = path.join(targetDir, path.basename(abs))
                if (dest === abs) {
                    return {status: 'ok', path: rel}
                }
                // a folder can not be moved into itself or one of its subfolders
                if (isInside(abs, dest)) {
                    throw new Error('A folder can not be moved into itself')
                }
                if (await exists(dest)) {
                    throw new Error('Target already exists')
                }
                try {
                    await fs.rename(abs, dest)
                } catch (e) {
                    if (e.code !== 'EXDEV') throw e
                    // other file system (e.g. another disk): copy and remove
                    await fs.cp(abs, dest, {recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true})
                    await fs.rm(abs, {recursive: true})
                }
                return {status: 'ok', path: path.relative(base, dest)}
            } else if (operation === 'delete') {
                await removePaths([abs])
                return {status: 'ok', path: rel}
            }
            throw new Error('Unknown operation')
        },
        // several entries in one request (multi selection of the list)
        deleteFiles: async ({space, paths}, {context}) => {
            await checkFileAccess(db, context)
            if (!paths || !paths.length) {
                throw new Error('No paths')
            }
            // all paths are checked before anything is deleted
            const targets = paths.map(rel => {
                const {abs, base} = resolvePath(space, rel)
                if (abs === base) {
                    throw new Error('Not allowed on the space itself')
                }
                return abs
            })
            const unique = [...new Set(targets)]
            await removePaths(unique)
            return {status: 'ok', path: String(unique.length)}
        }
    }
})
