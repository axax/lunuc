/**
 * Export / import of type entries as files in a zip, generic for all types that register a handler
 * (admin: "Export as files (ZIP)" for the selected entries, "Import files (ZIP)" in the actions of the list).
 *
 * Registered by default: the types with scripts of typeScriptFiles.mjs (CronJob, Hook, Api,
 * GenericDataDefinition and BotCommand if the bot extension is enabled).
 * Other types (also from extensions) can be added:
 *
 *   import {registerTypeFiles} from 'api/util/typeFiles.mjs'
 *   registerTypeFiles('MyType', {
 *       capability: 'manage_types',
 *       folder: 'mytypes',    // folder in the zip of "export / import all", default: the type name in lower case
 *       perType: true,        // false: not offered as "Export as files" in the list of the type
 *       aiGuideFiles: () => [{path: 'AGENTS.md', content: '...'}],  // optional: guide for LLMs, added to the root of "export all" if requested
 *       // ids: selected entries, all: every entry the user has access to (export of everything)
 *       // folders (Map _id -> folder, only with ids and entryList): the folders the entries have in the export of everything
 *       exportFiles: async ({db, context, ids, all, folders}) => [{path: 'a/meta.json', content: '...'}],
 *       importFiles: async ({db, context, files, dryRun, createMissing, baseline, force}) => ({created, updated, deleted, unchanged, skipped, conflicts, names, errors}),
 *       // optional: exportFiles adds a baseline (_export-state.json, see exportState.mjs) and importFiles
 *       // compares three way against it (baseline = items of that file or null, force: the zip wins on conflicts)
 *       supportsBaseline: true,
 *       // optional: name of an entry as the import reports it, from its meta.json / page.json
 *       // (default: the folder of the entry). Used to leave out entries deselected in the preview.
 *       entryName: (metaFile) => JSON.parse(metaFile.content).slug,
 *       // optional: how to find the entries without loading their content (see listEntries). Without it everything is
 *       // exported to get single entries. fields: needed for the folder, in the order of the export of everything (sort),
 *       // ignored: fields that are not exported (incl. secrets), folders: folder of every entry, name: field with the name
 *       // as the import reports it, if that is not the folder
 *       entryList: {fields: ['slug'], sort: {slug: 1}, ignored: () => ['html'], folders: (entries) => ['a'], name: 'slug'}
 *   })
 *
 * "Export / import all" (/admin/system, capability export_import_data) uses the same handlers: it
 * exports every type the user has the handler capability for, limited to the entries the user has
 * access to, one folder per type. The import writes through the access rights of the user, too.
 */
import Util from './index.mjs'
import config from '../../gensrc/config.mjs'
import {CAPABILITY_RUN_SCRIPT, CAPABILITY_EXPORT_IMPORT_DATA, CAPABILITY_MANAGE_OTHER_USERS} from '../../util/capabilities.mjs'
import {getRuntimeFields} from '../../util/types.mjs'
import {createMatchForCurrentUser} from './dbquery.mjs'
import {filesToZip, zipToFiles} from './zipFiles.mjs'
import {
    TYPE_SCRIPT_DEFINITIONS, getTypeScriptTypes, typeItemFolders, typeItemsToFiles, typeItemsToExportStateFile, getTypeScriptItems,
    importTypeScriptFiles
} from './typeScriptFiles.mjs'
import {takeZipBaseline, hashString, ZIP_EXPORT_STATE_FILE} from './exportState.mjs'
import {hostruleFilesHandler, HOSTRULE_FILES_TYPE} from './hostruleFiles.mjs'

const handlers = {}

export const registerTypeFiles = (type, handler) => {
    handlers[type] = handler
}

export const getTypeFilesTypes = () => Object.keys(handlers).filter(type => handlers[type].perType !== false)

// types with scripts: the export contains code that runs on the server
getTypeScriptTypes().forEach(type => {
    registerTypeFiles(type, {
        // structure of a GenericDataDefinition is no server script: reading is limited by the entries the
        // user may see, creating needs admin_options and updating the ownership (checked by the resolver)
        capability: type === 'GenericDataDefinition' ? undefined : CAPABILITY_RUN_SCRIPT,
        // same folder names as the cronjob "System: export all dbscripts" writes into ./dbscripts
        folder: type.toLowerCase() + 's',
        supportsBaseline: true,
        entryList: {
            fields: TYPE_SCRIPT_DEFINITIONS[type].folderFields,
            sort: {_id: 1},
            ignored: () => [...getRuntimeFields(type), ...(TYPE_SCRIPT_DEFINITIONS[type].secretFields || [])],
            folders: items => typeItemFolders(type, items)
        },
        exportFiles: async ({db, context, ids, all, folders}) => {
            const items = await getTypeScriptItems({db, context, type, ids, all})
            const files = typeItemsToFiles(type, items, {folders: folders && items.map(item => folders.get(item._id.toString()))})
            if (items.length > 0) {
                files.push(typeItemsToExportStateFile(type, items))
            }
            return files
        },
        importFiles: ({db, context, files, dryRun, createMissing, baseline, force}) =>
            importTypeScriptFiles({db, context, type, files, dryRun, createMissing, baseline, force})
    })
})

// hostrules of the user (files on the server, not in the db): hostrules/<domain>/meta.json, see api/util/hostruleFiles.mjs
registerTypeFiles(HOSTRULE_FILES_TYPE, hostruleFilesHandler)

const handlerFor = async (db, context, type) => {
    const handler = handlers[type]
    if (!handler) {
        throw new Error(`export as files is not available for ${type}`)
    }
    if (handler.capability) {
        await Util.checkIfUserHasCapability(db, context, handler.capability)
    }
    return handler
}

/**
 * @returns {name, count, data (base64 zip)}
 */
export const exportTypeFiles = async ({db, context, type, ids, aiGuide = false}) => {
    const handler = await handlerFor(db, context, type)
    if (!ids || ids.length === 0) {
        throw new Error('ids are required')
    }
    const files = await handler.exportFiles({db, context, ids})
    // one meta.json per entry (handlers of other formats count the ids)
    const count = files.filter(f => /(^|\/)meta\.json$/.test(f.path)).length || ids.length
    if (!files.length) {
        throw new Error('nothing to export')
    }
    if (aiGuide && handler.aiGuideFiles) {
        // markdown files for LLMs (AGENTS.md, CLAUDE.md, reference docs), ignored by the import
        const used = new Set(files.map(f => f.path))
        handler.aiGuideFiles().forEach(f => {
            if (!used.has(f.path)) {
                used.add(f.path)
                files.push(f)
            }
        })
    }
    const date = new Date().toISOString().substring(0, 10)
    return {
        name: `${type.toLowerCase()}-${count}-${date}.zip`,
        count,
        data: (await filesToZip(files)).toString('base64')
    }
}

/**
 * runs the import of one handler: takes the baseline out of the files and passes it on
 * (handlers with supportsBaseline). Without baseline the zip wins, reported as warning.
 * @returns {created, updated, unchanged, skipped, conflicts, names, errors, warnings}
 */
const runHandlerImport = async ({db, context, type, handler, files, dryRun, createMissing, force}) => {
    let warnings = [], baseline = null
    if (handler.supportsBaseline) {
        ({files, baseline, warnings} = takeZipBaseline(files, {type}))
    } else {
        files = files.filter(f => f.path !== ZIP_EXPORT_STATE_FILE && !f.path.endsWith('/' + ZIP_EXPORT_STATE_FILE))
    }
    const result = await handler.importFiles({
        db, context, files, dryRun: !!dryRun, createMissing: createMissing !== false, baseline, force: !!force
    })
    return {conflicts: 0, deleted: 0, ...result, warnings: [...warnings, ...(result.warnings || [])]}
}

export const importTypeFiles = async ({db, context, type, data, dryRun = false, createMissing = true, force = false}) => {
    const handler = await handlerFor(db, context, type)
    const files = zipToFiles(Buffer.from(data, 'base64'))
    return runHandlerImport({db, context, type, handler, files, dryRun, createMissing, force})
}


// ─── export / import of everything the user has access to ────────────────────────────────────

const folderOf = (type) => handlers[type].folder || type.toLowerCase()

const ALL_README = `# Export

One folder per type, one sub folder per entry (same layout as ./dbscripts).
Only entries the exporting user has access to are included. On import every entry is written
with the access rights of the importing user, entries without permission are reported as errors.

\`_export-state.json\` in every type folder is the baseline of the export (hashes of the values).
The import uses it to detect conflicts: a field changed here and in the admin since the export
is not written. Do not edit or delete it.
`

const userMayUse = async (db, context, handler) => !handler.capability || await Util.userHasCapability(db, context, handler.capability)

/**
 * the types the user can export / import with "all": needs export_import_data and the
 * capability of the type handler (e.g. run_script for code that runs on the server)
 * @returns [{type, folder}]
 */
export const getExportAllSources = async ({db, context}) => {
    Util.checkIfUserIsLoggedIn(context)
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_EXPORT_IMPORT_DATA)
    const sources = []
    for (const type of Object.keys(handlers)) {
        if (await userMayUse(db, context, handlers[type])) {
            sources.push({type, folder: folderOf(type)})
        }
    }
    return sources
}

const ENTRY_META_RE = /(^|\/)(meta|page)\.json$/
const dirOf = p => p.substring(0, p.lastIndexOf('/'))

/**
 * the entries of a type in the export of everything (same rights, same folders) without loading their content
 * @param withHash adds a hash of all exported fields. The db computes it, so a change that did not set modifiedAt
 *        counts as well
 * @returns [{_id, folder, name, hash}]
 */
const listEntries = async ({db, context, type, withHash = false}) => {
    const {fields, sort, ignored, folders, name} = handlers[type].entryList
    let match = {}
    if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        match = await createMatchForCurrentUser({typeName: type, db, context})
        if (!match) {
            // no read access to the type
            return []
        }
    }
    const projection = {}
    fields.forEach(field => projection[field] = 1)
    const collection = db.collection(type)
    const ignoredFields = ignored()
    const docs = await (withHash ? collection.aggregate([
        {$match: match},
        ...(ignoredFields.length ? [{$unset: ignoredFields}] : []),
        {$project: {...projection, hash: {$toString: {$toHashedIndexKey: '$$ROOT'}}}},
        {$sort: sort}
    ]) : collection.find(match, {projection}).sort(sort)).toArray()
    const entryFolders = folders(docs)
    return docs.map((doc, i) => ({_id: doc._id.toString(), folder: entryFolders[i], name: name && doc[name], hash: doc.hash}))
}

/**
 * handlers without entryList: the entries from the files of the full export
 * @returns [{folder, hash}]
 */
const entriesOfFiles = (files) => {
    const contents = new Map(files.filter(f => ENTRY_META_RE.test(f.path)).map(f => [dirOf(f.path), []]))
    files.forEach(f => {
        const content = contents.get(dirOf(f.path))
        if (content) content.push(f.path, f.content)
    })
    return [...contents].map(([folder, content]) => ({folder, hash: hashString(content.join('\n'))}))
}

/**
 * the files of single entries of a type, the same as in the export of everything
 * @param wanted Set with the folder or the name of the entries
 */
const exportEntryFiles = async ({db, context, type, wanted}) => {
    const handler = handlers[type]
    if (!handler.entryList) {
        const files = await handler.exportFiles({db, context, all: true})
        const others = new Set(entriesOfFiles(files).map(e => e.folder).filter(folder => !wanted.has(folder)))
        return files.filter(f => !others.has(dirOf(f.path)))
    }
    const entries = (await listEntries({db, context, type})).filter(e => wanted.has(e.folder) || wanted.has(e.name))
    if (!entries.length) {
        return []
    }
    return handler.exportFiles({
        db, context, ids: entries.map(e => e._id), folders: new Map(entries.map(e => [e._id, e.folder]))
    })
}

/**
 * the entries of "export all" without their content. The cli compares the hashes with those of its last pull and
 * only exports what is new or changed. The hash includes the build: after an update of the server the files of an
 * unchanged entry can look different.
 * @returns [{path: '<folder of the type>/<entry>', hash}]
 */
export const listAllTypeFilesEntries = async ({db, context}) => {
    const sources = await getExportAllSources({db, context})
    const lists = await Promise.all(sources.map(async ({type, folder}) => {
        const entries = handlers[type].entryList ? await listEntries({db, context, type, withHash: true}) :
            entriesOfFiles(await handlers[type].exportFiles({db, context, all: true}))
        return entries.map(e => ({
            path: folder + '/' + e.folder, hash: hashString(config.BUILD_NUMBER + ' ' + e.hash).substring(0, 16)
        }))
    }))
    const entries = lists.flat()
    if (!entries.length) {
        throw new Error('nothing to export')
    }
    return entries
}

/**
 * zip with everything the user is allowed to see (only the entries the user has access to)
 * @param entries optional: only these entries, as listAllTypeFilesEntries or the import result names them
 *        ("cronjobs/System__Foo", "cmspages/<slug>"). Unknown ones are left out.
 * @returns {name, count, data (base64 zip)}
 */
export const exportAllTypeFiles = async ({db, context, aiGuide = false, entries}) => {
    const sources = await getExportAllSources({db, context})
    const files = []
    let count = 0
    for (const {type, folder} of sources) {
        let typeFiles
        if (entries) {
            const prefix = folder + '/'
            const wanted = new Set(entries.filter(e => e.startsWith(prefix)).map(e => e.substring(prefix.length)))
            typeFiles = wanted.size ? await exportEntryFiles({db, context, type, wanted}) : []
        } else {
            typeFiles = await handlers[type].exportFiles({db, context, all: true})
        }
        count += typeFiles.filter(f => ENTRY_META_RE.test(f.path)).length
        typeFiles.forEach(f => files.push({path: folder + '/' + f.path, content: f.content}))
    }
    if (!files.length && !entries) {
        throw new Error('nothing to export')
    }
    files.push({path: 'README.md', content: ALL_README})
    if (aiGuide) {
        // markdown files for LLMs (AGENTS.md, CLAUDE.md, reference docs), ignored by the import
        const used = new Set(files.map(f => f.path))
        for (const {type} of sources) {
            if (handlers[type].aiGuideFiles) {
                handlers[type].aiGuideFiles().forEach(f => {
                    if (!used.has(f.path)) {
                        used.add(f.path)
                        files.push(f)
                    }
                })
            }
        }
    }
    const date = new Date().toISOString().substring(0, 10)
    return {
        name: `export-${count}-${date}.zip`,
        count,
        data: (await filesToZip(files)).toString('base64')
    }
}

/**
 * leaves out the entries the user deselected in the preview: every entry is a folder with a
 * meta.json / page.json, its files (directly in that folder) are removed, sub folders stay
 * (they may be other entries, e.g. pages "a" and "a/b").
 * @returns {files, names} names of the removed entries
 */
const removeExcludedEntries = (handler, files, excluded) => {
    const dropDirs = new Set(), names = []
    files.forEach(f => {
        if (!ENTRY_META_RE.test(f.path)) return
        const dir = f.path.substring(0, f.path.lastIndexOf('/') + 1)
        let name
        try {
            name = handler.entryName ? handler.entryName(f) : dir.replace(/\/$/, '')
        } catch (e) {
            return
        }
        if (name && excluded.has(name)) {
            dropDirs.add(dir)
            names.push(name)
        }
    })
    if (!dropDirs.size) return {files, names}
    return {
        files: files.filter(f => !dropDirs.has(f.path.substring(0, f.path.lastIndexOf('/') + 1))),
        names
    }
}

/**
 * imports a zip of exportAllTypeFiles. Folders of types the user has no permission for are
 * rejected (not imported), the rest is imported with the access rights of the user.
 * exclude: entries not to import, as the preview names them ("cronjobs/System__Foo", "cmspages/home")
 * force: on a conflict (changed in the zip and in the admin since the export) the zip wins
 * @returns {created, updated, unchanged, skipped, conflicts, names, errors, warnings}
 */
export const importAllTypeFiles = async ({db, context, data, dryRun = false, createMissing = true, exclude, force = false}) => {
    const sources = await getExportAllSources({db, context})
    const allowed = {}
    sources.forEach(s => allowed[s.folder] = s.type)
    const knownFolders = {}
    Object.keys(handlers).forEach(type => knownFolders[folderOf(type)] = type)

    let files = zipToFiles(Buffer.from(data, 'base64'))
    // zip of the whole folder: remove the common root folder (e.g. "dbscripts/")
    const roots = new Set(files.map(f => f.path.split('/')[0]))
    if (roots.size === 1 && !knownFolders[[...roots][0]] && files.every(f => f.path.indexOf('/') > 0)) {
        files = files.map(f => ({...f, path: f.path.substring(f.path.indexOf('/') + 1)}))
    }

    const result = {created: 0, updated: 0, deleted: 0, unchanged: 0, skipped: 0, conflicts: 0, names: [], errors: [], warnings: []}
    const byFolder = {}
    files.forEach(f => {
        const i = f.path.indexOf('/')
        if (i < 0) return // README.md
        const folder = f.path.substring(0, i)
        ;(byFolder[folder] = byFolder[folder] || []).push({...f, path: f.path.substring(i + 1)})
    })

    const folders = Object.keys(byFolder)
    if (!folders.length) {
        result.errors.push('no folders found in zip')
    }
    for (const folder of folders) {
        if (folder.startsWith('_')) {
            // e.g. _lunuc/ reference docs of the AI guide
            continue
        }
        if (!knownFolders[folder]) {
            result.errors.push(`${folder}: unknown folder, ignored`)
            continue
        }
        if (!allowed[folder]) {
            result.errors.push(`${folder}: no permission to import ${knownFolders[folder]}`)
            result.skipped++
            continue
        }
        const handler = handlers[allowed[folder]]
        let folderFiles = byFolder[folder]
        if (exclude && exclude.length) {
            const prefix = folder + '/'
            const excluded = new Set(exclude.filter(e => e.startsWith(prefix)).map(e => e.substring(prefix.length)))
            if (excluded.size) {
                const removed = removeExcludedEntries(handler, folderFiles, excluded)
                folderFiles = removed.files
                removed.names.forEach(n => {
                    result.skipped++
                    result.names.push(`${folder}/${n}: deselected, skipped`)
                })
                if (!folderFiles.some(f => ENTRY_META_RE.test(f.path))) continue
            }
        }
        try {
            const r = await runHandlerImport({
                db, context, type: allowed[folder], handler, files: folderFiles, dryRun, createMissing, force
            })
            ;['created', 'updated', 'deleted', 'unchanged', 'skipped', 'conflicts'].forEach(k => result[k] += r[k] || 0)
            ;(r.names || []).forEach(n => result.names.push(`${folder}/${n}`))
            ;(r.errors || []).forEach(e => result.errors.push(`${folder}/${e}`))
            ;(r.warnings || []).forEach(w => result.warnings.push(`${folder}: ${w}`))
        } catch (e) {
            result.errors.push(`${folder}: ${e.message}`)
        }
    }
    return result
}
