// server/index.mjs
import httpx from './httpx.mjs'
import http from 'http'
import url from 'url'
import path from 'path'
import net from 'net'
import fs from 'fs'
import crypto from 'crypto'
import '../gensrc/extensions-root-server.mjs'
import MimeType from '../util/mime.mjs'
import {getHostFromHeaders} from '../util/host.mjs'
import {replacePlaceholders} from '../util/placeholders.mjs'
import {ensureDirectoryExistence} from '../util/fileUtil.mjs'
import {getBestMatchingHostRule, getHostRules, getRootCertContext, resetHostRules, isPrivateVersionHost, publicLinkVersion} from '../util/hostrules.mjs'
import {contextByRequest} from '../api/util/sessionContext.mjs'
import {isPublicHttpUrl} from '../util/networkGuard.mjs'
import {isValidAdminRequest} from './util/adminRequest.mjs'
import {isLetsEncryptAgent, parseUserAgent} from '../util/userAgent.mjs'
import {hasSsrFallbackCookie, isAdminPath, needsInsecureHttp} from '../util/browserSupport.mjs'
import {TRACK_IP_HEADER, WEB_PARSER_HEADER} from '../api/constants/index.mjs'
import {parseCookies} from '../api/util/parseCookies.mjs'
import {isValidVersion} from '../api/util/versionOverlay.mjs'
import {isTemporarilyBlocked} from './util/requestBlocker.mjs'
import {parseWebsite} from './util/web2html.mjs'
import {proxyToApiServer, proxyWsToApiServer} from './util/apiProxy.mjs'
import {verifyTokenAndResponse} from './util/tokenLink.mjs'
import {sendChromeExtensionZip} from './util/chromeExtension.mjs'
import {isCliRequest, sendCli} from './util/cliDownload.mjs'
import {CHROME_EXTENSION_ZIP_URL} from '../util/chromeExtension.mjs'
//import heapdump from 'heapdump'
import {clientAddress, isFromTrustedProxy} from '../util/host.mjs'
import Cache from '../util/cache.mjs'
import {decodeURIComponentSafe, regexRedirectUrl, doScreenCapture, removeOtherScreenshotVariants, createCanonicalSsrQuery} from './util/index.mjs'
import {createSimpleEtag} from './util/etag.mjs'
import {sendManifestWithDefaults} from './util/manifest.mjs'
import {getDynamicConfig} from '../util/config.mjs'
import {
    resolveUploadedFile,
    parseAndSendFile,
    sendError,
    sendFile,
    sendFileFromDir, statSafe,
    UPLOAD_CACHE_CONTROL,
    publicUploadPath
} from './util/file.mjs'
import {actAsReverseProxy, isUrlValidForPorxing} from './util/reverseProxy.mjs'
import {doTrackingEvent, flushTracking} from './util/tracking.mjs'

// prerendered html (and its cache file) always contains https urls of the own host - for
// browsers that are served over http (no tls 1.2) they are rewritten
const httpsUrlsToHttp = (html, host) => html.split(`https://${host}`).join(`http://${host}`)

// pathname as chrome requests the url in the prerendering (encoding normalized like the browser does)
const renderedPath = (url) => {
    try {
        return new URL(url).pathname
    } catch (e) {
        return undefined
    }
}
import {getGatewayIp, getKnownGatewayIp} from '../util/gatewayIp.mjs'
import {isKeyRateLimited, isRateLimited} from './util/rateLimiter.mjs'
import {applyRequestRules} from './util/requestRules.mjs'
import {getRegexCached} from './util/regexCache.mjs'
import {
    ACME_CHALLENGE_PREFIX,
    initAsnBlocker,
    checkGeoPolicy,
    getAsnStats,
    resetAsnStats,
    getCountryStats,
    resetCountryStats
} from './util/asnBlocker.mjs'
import {handleChallengeConfirm, renderChallengePage} from './util/botChallenge.mjs'
import {startEventLoopWatchdog, trackRequestForWatchdog} from '../util/eventLoopWatchdog.mjs'

// diagnostic only: logs event loop stalls with the requests in flight
startEventLoopWatchdog('server')

const config = getDynamicConfig()

const {UPLOAD_DIR, UPLOAD_URL, BACKUP_DIR, BACKUP_URL, API_PREFIX, WEBROOT_ABSPATH} = config
const ROOT_DIR = path.resolve(), SERVER_DIR = path.join(ROOT_DIR, './server')
const ABS_UPLOAD_DIR = path.join(ROOT_DIR, UPLOAD_DIR)
const API_PREFIXES = API_PREFIX ? (Array.isArray(API_PREFIX) ? API_PREFIX : [API_PREFIX]) : []


// Use Httpx
const USE_HTTPX = process.env.LUNUC_HTTPX === 'false' ? false : true

// Port to listen to
const PORT = (process.env.PORT || process.env.LUNUC_PORT || 8080)

// Build dir
const BUILD_DIR = path.join(ROOT_DIR, './build')
const STATIC_DIR = path.join(ROOT_DIR, './' + config.STATIC_DIR)
// files shipped with the repo (third-party libs like pdf.js) - unlike STATIC_DIR, which is generated from the db
const ASSETS_DIR = path.join(ROOT_DIR, './assets')
const STATIC_TEMPLATE_DIR = path.join(ROOT_DIR, './' + config.STATIC_TEMPLATE_DIR)

const DEFAULT_CERT_DIR = process.env.LUNUC_CERT_DIR || SERVER_DIR

// Content-Security-Policy - phase 1: report only (the browser blocks nothing, it only
// reports violations to CSP_REPORT_URL). {nonce} is replaced per request, parseAndSendFile
// adds the nonce to the inline scripts of the index template. 'strict-dynamic' lets scripts
// loaded by a nonced script load further scripts; 'unsafe-inline' https: are only a fallback
// for browsers without CSP3 (ignored as soon as a nonce is present).
// Override/disable per host with hostrule.headers.common['Content-Security-Policy-Report-Only']
// (null = off) or switch to enforcing with 'Content-Security-Policy' (same {nonce} placeholder)
const CSP_REPORT_URL = '/__csp-report'
const CSP_HEADER_NAMES = ['Content-Security-Policy', 'Content-Security-Policy-Report-Only']
// 'self' is ignored by CSP3 browsers ('strict-dynamic'), but lets browsers that only know CSP1/2
// (no nonce) load the own bundle - also over http (legacy browsers without tls 1.2)
const DEFAULT_CSP_REPORT_ONLY = "script-src 'nonce-{nonce}' 'strict-dynamic' 'unsafe-eval' 'self' 'unsafe-inline' https:; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; report-uri " + CSP_REPORT_URL

// replaces {nonce} in the csp headers and removes csp headers set to null/'' by a hostrule
const applyCspNonce = (headers) => {
    let nonce
    for (const name of CSP_HEADER_NAMES) {
        const value = headers[name]
        if (!value) {
            delete headers[name]
        } else if (value.indexOf('{nonce}') >= 0) {
            if (!nonce) {
                nonce = crypto.randomBytes(16).toString('base64')
            }
            headers[name] = value.replace(/\{nonce\}/g, nonce)
        }
    }
    return nonce
}

// csp violation reports: logged once per host/directive/blocked-uri and hour, so a page with
// many violations doesn't flood the log. Body is capped, nothing is stored
const CSP_REPORT_MAX_BYTES = 16 * 1024
// per ip - a page load sends a few reports at most, more is abuse (log flooding)
const CSP_REPORT_LIMIT = 30, CSP_REPORT_WINDOW_MS = 60 * 1000
// key host|directive|blocked -> {host, directive, blocked, page, source, sample, count, first, last, logged}
// in memory of the web server process (lost on restart), see GET /__csp-report
const cspReportSeen = new Map()
const CSP_STATS_MAX_ENTRIES = 5000

// GET /__csp-report (admins only): collected violations as json, most frequent first
const sendCspReportStats = async (req, res) => {
    if (!await isValidAdminRequest(req)) {
        sendError(res, 403)
        return
    }
    const entries = [...cspReportSeen.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 500)
        .map(({logged, ...e}) => ({...e, first: new Date(e.first).toISOString(), last: new Date(e.last).toISOString()}))
    res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'})
    res.end(JSON.stringify({total: cspReportSeen.size, since: cspStatsSince, entries}, null, 2))
}
let cspStatsSince = new Date().toISOString()

const handleCspReport = async (req, res, host, remoteAddress) => {
    if (req.method === 'GET') {
        await sendCspReportStats(req, res)
        return
    }
    if (req.method !== 'POST') {
        sendError(res, 405)
        return
    }
    if (isKeyRateLimited('csp\n' + remoteAddress, CSP_REPORT_LIMIT, CSP_REPORT_WINDOW_MS)) {
        // body is not read - the connection is answered right away
        res.writeHead(429, {'Retry-After': '60'})
        res.end()
        return
    }
    let body = '', tooLarge = false
    req.setEncoding('utf8')
    req.on('data', chunk => {
        if (tooLarge) return
        body += chunk
        if (body.length > CSP_REPORT_MAX_BYTES) {
            tooLarge = true
        }
    })
    req.on('end', () => {
        res.writeHead(204)
        res.end()
        if (tooLarge) return
        try {
            const json = JSON.parse(body)
            const reports = Array.isArray(json) ? json.map(r => r.body || r) : [json['csp-report'] || json]
            const now = Date.now()
            if (cspReportSeen.size > CSP_STATS_MAX_ENTRIES) {
                cspReportSeen.clear()
                cspStatsSince = new Date().toISOString()
            }
            for (const r of reports) {
                const directive = String(r['effective-directive'] || r.effectiveDirective || r['violated-directive'] || '').substring(0, 100),
                    blocked = String(r['blocked-uri'] || r.blockedURL || '').substring(0, 300),
                    page = String(r['document-uri'] || r.documentURL || '').substring(0, 300),
                    sourceFile = r['source-file'] || r.sourceFile,
                    source = sourceFile ? String(sourceFile).substring(0, 300) + ':' + (r['line-number'] || r.lineNumber || '') : '',
                    sample = String(r['script-sample'] || r.sample || '').substring(0, 80),
                    key = host + '|' + directive + '|' + blocked
                let entry = cspReportSeen.get(key)
                if (!entry) {
                    entry = {host, directive, blocked, page, source, sample, count: 0, first: now, last: now, logged: 0}
                    cspReportSeen.set(key, entry)
                }
                entry.count++
                entry.last = now
                entry.page = page
                // log each key at most once per hour
                if (entry.logged + 3600000 > now) continue
                entry.logged = now
                console.warn(`[csp] ${host} ${directive} blocked=${blocked} page=${page}` +
                    (source ? ` source=${source}` : '') +
                    (sample ? ` sample=${JSON.stringify(sample)}` : ''))
            }
        } catch (e) {
            // invalid report - ignore
        }
    })
}

const CACHED_FILES_VALIDATION_TIME = 86400000 * 7 // 7 days (a day in miliseconds = 86400000), same as MAX_AGE_DAYS of the cronjob "System: Cleanup cached Browser SSR Files"

// Request timeout. Was 0 (disabled) which allows slowloris-style clients to
// hold connections open forever after the first byte. Streaming/uploads that
// legitimately take longer go through the API proxy / dedicated paths.
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000 // 5 min

// Base url of this server instance (used for SSR fetches and host replacement)
const BASE_URL = `http://localhost:${PORT}`
const BASE_URL_REGEX = new RegExp(BASE_URL, 'g')

const options = {
    allowHTTP1: true,
    SNICallback: (domain, cb) => {
        const {hostrule} = getBestMatchingHostRule(domain)

        if (hostrule && hostrule.certContext) {
            cb(null, hostrule.certContext)
        } else {
            cb(null, getRootCertContext())
        }
    }
}

// Startup code: sync fs calls are intentional here - the config must be
// fully loaded before the server starts listening, and nothing else is
// running yet that could be blocked.
if (fs.existsSync(path.join(DEFAULT_CERT_DIR, './chain.pem'))) {
    // Certificate authority
    options.ca = fs.readFileSync(path.join(DEFAULT_CERT_DIR, './chain.pem'))
    const hostrules = getHostRules(true)
    if (hostrules.general && !hostrules.general.certDir) {
        hostrules.general.certDir = path.join(DEFAULT_CERT_DIR, './chain.pem')
    }
}

process.on('uncaughtException', (error) => {
    console.log(error)
    console.error(error.stack);
    console.log("Node NOT Exiting...");
})


/* ------------------------------------------------------------------ */
/* Security: path traversal protection                                 */
/* ------------------------------------------------------------------ */

/**
 * Resolves urlParts inside baseDir and returns the absolute path,
 * or null if the resolved path escapes baseDir (path traversal).
 * urlPathname is URI-decoded upstream, so sequences like %2e%2e%2f
 * arrive here as "../" and MUST NOT be allowed to leave baseDir.
 */
const safeJoin = (baseDir, ...urlParts) => {
    const resolved = path.resolve(baseDir, '.' + path.sep + path.join(...urlParts))
    if (resolved === baseDir || resolved.startsWith(baseDir + path.sep)) {
        return resolved
    }
    return null
}



/* ------------------------------------------------------------------ */
/* Performance: template dir file index (avoids existsSync per request) */
/* ------------------------------------------------------------------ */

// Set of url pathnames ('/robots.txt', '/sub/file.xml', ...) that exist in
// the template dir. Refreshed via fs.watch, so the hot path is a pure
// in-memory lookup instead of a blocking syscall on every request.
let templateFiles = new Set()

const scanTemplateDir = async () => {
    const files = new Set()
    try {
        const entries = await fs.promises.readdir(STATIC_TEMPLATE_DIR, {recursive: true, withFileTypes: true})
        for (const entry of entries) {
            if (entry.isFile()) {
                // parentPath is the modern name, path the older one (Node < 20.12)
                const parent = entry.parentPath || entry.path || STATIC_TEMPLATE_DIR
                const abs = path.join(parent, entry.name)
                const rel = '/' + path.relative(STATIC_TEMPLATE_DIR, abs).split(path.sep).join('/')
                files.add(rel)
            }
        }
    } catch (e) {
        // dir may not exist - that's fine, set stays empty
    }
    templateFiles = files
}

// top-level await is fine in ESM - the index must be complete before serving
await scanTemplateDir()
try {
    fs.watch(STATIC_TEMPLATE_DIR, {recursive: true}, () => {
        // debounce bursts of change events
        clearTimeout(scanTemplateDir._t)
        scanTemplateDir._t = setTimeout(scanTemplateDir, 200)
    })
} catch (e) {
    console.warn('index: cannot watch template dir', e.message)
}

await initAsnBlocker()


/* ------------------------------------------------------------------ */
/* Performance: static path resolution cache                            */
/* ------------------------------------------------------------------ */

// Caches which directory a static url resolves to, so subsequent requests
// skip the sequential stat attempts across hostrule.paths / STATIC_DIR / ASSETS_DIR /
// WEBROOT / BUILD_DIR. Value: resolved absolute path, or false = known miss.
// cacheControl: policy of the dir the path was found in (undefined = default of sendFileFromDir)
const PATH_CACHE_TTL_MS = 60000
const PATH_CACHE_MAX_ENTRIES = 5000
const pathResolveCache = new Map()

// dirs checked after hostrule.paths (fixed - built once instead of per request)
const STATIC_FILE_DIRS = [STATIC_DIR, ASSETS_DIR, WEBROOT_ABSPATH, BUILD_DIR]
// hostrule files (hostrule.paths, fileMapping) can be replaced under the same url (e.g. favicon via
// system/hostrules) -> same policy as a replaced upload: short max-age + stale-while-revalidate.
// Before: 1 year cache -> a replaced favicon never reached the clients (iOS home screen icon)
const HOSTRULE_FILE_CACHE_CONTROL = UPLOAD_CACHE_CONTROL
// static/, assets/, webroot and build files without a version can be replaced under the same url
// too -> same short policy. Before: 1 year -> a changed file only reached the clients after renaming
const STATIC_FILE_CACHE_CONTROL = UPLOAD_CACHE_CONTROL

// Cache-Control of a static file. dirCacheControl: policy of the dir it was found in (hostrule
// paths), undefined for the other dirs. Not part of the path cache key, since it depends on the query
const staticFileCacheControl = (dirCacheControl, urlPathname, parsedUrl) => {
    if (urlPathname === '/serviceworker.js') {
        // always revalidate, so a new worker is found right away
        return 'no-cache'
    }
    if (dirCacheControl) {
        return dirCacheControl
    }
    if ((parsedUrl && parsedUrl.query && parsedUrl.query.v) || /\.[0-9a-f]{8}\.bundle\.js$/.test(urlPathname)) {
        // versioned / content-hashed: never changes under this url -> long default of sendFileFromDir
        return undefined
    }
    return STATIC_FILE_CACHE_CONTROL
}

const pathCacheGet = (key) => {
    const entry = pathResolveCache.get(key)
    if (entry && entry.expires > Date.now()) {
        return entry
    }
    pathResolveCache.delete(key)
    return undefined
}

const pathCacheSet = (key, value, cacheControl) => {
    // primitive size cap - drop oldest entry when full
    if (pathResolveCache.size >= PATH_CACHE_MAX_ENTRIES) {
        pathResolveCache.delete(pathResolveCache.keys().next().value)
    }
    pathResolveCache.set(key, {value, cacheControl, expires: Date.now() + PATH_CACHE_TTL_MS})
}


/* ------------------------------------------------------------------ */
/* SSR: render concurrency limit, deduplication + atomic writes         */
/* ------------------------------------------------------------------ */

// In-flight render deduplication: prevents a cache stampede when multiple
// requests hit the same expired/missing cache entry simultaneously. All
// concurrent requests for the same url share a single parseWebsite call.
const pendingRenders = new Map()

// Global Puppeteer concurrency limit. renderOnce deduplicates IDENTICAL
// urls, this semaphore caps how many DIFFERENT urls render at the same
// time. Everything above RENDER_MAX_CONCURRENT waits in a bounded queue,
// everything above the queue limit is rejected immediately with an
// overloaded result - the server stays responsive no matter how many
// distinct urls come in.
// LUNUC_SSR_CONCURRENCY is also read by web2html.mjs (its page-leak
// threshold is derived from it) - one env var, two consumers, same default.
const RENDER_MAX_CONCURRENT = parseInt(process.env.LUNUC_SSR_CONCURRENCY) || 5
const RENDER_MAX_QUEUE = parseInt(process.env.LUNUC_SSR_QUEUE) || 20

let activeRenders = 0
const renderQueue = []

const acquireRenderSlot = () => {
    if (activeRenders < RENDER_MAX_CONCURRENT) {
        activeRenders++
        return Promise.resolve(true)
    }
    if (renderQueue.length >= RENDER_MAX_QUEUE) {
        return Promise.resolve(false) // overloaded - caller sends 503
    }
    return new Promise(resolve => renderQueue.push(resolve))
}

const releaseRenderSlot = () => {
    const next = renderQueue.shift()
    if (next) {
        next(true) // hand the slot over, activeRenders stays constant
    } else {
        activeRenders--
    }
}

const renderOnce = (cacheKey, renderFn) => {
    if (pendingRenders.has(cacheKey)) {
        // same url is already being rendered -> reuse that promise
        return pendingRenders.get(cacheKey)
    }
    const promise = (async () => {
        const gotSlot = await acquireRenderSlot()
        if (!gotSlot) {
            return {statusCode: 503, html: '', overloaded: true}
        }
        try {
            return await renderFn()
        } finally {
            releaseRenderSlot()
        }
    })().finally(() => pendingRenders.delete(cacheKey))
    pendingRenders.set(cacheKey, promise)
    return promise
}

// Atomic cache write: write to a tmp file first, then rename. rename is
// atomic on the same filesystem, so a concurrent request can never read
// a half-written html file.
const writeCacheFileAtomic = (cacheFileName, html) => {
    const tmpFile = `${cacheFileName}.tmp-${process.pid}-${Date.now()}`
    fs.writeFile(tmpFile, html, (err) => {
        if (err) {
            console.error('Error writing cache tmp file ' + tmpFile, err)
            // e.g. ENOSPC: don't leave the partly written file behind
            fs.unlink(tmpFile, () => {})
            return
        }
        fs.rename(tmpFile, cacheFileName, (renameErr) => {
            if (renameErr) {
                console.error('Error renaming cache file ' + cacheFileName, renameErr)
                // cleanup orphaned tmp file
                fs.unlink(tmpFile, () => {})
            }
        })
    })
}

/*
 ?lunucVersion=staging in the url of a page (link "Link kopieren" of the version badge): sets the cookie
 lunucVersion already for this load (before the html is rendered) and goes to the url without the parameter.
 Without login it goes to the login first - a version is only shown to logins with view_staging
 (api/util/requestVersion.mjs), the cookie survives the login - unless the host shows this version to
 everybody (hostrule {version, versionPublic: true}) or lets everybody open it with a link (hostrule
 {stagingPublic: true}, util/hostrules.mjs publicLinkVersion). ?lunucVersion=live removes the cookie.
 client/util/dataVersion.mjs (applyVersionFromUrl) does the same for urls inside the app.
 */
const sendVersionFromUrl = ({req, res, parsedUrl, urlPathname, hostrule}) => {
    const value = String(parsedUrl.query.lunucVersion)
    const live = value === '' || value === 'live' || value === 'default'
    if (!live && !isValidVersion(value)) return false

    const params = new URLSearchParams(parsedUrl.search || '')
    params.delete('lunucVersion')
    const query = params.toString()
    // raw path of the request, never //host (open redirect)
    const target = '/' + String(parsedUrl.pathname || '').replace(/^\/+/, '') + (query ? '?' + query : '')
    const secure = req.isHttps ? '; Secure' : ''
    const publicVersion = (hostrule.versionPublic === true && hostrule.version === value) || publicLinkVersion(hostrule) === value
    const needsLogin = !live && !publicVersion && !parseCookies(req).auth && !urlPathname.startsWith(config.ADMIN_BASE_URL)

    res.writeHead(302, {
        Location: needsLogin ? config.ADMIN_BASE_URL + '/login?forward=' + encodeURIComponent(target) : target,
        'Set-Cookie': live ? `lunucVersion=; Path=/; Max-Age=0; SameSite=Lax${secure}` :
            `lunucVersion=${value}; Path=/; Max-Age=2592000; SameSite=Lax${secure}`,
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow'
    })
    res.end()
    return true
}

// A browser that should be able to run the client bundle asked for the server side rendered page: the
// bundle probably fails at the start (broken build) and visitors only see the page without javascript.
// At most one warning per minute, every page view of these browsers ends up here
let lastSsrFallbackWarning = 0
const warnSsrFallback = (req, agent) => {
    const now = Date.now()
    if (now - lastSsrFallbackWarning > 60000) {
        lastSsrFallbackWarning = now
        console.warn(`SSR fallback: client bundle did not start in a supported browser - broken build? http${req.isHttps ? 's' : ''}://${req.headers.host}${req.url} - ${agent}`)
    }
}

const sendIndexFile = async ({req, res, urlPathname, remoteAddress, hostrule, host, parsedUrl, geoResult}) => {

    const agent = req.headers['user-agent']

    if (!agent) {
        console.warn('Server: User-Agent missing for ' + urlPathname)
        res.writeHead(404)
        res.end()
        return
    }

    const headers = {
        // no-cache: a new deploy is visible with the next load (before: max-age=60 -> up to a minute
        // the old html with the old bundle). The html has no ETag (it contains a new clientId per
        // request), so it is rendered again on every full load. Can be overridden by hostrule.headers
        'Cache-Control': 'no-cache',
        'Content-Type': MimeType.detectByExtension('html') + '; charset=utf-8',
        'X-Frame-Options': 'SAMEORIGIN',
        'X-Content-Type-Options': 'nosniff',
        'Strict-Transport-Security': 'max-age=31536000',
        'Content-Security-Policy-Report-Only': DEFAULT_CSP_REPORT_ONLY,
        /*'Content-Security-Policy': "default-src 'self';" +
            "font-src 'self' fonts.gstatic.com;" +
            "img-src 'self' data: en.gravatar.com;" +
            "script-src 'self' 'unsafe-inline' 'unsafe-eval';" +
            "style-src 'self' 'unsafe-inline' fonts.googleapis.com",*/
        ...hostrule.headers.common,
        ...hostrule.headers[urlPathname]
    }
    const cspNonce = applyCspNonce(headers)

    if (parsedUrl.query.lunucVersion !== undefined && sendVersionFromUrl({req, res, parsedUrl, urlPathname, hostrule})) {
        return
    }

    if (isPrivateVersionHost(hostrule)) {
        // host of a version of the data (staging): never indexed, only for logged in users - the admin
        // (login) stays reachable. Without login the api would show live anyway (api/util/requestVersion.mjs)
        headers['X-Robots-Tag'] = 'noindex, nofollow'
        if (!parseCookies(req).auth && !urlPathname.startsWith(config.ADMIN_BASE_URL)) {
            res.writeHead(302, {
                Location: config.ADMIN_BASE_URL + '/login?forward=' + encodeURIComponent(req.url),
                'Cache-Control': 'no-store',
                'X-Robots-Tag': 'noindex, nofollow'
            })
            res.end()
            return
        }
    }


    const statusCode = (hostrule.statusCode && hostrule.statusCode[urlPathname] ? hostrule.statusCode[urlPathname] : 200)

    const userAgentData = parseUserAgent(agent, {botRegex: hostrule.botRegex, noJsRenderingBotRegex: hostrule.noJsRenderingBotRegex})
    let {isBot, noJsRendering} = userAgentData

    if(geoResult.isCrawler && !isBot){
        isBot = true
    }

    // the browser couldn't run the client bundle and asked for the server side rendered page
    // (inline script of index.html / index.min.html, see util/browserSupport.mjs).
    // Never for the prerendering itself - it would render itself again. Never for the admin: it is of no
    // use without javascript (browsers known to be too old have noJsRendering already)
    if (!noJsRendering && !req.headers[WEB_PARSER_HEADER] && hasSsrFallbackCookie(req) && !isAdminPath(urlPathname, config.ADMIN_BASE_URL)) {
        noJsRendering = true
        warnSsrFallback(req, agent)
    }

    if (noJsRendering || parsedUrl.query.__ssr === '1') {

        // browsers without tls 1.2 stay on http (see hasHttpsWwwRedirect), the prerendered html
        // contains https urls of the own host which they can't open
        const downgradeToHttp = !req.isHttps && needsInsecureHttp(userAgentData)

        if (req.headers.accept && req.headers.accept.indexOf('text/html') < 0 && req.headers.accept.indexOf('*/*') < 0) {
            console.log('headers not valid', req.headers.accept)
            res.writeHead(404)
            res.end()
            return
        }

        const queryString = createCanonicalSsrQuery(parsedUrl.query, hostrule)

        if (queryString === null) {
            // query too large for ssr - serve the js shell instead of
            // rendering. Real browsers handle it, scrapers get nothing costly.
            console.log(`ssr skipped (query limits) ${urlPathname} ${remoteAddress}`)
            let indexfile
            if (hostrule.fileMapping && hostrule.fileMapping['/index.html']) {
                indexfile = path.join(hostrule._basedir, hostrule.fileMapping['/index.html'])
            } else {
                indexfile = path.join(BUILD_DIR, '/index.min.html')
            }
            await parseAndSendFile(req, res, {filename: indexfile, headers, statusCode, parsedUrl, host, remoteAddress, hostrule, isBot, cspNonce})
            return
        }

        const urlToFetch = BASE_URL + urlPathname + queryString
        const cacheFileDir = path.join(SERVER_DIR, 'cache', host.replace(/\W/g, ''))

        // filename is the hash alone: uniqueness and filesystem length
        // limits solved in one. 16 hex chars = 64 bits - collision-safe at
        // any realistic cache size (8 chars/32 bits would reach birthday-
        // collision territory at ~65k urls). To map a hash back to its url,
        // grep the hash in the logs (every cache log line contains it).
        const urlHash = crypto.createHash('md5').update(urlPathname + queryString).digest('hex').substring(0, 16)

        const cacheFileName = `${cacheFileDir}/${urlHash}.html`

        const cookies = parseCookies(req)
        // a login or a version of the data (staging, cookie lunucVersion) renders other content than the url
        // shows to everybody: never from / into the shared caches of the url and never shared with a concurrent
        // render of it (renderOnce) - otherwise e.g. a staging page would be sent to the bots
        // Without login only the public link version counts (the api shows live for any other cookie value),
        // so a made-up lunucVersion cookie can't switch off the cache
        const personalized = !!(cookies.auth || (cookies.lunucVersion && cookies.lunucVersion === publicLinkVersion(hostrule)))
        const renderKey = personalized ? cacheFileName + '#' + crypto.randomUUID() : cacheFileName

        const errorFile = !personalized && Cache.get('ErrorFile' + cacheFileName)
        if (errorFile) {
            console.log(`send from error file cache ${cacheFileName}`)
            res.writeHead(errorFile.statusCode, headers)
            res.write('Error ' + errorFile.statusCode)
            res.end()
            doTrackingEvent(req, errorFile.soft404 ? {event: '404', host, isBot, slug: '404', data: {soft404: true}, path: renderedPath(urlToFetch)} : {event: '404', host, isBot})
            return
        }

        let sentFromCache = false
        if (!personalized && ensureDirectoryExistence(cacheFileDir, true)) {

            // one async stat replaces the previous existsSync + statSync pair -
            // non-blocking and no TOCTOU gap between the two calls
            const cacheStats = await statSafe(cacheFileName)

            if (cacheStats && cacheStats.isFile()) {

                //from cache
                console.log(`send from cache ${cacheFileName}`)

                if (downgradeToHttp) {
                    // rare (only very old browsers) - read and rewrite instead of streaming the file
                    const cachedHtml = await fs.promises.readFile(cacheFileName, 'utf8')
                    res.writeHead(200, headers)
                    res.end(httpsUrlsToHttp(cachedHtml, host))
                } else {
                    await sendFile(req, res, {headers, filename: cacheFileName, fileStat: cacheStats, statusCode: 200})
                }
                sentFromCache = true

                // only update cache if file is old enough
                const now = Date.now(),
                    modeTime = cacheStats.mtime.getTime() + CACHED_FILES_VALIDATION_TIME

                if (modeTime > now) {
                    doTrackingEvent(req, {event: 'visit', host, isBot})
                    console.log(`cache is not updated for ${cacheFileName}`)
                    return
                }

                // stale content was already sent - if a background render for
                // this url is already in flight, don't trigger another one,
                // the running render will refresh the cache
                if (pendingRenders.has(cacheFileName)) {
                    doTrackingEvent(req, {event: 'visit', host, isBot})
                    console.log(`render already in flight for ${cacheFileName}`)
                    return
                }
            }
        }

        // deduplicated render: concurrent requests for the same url share one
        // render; the semaphore caps total concurrency across different urls
        const pageData = await renderOnce(renderKey, () =>
            parseWebsite(urlToFetch, {host, agent, referer: req.headers.referer, isBot, remoteAddress, cookies, allowedExternalHosts: hostrule.ssrAllowedExternalHosts}))

        if (pageData.overloaded) {
            // render capacity exhausted. If stale content was already sent,
            // the client is fine - just don't touch the error cache. Fresh
            // requests get 503 + Retry-After (Googlebot treats that as
            // temporary and retries instead of derating the page). Must run
            // BEFORE the error-cache logic below, otherwise a full queue
            // would cache the url as an error for 6 minutes.
            if (!sentFromCache) {
                res.writeHead(503, {...headers, 'Retry-After': '30'})
                res.end()
            }
            return
        }

        // remove script tags
        pageData.html = pageData.html.replace(/<(script|noscript)(?![^>]*type=["']application\/ld\+json["'])[\s\S]*?<\/\1>/gi, '')

        // replace host (BASE_URL_REGEX is precompiled at module level)
        pageData.html = pageData.html.replace(BASE_URL_REGEX, `https://${host}`)


        if (pageData.soft404) {
            // soft 404 inside the prerendering: there was no request to /404 the api could track
            // path as the prerender requested it (= path of the tracked visit, see track.mjs mergeSoft404Visits)
            doTrackingEvent(req, {event: '404', host, isBot, slug: '404', data: {soft404: true}, path: renderedPath(urlToFetch)})
        }

        if (pageData.statusCode >= 500 || pageData.statusCode === 404) {

            if (sentFromCache) {
                // stale content was already sent and the background re-render
                // failed: touch the stale file so CACHED_FILES_VALIDATION_TIME
                // acts as a backoff instead of retrying the (failing) render
                // on every single request
                const now = new Date()
                fs.utimes(cacheFileName, now, now, (err) => {
                    if (err) {
                        console.warn('could not touch stale cache file ' + cacheFileName, err)
                    }
                })
                console.warn(`background re-render failed (${pageData.statusCode}) for ${cacheFileName} -> keeping stale cache with backoff`)
            } else {
                if (!personalized) {
                    Cache.set('ErrorFile' + cacheFileName, {statusCode: pageData.statusCode, soft404: pageData.soft404}, 360000) // 6 min
                }

                res.writeHead(pageData.statusCode, headers)
                res.write('Error ' + pageData.statusCode)
                res.end()
            }

        } else {

            if (!sentFromCache) {
                res.writeHead(pageData.statusCode, headers)
                res.write(downgradeToHttp ? httpsUrlsToHttp(pageData.html, host) : pageData.html)
                res.end()
            }
            if (!personalized) {
                //console.log(`update cache for ${cacheFileName}`)
                writeCacheFileAtomic(cacheFileName, pageData.html)
            }
        }

    } else {
        let indexfile

        if (hostrule.fileMapping && hostrule.fileMapping['/index.html']) {
            indexfile = path.join(hostrule._basedir, hostrule.fileMapping['/index.html'])
        } else {
            // default index
            indexfile = path.join(BUILD_DIR, '/index.min.html')
        }
        await parseAndSendFile(req, res, {filename: indexfile, headers, statusCode, parsedUrl, host, remoteAddress, hostrule, isBot, cspNonce})
    }
}


// Raw template file content, keyed by absolute path and validated against
// mtime + size of the fresh fs.stat below - saves the readFile per request.
// Placeholder replacement still runs per request (it depends on the request).
const templateContentCache = new Map()

// hostrule: only hostrule.llms (${llms.name} in llms.txt), hostrule.robots and hostrule.languages
// (robots.txt) reach the template, the rest of the hostrule (paths, certs, ...) stays out of the public templates
const sendFileFromTemplateDir = (req, res, urlPathname, headers, parsedUrl, host, hostrule) => {
    //console.log(`load ${urlPathname} from template dir`)

    const templateFile = safeJoin(STATIC_TEMPLATE_DIR, urlPathname)
    if (!templateFile) {
        sendError(res, 404)
        return
    }

    // callback-based fs is already non-blocking - equivalent to fs.promises,
    // just a different notation
    fs.stat(templateFile, (err, stats) => {
        if (err) {
            // never throw inside an async fs callback - it bypasses the
            // request try/catch and leaves the response hanging forever
            sendError(res, 404)
            return
        }

        const sendContent = (data) => {
            const ext = path.extname(urlPathname).split('.')[1]
            let mimeType = MimeType.detectByExtension(ext)
            // templates are read as utf8 and sent as utf8: without charset browsers show broken umlauts (llms.txt)
            if (mimeType.startsWith('text/') && !mimeType.includes('charset=')) {
                mimeType += '; charset=utf-8'
            }

            const content = replacePlaceholders(data, {
                headers: req.headers,
                parsedUrl,
                host,
                config,
                pathname: urlPathname,
                llms: (hostrule && hostrule.llms) || {},
                robots: (hostrule && hostrule.robots) || {},
                // same default as the client (_app_.languages in server/util/file.mjs)
                languages: (hostrule && hostrule.languages) || ['de']
            })
            const etag = createSimpleEtag({content})
            // the etag is SENT quoted below and browsers echo it back exactly
            // like that - compare against the quoted value (the unquoted
            // comparison of the previous version is kept as well)
            const ifNoneMatch = req.headers['if-none-match']
            if (ifNoneMatch === `"${etag}"` || ifNoneMatch === etag) {
                // native http.ServerResponse - res.status() is Express-only
                res.writeHead(304)
                res.end()
                return
            }

            const headerExtra = {
                'Cache-Control': 'public, max-age=604800',
                'Content-Type': mimeType,
                'Last-Modified': stats.mtime.toUTCString(),
                'ETag': `"${etag}"`,
                ...headers
            }
            res.writeHead(200, headerExtra)
            res.write(content)
            res.end()
        }

        const cached = templateContentCache.get(templateFile)
        if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
            sendContent(cached.data)
            return
        }

        fs.readFile(templateFile, 'utf8', (err, data) => {
            if (err) {
                sendError(res, 404)
                return
            }
            templateContentCache.set(templateFile, {mtimeMs: stats.mtimeMs, size: stats.size, data})
            sendContent(data)
        })
    })
}

const hasHttpsWwwRedirect = ({parsedUrl, hostrule, host, req, res, remoteAddress}) => {

    if (host !== 'localhost' && !net.isIP(host)) {

        // force www
        let newhost = host
        if (!newhost.startsWith('www.')
            && (newhost.indexOf('.') === newhost.lastIndexOf('.')) // not for subdomains
            && hostrule.forceWWW) {
            newhost = 'www.' + newhost
        }

        if (!config.DEV_MODE && !req.isHttps && !req.headers['x-forwarded-server'] &&
            process.env.LUNUC_FORCE_HTTPS === 'true' && !(req.headers[TRACK_IP_HEADER] && isFromTrustedProxy(req))) {

            const agent = req.headers['user-agent']

            // don't force redirect for letsencrypt
            if (agent && !isLetsEncryptAgent(agent)) {

                const ua = parseUserAgent(agent), {browser, version} = ua

                if ((hostrule.allowInsecure && hostrule.allowInsecure[parsedUrl.pathname]) ||
                    needsInsecureHttp(ua)) {
                    // for browser that doesn't support tls 1.2 (see util/browserSupport.mjs)
                } else {
                    console.log(`${remoteAddress}: Redirect to https ${newhost} / user-agent: ${agent} / browser=${browser} / version=${version}`)

                    res.writeHead(301, {'Location': 'https://' + newhost + req.url})
                    res.end()
                    return true
                }
            }

        }

        if (newhost != host) {
            const agent = req.headers['user-agent']

            if (!agent || !isLetsEncryptAgent(agent)) {
                console.log(`${remoteAddress}: Redirect to ${newhost} / request url=${req.url}`)
                res.writeHead(301, {'Location': (req.isHttps ? 'https' : 'http') + '://' + newhost + req.url})
                res.end()
                return true
            }
        }
    }
    return false
}



/* ------------------------------------------------------------------ */
/* Performance: merged hostrule cache                                   */
/* ------------------------------------------------------------------ */

// The per-request merge of general + matched hostrule (plus headers) produced
// identical objects for every request of a host. Cached per source hostrule
// object (WeakMap: reloaded hostrules are new objects -> automatic miss).
// The only fields mutated IN PLACE after loading are certDir/certContext
// (util/hostrules.mjs extendHostrulesWithCert) - they are part of the
// validation, so a new/renewed cert immediately produces a fresh merge.
// Downstream code only reads the merged hostrule (headers get spread into new
// objects before being modified), so sharing it between requests is safe.
const mergedHostruleCache = new WeakMap()

// requestRules of the general hostrule apply to every host: a host with its
// own requestRules gets general's rules first, then its own (first terminating
// match wins). "requestRulesInheritGeneral": false in a host hostrule restores
// the plain override. The merged array is created once per cached merge, so
// the compiled rules (WeakMap in requestRules.mjs) stay cached as well.
const mergeRequestRules = (general, source, hostrule) => {
    const generalRules = general.requestRules
    const sourceRules = source.requestRules
    if (source !== general &&
        source.requestRulesInheritGeneral !== false &&
        Array.isArray(generalRules) && generalRules.length > 0 &&
        Array.isArray(sourceRules) && sourceRules !== generalRules) {
        hostrule.requestRules = [...generalRules, ...sourceRules]
    }
}

const mergeHostrule = (general, source) => {
    const hostrule = {...general, ...source}
    mergeRequestRules(general, source, hostrule)
    hostrule.headers = {...general.headers, ...hostrule.headers}
    if (!hostrule.headers.common) {
        hostrule.headers.common = {}
    }
    return hostrule
}

const getMergedHostrule = (general, source) => {
    if (!general || !source || typeof source !== 'object') {
        // uncached, identical to the previous inline code (incl. its errors)
        const hostrule = {...general, ...source}
        hostrule.headers = {...general.headers, ...hostrule.headers}
        if (!hostrule.headers.common) {
            hostrule.headers.common = {}
        }
        return hostrule
    }
    const entry = mergedHostruleCache.get(source)
    if (entry &&
        entry.general === general &&
        entry.generalHeaders === general.headers &&
        entry.certDir === source.certDir &&
        entry.certContext === source.certContext &&
        entry.generalCertDir === general.certDir &&
        entry.generalCertContext === general.certContext) {
        return entry.hostrule
    }
    const hostrule = mergeHostrule(general, source)
    mergedHostruleCache.set(source, {
        general,
        generalHeaders: general.headers,
        certDir: source.certDir,
        certContext: source.certContext,
        generalCertDir: general.certDir,
        generalCertContext: general.certContext,
        hostrule
    })
    return hostrule
}


// Initialize http api
const app = (USE_HTTPX ? httpx : http).createServer(options, async function (req, res) {

    // start mark for the Server-Timing header (diagnostic only)
    req._lunucStartTime = performance.now()
    trackRequestForWatchdog(req, res)

    // Generous timeout instead of 0 (disabled): protects against clients
    // that start a request and never finish sending it. Long-running
    // streaming responses reset the timer with every write.
    req.setTimeout(REQUEST_TIMEOUT_MS)
    req.socket.setTimeout(REQUEST_TIMEOUT_MS)
    req.on('aborted', () => {
        console.log('in createServer request aborted', req.url)
    })
    req.on('error', (err) => {
        console.log('in createServer error', req.url, err)
    })

    try {
        const remoteAddress = clientAddress(req)
        if (isTemporarilyBlocked({key: remoteAddress})) {

            sendError(res, 429)

            return
        }

        const host = getHostFromHeaders(req.headers)
        // let: may be replaced by a requestRules rewrite (see below)
        let parsedUrl = url.parse(req.url, true)

        if (!host) {
            console.log(`no host found in request: ${req.method} ${remoteAddress}`, req.url, req.headers)
            sendError(res, 403)
            return
        }


        req.isHttps = req.socket.encrypted

        // Bot-check confirm route: must be handled BEFORE any geo/asn gate
        // below, otherwise the confirm request itself could get caught by
        // the very check it is meant to satisfy.
        if (parsedUrl.pathname === '/__botcheck/confirm') {
            handleChallengeConfirm(req, res, parsedUrl, remoteAddress, host)
            return
        }

        if (!req.headers[TRACK_IP_HEADER] && parsedUrl.href !== '/graphql' && parsedUrl.pathname !== '/graphql/tracking/beacon') {
            console.log(`${req.method} ${remoteAddress}: ${req.isHttps ? 'https' : 'http'}://${host}${parsedUrl.href} - ${req.headers['user-agent']}`)
        }
        // check with and without www
        const bestHostruleData = getBestMatchingHostRule(host)

        // a certificate can be created before the hostrule exists: let's encrypt may open the challenge files, but
        // nothing else - the user agent can be sent by anybody
        if (!bestHostruleData._exactMatch && net.isIP(host) === 0 && host !== 'localhost' &&
            !(isLetsEncryptAgent(req.headers['user-agent']) && parsedUrl.pathname?.startsWith(ACME_CHALLENGE_PREFIX))) {
            console.log(`no hostrule found for ${host}`)
            sendError(res, 404)
            return
        }

        // Merge general headers into hostrule headers ONCE and EARLY, so both
        // sendIndexFile and the static file paths below see the same merged
        // headers. Cached per hostrule - see getMergedHostrule.
        const allHostrules = getHostRules(true),
            hostrule = getMergedHostrule(allHostrules.general, bestHostruleData.hostrule)

        if (parsedUrl.pathname === '/robots.txt' && isPrivateVersionHost(hostrule)) {
            // host of a version of the data (staging): nothing to index
            res.writeHead(200, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex'})
            res.end('User-agent: *\nDisallow: /\n')
            return
        }

        const geoResult = await checkGeoPolicy({
            ip: remoteAddress,
            urlPathname: parsedUrl.pathname,
            userAgent: req.headers['user-agent'],
            cookieHeader: req.headers.cookie,
            host,
            hostrule
        })

        if (geoResult.action === 'challenge') {
            console.log(`country challenge shown to ${remoteAddress} ${geoResult.country} (${geoResult.countryName}) ${req.headers['user-agent']} ${parsedUrl.pathname} isCrawler=${!!geoResult.isCrawler}`)
            // 403 instead of 200: crawlers/AI fetchers must never treat the
            // interstitial (with its noindex) as the real content of this url.
            // Browsers render the html body regardless of the status code.
            res.writeHead(403, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex'})
            res.write(renderChallengePage(req.url, req.headers['accept-language']))
            res.end()
            return
        }

        if (geoResult.action !== 'allow') {
            const detail = geoResult.type === 'country'
                ? `${geoResult.country} (${geoResult.countryName})`
                : `AS${geoResult.asn} (${geoResult.org})`
            console.log(`${geoResult.type} ${geoResult.action} for ${remoteAddress} ${detail} ${req.headers['user-agent']} ${parsedUrl.pathname}`)
            sendError(res, geoResult.action === 'block' ? 403 : 429)
            return
        }

        if (isRateLimited(req, hostrule, host)) {
            console.log(`rate limited for ${remoteAddress} ${req.headers['user-agent']}`)
            sendError(res, 429)
            return
        }

        if (applyRequestRules(req, res, parsedUrl, remoteAddress, hostrule.requestRules, host)) {
            return
        }

        if (hostrule.certDir && hasHttpsWwwRedirect({parsedUrl, hostrule, host, req, res, remoteAddress})) {
            return
        }

        //small security check
        if (hostrule.blockedIps && hostrule.blockedIps.indexOf(remoteAddress) >= 0) {
            console.log(`ip ${remoteAddress} is blocked by hostrule for ${host}`)
            sendError(res, 403)
            return
        }

        if (req.rewrittenUrl) {
            // internal rewrite (after www/https redirects, so they keep the original url): everything below (files, proxy, api) works with the new url
            console.log(`Request Rule rewrite ${req.url} --> ${req.rewrittenUrl}`)
            req.originalUrl = req.url
            req.url = req.rewrittenUrl
            parsedUrl = url.parse(req.url, true)
        }

        let urlPathname
        try {
            urlPathname = decodeURIComponent(parsedUrl.pathname)
        } catch (e) {
            try {
                urlPathname = decodeURIComponentSafe(parsedUrl.pathname)
            } catch (e2) {
                // not decodable at all (e.g. "/%80" is no valid utf-8): no file or page has this path. Before,
                // the URIError ended in the catch below (500 and a stack trace in the log per scanner request)
                sendError(res, 400, 'Bad Request')
                return
            }
        }


        if (hostrule.blockUrlPathRegex) {
            const patternFromString = getRegexCached(hostrule.blockUrlPathRegex)

            // test the DECODED pathname: testing the raw one allowed trivial
            // bypasses via percent-encoding (/%61dmin vs ^/admin), because
            // all routing below operates on the decoded urlPathname
            if (patternFromString.test(urlPathname) && (!hostrule.redirects || !hostrule.redirects[urlPathname])) {
                console.log(`url path ${urlPathname} blocked by hostrule regex for ${host}`)
                sendError(res, 403)
                return
            }
        }

        // hostrule.reverseProxy = {ip:'localhost',port:9002,http2:false}
        if (urlPathname === CSP_REPORT_URL) {
            await handleCspReport(req, res, host, remoteAddress)
        } else if (isUrlValidForPorxing(urlPathname, hostrule)) {
            await actAsReverseProxy(req, res, {parsedUrl, hostrule, host})
        } else if (urlPathname.startsWith(`/${config.SERVER_COMMAND_PREFIX}/`)) {
            if (await isValidAdminRequest(req)) {
                const command = urlPathname.substring(`/${config.SERVER_COMMAND_PREFIX}/`.length)
                console.log(`client server execute command ${command}`)
                if (command === 'refreshhostrules') {
                    resetHostRules()
                    sendError(res, 200)
                } else if (command === 'asnstats') {
                    res.writeHead(200, {'Content-Type': 'application/json'})
                    res.write(JSON.stringify(getAsnStats({limit: 50}), null, 2))
                    res.end()
                } else if (command === 'asnstatsreset') {
                    resetAsnStats()
                    sendError(res, 200)
                } else if (command === 'countrystats') {
                    res.writeHead(200, {'Content-Type': 'application/json'})
                    res.write(JSON.stringify(getCountryStats({limit: 50}), null, 2))
                    res.end()
                } else if (command === 'countrystatsreset') {
                    resetCountryStats()
                    sendError(res, 200)
                }
            } else {
                sendError(res, 403)
            }

        } else if (urlPathname.startsWith('/graphql') || urlPathname.startsWith('/oauth/') ||
            // OAuth metadata of the MCP server (extension accesstoken, util/mcpOAuth.mjs)
            urlPathname.startsWith('/.well-known/oauth-') ||
            API_PREFIXES.some(prefix => urlPathname.startsWith('/' + prefix + '/'))) {
            // there is also /graphql/upload
            proxyToApiServer(req, res, {host, path: parsedUrl.path})
        } else {

            if (isCliRequest(urlPathname)) {
                // package of the lunuc cli (extension accesstoken), the installer is static_template/cli.sh
                sendCli(req, res)
            } else if (urlPathname.startsWith('/tokenlink/')) {

                let token = urlPathname.substring(11)
                token = token.substring(0, token.indexOf('/'))
                verifyTokenAndResponse(req, res, token, parsedUrl)

            } else if (urlPathname.startsWith(BACKUP_URL + '/')) {
                if (await isValidAdminRequest(req)) {
                    // only allow download if valid jwt token is set
                    const backup_dir = path.join(ROOT_DIR, BACKUP_DIR)
                    // traversal-safe: must stay inside the backup dir
                    const filename = safeJoin(backup_dir, urlPathname.substring(BACKUP_URL.length))

                    if (!filename || !await sendFileFromDir(req, res, {
                        filename: filename,
                        neverCompress: true, headers: {}, parsedUrl
                    })) {
                        sendError(res, 404)
                    }
                } else {
                    sendError(res, 403)
                }
            } else if (urlPathname === CHROME_EXTENSION_ZIP_URL) {
                if (await isValidAdminRequest(req)) {
                    sendChromeExtensionZip(req, res)
                } else {
                    sendError(res, 403)
                }
            } else if (urlPathname === '/createheapdump') {
                if (await isValidAdminRequest(req)) {

                    const backup_dir = path.join(ROOT_DIR, BACKUP_DIR + '/heapdump/')

                    if (ensureDirectoryExistence(backup_dir, true)) {
                        const filename = Date.now() + '.heapsnapshot'
                        const filepath = path.join(backup_dir, filename)

                        /*heapdump.writeSnapshot(filepath, (e) => {
                            console.log(e)
                        })*/
                        res.writeHead(200, {'Content-Type': 'text/html'})
                        res.write(`<a download href='${BACKUP_URL}/heapdump/${filename}'>${filename}</a>`)
                        res.end()
                    } else {
                        sendError(res, 500, 'cannot create dir')
                    }

                } else {
                    sendError(res, 403)
                }


            } else if (urlPathname.startsWith(UPLOAD_URL + '/')) {
                await resolveUploadedFile(req, res, urlPathname, parsedUrl)
            } else {

                let redirect, redirectStatusCode = 301
                if (hostrule.redirects) {

                    redirect = hostrule.redirects[urlPathname + parsedUrl.search]
                    if (!redirect) {
                        redirect = hostrule.redirects[urlPathname]
                    }
                    if (!redirect) {
                        if (urlPathname.endsWith('/')) {
                            redirect = hostrule.redirects[urlPathname.slice(0, -1)]
                        } else {
                            redirect = hostrule.redirects[urlPathname + '/']
                        }
                    }

                    if (!redirect) {
                        redirect = hostrule.redirects['*']
                    }
                }
                if (!redirect && hostrule.regexRedirects) {
                    const redirectResponse = regexRedirectUrl(urlPathname + (parsedUrl.search || ''), hostrule.regexRedirects)
                    if (redirectResponse.url) {
                        redirect = redirectResponse.url
                        if (redirectResponse.statusCode) {
                            redirectStatusCode = redirectResponse.statusCode
                        }
                    }
                }
                if (redirect) {

                    redirect = redirect.replace(/%pathname%/g, parsedUrl.pathname || '/').replace(/%search%/g, parsedUrl.search || '')

                    console.log(`Hostrule redirect to ${redirect}`)
                    const agent = req.headers['user-agent']
                    if (!agent || !isLetsEncryptAgent(agent)) {
                        res.writeHead(redirectStatusCode, {'Location': redirect})
                        res.end()
                        return
                    }
                }

                const headers = {...hostrule.headers.common, ...hostrule.headers[urlPathname]}

                if (hostrule.fileMapping && hostrule.fileMapping[urlPathname]) {
                    const mappedTarget = hostrule.fileMapping[urlPathname]
                    let mappedFile, mappedParsedUrl = parsedUrl
                    if (mappedTarget.startsWith(UPLOAD_URL + '/')) {
                        // a target under /uploads/ is a (public) media file. Its query (e.g. ?width=512&format=png)
                        // is used for the conversion and has priority over the query of the request
                        mappedFile = publicUploadPath(mappedTarget)
                        if (mappedTarget.indexOf('?') >= 0) {
                            mappedParsedUrl = {...parsedUrl, query: {...parsedUrl.query, ...url.parse(mappedTarget, true).query}}
                        }
                    } else {
                        // everything else is relative to the hostrule dir
                        mappedFile = path.join(hostrule._basedir, mappedTarget)
                    }
                    //console.log('mapped file: ' + mappedFile)
                    // manifest.json of the hostrule: missing start_url, display and scope get defaults
                    if (mappedFile && urlPathname === '/manifest.json' && mappedFile.endsWith('.json') &&
                        await sendManifestWithDefaults(req, res, {filename: mappedFile, headers, cacheControl: HOSTRULE_FILE_CACHE_CONTROL})) {
                        return
                    }
                    if (mappedFile && await sendFileFromDir(req, res, {filename: mappedFile, headers, parsedUrl: mappedParsedUrl, cacheControl: HOSTRULE_FILE_CACHE_CONTROL})) {
                        return
                    }
                } else if (urlPathname.length > 1 && templateFiles.has(urlPathname)) {
                    // in-memory lookup instead of fs.existsSync on every request
                    sendFileFromTemplateDir(req, res, urlPathname, headers, parsedUrl, host, hostrule)
                    return
                }

                if (hostrule.webRoot) {
                    // if a webRoot is defined, only this path is checked for matching files
                    const indexFile = hostrule.indexFile || 'index.html'
                    const webRootBase = path.join(WEBROOT_ABSPATH, hostrule.webRoot)
                    const webRootFile = safeJoin(webRootBase, urlPathname !== '/' ? urlPathname : indexFile)

                    if (webRootFile && await sendFileFromDir(req, res, {
                        filename: webRootFile,
                        headers,
                        cacheControl: staticFileCacheControl(undefined, urlPathname, parsedUrl)
                    })) {
                        return
                    }
                    sendError(res, 404)
                    return
                } else if (urlPathname !== '/') {

                    // Path resolution cache: skip the sequential stat attempts
                    // across all candidate dirs once we know where (or that
                    // nowhere) a given url resolves. Keyed per host because
                    // hostrule.paths differ between hosts.
                    const cacheKey = host + ':' + urlPathname
                    const cached = pathCacheGet(cacheKey)

                    if (cached && cached.value) {
                        if (await sendFileFromDir(req, res, {filename: cached.value, headers, parsedUrl, cacheControl: staticFileCacheControl(cached.cacheControl, urlPathname, parsedUrl)})) {
                            return
                        }
                        // file disappeared since caching - invalidate and fall
                        // through to a fresh scan
                        pathResolveCache.delete(cacheKey)
                    }

                    if (!cached || cached.value !== false) {
                        // files of hostrule.paths can be replaced (e.g. via system/hostrules) under the same
                        // url -> upload cache policy. The other dirs: see staticFileCacheControl
                        const hostPaths = hostrule.paths, hostPathsCount = hostPaths.length

                        let found = false
                        for (let i = 0; i < hostPathsCount + STATIC_FILE_DIRS.length; i++) {
                            const isHostPath = i < hostPathsCount
                            const curPath = isHostPath ? hostPaths[i] : STATIC_FILE_DIRS[i - hostPathsCount]
                            // traversal-safe: candidate must stay inside curPath
                            const candidate = safeJoin(curPath, urlPathname)
                            if (!candidate) {
                                continue
                            }
                            const cacheControl = isHostPath ? HOSTRULE_FILE_CACHE_CONTROL : undefined
                            if (await sendFileFromDir(req, res, {
                                indexFiles: hostrule.indexFiles,
                                filename: candidate,
                                headers,
                                parsedUrl,
                                cacheControl: staticFileCacheControl(cacheControl, urlPathname, parsedUrl)
                            })) {
                                pathCacheSet(cacheKey, candidate, cacheControl)
                                found = true
                                break
                            }
                        }
                        if (found) {
                            return
                        }
                        // remember the miss so repeated 404s don't rescan all dirs
                        pathCacheSet(cacheKey, false)
                    }
                }

                // special url
                const pos = parsedUrl.pathname.indexOf('/' + config.PRETTYURL_SEPERATOR + '/' + config.PRETTYURL_SEPERATOR + '/')
                if (pos >= 0) {
                    const decodedStr = decodeURIComponent(decodeURIComponent(parsedUrl.pathname.substring(pos + 5).split('/')[0]))
                    try {
                        const data = JSON.parse(decodedStr)
                        const screenShotDir = path.join(ABS_UPLOAD_DIR, 'screenshots')

                        if (data.screenshot && ensureDirectoryExistence(screenShotDir, true)) {
                            //{"screenshot":{"url":"https:/stackoverflow.com/questions/4374822/remove-all-special-characters-with-regexp","options":{"height":300}}}

                            const filename = decodedStr.replace(/[^\w]/gi, '') + '.png'

                            const absFilename = path.join(screenShotDir, filename)

                            if (!(await statSafe(absFilename))) {
                                let url = data.screenshot.url

                                if (url.indexOf('/') === 0) {
                                    // own relative path - resolve against this server
                                    url = 'http://127.0.0.1:' + PORT + url
                                } else {
                                    // external url - block internal network targets (SSRF)
                                    let parsedTarget
                                    try {
                                        parsedTarget = new URL(url)
                                    } catch (e) {
                                        sendError(res, 400)
                                        return
                                    }
                                    // http(s) to public addresses only (also host names that resolve internally)
                                    if (!await isPublicHttpUrl(parsedTarget.href)) {
                                        console.log(`screenshot target blocked: ${url} by ${remoteAddress}`)
                                        sendError(res, 403)
                                        return
                                    }
                                }

                                const cookies = parseCookies(req)
                                const result = await doScreenCapture(url, absFilename, data.screenshot.options, cookies)
                                if (result.statusCode !== 200) {
                                    if (result.statusCode === 302) {
                                        res.writeHead(result.statusCode, {'Location': result.location})
                                        res.end()
                                    } else {
                                        sendError(res, result.statusCode)
                                    }
                                    return
                                }

                                // regenerated in the editor (new timestamp): the old variants of this screenshot are not
                                // needed anymore. Only for logged in users, so that visitors can't remove cached files.
                                if (data.screenshot.options?.timestamp > 0 && contextByRequest(req).id && await statSafe(absFilename)) {
                                    removeOtherScreenshotVariants(absFilename)
                                }
                            }

                            await resolveUploadedFile(req, res, `${UPLOAD_URL}/screenshots/${filename}`, parsedUrl)


                        } else {
                            sendError(res, 404)
                        }

                    } catch (e) {
                        console.log(decodedStr)


                        console.error(e)
                        sendError(res, 500)
                    }

                } else {


                    // no limit for the own public ip. A page does not wait for its lookup, only a request over the
                    // limit does as long as the ip is not known (start of the server)
                    if (getKnownGatewayIp() !== remoteAddress && remoteAddress !== '127.0.0.1' && remoteAddress !== '::1') {
                        // second more restrictive check - NOTE: distinct keys
                        // per window, otherwise both configs share one bucket
                        // and double-count each other's requests
                        if ((isTemporarilyBlocked({
                                key: 'index1s-' + remoteAddress,
                                requestPerTime: 10,
                                requestTimeInMs: 1000
                            }) ||
                            isTemporarilyBlocked({
                                key: 'index10s-' + remoteAddress,
                                requestPerTime: 100,
                                requestTimeInMs: 10000
                            })) && await getGatewayIp() !== remoteAddress) {
                            sendError(res, 429)
                            return
                        }
                    }

                    const ext = path.extname(urlPathname)
                    if (!ext || urlPathname.indexOf('/' + config.PRETTYURL_SEPERATOR + '/') >= 0) {
                        // file extension is not allowed here
                        await sendIndexFile({req, res, remoteAddress, urlPathname, hostrule, host, parsedUrl, geoResult})
                    } else {
                        sendError(res, 404)
                    }
                }
            }
        }

    } catch (e) {
        console.log(e)
        sendError(res, 500)
    }
})


//
// Listen to the `upgrade` event and proxy the
// WebSocket requests as well.
//
if (USE_HTTPX) {
    const trackRequest = (req) => {
        req.socket._lastUrl = req.url
        req.socket._lastIp = req.socket?.remoteAddress
        req.socket._lastUserAgent = req.headers?.['user-agent']
    }

    const onClientError = (protocol) => (err, socket) => {
        console.log(`${protocol} clientError`, {
            code: err.code,
            message: err.message,
            remoteIp: socket?.remoteAddress || socket?._lastIp,
            requestUrl: socket?._lastUrl || '(unknown)',
            userAgent: socket?._lastUserAgent || '(unknown)'
        })

        if (err.code === 'ECONNRESET' || err.code === 'EPROTO' || !socket.writable) {
            socket.destroy()
            return
        }
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
    }

    app.http.on('upgrade', proxyWsToApiServer)
    app.https.on('upgrade', proxyWsToApiServer)

    app.http.on('error', (e) => console.log('http error', e))
    app.https.on('error', (e) => console.log('https error', e))

    app.http.on('request', trackRequest)
    app.https.on('request', trackRequest)

    app.http.on('clientError', onClientError('http'))
    app.https.on('clientError', onClientError('https'))
    // Note: tlsClientError for app.https is already handled in httpx.mjs on
    // the underlying http2Server (destroy) - no second handler needed here.
} else {
    app.on('upgrade', proxyWsToApiServer)
}
// Without this handler, an error on the underlying net.Server (e.g.
// EADDRINUSE at startup) falls through to the global uncaughtException
// handler - the process keeps running ("Node NOT Exiting...") but isn't
// listening on anything.
app.on('error', (err) => {
    console.error('unified server error', err)
    if (err.code === 'EADDRINUSE') {
        console.error(`Port ${PORT} already in use - exiting`)
        process.exit(1)
    }
})

/*
 Graceful shutdown: on a reload the cluster primary sends {lunuc: 'shutdown'} to the old worker
 (server/clusterPrimary.mjs), systemd sends SIGTERM on stop / restart.
 No new connections, running requests finish, then exit (at the latest after SHUTDOWN_GRACE_MS,
 e.g. for websockets proxied to the api - the browsers reconnect).
 */
// reload: the new worker already serves, the old one can finish long requests (uploads, streams)
// stop / restart: nobody serves in the meantime, so don't wait long (open websockets would keep it alive)
const SHUTDOWN_GRACE_RELOAD_MS = 60 * 1000
const SHUTDOWN_GRACE_STOP_MS = 5 * 1000
let shuttingDown = false
const closeConnections = () => {
    if (app.closeConnections) {
        app.closeConnections()
    } else if (app.closeIdleConnections) {
        app.closeIdleConnections()
    }
}
const gracefulShutdown = (reason, graceMs) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`client server ${process.pid}: graceful shutdown (${reason}), at most ${graceMs / 1000}s`)
    // queued tracking events of the html cache are sent before the process ends
    const trackingDone = flushTracking()
    app.close(() => trackingDone.finally(() => process.exit(0)))
    closeConnections()
    // keep-alive connections that become idle after their last response
    setInterval(closeConnections, 1000).unref()
    setTimeout(() => process.exit(0), graceMs).unref()
}
process.on('message', msg => {
    if (msg && msg.lunuc === 'shutdown') {
        gracefulShutdown(msg.mode || 'reload', msg.mode === 'stop' ? SHUTDOWN_GRACE_STOP_MS : SHUTDOWN_GRACE_RELOAD_MS)
    }
})
process.on('SIGTERM', () => gracefulShutdown('SIGTERM', SHUTDOWN_GRACE_STOP_MS))

// Start server
app.listen(PORT, () => console.log(
    `Listening at localhost:${PORT} (pid ${process.pid})`
))