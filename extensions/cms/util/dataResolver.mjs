import {ObjectId} from 'mongodb'
import GenericResolver, {buildCollectionName} from '../../../api/resolver/generic/genericResolver.mjs'
import Cache from '../../../util/cache.mjs'
import request from '../../../api/util/request.mjs'
import ApiUtil from '../../../api/util/index.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {addToWebsiteQueue} from './browser.mjs'
import Hook from '../../../util/hook.cjs'
import {translations} from '../../../util/i18nServer.mjs'
import {pubsubDelayed} from '../../../api/subscription.mjs'
import fs from 'fs'
import path from 'path'
import {fileURLToPath} from 'url'
import {typeResolver} from './resolver/typeResolver.mjs'
import {resolveFrom} from './resolver/resolveFrom.mjs'
import {TRACK_USER_AGENT_HEADER} from '../../../api/constants/index.mjs'
import {getBestMatchingHostRule, getHostRules} from '../../../util/hostrules.mjs'
import Util from '../../../api/util/index.mjs'
import {clientAddress} from '../../../util/host.mjs'
import {
    addDebugInfos,
    templateSegment,
    resolveDataSegment,
    resolveEvalSegment,
    resolveReduceSegment,
    resolveKeyValueGlobalsSegment
} from './dataResolverCore.mjs'
import {isDataResolverWorkerEnabled, runDataResolverInWorker, WorkerUnavailableError} from './dataResolverWorkerPool.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))




// a type segment (t, e.g. GenericData) marked with "parallel": true, see resolveData
const isParallelTypeSegment = segment => !!segment && segment.parallel === true && !!segment.t &&
    !segment.access && !segment._data && !segment.resolveFrom && !segment.data

export const resolveData = async ({db, context, dataResolver, scope, nosession, req, editmode, dynamic, timings}) => {
    const startTime = Date.now()

    const resolvedData = {_meta: {}}, subscriptions = []

    if (dataResolver && dataResolver.trim() !== '') {

        try {
            let segments = JSON.parse(dataResolver),
                addDataResolverSubscription = false

            if (segments.constructor === Object) segments = [segments]


            // Optional: a dataResolver with {"worker": "<pool>"} on its first segment runs
            // its leading data/reduce/keyValueGlobals segments in a worker thread (same
            // code, see dataResolverWorkerPool.mjs). The api thread continues with the
            // first segment of another type. Any problem with the worker -> the whole
            // dataResolver runs here as before.
            let startIndex = 0, pendingSegment = null
            const workerPool = segments.length > 0 && segments[0] && typeof segments[0].worker === 'string' ? segments[0].worker : null
            if (workerPool && isDataResolverWorkerEnabled()) {
                let workerResult = null
                try {
                    workerResult = await runDataResolverInWorker(workerPool, {
                        dataResolver, scope, context, editmode, dynamic, startTime, wantTimings: !!timings
                    })
                } catch (e) {
                    if (!(e instanceof WorkerUnavailableError)) {
                        throw e
                    }
                    if (!e.quiet) {
                        console.warn(`dataResolver worker "${workerPool}" not available (${e.message}) - resolving ${scope.page && scope.page.slug} in the api thread`)
                    }
                }
                if (workerResult) {
                    for (const k of Object.keys(resolvedData)) {
                        delete resolvedData[k]
                    }
                    Object.assign(resolvedData, workerResult.resolvedData)
                    subscriptions.push(...workerResult.subscriptions)
                    if (timings && workerResult.timings) {
                        for (const t of workerResult.timings) {
                            timings.push({index: t.index, key: t.key, start: t.startAbs - performance.timeOrigin})
                        }
                    }
                    if (workerResult.error) {
                        // same handling as an error thrown in the loop below
                        const err = new Error(workerResult.error.message)
                        err.stack = workerResult.error.stack
                        throw err
                    }
                    startIndex = workerResult.nextIndex
                    pendingSegment = workerResult.nextSegment
                }
            }

            for (let i = startIndex; i < segments.length; i++) {

                // Optional: consecutive type segments (t) with "parallel": true are resolved at the same time
                // (e.g. independent GenericData lists). They must not depend on each other: all of them are
                // templated before the first one is resolved. A single one runs as usual
                if (isParallelTypeSegment(segments[i]) && !(pendingSegment && i === startIndex)) {
                    let end = i
                    while (end + 1 < segments.length && isParallelTypeSegment(segments[end + 1])) {
                        end++
                    }
                    if (end > i) {
                        if (timings) {
                            timings.push({index: i, key: segments.slice(i, end + 1).map(seg => seg.key || seg.t).join('+'), start: performance.now()})
                        }
                        const startTimeSegment = Date.now(), group = []
                        for (let j = i; j <= end; j++) {
                            // without the flag: the other keys of a type segment are passed on to the query
                            const {parallel, ...segment} = templateSegment(segments[j], {scope, resolvedData, context, editmode, dynamic, index: j})
                            if (segment.if !== false && segment.if !== 'false' && segment.t) {
                                group.push(segment)
                            }
                        }
                        await Promise.all(group.map(segment => typeResolver({segment, resolvedData, scope, db, req, context, subscriptions})))
                        group.forEach(segment => {
                            if (segment.debug) {
                                addDebugInfos(resolvedData, segment, startTime, startTimeSegment, [])
                            }
                        })
                        i = end
                        continue
                    }
                }

                // optional, diagnostic only (Server-Timing): start mark per segment,
                // durations are derived by the caller from consecutive marks
                if (timings) {
                    timings.push({index: i, key: segments[i].key, start: performance.now()})
                }

                const debugLog = []
                const startTimeSegment = Date.now()

                // a segment the worker already templated (and handed back) is not templated again
                const segment = (pendingSegment && i === startIndex)
                    ? pendingSegment
                    : templateSegment(segments[i], {scope, resolvedData, context, editmode, dynamic, index: i})

                if (segment.if === false || segment.if === 'false') {
                    if(segment.debug){
                        debugLog.push({type:'info', message:'segment is skipped because if is false'})
                        addDebugInfos(resolvedData, segment, startTime, startTimeSegment, debugLog)
                    }
                    continue
                }

                if (segment.access) {

                    if (!await ApiUtil.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {

                        resolvedData.access = {}
                        Object.keys(segment.access).forEach(key => {
                            const usernames = segment.access[key]?.username
                            if (usernames && usernames.indexOf(context.username) < 0) {
                                if (!(segment.access[key].anonymous && !context.id)) {
                                    resolvedData.access[key] = false
                                }
                            }else{
                                resolvedData.access[key] = segment.access[key]
                            }
                        })
                    }

                } else if (segment._data) {
                    resolvedData._data = segment._data
                } else if (segment.resolveFrom) {
                    await resolveFrom({segment, db, context, resolvedData, scope, nosession, req, editmode, dynamic})
                } else if (segment.data) {
                    resolveDataSegment(segment, resolvedData)
                } else if (segment.t) {

                    await typeResolver({segment, resolvedData, scope, db, req, context, subscriptions})

                } else if (segment.request) {
                    addDataResolverSubscription = await resolveRequest({segment, resolvedData, req, context, addDataResolverSubscription})

                } else if (segment.tr) {

                    resolveTranslations(resolvedData, segment, context)

                } else if (segment['eval']) {
                    resolveEvalSegment(segment, resolvedData, scope, context)
                } else if (segment.reduce) {
                    resolveReduceSegment(segment, resolvedData, debugLog)
                } else if (segment.subscription) {

                    if (segment.subscription.filter && segment.subscription.filter.create) {
                        if (!segment.subscription.variables) {
                            segment.subscription.variables = {}
                        }
                        segment.subscription.variables.filter = JSON.stringify(segment.subscription.filter)
                    }
                    subscriptions.push(segment.subscription)
                } else if (segment.system) {
                    await resolveSystemData({segment, req, resolvedData, context, db})
                } else if (segment.keyValueGlobals) {
                    await resolveKeyValueGlobalsSegment({segment, db, context, resolvedData, subscriptions})
                } else if (segment.session) {
                    resolvedData.session = {id: context.session}
                } else if (segment.user) {

                    resolvedData.user = {id: context.id}
                    if (context.id) {
                        const user = await ApiUtil.userById(db, context.id)

                        if (user) {
                            //resolvedData.user = Object.assign({}, resolvedData.user)
                            if (segment.user.meta) {
                                if (segment.user.meta.constructor === Array) {
                                    resolvedData.user.meta = {}
                                    if (user.meta) {
                                        segment.user.meta.forEach(m => {
                                            resolvedData.user.meta[m] = user.meta[m]
                                        })
                                    }
                                } else {
                                    resolvedData.user.meta = user.meta
                                }
                            }

                            if (segment.user.email) {
                                resolvedData.user.email = user.email
                            }

                            if (segment.user.hostrule) {
                                resolvedData.user.hostrule = user.hostrule
                            }

                            if (segment.user.roles) {
                                resolvedData.user.roles = await ApiUtil.getUserRoles(db, user.role)
                            }
                            if (segment.user.group) {
                                resolvedData.user.group = user.group ? user.group.map(group=>({id:group.toString()})) : []
                            }
                        }
                    }
                } else if (segment.keyValues) {

                    const map = {}

                    if (ApiUtil.isUserLoggedIn(context)) {
                        const match = {createdBy: new ObjectId(context.id), key: {$in: segment.keyValues}}
                        let entries
                        if (segment.keyValues.length <= 10) {
                            // Performance: plain find on the unique index {createdBy, key} instead of the
                            // full GenericResolver pipeline (aggregation, count, query hint). Same collection
                            // (type versions), same match hook and the same value conversion as
                            // GenericResolver / postQueryConvert (non-string values are stringified)
                            Hook.call('enhanceTypeMatch', {type: 'KeyValue', context, match})
                            const collectionName = await buildCollectionName(db, context, 'KeyValue')
                            entries = await db.collection(collectionName).find(match, {projection: {_id: 0, key: 1, value: 1}}).toArray()
                            for (const entry of entries) {
                                if (entry.value && entry.value.constructor !== String) {
                                    entry.value = JSON.stringify(entry.value)
                                }
                            }
                        } else {
                            // more keys than the default limit of GenericResolver (10) - unchanged behaviour
                            const result = await GenericResolver.entities(db, {headers: req.headers, context}, 'KeyValue', ['key', 'value'], {
                                match
                            })
                            entries = result.results
                        }

                        if (entries) {
                            entries.forEach(entry => {
                                try {
                                    map[entry.key] = JSON.parse(entry.value)
                                } catch (e) {
                                    map[entry.key] = entry.value
                                }
                            })
                        }
                    } else if (nosession) {
                        let nosessionJson
                        try {
                            nosessionJson = JSON.parse(nosession)
                        } catch (e) {
                            nosessionJson = {}
                        }
                        segment.keyValues.forEach(key => {
                            if (nosessionJson[key]) {
                                try {
                                    map[key] = JSON.parse(nosessionJson[key])
                                } catch (e) {
                                    map[key] = nosessionJson[key]
                                }
                            }
                        })
                    }

                    resolvedData._meta.keyValueKey = segment.key || 'keyValues'
                    resolvedData._meta.keyValueExtend = segment.extend
                    resolvedData[resolvedData._meta.keyValueKey] = map

                } else if (segment.website) {

                    if (!segment.website.url) {
                        continue
                    }

                    const dataKey = segment.key || 'website'
                    const cacheKey = createCacheKey(segment, 'website')

                    if (addToWebsiteQueue({segment, scope, resolvedData, context, dataKey, cacheKey})) {
                        addDataResolverSubscription = true
                    }
                } else {
                    //console.debug('call cmsCustomResolver', segment)

                    if (Hook.hooks['cmsCustomResolver'] && Hook.hooks['cmsCustomResolver'].length) {
                        let c = Hook.hooks['cmsCustomResolver'].length
                        for (let i = 0; i < Hook.hooks['cmsCustomResolver'].length; ++i) {
                            await Hook.hooks['cmsCustomResolver'][i].callback({
                                db,
                                resolvedData,
                                segment,
                                context,
                                scope,
                                req,
                                editmode,
                                dynamic
                            })
                        }
                    }
                }

                if(segment.debug){
                    addDebugInfos(resolvedData, segment, startTime, startTimeSegment, debugLog)
                }
            }
            delete resolvedData._data
            if (addDataResolverSubscription) {
                subscriptions.push({
                    name: 'cmsPageData',
                    query: 'resolvedData',
                    callback: true,
                    autoUpdate: false
                })
            }
        } catch (e) {
            console.log(`Error in resolveData`,e, scope)
            resolvedData.error = e.message + ' -> scope=' + JSON.stringify(scope)
        }

    }
    const elapsedTime = Date.now() - startTime
    if(elapsedTime>20) {
        console.debug(`CMS: dataResolver for ${scope.page.slug} in ${elapsedTime}ms`)
    }
    return {resolvedData, subscriptions: subscriptions.length > 0 ? JSON.stringify(subscriptions) : ''}
}


const createCacheKey = (segment, name) => {
    let cacheKey
    if (segment.cache) {
        if (segment.cache.key) {
            cacheKey = segment.cache.key
        } else if (segment.key) {
            cacheKey = `dataresolver_${name}_${segment.key}`
        } else {
            console.warn('Please define a key or a cacheKey if you want to use caching')
        }
    }

    return cacheKey
}

const resolveSystemData = async ({segment, req, resolvedData, context, db}) => {
    const data = {}
    if (segment.system.properties) {
        data.properties = ApiUtil.systemProperties()
    }
    if (segment.system.ls) {
        data.ls = {}
        // async + parallel instead of blocking readdirSync during rendering.
        // Note: options recursive/withFileTypes were never applied before (passed to forEach),
        // they are intentionally still ignored to keep the output unchanged.
        await Promise.all(segment.system.ls.map(async ls => {
            if (ls.key) {
                const dir = ls.abspath || path.join(__dirname, ls.path)
                data.ls[ls.key] = await fs.promises.readdir(dir)
            } else {
                console.warn('key for ls is missing')
            }
        }))
    }
    if (segment.system.cache) {
        data.cache = {}
        if (segment.system.cache.data) {
            if(segment.system.cache.data.keysOnly){
                data.cache.data = Cache.keys().map(key=>({key}))
            }else {
                data.cache.data = Cache.getAll()
            }
        }
        if (segment.system.cache.count) {
            data.cache.count = Cache.size()
        }
        if (segment.system.cache.size) {
            data.cache.size = JSON.stringify(Cache.getAll()).length
        }
        if (segment.system.cache.sizePerKey) {
            data.cache.sizePerKey = Cache.keys().map(key=>({key,size:JSON.stringify(Cache.peek(key)).length}))
        }
    }
    if (segment.system.client) {
        data.client = {
            agent: req.headers[TRACK_USER_AGENT_HEADER] || req.header('user-agent'), // User Agent we get from headers
            referrer: req.header('referrer'), //  Likewise for referrer
            ip: clientAddress(req), // Get IP - allow for proxy
            screen: { // Get screen info that we passed in url post data
                width: req.params.width,
                height: req.params.height
            }
        }
    }
    if (segment.system.hostrules) {
        if(segment.system.hostrules?.restriction?.type==='user' && !await ApiUtil.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)){
            const user = await Util.userById(db,context.id)
            data.hostrules = {}
            if(user?.hostrule) {
                user.hostrule.split(',').forEach(rule=>{
                    data.hostrules[rule] = getBestMatchingHostRule(rule,false,false)
                    if(data.hostrules[rule]._subDomain) {
                        delete data.hostrules[rule].subDomains
                    }
                })
            }
        }else {
            data.hostrules = getHostRules()
        }
    }
    resolvedData._meta.system = segment.key || 'system'
    resolvedData[resolvedData._meta.system] = data
}


// Identical requests of a cached request segment that run at the same time share
// one call to the remote service (e.g. many page views right after the cache
// expired). The key covers the complete request options - incl. a cookie taken
// over from the current request - so different requests never share a response.
const inFlightRequests = new Map()
const requestShared = (cacheKey, options) => {
    let key
    try {
        key = cacheKey + '\n' + JSON.stringify(options)
    } catch (e) {
        // options not serializable - don't share
        return request(options)
    }
    let promise = inFlightRequests.get(key)
    if (!promise) {
        promise = request(options)
        inFlightRequests.set(key, promise)
        const done = () => {
            if (inFlightRequests.get(key) === promise) {
                inFlightRequests.delete(key)
            }
        }
        promise.then(done, done)
    }
    return promise
}

async function resolveRequest({segment, resolvedData, context, addDataResolverSubsription, req}) {
    console.log(`resolve request ${segment.request.url}`)
    const dataKey = segment.key || 'request'
    const cacheKey = createCacheKey(segment, 'request')
    if (cacheKey) {
        const cachedData = Cache.peek(cacheKey) // also returns expired entries (stale-while-revalidate)
        if (cachedData) {
            resolvedData[dataKey] = cachedData.data
            if (Cache.isValid(cachedData)) {
                // no need to renew cache
                return;
            }
        }
    }

    if (segment.async !== false) {

        if(segment.request?.headers?.cookie==="FROM_CURRENT_REQUEST"){
            segment.request.headers.cookie = req.headers.cookie
        }

        const pendingRequest = cacheKey ? requestShared(cacheKey, segment.request) : request(segment.request)
        pendingRequest.then((body) => {
            const result = {body}
            if (segment.meta) {
                result.meta = segment.meta
            }
            if (cacheKey) {
                Cache.set(cacheKey, result, segment.cache.expiresIn)
            }

            pubsubDelayed.publish('cmsPageData', {
                userId: context.id,
                session: context.session,
                clientId: context.clientId,
                cmsPageData: {resolvedData: JSON.stringify({[dataKey]: result})}
            }, context)

        }).catch(function (error) {
            const result = {error: error.message}
            if (segment.meta) {
                result.meta = segment.meta
            }
            pubsubDelayed.publish('cmsPageData', {
                userId: context.id,
                session: context.session,
                clientId: context.clientId,
                cmsPageData: {resolvedData: JSON.stringify({[dataKey]: result})}
            }, context)
        })
        addDataResolverSubsription = true
        if (!resolvedData[dataKey]) {
            resolvedData[dataKey] = {}
        }
        resolvedData[dataKey].meta = segment.meta
    } else {
        let result
        try {
            result = {body: await request(segment.request)}
            if (segment.meta) {
                result.meta = segment.meta
            }
        } catch (error) {
            result = {error}
        }
        if (cacheKey) {
            Cache.set(cacheKey, result, segment.cache.expiresIn)
        }
        resolvedData[dataKey] = result
    }
    return addDataResolverSubsription
}



const resolveTranslations = (resolvedData, segment, context) => {
    if (!resolvedData.tr)
        resolvedData.tr = {}

    if (segment.tr.constructor === Array) {

        if (translations[context.lang]) {
            for (let i = 0; i < segment.tr.length; i++) {
                const key = segment.tr[i]
                const val = translations[context.lang][key]
                if (val) {
                    resolvedData.tr[key] = val
                }
            }
        }

    } else {
        if (segment.forceLanguage) {
            resolvedData.tr = Object.assign(resolvedData.tr, segment.tr[segment.forceLanguage])
        } else if (segment.defaultLanguage) {
            resolvedData.tr = Object.assign(resolvedData.tr, segment.tr[_app_.defaultLang],segment.tr[segment.defaultLanguage], segment.tr[context.lang])
        } else {
            resolvedData.tr = Object.assign(resolvedData.tr, segment.tr[context.lang])
        }
    }
}