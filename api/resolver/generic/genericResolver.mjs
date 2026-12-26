import Util from '../../util/index.mjs'
import {ObjectId} from 'mongodb'
import {getType} from '../../../util/types.mjs'
import {getFormFieldsByType} from '../../../util/typesAdmin.mjs'
import {
    CAPABILITY_MANAGE_TYPES,
    CAPABILITY_MANAGE_OTHER_USERS, CAPABILITY_MANAGE_USER_GROUP
} from '../../../util/capabilities.mjs'
import Hook from '../../../util/hook.cjs'
import HookAsync from '../../../util/hookAsync.mjs'
import AggregationBuilderV2 from './AggregationBuilderV2.mjs'
import Cache from '../../../util/cache.mjs'
import {_t} from '../../../util/i18nServer.mjs'
import {createMatchForCurrentUser} from '../../util/dbquery.mjs'
import {findQueryHint, findCoveringIndex, findSortIndex, clearIndexCache} from '../../util/queryHint.mjs'
import {getCurrentVersion, isVersionedCollection} from '../../util/versionOverlay.mjs'
import postQueryConvert from './postQueryConverter.mjs'
import {unbatchPipeline} from './lookupBatching.mjs'
import {ApiError} from "../../error.mjs";
import {WRITE_ACCESS_HOOK} from '../../util/writeAccess.mjs'

// max entries per list query from a graphql client without login
export const MAX_GRAPHQL_LIST_LIMIT = 1000

// Lists that are being loaded for the cache right now: {cacheKey, stale}. If an
// entry is saved meanwhile, the cache is cleared before the list is in it - the
// list from before the save would be stored afterwards and stay for the whole
// cache time. A Set, not a Map by key: the same list can load several times at once.
const cachedLoads = new Set()

Cache.onClear(prefixes => {
    for (const load of cachedLoads) {
        if (prefixes.some(p => load.cacheKey.startsWith(p))) load.stale = true
    }
})

// ─── helpers (module-level, not inside the method) ──────────────────────────

function resolveRequestContext(reqOrContext) {
    if (reqOrContext.context && !reqOrContext.session) {
        return { context: reqOrContext.context, req: reqOrContext }
    }
    return { context: reqOrContext, req: {} }
}

function parseCacheOptions(cache) {
    if (!cache || cache === false) return null

    if (cache === true)  return { cacheTime: 300000, cacheKey: null, cachePolicy: null }
    if (!isNaN(cache))   return { cacheTime: cache,   cacheKey: null, cachePolicy: null }

    // Object form
    if (cache.if === 'false' || cache.if === false) return null
    return {
        cacheTime:   cache.expires === undefined ? 60000 : cache.expires,
        cacheKey:    cache.key    || null,
        cachePolicy: cache.policy || null,
    }
}

/*
 The collection of a type is its name: a version of the data (staging) is not a collection of its own
 but the live collection seen through the changes of the version - the version of the request is
 applied by api/util/versionOverlay.mjs to every query. The argument _version (graphql variable) is
 applied for the whole operation in api/util/graphqlExecute.mjs, here it is only removed from the data.
 */


async function resolveReferences(typeName, result, db, context) {

    //check if this field is a reference
    const fields = getFormFieldsByType(typeName)
    if (fields) {
        const fieldKeys = Object.keys(result)
        for (const field of fieldKeys) {
            if (fields[field] && result[field]) {
                if (fields[field].reference && result[field].constructor !== Object) {

                    let subFields = fields[field].fields
                    if(!subFields){
                        subFields = getFormFieldsByType(fields[field].type)
                        if(!subFields){
                            subFields = []
                        }else{
                            subFields = Object.keys(subFields)
                        }
                    }

                    // is a reference
                    if (fields[field].multi) {


                        // batch all reference ids into a single lookup instead of one query per id (N+1)
                        const list = result[field].constructor === Array ? result[field] : [result[field]]
                        const distinctIds = []
                        const seen = new Set()
                        for (const id of list) {
                            if (id == null) continue
                            const key = id.toString()
                            if (!seen.has(key)) {
                                seen.add(key)
                                distinctIds.push(id)
                            }
                        }

                        const byId = {}
                        if (distinctIds.length > 0) {
                            const subEntries = await GenericResolver.entities(db, context, fields[field].type, subFields, {
                                limit: distinctIds.length,
                                includeCount: false,
                                match: {_id: {$in: distinctIds}}
                            })
                            for (const sub of subEntries.results) {
                                byId[sub._id.toString()] = sub
                            }
                        }

                        const newResultList = []
                        for (const objectId of list) {
                            if (objectId == null) continue
                            const sub = byId[objectId.toString()]
                            if (sub) {
                                newResultList.push(sub)
                            }
                        }
                        result[field] = newResultList
                    } else {
                        const subEntries = await GenericResolver.entities(db, context, fields[field].type, subFields, {
                            limit:1,
                            includeCount:false,
                            match: {_id: result[field]}
                        })

                        if (subEntries.results.length>0) {
                            result[field] = subEntries.results[0]
                        } else {
                            result[field] = {_id: result[field]}
                        }
                    }
                } else if (fields[field].type === 'Object' && result[field].constructor === Object) {
                    result[field] = JSON.stringify(result[field])
                }
            }
        }
    }
}

export const prepareDataForUpdate = async (typeName, data) => {
    //check if this field is a reference
    const fields = getFormFieldsByType(typeName)

    // hash password fields up front in a worker thread (no event loop block)
    const hashed = {}
    for (const k of Object.keys(data)) {
        // same branch conditions as in the reduce below
        if (k !== '_id' && k !== '_version' && data[k] !== undefined &&
            !(data[k] && data[k].constructor === Object) &&
            !(data[k] && fields[k] && fields[k].type === 'Object') &&
            fields[k] && fields[k].hash) {
            hashed[k] = await Util.hashPasswordAsync(data[k])
        }
    }

    // clone object but without _id, _version and undefined property
    // null is when a refrence has been removed
    const dataSet = Object.keys(data).reduce((o, k) => {
        if (k !== '_id' && k !== '_version' && data[k] !== undefined) {
            if (data[k] && data[k].constructor === Object) {


                // rewrite for partial update
                let keyNotation = {}
                Object.keys(data[k]).forEach(key => {
                    if(data[k][key]!==null) {
                        keyNotation[key] = {$literal:data[k][key]}
                    }
                    //o[k + '.' + key] = data[k][key]
                })

                o[k] = {$cond: {
                        if: {
                            $or:[{$eq: [`$${k}`,null]},{$eq: [`$${k}`,'']}]
                        },
                        then: keyNotation,
                        else: {$mergeObjects: [
                                `$${k}`,
                                keyNotation
                            ]}
                    }}

            } else if (data[k] && fields[k] && fields[k].type === 'Object') {
                // store as object
                o[k] = {$literal: JSON.parse(data[k])}
            } else if (fields[k] && fields[k].hash) {
                o[k] = {$literal:hashed[k]}
            } else {
                o[k] = {$literal:data[k]}
            }
        }
        return o
    }, {})
    // set timestamp
    dataSet.modifiedAt = new Date().getTime()
    return dataSet
}

/**
 * Builds the aggregate runner for a single request.
 *
 * The returned function runs a pipeline and, when it fails, logs everything
 * needed to diagnose it without reproducing the query by hand: the driver error
 * code, the filter it originated from, and the winning plan. The error is
 * rethrown unchanged - this only observes.
 *
 * The explicit 'queryPlanner' verbosity must stay: passing none makes the driver
 * send allPlansExecution, which executes the pipeline once per candidate plan -
 * the worst possible thing to do to a query that just ran out of memory.
 * queryPlanner executes nothing and still names the chosen index.
 */
function createAggregateRunner({collection, collectionName, typeName, otherOptions, db, req, context}) {

    return async (label, pipeline, aggOptions) => {
        try {
            return await collection.aggregate(pipeline, aggOptions).toArray()
        } catch (error) {
            const report = {
                label,
                collection: collectionName,
                code: error.code,
                codeName: error.codeName,
                message: error.message,
                filter: otherOptions.filter,
                sort: otherOptions.sort,
                limit: otherOptions.limit,
                limitCount: otherOptions.limitCount,
                hint: aggOptions?.hint,
                allowDiskUse: aggOptions?.allowDiskUse,
                match: JSON.stringify(pipeline.find(stage => stage.$match))
            }

            try {
                report.plan = JSON.stringify(
                    await collection.aggregate(pipeline, aggOptions).explain('queryPlanner')
                )
            } catch (explainError) {
                report.planError = explainError.message
            }

            console.error('GenericResolver: aggregate failed', report)

            // Lets a project route this into its own monitoring.
            Hook.call('genericResolverAggregateError', {
                ...report, error, pipeline, type: typeName, db, req, context
            })

            throw error
        }
    }
}

const GenericResolver = {
    entities: async (db, reqOrContext, typeName, data, options) => {
        const load = {cacheKey: null, stale: false}
        try {
            return await GenericResolver._loadEntities(db, reqOrContext, typeName, data, options, load)
        } finally {
            cachedLoads.delete(load)
        }
    },
    // load: entry for cachedLoads, only added if the result goes into the cache
    _loadEntities: async (db, reqOrContext, typeName, data, options, load) => {
        const { context, req } = resolveRequestContext(reqOrContext)

        if (!context.lang) throw new Error('lang on context is missing')

        const startTime = performance.now()

        const {
            match: matchOption,
            _version,
            cache,
            includeCount,
            postConvert,
            aggregateOptions,
            aggregationBuilderOptions, // no longer read (only V2 exists), kept out of otherOptions for backward compatibility
            graphqlInfo,
            ...otherOptions
        } = options

        const collectionName = typeName
        const userCanManageOtherUsers = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)

        // limit for list queries of visitors without login from graphql clients (graphqlInfo is
        // only set for them) - otherwise anyone could request e.g. limit:1000000 several times in
        // one request. Logged in users (admin tools load up to 100000 entries, e.g. static files)
        // and server side calls (cms data resolver, scripts) are not limited.
        if (graphqlInfo && !context.id && parseInt(otherOptions.limit) > MAX_GRAPHQL_LIST_LIMIT) {
            otherOptions.limit = MAX_GRAPHQL_LIST_LIMIT
        }

        // ── resolve match ──────────────────────────────────────────────────────
        let match = matchOption
        if (!match) {
            match = userCanManageOtherUsers
                ? {}
                : await createMatchForCurrentUser({ typeName, db, context })

            if (!match) throw new Error(`no permission to read data for type ${typeName}`)
        }

        Hook.call('enhanceTypeMatch', { type: typeName, context, match })

        // ── cache (read) ───────────────────────────────────────────────────────
        const cacheOpts = parseCacheOptions(cache)
        let cacheKey = null

        if (cacheOpts && !isNaN(cacheOpts.cacheTime) && cacheOpts.cacheTime > 0) {
            // a fixed key (e.g. "PokerheldenTurnierStats" in a dataResolver) is shared by all readers, but
            // results can depend on the reader (access rules, restricted user lookups): separate entries
            // for users with manage_other_users, each logged in user and visitors without login
            cacheKey = (cacheOpts.cacheKey !== undefined && cacheOpts.cacheKey !== null)
                ? cacheOpts.cacheKey + (userCanManageOtherUsers ? '#all' : context.id ? '#u' + context.id : '#guest')
                : (
                collectionName
                + (context.id || '')
                + (Object.keys(match).length > 0 ? JSON.stringify(match) : '')
                + context.lang
                + JSON.stringify(otherOptions)
                // the requested fields change the result (e.g. api system/generictype2csv: same filter,
                // different attribut) - without them different projections shared one cache entry
                + JSON.stringify(data)
            )

            if (cacheOpts.cachePolicy !== 'cache-only') {
                const cached = Cache.get(cacheKey)
                if (cached) {
                    console.debug(`GenericResolver: from cache for ${collectionName} complete: total time ${Math.round(performance.now() - startTime)}ms`)
                    return cached
                }
            }

            load.cacheKey = cacheKey
            cachedLoads.add(load)
        }

        // ── hooks: before load ─────────────────────────────────────────────────
        await HookAsync.call('beforeTypeLoaded', { type: typeName, db, req, context, otherOptions, match, data })

        // ── build aggregation ──────────────────────────────────────────────────
        const estimateCount = includeCount !== false && !options.filter && Object.keys(match).length === 0
        const finalAggregateOptions = { allowDiskUse: true, ...aggregateOptions }

        if (
            !finalAggregateOptions.collation &&
            otherOptions?.sort?.constructor === String &&
            otherOptions.sort.startsWith('$')
        ) {
            otherOptions.sort = otherOptions.sort.substring(1)
            finalAggregateOptions.collation = { locale: context.lang, strength: 1 }
        }

        otherOptions.limitCount = 10000

        const GenericResolverOptions = await Util.getKeyValueGlobal(db, null, 'GenericResolverOptions', true) || {}

        const builderArgs = [typeName, data, db, {
            match,
            includeCount: includeCount !== false && !estimateCount,
            lang: context.lang,
            includeUserFilter: userCanManageOtherUsers,
            // Batched reference lookups (lookupBatching.mjs) - can be switched off
            // globally with GenericResolverOptions.batchLookups = false or per call;
            // lookupBatchMaxIds / lookupBatchMaxDocs bound the size of a batch.
            batchLookups: GenericResolverOptions.batchLookups !== false,
            ...(GenericResolverOptions.lookupBatchMaxIds ? {lookupBatchMaxIds: GenericResolverOptions.lookupBatchMaxIds} : {}),
            ...(GenericResolverOptions.lookupBatchMaxDocs ? {lookupBatchMaxDocs: GenericResolverOptions.lookupBatchMaxDocs} : {}),
            ...otherOptions,
        }]

        const aggregationBuilder = new AggregationBuilderV2(...builderArgs)

        const { dataQuery, countQuery, splitQuery, sortStage, debugInfo } = await aggregationBuilder.query()

        //console.log(JSON.stringify(dataQuery,null,4),JSON.stringify(otherOptions,null,4))

        if(GenericResolverOptions.debug) {
            debugInfo.push({label: 'Data Query', json: dataQuery})
        }
        // ── run aggregate ──────────────────────────────────────────────────────
        const collection = db.collection(collectionName)

        const runAggregateOnce = createAggregateRunner({
            collection, collectionName, typeName, otherOptions, db, req, context
        })
        // Batched lookups must never break a query: if MongoDB rejects the batched
        // form (MongoDB < 5.0, memory limit of a batch ...), it runs once more in
        // the original per-document form - the result is the same either way.
        // Not after a timeout or an interruption, a retry would only double that.
        const runAggregate = async (label, pipeline, aggOptions) => {
            try {
                return await runAggregateOnce(label, pipeline, aggOptions)
            } catch (error) {
                const plain = unbatchPipeline(pipeline)
                if (plain === pipeline || [50, 262, 11601].includes(error?.code)) throw error
                console.warn(`GenericResolver: batched lookups rejected for ${collectionName} (${error.message}) - retry without batching`)
                return await runAggregateOnce(label + ' (unbatched)', plain, aggOptions)
            }
        }

        // Pin an index where the multi-planner reliably picks badly ($function
        // in the match, or a regex on an indexed field losing against the _id
        // scan) - see queryHint.mjs. Skipped with a collation, as the index
        // might not honour it.
        // true when the hint below was chosen automatically (not by the caller)
        let autoHint = false
        if (!finalAggregateOptions.hint && !finalAggregateOptions.collation) {
            const queryHint = await findQueryHint(collection, dataQuery)
            if (queryHint) {
                autoHint = true
                finalAggregateOptions.hint = queryHint.hint
                debugInfo.push({code: 'queryHint', message: `index ${queryHint.hint} used as hint (${queryHint.reason})`})
            }
        }

        // Without $facet when an index covers the match: the count then comes
        // from the index keys alone and the data pipeline stops after one page,
        // instead of the $facet reading every matching document in full.
        // Can be switched off globally via GenericResolverOptions.splitCount = false.
        // Not with a collation: an index without the same collation cannot
        // compare strings, so the count would fetch every document after all.
        const coveringIndex = splitQuery && GenericResolverOptions.splitCount !== false &&
            !finalAggregateOptions.collation
            ? await findCoveringIndex(collection, splitQuery.match)
            : null

        // Entries with the same sort value come in any order, and MongoDB may choose
        // another one for every page: some would be on two pages, others on none. With
        // _id as last field the order is fixed (newest first, as inside of a page).
        // Not if an index delivers the order: as hint of the data query it is the same
        // for all pages, and MongoDB stops after one page instead of reading and sorting
        // every match. Not possible with a collation, with stages in front of the sort or
        // in a version (two collections are merged before the sort).
        let sortIndex = null
        if (sortStage && !('_id' in sortStage.$sort)) {
            if (!finalAggregateOptions.hint && !finalAggregateOptions.collation && !otherOptions.afterRootMatch &&
                !(getCurrentVersion() && isVersionedCollection(collectionName))) {
                const {$limit} = (coveringIndex ? splitQuery.dataQuery : dataQuery).find(stage => '$limit' in stage)
                sortIndex = await findSortIndex(collection, dataQuery[0].$match, sortStage.$sort, $limit)
            }
            if (!sortIndex) sortStage.$sort = {...sortStage.$sort, _id: -1}
        }
        const dataOptions = sortIndex ? {...finalAggregateOptions, hint: sortIndex} : finalAggregateOptions

        // The pipeline that actually ran - handed to the typeLoaded hook, so the
        // slow query log explains what was executed and not the unused variant.
        let executedQuery = dataQuery
        let executedHint = dataOptions.hint

        // An automatically chosen hint must never break a query: if MongoDB rejects
        // it (index hidden or dropped since the index list was cached), the cache
        // is cleared and the query runs once more without the automatic hint.
        const withoutHint = (options, remove) => {
            if (!remove) return options
            const {hint, ...rest} = options
            return rest
        }
        const runWithHintFallback = async (run, runWithoutHint, allowed = true) => {
            try {
                return await run()
            } catch (error) {
                if (!allowed || !/hint/i.test(error?.message || '')) throw error
                clearIndexCache(collectionName)
                console.warn(`GenericResolver: automatic hint rejected for ${collectionName} (${error.message}) - retry without hint`)
                return await runWithoutHint()
            }
        }

        const startTimeAggregate = performance.now()
        let queryResults
        if (coveringIndex) {
            // Pin the covering index unless the caller chose one. The data query
            // has a different shape ($limit 10 instead of 10000 + $facet), so it
            // gets its own plan cache entry - without a hint the planner could
            // pick another index, and for an unsorted query that would change
            // WHICH documents come first. Pinned, the order is the index order.
            // Only without a sort or with an _id sort: sorting by another field,
            // a different index might deliver the order and stop after one page,
            // so the planner keeps the choice there (the order is defined anyway).
            const splitSort = splitQuery.dataQuery.find(stage => stage.$sort)?.$sort
            const sortKeys = splitSort ? Object.keys(splitSort) : []
            const pinIndex = !finalAggregateOptions.hint &&
                (sortKeys.length === 0 || (sortKeys.length === 1 && sortKeys[0] === '_id'))
            const splitOptions = pinIndex
                ? {...finalAggregateOptions, hint: coveringIndex}
                : dataOptions
            const [results, count] = await runWithHintFallback(() => Promise.all([
                runAggregate('splitDataQuery', splitQuery.dataQuery, splitOptions),
                // The count never sorts, so the covering index is always right for it
                runAggregate('splitCountQuery', splitQuery.countQuery,
                    finalAggregateOptions.hint ? finalAggregateOptions : {...finalAggregateOptions, hint: coveringIndex})
            ]), () => Promise.all([
                runAggregate('splitDataQuery', splitQuery.dataQuery, withoutHint(splitOptions, pinIndex || autoHint || sortIndex)),
                runAggregate('splitCountQuery', splitQuery.countQuery,
                    withoutHint(finalAggregateOptions.hint ? finalAggregateOptions : {...finalAggregateOptions, hint: coveringIndex}, true))
            ]))
            // Same shape the $facet + $addFields stages produce
            queryResults = [{
                results,
                count,
                limit: splitQuery.limit,
                offset: splitQuery.offset,
                page: splitQuery.page
            }]
            executedQuery = splitQuery.dataQuery
            executedHint = splitOptions.hint
            debugInfo.push({code: 'splitCount', message: `count separated from data, covered by index ${coveringIndex}`})
        } else {
            queryResults = await runWithHintFallback(
                () => runAggregate('dataQuery', dataQuery, dataOptions),
                () => runAggregate('dataQuery', dataQuery, withoutHint(dataOptions, autoHint || sortIndex)),
                autoHint || !!sortIndex)
        }

        // Time of the data aggregation alone. aggregateTime below also covers
        // postQueryConvert, an optional estimatedDocumentCount and a possible
        // second count aggregation - so the two together tell whether a slow
        // request was the database or everything around it.
        const queryTime = Math.round(performance.now() - startTimeAggregate)

        let queryResponse
        if(otherOptions.skipFacetQuery) {
            queryResponse = queryResults.length > 0 ? queryResults[0] : null
        }else {
            if (queryResults.length === 0) {
                queryResponse = {
                    page: aggregationBuilder.getPage(),
                    limit: aggregationBuilder.getLimit(),
                    offset: aggregationBuilder.getOffset(),
                    total: 0,
                    results: null,
                }
            } else if (postConvert === false) {
                queryResponse = queryResults[0]
            } else {
                queryResponse = await postQueryConvert(queryResults[0], {typeName, db, context, graphqlInfo})
            }
            // ── resolve total count ────────────────────────────────────────────────
            if (queryResponse.total === undefined) {
                if (queryResponse.count?.length > 0) {
                    queryResponse.total = queryResponse.count[0].count + (otherOptions.limitCount ? queryResponse.offset : 0)
                } else {
                    queryResponse.total = estimateCount ? await collection.estimatedDocumentCount() : 0

                    if (includeCount === false) {
                        // The caller explicitly asked for no count, so no exact
                        // count is run. total is still set to the number of
                        // delivered results: without it total would stay 0 next
                        // to a non-empty results array - the inconsistent state
                        // the fallback below was written to repair. It is a lower
                        // bound, not a total, whenever more documents match than
                        // the page returns.
                        queryResponse.total = queryResponse.results.length

                    } else if (queryResponse.results.length > queryResponse.total && countQuery) {
                        //console.log('estimatedDocumentCount is not accurate', queryResponse.total, queryResponse.results.length)
                        // countQuery is dataQuery minus the $sort stages, so it
                        // carries the same root $match and belongs on the same index.
                        const countResults = await runAggregate('countQuery', countQuery,
                            finalAggregateOptions.hint
                                ? {allowDiskUse: true, hint: finalAggregateOptions.hint}
                                : {allowDiskUse: true})
                        if (countResults.length > 0) queryResponse.total = countResults[0].count
                    }
                }
            }
            delete queryResponse.count
        }

        // ── timing ─────────────────────────────────────────────────────────────
        const aggregateTime = Math.round(performance.now() - startTimeAggregate)
        const totalTime     = Math.round(performance.now() - startTime)

        // ── hooks: after load ──────────────────────────────────────────────────
        await HookAsync.call('typeLoaded', {
            type: typeName, cacheKey, data, db, req, context,
            otherOptions, result: queryResponse, dataQuery: executedQuery, collectionName,
            aggregateTime, queryTime, debugInfo,
            hint: executedHint,
        })

        // ── meta ───────────────────────────────────────────────────────────────
        if (otherOptions.returnMeta !== false) {
            queryResponse.meta = {
                ...(queryResponse.meta ?? {}),
                aggregateTime,
                queryTime,
                totalTime,
                debugInfo,
            }
        }

        if (queryResponse.meta) queryResponse.meta = JSON.stringify(queryResponse.meta)

        // ── cache (write) ──────────────────────────────────────────────────────
        // not if an entry was saved while the list was loading (see cachedLoads), the next request loads it again
        if (cacheKey && !load.stale) Cache.set(cacheKey, queryResponse, cacheOpts.cacheTime)

        console.debug(`GenericResolver: for ${collectionName} complete: query time = ${queryTime}ms aggregate time = ${aggregateTime}ms total time ${totalTime}ms`)
        return queryResponse
    },
    createEntity: async (db, req, typeName, {_version, ...data}, options) => {
        const {context} = req

        if(!context){

            const error = new Error('context is missing '+typeName)

            error.debugData = data

            throw error
        }

        const skipCheck = options && options.skipCheck

        if(!skipCheck && !await Util.userHasAccessRights(db,context,{typeName, access:'create'})){
            throw new Error('Benutzer hat keine Berechtigung zum Erstellen von neuen Einträgen')
        }


        const typeDefinition = getType(typeName)

        let userContext = context

        if (typeDefinition && typeDefinition.access && typeDefinition.access.create) {
            // skipCheck (server side code only, e.g. the SMTP/IMAP server) also skips the role check of the type
            if (skipCheck || await Util.userHasCapability(db, context, typeDefinition.access.create)) {
                userContext = await Util.userOrAnonymousContext(db, context)
            }else {
                throw new Error('Benutzerrole ist nicht befähigt zum Erstellen von neuen Einträgen')
            }
        }

        if(!skipCheck) {
            Util.checkIfUserIsLoggedIn(userContext)
            // rules of the type that need the values, the same for every way of writing (api/util/writeAccess.mjs)
            await HookAsync.call(WRITE_ACCESS_HOOK, {db, context, typeName, data, operation: 'create'})
        }

        if (Hook.hooks['typeBeforeCreate'] && Hook.hooks['typeBeforeCreate'].length) {
            for (let i = 0; i < Hook.hooks['typeBeforeCreate'].length; ++i) {
                await Hook.hooks['typeBeforeCreate'][i].callback({
                    type: typeName, _version, data, db, req
                })
            }
        }


        if (!context.lang) {
            throw new Error('lang on context is missing')
        }

        const collectionName = typeName

        let createdBy, username
        if (data.createdBy && data.createdBy !== context.id) {
            if (!skipCheck) {
                await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
            }
            createdBy = data.createdBy

            // TODO: resolve username
            username = data.createdBy
        } else {
            createdBy = userContext.id
            username = userContext.username
        }

        //check if this field is a reference
        const fields = getFormFieldsByType(typeName)

        // hash password fields up front in a worker thread (no event loop block)
        // same branch conditions as in the reduce below
        const hashed = {}
        for (const k of Object.keys(data)) {
            if (!(fields[k] && fields[k].type === 'Object' && data[k] && data[k].constructor !== Object) &&
                fields[k] && fields[k].hash && data[k]) {
                hashed[k] = await Util.hashPasswordAsync(data[k])
            }
        }

        const dataSet = Object.keys(data).reduce((o, k) => {
            if (fields[k] && fields[k].type === 'Object' && data[k] && data[k].constructor !== Object) {
                // store as object
                o[k] = JSON.parse(data[k])
            } else if(fields[k] && fields[k].hash && data[k]){
                o[k] = hashed[k]
            } else {
                o[k] = data[k]
            }
            return o
        }, {})

        let lastEntry
        for (const [fieldName, field] of Object.entries(fields)) {
            if(field.copyLastValue && dataSet[fieldName]===null){
                if(!lastEntry) {
                    let match
                    if (await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
                        match = {}
                    } else {
                        match = await createMatchForCurrentUser({typeName, db, context})
                    }
                    // newest entry of the collection the new entry is written to
                    const lastEntryArray = await db.collection(collectionName).find(match).sort({_id: -1}).limit(1).toArray()
                    if(lastEntryArray.length>0){
                        lastEntry = lastEntryArray[0]
                    }
                }
                if(lastEntry){
                    dataSet[fieldName] = lastEntry[fieldName]
                }
            }
            if(field.localized && !dataSet[fieldName]){
                dataSet[fieldName] = {}
            }

            if(field.reference && dataSet[fieldName]){
                if(field.multi){
                    if(!Array.isArray(dataSet[fieldName])){
                        dataSet[fieldName] = [dataSet[fieldName]]
                    }
                    for(let i=0;i<dataSet[fieldName].length;i++){
                        const ref = dataSet[fieldName][i]
                        if(ref.constructor === String){
                            dataSet[fieldName][i] = new ObjectId(ref)
                        }
                    }
                }else if(dataSet[fieldName].constructor === String){
                    dataSet[fieldName] = new ObjectId(dataSet[fieldName])
                }
            }
        }


        if( fields.ownerGroup && !dataSet.ownerGroup && context.role !== 'administrator' && userContext.group && userContext.group.length > 0 ){
            // set ownerGroup from current user if it is not specified
            dataSet.ownerGroup = userContext.group.map(g => new ObjectId(g))
        }

        const collection = db.collection(collectionName)

        const insertResult = await collection.insertOne({
            ...dataSet,
            // a new entry counts as modified now (incremental syncs like "LUNUC: DB SYNC" select by modifiedAt)
            modifiedAt: dataSet.modifiedAt || new Date().getTime(),
            createdBy: new ObjectId(createdBy)
        })

        if (insertResult.insertedId) {
            const newData = Object.keys(data).reduce((o, k) => {
                const item = data[k]
                if (item === null || item === undefined) {

                } else if (item.constructor === Array) {
                    o[k] = item.reduce((a, _id) => {
                        a.push({_id})
                        return a
                    }, [])
                } else if (item.constructor === ObjectId) {
                    o[k] = {_id: item}
                } else {
                    o[k] = item
                }
                return o
            }, {})

            const resultData = {
                _id: insertResult.insertedId,
                status: 'created',
                createdBy: {
                    _id: new ObjectId(createdBy),
                    username
                },
                ...newData
            }

            Hook.call('typeCreated', {type: typeName, data, result:resultData, db, context})

            const hookName = 'typeCreated_' + typeName
            if (Hook.hooks[hookName] && Hook.hooks[hookName].length) {
                for (let i = 0; i < Hook.hooks[hookName].length; ++i) {
                    await Hook.hooks[hookName][i].callback({data, db, context, result:resultData})
                }
            }

            return resultData
        }
    },
    deleteEnity: async (db, reqOrContext, typeName, {_version, ...data}, options) => {
        const { context } = resolveRequestContext(reqOrContext)

        const skipCheck = options && options.skipCheck

        if(!skipCheck) {
            Util.checkIfUserIsLoggedIn(context)
        }

        if (!data._id) {
            throw new Error('Id is missing')
        }

        if(!await Util.userHasAccessRights(db,context,{typeName, access:'delete'})){
            throw new Error('Benutzer hat keine Berechtigung zum Löschen')
        }


        if (Hook.hooks['typeBeforeDelete'] && Hook.hooks['typeBeforeDelete'].length) {
            for (let i = 0; i < Hook.hooks['typeBeforeDelete'].length; ++i) {
                await Hook.hooks['typeBeforeDelete'][i].callback({db, type: typeName, data, context, options})
            }
        }


        const collectionName = typeName

        let match = {}
        if (!skipCheck && !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
            match = await createMatchForCurrentUser({typeName, db, context, operation:'delete'})
        }

        if(!match){
            throw new Error(`no permission to delete data for type ${typeName}`)
        }

        match._id= new ObjectId(data._id)

        const collection = db.collection(collectionName)

        const deletedResult = await collection.findOneAndDelete(match,{ includeResultMetadata: true })

        if (deletedResult.ok && deletedResult.value) {
            Hook.call('typeDeleted', {
                type: typeName,
                ids: [data._id],
                db,
                context,
                deletedDocuments: [deletedResult.value]
            })
            Hook.call('typeDeleted_' + typeName, {
                ids: [data._id],
                db,
                context,
                deletedDocuments: [deletedResult.value]
            })

            return {
                _id: data._id,
                status: 'deleted',
                createdBy: {
                    _id: new ObjectId(context.id),
                    username: context.username
                }
            }
        } else {
            throw new Error('Error deleting entry. You might not have premissions to manage other users')
        }
    },
    deleteEnities: async (db, context, typeName, {_version, ...data}, options) => {

        Util.checkIfUserIsLoggedIn(context)

        if (data._id.constructor !== Array || !data._id.length) {
            throw new Error('Id is missing')
        }


        if(!await Util.userHasAccessRights(db,context,{typeName, access:'delete'})){
            throw new Error('Benutzer hat keine Berechtigung zum Löschen')
        }

        // same checks as for a single delete (e.g. a used media must not be deleted) - an error
        // aborts the whole bulk delete before anything is deleted
        if (Hook.hooks['typeBeforeDelete'] && Hook.hooks['typeBeforeDelete'].length) {
            for (const id of data._id) {
                for (let i = 0; i < Hook.hooks['typeBeforeDelete'].length; ++i) {
                    await Hook.hooks['typeBeforeDelete'][i].callback({db, type: typeName, data: {...data, _id: id}, context, options, ids: data._id})
                }
            }
        }

        const collectionName = typeName


        const $in = []
        const result = []
        data._id.forEach(id => {
            $in.push(new ObjectId(id))
            result.push({
                _id: id,
                status: 'deleted',
                createdBy: {
                    _id: new ObjectId(context.id),
                    username: context.username
                }
            })
        })



        let match = {}
        if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
            match = await createMatchForCurrentUser({typeName, db, context, operation:'delete'})
        }


        if(!match){
            throw new Error(`no permission to delete data for type ${typeName}`)
        }

        match._id= {$in}


        const collection = db.collection(collectionName)

        const deletedDocuments = await collection.find(match).toArray()

        const deletedResult = await collection.deleteMany(match)

        if (deletedResult.deletedCount > 0) {
            Hook.call('typeDeleted', {type: typeName, ids: data._id, deletedDocuments, db, context})
            Hook.call('typeDeleted_' + typeName, {ids: data._id, deletedDocuments, db, context})
            return result
        } else {
            throw new Error('Error deleting entries. You might not have premissions to manage other users')
        }
    },
    updateEnity: async (db, context, typeName, data, options) => {
        return GenericResolver.updateEntity(db, context, typeName, data, options)
    },
    updateEntity: async (db, reqOrContext, typeName, {_version, _meta, ...data}, options) => {
        let { context } = resolveRequestContext(reqOrContext)

        if (!options) {
            options = {forceAdminContext:false, skipCheck:false, ignoreHooks:false}
        }


        if(options.forceAdminContext){
            const admin = await Util.userByName(db, 'admin')
            context = Object.assign({},context,{id:admin._id,username:admin.username})
        }

        if(!options.skipCheck) {
            Util.checkIfUserIsLoggedIn(context)


            if (!await Util.userHasAccessRights(db, context, {typeName, access: 'update'})) {
                throw new Error('Benutzer hat keine Berechtigung zum Bearbeiten')
            }
            // capability of the type for changes (build.json access.update, api/util/writeAccess.mjs)
            const updateAccess = getType(typeName)?.access?.update
            if (updateAccess && !await Util.userHasCapability(db, context, updateAccess)) {
                throw new Error('Benutzerrolle ist nicht befähigt zum Bearbeiten dieser Einträge')
            }
            // rules of the type that need the values, the same for every way of writing (api/util/writeAccess.mjs)
            await HookAsync.call(WRITE_ACCESS_HOOK, {db, context, typeName, data, _id: data._id, operation: 'update'})
        }


        let primaryKey = options.primaryKey || '_id'
        const params = {}

        if(primaryKey.constructor === Array){

            primaryKey.forEach(pk=>{
                if (!data[pk]) {
                    throw new Error(`primary key ${pk} is missing`)
                }
                params[pk] = ObjectId.isValid(data[pk])?new ObjectId(data[pk]):data[pk]
            })

        }else {

            if (!data[primaryKey]) {
                throw new Error(`primary key ${primaryKey} is missing`)
            }
            params[primaryKey] = ObjectId.isValid(data[primaryKey])?new ObjectId(data[primaryKey]):data[primaryKey]
        }


        const collectionName = typeName



        if (!options.skipCheck && !await Util.userHasCapability(db, context, options.capability ? options.capability : CAPABILITY_MANAGE_OTHER_USERS)) {

            if (data.createdBy && data.createdBy.toString() !== context.id) {

                if(!context.group || context.group.length===0){
                    throw new Error('user is not allow to change field createdBy')
                }

                // check if has same owenerGroup
                const newUser = await Util.userById(db,data.createdBy)
                const found = newUser && newUser.group && newUser.group.some(r=> context.group.includes(r.toString()))

                if(!found){
                    throw new Error('user is not allow to set createdBy with user from another group')
                }
            }

            if (typeName === 'User') {
                const ids = await Util.userAndJuniorIds(db, context.id)

                if (ids.indexOf(params._id) < 0) {
                    throw new Error(_t('core.update.permission.error', context.lang, {name: collectionName}))
                }

            } else {

                const updateMatch = await createMatchForCurrentUser({typeName, db, context, operation:'update'})

                if(!updateMatch){
                    throw new Error(_t('core.update.permission.error', context.lang, {name: collectionName}))
                }



                Object.keys(updateMatch).forEach(k=>{
                    params[k] = updateMatch[k]
                })

                if(data.ownerGroup!==undefined) {
                    await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_USER_GROUP)


                    const groupsAsString = Array.isArray(data.ownerGroup) ? data.ownerGroup.map(g => g.toString()) : []
                    const refreshedUser = await Util.userById(db,context.id)
                    // make sure edit user has at lease on common group
                    if(!refreshedUser || !refreshedUser.group || !refreshedUser.group.some(id => groupsAsString.includes(id.toString()))){
                        throw new ApiError('User must be in the same group to change owner group.')
                    }
                }
            }
        }


        const payload = {}
        await HookAsync.call('typeBeforeUpdate', {type: typeName, _version, params, _meta, data, db, context, payload, options})

        const collection = db.collection(collectionName)

        // convert to dot notation for partial update
        const dataSet = await prepareDataForUpdate(typeName, data)

        const updateOptions = {}
        if (options.upsert) {
            updateOptions.upsert = true
        }

        let newData
        if(options.returnDocument){
            updateOptions.returnDocument = options.returnDocument
            if (payload.returnPrevious) {
                // the new document is returned, the values before are read separately
                payload.previous = await collection.findOne(params, {projection: payload.returnPrevious})
            }

            const result = (await collection.findOneAndUpdate(params, [{
                $set: dataSet
            }], updateOptions))
            if(!result){
                throw new Error(_t('core.update.permission.error', context.lang, {name: collectionName}))
            }
            newData = result
        }else{
            if (payload.returnPrevious) {
                // a hook (e.g. the history) needs the values before the update (payload.returnPrevious: projection).
                // Read and written in one atomic step, no extra query
                const result = await collection.findOneAndUpdate(params, [{
                    $set: dataSet
                }], {...updateOptions, returnDocument: 'before', projection: payload.returnPrevious, includeResultMetadata: true})

                if (!result || !result.lastErrorObject || result.lastErrorObject.n !== 1) {
                    throw new Error(_t('core.update.permission.error', context.lang, {name: collectionName}))
                }
                // null: the document was inserted (upsert)
                payload.previous = result.value
            } else {
                const result = (await collection.updateOne(params, [{
                    $set: dataSet
                }], updateOptions))

                if (result.modifiedCount !== 1 && result.upsertedCount !== 1) {
                    throw new Error(_t('core.update.permission.error', context.lang, {name: collectionName}))
                }
            }

            newData = Object.keys(data).reduce((o, k) => {
                const item = data[k]
                if (k !== '_id' && item && item.constructor === ObjectId) {
                    o[k] = {_id: item}
                } else {
                    o[k] = item
                }
                return o
            }, {})
        }
        let createdBy
        if(newData.createdBy){
            if(newData.createdBy.constructor===Object){
                createdBy = Object.assign({username: ''},newData.createdBy)
            }else if(newData.createdBy.constructor===String){
                createdBy = {username: '',_id: new ObjectId(newData.createdBy)}
            }else{
                createdBy = {username: '',_id: newData.createdBy}
            }
        }else{
            createdBy = {
                _id:  new ObjectId(context.id),
                username: context.username
            }
        }

        const returnValue = {
            ...newData,
            modifiedAt: dataSet.modifiedAt,
            createdBy: createdBy,
            status: 'updated'
        }
        const cacheKeysToClear = ['$'+collectionName]
        if(context.id) {
            cacheKeysToClear.push(collectionName+context.id)
        }
        if (_meta) {
            const meta = _meta.constructor===Object?_meta:JSON.parse(_meta)
            if (meta.clearCachePrefix) {
                cacheKeysToClear.push(meta.clearCachePrefix)
            }
        }

        Cache.clearStartWith(cacheKeysToClear)

        if (!options.ignoreHooks) {
            Hook.call('typeUpdated', {type: typeName, data, db, context, payload})
            Hook.call('typeUpdated_' + typeName, {result: returnValue, db})
        }
        return returnValue
    },
    cloneEntity: async (db, context, typeName, {_id, _version, ...rest}) => {


        const collectionName = typeName
        const collection = db.collection(collectionName)

        if (!_id) {
            throw new Error('Id is missing')
        }

        if(!await Util.userHasAccessRights(db,context,{typeName, access:'clone'})){
            throw new Error('Benutzer hat keine Berechtigung zum Kopieren')
        }
        // capability of the type for copies (build.json access.clone, api/util/writeAccess.mjs)
        const cloneAccess = getType(typeName)?.access?.clone
        if (cloneAccess && !await Util.userHasCapability(db, context, cloneAccess)) {
            throw new Error('Benutzerrolle ist nicht befähigt zum Kopieren dieser Einträge')
        }
        // rules of the type that need the values: the values that replace the ones of the copy (api/util/writeAccess.mjs)
        await HookAsync.call(WRITE_ACCESS_HOOK, {db, context, typeName, data: rest, _id, operation: 'clone'})

        let match = {_id: new ObjectId(_id)}
        if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_TYPES)) {
            if (typeName === 'User') {
                throw new Error('Error cloning entry. You might not have premissions to manage other users')

            } else {
                match.createdBy = {$in: await Util.userAndJuniorIds(db, context.id)}
            }
        }

        Hook.call('enhanceTypeMatch', {type: typeName, context, match})

        const entry = await collection.findOne(match)

        if (!entry) {
            throw new Error('entry with id ' + _id + ' does not exist')
        }

        const clone = Object.assign({}, entry, {modifiedAt: new Date().getTime(), _id:null, createdBy: new ObjectId(context.id)}, rest)

        if(clone.ownerGroup){
            // replace with current user ownerGroup
            clone.ownerGroup = context.group && context.group.length>0?context.group.map(g => new ObjectId(g)):null
        }

        delete clone._id

        const insertResult = await collection.insertOne(clone)
        if (insertResult.insertedId) {

            const result = {
                ...clone,
                _id: insertResult.insertedId,
                status: 'created',
                createdBy: {
                    _id: new ObjectId(context.id),
                    username: context.username
                }
            }

            await resolveReferences(typeName, result, db, context)

            Hook.call('typeCloned', {type: typeName, db, context})
            Hook.call('typeCloned_' + typeName, {db, context, result})

            return result
        }
    },
}

export default GenericResolver