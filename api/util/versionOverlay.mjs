/**
 * Versions of the data (staging): a version only contains what was changed, created or deleted in it,
 * everything else comes read-only from the live collection.
 *
 *   <Collection>            live
 *   <Collection>_<version>  changes of the version:
 *                             changed / new entry: the whole document + _v: {hash}  (hash of the live
 *                                                  document when it was copied, null for a new one)
 *                             deleted entry:       {_id, _v: {hash, deleted: true}}
 *
 * The version of a request is kept in an AsyncLocalStorage (runRequestContext / runWithVersion), set by
 * the request handling (hostrule, url, admin switch). With liveReadOnly in the context (protected live,
 * api/util/requestVersion.mjs) every write to a versioned collection on live is rejected - changes are
 * only possible in a version. The methods of the mongodb Collection are wrapped once
 * (installVersionOverlay): without a version, or for a collection that is not versioned, the original
 * method runs unchanged (live: no extra cost besides getStore()). With a version, every method of a
 * versioned collection either has an overlay implementation below, or throws - nothing reaches the live
 * collection by accident.
 */
import {AsyncLocalStorage} from 'async_hooks'
import crypto from 'crypto'
import {Collection, BSON, ObjectId} from 'mongodb'
import Cache from '../../util/cache.mjs'

const versionContext = new AsyncLocalStorage()
const versioned = new Set()
const ORIGINAL = {}

const VERSION_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
const NOT_DELETED = {'_v.deleted': {$ne: true}}
// stages that must be the first of a pipeline - impossible after the $unionWith of a version
const FIRST_STAGES = ['$text', '$geoNear', '$search', '$searchMeta', '$vectorSearch', '$collStats', '$indexStats', '$changeStream', '$listSearchIndexes']
const WRITING_STAGES = ['$out', '$merge']

export class VersionOverlayError extends Error {
}

const unsupportedError = (what, version) =>
    new VersionOverlayError(`${what} is not supported in version "${version}" (staging) - only on live`)

const unsupported = (what, version) => {
    throw unsupportedError(what, version)
}

export const LIVE_READ_ONLY_MESSAGE = 'Live ist geschützt: Änderungen sind nur auf Staging möglich, übernommen werden sie von jemandem mit der Berechtigung publish_staging'

// ─── version context ─────────────────────────────────────────────────────────────────────────
export const isValidVersion = version => typeof version === 'string' && VERSION_RE.test(version) &&
    !['default', 'undefined', 'null'].includes(version)

// context outside of any request context: only set in a worker thread that runs for one request
// (api / cronjob scripts, see util/require.mjs createScriptForWorker) - never in the main thread
let defaultContext
const currentContext = () => versionContext.getStore() || defaultContext

export const getCurrentVersion = () => {
    const store = currentContext()
    return store ? store.version : undefined
}

/** the context of the current request {version, liveReadOnly} - to continue it elsewhere (worker threads) */
export const getVersionContext = () => ({...currentContext()})

/** worker thread of one request: everything it does runs in the context of that request */
export const setDefaultVersionContext = context => {
    defaultContext = context && (context.version || context.liveReadOnly) ?
        {version: context.version || undefined, liveReadOnly: !!context.liveReadOnly} : undefined
}

/**
 * key for a map of loads currently running (shared by concurrent callers): a load in a version must never
 * be shared with one of live or another version
 */
export const versionKey = key => {
    const version = getCurrentVersion()
    return version ? key + '|@' + version : key
}

/**
 * runs fn (and everything it awaits) in a new context, nothing is inherited (start of a request, worker)
 * @param version null/undefined: live
 * @param liveReadOnly true: no writes to versioned collections on live
 */
export const runRequestContext = ({version, liveReadOnly} = {}, fn) =>
    versionContext.run({version: version || undefined, liveReadOnly: !!liveReadOnly}, fn)

/** runs fn in the version (null/undefined: live), the protection of live stays as it is */
export const runWithVersion = (version, fn) => runRequestContext({...currentContext(), version}, fn)

/** runs fn on live, also inside a request of a version (e.g. to apply a version to live) */
export const runLive = fn => runWithVersion(undefined, fn)

// versioned collections of the core with their own schema (no type with collectionClonable)
export const VERSIONED_CORE_COLLECTIONS = ['KeyValueGlobal']

export const setVersionedCollections = names => {
    versioned.clear()
    names.forEach(n => versioned.add(n))
}

export const addVersionedCollection = name => versioned.add(name)

export const isVersionedCollection = name => versioned.has(name)

export const getVersionedCollections = () => [...versioned]

export const versionCollectionName = (name, version) => name + '_' + version

// the version a call of a collection runs in, or undefined (live / not versioned)
const activeVersion = collection => {
    const store = currentContext()
    return store && store.version && versioned.has(collection.collectionName) ? store.version : undefined
}

const isLiveReadOnly = collection => {
    const store = currentContext()
    return !!(store && store.liveReadOnly && versioned.has(collection.collectionName))
}

/**
 * throws if the current request may not change the collection on live (protected live) - to check before
 * something outside of the db happens (e.g. a file is written before its entry is created)
 */
export const assertLiveWritable = collectionName => {
    const store = currentContext()
    if (store && !store.version && store.liveReadOnly && versioned.has(collectionName)) {
        throw new VersionOverlayError(LIVE_READ_ONLY_MESSAGE)
    }
}

// ─── helpers ─────────────────────────────────────────────────────────────────────────────────
// the collection of the version, from the same db as the live collection
const versionCollectionOf = (live, version) => live.s.db.collection(versionCollectionName(live.collectionName, version))

// findOne of the driver calls this.find, which is wrapped: in a request of a version it returned the document of the
// version instead of the live one. So it is built from the original find here
const originalFindOne = async (collection, filter = {}, options = {}) => {
    const cursor = ORIGINAL.find.call(collection, filter, {...options, singleBatch: true}).limit(1)
    try {
        return await cursor.next()
    } finally {
        await cursor.close()
    }
}
const call = (method, collection, ...args) => method === 'findOne' ?
    originalFindOne(collection, ...args) : ORIGINAL[method].apply(collection, args)
// the base of an entry (_v.base, copy of live when the entry was copied into the version) is large and only
// needed for the merge: left out of every other read of a version collection
const BASE_EXCLUDED = {projection: {'_v.base': 0}}

/** top level fields that differ between two documents (without _id, the marker _v and the fields in ignore) */
export const changedFields = (a, b, ignore = []) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])]
    .filter(key => key !== '_id' && key !== '_v' && !ignore.includes(key) && documentHash({v: (a || {})[key]}) !== documentHash({v: (b || {})[key]}))

export const documentHash = doc => doc ? crypto.createHash('sha1').update(BSON.serialize(doc)).digest('base64') : null

// fields with runtime state of a collection (e.g. CronJob.lastRunAt, written by every run): no content, a change
// of them is neither a change nor a conflict, and applying a version keeps the value of live
let runtimeFieldsProvider = () => []
export const setRuntimeFieldsProvider = fn => {
    runtimeFieldsProvider = fn
}
export const runtimeFieldsOf = collectionName => runtimeFieldsProvider(collectionName)

// hash of the content of a document (without the runtime fields)
const contentHash = (doc, runtimeFields) => {
    if (!doc || !runtimeFields.some(field => field in doc)) return documentHash(doc)
    const content = {...doc}
    runtimeFields.forEach(field => delete content[field])
    return documentHash(content)
}

// the document with the runtime fields of live
const withLiveRuntimeFields = (doc, liveDoc, runtimeFields) => {
    if (!doc || !liveDoc || !runtimeFields.length) return doc
    const result = {...doc}
    runtimeFields.forEach(field => {
        if (liveDoc[field] === undefined) delete result[field]
        else result[field] = liveDoc[field]
    })
    return result
}

const stripMarker = doc => {
    if (doc && doc._v !== undefined) delete doc._v
    return doc
}

// ids of all entries of the version (changed, new and deleted) - small, read per query
const idsInVersion = ver => call('distinct', ver, '_id', {})

/*
 * the stages that turn the live collection into the view of the version. filter: applied to both parts
 * (live: before the $unionWith, so it can use the indexes of live)
 */
const overlayFromIds = (ver, ids, filter) => [
    {$match: filter ? {$and: [{_id: {$nin: ids}}, filter]} : {_id: {$nin: ids}}},
    {$unionWith: {coll: ver.collectionName, pipeline: [{$match: NOT_DELETED}, {$unset: '_v'}, ...(filter ? [{$match: filter}] : [])]}}
]

/** the stages that turn the live collection into the view of the version (first stages of a pipeline) */
export const overlayStages = async (live, version) => {
    const ver = versionCollectionOf(live, version)
    const ids = await idsInVersion(ver)
    return ids.length ? overlayFromIds(ver, ids) : []
}

const stageName = stage => Object.keys(stage)[0]

/*
 * sub pipelines ($lookup, $unionWith, $facet, $graphLookup) that read a versioned collection get the
 * overlay as well. A $lookup with localField/foreignField becomes one with let/pipeline (the equality
 * of localField/foreignField would otherwise only apply to the live part)
 */
const rewritePipeline = async (db, pipeline, version) => {
    const result = []
    for (let i = 0; i < pipeline.length; i++) {
        const stage = pipeline[i]
        const name = stageName(stage)
        if (WRITING_STAGES.includes(name)) unsupported(`aggregate with ${name}`, version)
        if (FIRST_STAGES.includes(name)) unsupported(`aggregate with ${name}`, version)
        if (name === '$lookup') {
            result.push({$lookup: await rewriteLookup(db, stage.$lookup, version)})
        } else if (name === '$unionWith') {
            const spec = typeof stage.$unionWith === 'string' ? {coll: stage.$unionWith} : stage.$unionWith
            const sub = await rewritePipeline(db, spec.pipeline || [], version)
            const prefix = versioned.has(spec.coll) ? await overlayStages(db.collection(spec.coll), version) : []
            result.push(prefix.length ?
                {$unionWith: {coll: spec.coll, pipeline: [...prefix, ...sub]}} :
                {$unionWith: {...spec, pipeline: sub}})
        } else if (name === '$facet') {
            const facets = {}
            for (const key of Object.keys(stage.$facet)) {
                facets[key] = await rewritePipeline(db, stage.$facet[key], version)
            }
            result.push({$facet: facets})
        } else if (name === '$graphLookup' && versioned.has(stage.$graphLookup.from)) {
            unsupported('$graphLookup', version)
        } else {
            result.push(stage)
        }
    }
    return result
}

const rewriteLookup = async (db, spec, version) => {
    const sub = spec.pipeline ? await rewritePipeline(db, spec.pipeline, version) : undefined
    if (!versioned.has(spec.from)) {
        return sub ? {...spec, pipeline: sub} : spec
    }
    const prefix = await overlayStages(db.collection(spec.from), version)
    if (!prefix.length) {
        return sub ? {...spec, pipeline: sub} : spec
    }
    if (spec.localField === undefined) {
        return {...spec, pipeline: [...prefix, ...(sub || [])]}
    }
    // localField/foreignField -> let/pipeline, same matching rules: a value or any value of an array
    const {localField, foreignField, ...rest} = spec
    const list = v => ({$cond: [{$isArray: v}, v, [v]]})
    return {
        ...rest,
        let: {...(spec.let || {}), lunucLocalValue: '$' + localField},
        pipeline: [
            ...prefix,
            {$match: {$expr: {$gt: [{$size: {$setIntersection: [list('$' + foreignField), list('$$lunucLocalValue')]}}, 0]}}},
            ...(sub || [])
        ]
    }
}

// operators that only work in the first stage of the live collection (not in the version part)
const NOT_PUSHABLE = ['$text', '$near', '$nearSphere', '$where']
const pushable = value => {
    if (!value || typeof value !== 'object' || value._bsontype) return true
    if (Array.isArray(value)) return value.every(pushable)
    return Object.keys(value).every(key => !NOT_PUSHABLE.includes(key) && pushable(value[key]))
}

// the leading $match stages of a pipeline as one filter
const leadingMatch = stages => {
    let i = 0
    const conditions = []
    while (i < stages.length && stageName(stages[i]) === '$match') conditions.push(stages[i++].$match)
    const filter = conditions.length === 0 ? null : conditions.length === 1 ? conditions[0] : {$and: conditions}
    return {filter, rest: stages.slice(i)}
}

/*
 * pipeline of the version view + the given stages, run on the live collection. The leading $match of the
 * stages is applied to both parts of the view (before the $unionWith: the live part uses its indexes,
 * instead of merging the whole collection first). allowDiskUse: the $sort after the $unionWith can't
 * use an index - without it a large collection fails with "Sort exceeded memory limit"
 */
const versionAggregate = async (live, version, stages, options) => {
    const ver = versionCollectionOf(live, version)
    const ids = await idsInVersion(ver)
    const rest = await rewritePipeline(live.s.db, stages, version)
    const finalOptions = {allowDiskUse: true, ...(options || {})}
    if (!ids.length) return call('aggregate', live, rest, finalOptions)
    const {filter, rest: after} = leadingMatch(rest)
    const pipeline = filter && pushable(filter) ?
        [...overlayFromIds(ver, ids, filter), ...after] :
        [...overlayFromIds(ver, ids), ...rest]
    return call('aggregate', live, pipeline, finalOptions)
}

const normalizeSort = sort => {
    if (!sort) return null
    if (Array.isArray(sort)) {
        // ['a', 1] or [['a', 1], ['b', -1]] or ['a', 'b']
        const pairs = Array.isArray(sort[0]) ? sort : (sort.length === 2 && typeof sort[1] !== 'string' ? [sort] : sort.map(k => [k, 1]))
        return Object.fromEntries(pairs.map(([k, d]) => [k, d === 'desc' || d === 'descending' || d === -1 ? -1 : 1]))
    }
    if (typeof sort === 'string') return {[sort]: 1}
    return Object.fromEntries(Object.entries(sort).map(([k, d]) => [k, d === 'desc' || d === 'descending' || d === -1 ? -1 : (typeof d === 'object' ? d : 1)]))
}

const findStages = (filter, {sort, skip, limit, projection} = {}) => {
    const stages = []
    if (filter && Object.keys(filter).length) stages.push({$match: filter})
    const s = normalizeSort(sort)
    if (s && Object.keys(s).length) stages.push({$sort: s})
    if (skip) stages.push({$skip: skip})
    if (limit) stages.push({$limit: Math.abs(limit)})
    if (projection && Object.keys(projection).length) stages.push({$project: projection})
    return stages
}

/*
 * find() of a version: collects sort / skip / limit / project like a FindCursor (the order of the calls
 * does not matter) and runs the aggregation of the version on the first read
 */
class VersionFindCursor {
    constructor(live, version, filter, options) {
        this._live = live
        this._version = version
        this._filter = filter || {}
        this._options = {...(options || {})}
        this._transforms = []
        this._cursor = null
    }

    sort(sort, direction) {
        this._options.sort = direction !== undefined ? [sort, direction] : sort
        return this
    }

    skip(n) {
        this._options.skip = n
        return this
    }

    limit(n) {
        this._options.limit = n
        return this
    }

    project(projection) {
        this._options.projection = projection
        return this
    }

    filter(filter) {
        this._filter = filter
        return this
    }

    map(fn) {
        this._transforms.push(fn)
        return this
    }

    // only meaningful for the live query plan - ignored in a version
    batchSize() { return this }
    hint() { return this }
    comment() { return this }
    maxTimeMS() { return this }
    allowDiskUse() { return this }
    collation(collation) {
        this._options.collation = collation
        return this
    }

    async _open() {
        if (!this._cursor) {
            const {collation, sort, skip, limit, projection} = this._options
            this._cursor = await versionAggregate(this._live, this._version,
                findStages(this._filter, {sort, skip, limit, projection}), collation ? {collation} : {})
            this._transforms.forEach(fn => this._cursor = this._cursor.map(fn))
        }
        return this._cursor
    }

    async toArray() { return (await this._open()).toArray() }
    // the query plan of the pipeline of the version (slow query analysis)
    async explain(verbosity) { return (await this._open()).explain(verbosity) }
    rewind() {
        if (this._cursor) this._cursor.rewind()
    }
    async next() { return (await this._open()).next() }
    async tryNext() { return (await this._open()).tryNext() }
    async hasNext() { return (await this._open()).hasNext() }
    async forEach(fn) { return (await this._open()).forEach(fn) }
    async close() { if (this._cursor) await this._cursor.close() }
    async count() { return countDocuments(this._live, this._version, this._filter) }

    async* [Symbol.asyncIterator]() {
        const cursor = await this._open()
        for await (const doc of cursor) yield doc
    }
}

// aggregate() of a version: returns synchronously like the driver, the pipeline is built on the first read
class VersionAggregationCursor extends VersionFindCursor {
    constructor(live, version, pipeline, options) {
        super(live, version, {}, {})
        this._pipeline = pipeline
        this._aggregateOptions = options
    }

    async _open() {
        if (!this._cursor) {
            this._cursor = await versionAggregate(this._live, this._version, this._pipeline, this._aggregateOptions)
            this._transforms.forEach(fn => this._cursor = this._cursor.map(fn))
        }
        return this._cursor
    }
}

const countDocuments = async (live, version, filter, options = {}) => {
    const stages = [{$match: filter || {}}]
    if (options.skip) stages.push({$skip: options.skip})
    if (options.limit) stages.push({$limit: options.limit})
    stages.push({$count: 'n'})
    const [res] = await (await versionAggregate(live, version, stages)).toArray()
    return res ? res.n : 0
}

// the first matching document of the version view (sort of the options), or null
const findFirst = async (live, version, filter, options = {}) => {
    const docs = await (await versionAggregate(live, version,
        findStages(filter, {sort: options.sort, limit: 1, projection: options.projection}),
        options.collation ? {collation: options.collation} : {})).toArray()
    return docs[0] || null
}

const isIdOnlyFilter = filter => filter && Object.keys(filter).length === 1 && filter._id !== undefined &&
    (typeof filter._id !== 'object' || filter._id === null || filter._id._bsontype)

/*
 * copies the live document into the version before its first change (atomic: two concurrent first
 * changes copy it once). @returns the version document or null if the entry does not exist
 */
const ensureInVersion = async (live, ver, _id) => {
    const inVersion = await call('findOne', ver, {_id})
    if (inVersion) return inVersion._v && inVersion._v.deleted ? null : inVersion
    const liveDoc = await call('findOne', live, {_id})
    if (!liveDoc) return null
    // base: the live document at this moment, for the three way merge when live changes too (versionMerge.mjs).
    // Read only by versionEntry - every other read of the version leaves it out (BASE_EXCLUDED)
    const {_id: ignore, ...base} = liveDoc
    await call('updateOne', ver, {_id}, {$setOnInsert: {...liveDoc, _v: {hash: contentHash(liveDoc, runtimeFieldsOf(live.collectionName)), base}}}, {upsert: true})
    return call('findOne', ver, {_id})
}

// unique indexes of the live collection (the version collection has none - its documents only make sense
// together with live): checked against the version view
const UNIQUE_INDEX_TTL_MS = 60 * 1000
const uniqueIndexCache = new Map()
const uniqueIndexes = async live => {
    const cached = uniqueIndexCache.get(live.collectionName)
    if (cached && Date.now() - cached.at < UNIQUE_INDEX_TTL_MS) return cached.list
    // an index with _id is always unique (the _id is) - nothing to check
    const list = (await call('indexes', live)).filter(index => index.unique && !('_id' in index.key))
    uniqueIndexCache.set(live.collectionName, {at: Date.now(), list})
    return list
}

const checkUnique = async (live, version, doc) => {
    if (!doc) return
    for (const index of await uniqueIndexes(live)) {
        const filter = {}
        let complete = true
        Object.keys(index.key).forEach(key => {
            const value = key.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), doc)
            if (value === undefined) complete = false
            // like mongodb: a missing field is indexed as null
            filter[key] = value === undefined ? null : value
        })
        if (!complete && index.sparse) continue
        const others = {$and: [filter, {_id: {$ne: doc._id}}, ...(index.partialFilterExpression ? [index.partialFilterExpression] : [])]}
        if (await findFirst(live, version, others, {projection: {_id: 1}})) {
            const error = new VersionOverlayError(`E11000 duplicate key error (version "${version}") index: ${index.name}`)
            error.code = 11000
            throw error
        }
    }
}

const writeResult = (fields) => ({acknowledged: true, ...fields})

// ─── writes ──────────────────────────────────────────────────────────────────────────────────
const insertDocs = async (live, version, docs) => {
    const ver = versionCollectionOf(live, version)
    const insertedIds = {}
    for (let i = 0; i < docs.length; i++) {
        const doc = docs[i]
        if (doc._id === undefined) doc._id = new BSON.ObjectId()
        if (await findFirst(live, version, {_id: doc._id}, {projection: {_id: 1}}) ||
            await call('findOne', live, {_id: doc._id}, {projection: {_id: 1}})) {
            const error = new VersionOverlayError(`E11000 duplicate key error (version "${version}") _id: ${doc._id}`)
            error.code = 11000
            throw error
        }
        await checkUnique(live, version, doc)
        // a deleted live entry with the same _id stays a tombstone - a new _id is a new entry
        await call('insertOne', ver, {...doc, _v: {hash: null}})
        insertedIds[i] = doc._id
    }
    return {insertedIds, insertedCount: docs.length}
}

/*
 * upsert in a version: the version collection computes the new document from filter and update
 * (mongodb rules), then it is checked against the view
 */
const upsertInVersion = async (live, version, filter, update, options, replace) => {
    const ver = versionCollectionOf(live, version)
    const _id = filter && filter._id !== undefined && isIdOnlyFilter(filter) ? filter._id : new BSON.ObjectId()
    if (await call('findOne', live, {_id}, {projection: {_id: 1}})) {
        // the _id exists live but is not visible (deleted in the version): no resurrection by upsert
        unsupported('upsert of an entry deleted in this version', version)
    }
    const res = replace ?
        await call('replaceOne', ver, {_id}, {...update, _v: {hash: null}}, {upsert: true}) :
        await call('updateOne', ver, {...filter, _id}, {...update, $setOnInsert: {...(update.$setOnInsert || {}), _v: {hash: null}}},
            {upsert: true, arrayFilters: options.arrayFilters})
    try {
        await checkUnique(live, version, stripMarker(await call('findOne', ver, {_id}, BASE_EXCLUDED)))
    } catch (e) {
        await call('deleteOne', ver, {_id})
        throw e
    }
    return {_id, res}
}

const modifyDocs = async (live, version, ids, apply) => {
    const ver = versionCollectionOf(live, version)
    let modifiedCount = 0
    for (const _id of ids) {
        const before = await ensureInVersion(live, ver, _id)
        if (!before) continue
        const res = await apply(ver, _id, before)
        const after = await call('findOne', ver, {_id}, BASE_EXCLUDED)
        try {
            await checkUnique(live, version, stripMarker({...after}))
        } catch (e) {
            await call('replaceOne', ver, {_id}, before)
            throw e
        }
        if (res && res.modifiedCount) modifiedCount++
    }
    return modifiedCount
}

const idsOf = async (live, version, filter, options = {}, one = false) => {
    if (one && isIdOnlyFilter(filter)) {
        const doc = await findFirst(live, version, filter, {projection: {_id: 1}})
        return doc ? [doc._id] : []
    }
    const docs = await (await versionAggregate(live, version,
        findStages(filter, {sort: options.sort, limit: one ? 1 : 0, projection: {_id: 1}}))).toArray()
    return docs.map(d => d._id)
}

const deleteDocs = async (live, version, ids) => {
    const ver = versionCollectionOf(live, version)
    for (const _id of ids) {
        const inVersion = await call('findOne', ver, {_id}, BASE_EXCLUDED)
        if (inVersion && inVersion._v && inVersion._v.hash === null) {
            // created in the version: gone without a trace
            await call('deleteOne', ver, {_id})
        } else {
            const hash = inVersion && inVersion._v ? inVersion._v.hash :
                contentHash(await call('findOne', live, {_id}), runtimeFieldsOf(live.collectionName))
            await call('replaceOne', ver, {_id}, {_v: {hash, deleted: true}}, {upsert: true})
        }
    }
    return ids.length
}

// ─── the overlay methods (this = live collection, version = active version) ───────────────────
const OVERLAY = {
    async findOne(version, filter = {}, options = {}) {
        if (isIdOnlyFilter(filter) && !options.projection) {
            const inVersion = await call('findOne', versionCollectionOf(this, version), filter, BASE_EXCLUDED)
            if (inVersion) return inVersion._v && inVersion._v.deleted ? null : stripMarker(inVersion)
            return call('findOne', this, filter)
        }
        return findFirst(this, version, filter, options)
    },
    find(version, filter = {}, options = {}) {
        return new VersionFindCursor(this, version, filter, options)
    },
    aggregate(version, pipeline = [], options = {}) {
        return new VersionAggregationCursor(this, version, pipeline, options)
    },
    countDocuments(version, filter, options) {
        return countDocuments(this, version, filter, options)
    },
    // deprecated driver method, still used by older code
    count(version, filter, options) {
        return countDocuments(this, version, filter, options)
    },
    estimatedDocumentCount(version) {
        return countDocuments(this, version, {})
    },
    async distinct(version, key, filter = {}) {
        const [res] = await (await versionAggregate(this, version, [
            {$match: filter},
            {$project: {v: '$' + key}},
            {$unwind: '$v'},
            {$group: {_id: null, values: {$addToSet: '$v'}}}
        ])).toArray()
        return res ? res.values : []
    },
    async insertOne(version, doc) {
        const {insertedIds} = await insertDocs(this, version, [doc])
        return writeResult({insertedId: insertedIds[0]})
    },
    async insertMany(version, docs) {
        return writeResult(await insertDocs(this, version, docs))
    },
    async updateOne(version, filter, update, options = {}) {
        const ids = await idsOf(this, version, filter, options, true)
        if (!ids.length) {
            if (!options.upsert) return writeResult({matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null})
            const {_id} = await upsertInVersion(this, version, filter, update, options)
            return writeResult({matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: _id})
        }
        const modifiedCount = await modifyDocs(this, version, ids, (ver, _id) =>
            call('updateOne', ver, {_id}, update, {arrayFilters: options.arrayFilters}))
        return writeResult({matchedCount: 1, modifiedCount, upsertedCount: 0, upsertedId: null})
    },
    async updateMany(version, filter, update, options = {}) {
        const ids = await idsOf(this, version, filter)
        if (!ids.length && options.upsert) {
            const {_id} = await upsertInVersion(this, version, filter, update, options)
            return writeResult({matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: _id})
        }
        const modifiedCount = await modifyDocs(this, version, ids, (ver, _id) =>
            call('updateOne', ver, {_id}, update, {arrayFilters: options.arrayFilters}))
        return writeResult({matchedCount: ids.length, modifiedCount, upsertedCount: 0, upsertedId: null})
    },
    async replaceOne(version, filter, replacement, options = {}) {
        const ids = await idsOf(this, version, filter, options, true)
        if (!ids.length) {
            if (!options.upsert) return writeResult({matchedCount: 0, modifiedCount: 0, upsertedCount: 0, upsertedId: null})
            const {_id} = await upsertInVersion(this, version, filter, replacement, options, true)
            return writeResult({matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: _id})
        }
        const modifiedCount = await modifyDocs(this, version, ids, (ver, _id, before) =>
            call('replaceOne', ver, {_id}, {...replacement, _id, _v: before._v}))
        return writeResult({matchedCount: 1, modifiedCount, upsertedCount: 0, upsertedId: null})
    },
    async findOneAndUpdate(version, filter, update, options = {}) {
        return findOneAndModify(this, version, filter, options, (ver, _id) =>
            call('updateOne', ver, {_id}, update, {arrayFilters: options.arrayFilters}),
        () => upsertInVersion(this, version, filter, update, options))
    },
    async findOneAndReplace(version, filter, replacement, options = {}) {
        return findOneAndModify(this, version, filter, options, (ver, _id, before) =>
            call('replaceOne', ver, {_id}, {...replacement, _id, _v: before._v}),
        () => upsertInVersion(this, version, filter, replacement, options, true))
    },
    async findOneAndDelete(version, filter, options = {}) {
        const [_id] = await idsOf(this, version, filter, options, true)
        if (_id === undefined) return withMetadata(options, null, {n: 0})
        const before = await OVERLAY.findOne.call(this, version, {_id})
        await deleteDocs(this, version, [_id])
        return withMetadata(options, project(before, options.projection), {n: 1})
    },
    async deleteOne(version, filter, options = {}) {
        const ids = await idsOf(this, version, filter, options, true)
        return writeResult({deletedCount: await deleteDocs(this, version, ids)})
    },
    async deleteMany(version, filter) {
        const ids = await idsOf(this, version, filter || {})
        return writeResult({deletedCount: await deleteDocs(this, version, ids)})
    },
    async bulkWrite(version, operations) {
        const totals = {insertedCount: 0, matchedCount: 0, modifiedCount: 0, deletedCount: 0, upsertedCount: 0, insertedIds: {}, upsertedIds: {}}
        for (let i = 0; i < operations.length; i++) {
            const [type, spec] = Object.entries(operations[i])[0]
            let r
            if (type === 'insertOne') r = await OVERLAY.insertOne.call(this, version, spec.document)
            else if (type === 'updateOne') r = await OVERLAY.updateOne.call(this, version, spec.filter, spec.update, spec)
            else if (type === 'updateMany') r = await OVERLAY.updateMany.call(this, version, spec.filter, spec.update, spec)
            else if (type === 'replaceOne') r = await OVERLAY.replaceOne.call(this, version, spec.filter, spec.replacement, spec)
            else if (type === 'deleteOne') r = await OVERLAY.deleteOne.call(this, version, spec.filter)
            else if (type === 'deleteMany') r = await OVERLAY.deleteMany.call(this, version, spec.filter)
            else unsupported('bulkWrite ' + type, version)
            if (r.insertedId !== undefined) {
                totals.insertedCount++
                totals.insertedIds[i] = r.insertedId
            }
            totals.matchedCount += r.matchedCount || 0
            totals.modifiedCount += r.modifiedCount || 0
            totals.deletedCount += r.deletedCount || 0
            if (r.upsertedId) {
                totals.upsertedCount++
                totals.upsertedIds[i] = r.upsertedId
            }
        }
        return writeResult(totals)
    }
}

const project = (doc, projection) => {
    if (!doc || !projection || !Object.keys(projection).length) return doc
    const include = Object.entries(projection).some(([k, v]) => k !== '_id' && v)
    const result = include ? {_id: doc._id} : {...doc}
    Object.entries(projection).forEach(([k, v]) => {
        if (include && v) result[k] = doc[k]
        if (!include && !v) delete result[k]
    })
    if (projection._id === 0 || projection._id === false) delete result._id
    return result
}

// findOneAnd*: the document, or with includeResultMetadata {value, ok, lastErrorObject} like mongodb
const withMetadata = (options, value, lastErrorObject) =>
    options.includeResultMetadata ? {value, ok: 1, lastErrorObject} : value

const findOneAndModify = async (live, version, filter, options, apply, upsert) => {
    const [_id] = await idsOf(live, version, filter, options, true)
    if (_id === undefined) {
        if (!options.upsert) return withMetadata(options, null, {n: 0, updatedExisting: false})
        const {_id: newId} = await upsert()
        const value = options.returnDocument === 'after' ? project(await OVERLAY.findOne.call(live, version, {_id: newId}), options.projection) : null
        return withMetadata(options, value, {n: 1, updatedExisting: false, upserted: newId})
    }
    const before = await OVERLAY.findOne.call(live, version, {_id})
    await modifyDocs(live, version, [_id], apply)
    const doc = options.returnDocument === 'after' ? await OVERLAY.findOne.call(live, version, {_id}) : before
    return withMetadata(options, project(doc, options.projection), {n: 1, updatedExisting: true})
}

// methods that change the collection itself or need the live query engine: never from a version
const NOT_IN_VERSION = ['rename', 'drop', 'watch', 'initializeUnorderedBulkOp', 'initializeOrderedBulkOp',
    'dropIndex', 'dropIndexes', 'createSearchIndex', 'createSearchIndexes', 'dropSearchIndex', 'updateSearchIndex']
// methods that return a cursor or bulk object synchronously: they throw, all others reject (like the driver)
const SYNC_METHODS = ['find', 'aggregate', 'watch', 'initializeUnorderedBulkOp', 'initializeOrderedBulkOp', 'listIndexes', 'listSearchIndexes']
// methods that change the data: rejected on a protected live (liveReadOnly)
const WRITE_METHODS = new Set(['insertOne', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne',
    'deleteMany', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'bulkWrite', 'rename', 'drop',
    'initializeUnorderedBulkOp', 'initializeOrderedBulkOp'])
const writesInPipeline = pipeline => Array.isArray(pipeline) && pipeline.some(stage => stage && WRITING_STAGES.some(key => key in stage))
// read only metadata of the live collection: the same in a version
const PASS_THROUGH = ['options', 'isCapped', 'createIndex', 'createIndexes', 'listIndexes', 'indexExists',
    'indexInformation', 'indexes', 'listSearchIndexes']

let installed = false

/**
 * wraps the methods of the mongodb Collection once (at startup, before the first query) and separates
 * the cache of each version (an entry cached for staging is never returned for live)
 * @param collections names of the versioned collections (types with collectionClonable)
 * @param runtimeFields function (collectionName) => names of the fields with runtime state
 */
export const installVersionOverlay = (collections, runtimeFields) => {
    if (collections) setVersionedCollections(collections)
    if (runtimeFields) setRuntimeFieldsProvider(runtimeFields)
    if (installed) return
    installed = true
    Cache.namespaceOf = getCurrentVersion
    const proto = Collection.prototype
    const methods = [...Object.keys(OVERLAY), ...NOT_IN_VERSION, ...PASS_THROUGH]
    const all = new Set(methods)
    // every method is known: a new method of a driver update must be added to one of the lists
    Object.getOwnPropertyNames(proto).forEach(name => {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name)
        if (name !== 'constructor' && typeof descriptor.value === 'function' && !all.has(name)) {
            console.warn(`versionOverlay: Collection.${name} is not handled - it throws in a version`)
            NOT_IN_VERSION.push(name)
            all.add(name)
        }
    })
    all.forEach(name => {
        const original = proto[name]
        if (typeof original !== 'function') return
        ORIGINAL[name] = original
        if (PASS_THROUGH.includes(name)) return
        const overlay = OVERLAY[name]
        const writes = WRITE_METHODS.has(name)
        proto[name] = function (...args) {
            const version = activeVersion(this)
            if (version === undefined) {
                // protected live: versioned collections only change through a version
                if ((writes || (name === 'aggregate' && writesInPipeline(args[0]))) && isLiveReadOnly(this)) {
                    const error = new VersionOverlayError(LIVE_READ_ONLY_MESSAGE)
                    if (SYNC_METHODS.includes(name)) throw error
                    return Promise.reject(error)
                }
                return original.apply(this, args)
            }
            if (!overlay) {
                const error = unsupportedError(`Collection.${name}`, version)
                if (SYNC_METHODS.includes(name)) throw error
                return Promise.reject(error)
            }
            return overlay.call(this, version, ...args)
        }
    })
}

// ─── comparing a version with live, applying it, resetting it ───────────────────────────────
/*
 * State of one entry of a version against live:
 *   new      created in the version                     -> insert
 *   changed  changed in the version                     -> replace the live document
 *   deleted  deleted in the version                     -> delete the live document
 *   conflict live was changed since the entry was copied into the version (or the _id / a unique
 *            value is taken meanwhile) - not applied unless forced
 *   same     the version document equals live (nothing to do)
 * Fields with runtime state don't count (runtimeFieldsOf).
 */
const entryState = (doc, liveDoc, runtimeFields) => {
    const marker = doc._v || {}
    const liveHash = contentHash(liveDoc, runtimeFields)
    // entries copied before the runtime fields were left out have the hash of the whole document
    const liveUnchanged = () => liveHash === marker.hash ||
        (runtimeFields.length > 0 && documentHash(liveDoc) === marker.hash)
    const versionDoc = stripMarker({...doc})
    if (marker.deleted) {
        if (!liveDoc) return {state: 'same', reason: 'already deleted live'}
        return marker.hash !== undefined && !liveUnchanged() ?
            {state: 'conflict', action: 'delete', reason: 'changed live meanwhile'} : {state: 'deleted', action: 'delete'}
    }
    if (marker.hash === null) {
        return liveDoc ? {state: 'conflict', action: 'insert', reason: 'the _id exists live'} : {state: 'new', action: 'insert'}
    }
    if (!liveDoc) return {state: 'conflict', action: 'insert', reason: 'deleted live meanwhile'}
    // field by field: the order of the fields differs (the upsert in ensureInVersion sorts them), a hash of the
    // whole document would show an entry without any difference as changed
    if (!changedFields(liveDoc, versionDoc, runtimeFields).length) return {state: 'same'}
    // without hash: copy of an older full version - the base is unknown
    if (marker.hash === undefined || !liveUnchanged()) {
        return {state: 'conflict', action: 'replace', reason: marker.hash === undefined ? 'base unknown' : 'changed live meanwhile'}
    }
    return {state: 'changed', action: 'replace'}
}

/**
 * all entries of a version of a collection with their state against live (nothing is written)
 * @returns [{_id, state, action, reason, doc}] doc: the document of the version (without marker)
 */
export const compareVersion = async (db, collectionName, version) => {
    const live = db.collection(collectionName)
    const ver = db.collection(versionCollectionName(collectionName, version))
    const docs = await call('find', ver, {}, BASE_EXCLUDED).toArray()
    if (!docs.length) return []
    const liveDocs = new Map((await call('find', live, {_id: {$in: docs.map(d => d._id)}}).toArray())
        .map(d => [String(d._id), d]))
    const runtimeFields = runtimeFieldsOf(collectionName)
    return docs.map(doc => {
        const liveDoc = liveDocs.get(String(doc._id)) || null
        return {_id: doc._id, ...entryState(doc, liveDoc, runtimeFields), doc: doc._v && doc._v.deleted ? null : stripMarker({...doc}), live: liveDoc}
    })
}

// the _id of an entry as the admin sends it (string): string or ObjectId in the collection
const idCandidates = _id => {
    const ids = [_id]
    if (typeof _id === 'string' && /^[0-9a-f]{24}$/i.test(_id)) ids.push(new ObjectId(_id))
    return ids
}

/**
 * one entry of a version with its state against live - reads only this document (diff / resolve in the admin)
 * @returns {_id, state, action, reason, doc, live, marker} or null
 */
export const versionEntry = async (db, collectionName, version, _id) => {
    const ver = db.collection(versionCollectionName(collectionName, version))
    const doc = await call('findOne', ver, {_id: {$in: idCandidates(_id)}})
    if (!doc) return null
    const liveDoc = await call('findOne', db.collection(collectionName), {_id: doc._id})
    return {
        _id: doc._id, ...entryState(doc, liveDoc, runtimeFieldsOf(collectionName)),
        doc: doc._v && doc._v.deleted ? null : stripMarker({...doc}), live: liveDoc, marker: {...(doc._v || {})},
        // live when the entry was copied into the version (null: unknown, e.g. copied before the base was stored)
        base: doc._v && doc._v.base ? {_id: doc._id, ...doc._v.base} : null
    }
}

/**
 * Resolves the conflict of one entry: the fields in fromLive get the value of live, all other fields keep the
 * value of the version. The base of the entry becomes the current live document, so it is no longer a conflict
 * (changed / same, or new / deleted) and can be applied - a later change of live makes it a conflict again.
 * A deleted entry stays deleted (to take live: discard the entry). Writes only the version, never live.
 * @returns the entry after (versionEntry)
 */
export const resolveVersionConflict = async (db, collectionName, version, _id, {fromLive = []} = {}) => {
    const entry = await versionEntry(db, collectionName, version, _id)
    if (!entry) throw new Error('entry not found in the version')
    if (entry.state !== 'conflict') throw new Error('the entry has no conflict')
    const ver = db.collection(versionCollectionName(collectionName, version))
    const live = entry.live
    // base = live now (null: live is gone, the entry is inserted again)
    const marker = {...entry.marker, hash: live ? contentHash(live, runtimeFieldsOf(collectionName)) : null}
    // the new base is live now: a later change of live can be merged automatically
    delete marker.base
    if (live) {
        const {_id: ignore, ...base} = live
        marker.base = base
    }
    let next
    if (marker.deleted) {
        next = {_v: marker}
    } else {
        next = {...entry.doc}
        fromLive.filter(field => field !== '_id' && field !== '_v').forEach(field => {
            if (live && live[field] !== undefined) next[field] = live[field]
            else delete next[field]
        })
        next._v = marker
    }
    await call('replaceOne', ver, {_id: entry._id}, next)
    return versionEntry(db, collectionName, version, entry._id)
}

/**
 * Three way merge of a conflict with live (base: live when the entry was copied into the version): fields changed
 * only live are taken over, fields changed on both sides are merged where possible (versionMerge.mjs). Fields with
 * a remaining conflict keep the version unless they are in fromLive. Writes nothing with dryRun or when a
 * conflict remains and resolveRemaining is false. Fields in keepVersion are decided: they keep the version as it is.
 * @returns {state, hasBase, fromLive, merged, conflicts, written}
 */
export const mergeVersionEntry = async (db, collectionName, version, _id, {fromLive = [], dryRun = false, resolveRemaining = false, keepVersion = []} = {}) => {
    const entry = await versionEntry(db, collectionName, version, _id)
    if (!entry) throw new Error('entry not found in the version')
    const result = {state: entry.state, hasBase: !!entry.base, fromLive: [], merged: [], conflicts: [], written: false}
    if (entry.state !== 'conflict' || !entry.base || !entry.live || !entry.doc || entry.action !== 'replace') {
        return result
    }
    const {mergeDocuments} = await import('./versionMerge.mjs')
    const runtimeFields = runtimeFieldsOf(collectionName)
    const merge = mergeDocuments(entry.base, entry.live, withLiveRuntimeFields(entry.doc, entry.live, runtimeFields))
    const undecided = field => !keepVersion.includes(field)
    result.fromLive = merge.fromLive.filter(undecided)
    result.merged = merge.merged.filter(undecided)
    result.conflicts = merge.conflicts.filter(undecided)
    if (dryRun || (result.conflicts.length && !resolveRemaining)) {
        return result
    }
    const doc = {...merge.doc}
    keepVersion.forEach(field => {
        if (entry.doc[field] !== undefined) doc[field] = entry.doc[field]
    })
    result.conflicts.filter(field => fromLive.indexOf(field) >= 0).forEach(field => {
        if (entry.live[field] === undefined) delete doc[field]
        else doc[field] = entry.live[field]
    })
    const {_id: ignore, ...base} = entry.live
    const ver = db.collection(versionCollectionName(collectionName, version))
    await call('replaceOne', ver, {_id: entry._id}, {...doc, _id: entry._id, _v: {...entry.marker, hash: contentHash(entry.live, runtimeFields), base}})
    const after = await versionEntry(db, collectionName, version, entry._id)
    result.state = after ? after.state : null
    result.written = true
    return result
}

/**
 * applies entries of a version to live and removes them from the version
 * @param ids only these entries (default: all), force: also conflicts (the version wins)
 * @returns {applied: [{_id, action}], conflicts: [{_id, reason}], failed: [{_id, message}]}
 */
export const applyVersion = async (db, collectionName, version, {ids, force = false} = {}) => {
    const live = db.collection(collectionName)
    const ver = db.collection(versionCollectionName(collectionName, version))
    const only = ids ? new Set(ids.map(String)) : null
    const result = {applied: [], conflicts: [], failed: []}
    const runtimeFields = runtimeFieldsOf(collectionName)
    for (const entry of await compareVersion(db, collectionName, version)) {
        if (only && !only.has(String(entry._id))) continue
        if (entry.state === 'conflict' && !force) {
            result.conflicts.push({_id: entry._id, reason: entry.reason})
            continue
        }
        entry.doc = withLiveRuntimeFields(entry.doc, entry.live, runtimeFields)
        try {
            if (entry.action === 'delete') {
                await call('deleteOne', live, {_id: entry._id})
            } else if (entry.action === 'insert' && !entry.live) {
                await call('insertOne', live, entry.doc)
            } else if (entry.action) {
                await call('replaceOne', live, {_id: entry._id}, entry.doc, {upsert: true})
            }
            await call('deleteOne', ver, {_id: entry._id})
            // before / after: the live document before and after (for the history)
            if (entry.action) result.applied.push({_id: entry._id, action: entry.action, before: entry.live, after: entry.doc})
        } catch (e) {
            // e.g. a unique value that is taken live meanwhile
            result.failed.push({_id: entry._id, message: e.message})
        }
    }
    return result
}

/**
 * discards entries of a version (default: all) - they show the live state again
 * @returns number of removed entries
 */
/**
 * discards entries of a version (default: all) - they show live again
 * @param ids only these entries, as strings (admin) or ObjectIds
 * @returns [{_id, created, doc}] the discarded entries - created: only existed in the version, doc: the
 *          document of the version (null for a deleted entry), e.g. to remove files of it
 */
export const resetVersion = async (db, collectionName, version, {ids} = {}) => {
    const ver = db.collection(versionCollectionName(collectionName, version))
    let docs = await call('find', ver, {}, BASE_EXCLUDED).toArray()
    if (ids) {
        const wanted = new Set(ids.map(String))
        docs = docs.filter(d => wanted.has(String(d._id)))
    }
    if (!docs.length) return []
    await call('deleteMany', ver, {_id: {$in: docs.map(d => d._id)}})
    return docs.map(d => ({
        _id: d._id,
        created: !!(d._v && d._v.hash === null),
        doc: d._v && d._v.deleted ? null : stripMarker({...d})
    }))
}

/**
 * _ids of the entries of all versions of a collection (not the deleted ones) - e.g. the files of a media
 * uploaded in a version must not be removed as orphans before the version is applied
 * @param filter only entries matching it (e.g. {_id: {$in: [...]}})
 */
export const versionEntryIds = async (db, collectionName, filter = {}) => {
    const prefix = collectionName + '_'
    const names = (await db.listCollections({}, {nameOnly: true}).toArray()).map(c => c.name)
        .filter(name => name.startsWith(prefix) && isValidVersion(name.substring(prefix.length)))
    const ids = []
    for (const name of names) {
        ids.push(...await call('distinct', db.collection(name), '_id', {...filter, ...NOT_DELETED}))
    }
    return ids
}

/**
 * the collections <versioned collection>_<name> that exist: overlays - versions of this overlay (marker _v),
 * foreign - other collections with such a name (e.g. the full copies <Type>_<timestamp>_<name> of
 * "manage versions"): a version with that name would read and write them
 * @returns {overlays: Set, foreign: Set} of version names
 */
export const scanVersionCollections = async (db) => {
    const overlays = new Set(), foreign = new Set()
    const names = await db.listCollections({}, {nameOnly: true}).toArray()
    for (const {name} of names) {
        for (const base of versioned) {
            if (!name.startsWith(base + '_')) continue
            const version = name.substring(base.length + 1)
            if (!isValidVersion(version)) continue
            const first = await call('findOne', db.collection(name), {}, {projection: {_v: 1}})
            if (first) (first._v ? overlays : foreign).add(version)
        }
    }
    // a name used by another collection is never a version, even if another collection of it has the marker
    foreign.forEach(version => overlays.delete(version))
    return {overlays, foreign}
}

/**
 * the entries of a version of a collection a reader may see: the entry in the version or on live matches
 * (e.g. createdBy / ownerGroup of the reader, deleted entries only have the marker -> live decides)
 * @param match mongo filter of the reader (not empty)
 * @returns Set of _ids as strings
 */
export const versionEntryIdsMatching = async (db, collectionName, version, match) => {
    const ver = db.collection(versionCollectionName(collectionName, version))
    const ids = (await call('find', ver, {}, {projection: {_id: 1}}).toArray()).map(d => d._id)
    if (!ids.length) return new Set()
    const filter = {$and: [{_id: {$in: ids}}, match]}
    const [inVersion, inLive] = await Promise.all([
        call('find', ver, filter, {projection: {_id: 1}}).toArray(),
        call('find', db.collection(collectionName), filter, {projection: {_id: 1}}).toArray()
    ])
    return new Set([...inVersion, ...inLive].map(d => String(d._id)))
}

/**
 * the versions that have changes, per versioned collection: {version: {collection: count}}
 */
export const listVersions = async (db) => {
    const result = {}
    const names = await db.listCollections({}, {nameOnly: true}).toArray()
    for (const {name} of names) {
        for (const base of versioned) {
            if (!name.startsWith(base + '_')) continue
            const version = name.substring(base.length + 1)
            if (!isValidVersion(version)) continue
            const collection = db.collection(name)
            // only versions of this overlay: every entry has the marker _v (not e.g. the full copies
            // <Type>_<timestamp>_<name> of "manage versions") - the first entry tells
            const first = await call('findOne', collection, {}, {projection: {_v: 1}})
            if (!first || !first._v) continue
            const count = await call('estimatedDocumentCount', collection)
            ;(result[version] = result[version] || {})[base] = count
        }
    }
    return result
}
