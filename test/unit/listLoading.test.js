/*
 * Lists of the genericResolver: every entry is on exactly one page, also if several have the same sort value, and a
 * list that was loaded while an entry was saved does not end up in the cache.
 */
global._app_ = Object.assign({tr: {}}, global._app_)
const {ObjectId} = require('mongodb')
const GenericResolver = require('../../api/resolver/generic/genericResolver.mjs').default
const {clearIndexCache} = require('../../api/util/queryHint.mjs')
const {runWithVersion, setVersionedCollections} = require('../../api/util/versionOverlay.mjs')
const Cache = require('../../util/cache.mjs').default

const definition = new ObjectId('609c04fa5eb5c40a15b5206a')
const INDEXES = [
    {name: '_id_', key: {_id: 1}},
    {name: 'definition_1__id_1', key: {definition: 1, _id: 1}, unique: true},
    {name: 'definition_1_data.$**_1', key: {definition: 1, 'data.$**': 1}},
    {name: 'modifiedAt_1', key: {modifiedAt: 1}}
]

// every list query waits for onQuery, its result is the number of the query
const setUp = onQuery => {
    const pipelines = [], hints = []
    const db = {
        _versionInt: 9,
        collection: collectionName => ({
            collectionName,
            indexes: async () => INDEXES,
            estimatedDocumentCount: async () => 1,
            findOne: async () => null,
            find: () => ({toArray: async () => []}),
            aggregate: (pipeline, {hint}) => ({
                toArray: async () => {
                    const nr = pipelines.push(pipeline)
                    hints.push(hint)
                    if (onQuery) await onQuery(nr)
                    return [{results: [{_id: nr}], count: [{count: 1}], limit: 10, offset: 0, page: 1}]
                }
            })
        })
    }
    const load = async options => (await GenericResolver.entities(db, {context: {lang: 'de'}}, 'GenericData', ['_id'],
        {match: {definition}, limit: 10, postConvert: false, ...options})).results?.[0]._id
    return {pipelines, hints, load}
}

beforeEach(() => {
    clearIndexCache()
    setVersionedCollections([])
    Cache.clearAll()
})

describe('order of entries with the same sort value', () => {
    // of all list queries that ran: the $sort that decides which entries are on which page (and the index of the order)
    const sorts = async (options, version, withHint) => {
        const {pipelines, hints, load} = setUp()
        await (version ? runWithVersion(version, () => load(options)) : load(options))
        return pipelines.map((p, i) => [p, hints[i]]).filter(([p]) => !p.some(stage => stage.$count))
            .map(([p, hint]) => withHint ? [p.find(stage => stage.$sort).$sort, hint] : p.find(stage => stage.$sort)?.$sort)
    }

    it('is fixed by _id, with and without total', async () => {
        expect(await sorts({sort: 'data.date desc'})).toEqual([{'data.date': -1, _id: -1}])
        expect(await sorts({sort: 'data.date desc', includeCount: false})).toEqual([{'data.date': -1, _id: -1}])
        expect(await sorts({sort: 'data.name asc', filter: 'data.name!=x'})).toEqual([{'data.name': 1, _id: -1}])
        expect(await sorts({sort: {'data.date': -1}})).toEqual([{'data.date': -1, _id: -1}])
    })

    it('stays as it is with an own _id, and without a sort', async () => {
        expect(await sorts({sort: 'data.date desc, _id asc'})).toEqual([{'data.date': -1, _id: 1}])
        expect(await sorts({sort: '_id asc'})).toEqual([{_id: 1}])
        expect(await sorts({sort: false})).toEqual([undefined])
    })

    it('does not change the sort object of the caller', async () => {
        const sort = {'data.date': -1}
        await sorts({sort})
        expect(sort).toEqual({'data.date': -1})
    })

    it('is left to an index that delivers it, all pages use this index', async () => {
        const sort = 'modifiedAt desc', match = {modifiedAt: {$gte: 5}}, fixed = [{modifiedAt: -1, _id: -1}]
        expect(await sorts({sort, match}, null, true)).toEqual([[{modifiedAt: -1}, 'modifiedAt_1']])
        // not if the index can't be used
        expect(await sorts({sort: '$' + sort, match})).toEqual(fixed)
        expect(await sorts({sort, match, afterRootMatch: [{$addFields: {a: 1}}]})).toEqual(fixed)
        expect(await sorts({sort, match, aggregateOptions: {hint: '_id_'}}, null, true)).toEqual([[...fixed, '_id_']])
        // a version reads two collections
        setVersionedCollections(['GenericData'])
        expect(await sorts({sort, match}, 'staging')).toEqual(fixed)
        expect(await sorts({sort, match})).toEqual([{modifiedAt: -1}])
    })
})

describe('a list in the cache', () => {
    const cache = {key: 'Event-list', expires: 60000}

    it('is loaded once', async () => {
        const {pipelines, load} = setUp()
        const options = {cache, includeCount: false}
        expect([await load(options), await load(options), pipelines.length]).toEqual([1, 1, 1])
    })

    it('is loaded again if an entry was saved while it was loading', async () => {
        const {load} = setUp(nr => nr === 1 && Cache.clearStartWith('Event'))
        const options = {cache, includeCount: false}
        // the visitor who started it gets the list, the next one a new list - from then on it is cached
        expect([await load(options), await load(options), await load(options)]).toEqual([1, 2, 2])
    })

    it('stays if an entry of another type was saved', async () => {
        const {load} = setUp(nr => nr === 1 && Cache.clearStartWith(['News', '$Event']))
        const options = {cache, includeCount: false}
        expect([await load(options), await load(options)]).toEqual([1, 1])
    })

    it('several visitors at once: no list from before the save is left', async () => {
        const waiting = []
        const {load} = setUp(() => new Promise(resolve => waiting.push(resolve)))
        const queries = async n => {
            while (waiting.length < n) await new Promise(resolve => setTimeout(resolve, 1))
        }
        const options = {cache, includeCount: false}
        // the second one like in edit mode: writes the cache, does not read it
        const both = [load(options), load({...options, cache: {...cache, policy: 'cache-only'}})]
        await queries(2)
        Cache.clearStartWith('Event')
        const after = load(options)
        await queries(3)
        // the new list is ready first, the two old ones must not replace it
        waiting[2]()
        expect(await after).toBe(3)
        waiting[0]()
        waiting[1]()
        expect((await Promise.all(both)).sort()).toEqual([1, 2])
        expect(await load(options)).toBe(3)
    })
})
