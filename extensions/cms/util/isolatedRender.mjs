import fs from 'fs'
import path from 'path'
import {createSharedBrowser, BASE_BROWSER_ARGS} from '../../../util/sharedBrowser.mjs'
import {getHostFromHeaders} from '../../../util/host.mjs'

/*
 Renders a page (template, script, style) in an isolated headless chrome instead of in the server process
 (renderReact) - for mail templates, which every editor can change and every visitor can trigger
 (sendMail with slug). The code of the page runs in the browser: no node, no files, no network.

 - own chrome (not the one of the ssr prerenderer, that one runs without web security), a fresh browser
   context per render (own cookies / storage), closed afterwards
 - no network at all: every request of the page is answered by the request interception - the page, the
   client bundle (build folder) and /graphql (forwarded to the api with the login of the user: the same
   data as before). Everything else is refused. Requests that are not intercepted (websocket, webrtc) go
   to a proxy that doesn't exist and find no dns (launch flags)
 - the page has the origin of the site (links, location.origin as with renderReact), the login token is
   never in the browser (added to the graphql requests by the interception)
 - the same render code as in node: client/isolatedRender.js (renderToString of graphqlSsr.js)
 - timeout per render, limited number of renders at the same time
 */

const ROOT_DIR = path.resolve()
const BUILD_DIR = path.join(ROOT_DIR, 'build')
const API_PORT = process.env.PORT || 3000
// web server of this installation that serves the client bundle (development: webpack serve)
const CLIENT_URL = process.env.LUNUC_CLIENT_URL || `http://localhost:${process.env.LUNUC_PORT || 8080}`
const RENDER_PATH = '/__lunuc_isolated_render'
const RENDER_TIMEOUT_MS = 15000
const MAX_PARALLEL = 2

const browserArgs = [
    ...BASE_BROWSER_ARGS,
    '--disable-gpu',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--no-first-run',
    // no network for anything the interception doesn't answer (websocket, webrtc, ...)
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
]
const sharedBrowser = createSharedBrowser()

// ─── limit of parallel renders ──────────────────────────────────────────────────────────────
let running = 0
const waiting = []
const acquireSlot = () => new Promise(resolve => {
    if (running < MAX_PARALLEL) {
        running++
        resolve()
    } else {
        waiting.push(resolve)
    }
})
const releaseSlot = () => {
    const next = waiting.shift()
    if (next) {
        next()
    } else {
        running--
    }
}

// ─── files of the client bundle ─────────────────────────────────────────────────────────────
// First from the web server of this installation (CLIENT_URL): it serves the bundle that is really
// in use - in development the one of "webpack serve" (memory), while the build folder may hold an
// old build without the renderer (the render then never got ready: timeout). The build folder is
// the fallback when the web server can't be reached. Short cache: a new build is used within seconds.
const FILE_CACHE_MS = 10000
const fileCache = new Map()
const loadClientFile = async (pathname) => {
    const cached = fileCache.get(pathname)
    if (cached && Date.now() - cached.at < FILE_CACHE_MS) return cached.body
    let body = null
    try {
        const response = await fetch(CLIENT_URL + pathname, {signal: AbortSignal.timeout(5000)})
        // an unknown path may be answered with the html page (200) - never take that for a script
        if (response.ok && !String(response.headers.get('content-type') || '').includes('text/html')) {
            body = Buffer.from(await response.arrayBuffer())
        }
    } catch (e) {
        // web server not reachable -> build folder
    }
    if (!body) {
        const file = path.join(BUILD_DIR, path.normalize(pathname).replace(/^(\.\.[\/\\])+/, ''))
        if (file.startsWith(BUILD_DIR + path.sep) && fs.existsSync(file)) {
            body = await fs.promises.readFile(file)
        }
    }
    if (body) fileCache.set(pathname, {body, at: Date.now()})
    return body
}

// elementWatch false: no lazy loading of images and $observe elements. Chrome has an IntersectionObserver (node
// doesn't), so the mail would be sent with the placeholder - nothing is loaded later in a mail
const pageHtml = (lang) => `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><div id="app"></div>
<script>window.__lunucIsolatedRender=true;window._app_={noStorage:true,lang:${JSON.stringify(lang || 'de')},ssr:true,tr:{},JsonDom:{elementWatch:false},start:new Date()}</script>
<script src="/main.bundle.js"></script></body></html>`

// ─── request interception ───────────────────────────────────────────────────────────────────
const handleRequest = async (request, {origin, host, isHttps, auth, lang}) => {
    try {
        const url = new URL(request.url())
        if (url.origin !== origin) {
            return request.abort('blockedbyclient')
        }
        if (url.pathname === RENDER_PATH) {
            return request.respond({status: 200, contentType: 'text/html; charset=utf-8', body: pageHtml(lang)})
        }
        if (url.pathname === '/graphql') {
            const headers = {
                'content-type': request.headers()['content-type'] || 'application/json',
                'x-forwarded-host': host,
                'x-forwarded-proto': isHttps ? 'https' : 'http'
            }
            if (request.headers()['content-language']) headers['content-language'] = request.headers()['content-language']
            if (auth) headers.cookie = `auth=${auth}`
            const response = await fetch(`http://localhost:${API_PORT}/graphql${url.search}`, {
                method: request.method(),
                headers,
                body: request.method() === 'POST' ? request.postData() : undefined
            })
            return request.respond({
                status: response.status,
                contentType: response.headers.get('content-type') || 'application/json',
                body: Buffer.from(await response.arrayBuffer())
            })
        }
        // the bundle and its chunks (a chunk can have a css file - without it the chunk doesn't load)
        const type = /\.m?js$/.test(url.pathname) ? 'application/javascript' : /\.css$/.test(url.pathname) ? 'text/css' : null
        if (type) {
            const body = await loadClientFile(url.pathname)
            return body ? request.respond({status: 200, contentType: type, body}) : request.respond({status: 404, body: ''})
        }
        return request.abort('blockedbyclient')
    } catch (e) {
        console.warn('isolatedRender: request failed', request.url(), e.message)
        return request.abort('failed').catch(() => {})
    }
}

/**
 * Renders like renderReact, but in the isolated chrome.
 * @returns the html (renderToString of App + JsonDom)
 */
export const renderIsolated = async ({req, template, script, style, slug, mailContext, resolvedData, context = {}}) => {
    const host = getHostFromHeaders(req && req.headers) || 'localhost'
    const isHttps = !!(req && req.isHttps)
    const origin = (isHttps ? 'https://' : 'http://') + host
    const lang = context.lang
    await acquireSlot()
    let browser, browserContext
    try {
        browser = await sharedBrowser.acquire({headless: true, args: browserArgs, acceptInsecureCerts: false})
        browserContext = await browser.createBrowserContext()
        const page = await browserContext.newPage()
        page.setDefaultTimeout(RENDER_TIMEOUT_MS)
        await page.setRequestInterception(true)
        page.on('request', request => handleRequest(request, {origin, host, isHttps, auth: context.auth, lang}))
        page.on('pageerror', e => console.warn(`isolatedRender ${slug}: ${e.message}`))

        let timer
        const timeout = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`rendering took longer than ${RENDER_TIMEOUT_MS}ms`)), RENDER_TIMEOUT_MS)
        })
        try {
            return await Promise.race([timeout, (async () => {
                await page.goto(origin + RENDER_PATH, {waitUntil: 'domcontentloaded'})
                await page.waitForFunction('window.__lunucRenderReady === true')
                // only what the page needs - never the login token
                return await page.evaluate(props => window.__lunucRender(props), {
                    template, script, style, slug, mailContext, resolvedData,
                    context: {id: context.id, lang: context.lang}
                })
            })()])
        } finally {
            clearTimeout(timer)
        }
    } finally {
        if (browserContext) await browserContext.close().catch(() => {})
        if (browser) sharedBrowser.release()
        releaseSlot()
    }
}

// whitespace between tags is not a difference
// React 19 (node) adds <link rel="preload" as="image"> for images, preact (chrome) doesn't - no
// difference for a mail (the client ignores it), so it doesn't count
const normalizeHtml = html => String(html || '')
    .replace(/<link rel="preload" as="image"[^>]*>/g, '')
    .replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim()

/**
 * shadow mode: compares the html of renderReact with the one of the isolated chrome
 * @returns {identical, at, nodeLength, isolatedLength, node, isolated} (node / isolated: excerpts at the difference)
 */
export const compareIsolated = (slug, nodeHtml, isolatedHtml) => {
    const a = normalizeHtml(nodeHtml), b = normalizeHtml(isolatedHtml)
    if (a === b) {
        console.log(`isolatedRender ${slug}: identical (${a.length} chars)`)
        return {identical: true, nodeLength: a.length, isolatedLength: b.length}
    }
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    const node = a.substring(Math.max(0, i - 80), i + 160), isolated = b.substring(Math.max(0, i - 80), i + 160)
    console.warn(`isolatedRender ${slug}: DIFFERENT at char ${i} (node ${a.length}, isolated ${b.length} chars)\n` +
        `  node:     ...${node}\n` +
        `  isolated: ...${isolated}`)
    return {identical: false, at: i, nodeLength: a.length, isolatedLength: b.length, node, isolated}
}

/*
 Result of the shadow mode in the collection Log (location "isolatedRender"), to decide whether
 LUNUC_ISOLATED_MAIL_RENDER can be "on": type mailRenderDifferent / mailRenderFailed per template and
 host at most once an hour (per process). Identical results are not logged.
 */
const LOG_INTERVAL_MS = {mailRenderDifferent: 3600000, mailRenderFailed: 3600000}
const lastLogged = new Map()

export const logIsolatedResult = async (db, {type, slug, host, message, meta}) => {
    const key = type + '|' + host + '|' + slug
    const now = Date.now()
    if (now - (lastLogged.get(key) || 0) < (LOG_INTERVAL_MS[type] || 3600000)) return
    lastLogged.set(key, now)
    try {
        await db.collection('Log').insertOne({
            location: 'isolatedRender',
            type,
            message,
            meta: {slug, host, ...meta},
            modifiedAt: now
        })
    } catch (e) {
        console.warn('isolatedRender: log entry failed', e.message)
    }
}
