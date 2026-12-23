/**
 * The files of a project: same layout as the export of lunuc (Admin > System > Export / Import).
 *
 *   <type>/                      cmspages, cronjobs, hooks, apis, genericdatadefinitions, botcommands
 *   <type>/_export-state.json    baseline of the server for the conflict check (never edit)
 *   <type>/<entry>/page.json     one entry = a folder with page.json (pages) or meta.json (others)
 *   AGENTS.md, CLAUDE.md, README.md, _lunuc/   guide for AI agents (not imported)
 */
import fs from 'fs'
import path from 'path'
import {hashContent} from './config.mjs'

export const ZIP_STATE_FILE = '_export-state.json'
const ENTRY_META_FILES = ['page.json', 'meta.json']
// never part of the project files (root level)
const IGNORED_ROOT = new Set(['.lunuc', '.git', 'node_modules', '_lunuc', '.DS_Store', '.idea', '.vscode'])

export const dirOf = p => {
    const i = p.lastIndexOf('/')
    return i < 0 ? '' : p.substring(0, i)
}
export const baseName = p => p.substring(p.lastIndexOf('/') + 1)
export const typeOf = p => p.split('/')[0]

const isHidden = name => name.startsWith('.')

/**
 * files of the given type folders: {path: Buffer}
 */
export const readLocalFiles = (root, typeFolders) => {
    const files = {}
    const walk = (abs, rel) => {
        for (const entry of fs.readdirSync(abs, {withFileTypes: true})) {
            if (isHidden(entry.name)) continue
            const childAbs = path.join(abs, entry.name), childRel = rel + '/' + entry.name
            if (entry.isDirectory()) {
                walk(childAbs, childRel)
            } else if (entry.isFile()) {
                files[childRel] = fs.readFileSync(childAbs)
            }
        }
    }
    for (const type of typeFolders) {
        const abs = path.join(root, type)
        if (!IGNORED_ROOT.has(type) && fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
            walk(abs, type)
        }
    }
    return files
}

/**
 * the entry folder of a file ("cmspages/home" for "cmspages/home/style.css") or null for files that
 * belong to no entry (README.md / _export-state.json of a type folder, files in folders without meta file)
 * @param entryDirs Set of folders with a page.json / meta.json
 */
export const entryOf = (filePath, entryDirs) => {
    const dir = dirOf(filePath)
    return entryDirs.has(dir) ? dir : null
}

/**
 * folders with a page.json / meta.json (below a type folder)
 */
export const entryDirsOf = (paths) => {
    const dirs = new Set()
    for (const p of paths) {
        if (ENTRY_META_FILES.includes(baseName(p)) && p.split('/').length > 2) {
            dirs.add(dirOf(p))
        }
    }
    return dirs
}

const readMeta = (files, dir) => {
    for (const name of ENTRY_META_FILES) {
        const content = files[dir + '/' + name]
        if (content) {
            try {
                return JSON.parse(content.toString('utf8'))
            } catch (e) {
                return null
            }
        }
    }
    return null
}

/**
 * how the server names an entry in the import result: "cmspages/<slug>" for pages,
 * "<type>/<folder below the type>" for the others
 */
export const entryLabel = (files, dir) => {
    const type = typeOf(dir)
    if (type === 'cmspages') {
        const meta = readMeta(files, dir)
        if (meta && typeof meta.slug === 'string') {
            return 'cmspages/' + meta.slug.trim()
        }
    }
    return dir
}

export const entryId = (files, dir) => {
    const meta = readMeta(files, dir)
    return meta && typeof meta._id === 'string' ? meta._id : null
}

/**
 * "_delete": true in page.json / meta.json: the import deletes the entry
 */
export const isMarkedForDeletion = (files, dir) => ENTRY_META_FILES.some(name => {
    try {
        return JSON.parse(files[dir + '/' + name].toString('utf8'))._delete === true
    } catch (e) {
        return false
    }
})

/**
 * changes since the last pull / push
 * @returns {files: [{path, status: 'modified'|'added'|'deleted'}], entries: Map(dir -> [file changes]), unknown: [path]}
 */
export const localChanges = (root, state) => {
    const local = readLocalFiles(root, state.folders || [])
    const known = state.files || {}
    const entryDirs = entryDirsOf([...Object.keys(local), ...Object.keys(known)])
    const changes = []
    for (const p of Object.keys(local)) {
        if (baseName(p) === ZIP_STATE_FILE) continue
        if (!(p in known)) {
            changes.push({path: p, status: 'added'})
        } else if (hashContent(local[p]) !== known[p]) {
            changes.push({path: p, status: 'modified'})
        }
    }
    for (const p of Object.keys(known)) {
        if (!(p in local)) {
            changes.push({path: p, status: 'deleted'})
        }
    }
    const entries = new Map(), unknown = []
    for (const change of changes.sort((a, b) => a.path.localeCompare(b.path))) {
        const entry = entryOf(change.path, entryDirs)
        if (!entry) {
            // e.g. README.md of a type folder: never imported
            if (change.path.split('/').length > 2) unknown.push(change.path)
            continue
        }
        if (!entries.has(entry)) entries.set(entry, [])
        entries.get(entry).push(change)
    }
    return {local, entries, unknown}
}

/**
 * "cmspages/gemeinde/*", "cmspages/gemeinde", "cronjobs/**" -> matcher for entry folders.
 * A pattern without wildcard also matches everything below it.
 */
export const entryMatcher = (patterns) => {
    if (!patterns || patterns.length === 0) return () => true
    const regexes = patterns.map(pattern => {
        const clean = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
        if (!/[*?]/.test(clean)) {
            const escaped = clean.replace(/[.+^${}()|[\]\\]/g, '\\$&')
            return new RegExp('^' + escaped + '(/.*)?$')
        }
        const source = clean.split('**').map(part =>
            part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
        ).join('.*')
        return new RegExp('^' + source + '$')
    })
    return dir => regexes.some(re => re.test(dir))
}

export const writeFile = (root, rel, content) => {
    const abs = path.join(root, rel)
    if (!abs.startsWith(path.resolve(root) + path.sep)) {
        throw new Error(`invalid path: ${rel}`)
    }
    fs.mkdirSync(path.dirname(abs), {recursive: true})
    fs.writeFileSync(abs, content)
}

/**
 * removes the folder and its subfolders if no files are left in them (.DS_Store of macOS doesn't count)
 * @returns true if the folder is gone
 */
export const removeEmptyFolders = (abs) => {
    if (!fs.existsSync(abs) || !fs.lstatSync(abs).isDirectory()) return false
    const rest = fs.readdirSync(abs, {withFileTypes: true})
        .filter(entry => !(entry.isDirectory() && removeEmptyFolders(path.join(abs, entry.name))))
    if (rest.some(entry => entry.name !== '.DS_Store')) return false
    rest.forEach(entry => fs.unlinkSync(path.join(abs, entry.name)))
    fs.rmdirSync(abs)
    return true
}

export const removeFile = (root, rel) => {
    const abs = path.join(root, rel)
    if (fs.existsSync(abs)) fs.unlinkSync(abs)
    // empty folders up to the type folder
    let dir = path.dirname(abs)
    while (dir.startsWith(path.resolve(root) + path.sep) && dir.split(path.sep).length > path.resolve(root).split(path.sep).length + 1 &&
    fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir)
        dir = path.dirname(dir)
    }
}
