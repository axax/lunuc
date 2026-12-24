/**
 * Exports entries of types that contain scripts (CronJob, Hook, Api, BotCommand, ...) or other
 * code-like fields (GenericDataDefinition structure) as files, so they can be edited with
 * an editor or an AI. One folder per entry:
 *
 *   <dir>/<name>/script.js       the script (script.py for Python cronjobs)
 *   <dir>/<name>/structure.json  the structure of a GenericDataDefinition
 *   <dir>/<name>/meta.json       all other attributes, ids as {"$oid": "..."}
 *
 * Usage in a cronjob:
 *   const {exportTypeScriptsToDirectory} = await requireAsync('@api/util/typeScriptFiles.mjs')
 *   await exportTypeScriptsToDirectory({db: this.db, context: this.context, type: 'CronJob', dir: './dbscripts/cronjobs'})
 */
import fs from 'fs'
import path from 'path'
import {ObjectId} from 'mongodb'
import Util from './index.mjs'
import {createMatchForCurrentUser, userCanUpdateDoc, userCanCreate, userCanDeleteDoc, filterReadableIds} from './dbquery.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../util/capabilities.mjs'
import {toPlainJson, fromPlainJson, stableJson} from './plainJson.mjs'
import {readExportState, writeExportState, hashFields, hashValue, threeWayDiff, createZipExportStateFile} from './exportState.mjs'
import GenericResolver from '../resolver/generic/genericResolver.mjs'
import {isExtensionEnabled} from '../../gensrc/extensions-private.mjs'
import {getType, getRuntimeFields} from '../../util/types.mjs'
import {getImportKey, importKeyMatch, importKeyLabel} from './importKey.mjs'
import {DELETE_MARKER, isMarkedForDeletion, checkMarkedDeletion} from './importDelete.mjs'

export const META_FILE = 'meta.json'

/**
 * per type: which field names the folder, which fields are scripts and which fields must
 * never end up in a file (secrets). extension: the type only exists if that extension is enabled
 */
export const TYPE_SCRIPT_DEFINITIONS = {
    CronJob: {
        folderFields: ['name'],
        scripts: [{field: 'script', file: (item) => item.scriptLanguage === 'Python' ? 'script.py' : 'script.js'}]
    },
    Hook: {
        folderFields: ['name', 'hook'],
        scripts: [{field: 'script', file: () => 'script.js'}]
    },
    Api: {
        folderFields: ['slug', 'name'],
        scripts: [{field: 'script', file: () => 'script.js'}],
        secretFields: ['baPassword']
    },
    GenericDataDefinition: {
        folderFields: ['name'],
        // stored as object, written as formatted json (the resolver parses the text on save)
        scripts: [{field: 'structure', file: () => 'structure.json'}]
    },
    BotCommand: {
        extension: 'bot',
        folderFields: ['name'],
        scripts: [{field: 'script', file: () => 'script.js'}]
    }
}

/**
 * the types of TYPE_SCRIPT_DEFINITIONS that exist on this installation (extension enabled)
 */
export const getTypeScriptTypes = () => Object.keys(TYPE_SCRIPT_DEFINITIONS).filter(type => {
    const extension = TYPE_SCRIPT_DEFINITIONS[type].extension
    return !extension || isExtensionEnabled(extension)
})

// files written for the script fields, removed together with meta.json for stale entries
const SCRIPT_FILE_RE = /^(script\.(js|py)|structure\.json)$/

/**
 * text of a script field as it is written to the file. Object fields (e.g. structure)
 * become formatted json - the same text the export state is hashed with
 */
const scriptText = (item, field) => {
    const value = item[field]
    if (value === null || value === undefined) {
        return ''
    }
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

const README = (type) => `# ${type} export

One folder per ${type} entry.

| File | Content |
|---|---|
| script.js / script.py / structure.json | the script (structure for GenericDataDefinition) |
| meta.json | all other attributes (ids as \`{"$oid": "..."}\`, dates as \`{"$date": "..."}\`) |

\`_id\` in meta.json identifies the entry. Secrets (e.g. passwords) are not exported.
`

// never compared or imported
const INFO_FIELDS = ['_id', 'createdBy', 'modifiedAt']

/**
 * fields with "typeFiles": false in the build.json of the type (e.g. CronJob.lastRunAt):
 * runtime state, not written to the files, not compared and not imported
 */
const ignoredFields = getRuntimeFields
const SECRET_PLACEHOLDER = '*** not exported ***'

/**
 * existing entry with the import key of the values (see importKey.mjs), for files without a usable _id
 * @returns {doc, label} doc null if there is none or the type has no import key
 * @throws if several entries match or the user may not read the one that matches
 */
const findByImportKey = async ({db, context, type, values}) => {
    const keyFields = getImportKey(getType(type))
    const match = importKeyMatch(keyFields, values)
    if (!match) {
        return {doc: null}
    }
    const label = importKeyLabel(keyFields, values)
    const docs = await db.collection(type).find(match).limit(2).toArray()
    if (docs.length === 0) {
        return {doc: null, label}
    }
    if (docs.length > 1) {
        throw new Error(`several entries with ${label} - add the _id of the right one to ${META_FILE}`)
    }
    const readable = await filterReadableIds({db, context, typeName: type, ids: [docs[0]._id]})
    if (!readable.has(docs[0]._id.toString())) {
        throw new Error(`an entry with ${label} exists that you have no access to`)
    }
    return {doc: docs[0], label}
}

/**
 * fields whose value in the files differs from the database (without baseline: the files win)
 */
const fieldsChangedAgainstDb = (values, dbValues) => Object.keys(values).filter(field =>
    stableJson(values[field] === undefined ? null : values[field]) !== stableJson(dbValues[field] === undefined ? null : dbValues[field]))

/**
 * values of an entry in the representation of the files (plain json, scripts as text).
 * Secret fields are left out, they are never imported
 */
const comparableValues = (type, item) => {
    const definition = TYPE_SCRIPT_DEFINITIONS[type]
    const scriptFields = definition.scripts.map(s => s.field)
    const secretFields = definition.secretFields || []
    const ignored = ignoredFields(type)
    const values = {}
    scriptFields.forEach(field => values[field] = scriptText(item, field))
    Object.keys(item).forEach(key => {
        if (INFO_FIELDS.indexOf(key) < 0 && scriptFields.indexOf(key) < 0 && secretFields.indexOf(key) < 0 && ignored.indexOf(key) < 0 && !key.startsWith('_')) {
            values[key] = toPlainJson(item[key])
        }
    })
    return values
}

const sanitizeSegment = s => String(s).trim().replace(/[^A-Za-z0-9._\-äöüÄÖÜ]/g, '_').replace(/^\.+/, '_')

const folderForItem = (item, definition) => {
    for (const field of definition.folderFields) {
        const value = item[field]
        if (value && typeof value === 'string' && value.trim()) {
            const segments = value.split('/').map(sanitizeSegment).filter(s => s && s !== '.' && s !== '..')
            if (segments.length) {
                return segments.join('/')
            }
        }
    }
    return item._id.toString()
}

const assertInside = (root, target) => {
    if (target !== root && !target.startsWith(root + path.sep)) {
        throw new Error(`path "${target}" is outside of "${root}"`)
    }
}

/**
 * the folder of every item in the export, in the order of the items (needs _id and the folderFields)
 */
export const typeItemFolders = (type, items) => {
    const usedFolders = {}
    return items.map(item => {
        let folder = folderForItem(item, TYPE_SCRIPT_DEFINITIONS[type])
        if (usedFolders[folder]) {
            // same name twice: the id keeps the folder stable between exports
            folder = folder + '_' + item._id.toString()
        }
        usedFolders[folder] = true
        return folder
    })
}

/**
 * @param folders folder of every item if the items are only a part of the export (see typeItemFolders)
 * @returns [{path, content, _id}] - one meta.json and the script files per item
 */
export const typeItemsToFiles = (type, items, {folders} = {}) => {
    const definition = TYPE_SCRIPT_DEFINITIONS[type]
    if (!definition) {
        throw new Error(`no script definition for type ${type}`)
    }
    const scriptFields = definition.scripts.map(s => s.field)
    const secretFields = definition.secretFields || []
    const ignored = ignoredFields(type)
    const itemFolders = folders || typeItemFolders(type, items)
    const files = []

    items.forEach((item, i) => {
        const folder = itemFolders[i]

        const meta = {_id: item._id.toString()}
        Object.keys(item).forEach(key => {
            if (key === '_id' || scriptFields.indexOf(key) >= 0 || ignored.indexOf(key) >= 0) {
                return
            }
            meta[key] = secretFields.indexOf(key) >= 0 ? (item[key] ? SECRET_PLACEHOLDER : item[key]) : toPlainJson(item[key])
        })
        files.push({path: folder + '/' + META_FILE, content: JSON.stringify(meta, null, 2) + '\n', _id: meta._id})

        definition.scripts.forEach(({field, file}) => {
            files.push({path: folder + '/' + file(item), content: scriptText(item, field)})
        })
    })
    if (items.length > 0) {
        files.push({path: 'README.md', content: README(type)})
    }
    return files
}

/**
 * baseline of a zip export (see ZIP_EXPORT_STATE_FILE in exportState.mjs): same hashes as the
 * directory export, so importTypeScriptFiles can tell changes in the zip from changes in the admin
 * @returns {path, content}
 */
export const typeItemsToExportStateFile = (type, items) => {
    const scriptFields = TYPE_SCRIPT_DEFINITIONS[type].scripts.map(s => s.field)
    const stateItems = {}
    items.forEach(item => {
        stateItems[item._id.toString()] = {fields: hashFields(comparableValues(type, item), scriptFields)}
    })
    return createZipExportStateFile(type, stateItems)
}

const findManagedFolders = (root, dir, result) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
            continue
        }
        const abs = path.join(dir, entry.name)
        const metaFile = path.join(abs, META_FILE)
        if (fs.existsSync(metaFile)) {
            try {
                const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
                if (meta && meta._id) {
                    result.push({abs, _id: meta._id})
                }
            } catch (e) {
            }
        }
        findManagedFolders(root, abs, result)
    }
    return result
}

/**
 * writes all entries of a type into dir
 * @param removeStale removes folders of entries that no longer exist. Only folders with a
 *        meta.json written by this export are touched, the known files are deleted and the
 *        folder itself only if it is empty afterwards
 */
/**
 * values of an exported folder as they are in the files
 * @returns {_id, fileValues, errors}
 */
const readLocalEntry = (folder, definition, ignored = []) => {
    const scriptFields = definition.scripts.map(s => s.field)
    const secretFields = definition.secretFields || []
    const meta = JSON.parse(fs.readFileSync(path.join(folder, META_FILE), 'utf8'))
    const fileValues = {}, errors = []
    Object.keys(meta).forEach(key => {
        if (INFO_FIELDS.indexOf(key) >= 0 || secretFields.indexOf(key) >= 0 || scriptFields.indexOf(key) >= 0 || ignored.indexOf(key) >= 0 || key === DELETE_MARKER) {
            return
        }
        if (key.startsWith('_') || key.startsWith('$') || key.indexOf('.') >= 0) {
            errors.push(`attribute "${key}" is not allowed, ignored`)
            return
        }
        fileValues[key] = meta[key]
    })
    definition.scripts.forEach(({field, file}) => {
        // the file name depends on the values in meta.json (e.g. scriptLanguage)
        const scriptFile = path.join(folder, file(fromPlainJson(fileValues)))
        if (fs.existsSync(scriptFile)) {
            fileValues[field] = fs.readFileSync(scriptFile, 'utf8')
        }
    })
    return {_id: meta._id, fileValues, errors, markedForDeletion: isMarkedForDeletion(meta)}
}

/**
 * removes the files of an entry folder (meta.json and the script files), then the folder and its
 * parents as long as they are empty. Other files are never touched.
 */
const removeEntryFolder = (root, folder, definition, fileValues) => {
    const files = [META_FILE, ...definition.scripts.map(({file}) => file(fromPlainJson(fileValues)))]
    files.forEach(file => {
        const absFile = path.join(folder, file)
        if (fs.existsSync(absFile)) {
            fs.unlinkSync(absFile)
        }
    })
    let absFolder = folder
    while (absFolder !== root && absFolder.startsWith(root + path.sep) && fs.existsSync(absFolder) && fs.readdirSync(absFolder).length === 0) {
        fs.rmdirSync(absFolder)
        absFolder = path.dirname(absFolder)
    }
}

/**
 * entry marked with "_delete": true (see importDelete.mjs)
 * @param doc the entry in the db or null
 * @param base baseline {field: hash} or null
 * @returns {status: 'deleted' | 'gone' | 'conflict', text}
 */
const deleteMarkedEntry = async ({db, context, type, doc, base, scriptFields, dryRun, force}) => {
    if (!doc) {
        return {status: 'gone', text: 'already deleted'}
    }
    const check = checkMarkedDeletion({dbValues: comparableValues(type, doc), base, codeFields: scriptFields, force})
    if (!check.ok) {
        return {status: 'conflict', text: check.text}
    }
    if (dryRun) {
        if (!await userCanDeleteDoc({db, context, typeName: type, _id: doc._id})) {
            throw new Error('no permission to delete')
        }
    } else {
        // triggers typeDeleted_<type>, so cronjobs, hooks and apis are unloaded
        await GenericResolver.deleteEnity(db, context, type, {_id: doc._id.toString()})
    }
    return {status: 'deleted', text: 'deleted' + (check.text ? ' (' + check.text + ')' : '')}
}

const sameHashes = (a, b) => {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

/**
 * true if a file of the entry was changed since the last export / import
 */
const isLocallyModified = (fileValues, base, scriptFields) => Object.keys(fileValues).some(field => {
    const isCode = scriptFields.indexOf(field) >= 0
    return hashValue(fileValues[field], isCode) !== (base[field] !== undefined ? base[field] : hashValue(null, isCode))
})

/**
 * writes all entries of a type into dir.
 * Entries whose files were changed since the last export and not imported yet are not
 * overwritten (reported as keptLocal), unless force is set.
 */
export const exportTypeScriptsToDirectory = async ({db, context, type, dir, filter = {}, removeStale = false, force = false}) => {
    if (!dir) {
        throw new Error('dir is missing')
    }
    const root = path.resolve(path.isAbsolute(dir) ? dir : path.join(path.resolve(), dir))

    let match = {...filter}
    if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        match = {$and: [match, await createMatchForCurrentUser({typeName: type, db, context})]}
    }
    const items = await db.collection(type).find(match).sort({_id: 1}).toArray()

    const definition = TYPE_SCRIPT_DEFINITIONS[type]
    if (!definition) {
        throw new Error(`no script definition for type ${type}`)
    }
    const scriptFields = definition.scripts.map(s => s.field)
    const state = readExportState(root)

    // do not overwrite local changes that were not imported yet
    const keptLocal = []
    if (!force && fs.existsSync(root)) {
        for (const folder of readEntryFolders(root, [])) {
            try {
                const {_id, fileValues} = readLocalEntry(folder, definition, ignoredFields(type))
                const itemState = _id && state.items[_id]
                if (itemState && isLocallyModified(fileValues, itemState.fields, scriptFields)) {
                    keptLocal.push(_id)
                }
            } catch (e) {
            }
        }
    }
    const itemsToWrite = items.filter(item => keptLocal.indexOf(item._id.toString()) < 0)
    const files = typeItemsToFiles(type, itemsToWrite)

    let removed = 0
    if (removeStale && fs.existsSync(root)) {
        const ids = new Set(items.map(i => i._id.toString()))
        findManagedFolders(root, root, []).forEach(({abs, _id}) => {
            if (!ids.has(_id)) {
                for (const name of fs.readdirSync(abs)) {
                    if (name === META_FILE || SCRIPT_FILE_RE.test(name)) {
                        fs.unlinkSync(path.join(abs, name))
                    }
                }
                if (fs.readdirSync(abs).length === 0) {
                    fs.rmdirSync(abs)
                }
                removed++
            }
        })
    }

    // script.js <-> script.py may change with the script language
    const folders = new Set(files.filter(f => f.path.endsWith('/' + META_FILE)).map(f => path.dirname(f.path)))
    folders.forEach(folder => {
        const absFolder = path.join(root, folder)
        assertInside(root, absFolder)
        ;['script.js', 'script.py'].forEach(name => {
            const absFile = path.join(absFolder, name)
            if (fs.existsSync(absFile)) {
                fs.unlinkSync(absFile)
            }
        })
    })

    files.forEach(file => {
        const absFile = path.join(root, file.path)
        assertInside(root, absFile)
        fs.mkdirSync(path.dirname(absFile), {recursive: true})
        fs.writeFileSync(absFile, file.content, 'utf8')
    })

    // baseline for importChangedTypeScriptsFromDirectory
    state.type = type
    itemsToWrite.forEach(item => {
        state.items[item._id.toString()] = {fields: hashFields(comparableValues(type, item), scriptFields)}
    })
    writeExportState(root, state)

    return {type, dir: root, items: itemsToWrite.length, files: files.length, removed, keptLocal: keptLocal.length}
}


const readEntryFolders = (dir, result) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
            continue
        }
        const abs = path.join(dir, entry.name)
        if (fs.existsSync(path.join(abs, META_FILE))) {
            result.push(abs)
        }
        readEntryFolders(abs, result)
    }
    return result
}

/**
 * imports only what was changed in the files since the last export (three way compare,
 * see exportState.mjs). Entries that were deleted in the admin are skipped.
 *
 * New entries (createMissing): a folder whose meta.json has no _id, or an _id that is neither
 * in the database nor in the export state (never exported = new, not deleted), is created -
 * unless an entry with the same import key exists (importKey in build.json, see importKey.mjs):
 * that one is updated (the files win) and its _id is written to meta.json.
 * A generated _id is written back to meta.json, the export state gets the baseline, so the
 * next import / export treats the entry like any other.
 * Without createMissing such folders are skipped as before.
 */
export const importChangedTypeScriptsFromDirectory = async ({db, context, type, dir, dryRun = false, force = false, createMissing = false}) => {
    const definition = TYPE_SCRIPT_DEFINITIONS[type]
    if (!definition) {
        throw new Error(`no script definition for type ${type}`)
    }
    const root = path.resolve(path.isAbsolute(dir) ? dir : path.join(path.resolve(), dir))
    const result = {type, created: 0, updated: 0, deleted: 0, unchanged: 0, conflicts: 0, skipped: 0, details: [], errors: []}
    if (!fs.existsSync(root)) {
        result.errors.push(`${root} does not exist`)
        return result
    }
    const scriptFields = definition.scripts.map(s => s.field)
    const secretFields = definition.secretFields || []
    const state = readExportState(root)
    // the state file is only written if something changed
    let stateChanged = false
    // entries whose files are unchanged since the last export / import: nothing to import,
    // whatever the db says (three way: file == base -> keep the db). They are not loaded from
    // the db, one query after the loop checks that they still exist.
    const untouched = []

    for (const folder of readEntryFolders(root, [])) {
        const label = path.relative(root, folder)
        try {
            const local = readLocalEntry(folder, definition, ignoredFields(type))
            const meta = {_id: local._id}
            local.errors.forEach(e => result.errors.push(`${label}: ${e}`))
            const hasValidId = meta._id && ObjectId.isValid(meta._id)
            if (meta._id && !hasValidId) {
                result.skipped++
                result.details.push(label + ': invalid _id in meta.json, skipped')
                continue
            }
            if (local.markedForDeletion) {
                // "_delete": true - matched by _id, without one by the import key
                let doc = hasValidId ? await db.collection(type).findOne({_id: new ObjectId(meta._id)}) : null
                if (!doc && !(hasValidId && state.items[meta._id])) {
                    doc = (await findByImportKey({db, context, type, values: local.fileValues})).doc
                }
                const docId = doc ? doc._id.toString() : meta._id
                const itemState = docId ? state.items[docId] : null
                const done = await deleteMarkedEntry({
                    db, context, type, doc, base: itemState ? itemState.fields : null, scriptFields, dryRun, force
                })
                if (done.status === 'conflict') {
                    result.conflicts++
                } else {
                    if (done.status === 'deleted') {
                        result.deleted++
                    } else {
                        result.skipped++
                    }
                    if (!dryRun) {
                        removeEntryFolder(root, folder, definition, local.fileValues)
                        if (docId && state.items[docId]) {
                            delete state.items[docId]
                            stateChanged = true
                        }
                    }
                }
                result.details.push(label + ': ' + done.text + (done.status !== 'conflict' && !dryRun ? ', folder removed' : ''))
                continue
            }
            const itemState = hasValidId ? state.items[meta._id] : null
            if (itemState && !isLocallyModified(local.fileValues, itemState.fields, scriptFields)) {
                untouched.push({label, _id: meta._id})
                continue
            }
            if (!itemState) {
                const exists = hasValidId && await db.collection(type).findOne({_id: new ObjectId(meta._id)}, {projection: {_id: 1}})
                if (!exists) {
                    // no usable _id: an entry with the same import key (e.g. slug of an Api) is updated
                    // instead of creating a second one, its _id is written to meta.json
                    const found = await findByImportKey({db, context, type, values: local.fileValues})
                    if (found.doc) {
                        const docId = found.doc._id.toString()
                        if (!await userCanUpdateDoc({db, context, typeName: type, _id: found.doc._id})) {
                            throw new Error('no permission to update')
                        }
                        const changedFields = fieldsChangedAgainstDb(local.fileValues, comparableValues(type, found.doc))
                        if (!dryRun) {
                            if (changedFields.length) {
                                const data = {}
                                changedFields.forEach(field => {
                                    data[field] = scriptFields.indexOf(field) >= 0 ? local.fileValues[field] : fromPlainJson(local.fileValues[field])
                                })
                                await GenericResolver.updateEntity(db, context, type, {_id: docId, ...data})
                            }
                            const metaFile = path.join(folder, META_FILE)
                            const metaJson = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
                            delete metaJson._id
                            fs.writeFileSync(metaFile, JSON.stringify({_id: docId, ...metaJson}, null, 2) + '\n', 'utf8')
                            const updated = await db.collection(type).findOne({_id: found.doc._id})
                            if (updated) {
                                state.items[docId] = {fields: hashFields(comparableValues(type, updated), scriptFields)}
                                stateChanged = true
                            }
                        }
                        if (changedFields.length) {
                            result.updated++
                        } else {
                            result.unchanged++
                        }
                        result.details.push(label + ': existing entry with ' + found.label + (changedFields.length ? ', ' + changedFields.join(', ') : ', unchanged') +
                            (dryRun ? '' : ' (_id ' + docId + ' written to meta.json)'))
                        continue
                    }
                }
                if (!createMissing || exists) {
                    result.skipped++
                    result.details.push(label + (hasValidId ? ': no export baseline, skipped (run the export first)' : ': _id missing in meta.json, skipped'))
                    continue
                }
                // new entry: never exported and not in the database
                if (!await userCanCreate({db, context, typeName: type})) {
                    throw new Error('no permission to create')
                }
                const newId = hasValidId ? new ObjectId(meta._id) : new ObjectId()
                if (!dryRun) {
                    const data = {}
                    Object.keys(local.fileValues).forEach(field => {
                        data[field] = scriptFields.indexOf(field) >= 0 ? local.fileValues[field] : fromPlainJson(local.fileValues[field])
                    })
                    // triggers typeCreated_<type>, so cronjobs, hooks and apis are registered
                    await GenericResolver.createEntity(db, {context}, type, {_id: newId, ...data})
                    if (!hasValidId) {
                        // write the generated _id back, as first attribute
                        const metaFile = path.join(folder, META_FILE)
                        const metaJson = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
                        delete metaJson._id
                        fs.writeFileSync(metaFile, JSON.stringify({_id: newId.toString(), ...metaJson}, null, 2) + '\n', 'utf8')
                    }
                    const created = await db.collection(type).findOne({_id: newId})
                    if (created) {
                        state.items[newId.toString()] = {fields: hashFields(comparableValues(type, created), scriptFields)}
                        stateChanged = true
                    }
                }
                result.created++
                result.details.push(label + ': created' + (hasValidId ? '' : dryRun ? ' (new _id)' : ' (_id ' + newId.toString() + ' written to meta.json)'))
                continue
            }
            const doc = await db.collection(type).findOne({_id: new ObjectId(meta._id)})
            if (!doc) {
                result.skipped++
                result.details.push(label + ': deleted in the admin, skipped')
                continue
            }
            const fileValues = local.fileValues

            const diff = threeWayDiff({
                fileValues,
                dbValues: comparableValues(type, doc),
                base: itemState.fields,
                codeFields: scriptFields,
                force
            })
            const changedFields = Object.keys(diff.changed)
            if (diff.conflicts.length) {
                result.conflicts++
                result.details.push(label + ': conflict, changed in file and admin: ' + diff.conflicts.join(', '))
            }
            if (changedFields.length === 0) {
                if (!diff.conflicts.length) {
                    result.unchanged++
                }
            } else {
                if (!dryRun) {
                    const data = {}
                    changedFields.forEach(field => {
                        data[field] = scriptFields.indexOf(field) >= 0 ? diff.changed[field] : fromPlainJson(diff.changed[field])
                    })
                    // triggers typeUpdated_<type>, so cronjobs, hooks and apis are reloaded
                    await GenericResolver.updateEntity(db, context, type, {_id: meta._id, ...data})
                }
                result.updated++
                result.details.push(label + ': ' + changedFields.join(', ') +
                    (diff.forced.length ? ' (forced, admin changes overwritten: ' + diff.forced.join(', ') + ')' : ''))
            }
            if (!dryRun && !sameHashes(diff.base, itemState.fields)) {
                state.items[meta._id] = {fields: diff.base}
                stateChanged = true
            }
        } catch (e) {
            result.errors.push(`${label}: ${e.message}`)
        }
    }
    if (untouched.length) {
        const existingIds = new Set()
        const docs = await db.collection(type).find({_id: {$in: untouched.map(u => new ObjectId(u._id))}}, {projection: {_id: 1}}).toArray()
        docs.forEach(doc => existingIds.add(doc._id.toString()))
        untouched.forEach(({label, _id}) => {
            if (existingIds.has(_id)) {
                result.unchanged++
            } else {
                result.skipped++
                result.details.push(label + ': deleted in the admin, skipped')
            }
        })
    }
    if (!dryRun && stateChanged) {
        state.type = type
        writeExportState(root, state)
    }
    return result
}

/**
 * loads the entries (with the rights of the user) for the zip export
 */
export const getTypeScriptItems = async ({db, context, type, ids, all = false}) => {
    // all: every entry the user may see (export of everything), otherwise only the given ids
    let match = all ? {} : {_id: {$in: (ids || []).filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))}}
    if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        const accessMatch = await createMatchForCurrentUser({typeName: type, db, context})
        if (!accessMatch) {
            // no read access to the type
            return []
        }
        match = {$and: [match, accessMatch]}
    }
    return db.collection(type).find(match).sort({_id: 1}).toArray()
}

/**
 * imports files of an export (e.g. from a zip): [{path, content}]. Every folder with a meta.json is
 * one entry, matched by the _id in meta.json, without a usable _id by the import key of the type
 * (importKey in build.json, see importKey.mjs). Changed fields are written (scripts and attributes),
 * an entry that does not exist is created (with the _id of meta.json, if any) if createMissing is set.
 * Secret fields, info fields (createdBy, modifiedAt) and fields with "typeFiles": false are never imported.
 *
 * baseline ({_id: {fields}} of the zip, see takeZipExportState): entries with a baseline are compared
 * three way like the directory import - a field changed in the zip and in the admin since the export
 * is a conflict and not written (force: the zip wins). Entries without baseline: the zip wins.
 * @returns {created, updated, unchanged, skipped, conflicts, names, errors}
 */
export const importTypeScriptFiles = async ({db, context, type, files, dryRun = false, createMissing = true, baseline = null, force = false}) => {
    const definition = TYPE_SCRIPT_DEFINITIONS[type]
    if (!definition) {
        throw new Error(`no script definition for type ${type}`)
    }
    const scriptFields = definition.scripts.map(s => s.field)
    const secretFields = definition.secretFields || []
    const ignored = ignoredFields(type)
    const result = {created: 0, updated: 0, deleted: 0, unchanged: 0, skipped: 0, conflicts: 0, names: [], errors: []}

    const byPath = {}
    files.forEach(f => byPath[f.path] = f.content)
    const folders = files.filter(f => f.path === META_FILE || f.path.endsWith('/' + META_FILE))
        .map(f => f.path.substring(0, f.path.length - META_FILE.length).replace(/\/$/, ''))

    // existing entries: one query for all, and only the ones the user may read are compared
    // (otherwise the result would tell something about entries of other users)
    const metaIds = folders.map(folder => {
        try {
            const id = JSON.parse(byPath[(folder ? folder + '/' : '') + META_FILE])._id
            return id && ObjectId.isValid(id) ? new ObjectId(id) : null
        } catch (e) {
            return null // reported in the loop
        }
    }).filter(id => id)
    const docsById = {}
    if (metaIds.length) {
        (await db.collection(type).find({_id: {$in: metaIds}}).toArray()).forEach(doc => docsById[doc._id.toString()] = doc)
    }
    const readableIds = await filterReadableIds({
        db, context, typeName: type, ids: Object.values(docsById).map(doc => doc._id)
    })

    for (const folder of folders) {
        const label = folder || '.'
        try {
            const meta = JSON.parse(byPath[(folder ? folder + '/' : '') + META_FILE])
            const values = {}
            Object.keys(meta).forEach(key => {
                if (INFO_FIELDS.indexOf(key) >= 0 || secretFields.indexOf(key) >= 0 || scriptFields.indexOf(key) >= 0 || ignored.indexOf(key) >= 0) {
                    return
                }
                if (key === DELETE_MARKER) {
                    return
                }
                if (key.startsWith('_') || key.startsWith('$') || key.indexOf('.') >= 0) {
                    result.errors.push(`${label}: attribute "${key}" is not allowed, ignored`)
                    return
                }
                values[key] = meta[key]
            })
            definition.scripts.forEach(({field, file}) => {
                const content = byPath[(folder ? folder + '/' : '') + file(fromPlainJson(values))]
                if (content !== undefined) {
                    values[field] = content
                }
            })

            const _id = meta._id && ObjectId.isValid(meta._id) ? meta._id : null
            let doc = _id ? docsById[new ObjectId(_id).toString()] : null
            if (doc && !readableIds.has(doc._id.toString())) {
                throw new Error('no permission')
            }
            // no usable _id: an entry with the same import key (e.g. slug of an Api) is updated
            // instead of creating a second one (findByImportKey checks the read access)
            let matchedBy = null
            if (!doc) {
                const found = await findByImportKey({db, context, type, values})
                if (found.doc) {
                    doc = found.doc
                    matchedBy = found.label
                }
            }
            const matchedNote = matchedBy ? ' (existing entry with ' + matchedBy + ', no _id in ' + META_FILE + ')' : ''
            if (isMarkedForDeletion(meta)) {
                const itemState = doc && baseline && baseline[doc._id.toString()]
                const done = await deleteMarkedEntry({
                    db, context, type, doc, base: itemState ? itemState.fields : null, scriptFields, dryRun, force
                })
                if (done.status === 'conflict') {
                    result.conflicts++
                } else if (done.status === 'deleted') {
                    result.deleted++
                } else {
                    result.skipped++
                }
                result.names.push(label + ': ' + done.text + (done.status === 'deleted' ? matchedNote : ''))
                continue
            }
            if (!doc) {
                if (!createMissing) {
                    result.skipped++
                    result.names.push(label + ': does not exist, skipped')
                    continue
                }
                if (dryRun) {
                    if (!await userCanCreate({db, context, typeName: type})) {
                        throw new Error('no permission to create')
                    }
                } else {
                    const data = {}
                    Object.keys(values).forEach(field => {
                        data[field] = scriptFields.indexOf(field) >= 0 ? values[field] : fromPlainJson(values[field])
                    })
                    // triggers typeCreated_<type>
                    await GenericResolver.createEntity(db, {context}, type, _id ? {_id: new ObjectId(_id), ...data} : data)
                }
                result.created++
                result.names.push(label + ': created')
                continue
            }
            const dbValues = comparableValues(type, doc)
            const itemState = baseline && baseline[doc._id.toString()]
            let changed, forced = [], conflicts = []
            if (itemState) {
                const diff = threeWayDiff({fileValues: values, dbValues, base: itemState.fields, codeFields: scriptFields, force})
                changed = Object.keys(diff.changed)
                forced = diff.forced
                conflicts = diff.conflicts
            } else {
                changed = Object.keys(values).filter(field =>
                    stableJson(values[field] === undefined ? null : values[field]) !== stableJson(dbValues[field] === undefined ? null : dbValues[field]))
            }
            if (conflicts.length) {
                result.conflicts++
                result.names.push(label + ': conflict, changed in the zip and in the admin since the export: ' + conflicts.join(', '))
            }
            if (changed.length === 0) {
                if (!conflicts.length) {
                    result.unchanged++
                    if (matchedNote) {
                        result.names.push(label + ': unchanged' + matchedNote)
                    }
                }
                continue
            }
            if (dryRun) {
                if (!await userCanUpdateDoc({db, context, typeName: type, _id: doc._id})) {
                    throw new Error('no permission to update')
                }
            } else {
                const data = {}
                changed.forEach(field => {
                    data[field] = scriptFields.indexOf(field) >= 0 ? values[field] : fromPlainJson(values[field])
                })
                // triggers typeUpdated_<type>, so cronjobs, hooks and apis are reloaded
                await GenericResolver.updateEntity(db, context, type, {_id: doc._id.toString(), ...data})
            }
            result.updated++
            result.names.push(label + ': ' + changed.join(', ') + matchedNote +
                (forced.length ? ' (forced, admin changes overwritten: ' + forced.join(', ') + ')' : ''))
        } catch (e) {
            result.errors.push(`${label}: ${e.message}`)
        }
    }
    if (folders.length === 0) {
        result.errors.push(`no ${META_FILE} found`)
    }
    return result
}
