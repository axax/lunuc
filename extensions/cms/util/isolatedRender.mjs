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
// web server that serves the client bundle if there is no build folder (development: webpack serve)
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
const fileCache = new Map()
const loadClientFile = async (pathname) => {
    if (fileCache.has(pathname)) return fileCache.get(pathname)
    const file = path.join(BUILD_DIR, path.normalize(pathname).replace(/^(\.\.[\/\\])+/, ''))
    let body = null
    if (file.startsWith(BUILD_DIR + path.sep) && fs.existsSync(file)) {
        body = await fs.promises.readFile(file)
        fileCache.set(pathname, body)
    } else {
        // development: from the web server (not cached, the bundle changes)
        const response = await fetch(CLIENT_URL + pathname)
        if (response.ok) body = Buffer.from(await response.arrayBuffer())
    }
    return body
}

const pageHtml = (lang) => `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><div id="app"></div>
<script>window.__lunucIsolatedRender=true;window._app_={noStorage:true,lang:${JSON.stringify(lang || 'de')},ssr:true,tr:{},JsonDom:{},start:new Date()}</script>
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
const normalizeHtml = html => String(html || '').replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim()

/**
 * shadow mode: compares the html of renderReact with the one of the isolated chrome (log only)
 */
export const compareIsolated = (slug, nodeHtml, isolatedHtml) => {
    const a = normalizeHtml(nodeHtml), b = normalizeHtml(isolatedHtml)
    if (a === b) {
        console.log(`isolatedRender ${slug}: identical (${a.length} chars)`)
        return true
    }
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    console.warn(`isolatedRender ${slug}: DIFFERENT at char ${i} (node ${a.length}, isolated ${b.length} chars)\n` +
        `  node:     ...${a.substring(Math.max(0, i - 80), i + 160)}\n` +
        `  isolated: ...${b.substring(Math.max(0, i - 80), i + 160)}`)
    return false
}
