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
import {CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_PUBLISH_STAGING, CAPABILITY_MANAGE_OTHER_USERS} from '../../util/capabilities.mjs'
import {
    isValidVersion, listVersions, compareVersion, applyVersion, resetVersion, getVersionedCollections, runLive, changedFields,
    versionEntryIdsMatching, versionEntry, runtimeFieldsOf, documentHash, runWithVersion, VERSIONED_CORE_COLLECTIONS, resolveVersionConflict, mergeVersionEntry
} from './versionOverlay.mjs'
import {getType} from '../../util/types.mjs'
import {createMatchForCurrentUser} from './dbquery.mjs'
import GenericResolver from '../resolver/generic/genericResolver.mjs'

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

/*
 The entries of a version a user may see: the same read rights as the GenericResolver (createdBy /
 ownerGroup, without manage_other_users; extension userrestriction via enhanceTypeMatch). Listing,
 comparing, applying and discarding only touch these entries - changes of other users (e.g. pages
 of another site) are neither counted, shown nor applied.
 @returns 'all', or a Set of _ids as strings
 */
const readableEntryIds = async (db, context, collection, version) => {
    let match
    try {
        match = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
            ? {} : await createMatchForCurrentUser({typeName: collection, db, context})
    } catch (e) {
        match = null
    }
    if (!match) return new Set()
    match = {...match}
    Hook.call('enhanceTypeMatch', {type: collection, context, match})
    if (Object.keys(match).length === 0) return 'all'
    return versionEntryIdsMatching(db, collection, version, match)
}

// the ids to apply / discard: the asked ones (or all) the user may see; null = all of the collection
const allowedIds = async (db, context, collection, version, asked) => {
    const readable = await readableEntryIds(db, context, collection, version)
    if (readable === 'all') return asked || null
    return (asked || [...readable]).filter(id => readable.has(String(id)))
}

/** versions with changes: [{name, collections: [{collection, count}], total}] */
export const listDataVersions = async ({db, context}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_ACCESS_ADMIN_PAGE)
    const versions = await listVersions(db)
    const result = []
    for (const name of Object.keys(versions).sort()) {
        const collections = []
        for (const [collection, count] of Object.entries(versions[name])) {
            const readable = await readableEntryIds(db, context, collection, name)
            const visible = readable === 'all' ? count : readable.size
            if (visible > 0) collections.push({collection, count: visible})
        }
        if (collections.length) {
            result.push({name, collections, total: collections.reduce((n, c) => n + c.count, 0)})
        }
    }
    return result
}

/**
 * the entries of a version against live:
 * [{entry, collection, _id, state, action, reason, label, fields, modifiedAt, url, previewUrl}]
 * fields: the changed fields of a changed entry
 * @param collection only the entries of this type (default: all)
 */
export const compareDataVersion = async ({db, context, version, collection: only}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_ACCESS_ADMIN_PAGE)
    checkVersion(version)
    const result = []
    for (const collection of getVersionedCollections()) {
        if (only && collection !== only) continue
        const readable = await readableEntryIds(db, context, collection, version)
        if (readable !== 'all' && !readable.size) continue
        const runtimeFields = runtimeFieldsOf(collection)
        const entries = (await compareVersion(db, collection, version))
            .filter(e => readable === 'all' || readable.has(String(e._id))).map(e => ({
            entry: collection + ':' + e._id,
            collection,
            _id: String(e._id),
            state: e.state,
            action: e.action || null,
            reason: e.reason || null,
            label: labelOf(e.doc) || labelOf(e.live) || String(e._id),
            fields: e.doc && e.live ? changedFields(e.live, e.doc, runtimeFields) : null,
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
        const ids = await allowedIds(db, context, collection, version, only ? only[collection] : null)
        if (ids && !ids.length) continue
        const r = await runLive(() => applyVersion(db, collection, version, {ids: ids || undefined, force}))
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
        const ids = await allowedIds(db, context, collection, version, only ? only[collection] : null)
        if (ids && !ids.length) continue
        const r = await resetVersion(db, collection, version, {ids: ids || undefined})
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


// ─── diff of one entry and resolving a conflict (admin /admin/staging) ─────────────────────────

// "Collection:_id" -> {collection, _id} of a versioned collection, otherwise an error
const parseEntry = entry => {
    const i = String(entry || '').indexOf(':')
    const collection = i > 0 ? entry.substring(0, i) : ''
    const _id = i > 0 ? entry.substring(i + 1) : ''
    if (!collection || !_id || getVersionedCollections().indexOf(collection) < 0) {
        throw new Error(`invalid entry "${entry}"`)
    }
    return {collection, _id}
}

// only entries the user may read (same rule as the list)
const checkReadable = async (db, context, collection, version, _id) => {
    const readable = await readableEntryIds(db, context, collection, version)
    if (readable !== 'all' && !readable.has(String(_id))) {
        throw new Error('entry not found')
    }
}

// fields that are never shown (hashes of passwords / tokens, see the field property "hash")
const hiddenFields = collection => {
    const type = getType(collection)
    return new Set(['_v', ...((type && type.fields) || []).filter(f => f.hash).map(f => f.name)])
}

// value of a field for the diff: text as it is (code: line diff), everything else as formatted json
const diffValue = value => value === undefined ? null :
    typeof value === 'string' ? value : JSON.stringify(value, null, 2)

// state of a field on both sides, see writeConflictValues
const fieldHash = (e, field) => documentHash({live: (e.live || {})[field], version: (e.doc || {})[field]})

/**
 * the fields of one entry that differ between live and the version - loaded on demand (only this entry is read)
 * @returns {entry, state, action, reason, fields: [{field, live, version, text, hash}]} live / version: null = not set
 */
export const dataVersionEntryDiff = async ({db, context, version, entry}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_ACCESS_ADMIN_PAGE)
    checkVersion(version)
    const {collection, _id} = parseEntry(entry)
    await checkReadable(db, context, collection, version, _id)
    const e = await versionEntry(db, collection, version, _id)
    if (!e) throw new Error('entry not found')
    const hidden = hiddenFields(collection)
    const live = e.live || {}, doc = e.doc || {}
    const fields = changedFields(e.live, e.doc, runtimeFieldsOf(collection)).filter(field => !hidden.has(field)).sort().map(field => ({
        field,
        live: diffValue(live[field]),
        version: diffValue(doc[field]),
        // both texts (or one missing): line diff in the admin
        text: (live[field] === undefined || typeof live[field] === 'string') && (doc[field] === undefined || typeof doc[field] === 'string'),
        // function: only evaluated if the query asks for it
        hash: () => fieldHash(e, field)
    }))
    return {entry, state: e.state, action: e.action || null, reason: e.reason || null, hasBase: !!e.base, fields}
}

/**
 * writes new texts for fields in conflict into the version (put together from both sides in
 * the admin) - like every other change of the entry by GenericResolver, so all rights of the type apply (e.g.
 * run_script for a CronJob): publish_staging alone allows to take over changes, not to write new code
 * @param values json {field: {value, hash}} hash: DataVersionFieldDiff.hash, the state the text is based on
 * @returns names of the fields
 */
const writeConflictValues = async ({db, context, version, collection, _id, values}) => {
    if (!values) return []
    const parsed = JSON.parse(values), fields = Object.keys(parsed)
    if (!fields.length) return []
    if (VERSIONED_CORE_COLLECTIONS.includes(collection)) throw new Error(`no new values for ${collection}`)
    const e = await versionEntry(db, collection, version, _id)
    if (!e || e.state !== 'conflict' || !e.live || !e.doc) throw new Error('the entry has no conflict')
    const type = getType(collection), hidden = hiddenFields(collection)
    const known = new Set(((type && type.fields) || []).filter(f => !f.readOnly).map(f => f.name))
    const data = {}
    fields.forEach(field => {
        const {value, hash} = parsed[field] || {}
        if (!known.has(field) || hidden.has(field) || typeof value !== 'string' ||
            typeof e.live[field] !== 'string' || typeof e.doc[field] !== 'string') {
            throw new Error(`field "${field}" can not be changed here`)
        }
        if (hash !== fieldHash(e, field)) throw new Error(`"${field}" was changed in the meantime - load the page again`)
        if (value !== e.doc[field]) data[field] = value
    })
    if (Object.keys(data).length) {
        await runWithVersion(version, () => GenericResolver.updateEntity(db, context, collection, {_id: String(e._id), ...data}))
    }
    return fields
}

/**
 * resolves the conflict of one entry: fromLive = fields that get the live value, the rest keeps the version.
 * values: new texts, see writeConflictValues.
 * Only the version is written (live stays as it is), the entry can be applied afterwards
 * @returns {entry, state}
 */
export const resolveDataVersionConflict = async ({db, context, version, entry, fromLive, values}) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_PUBLISH_STAGING)
    checkVersion(version)
    const {collection, _id} = parseEntry(entry)
    await checkReadable(db, context, collection, version, _id)
    const hidden = hiddenFields(collection)
    const written = await writeConflictValues({db, context, version, collection, _id, values})
    const after = await resolveVersionConflict(db, collection, version, _id, {
        fromLive: (fromLive || []).filter(field => typeof field === 'string' && !hidden.has(field) && !written.includes(field))
    })
    clearCaches([collection])
    return {entry, state: after ? after.state : null}
}

/**
 * three way merge of a conflict (only entries with a stored base, see versionOverlay.mjs mergeVersionEntry):
 * dryRun shows what would happen (needs only admin access), otherwise it is written into the version
 * (publish_staging) - if conflicts remain only with resolveRemaining (fromLive: remaining fields that take live)
 * @returns {entry, state, hasBase, fromLive, merged, conflicts, written}
 */
export const mergeDataVersionEntry = async ({db, context, version, entry, fromLive, dryRun = false, resolveRemaining = false, values}) => {
    await Util.checkIfUserHasCapability(db, context, dryRun ? CAPABILITY_ACCESS_ADMIN_PAGE : CAPABILITY_PUBLISH_STAGING)
    checkVersion(version)
    const {collection, _id} = parseEntry(entry)
    await checkReadable(db, context, collection, version, _id)
    const hidden = hiddenFields(collection)
    const written = dryRun ? [] : await writeConflictValues({db, context, version, collection, _id, values})
    const result = await mergeVersionEntry(db, collection, version, _id, {
        fromLive: (fromLive || []).filter(field => typeof field === 'string' && !hidden.has(field)),
        dryRun: !!dryRun,
        resolveRemaining: !!resolveRemaining,
        keepVersion: written
    })
    if (result.written) {
        clearCaches([collection])
    }
    const visible = list => list.filter(field => !hidden.has(field))
    return {entry, ...result, fromLive: visible(result.fromLive), merged: visible(result.merged), conflicts: visible(result.conflicts)}
}
