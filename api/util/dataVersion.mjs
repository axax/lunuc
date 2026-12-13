/**
 * Versions of the data (staging) for the admin and the api: list, compare with live, apply to live,
 * discard. The data layer is api/util/versionOverlay.mjs, this adds the rights, labels, caches and hooks.
 *
 * Hooks: dataVersionEntries {version, collection, entries: [{..., doc, live}]} - add url / previewUrl
 *                            (links to the entry live and in the version, e.g. cms pages)
 *        dataVersionApplied {db, context, version, applied: [{collection, _id, action, before, after}]}
 *        dataVersionReset   {db, context, version, collections, removed: [{collection, _id, created, doc}]}
 * Both run on live (runLive), also when the request works in a version: what an extension does there
 * (re-register hooks / cronjobs, search index, files of media) must happen on live.
 * (extension history records the applied changes - they can be undone there; cms clears its page cache)
 */
import Util from './index.mjs'
import Cache from '../../util/cache.mjs'
import Hook from '../../util/hook.cjs'
import {CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_PUBLISH_STAGING} from '../../util/capabilities.mjs'
import {
    isValidVersion, listVersions, compareVersion, applyVersion, resetVersion, getVersionedCollections, runLive, changedFields
} from './versionOverlay.mjs'

const checkVersion = version => {
    if (!isValidVersion(version)) throw new Error(`invalid version "${version}"`)
}

// what the admin shows for an entry
const LABEL_FIELDS = ['slug', 'name', 'title', 'key', 'username']
const labelOf = doc => {
    if (!doc) return null
    const field = LABEL_FIELDS.find(f => doc[f] !== undefined && doc[f] !== null && doc[f] !== '')
    const value = field ? doc[field] : null
    return value && typeof value === 'object' ? JSON.stringify(value) : value
}

// "Collection:_id" -> {collection: [ids]}
const groupEntries = entries => {
    if (!entries) return null
    const grouped = {}
    entries.forEach(entry => {
        const i = String(entry).indexOf(':')
        if (i > 0) (grouped[entry.substring(0, i)] = grouped[entry.substring(0, i)] || []).push(entry.substring(i + 1))
    })
    return grouped
}

const clearCaches = collections => {
    // GenericResolver caches ('$Collection', 'Collection<userId>') - all namespaces
    Cache.clearStartWith(collections.flatMap(name => ['$' + name, name]))
}

/** versions with changes: [{name, collections: [{collection, count}], total}] */
export const listDataVersions = async ({db, context}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_ACCESS_ADMIN_PAGE)
    const versions = await listVersions(db)
    return Object.keys(versions).sort().map(name => {
        const collections = Object.entries(versions[name]).map(([collection, count]) => ({collection, count}))
        return {name, collections, total: collections.reduce((n, c) => n + c.count, 0)}
    })
}

/**
 * the entries of a version against live:
 * [{entry, collection, _id, state, action, reason, label, fields, modifiedAt, url, previewUrl}]
 * fields: the changed fields of a changed entry
 */
export const compareDataVersion = async ({db, context, version}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_ACCESS_ADMIN_PAGE)
    checkVersion(version)
    const result = []
    for (const collection of getVersionedCollections()) {
        const entries = (await compareVersion(db, collection, version)).map(e => ({
            entry: collection + ':' + e._id,
            collection,
            _id: String(e._id),
            state: e.state,
            action: e.action || null,
            reason: e.reason || null,
            label: labelOf(e.doc) || labelOf(e.live) || String(e._id),
            fields: e.doc && e.live ? changedFields(e.live, e.doc) : null,
            modifiedAt: e.doc && e.doc.modifiedAt ? new Date(e.doc.modifiedAt).getTime() || null : null,
            doc: e.doc,
            live: e.live
        }))
        if (entries.length) Hook.call('dataVersionEntries', {version, collection, entries})
        entries.forEach(({doc, live, ...entry}) => result.push(entry))
    }
    // the latest changes first
    return result.sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0))
}

/**
 * applies a version (or the given entries "Collection:_id") to live, conflicts only with force
 * @returns {applied, conflicts, failed} as entries "Collection:_id" (+ reason / message)
 */
export const applyDataVersion = async ({db, context, version, entries, force = false}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_PUBLISH_STAGING)
    checkVersion(version)
    const only = groupEntries(entries)
    const result = {applied: [], conflicts: [], failed: []}, applied = [], touched = []
    for (const collection of getVersionedCollections()) {
        if (only && !only[collection]) continue
        const r = await runLive(() => applyVersion(db, collection, version, {ids: only ? only[collection] : undefined, force}))
        r.applied.forEach(a => {
            result.applied.push(collection + ':' + a._id)
            applied.push({collection, ...a})
        })
        r.conflicts.forEach(c => result.conflicts.push(`${collection}:${c._id} (${c.reason})`))
        r.failed.forEach(f => result.failed.push(`${collection}:${f._id} (${f.message})`))
        if (r.applied.length) touched.push(collection)
    }
    if (touched.length) {
        await runLive(async () => {
            // file-backed values of the version become the files of live
            await Util.applyKeyValueGlobalVersionFiles(db, version,
                applied.filter(a => a.collection === 'KeyValueGlobal' && a.action !== 'delete').map(a => a.after))
            clearCaches(touched)
            Hook.call('dataVersionApplied', {db, context, version, applied})
        })
    }
    return result
}

/** discards a version (or the given entries) - they show live again. @returns number of discarded entries */
export const resetDataVersion = async ({db, context, version, entries}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_PUBLISH_STAGING)
    checkVersion(version)
    const only = groupEntries(entries)
    const removed = [], touched = []
    for (const collection of getVersionedCollections()) {
        if (only && !only[collection]) continue
        const r = await resetVersion(db, collection, version, {ids: only ? only[collection] : undefined})
        if (r.length) {
            r.forEach(entry => removed.push({collection, ...entry}))
            touched.push(collection)
        }
    }
    if (touched.length) {
        await runLive(async () => {
            await Util.removeKeyValueGlobalVersionFiles(version,
                removed.filter(e => e.collection === 'KeyValueGlobal').map(e => e.doc))
            clearCaches(touched)
            Hook.call('dataVersionReset', {db, context, version, collections: touched, removed})
        })
    }
    return removed.length
}
