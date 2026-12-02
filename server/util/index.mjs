import ApiUtil from '../../api/util/index.mjs'
import {isTemporarilyBlocked} from './requestBlocker.mjs'
import {getRegexCached} from './regexCache.mjs'
// This module checks on its own (not only the caller), also after redirects of the page.
import {isPrivateHostname, isPublicHttpUrl} from '../../util/networkGuard.mjs'
import {createSharedBrowser, BASE_BROWSER_ARGS} from '../../util/sharedBrowser.mjs'
import {guardPuppeteerPage} from '../../api/util/request.mjs'
import fs from 'fs'
import path from 'path'

// Reasonable upper bound for viewport/clip dimensions coming from
// user-supplied options - without this an attacker could request an
// enormous viewport and make Puppeteer try to allocate a huge buffer
// (resource exhaustion / DoS).
const MAX_DIMENSION = 4000
const clampDimension = (value, fallback) => {
    const n = parseInt(value, 10)
    if (!Number.isFinite(n) || n <= 0) {
        return fallback
    }
    return Math.min(n, MAX_DIMENSION)
}
// longest wait after the page load (options.delay). Url and options of a screenshot come from the
// request, also without login - an unlimited delay kept a browser context open as long as requested.
// The cms elements use 10-15s
const MAX_SCREENSHOT_DELAY_MS = 30000

// screenshots run in one shared Chrome (own context per screenshot) instead of starting a new
// Chrome for every screenshot - closed after 2 minutes without screenshots
const screenshotBrowser = createSharedBrowser({idleCloseMs: 2 * 60 * 1000})
const SCREENSHOT_LAUNCH_OPTIONS = {acceptInsecureCerts: true, protocolTimeout: 60000, args: BASE_BROWSER_ARGS}

// a hanging or crashed Chrome (no answer within protocolTimeout, closed target): the next screenshot
// starts a new one. A slow page (navigation timeout) or an unreachable url doesn't count.
const isBrowserFailure = (e) => e?.name === 'ProtocolError' || /Target closed|Session closed|timed out/i.test(e?.message || '')

export const doScreenCapture = async (url, filename, options, cookies) => {
    // without options (e.g. {"screenshot":{"url":"..."}}) reading options.width threw
    options = options && typeof options === 'object' ? options : {}

    if(isTemporarilyBlocked({requestTimeInMs: 2000, requestPerTime: 6,requestBlockForInMs:30000, key:'doScreenCapture'})){
        return {location: `/lunucapi/system/genimage?width=${options.width || 600}&height=${options.height || 600}&text=Server%20busy.%20Please%20try%20again%20later&statusCode=503`, statusCode: 302}
    }

    console.log(`take screenshot ${url}`)

    // Determine whether this is our own internal self-render (the caller in
    // server/index.mjs resolves relative paths to http://127.0.0.1:PORT/...)
    // or a request against an external, user-supplied url. This distinction
    // drives two separate protections below: cookies must NEVER be attached
    // to an external target, and external targets must be defended against
    // SSRF via redirect even after the caller already validated the initial
    // url.
    let initialHostname
    try {
        initialHostname = new URL(url).hostname
    } catch (e) {
        return {statusCode: 400}
    }
    const isSelfRenderCall = isPrivateHostname(initialHostname)

    // own browser context per screenshot: cookies, storage and cache are not shared
    // with other screenshots in the same Chrome
    let browser, context, page
    try {
        browser = await screenshotBrowser.acquire(SCREENSHOT_LAUNCH_OPTIONS)
        context = await browser.createBrowserContext()
        page = await context.newPage()

        // Only forward the requesting user's session cookies for our OWN
        // internal render calls (e.g. rendering an auth-gated page for SSR).
        // Never forward them to an external, user-supplied target - doing so
        // previously allowed an attacker to have a victim's session cookie
        // sent straight to an attacker-controlled server, by pointing the
        // screenshot feature at a domain the attacker owns.
        if (cookies && Object.keys(cookies).length > 0 && isSelfRenderCall) {
            console.log(`doScreenCapture: Taking over the session can be dangerous. ${filename}`, Object.keys(cookies))

            const parsedUrl = new URL(url)
            const domain = parsedUrl.hostname

            const cookiesToSet = Object.keys(cookies).map(k => ({
                domain,
                name: k,
                value: cookies[k],
                path: '/',
                httpOnly: false,
                secure: parsedUrl.protocol === 'https:',
            }))

            await page.setCookie(...cookiesToSet)
        } else if (cookies && Object.keys(cookies).length > 0 && !isSelfRenderCall) {
            console.warn(`doScreenCapture: refusing to forward session cookies to external target ${url}`)
        }

        // For external targets, defend against SSRF via redirect: the caller
        // already validated the INITIAL url, but page.goto() follows redirects
        // automatically, and a redirect chain could still point at an internal
        // address. Intercept every request (including redirects and
        // subresources) and abort anything that resolves to a private network
        // host. Not needed for our own self-render calls, which are internal
        // by design.
        if (!isSelfRenderCall) {
            await page.setRequestInterception(true)
            page.on('request', async (req) => {
                try {
                    const reqUrl = req.url()
                    // also host names that resolve to internal addresses (dns lookup cached per host)
                    if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || await isPublicHttpUrl(reqUrl)) {
                        req.continue()
                    } else {
                        console.warn(`doScreenCapture: blocking request to internal host during external capture: ${reqUrl}`)
                        req.abort()
                    }
                } catch (e) {
                    // request already handled (e.g. page closed)
                }
            })
        }
    } catch (e) {
        if (isBrowserFailure(e)) screenshotBrowser.close()
        if (context) await context.close().catch(() => {})
        if (browser) screenshotBrowser.release()
        throw e
    }

    try {
        await page.goto(url, {waitUntil: 'domcontentloaded'})

        const viewportWidth = clampDimension(options.width, 1280)
        const viewportHeight = clampDimension(options.height, 800)
        await page.setViewport({width: viewportWidth, height: viewportHeight})

        if (options.delay) {
            await ApiUtil.sleep(Math.min(Math.max(parseInt(options.delay, 10) || 0, 0), MAX_SCREENSHOT_DELAY_MS))
        }
        if (options.padding) {
            let t, l, b, r
            if (options.padding.constructor === String) {
                const parts = options.padding.trim().split(' ')
                if (parts.length === 4) {
                    t = parseInt(parts[0])
                    r = parseInt(parts[1])
                    b = parseInt(parts[2])
                    l = parseInt(parts[3])
                } else {
                    t = r = b = l = parseInt(options.padding)
                }
            } else {
                t = r = b = l = options.padding
            }


            options.clip = {
                x: l,
                y: t,
                width: viewportWidth - (l + r),
                height: viewportHeight - (t + b)
            }
        }

        // Strip "path" (and "type", which also affects how the file is
        // written) from user-supplied options BEFORE spreading, and set
        // "path" last so it can never be overridden. Previously
        // "...options" was spread AFTER "path: filename", meaning an
        // attacker-supplied options.path completely overrode the intended
        // output location - an arbitrary file write anywhere Node could
        // write, with attacker-controlled screenshot bytes as content.
        const {path: _ignoredPath, ...safeScreenshotOptions} = options || {}
        if (safeScreenshotOptions.clip && typeof safeScreenshotOptions.clip === 'object') {
            // limited like the viewport: a huge clip or scale from the request let chrome allocate gigabytes
            const clip = safeScreenshotOptions.clip
            safeScreenshotOptions.clip = {
                ...clip,
                width: Math.min(Number(clip.width) || 0, MAX_DIMENSION),
                height: Math.min(Number(clip.height) || 0, MAX_DIMENSION),
                scale: Math.min(Number(clip.scale) || 1, 2)
            }
        }

        await page.screenshot({
            fullPage: false,
            ...safeScreenshotOptions,
            path: filename
        })
    } catch (e) {
        console.warn(`doScreenCapture: capture failed for ${url}`, e.message)
        if (isBrowserFailure(e)) screenshotBrowser.close()
    } finally {
        // closes the page as well
        await context.close().catch(() => {})
        screenshotBrowser.release()
    }
    return {statusCode:200}
}

// png captures (api generate/png) running at the same time in the shared Chrome. Further requests get
// {busy:true} at once instead of waiting: a waiting request holds one of the few connections a browser
// opens per host (http/1.1: 6, e.g. localhost) - a list with many previews blocked the whole app
const MAX_CONCURRENT_PNG_CAPTURES = 2
let activePngCaptures = 0

/*
 Screenshot of a url as png buffer in the shared Chrome (own context per capture, no Chrome start per request).
 Every request of the page that is not a public host is blocked, except allowOrigins (e.g. the own server).
 options: width, height (viewport and clip), x, y, allowOrigins, timeout (page load in ms; after it the page
 is captured as it is), onNewDocument (function run in the page before its scripts).
 Returns {buffer}, {busy: true} or {} on failure. Never throws.
 */
export const capturePngBuffer = async (url, {width, height, x, y, allowOrigins = [], timeout = 15000, onNewDocument} = {}) => {
    if (activePngCaptures >= MAX_CONCURRENT_PNG_CAPTURES) {
        return {busy: true}
    }
    activePngCaptures++
    let acquired = false, context
    try {
        const browser = await screenshotBrowser.acquire(SCREENSHOT_LAUNCH_OPTIONS)
        acquired = true
        context = await browser.createBrowserContext()
        const page = await context.newPage()
        await guardPuppeteerPage(page, {allowOrigins})
        const viewport = {width: clampDimension(width, 1280), height: clampDimension(height, 800)}
        await page.setViewport(viewport)
        if (onNewDocument) {
            await page.evaluateOnNewDocument(onNewDocument)
        }
        try {
            // networkidle2: open connections (websocket, long polling, dev server) don't keep it waiting
            await page.goto(url, {waitUntil: 'networkidle2', timeout})
        } catch (e) {
            if (isBrowserFailure(e) && e?.name !== 'TimeoutError') throw e
            console.log(`capturePngBuffer: ${url} not fully loaded (${e.message}), captured as it is`)
        }
        const buffer = await page.screenshot({
            type: 'png',
            omitBackground: true,
            clip: {x: Math.max(0, parseInt(x) || 0), y: Math.max(0, parseInt(y) || 0), ...viewport}
        })
        return {buffer}
    } catch (e) {
        console.warn(`capturePngBuffer: failed for ${url}`, e.message)
        if (isBrowserFailure(e)) screenshotBrowser.close()
        return {}
    } finally {
        if (context) await context.close().catch(() => {})
        if (acquired) screenshotBrowser.release()
        activePngCaptures--
    }
}

/*
 Renders an HTML string to a PDF file (A4 by default) in the shared Chrome, own context per job.
 JavaScript is off (the HTML is written by an LLM / user, it only needs layout) and every request
 to a non public host (or file://) is blocked. Images/fonts from public http(s) urls and data: urls work.
 options: format (A4, Letter, ...), landscape, margin ({top,right,bottom,left}), printBackground,
 displayHeaderFooter + headerTemplate/footerTemplate, scale. Only these are taken over.
 Throws on failure (the caller reports it); returns {statusCode:200, pages?}.
 */
const PDF_FORMATS = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'Letter', 'Legal', 'Tabloid']
export const doPdfCapture = async (html, filename, options = {}) => {
    if (typeof html !== 'string' || !html.trim()) {
        throw new Error('doPdfCapture: html is empty')
    }
    if (html.length > 5 * 1024 * 1024) {
        throw new Error('doPdfCapture: html is too large (max 5 MB)')
    }
    if (isTemporarilyBlocked({requestTimeInMs: 2000, requestPerTime: 6, requestBlockForInMs: 30000, key: 'doPdfCapture'})) {
        throw new Error('doPdfCapture: server busy, try again later')
    }

    const pdfOptions = {
        format: PDF_FORMATS.includes(options.format) ? options.format : 'A4',
        landscape: !!options.landscape,
        printBackground: options.printBackground !== false,
        preferCSSPageSize: options.preferCSSPageSize !== false
    }
    if (options.margin && typeof options.margin === 'object') {
        pdfOptions.margin = {}
        for (const k of ['top', 'right', 'bottom', 'left']) {
            if (options.margin[k] !== undefined) pdfOptions.margin[k] = String(options.margin[k])
        }
    }
    if (options.displayHeaderFooter) {
        pdfOptions.displayHeaderFooter = true
        if (options.headerTemplate) pdfOptions.headerTemplate = String(options.headerTemplate)
        if (options.footerTemplate) pdfOptions.footerTemplate = String(options.footerTemplate)
    }
    const scale = Number(options.scale)
    if (scale >= 0.1 && scale <= 2) pdfOptions.scale = scale

    let browser, context
    try {
        browser = await screenshotBrowser.acquire(SCREENSHOT_LAUNCH_OPTIONS)
        context = await browser.createBrowserContext()
        const page = await context.newPage()
        await page.setJavaScriptEnabled(false)
        await page.setRequestInterception(true)
        page.on('request', async (req) => {
            try {
                const reqUrl = req.url()
                if (reqUrl.startsWith('data:') || reqUrl.startsWith('about:') || await isPublicHttpUrl(reqUrl)) {
                    req.continue()
                } else {
                    console.warn(`doPdfCapture: blocking request ${reqUrl}`)
                    req.abort()
                }
            } catch (e) {
                // request already handled (e.g. page closed)
            }
        })
        // "load" waits for images and web fonts (JS is off, so nothing loads later). A slow
        // external resource must not cost the whole PDF: after 10s it is printed as it is.
        try {
            await page.setContent(html, {waitUntil: 'load', timeout: 10000})
        } catch (e) {
            if (e?.name !== 'TimeoutError') throw e
            console.warn('doPdfCapture: resources still loading after 10s, printing anyway')
        }
        await page.emulateMediaType('print')
        await fs.promises.mkdir(path.dirname(filename), {recursive: true})
        // "path" last, never taken from the options
        await page.pdf({...pdfOptions, path: filename})
    } catch (e) {
        console.warn('doPdfCapture: failed', e.message)
        if (isBrowserFailure(e)) screenshotBrowser.close()
        throw e
    } finally {
        if (context) await context.close().catch(() => {})
        if (browser) screenshotBrowser.release()
    }
    return {statusCode: 200}
}


/*
 Screenshot file names end with ...timestamp<number>.png ("regenerate" in the editor sets a new timestamp).
 Removes all other variants of the same screenshot (same url and options, other timestamp).
 Runs in the background (only when a screenshot is regenerated) and never throws.
 */
export const removeOtherScreenshotVariants = (absFilename) => {
    const filename = path.basename(absFilename)
    const pos = filename.lastIndexOf('timestamp')
    if (pos < 0 || !/^timestamp\d+\.png$/.test(filename.substring(pos))) {
        return
    }
    const dir = path.dirname(absFilename), prefix = filename.substring(0, pos + 9)
    fs.promises.readdir(dir).then(files => {
        for (const file of files) {
            if (file !== filename && file.startsWith(prefix) && /^\d+\.png$/.test(file.substring(prefix.length))) {
                console.log(`remove old screenshot variant ${file}`)
                fs.unlink(path.join(dir, file), () => {})
            }
        }
    }).catch(e => console.warn('removeOtherScreenshotVariants', e.message))
}


export const isMimeTypeStreamable = (mimeType) => {
    return mimeType && (mimeType.indexOf('video/') === 0 || mimeType.indexOf('audio/') === 0)
}

export const extendHeaderWithRange = (headerExtra, req, stat)=>{

    headerExtra['Accept-Ranges'] = 'bytes'

    const range = req.headers.range

    if (range) {
        //delete headerExtra['Cache-Control']
        const parts = range.replace(/bytes=/, '').split('-'),
            partialstart = parts[0],
            partialend = parts[1],
            start = parseInt(partialstart, 10),
            end = partialend ? parseInt(partialend, 10) : stat.size - 1,
            chunksize = (end - start) + 1

        headerExtra['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size
        headerExtra['Content-Length'] = chunksize
        return {start, end}
    }
}


export const decodeURIComponentSafe = (string) => {
    if (!string) {
        return string
    }
    return decodeURIComponent(string.replace(/%(?![0-9][0-9a-fA-F]+)/g, '%25'))
}


export const regexRedirectUrl = (url, redirectMap) => {
    for (const [pattern, redirectTemplate] of Object.entries(redirectMap)) {
        // Escape special regex characters in pattern, except for capturing groups
        //const escapedPattern = pattern
        //    .replace(/[.+?^${}()|[\]\\]/g, '\\$&') // Escape special chars
        //    .replace(/\*/g, '.*?') // Convert * to non-greedy match

        // Create regex from pattern, preserving capturing groups
        // cached via the shared regex cache. The key starts with '^', so it can
        // never be taken for a '/.../flags' literal there - the result is
        // exactly new RegExp(`^${pattern}$`) as before. Invalid patterns are
        // not cached and keep throwing on every call.
        const regex = getRegexCached(`^${pattern}$`)

        // Test if URL matches pattern
        const match = url.match(regex)

        if (match) {
            // Replace {1}, {2}, etc. with captured groups
            let newUrl = redirectTemplate.constructor === Object ? redirectTemplate.url : redirectTemplate
            match.slice(1).forEach((group, index) => {
                newUrl = newUrl.replace(`{${index + 1}}`, group || '')
            })
            return {url:newUrl, statusCode:redirectTemplate.constructor === Object ? redirectTemplate.statusCode : null}
        }
    }
    return {} // No match found
}


// Parameters that never influence page content - always stripped from
// both the ssr cache key and the url that gets rendered. Without this,
// every utm/gclid variant was a cache miss and its own Puppeteer render.
const TRACKING_PARAMS = new Set([
    '__ssr', '__ssrt', // legacy noscript params - stripped until old links/caches rotate out
    'gclid', 'gclsrc', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid',
    'dclid', 'twclid', 'igshid', 'mc_cid', 'mc_eid', '_ga', '_gl',
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
    'utm_id', 'pk_campaign', 'pk_kwd', 'piwik_campaign', 'ref', 'referrer'
])

/**
 * Canonical query for SSR: strips tracking params, applies the optional
 * hostrule whitelist (ssrQueryWhitelist: ['q','page','sort',...]), sorts
 * the rest. Handles repeated params (arrays from url.parse) and valueless
 * params (?flag -> flag=). Returns null when the query exceeds sane
 * limits - the caller treats that as "not renderable" and serves the
 * js shell instead (protects against combinatorial cache/render abuse).
 */
export const createCanonicalSsrQuery = (query, hostrule) => {
    const whitelist = hostrule.ssrQueryWhitelist
    const params = []

    for (const [key, value] of Object.entries(query)) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) {
            continue
        }
        if (whitelist && !whitelist.includes(key)) {
            continue
        }
        // repeated params arrive as arrays from url.parse
        const values = Array.isArray(value) ? value : [value]
        for (const v of values) {
            params.push([key, v === undefined || v === null ? '' : String(v)])
        }
    }

    // hard limits against combinatorial abuse
    if (params.length > 20) {
        return null
    }

    params.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    const qs = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')

    if (qs.length > 512) {
        return null
    }
    return qs ? '?' + qs : ''
}