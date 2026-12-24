/**
 * pull / push between the project folder and lunuc.
 */
import fs from 'fs'
import path from 'path'
import {readZip, createZip} from './zip.mjs'
import {exportAll, importAll, listEntries} from './api.mjs'
import {hashContent, readState, saveState, removeState} from './config.mjs'
import {noProgress} from './progress.mjs'
import {
    ZIP_STATE_FILE, dirOf, baseName, typeOf, entryDirsOf, entryOf, entryLabel, entryId, isMarkedForDeletion, localChanges, entryMatcher,
    writeFile, removeFile, removeEmptyFolders
} from './files.mjs'

const isEntryFolder = name => !name.startsWith('_') && !name.includes('.')
const typeFoldersOf = paths => [...new Set(paths.filter(p => p.includes('/')).map(typeOf))].filter(isEntryFolder).sort()

/**
 * export of the server as {files: {path: Buffer}, folders: [type folders], entries: Set}
 * @param entries only these entries (see exportAll)
 */
export const fetchServerFiles = async (host, {entries, aiGuide, progress = noProgress} = {}) => {
    const files = {}
    const mb = bytes => (bytes / 1e6).toFixed(1)
    progress.step('Server stellt die Dateien zusammen')
    let downloading = false
    const onProgress = progress.enabled ? (received, total) => {
        if (!downloading) {
            downloading = true
            progress.step('Dateien herunterladen')
        }
        progress.detail(total ? `${mb(received)} / ${mb(total)} MB` : `${mb(received)} MB`)
    } : undefined
    for (const f of readZip(await exportAll(host, {entries, aiGuide, onProgress}))) {
        files[f.path] = f.content
    }
    return {files, folders: typeFoldersOf(Object.keys(files)), entries: entryDirsOf(Object.keys(files))}
}

/**
 * what the server has, without the content: {folders, entries: Set, hashes: {dir: hash}}. An older server can only
 * send everything, then the result is the one of fetchServerFiles (files instead of hashes).
 */
const fetchServerEntries = async (host, progress) => {
    progress.step('Änderungen auf dem Server suchen')
    const list = await listEntries(host)
    if (!list) return fetchServerFiles(host, {aiGuide: true, progress})
    const hashes = Object.fromEntries(list.map(e => [e.path, e.hash]))
    return {folders: typeFoldersOf(Object.keys(hashes)), entries: new Set(Object.keys(hashes)), hashes}
}

const readJsonBuffer = (buf, fallback) => {
    try {
        return JSON.parse(buf.toString('utf8'))
    } catch (e) {
        return fallback
    }
}

/**
 * the baseline of a type folder or null. Without it a push could overwrite changes of the admin: if the file is not the
 * one the cli has written (changed, removed), the hashes of its entries are forgotten, so that pull loads them again
 */
const readBaseline = (root, state, type) => {
    const file = path.join(root, type, ZIP_STATE_FILE)
    const content = fs.existsSync(file) ? fs.readFileSync(file) : null
    if ((content ? hashContent(content) : undefined) !== (state.baselines || {})[type]) {
        for (const dir of Object.keys(state.hashes || {})) {
            if (typeOf(dir) === type) delete state.hashes[dir]
        }
    }
    return content && readJsonBuffer(content, null)
}

const writeBaseline = (root, state, type, baseline) => {
    const content = JSON.stringify(baseline, null, 1) + '\n'
    writeFile(root, type + '/' + ZIP_STATE_FILE, content)
    state.baselines = {...state.baselines, [type]: hashContent(content)}
}

/**
 * writes the given server entries into the project and updates the baselines:
 * - state.json: hashes of the written files
 * - <type>/_export-state.json: the server baseline of the written entries, the other entries keep
 *   their local baseline (otherwise a later push of an entry that was not pulled again would look
 *   like "changed in the file" and overwrite the newer server version)
 * Files that already have the content of the server are not written again.
 * @param local the local files {path: Buffer} if they are already read
 * @param hashes {dir: hash} of the server (pull). Not known after a push: the next pull loads these entries again
 * @returns [dir] the written entries
 */
export const writeServerEntries = (root, server, dirs, state, {local = readLocalFilesOfEntries(root, dirs), hashes = {}, progress = noProgress} = {}) => {
    const written = []
    const serverByDir = groupByDir(Object.keys(server.files)), localByDir = groupByDir(Object.keys(local))
    const idsByType = {}
    progress.step('Dateien speichern')
    for (const dir of dirs) {
        const serverPaths = serverByDir.get(dir) || []
        // files of the entry that are no longer exported (e.g. emptied manual.md)
        for (const p of localByDir.get(dir) || []) {
            if (!server.files[p]) {
                removeFile(root, p)
                delete state.files[p]
            }
        }
        for (const p of serverPaths) {
            if (!local[p] || !server.files[p].equals(local[p])) writeFile(root, p, server.files[p])
            state.files[p] = hashContent(server.files[p])
        }
        const id = entryId(server.files, dir)
        if (id) {
            (idsByType[typeOf(dir)] = idsByType[typeOf(dir)] || []).push(id)
        }
        written.push(dir)
        progress.detail(`${written.length}/${dirs.length}`)
    }

    // baseline of the server for the written entries
    for (const type of Object.keys(idsByType)) {
        const serverState = readJsonBuffer(server.files[type + '/' + ZIP_STATE_FILE] || Buffer.from(''), null)
        if (!serverState || !serverState.items) continue
        const items = {...(readBaseline(root, state, type) || {}).items}
        for (const id of idsByType[type]) {
            if (serverState.items[id]) {
                items[id] = serverState.items[id]
            }
        }
        writeBaseline(root, state, type, {...serverState, items})
    }
    state.hashes = state.hashes || {}
    for (const dir of written) state.hashes[dir] = hashes[dir]
    return written
}

const groupByDir = (paths) => {
    const byDir = new Map()
    for (const p of paths) {
        const dir = dirOf(p)
        if (!byDir.has(dir)) byDir.set(dir, [])
        byDir.get(dir).push(p)
    }
    return byDir
}

const readLocalFilesOfEntries = (root, dirs) => {
    const files = {}
    for (const dir of dirs) {
        const abs = path.join(root, dir)
        if (!fs.existsSync(abs)) continue
        for (const entry of fs.readdirSync(abs, {withFileTypes: true})) {
            if (entry.isFile() && !entry.name.startsWith('.')) {
                files[dir + '/' + entry.name] = fs.readFileSync(path.join(abs, entry.name))
            }
        }
    }
    return files
}

/**
 * AGENTS.md, CLAUDE.md, README.md, _lunuc/ and the README.md of the type folders: always the
 * version of the server (not imported)
 * @returns {path: sha1} the written files, so that cleanup only removes what pull has written
 */
const writeGuideFiles = (root, server) => {
    const written = {}
    for (const p of Object.keys(server.files)) {
        const isRootFile = !p.includes('/')
        const isGuide = p.startsWith('_lunuc/')
        const isTypeReadme = p.split('/').length === 2 && baseName(p) === 'README.md'
        if (isRootFile || isGuide || isTypeReadme) {
            writeFile(root, p, server.files[p])
            written[p] = hashContent(server.files[p])
        }
    }
    return written
}

/**
 * gets the entries that are new or changed on the server (force: all, also locally changed ones)
 * @returns {written: [dir], unchanged: number of entries that did not have to be loaded, keptLocal: [dir],
 *           localOnly: [dir], emptied: all files of the last pull were gone}
 */
export const pull = async ({root, host, patterns, force = false, progress = noProgress}) => {
    const state = readState(root)
    const server = await fetchServerEntries(host, progress)
    const match = entryMatcher(patterns)
    progress.step('Lokale Dateien vergleichen')
    state.folders = [...new Set([...(state.folders || []), ...server.folders])].sort()
    let changes = localChanges(root, state)
    // not a single file of the last pull is left: the folder was emptied, that is no local change to protect
    const tracked = Object.keys(state.files || {})
    const emptied = tracked.length > 0 && !tracked.some(p => p in changes.local)
    if (emptied) {
        state.files = {}
        changes = localChanges(root, state)
    }
    const {local, entries: changed} = changes

    const selected = [...server.entries].filter(match).sort()
    const keptLocal = force ? [] : selected.filter(dir => changed.has(dir))
    // same hash as at the last pull and not changed here: the files are those of the server
    state.folders.forEach(type => readBaseline(root, state, type))
    const known = entryDirsOf(Object.keys(state.files)), {hashes = {}} = state
    const upToDate = new Set(server.hashes && !force ? selected.filter(dir => known.has(dir) && !changed.has(dir) && hashes[dir] === server.hashes[dir]) : [])
    const toLoad = selected.filter(dir => force || !(changed.has(dir) || upToDate.has(dir)))
    const loaded = server.files ? server :
        await fetchServerFiles(host, {entries: toLoad.length < server.entries.size ? toLoad : undefined, aiGuide: true, progress})

    state.guide = {...state.guide, ...writeGuideFiles(root, loaded)}
    // an entry can be deleted between the two requests: the next pull reports it
    const toWrite = toLoad.filter(dir => loaded.entries.has(dir))
    const written = writeServerEntries(root, loaded, toWrite, state, {local, hashes: server.hashes, progress})

    // entries of earlier pulls that the export no longer has (deleted or renamed on the server)
    const localOnly = [...known].filter(dir => match(dir) && !server.entries.has(dir) && !changed.has(dir))

    saveState(root, state)
    return {written, unchanged: upToDate.size, keptLocal, localOnly, emptied, folders: server.folders}
}

/**
 * what "lunuc cleanup" removes: the files of the entries, the baselines and the guide as written by pull. Files that
 * belong to no entry and changed guide files stay.
 * @returns {files: [path], unpushed: Map(dir -> [file changes]) that would be lost, kept: [path], folders: [type folders]}
 */
export const planCleanup = (root) => {
    const state = readState(root)
    const {local, entries} = localChanges(root, state)
    const guide = state.guide || {}
    const unpushed = new Map()
    for (const [dir, changes] of entries) {
        // a deleted file is nothing that can get lost
        const lost = changes.filter(change => change.status !== 'deleted')
        if (lost.length) unpushed.set(dir, lost)
    }
    const entryDirs = entryDirsOf([...Object.keys(local), ...Object.keys(state.files || {})])
    const files = [], kept = []
    for (const p of Object.keys(local)) {
        if (p in guide) continue
        const isBaseline = baseName(p) === ZIP_STATE_FILE && p.split('/').length === 2
        const isEntryFile = entryOf(p, entryDirs) !== null
        ;(isBaseline || isEntryFile ? files : kept).push(p)
    }
    for (const p of Object.keys(guide)) {
        const abs = path.join(root, p)
        if (!fs.existsSync(abs)) continue
        (hashContent(fs.readFileSync(abs)) === guide[p] ? files : kept).push(p)
    }
    return {files, unpushed, kept, folders: state.folders || []}
}

/**
 * removes the files of the plan and the state of the last pull, the project stays connected to its host.
 * The state goes last: after an interruption cleanup can run again.
 */
export const cleanup = (root, {files, folders}) => {
    for (const p of files) fs.unlinkSync(path.join(root, p))
    for (const folder of [...folders, '_lunuc']) removeEmptyFolders(path.join(root, folder))
    return removeState(root)
}

/**
 * entries with local changes (optionally limited by patterns)
 */
export const status = (root, patterns) => {
    const state = readState(root)
    const {entries, unknown} = localChanges(root, state)
    const match = entryMatcher(patterns)
    const result = new Map()
    for (const [dir, changes] of entries) {
        if (match(dir)) result.set(dir, changes)
    }
    return {entries: result, unknown}
}

/**
 * builds the zip of the changed entries: all files of the entry folder and the baseline of each type
 * @returns {zip, warnings, count, deletions: [dir] entries marked with "_delete": true}
 */
export const buildPushZip = (root, entries) => {
    const state = readState(root)
    const {local} = localChanges(root, state)
    const files = [], types = new Set(), warnings = []
    for (const [dir, changes] of entries) {
        const entryFiles = Object.keys(local).filter(p => dirOf(p) === dir)
        if (!entryFiles.some(p => ['page.json', 'meta.json'].includes(baseName(p)))) {
            warnings.push(`${dir}: page.json / meta.json fehlt - zum Löschen den Ordner behalten und "_delete": true in page.json / meta.json setzen`)
            continue
        }
        for (const change of changes) {
            if (change.status === 'deleted') {
                warnings.push(`${change.path}: gelöscht - eine fehlende Datei lässt das Feld unverändert, für ein leeres Feld eine leere Datei speichern`)
            }
        }
        entryFiles.forEach(p => files.push({path: p, content: local[p]}))
        types.add(typeOf(dir))
    }
    for (const type of types) {
        const p = type + '/' + ZIP_STATE_FILE
        const abs = path.join(root, p)
        if (fs.existsSync(abs)) {
            files.push({path: p, content: fs.readFileSync(abs)})
        }
    }
    return {zip: files.length ? createZip(files) : null, warnings, count: entries.size,
        deletions: [...entries.keys()].filter(dir => isMarkedForDeletion(local, dir))}
}

/**
 * which pushed entries the import result mentions with a conflict / an error
 * (names: "cmspages/<slug>: conflict, ...", "cronjobs/<folder>: script", errors: "cmspages/<slug>: message")
 */
export const classifyResult = (root, entries, result) => {
    const state = readState(root)
    const {local} = localChanges(root, state)
    const labels = new Map()
    for (const dir of entries.keys()) {
        labels.set(dir, entryLabel(local, dir))
    }
    const mentions = (text, label) => text === label || text.startsWith(label + ': ') || text.startsWith(label + ' (')
    const conflicts = [], failed = [], created = [], deleted = []
    for (const [dir, label] of labels) {
        const names = (result.names || []).filter(n => mentions(n, label))
        const errors = (result.errors || []).filter(e => mentions(e, label))
        if (names.some(n => /conflict/.test(n.substring(label.length)))) conflicts.push(dir)
        else if (errors.length || names.some(n => /no permission|not allowed/.test(n))) failed.push(dir)
        if (names.some(n => /^(: created|\s\(new\))/.test(n.substring(label.length)))) created.push(dir)
        // "_delete": true - deleted on the server (or already gone): the local folder is removed
        else if (names.some(n => /^: (deleted|already deleted)\b/.test(n.substring(label.length))) && !conflicts.includes(dir) && !failed.includes(dir)) deleted.push(dir)
    }
    return {conflicts, failed, created, deleted, labels}
}

/**
 * after a push: the written entries are pulled again (new baseline, values as the server stores them).
 * Entries with a conflict or an error keep their local files and baseline.
 * @returns {refreshed: [dir], moved: [{from, to}], missing: [dir]}
 */
export const refreshAfterPush = async ({root, host, entries, classified, progress = noProgress}) => {
    const deleted = classified.deleted || []
    const skip = new Set([...classified.conflicts, ...classified.failed, ...deleted])
    const pushed = [...entries.keys()].filter(dir => !skip.has(dir))
    // folder and name: the server may have another folder for a new page (from the slug)
    const names = [...new Set(pushed.flatMap(dir => [dir, classified.labels.get(dir)]))]
    const server = pushed.length ? await fetchServerFiles(host, {entries: names, progress}) : {files: {}, folders: [], entries: new Set()}
    const state = readState(root)
    const removed = removeDeletedEntries(root, state, deleted)
    const toWrite = [], moved = [], missing = []
    for (const dir of pushed) {
        if (server.entries.has(dir)) {
            toWrite.push(dir)
            continue
        }
        // new entry, the server named the folder differently (e.g. page folder from the slug)
        const label = classified.labels.get(dir)
        const serverDir = [...server.entries].find(d => entryLabel(server.files, d) === label)
        if (serverDir) {
            toWrite.push(serverDir)
            moved.push({from: dir, to: serverDir})
        } else {
            missing.push(dir)
        }
    }
    state.folders = [...new Set([...(state.folders || []), ...server.folders])].sort()
    const refreshed = writeServerEntries(root, server, toWrite, state, {progress})
    for (const {from} of moved) {
        for (const p of Object.keys(state.files)) {
            if (dirOf(p) === from) delete state.files[p]
        }
        const abs = path.join(root, from)
        if (fs.existsSync(abs)) {
            for (const name of fs.readdirSync(abs)) {
                if (fs.statSync(path.join(abs, name)).isFile()) removeFile(root, from + '/' + name)
            }
        }
    }
    saveState(root, state)
    return {refreshed, moved, missing, removed}
}

/**
 * entries deleted on the server ("_delete": true): local files, tracked hashes and baseline are removed
 * @returns [dir]
 */
const removeDeletedEntries = (root, state, dirs) => {
    if (!dirs.length) return []
    const {local} = localChanges(root, state)
    const idsByType = {}
    for (const dir of dirs) {
        const id = entryId(local, dir)
        if (id) (idsByType[typeOf(dir)] = idsByType[typeOf(dir)] || []).push(id)
        for (const p of Object.keys(local).filter(p => dirOf(p) === dir)) removeFile(root, p)
        for (const p of Object.keys(state.files)) {
            if (dirOf(p) === dir) delete state.files[p]
        }
    }
    for (const type of Object.keys(idsByType)) {
        const localState = readBaseline(root, state, type)
        if (!localState || !localState.items) continue
        idsByType[type].forEach(id => delete localState.items[id])
        writeBaseline(root, state, type, localState)
    }
    return dirs
}

export {importAll}
