import Hook from '../../util/hook.cjs'
import schemaGen from './gensrc/schema.mjs'
import resolverGen from './gensrc/resolver.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import url from 'url'
import crypto from 'crypto'
import config from '../../gensrc/config.mjs'
import Cache from '../../util/cache.mjs'
import {createRequireForScript, createScriptForWorker} from '../../util/require.mjs'
import Util from '../../api/util/index.mjs'
import {Worker} from 'node:worker_threads'
import {isTemporarilyBlocked} from '../../server/util/requestBlocker.mjs'
import {isString} from '../../client/util/json.mjs'
import {decodeToken} from '../../api/util/jwt.mjs'
import {validateContextUser} from '../../api/util/userSession.mjs'
import GenericResolver from '../../api/resolver/generic/genericResolver.mjs'
import {getVersionContext, versionKey} from '../../api/util/versionOverlay.mjs'

const CACHE_PREFIX = 'ExtensionsApi-'
// unknown slugs (bots probing urls) are cached shortly, so they don't hit the db every time
const NOT_FOUND = {notFound: true}
const NOT_FOUND_TTL_MS = 60000
// successful basic auth checks (bcrypt is expensive) and api token lookups
const AUTH_CACHE_PREFIX = 'ExtensionsApiAuth-'
const AUTH_CACHE_TTL_MS = 5 * 60 * 1000
const TOKEN_CACHE_PREFIX = 'ExtensionsApiToken-'
const TOKEN_CACHE_TTL_MS = 60 * 1000

const sha256 = (str) => crypto.createHash('sha256').update(str).digest('hex')

// running db queries per cache key: concurrent requests for the same uncached slug share one query
const pendingApis = new Map()
// incremented on every api change: a query that was running during the change does not cache its (old) result
let apiGeneration = 0

const getApi = async ({slug, db}) => {

    const cacheKey = `${CACHE_PREFIX}${slug}`

    const cachedData = Cache.get(cacheKey)
    if (cachedData) {
        return cachedData === NOT_FOUND ? null : cachedData
    }

    // a query in a version of the data (staging) is never shared with one of live
    const pendingKey = versionKey(cacheKey)
    let pending = pendingApis.get(pendingKey)
    if (!pending) {
        pending = loadApi({slug, db, cacheKey}).finally(() => pendingApis.delete(pendingKey))
        pendingApis.set(pendingKey, pending)
    }
    return pending
}

const loadApi = async ({slug, db, cacheKey}) => {
    const generation = apiGeneration

    // Build candidate slugs: the exact slug plus all wildcard prefixes,
    // ordered from most specific to least specific
    const segments = slug.split('/').filter(Boolean)
    const candidates = [slug]
    for (let i = segments.length; i > 0; i--) {
        const prefix = segments.slice(0, i).join('/')
        candidates.push(`${prefix}/*`)
    }
    const uniqueCandidates = [...new Set(candidates)]

    const apis = await db.collection('Api')
        .find({slug: {$in: uniqueCandidates}, active: true})
        .toArray()

    if (apis.length === 0) {
        if (generation === apiGeneration) {
            Cache.set(cacheKey, NOT_FOUND, NOT_FOUND_TTL_MS)
        }
        return null
    }

    // Pick the best match: uniqueCandidates order defines the priority
    apis.sort((a, b) => uniqueCandidates.indexOf(a.slug) - uniqueCandidates.indexOf(b.slug))
    const best = apis[0]

    if (generation === apiGeneration) {
        Cache.set(cacheKey, best)
    }
    return best
}

// created once (not per request)
let scriptRequireContext
const getScriptRequireContext = () => scriptRequireContext || (scriptRequireContext = createRequireForScript(import.meta.url))

// compiled api scripts per api id, so a script is not parsed and compiled again on every request.
// Per id (not per object): a wildcard api is loaded as its own object for every request path,
// it is still compiled only once. A changed script is compiled again, the map is cleared on every api change.
const compiledScripts = new Map()
const getCompiledScript = (api) => {
    // per version of the data too: live and staging requests don't recompile each other's script
    const key = versionKey(String(api._id))
    let compiled = compiledScripts.get(key)
    if (!compiled || compiled.script !== api.script) {
        compiled = {
            script: api.script,
            fn: new Function(`
                
                ${getScriptRequireContext().script}
                
                this.responseStatus = {}
                const data = (async () => {
                    try{
                        ${api.script}
                    }catch(error){
                        this.resolve({error})
                        return {_error:error}
                    }
                })()
                this.resolve({data, responseStatus: this.responseStatus})`)
        }
        compiledScripts.set(key, compiled)
    }
    return compiled.fn
}

// Returns the part of requestSlug that matched the "*" in a wildcard api.slug
// e.g. getWildcardParam('/myslug/test/foo', '/myslug/*') => 'test/foo'
//      getWildcardParam('/myslug', '/myslug/*')          => ''
//      getWildcardParam('/myslug/test', '/other/*')      => undefined
const getWildcardParam = (requestSlug, apiSlug) => {
    if (!apiSlug || !apiSlug.endsWith('/*')) {
        return undefined
    }
    const base = apiSlug.slice(0, -2) // strip trailing "/*"
    if (requestSlug === base) {
        return ''
    }
    if (requestSlug.startsWith(`${base}/`)) {
        return requestSlug.slice(base.length + 1)
    }
    return undefined
}


const runApiScript = ({api, slug, db, req, res, startTime}) => {
    return new Promise(resolve => {
        try {

            if(api.workerThread){
                const scriptContext = createScriptForWorker(import.meta.url)
                const worker = new Worker(` 
                ${scriptContext.script}     
                
                this.req = this.context.req                 
                this.res = {
                    end: (...args) => {
                         parentPort.postMessage({httpResponse:{method:'end',args}})
                    },
                    write: (...args) => {
                         parentPort.postMessage({httpResponse:{method:'write',args}})
                    },
                    writeHead: (...args) => {
                         parentPort.postMessage({httpResponse:{method:'writeHead',args}})
                    },
                    contentType: (...args) => {
                         parentPort.postMessage({httpResponse:{method:'contentType',args}})
                    },
                    header: (...args) => {
                         parentPort.postMessage({httpResponse:{method:'header',args}})
                    }
                }
                this.responseStatus = {}
                const getReturnValue = async () => {
                    try{                
                        ${api.script}                    
                    }catch(_error){
                        return {_error}
                    }
                }                
                (async () => {
                    const data = await getReturnValue()
                    parentPort.postMessage({returnValue:{data,responseStatus: this.responseStatus}})
                    if(this.db){
                        this.db.client.close()
                    }
                })()
  
                `, {eval: true, workerData: {context:{
                    req:{
                        url:req.url,
                        query:req.query,
                        context: req.context
                    }}, versionContext: getVersionContext()}})

                let returnValue = {}

                worker.on('message', msg => {
                    if(msg.clearCache){
                        console.log(`[worker-thread] clearCache ${msg.clearCache}`)
                        Cache.clearStartWith(msg.clearCache)
                    }else if(msg.console) {
                        console[msg.console.type]('[worker-thread]', ...msg.console.args)
                    }else if(msg.returnValue){
                        returnValue = msg.returnValue
                    }else if(msg.httpResponse){
                        res[msg.httpResponse.method](...msg.httpResponse.args)
                    }else{
                        console.log(`[worker-thread] ${msg}`)
                    }
                })

                worker.on('error', (error) => {
                    resolve({error})
                })
                worker.on('exit', (code) => {
                    if (code !== 0) {
                        //args.error(`Worker stopped with exit code ${code}`)
                    }
                    resolve(returnValue)
                })
            }else {
                const tpl = getCompiledScript(api)

                const wildcardPath = getWildcardParam(slug, api.slug)

                tpl.call({resolve, require: getScriptRequireContext().require, db, context: req.context, req, res, startTime, wildcardPath,
                    // in-process call of another api script with the same user context
                    callApi: (targetSlug, options = {}) => callApi({db, slug: targetSlug, context: req.context, ...options})})
            }
        } catch (error) {
            resolve({error})
        }

    })
}

/**
 * Runs another api script in this process - no HTTP round trip, no proxy or
 * load balancer in between, no second authentication: the caller's context is
 * handed over as is. Exposed to api scripts as this.callApi(slug, {body, query}).
 *
 * Only for internal calls between scripts (they are written by admins): basic
 * auth and api tokens of the TARGET api are not checked, the caller's user
 * context is what counts. Worker-thread apis cannot run in-process.
 *
 * Resolves {status, headers, body} where body is the response text.
 */
const callApi = async ({db, slug, body, query = {}, context = {}, headers = {}}) => {
    slug = String(slug || '').replace(/^\/+/, '')
    const api = await getApi({slug, db})
    if (!api) {
        throw new Error(`callApi: api '${slug}' not found`)
    }
    if (api.workerThread) {
        throw new Error(`callApi: api '${slug}' runs in a worker thread - call it over HTTP`)
    }
    let status = 200
    const resHeaders = {}
    const chunks = []
    const listeners = {}
    const res = {
        headersSent: false,
        writableEnded: false,
        responseCode: undefined,
        writeHead(code, h) {
            status = code
            Object.assign(resHeaders, h || {})
            this.headersSent = true
            return this
        },
        setHeader(k, v) { resHeaders[k] = v },
        set(k, v) { if (typeof k === 'object') Object.assign(resHeaders, k); else resHeaders[k] = v; return this },
        header(k, v) { return this.set(k, v) },
        status(code) { status = code; return this },
        write(chunk) { if (chunk != null) chunks.push(String(chunk)); this.headersSent = true; return true },
        end(chunk) {
            if (chunk != null) chunks.push(String(chunk))
            this.headersSent = true
            this.writableEnded = true
            ;(listeners.finish || []).concat(listeners.close || []).forEach(fn => fn())
        },
        json(obj) { this.set('content-type', 'application/json'); this.end(JSON.stringify(obj)) },
        send(data) { this.end(isString(data) ? data : JSON.stringify(data)) },
        flush() {},
        on(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); return this },
        once(ev, fn) { return this.on(ev, fn) }
    }
    const req = {
        method: 'POST',
        url: '/' + slug,
        path: '/' + slug,
        query,
        body,
        headers,
        context,
        protocol: 'internal',
        socket: {remoteAddress: '127.0.0.1'},
        on() { return this },
        once() { return this }
    }

    const result = await runApiScript({api, slug, db, req, res, startTime: new Date().getTime()})
    if (result.error) {
        throw result.error
    }
    const data = await result.data
    if (data && data._error) {
        throw data._error
    }
    if (!res.writableEnded && !(result.responseStatus && result.responseStatus.ignore)) {
        // same as the HTTP path: a returned value is the response body
        chunks.push(isString(data) ? data : JSON.stringify(data))
        if (!resHeaders['content-type'] && !resHeaders['Content-Type']) {
            resHeaders['content-type'] = api.mimeType || 'application/json'
        }
    }
    return {status: res.responseCode || status, headers: resHeaders, body: chunks.join('')}
}

// Hook to add mongodb resolver
Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolverGen(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schemaGen)
})


const checkBasicAuth = async (req, res, auth)=>  {

    const authHeader = req.headers.authorization || ''
    // the key contains the stored login and password hash: after a change an old entry never matches
    const cacheKey = AUTH_CACHE_PREFIX + sha256(`${auth.id}|${auth.login}|${auth.password}|${authHeader}`)
    if (authHeader && Cache.get(cacheKey)) {
        return true
    }

    const b64auth = authHeader.split(' ')[1] || ''
    const [login, password] = Buffer.from(b64auth, 'base64').toString().split(':')
    if (!login || !password || login !== auth.login || !await Util.compareWithHashedPasswordAsync(password, auth.password)) {
        res.set('WWW-Authenticate', 'Basic realm="401"')
        res.status(401).send('Authentication required.')
        return false
    }
    // the super password is not cached, so every use is still written to the audit log
    if (!(process.env.LUNUC_SUPER_PASSWORD && password === String(process.env.LUNUC_SUPER_PASSWORD))) {
        Cache.set(cacheKey, true, AUTH_CACHE_TTL_MS)
    }
    return true
}

// same condition as in the db query: no expiry or expires in the future
const isTokenNotExpired = (t) => t.expires === undefined || t.expires === null || t.expires === 0 ||
    (typeof t.expires === 'number' && t.expires > Date.now())

// valid api token of the api (cached shortly, the expiry is checked on every request)
const findApiToken = async (db, api, token) => {
    const cacheKey = `${TOKEN_CACHE_PREFIX}${api._id}-${sha256(token)}`
    const cached = Cache.get(cacheKey)
    if (cached) {
        return isTokenNotExpired(cached) ? cached : null
    }
    const result = await db.collection('ApiToken').findOne({ _id:{$in:api.apiToken}, token: token, $or: [
            { expires: { $exists: false } },
            { expires: null },
            { expires: 0 },
            { expires: { $gt: Date.now()} }
        ]})
    if (result) {
        Cache.set(cacheKey, result, TOKEN_CACHE_TTL_MS)
    }
    return result
}

// Access log (fire and forget, never blocks the response). Written to the Log collection
// (location 'api-access', meta.apiId), one entry per request when it is finished or aborted.
// Enabled per api (field accessLog), per token (scopes.accessLog) and always for rate limited token requests.
// Secrets (token, password) are never logged - only the token name and the basic auth user.
const getClientIp = (req) => {
    const forwarded = req.headers['x-forwarded-for']
    return (forwarded ? String(forwarded).split(',')[0].trim() : '') || req.socket?.remoteAddress
}

const logApiAccess = ({db, req, res, api, slug, startTime}) => {
    const access = req.apiAccess || {}
    const ctx = req.context || {}
    const status = res.writableFinished ? res.statusCode : 499 // 499: client closed the connection before the response was complete
    const who = ctx.username || (access.token && `token:${access.token.name}`) || (access.basicAuthUser && `basic:${access.basicAuthUser}`) || 'anonymous'
    GenericResolver.createEntity(db, {context: {lang: 'en'}}, 'Log', {
        location: 'api-access',
        type: 'apiAccess',
        message: `${req.method} /${slug} ${status} (${who})`,
        meta: {
            apiId: api._id.toString(),
            api: api.name,
            slug,
            method: req.method,
            url: req.originalUrl || req.url,
            status,
            auth: access.auth || (ctx.id ? 'session' : 'none'),
            ...(ctx.id ? {userId: ctx.id, username: ctx.username} : {}),
            ...(access.token ? {token: access.token.name, tokenId: access.token._id.toString()} : {}),
            ...(access.basicAuthUser ? {basicAuthUser: access.basicAuthUser} : {}),
            ip: getClientIp(req),
            userAgent: req.headers['user-agent'],
            referer: req.headers['referer'],
            durationMs: new Date().getTime() - startTime,
            ...(req.apiAccessInfo ? {info: req.apiAccessInfo} : {})
        }
    }, {skipCheck: true}).catch(e => console.warn('[API] access log failed', e.message))
}

// registers the access log for this request (only once, even if several conditions enable it)
const enableAccessLog = ({db, req, res, api, slug, startTime}) => {
    if (req._apiAccessLogEnabled) {
        return
    }
    req._apiAccessLogEnabled = true
    res.once('close', () => logApiAccess({db, req, res, api, slug, startTime}))
}

// Usage statistics (accessCount, lastAccessAt) of Api and ApiToken - always on, for every api.
// A request only increments a counter in memory (no db access, no hook, no cache clearing);
// the counters are written in one bulkWrite per collection every USAGE_FLUSH_INTERVAL_MS and on shutdown.
// $inc / $max: correct with several server instances and when two flushes overlap.
// Written directly to the collection (no typeUpdated_Api hook), so the api caches are not cleared.
const USAGE_FLUSH_INTERVAL_MS = 30000
const usageStats = {Api: new Map(), ApiToken: new Map()}
let usageDb = null

const trackUsage = (collection, id, now) => {
    const map = usageStats[collection]
    const key = String(id)
    const entry = map.get(key)
    if (entry) {
        entry.count++
        entry.last = now
    } else {
        map.set(key, {_id: id, count: 1, last: now})
    }
}

const flushUsage = async () => {
    if (!usageDb) {
        return
    }
    await Promise.all(Object.keys(usageStats).map(async collection => {
        const map = usageStats[collection]
        if (map.size === 0) {
            return
        }
        // swap the map first: requests during the write go into the next flush
        const entries = [...map.values()]
        map.clear()
        try {
            await usageDb.collection(collection).bulkWrite(entries.map(e => ({
                updateOne: {
                    filter: {_id: e._id},
                    update: {$inc: {accessCount: e.count}, $max: {lastAccessAt: e.last}}
                }
            })), {ordered: false})
        } catch (e) {
            console.warn(`[API] usage stats flush failed (${collection})`, e.message)
        }
    }))
}

Hook.on('appexit', flushUsage)

// Hook when db is ready
Hook.on('appready', ({app, db}) => {

    usageDb = db
    // unref: the timer never keeps the process alive
    setInterval(flushUsage, USAGE_FLUSH_INTERVAL_MS).unref()

    const API_PREFIXES = config.API_PREFIX?(Array.isArray(config.API_PREFIX)? config.API_PREFIX : [config.API_PREFIX]):[]

    API_PREFIXES.forEach(apiPath=>{
        app.use('/' + apiPath, async (req, res) => {

            const startTime = new Date().getTime()
            const slug = url.parse(req.url).pathname.substring(1).split(`/${config.PRETTYURL_SEPERATOR}/`)[0]

            console.debug(`[API] START ${slug} | ${req.method} ${req.url} | protocol=${req.protocol} | remote=${req.socket.remoteAddress}`)

            req.on('aborted', () => console.warn(`[API] client aborted: ${slug} nach ${new Date().getTime()-startTime}ms`))
            res.on('close', () => console.debug(`[API] res close: ${slug} nach ${new Date().getTime()-startTime}ms | headersSent=${res.headersSent}`))

            try {
                const api = await getApi({slug, db})
                console.debug(`[API] getApi done: ${slug} -> ${api ? 'found' : 'NOT FOUND'} (${new Date().getTime()-startTime}ms)`)

                if (!api) {
                    console.debug(`LunuC API ${req.method} ${req.path} --> 404 not found`);
                    res.writeHead(404, {'content-type': 'application/json'})
                    res.end(JSON.stringify({status: 'notfound', message: `Api for '${slug}' not found`}))
                } else {

                    req.apiAccess = {}
                    if (api.accessLog) {
                        enableAccessLog({db, req, res, api, slug, startTime})
                    }

                    if(api.workerThread && isTemporarilyBlocked({requestTimeInMs: 5000, requestPerTime: 10,requestBlockForInMs:30000, key:'apiScript-' + api._id})){
                        console.warn(`[API] BLOCKED (rate limit): ${slug}`)
                        res.writeHead(503, {'content-type': 'application/json'})
                        res.end(`{"status":"Service Unavailable","message":"Too many requests. Please try again later."}`)
                        return
                    }

                    if(api.basicAuth) {
                        req.apiAccess.auth = 'basic'
                        if (!await checkBasicAuth(req, res, {id: api._id, login: api.baUser, password: api.baPassword})) {
                            console.debug(`[API] basicAuth rejected: ${slug}`)
                            return
                        }
                        req.apiAccess.basicAuthUser = api.baUser
                    }

                    if(api?.apiToken?.length>0){
                        const authHeader = req.headers['authorization'];
                        const token = authHeader && authHeader.split(' ')[1];

                        if (!token) {
                            console.debug(`[API] token missing: ${slug}`)
                            return res.status(401).json({ error: 'API Bearer Token missing' });
                        }

                        req.apiAccess.auth = 'token'
                        const result = await findApiToken(db, api, token)

                        if (!result) {
                            if(api.apiTokenFallback) {
                                // decodeToken always sets "auth" (also for an invalid token) - a valid
                                // login token has an id. The user must still be valid as well.
                                const context = await validateContextUser(db, decodeToken((token.indexOf('JWT')<0?'JWT ':'') + token))
                                if(context.id){
                                    req.apiAccess.auth = 'tokenFallback'
                                    req.context = {...req.context,...context}
                                }else{
                                    console.log(`[API] token fallback invalid: ${slug}`)
                                    return res.status(401).json({error: 'API Bearer Token (fallback) is invalid or expired'});
                                }
                            }else{
                                console.log(`[API] token invalid: ${slug}`)
                                return res.status(401).json({error: 'API Bearer Token is invalid or expired'});
                            }
                        }else{
                            // the matched token (without the secret) is available to the script as this.req.apiToken,
                            // e.g. to restrict what it may do with token.scopes
                            // scopes is copied: the token comes from the cache, a script must not change it for the following requests
                            req.apiToken = {_id: result._id, name: result.name, scopes: result.scopes ? structuredClone(result.scopes) : null}
                            req.apiAccess.token = {_id: result._id, name: result.name}
                            trackUsage('ApiToken', result._id, startTime)

                            const scopes = result.scopes && result.scopes.constructor === Object ? result.scopes : null
                            if (scopes && scopes.rateLimit && isTemporarilyBlocked({
                                requestTimeInMs: (scopes.rateLimit.perSeconds || 60) * 1000,
                                requestPerTime: scopes.rateLimit.requests || 60,
                                requestBlockForInMs: (scopes.rateLimit.blockSeconds || scopes.rateLimit.perSeconds || 60) * 1000,
                                key: 'apiToken-' + result._id})) {
                                console.warn(`[API] BLOCKED (token rate limit): ${slug} | token=${result.name}`)
                                enableAccessLog({db, req, res, api, slug, startTime})
                                res.set('Retry-After', String(scopes.rateLimit.blockSeconds || scopes.rateLimit.perSeconds || 60))
                                return res.status(429).json({error: 'Too many requests. Please try again later.'})
                            }
                            if (scopes && scopes.accessLog) {
                                enableAccessLog({db, req, res, api, slug, startTime})
                            }

                            if(result.userContext !== null && result.userContext !== undefined){
                                const user = await Util.userById(db, result.userContext)
                                if(user) {
                                    req.context = {...req.context, junior: user.junior, domain:user.domain, group: user.group,
                                        role: user.role, username: user.username, id: user._id.toString()}
                                }
                            }
                        }
                    }

                    trackUsage('Api', api._id, startTime)

                    console.debug(`[API] runApiScript start: ${slug} (${new Date().getTime()-startTime}ms)`)
                    const result = await runApiScript({api, slug, db, req, res, startTime})
                    console.debug(`[API] runApiScript done: ${slug} (${new Date().getTime()-startTime}ms) | error=${!!result.error} | ignore=${!!(result.responseStatus?.ignore)} headersSent=${res.headersSent}`)

                    if (!result.error && result.responseStatus && result.responseStatus.ignore) {
                        // The script answers itself - but an exception it throws must not leave
                        // the request hanging without a response or a log line.
                        Promise.resolve(result.data).then(data => {
                            if (data && data._error) {
                                console.error(`[API] SCRIPT ERROR (responseStatus.ignore): ${slug}`, data._error)
                                Hook.call('ExtensionApiError', {db, req, error: data._error, slug})
                                if (!res.headersSent) {
                                    res.writeHead(500, {'content-type': 'application/json'})
                                    res.end(JSON.stringify({status: 'error', message: data._error.message}))
                                } else if (!res.writableEnded) {
                                    res.end()
                                }
                            }
                        }).catch(e => console.error(`[API] SCRIPT ERROR (responseStatus.ignore): ${slug}`, e))
                    } else if (result.error) {
                        console.error(`[API] SCRIPT ERROR: ${slug}`, result.error)
                        Hook.call('ExtensionApiError', {db, req, error: result.error, slug})

                        if (!res.headersSent) {
                            res.writeHead(500, {'content-type': 'application/json'})
                            res.end(JSON.stringify({status: 'error', message: result.error.message}))
                        } else {
                            console.error(`[API] cannot send 500, headers already sent: ${slug}`)
                            if (!res.writableEnded) res.end()
                        }
                    } else {
                        const data = await result.data

                        if (data && data._error) {
                            console.error(`[API] DATA ERROR: ${slug}`, data._error)
                            Hook.call('ExtensionApiError', {db, req, error: data._error, slug})
                            if (!res.headersSent) {
                                res.writeHead(500, {'content-type': 'application/json'})
                                res.end(JSON.stringify({status: 'error', message: data._error.message}))
                            }
                        } else {
                            if (!res.headersSent) {
                                res.writeHead(res.responseCode || 200, {'content-type': api.mimeType || 'application/json'})
                            }
                            if(!res.writableEnded) {
                                res.end((isString(data) ? data : JSON.stringify(data)))
                            }
                        }
                    }
                }
            }catch (e){
                console.error(`[API] CAUGHT EXCEPTION: ${slug} | headersSent=${res.headersSent} | ended=${res.writableEnded}`)
                console.error(e.stack || e)

                if (!res.headersSent && !res.writableEnded) {
                    res.writeHead(500, {'content-type': 'application/json'})
                    res.end(JSON.stringify({status: 'error', message: e.message || 'internal error'}))
                } else if (!res.writableEnded) {
                    res.end()
                }
            }

        })
    })

})


// Hook when an Api is created, changed, cloned or deleted (also drops cached "not found" entries) -
// also in a version of the data (staging, the caches of all versions are cleared) and when a version is applied
const clearApiCaches = () => {
    apiGeneration++
    compiledScripts.clear()
    // one call: each clearStartWith walks through the whole cache
    Cache.clearStartWith([CACHE_PREFIX, AUTH_CACHE_PREFIX, TOKEN_CACHE_PREFIX])
}
Hook.on(['typeCreated_Api', 'typeUpdated_Api', 'typeCloned_Api', 'typeDeleted_Api'], clearApiCaches)
Hook.on(['dataVersionApplied', 'dataVersionReset'], ({applied, removed}) => {
    if ((applied || removed).some(entry => entry.collection === 'Api')) {
        clearApiCaches()
    }
})

// Hook when an ApiToken is changed: e.g. a revoked or expired token is invalid immediately
Hook.on(['typeUpdated_ApiToken', 'typeCloned_ApiToken', 'typeDeleted_ApiToken'], () => {
    Cache.clearStartWith(TOKEN_CACHE_PREFIX)
})

// for cronjobs and other server code: call an api script in-process (see callApi above)
export {callApi}
