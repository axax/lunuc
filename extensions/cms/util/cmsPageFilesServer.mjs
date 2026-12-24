/**
 * Server side export / import of CmsPages as files.
 *
 * Used by the graphql resolver (zip download / upload) and can be used directly in a
 * cronjob to write the pages into a directory on the server:
 *
 *   const {exportCmsPagesToDirectory} = require('@ext/cms/util/cmsPageFilesServer.mjs')
 *   const result = await exportCmsPagesToDirectory({
 *       db: this.db, context: this.context,
 *       dir: '/var/lunuc/cmsexport',          // absolute or relative to the project root
 *       slugs: ['home', 'core/wysiwyg']       // optional: ids, slugs or filter (mongo match)
 *   })
 *   this.log(JSON.stringify(result))
 *
 * importCmsPagesFromDirectory works the same way in the other direction.
 */
import fs from 'fs'
import path from 'path'
import {ObjectId} from 'mongodb'
import GenericResolver from '../../../api/resolver/generic/genericResolver.mjs'
import Util from '../../../api/util/index.mjs'
import Cache from '../../../util/cache.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {createMatchForCurrentUser, userCanUpdateDoc, userCanCreate, userCanDeleteDoc, filterReadableIds} from '../../../api/util/dbquery.mjs'
import {checkMarkedDeletion} from '../../../api/util/importDelete.mjs'
import {CAPABILITY_CMS_PAGE_FILES, CAPABILITY_MANAGE_CMS_SERVER_CODE} from '../constants/index.mjs'
import {getCmsPageCacheClearKeys} from './cmsPage.mjs'
import {toPlainJson, fromPlainJson, stableJson} from '../../../api/util/plainJson.mjs'
import {buildAiGuideFiles} from './cmsPageAiGuide.mjs'
import {filesToZip, zipToFiles} from '../../../api/util/zipFiles.mjs'
import {
    readExportState, writeExportState, hashFields, hashValue, threeWayDiff,
    ZIP_EXPORT_STATE_FILE, createZipExportStateFile
} from '../../../api/util/exportState.mjs'
import {
    cmsPageFolders,
    cmsPagesToFiles,
    filesToCmsPages,
    slugToFolder,
    CMS_PAGE_CODE_FILES,
    CMS_PAGE_META_FILE,
    CMS_PAGE_ATTRIBUTES_FILE,
    CMS_PAGE_RUNTIME_FIELDS,
    CMS_PAGE_INFO_FIELDS,
    CMS_PAGE_META_FIELDS
} from './cmsPageFiles.mjs'

const KNOWN_FILES = [CMS_PAGE_META_FILE, CMS_PAGE_ATTRIBUTES_FILE, ...CMS_PAGE_CODE_FILES.map(f => f.file)]
const CODE_FIELDS = CMS_PAGE_CODE_FILES.map(f => f.field)
// fields that run on the server: only imported for users with manage_cms_server_code (administrator,
// developer - not editor). For other users they are left as they are in the db.
const SERVER_CODE_FIELDS = ['serverScript', 'dataResolver']
// never written by an import
const NOT_IMPORTED_FIELDS = [...CMS_PAGE_INFO_FIELDS, ...CMS_PAGE_RUNTIME_FIELDS]


/**
 * all fields of an export page that are compared on import, in the representation of the
 * files: standard attributes are null if not set, code fields '' if not set
 */
const comparableFields = (page) => {
    const values = {}
    CMS_PAGE_META_FIELDS.forEach(field => values[field] = null)
    CODE_FIELDS.forEach(field => values[field] = '')
    Object.keys(page).forEach(field => {
        if (!field.startsWith('_') && NOT_IMPORTED_FIELDS.indexOf(field) < 0 && page[field] !== undefined) {
            values[field] = page[field]
        }
    })
    return values
}

/**
 * true if a field in the files differs from the baseline of the last export / import
 * (same check as in exportCmsPagesToDirectory)
 */
const isPageLocallyModified = (page, base) => Object.keys(page).some(field => {
    if (field.startsWith('_') || NOT_IMPORTED_FIELDS.indexOf(field) >= 0) {
        return false
    }
    const isCode = CODE_FIELDS.indexOf(field) >= 0
    return hashValue(page[field], isCode) !== (base[field] !== undefined ? base[field] : hashValue(null, isCode))
})

const sameHashes = (a, b) => {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

const docToExportPage = (doc) => {
    const page = {}
    Object.keys(doc).forEach(key => {
        if (key === '_id') {
            page._id = doc._id.toString()
        } else if (CODE_FIELDS.indexOf(key) >= 0) {
            page[key] = doc[key]
        } else {
            page[key] = toPlainJson(doc[key])
        }
    })
    return page
}


// always the live collection - a version (staging) is applied by api/util/versionOverlay.mjs
const CMS_PAGE_COLLECTION = 'CmsPage'

const resolveDir = (dir) => {
    if (!dir) {
        throw new Error('dir is missing')
    }
    return path.resolve(path.isAbsolute(dir) ? dir : path.join(path.resolve(), dir))
}

const assertInside = (root, target) => {
    if (target !== root && !target.startsWith(root + path.sep)) {
        throw new Error(`path "${target}" is outside of "${root}"`)
    }
}


/**
 * loads the pages including all fields that are needed for the export.
 * Users without CAPABILITY_MANAGE_OTHER_USERS only get pages they have access to.
 */
export const getCmsPagesForExport = async ({db, context, ids, slugs, filter, _version}) => {
    const collectionName = CMS_PAGE_COLLECTION

    let match = {}
    if (ids && ids.length) {
        match._id = {$in: ids.map(id => new ObjectId(id))}
    } else if (slugs && slugs.length) {
        match.slug = {$in: slugs}
    } else if (filter) {
        match = {...filter}
    }

    if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        const accessMatch = await createMatchForCurrentUser({typeName: 'CmsPage', db, context})
        if (!accessMatch) {
            // no read access to pages
            return []
        }
        match = {$and: [match, accessMatch]}
    }

    // everything except values that are computed at runtime
    const projection = {}
    CMS_PAGE_RUNTIME_FIELDS.forEach(f => projection[f] = 0)

    const docs = await db.collection(collectionName).find(match, {projection}).sort({slug: 1}).toArray()
    return docs.map(docToExportPage)
}


/**
 * baseline of a zip export (see ZIP_EXPORT_STATE_FILE in exportState.mjs): same hashes as the
 * directory export, so importCmsPages can tell changes in the zip from changes in the admin
 * @returns {path, content}
 */
export const cmsPagesToExportStateFile = (pages) => {
    const items = {}
    pages.forEach(page => {
        items[page._id] = {slug: page.slug, fields: hashFields(comparableFields(page), CODE_FIELDS)}
    })
    return createZipExportStateFile('CmsPage', items)
}

/**
 * page files + baseline for the conflict check of the import
 * @param options see cmsPagesToFiles
 */
export const cmsPagesToZipFiles = (pages, options) => {
    const files = cmsPagesToFiles(pages, options)
    if (pages.length > 0) {
        files.push(cmsPagesToExportStateFile(pages))
    }
    return files
}

/**
 * @returns Promise of a Buffer with a zip containing one folder per page, README.md, the baseline
 * _export-state.json and - with aiGuide (default) - AGENTS.md / CLAUDE.md plus the Lunuc
 * reference for AI assistants
 */
export const createCmsPagesZip = async (pages, {rootFolder, aiGuide = true} = {}) => {
    const files = cmsPagesToZipFiles(pages)
    if (aiGuide && pages.length > 0) {
        files.push(...buildAiGuideFiles())
    }
    return filesToZip(files, {rootFolder})
}

/**
 * reads a zip (Buffer) into [{path, content}], only the known page files and the baseline
 * (AGENTS.md, _lunuc/ and other files are ignored)
 */
export const readCmsPagesZip = (buffer) =>
    zipToFiles(buffer, {filter: name => {
        const file = name.substring(name.lastIndexOf('/') + 1)
        return KNOWN_FILES.indexOf(file) >= 0 || file === ZIP_EXPORT_STATE_FILE
    }})


/**
 * page marked with "_delete": true
 * @param doc the page in the db or null
 * @param base baseline {field: hash} or null
 * @returns {status: 'deleted' | 'gone' | 'conflict', text}
 */
const deleteMarkedPage = async ({db, context, doc, base, _version, dryRun, force}) => {
    if (!doc) {
        return {status: 'gone', text: 'already deleted'}
    }
    if (_version) {
        throw new Error('deleting a page in a version is not supported, delete it in the admin')
    }
    const check = checkMarkedDeletion({dbValues: comparableFields(docToExportPage(doc)), base, codeFields: CODE_FIELDS, force})
    if (!check.ok) {
        return {status: 'conflict', text: check.text}
    }
    if (dryRun) {
        if (!await userCanDeleteDoc({db, context, typeName: 'CmsPage', collectionName: CMS_PAGE_COLLECTION, _id: doc._id})) {
            throw new Error('no permission to delete')
        }
    } else {
        await GenericResolver.deleteEnity(db, context, 'CmsPage', {_id: doc._id.toString()})
    }
    return {status: 'deleted', text: 'deleted' + (check.text ? ' (' + check.text + ')' : '')}
}

/**
 * creates or updates the pages (matched by slug)
 * @param pages result of filesToCmsPages
 * @param baseline {_id: {fields}} of the zip (see takeZipExportState): pages with a baseline are
 *        compared three way - a field changed in the zip and in the admin since the export is a
 *        conflict and not written (force: the zip wins). Pages without baseline: the zip wins.
 * @returns {created, updated, unchanged, skipped, conflicts, slugs, errors}
 */
export const importCmsPages = async ({db, context, pages, _version, createMissing = true, dryRun = false, baseline = null, force = false}) => {
    const collectionName = CMS_PAGE_COLLECTION
    const result = {created: 0, updated: 0, deleted: 0, unchanged: 0, skipped: 0, conflicts: 0, slugs: [], errors: []}
    const canImportServerCode = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_CMS_SERVER_CODE)

    // one query for all pages instead of one per page
    const existingBySlug = {}
    const slugs = pages.map(p => p.slug).filter(slug => typeof slug === 'string')
    if (slugs.length) {
        // without the runtime / cache values (resolvedData, html, ...): never compared or imported
        const projection = {}
        CMS_PAGE_RUNTIME_FIELDS.forEach(f => projection[f] = 0)
        const docs = await db.collection(collectionName).find({slug: {$in: slugs}}, {projection}).toArray()
        docs.forEach(doc => existingBySlug[doc.slug] = doc)
    }
    // pages of other users are never compared (the result would tell something about their content)
    const readableIds = await filterReadableIds({
        db, context, typeName: 'CmsPage', collectionName, ids: Object.values(existingBySlug).map(doc => doc._id)
    })
    // the cache is cleared once at the end (clearStartWith walks through the whole cache)
    const cacheKeysToClear = []

    for (const page of pages) {
        const {slug} = page
        try {
            const data = {}
            Object.keys(page).forEach(field => {
                if (page[field] === undefined || field.startsWith('_') || field.startsWith('$') ||
                    field.indexOf('.') >= 0 || NOT_IMPORTED_FIELDS.indexOf(field) >= 0) {
                    return
                }
                data[field] = CODE_FIELDS.indexOf(field) >= 0 ? page[field] : fromPlainJson(page[field])
            })
            data.slug = slug

            const existing = existingBySlug[slug]
            if (existing && !readableIds.has(existing._id.toString())) {
                throw new Error('the slug is used by a page you have no access to')
            }

            if (page._delete) {
                // "_delete": true in page.json (see api/util/importDelete.mjs)
                const done = await deleteMarkedPage({
                    db, context, doc: existing, base: existing && baseline && baseline[existing._id.toString()] ? baseline[existing._id.toString()].fields : null,
                    _version, dryRun, force
                })
                result[done.status === 'deleted' ? 'deleted' : done.status === 'conflict' ? 'conflicts' : 'skipped']++
                result.slugs.push(slug + ': ' + done.text)
                if (done.status === 'deleted' && !dryRun) {
                    cacheKeysToClear.push(...getCmsPageCacheClearKeys({_version, slug}))
                }
                continue
            }

            if (!canImportServerCode) {
                // drop server code that differs from the db (new page: any non empty value) and report it
                const ignored = SERVER_CODE_FIELDS.filter(field => {
                    if (data[field] === undefined) return false
                    const current = existing ? stableJson(toPlainJson(existing[field]) ?? '') : '""'
                    const differs = stableJson(toPlainJson(data[field]) ?? '') !== current
                    delete data[field]
                    return differs
                })
                if (ignored.length) {
                    result.errors.push(`${slug}: ${ignored.join(', ')} not imported (needs capability ${CAPABILITY_MANAGE_CMS_SERVER_CODE})`)
                }
            }

            if (existing) {
                const changed = {}
                const itemState = baseline && baseline[existing._id.toString()]
                let forced = [], conflicts = []
                if (itemState) {
                    // values as in the files (plain json, code as text), only the fields that are imported
                    const fileValues = {}
                    Object.keys(data).forEach(field => fileValues[field] = page[field])
                    const diff = threeWayDiff({
                        fileValues,
                        dbValues: comparableFields(docToExportPage(existing)),
                        base: itemState.fields,
                        codeFields: CODE_FIELDS,
                        force
                    })
                    Object.keys(diff.changed).forEach(field => changed[field] = data[field])
                    forced = diff.forced
                    conflicts = diff.conflicts
                } else {
                    Object.keys(data).forEach(field => {
                        // an empty code file is the export of a script that is not set (null / missing in the db)
                        const emptyValue = CODE_FIELDS.indexOf(field) >= 0 ? '' : null
                        // stableJson: key order and empty properties (e.g. "fr": null in a localized name) don't count
                        if (stableJson(toPlainJson(existing[field]) ?? emptyValue) !== stableJson(toPlainJson(data[field]) ?? emptyValue)) {
                            changed[field] = data[field]
                        }
                    })
                }
                if (conflicts.length) {
                    result.conflicts++
                    result.slugs.push(slug + ': conflict, changed in the zip and in the admin since the export: ' + conflicts.join(', '))
                }
                if (Object.keys(changed).length === 0) {
                    if (!conflicts.length) {
                        result.unchanged++
                    }
                    continue
                }
                if (dryRun) {
                    // same rights check as updateEntity
                    if (!await userCanUpdateDoc({db, context, typeName: 'CmsPage', collectionName, _id: existing._id})) {
                        throw new Error('no permission to update')
                    }
                } else {
                    // updateEntity checks the access rights of the user
                    await GenericResolver.updateEntity(db, context, 'CmsPage', {
                        _id: existing._id.toString(),
                        _version,
                        ...changed
                    })
                }
                result.updated++
                result.slugs.push(slug + ' (' + Object.keys(changed).join(', ') +
                    // no ": " in this format, the preview splits "name: text" at the first one
                    (forced.length ? '; forced, overwrites admin changes in ' + forced.join(', ') : '') + ')')
            } else if (createMissing) {
                if (dryRun) {
                    if (!await userCanCreate({db, context, typeName: 'CmsPage'})) {
                        throw new Error('no permission to create')
                    }
                } else {
                    await GenericResolver.createEntity(db, {context: {lang: 'de', ...context}}, 'CmsPage', {
                        _version,
                        ...data
                    })
                }
                result.created++
                result.slugs.push(slug + ' (new)')
            } else {
                result.skipped++
            }

            if (!dryRun) {
                cacheKeysToClear.push(...getCmsPageCacheClearKeys({_version, slug}))
            }
        } catch (e) {
            result.errors.push(`${slug}: ${e.message}`)
        }
    }
    if (cacheKeysToClear.length) {
        Cache.clearStartWith(cacheKeysToClear)
    }
    return result
}


/**
 * removes the known files of a page folder, then the folder and its parents as long as
 * they are empty. Other files (and sub folders of other pages) are never touched.
 */
const removePageFolder = (root, folder) => {
    let absFolder = path.join(root, folder)
    assertInside(root, absFolder)
    if (!fs.existsSync(absFolder)) {
        return
    }
    KNOWN_FILES.forEach(file => {
        const absFile = path.join(absFolder, file)
        if (fs.existsSync(absFile)) {
            fs.unlinkSync(absFile)
        }
    })
    while (absFolder !== root && absFolder.startsWith(root + path.sep) && fs.readdirSync(absFolder).length === 0) {
        fs.rmdirSync(absFolder)
        absFolder = path.dirname(absFolder)
    }
}

/**
 * writes the pages into dir (one folder per page). Known files of a page folder that
 * are no longer part of the page (e.g. an emptied manual.md) are removed, other files
 * in the directory are never touched.
 *
 * @param force overwrite files with changes that were not imported yet
 * @param removeStale remove folders of pages that were renamed (slug changed) or deleted in
 *        the admin. Folders with changes that were not imported yet are kept.
 */
export const exportCmsPagesToDirectory = async ({db, context, dir, ids, slugs, filter, _version, force = false, removeStale = true}) => {
    const root = resolveDir(dir)
    const allPages = await getCmsPagesForExport({db, context, ids, slugs, filter, _version})
    const state = readExportState(root)
    const localPages = fs.existsSync(root) ? filesToCmsPages(readDirRecursive(root, root, [])).pages : []

    // pages whose files were changed since the last export and not imported yet are not
    // overwritten (unless force), otherwise the export would destroy these changes
    const keptLocal = []
    if (!force) {
        localPages.forEach(localPage => {
            const itemState = localPage._id && state.items[localPage._id]
            if (!itemState) {
                return
            }
            const modified = Object.keys(localPage).some(field => {
                if (field.startsWith('_') || NOT_IMPORTED_FIELDS.indexOf(field) >= 0) {
                    return false
                }
                const isCode = CODE_FIELDS.indexOf(field) >= 0
                const base = itemState.fields[field] !== undefined ? itemState.fields[field] : hashValue(null, isCode)
                return hashValue(localPage[field], isCode) !== base
            })
            if (modified) {
                keptLocal.push(localPage._id)
            }
        })
    }
    const pages = allPages.filter(page => keptLocal.indexOf(page._id) < 0)
    const files = cmsPagesToFiles(pages)

    // folder of every exported page (by _id)
    const exportedFolders = {}
    files.forEach(file => {
        if (file.path.endsWith('/' + CMS_PAGE_META_FILE)) {
            exportedFolders[JSON.parse(file.content)._id] = file.path.substring(0, file.path.length - CMS_PAGE_META_FILE.length)
        }
    })

    // folders of renamed or deleted pages
    const staleFolders = []
    if (removeStale) {
        const localIds = localPages.map(p => p._id).filter(id => id && ObjectId.isValid(id) && keptLocal.indexOf(id) < 0)
        const missingIds = localIds.filter(id => !exportedFolders[id])
        const existing = new Set()
        if (missingIds.length) {
            const collectionName = CMS_PAGE_COLLECTION
            const docs = await db.collection(collectionName).find({_id: {$in: missingIds.map(id => new ObjectId(id))}}, {projection: {_id: 1}}).toArray()
            docs.forEach(doc => existing.add(doc._id.toString()))
        }
        localPages.forEach(localPage => {
            const id = localPage._id
            if (!id || localIds.indexOf(id) < 0) {
                // no id (new page, not imported yet) or local changes
                return
            }
            if (exportedFolders[id] !== undefined) {
                if (exportedFolders[id] !== localPage._path) {
                    // renamed: the page was written to its new folder
                    staleFolders.push({folder: localPage._path, id, reason: 'renamed'})
                }
            } else if (!existing.has(id)) {
                // deleted in the admin (pages that still exist but were not part of this export stay)
                staleFolders.push({folder: localPage._path, id, reason: 'deleted'})
            }
        })
    }

    // clean up known files in the page folders first
    const folders = new Set(files.filter(f => f.path.endsWith('/' + CMS_PAGE_META_FILE))
        .map(f => f.path.substring(0, f.path.length - CMS_PAGE_META_FILE.length - 1)))
    folders.forEach(folder => {
        const absFolder = path.join(root, folder)
        assertInside(root, absFolder)
        KNOWN_FILES.forEach(file => {
            const absFile = path.join(absFolder, file)
            if (fs.existsSync(absFile)) {
                fs.unlinkSync(absFile)
            }
        })
    })

    // remove before writing, a renamed page may get the folder of a deleted one
    staleFolders.forEach(({folder, id, reason}) => {
        removePageFolder(root, folder)
        if (reason === 'deleted') {
            delete state.items[id]
        }
    })

    files.forEach(file => {
        const absFile = path.join(root, file.path)
        assertInside(root, absFile)
        fs.mkdirSync(path.dirname(absFile), {recursive: true})
        fs.writeFileSync(absFile, file.content, 'utf8')
    })

    // baseline for importChangedCmsPagesFromDirectory
    state.type = 'CmsPage'
    pages.forEach(page => {
        state.items[page._id] = {slug: page.slug, fields: hashFields(comparableFields(page), CODE_FIELDS)}
    })
    writeExportState(root, state)

    return {
        dir: root,
        pages: pages.length,
        files: files.length,
        keptLocal: keptLocal.length,
        removed: staleFolders.length,
        removedFolders: staleFolders.map(f => f.folder + ' (' + f.reason + ')'),
        slugs: pages.map(p => p.slug)
    }
}


const readDirRecursive = (root, dir, files) => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        if (entry.name.startsWith('.')) {
            continue
        }
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            readDirRecursive(root, abs, files)
        } else if (entry.isFile() && KNOWN_FILES.indexOf(entry.name) >= 0) {
            files.push({path: path.relative(root, abs).split(path.sep).join('/'), content: fs.readFileSync(abs, 'utf8')})
        }
    }
    return files
}

/**
 * reads a directory created by exportCmsPagesToDirectory and imports it
 */
export const importCmsPagesFromDirectory = async ({db, context, dir, _version, createMissing = true, dryRun = false}) => {
    const root = resolveDir(dir)
    const {pages, errors} = filesToCmsPages(readDirRecursive(root, root, []))
    const result = await importCmsPages({db, context, pages, _version, createMissing, dryRun})
    result.errors.unshift(...errors)
    return result
}


/**
 * imports only what was changed in the files since the last export (three way compare
 * against .export-state.json, see api/util/exportState.mjs). Changes made in the admin
 * after the export are never overwritten - such fields are reported as conflicts.
 *
 * - page with baseline, changed in file only  -> the changed fields are updated
 * - page in the db without baseline           -> skipped (run an export first)
 * - page with baseline that no longer exists  -> skipped (deleted in the admin)
 * - new folder (no _id, slug unknown)         -> created if createMissing, _id is written to page.json
 */
export const importChangedCmsPagesFromDirectory = async ({db, context, dir, _version, createMissing = true, dryRun = false, force = false}) => {
    const root = resolveDir(dir)
    const collectionName = CMS_PAGE_COLLECTION
    const state = readExportState(root)
    const {pages, errors} = filesToCmsPages(readDirRecursive(root, root, []))

    const result = {created: 0, updated: 0, deleted: 0, unchanged: 0, conflicts: 0, skipped: 0, slugs: [], errors: [...errors]}
    const projection = {}
    CMS_PAGE_RUNTIME_FIELDS.forEach(f => projection[f] = 0)
    // the state file is only written if something changed
    let stateChanged = false

    // fast path: a page whose files are unchanged since the last export / import has nothing to
    // import, whatever the db says (three way: file == base -> keep the db). Such pages are not
    // loaded from the db, only one query checks that they still exist.
    const pagesToCompare = [], untouched = [], marked = []
    pages.forEach(page => {
        if (page._delete) {
            marked.push(page)
            return
        }
        const itemState = page._id && ObjectId.isValid(page._id) && state.items[page._id]
        if (itemState && !isPageLocallyModified(page, itemState.fields)) {
            untouched.push(page)
        } else {
            pagesToCompare.push(page)
        }
    })
    if (untouched.length) {
        const existingIds = new Set()
        const docs = await db.collection(collectionName).find({_id: {$in: untouched.map(p => new ObjectId(p._id))}}, {projection: {_id: 1}}).toArray()
        docs.forEach(doc => existingIds.add(doc._id.toString()))
        untouched.forEach(page => {
            if (existingIds.has(page._id)) {
                result.unchanged++
            } else {
                result.skipped++
                result.slugs.push(page.slug + ' [' + page._path + ']: deleted in the admin, skipped')
            }
        })
    }

    // pages marked with "_delete": true - deleted, then their folder is removed
    for (const page of marked) {
        const label = page.slug + ' [' + page._path + ']'
        try {
            const hasValidId = page._id && ObjectId.isValid(page._id)
            let doc = hasValidId ? await db.collection(collectionName).findOne({_id: new ObjectId(page._id)}, {projection}) : null
            if (!doc && !(hasValidId && state.items[page._id])) {
                doc = await db.collection(collectionName).findOne({slug: page.slug}, {projection})
            }
            const docId = doc ? doc._id.toString() : page._id
            const itemState = docId ? state.items[docId] : null
            const done = await deleteMarkedPage({db, context, doc, base: itemState ? itemState.fields : null, _version, dryRun, force})
            result[done.status === 'deleted' ? 'deleted' : done.status === 'conflict' ? 'conflicts' : 'skipped']++
            if (done.status !== 'conflict' && !dryRun) {
                if (done.status === 'deleted') {
                    Cache.clearStartWith(getCmsPageCacheClearKeys({_version, slug: doc.slug}))
                }
                if (page._path !== './') {
                    removePageFolder(root, page._path)
                }
                if (docId && state.items[docId]) {
                    delete state.items[docId]
                    stateChanged = true
                }
            }
            result.slugs.push(label + ': ' + done.text + (done.status !== 'conflict' && !dryRun ? ', folder removed' : ''))
        } catch (e) {
            result.errors.push(`${label}: ${e.message}`)
        }
    }

    for (const page of pagesToCompare) {
        const label = page.slug + ' [' + page._path + ']'
        try {
            const fileValues = {}
            Object.keys(page).forEach(field => {
                if (!field.startsWith('_') && NOT_IMPORTED_FIELDS.indexOf(field) < 0) {
                    fileValues[field] = page[field]
                }
            })

            let doc = null
            if (page._id && ObjectId.isValid(page._id)) {
                doc = await db.collection(collectionName).findOne({_id: new ObjectId(page._id)}, {projection})
                if (!doc && state.items[page._id]) {
                    result.skipped++
                    result.slugs.push(label + ': deleted in the admin, skipped')
                    continue
                }
            }
            if (!doc) {
                doc = await db.collection(collectionName).findOne({slug: page.slug}, {projection})
            }

            if (!doc) {
                if (!createMissing) {
                    result.skipped++
                    continue
                }
                if (!dryRun) {
                    const data = {}
                    Object.keys(fileValues).forEach(field => {
                        data[field] = CODE_FIELDS.indexOf(field) >= 0 ? fileValues[field] : fromPlainJson(fileValues[field])
                    })
                    const created = await GenericResolver.createEntity(db, {context: {lang: 'de', ...context}}, 'CmsPage', {_version, ...data})
                    const newId = created._id.toString()
                    // remember the id in page.json, so the next import updates this page
                    const metaFile = path.join(root, page._path, CMS_PAGE_META_FILE)
                    assertInside(root, metaFile)
                    const {_id: ignore, ...meta} = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
                    fs.writeFileSync(metaFile, JSON.stringify({_id: newId, ...meta}, null, 2) + '\n', 'utf8')
                    state.items[newId] = {slug: page.slug, fields: hashFields(comparableFields(page), CODE_FIELDS)}
                    stateChanged = true
                    Cache.clearStartWith(getCmsPageCacheClearKeys({_version, slug: page.slug}))
                }
                result.created++
                result.slugs.push(label + ': new')
                continue
            }

            const docId = doc._id.toString()
            const itemState = state.items[docId]
            if (!itemState) {
                result.skipped++
                result.slugs.push(label + ': no export baseline, skipped (run the export first)')
                continue
            }

            const diff = threeWayDiff({
                fileValues,
                dbValues: comparableFields(docToExportPage(doc)),
                base: itemState.fields,
                codeFields: CODE_FIELDS,
                force
            })
            const changedFields = Object.keys(diff.changed)

            if (diff.conflicts.length) {
                result.conflicts++
                result.slugs.push(label + ': conflict, changed in file and admin: ' + diff.conflicts.join(', '))
            }

            if (changedFields.length === 0) {
                if (!diff.conflicts.length) {
                    result.unchanged++
                }
            } else {
                if (!dryRun) {
                    const data = {}
                    changedFields.forEach(field => {
                        data[field] = CODE_FIELDS.indexOf(field) >= 0 ? diff.changed[field] : fromPlainJson(diff.changed[field])
                    })
                    await GenericResolver.updateEntity(db, context, 'CmsPage', {_id: docId, _version, ...data})
                    Cache.clearStartWith(getCmsPageCacheClearKeys({_version, slug: doc.slug}))
                    if (data.slug && data.slug !== doc.slug) {
                        Cache.clearStartWith(getCmsPageCacheClearKeys({_version, slug: data.slug}))
                    }
                }
                result.updated++
                result.slugs.push(label + ': ' + changedFields.join(', ') +
                    (diff.forced.length ? ' (forced, admin changes overwritten: ' + diff.forced.join(', ') + ')' : ''))
            }
            if (!dryRun) {
                const newSlug = fileValues.slug || doc.slug
                if (newSlug !== itemState.slug || !sameHashes(diff.base, itemState.fields)) {
                    state.items[docId] = {slug: newSlug, fields: diff.base}
                    stateChanged = true
                }
            }
        } catch (e) {
            result.errors.push(`${label}: ${e.message}`)
        }
    }

    if (!dryRun && stateChanged) {
        state.type = 'CmsPage'
        writeExportState(root, state)
    }
    return result
}

/**
 * import of page files (zip of the page list or folder cmspages of "import all"): one path for both.
 * @param files [{path, content}] page files, without the baseline file
 * @param baseline {_id: {fields}} of the zip or null (see takeZipBaseline)
 * @returns {created, updated, unchanged, skipped, conflicts, slugs, errors}
 */
export const importCmsPageFiles = async ({db, context, files, _version, createMissing = true, dryRun = false, baseline = null, force = false}) => {
    const {pages, errors} = filesToCmsPages(files)
    if (pages.length === 0) {
        return {created: 0, updated: 0, unchanged: 0, skipped: 0, conflicts: 0, slugs: [], errors: errors.length ? errors : ['no page.json found']}
    }
    const result = await importCmsPages({db, context, pages, _version, createMissing, dryRun, baseline, force})
    result.errors.unshift(...errors)
    return result
}

/**
 * handler for api/util/typeFiles.mjs: pages are part of "export / import all" (folder cmspages),
 * the per type export of the pages has its own UI (exportCmsPages / importCmsPages)
 */
export const cmsPageTypeFilesHandler = {
    capability: CAPABILITY_CMS_PAGE_FILES,
    folder: 'cmspages',
    perType: false,
    // AGENTS.md / CLAUDE.md + Lunuc reference, optional part of "export all"
    aiGuideFiles: () => buildAiGuideFiles(),
    // the import names pages by slug, not by folder (deselecting entries in the preview)
    entryName: (metaFile) => metaFile.path.endsWith(CMS_PAGE_META_FILE) ? JSON.parse(metaFile.content).slug : null,
    // the zip carries a baseline (_export-state.json), typeFiles.mjs passes it to importFiles
    supportsBaseline: true,
    entryList: {fields: ['slug'], sort: {slug: 1}, ignored: () => CMS_PAGE_RUNTIME_FIELDS, folders: cmsPageFolders, name: 'slug'},
    exportFiles: async ({db, context, ids, all, folders}) => {
        const pages = await getCmsPagesForExport({db, context, ...(all ? {filter: {}} : {ids})})
        return cmsPagesToZipFiles(pages, folders && {folders: pages.map(page => folders.get(page._id))})
    },
    importFiles: async ({db, context, files, dryRun, createMissing, baseline, force}) => {
        const {slugs, ...result} = await importCmsPageFiles({db, context, files, createMissing, dryRun, baseline, force})
        return {...result, names: slugs}
    }
}

export {slugToFolder, toPlainJson, fromPlainJson}
