// server/util/file.mjs
import fs from 'fs'
import {resizeImage} from './resizeImage.mjs'
import MimeType from '../../util/mime.mjs'
import {createSimpleEtag} from './etag.mjs'
import zlib from 'zlib'
import {extendHeaderWithRange, isMimeTypeStreamable} from './index.mjs'
import {clientAddress} from '../../util/host.mjs'
import http from 'http'
import https from 'https'
import {PassThrough} from 'stream'
import {transcodeAndStreamVideo, transcodeVideoOptions} from './transcodeVideo.mjs'
import {getGatewayIp} from '../../util/gatewayIp.mjs'
import Cache from '../../util/cache.mjs'
import path from 'path'
import {getDynamicConfig} from '../../util/config.mjs'
import {getCmsPageQuery, removePrettyUrlPart} from '../../extensions/cms/util/cmsView.mjs'
import {isDynamicValue} from '../../extensions/cms/util/cmsIncludes.mjs'
import {applyPageAppToHtml, findPageApp, PAGE_APPS_PATH} from '../../extensions/cms/util/pageApp.mjs'
import {
    SESSION_HEADER,
    AUTH_HEADER,
    HOSTRULE_HEADER,
    TRACK_IP_HEADER,
    CLIENT_ID_HEADER, TRACK_REFERER_HEADER, TRACK_IS_BOT_HEADER, TRACK_USER_AGENT_HEADER, TRACK_URL_HEADER, USE_COOKIES
} from '../../api/constants/index.mjs'
import Util from '../../client/util/index.mjs'
import {parseCookies} from '../../api/util/parseCookies.mjs'
import {decodeToken} from '../../api/util/jwt.mjs'
import Hook from '../../util/hook.cjs'
import {SERVER_TIMING_ENABLED, timingEntry, eventLoopEntry} from '../../util/serverTiming.mjs'
import {API_CONNECT_HOST} from '../../util/apiHost.mjs'
import {
    componentHeadInfo,
    findFontCssUrls,
    findTemplatePreloadLinks,
    fontPreloadLinks,
    limitTemplateLinks,
    mayContainPreloadLinks
} from './preloadLinks.mjs'
import {addHeadTags, applyNonce, getPageMeta, prepareHead} from './headMeta.mjs'

// JSON.stringify for embedding inside an inline <script>: the value stays
// identical for the JS parser, but '</script>' / '<!--' in the data can no
// longer terminate the script block, and U+2028/U+2029 are escaped as well
// same check the cmsPage resolver runs first (ClientUtil.extractQueryParams -> decodeURI)
const isDecodableUri = (str) => {
    try {
        decodeURI(str)
        return true
    } catch (e) {
        return false
    }
}

const decodeSlug = (slug) => {
    try {
        return decodeURIComponent(slug)
    } catch (e) {
        // malformed percent-encoding: keep the raw slug (cmsPage then simply doesn't exist -> 404)
        return slug
    }
}

const jsonForScript = (value) => JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

const config = getDynamicConfig()

// Loopback requests from the preload to the api. http.request with a keep-alive agent
// instead of fetch: fetch (undici) costs ~1.5ms more per request on loopback.
const apiPreloadAgent = new http.Agent({keepAlive: true, maxSockets: 256, keepAliveMsecs: 10000})

// Request to the api, resolves {statusCode, headers, body} (body: Buffer, decoded only where needed).
// Header values that are undefined/null are left out (fetch sent them as 'undefined')
const requestApi = ({path, method, body, headers, signal}) => new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : ''
    const cleanHeaders = payload ? {'Content-Length': Buffer.byteLength(payload)} : {}
    for (const key in headers) {
        if (headers[key] !== undefined && headers[key] !== null) {
            cleanHeaders[key] = headers[key]
        }
    }
    const apiReq = http.request({
        hostname: API_CONNECT_HOST,
        port: API_PORT,
        path,
        method,
        agent: apiPreloadAgent,
        headers: cleanHeaders,
        signal
    }, (apiRes) => {
        const chunks = []
        apiRes.on('data', chunk => chunks.push(chunk))
        apiRes.on('end', () => resolve({statusCode: apiRes.statusCode, headers: apiRes.headers, body: Buffer.concat(chunks)}))
        apiRes.on('error', reject)
        apiRes.on('aborted', () => reject(new Error('api response aborted')))
    })
    apiReq.on('error', reject)
    apiReq.end(payload)
})

// POST to the api graphql endpoint
const postToApi = (options) => requestApi({...options, path: '/graphql', method: 'POST'})

// Logged in users get the preloaded data too (the request to the api has their cookies and is never
// put into the html cache), but not in the editor: it loads the page in edit mode with other data.
// cmsEditor comes from the token (extensions/cms/server.mjs, hook tokenPayload); older tokens without it
// and invalid tokens are treated as editor -> no preload as before. With ?preview the editor is not shown
// token: decoded auth token of the request (null if not logged in)
const noPagePreload = (token, parsedUrl) => token &&
    (!token.id || (token.cmsEditor !== false && !(parsedUrl.query && parsedUrl.query.preview)))

// Pages with app settings ({slug: pwa}, extensions/cms/util/pageApp.mjs). One request to the api for
// all pages, renewed in the background after PAGE_APPS_TTL_MS -> only the very first page waits for it.
// fresh (editors): waits for a new list if the current one is older than PAGE_APPS_FRESH_MS, so a page
// reloaded after saving the app settings has them right away
const PAGE_APPS_TTL_MS = 10000
const PAGE_APPS_FRESH_MS = 500
const PAGE_APPS_TIMEOUT_MS = 1000
const pageApps = {map: null, expires: 0, loadedAt: 0, loading: null}
const getPageApps = async (fresh) => {
    const now = Date.now()
    const renew = pageApps.expires < now || (fresh && pageApps.loadedAt + PAGE_APPS_FRESH_MS < now)
    if (renew) {
        if (!pageApps.loading) {
            // the html never waits long for it: without an answer the page is sent without app tags
            pageApps.loading = requestApi({path: PAGE_APPS_PATH, method: 'GET', signal: AbortSignal.timeout(PAGE_APPS_TIMEOUT_MS)})
                .then(response => {
                    if (response.statusCode === 200) {
                        pageApps.map = JSON.parse(response.body.toString('utf8'))
                    } else {
                        throw new Error('status ' + response.statusCode)
                    }
                })
                .catch(error => {
                    console.warn('page apps not loaded', error.message)
                })
                .finally(() => {
                    if (!pageApps.map) {
                        pageApps.map = {}
                    }
                    pageApps.loadedAt = Date.now()
                    pageApps.expires = pageApps.loadedAt + PAGE_APPS_TTL_MS
                    pageApps.loading = null
                })
        }
        if (!pageApps.map || fresh) {
            await pageApps.loading
        }
    }
    return pageApps.map
}

// Same escaping as jsonForScript, but on the bytes of a json text that is embedded unchanged (api
// response): no decode + replace + encode of the long text. '<' only occurs inside json strings, where
// the escape is equivalent. Neither '<' (0x3c) nor the utf-8 bytes of U+2028 / U+2029 can be part of
// another character, so the bytes are replaced directly
const escapedChar = code => Buffer.from('\\u' + code)
const SCRIPT_ESCAPES = [
    [Buffer.from('<'), escapedChar('003c')],
    [Buffer.from([0xe2, 0x80, 0xa8]), escapedChar('2028')],
    [Buffer.from([0xe2, 0x80, 0xa9]), escapedChar('2029')]
]
const jsonBytesForScript = (bytes) => {
    const next = SCRIPT_ESCAPES.map(([search]) => bytes.indexOf(search))
    const parts = []
    let start = 0
    for (;;) {
        // the nearest of the three
        let e = -1
        for (let i = 0; i < next.length; i++) {
            if (next[i] >= 0 && (e < 0 || next[i] < next[e])) {
                e = i
            }
        }
        if (e < 0) {
            break
        }
        const [search, replacement] = SCRIPT_ESCAPES[e]
        parts.push(bytes.subarray(start, next[e]), replacement)
        start = next[e] + search.length
        next[e] = bytes.indexOf(search, start)
    }
    if (parts.length === 0) {
        return bytes
    }
    parts.push(bytes.subarray(start))
    return Buffer.concat(parts)
}

// response of the api with a cmsPage and without errors (graphql puts "errors" before "data")
const PAGE_RESPONSE_START = Buffer.from('{"data":{"cmsPage":{')
const isPageResponse = (body) => body.subarray(0, PAGE_RESPONSE_START.length).equals(PAGE_RESPONSE_START)

// The data of the page as the api has sent it (bytes) - identical to jsonForScript(result.data) once the
// default fetchPolicy is set, but without stringify + decode + encode of the whole page (the api writes its
// response with JSON.stringify and leaves out null fields). null if the response has another shape, then
// the data is serialized as before. Must be called before the default fetchPolicy is set
const DEFAULT_FETCH_POLICY = Buffer.from(',"fetchPolicy":"cache-first"')
const pageDataBytes = (body, result) => {
    const cmsPage = result.data.cmsPage
    const keys = Object.keys(result)
    if (!body || keys[0] !== 'data' || Object.keys(result.data).length !== 1 || Object.keys(cmsPage).length === 0 ||
        // an empty fetchPolicy is replaced in place - not done on the bytes
        (cmsPage.fetchPolicy !== undefined && !cmsPage.fetchPolicy) || !isPageResponse(body)) {
        return null
    }
    // after the data: the other top level fields of the response (e.g. isAuth) - small values
    let end = '}'
    for (let i = keys.length - 1; i > 0; i--) {
        end = ',' + JSON.stringify(keys[i]) + ':' + JSON.stringify(result[keys[i]]) + end
    }
    const endBytes = Buffer.from(end)
    const dataEnd = body.length - endBytes.length
    // the data ('{"data":' = 8 bytes before it) ends with the closing braces of cmsPage and data
    if (dataEnd < PAGE_RESPONSE_START.length + 2 || !body.subarray(dataEnd).equals(endBytes) ||
        body[dataEnd - 1] !== 0x7d || body[dataEnd - 2] !== 0x7d) {
        return null
    }
    const data = body.subarray(8, dataEnd)
    return cmsPage.fetchPolicy === undefined
        // the default becomes the last field of cmsPage - like the property set in parseAndSendFile
        ? Buffer.concat([data.subarray(0, data.length - 2), DEFAULT_FETCH_POLICY, data.subarray(data.length - 2)])
        : data
}

// Cms components at the root of a page template (typically the layout that wraps the whole
// page) are preloaded together with the page and written into the client cache. The Cms
// element loads them with fetchPolicy 'cache-first', so the browser saves a whole GraphQL
// round trip - and the components inside the layout (e.g. a product list) start right away
// instead of after the layout response. LUNUC_PRELOAD_COMPONENTS=false -> old behaviour
const PRELOAD_COMPONENTS_ENABLED = process.env.LUNUC_PRELOAD_COMPONENTS !== 'false'
const MAX_PRELOAD_COMPONENTS = 3
// the html never waits longer than this for a component - a slow one is left out and
// loaded by the browser as before
const PRELOAD_COMPONENTS_TIMEOUT_MS = parseInt(process.env.LUNUC_PRELOAD_COMPONENTS_TIMEOUT_MS) || 300
// host|slug of a page -> slugs of its root components found the last time. With it the
// components are requested in parallel to the page (no extra time to first byte).
// Bounded, the oldest entry is removed first
const PRELOAD_COMPONENTS_MAX_ENTRIES = 2000
const preloadComponentsByPage = new Map()

const rememberPreloadComponents = (key, specs) => {
    const previous = preloadComponentsByPage.get(key)
    if (previous && JSON.stringify(previous) === JSON.stringify(specs)) {
        return
    }
    preloadComponentsByPage.delete(key)
    if (preloadComponentsByPage.size >= PRELOAD_COMPONENTS_MAX_ENTRIES) {
        preloadComponentsByPage.delete(preloadComponentsByPage.keys().next().value)
    }
    preloadComponentsByPage.set(key, specs)
}

// identifies an include / a preloaded component, props = props.$ as json
const includeKey = ({slug, props}) => slug + '|' + (props || '')

// Components that are preloaded into the html are removed from the `includes` of the page
// (option "include" of a Cms component, extensions/cms/util/cmsIncludes.mjs), otherwise they would be
// in the html twice. A marker without data stays, so the client knows that the component is
// in its cache and does not request it again with the next page (meta.includes in withCms.js).
// Returns true if the includes were changed
// preloadedKeys: includeKey of the preloaded components
export const removePreloadedIncludes = (cmsPage, preloadedKeys) => {
    if (!cmsPage || !cmsPage.includes || preloadedKeys.length === 0) {
        return false
    }
    try {
        const includes = JSON.parse(cmsPage.includes)
        if (!Array.isArray(includes)) {
            return false
        }
        let changed = false
        includes.forEach(include => {
            if (include && include.cmsPage && preloadedKeys.indexOf(includeKey(include)) >= 0) {
                include.cmsPage = null
                changed = true
            }
        })
        if (changed) {
            cmsPage.includes = JSON.stringify(includes)
        }
        return changed
    } catch (e) {
        // includes stay as they are
        return false
    }
}

// Cms components at the root of a template (parsed) that are rendered unconditionally, plus the Cms
// components directly inside them (children of the layout, e.g. the content of the page - they are part
// of the page template and are requested right after the layout). Each one requests exactly
// {dynamic: true, slug} - with props.$ also {props}, with urlSensitiv 'full' / true also {query} of the url
// (getGqlVariables in cmsView.mjs) - the same variables (= cache key) the client uses.
// Returns [{slug, query, props}], query = true when the url query belongs to the variables,
// props = props.$ as json (missing without props.$)
const URL_SENSITIV_VALUES = ['full', true]
const preloadSpecOf = (item) => {
    if (!item || item.t !== 'Cms' || !item.p ||
        item.$if !== undefined || item.$is !== undefined || item.$ifexist !== undefined ||
        item.$for !== undefined || item.$loop !== undefined || item.$observe?.waitVisible) {
        return null
    }
    const {props, component, urlSensitiv} = item.p
    // component picker (p.component) before p.slug - same as the client (JsonDom Cms, cmsIncludes)
    const slug = Array.isArray(component) && component.length > 0 ? component[0]?.slug : item.p.slug
    if (typeof slug !== 'string' || !slug || slug.includes('${') || slug.startsWith('@')) {
        return null
    }
    if (props !== undefined && (props === null || typeof props !== 'object')) {
        return null
    }
    // props.$ ends up in the variables (props) - with placeholders it is only known in the browser
    const propsJson = props && props.$ ? JSON.stringify(props.$) : undefined
    if (propsJson && isDynamicValue(propsJson)) {
        return null
    }
    // a templated urlSensitiv is only known in the browser
    if (typeof urlSensitiv === 'string' && isDynamicValue(urlSensitiv)) {
        return null
    }
    const spec = {slug, query: URL_SENSITIV_VALUES.indexOf(urlSensitiv) >= 0}
    if (propsJson) {
        spec.props = propsJson
    }
    return spec
}
// the same component with other props is another component
const isSameSpec = (a, b) => a.slug === b.slug && a.query === b.query && a.props === b.props
const findRootComponents = (json) => {
    const specs = []
    const add = (spec) => {
        if (spec && specs.length < MAX_PRELOAD_COMPONENTS &&
            !specs.some(s => isSameSpec(s, spec))) {
            specs.push(spec)
        }
    }
    const roots = Array.isArray(json) ? json : [json]
    const rootComponents = []
    for (const item of roots) {
        const spec = preloadSpecOf(item)
        if (spec) {
            add(spec)
            rootComponents.push(item)
        }
    }
    // then the components inside them (one level)
    for (const item of rootComponents) {
        const children = Array.isArray(item.c) ? item.c : (item.c && typeof item.c === 'object' ? [item.c] : [])
        children.forEach(child => add(preloadSpecOf(child)))
    }
    return specs
}

// variables of the request of a preloaded component (= cache key of the client)
const preloadComponentVariables = (spec, urlQuery) => {
    const variables = {dynamic: true, slug: spec.slug}
    if (spec.props) {
        variables.props = spec.props
    }
    if (spec.query && urlQuery) {
        variables.query = urlQuery
    }
    return variables
}

// <link> tags (preload / preconnect) in the head of the html, see preloadLinks.mjs.
// LUNUC_PRELOAD_LINKS=false -> old behaviour
const PRELOAD_LINKS_ENABLED = process.env.LUNUC_PRELOAD_LINKS !== 'false'

// What the html of a page needs from its template: the root components that are preloaded with the
// page and the <link> tags for the head - both from one JSON.parse
const NO_TEMPLATE_INFO = {components: [], links: []}
const hasPreloadLinks = (template) => PRELOAD_LINKS_ENABLED && mayContainPreloadLinks(template)

const parseTemplateInfo = (template) => {
    let json
    try {
        json = JSON.parse(template)
    } catch (e) {
        return NO_TEMPLATE_INFO
    }
    return {
        components: template.indexOf('"Cms"') >= 0 ? findRootComponents(json) : [],
        links: hasPreloadLinks(template) ? findTemplatePreloadLinks(json) : []
    }
}

// The result only depends on the template, so it is kept per template: the template is then not
// parsed again on every request of the page. The key is the template itself - a changed template
// is a different key, nothing has to be invalidated. LRU, bounded by entries and by the total
// length of the templates (they are the keys); a very long template is parsed as before.
const PRELOAD_TEMPLATE_MEMO_MAX_ENTRIES = 200
const PRELOAD_TEMPLATE_MEMO_MAX_CHARS = 4 * 1024 * 1024
const PRELOAD_TEMPLATE_MEMO_MAX_TEMPLATE_CHARS = 512 * 1024
const preloadTemplateMemo = new Map()
let preloadTemplateMemoChars = 0

const getTemplateInfo = (template) => {
    if (!template || typeof template !== 'string' ||
        (template.indexOf('"Cms"') < 0 && !hasPreloadLinks(template))) {
        return NO_TEMPLATE_INFO
    }
    if (template.length > PRELOAD_TEMPLATE_MEMO_MAX_TEMPLATE_CHARS) {
        return parseTemplateInfo(template)
    }
    let info = preloadTemplateMemo.get(template)
    if (info) {
        // re-insert: the first key of the Map is always the least recently used one
        preloadTemplateMemo.delete(template)
    } else {
        info = parseTemplateInfo(template)
        preloadTemplateMemoChars += template.length
    }
    preloadTemplateMemo.set(template, info)
    while (preloadTemplateMemo.size > PRELOAD_TEMPLATE_MEMO_MAX_ENTRIES || preloadTemplateMemoChars > PRELOAD_TEMPLATE_MEMO_MAX_CHARS) {
        const oldest = preloadTemplateMemo.keys().next().value
        preloadTemplateMemo.delete(oldest)
        preloadTemplateMemoChars -= oldest.length
    }
    return info
}

// a copy, so a caller can never change the kept result: [{slug, query, props}]
export const findPreloadComponents = (template) => getTemplateInfo(template).components.map(spec => ({...spec}))

// Root components of a preloaded component (e.g. the layout, when the page only consists of a component that
// brings its own layout) - without those it already returns itself (option "include").
// Kept for a minute per component, its response is not parsed on every request
const NESTED_COMPONENTS_TTL_MS = 60000
const NESTED_COMPONENTS_MAX_ENTRIES = 200
const nestedComponentsCache = new Map()
export const findNestedPreloadComponents = (key, body) => {
    const now = Date.now()
    let entry = nestedComponentsCache.get(key)
    if (!entry || entry.expires < now) {
        let specs = []
        // cheap check first: most components have no other component in their template
        if (body.indexOf('\\"Cms\\"') >= 0) {
            const {template, includes} = JSON.parse(body.toString('utf8')).data.cmsPage
            const included = includes ? JSON.parse(includes).map(includeKey) : []
            specs = getTemplateInfo(template).components.filter(spec => included.indexOf(includeKey(spec)) < 0)
        }
        if (!entry && nestedComponentsCache.size >= NESTED_COMPONENTS_MAX_ENTRIES) {
            nestedComponentsCache.delete(nestedComponentsCache.keys().next().value)
        }
        entry = {specs, expires: now + NESTED_COMPONENTS_TTL_MS}
        nestedComponentsCache.set(key, entry)
    }
    return entry.specs
}

// <link> tags for the head of a page: from the templates of the page and of its preloaded components
// (LCP image, logo of the layout) and from their styles (web fonts - usually in the style of the layout).
// Per request: memo lookup of the template + scan of the page style, the texts of the components
// are only scanned again after a minute (componentHeadInfo)
const headPreloadLinks = (cmsPage, hostKey, componentSlugs, componentBodies) => {
    if (!PRELOAD_LINKS_ENABLED) {
        return ''
    }
    let fontUrls = findFontCssUrls(cmsPage.style),
        links = getTemplateInfo(cmsPage.template).links
    for (let i = 0; i < componentBodies.length; i++) {
        if (componentBodies[i]) {
            // links of the page first: the LCP image is usually in the page, not in the layout
            const info = componentHeadInfo(hostKey + '|' + componentSlugs[i], componentBodies[i])
            fontUrls = fontUrls.concat(info.fontUrls)
            links = links.concat(info.links)
        }
    }
    return limitTemplateLinks(links).join('') + fontPreloadLinks(fontUrls)
}

const {UPLOAD_DIR} = config
const ROOT_DIR = path.resolve()
const ABS_UPLOAD_DIR = path.join(ROOT_DIR, UPLOAD_DIR)

const LUNUC_SERVER_NODES = process.env.LUNUC_SERVER_NODES || ''
// Fallback server for uploads that don't exist locally.
// Fallback for uploads that are missing here: url of the upload folder of a backup server,
// the file name is appended - e.g. http://100.97.178.113/lunucserver/vmi2319914.contaboserver.net/webroot/uploads
// A file found there is stored here again and logged (hook UploadedFileFromBackupServer)
const LUNUC_BACKUP_SERVER_URL = (process.env.LUNUC_BACKUP_SERVER_URL || '').replace(/\/+$/, '')

const API_PORT = (process.env.API_PORT || process.env.LUNUC_API_PORT || 3000)

// Timeout for fetching files from other server nodes.
// Without it a dead node would stall the client for the full TCP timeout (60s+).
const REMOTE_FILE_TIMEOUT_MS = 5000

/**
 * Non-blocking replacement for fs.statSync in try/catch: resolves with the
 * stats or null if the file doesn't exist / isn't accessible. Runs on the
 * libuv threadpool so the event loop keeps serving other requests while
 * the disk is busy (relevant on cold cache / slow storage / high load).
 */
export const statSafe = async (file) => {
    try {
        return await fs.promises.stat(file)
    } catch (e) {
        return null
    }
}

const downloadUrl = (url, timeoutMs = REMOTE_FILE_TIMEOUT_MS) => {
    return new Promise((resolve) => {
        const request = (url.startsWith('https:') ? https : http).get(url, {timeout: timeoutMs})
        request.on('response', (response) => {
            resolve(response)
        })
        request.on('timeout', () => {
            request.destroy()
            resolve({error: new Error(`timeout after ${timeoutMs}ms: ${url}`)})
        })
        request.on('error', (error) => {
            resolve({error})
        })
    })
}

/**
 * Streams a remote response to the client and simultaneously persists it locally.
 * Writes to a temp file first and renames atomically on success, so an aborted
 * transfer never leaves a partial file behind that would later be served as valid.
 */
// HEAD must answer with the headers only. A body stream piped into a HEAD
// response is never drained over HTTP/2 (the stream is already closed after
// the headers) - the pipe stalls forever and leaks the open file descriptor
// and the response. Callers send the identical headers and then end here.
export const isHeadRequest = (req) => req && req.method === 'HEAD'

const streamAndPersist = (response, baseResponse, filename, req) => {
    const passStream = new PassThrough()
    response.pipe(passStream)
    if (isHeadRequest(req)) {
        // no body for HEAD - the file is still persisted locally
        baseResponse.end()
    } else {
        passStream.pipe(baseResponse)
    }

    const tmpFilename = `${filename}.tmp${process.pid}`
    const file = fs.createWriteStream(tmpFilename)
    passStream.pipe(file)

    file.on('finish', () => {
        fs.rename(tmpFilename, filename, err => {
            if (err) {
                fs.unlink(tmpFilename, () => {})
            }
        })
    })
    file.on('error', () => {
        fs.unlink(tmpFilename, () => {})
    })
    response.on('error', () => {
        file.destroy()
        fs.unlink(tmpFilename, () => {})
    })
    response.on('aborted', () => {
        file.destroy()
        fs.unlink(tmpFilename, () => {})
    })
}

// A response that is not used (status != 200) must still be consumed,
// otherwise its socket stays busy until the response is garbage collected.
// downloadUrl resolves with a plain {error} object on errors - nothing to drain then.
const drainUnusedResponse = (response) => {
    if (response && !response.error && typeof response.resume === 'function') {
        response.resume()
    }
}

// name: file name inside the upload dir, isPrivate: stored as private<name> (only for users with access)
export const getFileFromOtherServer = async (urlPath, filename, baseResponse, req, {name, isPrivate} = {}) => {

    const remoteAdr = clientAddress(req),
        gatewayIp = await getGatewayIp()

    if (LUNUC_SERVER_NODES) {
        const servers = LUNUC_SERVER_NODES.split(',')
        for (const server of servers) {
            if (server.indexOf(remoteAdr) < 0 && server.indexOf(gatewayIp) < 0) {
                const url = server + urlPath
                console.log('load from ' + url + ' - ' + remoteAdr)
                const response = await downloadUrl(url)
                if (!response.error && response.statusCode == 200) {
                    streamAndPersist(response, baseResponse, filename, req)
                    return true
                }
                drainUnusedResponse(response)
            }
        }
    }

    // backup server - a private file may be stored there under the private or the public name
    if (LUNUC_BACKUP_SERVER_URL && name) {
        const names = isPrivate ? ['private' + name, name] : [name]
        for (const remoteName of names) {
            const backupUrl = LUNUC_BACKUP_SERVER_URL + '/' + remoteName.split('/').map(encodeURIComponent).join('/')
            console.log('load from backup server - ' + backupUrl)
            const response = await downloadUrl(backupUrl)
            if (!response.error && response.statusCode == 200) {
                streamAndPersist(response, baseResponse, filename, req)
                Hook.call('UploadedFileFromBackupServer', {name, url: backupUrl, filename, isPrivate: !!isPrivate})
                return true
            }
            drainUnusedResponse(response)
        }
    }

    return false
}


// Server-Timing for static files (diagnostic only). Hooks writeHead once per
// response and appends the timings at the moment the headers are sent, so
// every path (200/304/br/gzip/raw/range) is covered without touching it.
const trackStaticFileTiming = (req, res) => {
    if (!SERVER_TIMING_ENABLED || res._lunucFileTiming || typeof res.writeHead !== 'function') {
        return null
    }
    const t = {start: performance.now(), stat: 0, prep: 0, sendStart: 0}
    res._lunucFileTiming = t
    try {
        const originalWriteHead = res.writeHead
        res.writeHead = function (...args) {
            try {
                // only when headers are passed as object (or not at all) -
                // mixing setHeader with raw header arrays is not allowed
                const last = args[args.length - 1]
                if (!Array.isArray(last) && !this.headersSent) {
                    const now = performance.now()
                    const entries = []
                    if (req._lunucStartTime !== undefined) {
                        entries.push(timingEntry('server-pre', t.start - req._lunucStartTime))
                    }
                    entries.push(timingEntry('file-stat', t.stat))
                    entries.push(timingEntry('file-prep', t.prep))
                    if (t.sendStart) {
                        const enc = last && typeof last === 'object' ? last['Content-Encoding'] : undefined
                        entries.push(timingEntry('file-send', now - t.sendStart, enc || 'raw'))
                    }
                    entries.push(timingEntry('file-total', now - t.start))
                    if (req._lunucStartTime !== undefined) {
                        entries.push(timingEntry('server-total', now - req._lunucStartTime))
                    }
                    const el = eventLoopEntry('server-eventloop')
                    if (el) {
                        entries.push(el)
                    }
                    const current = this.getHeader('Server-Timing')
                    const value = entries.join(', ')
                    this.setHeader('Server-Timing', current ? current + ', ' + value : value)
                }
            } catch (e) {
                // timing must never break a response
            }
            res.writeHead = originalWriteHead
            return originalWriteHead.apply(this, args)
        }
        t.restore = () => {
            res.writeHead = originalWriteHead
            res._lunucFileTiming = undefined
        }
    } catch (e) {
        return null
    }
    return t
}

export const sendFileFromDir = async (req, res, {
    send404 = false,
    filename,
    fileStat, // optional: stats of filename if the caller already has them (saves a stat call)
    indexFiles, // e.g. ['index.html', 'index.htm']
    headers = {},
    parsedUrl,
    neverCompress = false,
    cacheControl = 'public, max-age=31536000' /* default: long cache for immutable assets */
}) => {

    const fileTiming = trackStaticFileTiming(req, res)
    let statMain = fileStat || await statSafe(filename)
    if (fileTiming) {
        fileTiming.stat = performance.now() - fileTiming.start
    }
    let mimeType

    // If the path points to a directory, try each indexFiles candidate in order
    if (statMain && indexFiles && indexFiles.length && statMain.isDirectory()) {
        let resolved = null
        for (const candidate of indexFiles) {
            const indexPath = path.join(filename, candidate)
            const indexStat = await statSafe(indexPath)
            if (indexStat && indexStat.isFile()) {
                resolved = {filename: indexPath, stat: indexStat}
                break
            }
        }
        if (resolved) {
            filename = resolved.filename
            statMain = resolved.stat
            mimeType = 'text/html'
        } else {
            statMain = null // no matching index file -> fall through to 404 handling
        }
    }

    if (statMain && statMain.isFile()) {

        // Check if there is a modified image
        // statMain: lets resizeImage regenerate variants of a replaced source file (no extra stat)
        let modImage = await resizeImage(parsedUrl, req, filename, statMain)
        if (modImage.exists) {
            filename = modImage.filename
        }

        // Check if there is a modified video
        let transcodeOptions = transcodeVideoOptions(parsedUrl, filename)
        if (transcodeOptions && transcodeOptions.exists) {
            console.log(`stream from modified file ${transcodeOptions.filename}`)
            filename = transcodeOptions.filename
        }

        // Reuse the initial stat unless filename was swapped to a variant
        let stat
        if (modImage.exists || (transcodeOptions && transcodeOptions.exists)) {
            // an existing image variant comes with its stats (resizeImage has just read them)
            stat = modImage.stat && filename === modImage.filename ? modImage.stat : await statSafe(filename)
            if (!stat) {
                sendError(res, 404)
                return true
            }
        } else {
            stat = statMain
        }

        // Quote the etag once and reuse it everywhere. The browser echoes the
        // etag back exactly as sent (including quotes) in the If-None-Match header,
        // so the comparison must be done against the quoted value.
        const etag = `"${createSimpleEtag({content: filename, stats: stat})}"`
        if (fileTiming) {
            fileTiming.prep = performance.now() - fileTiming.start - fileTiming.stat
        }

        if (req.headers['if-none-match'] === etag) {
            // native http.ServerResponse - res.status() is Express-only.
            // Re-send validators so the cached entry stays fresh.
            res.writeHead(304, {
                'ETag': etag,
                'Cache-Control': headers['Cache-Control'] || cacheControl,
                'Last-Modified': stat.mtime.toUTCString()
            })
            res.end()
            return true
        }
        if(!mimeType){
            mimeType = parsedUrl ? MimeType.takeOrDetect(modImage.mimeType, parsedUrl) : MimeType.detectByFileName(filename)
        }

        const headersExtended = {
            'Vary': 'Accept-Encoding',
            'Last-Modified': stat.mtime.toUTCString(),
            'Cache-Control': cacheControl,
            'Content-Length': stat.size,
            'Content-Type': mimeType,
            'ETag': etag,
            ...headers
        }

        // Connection header is forbidden on HTTP/2 (connection-specific headers)
        if (req.httpVersion !== '2.0') {
            headersExtended['Connection'] = 'Keep-Alive'
        }

        if (fileTiming) {
            fileTiming.sendStart = performance.now()
        }
        if (transcodeOptions && !transcodeOptions.exists) {
            await transcodeAndStreamVideo({options: transcodeOptions, headers: headersExtended, req, res, filename})
        } else {
            await sendFile(req, res, {headers: headersExtended, filename, fileStat: stat, neverCompress, statusCode: 200})
        }
        return true
    } else if (send404) {
        sendError(res, 404)
        return false
    }
    // nothing sent - remove the timing hook so a fallback response of the
    // caller is not tagged with file timings
    if (fileTiming && fileTiming.restore) {
        fileTiming.restore()
    }
    return false
}


// module level - prevents parallel requests from starting the expensive
// Q11 cache build twice for the same file
const inFlightCompressions = new Set()

// Upper bound for concurrent background cache builds (brotli Q11 / gzip 9).
// They run in the libuv threadpool (4 threads by default) together with ALL
// async fs calls - without a limit a crawler hitting many new urls queues a
// Q11 build per url and the stat/read of every other request waits behind
// them. Above the limit the build is just skipped: the request itself is
// served with the fast compression as before, a later request builds the file.
// LUNUC_MAX_BACKGROUND_COMPRESSIONS=0 -> no limit (old behaviour)
const MAX_BACKGROUND_COMPRESSIONS = (() => {
    const v = parseInt(process.env.LUNUC_MAX_BACKGROUND_COMPRESSIONS)
    return isNaN(v) ? 2 : v
})()

const FAST_BROTLI_QUALITY = 4
const CACHE_BROTLI_QUALITY = 11

const brotliOptions = (quality, size) => {
    const params = {
        [zlib.constants.BROTLI_PARAM_QUALITY]: quality
    }
    // SIZE_HINT must be a number - guard against undefined stat
    if (typeof size === 'number' && size > 0) {
        params[zlib.constants.BROTLI_PARAM_SIZE_HINT] = size
    }
    return {params}
}

// pipe() only unpipes when the response closes early (client abort, e.g. a
// video seek or a navigation): the source streams stay paused and keep their
// file descriptor and buffers until they are garbage collected. Destroying
// them on 'close' releases them right away. After a completed response the
// sources have already ended, so this is a no-op then.
const destroyOnResponseClose = (res, ...streams) => {
    res.once('close', () => {
        for (const stream of streams) {
            if (!stream.destroyed) {
                stream.destroy()
            }
        }
    })
}

export const sendFile = async (req, res, {headers, filename, fileStat, neverCompress = false, statusCode = 200}) => {
    let acceptEncoding = req.headers['accept-encoding'] || ''

    if (!neverCompress && !MimeType.inCompressible(headers['Content-Type'])) {
        // TODO make it configurable
        neverCompress = true
    }
    try {
        const statsMainFile = fileStat || await statSafe(filename)
        if (!statsMainFile) {
            console.error('sendFile: file not found ' + filename)
            sendError(res, 404)
            return
        }

        if (!headers['Last-Modified']) {
            headers['Last-Modified'] = statsMainFile.mtime.toUTCString()
        }

        /**
         * returns the stats of the compressed sibling if it exists and is at
         * least as new as the main file (i.e. the cache is still valid),
         * otherwise null. One stat call instead of two, non-blocking.
         */
        const statCompressedIfValid = async (compressedFile) => {
            const s = await statSafe(compressedFile)
            if (s && s.mtime >= statsMainFile.mtime) {
                return s
            }
            return null
        }

        /**
         * Serves THIS request with fast compression (low latency), and builds
         * the max-quality cached version in the background so all subsequent
         * requests get the optimally compressed file.
         */
        const streamCompressAndCache = (encoding, fileExt) => {
            delete headers['Content-Length']
            res.writeHead(statusCode, {...headers, 'Content-Encoding': encoding})

            if (isHeadRequest(req)) {
                res.end()
            } else {
                // 1. fast compression for the waiting client
                const fastCompressor = encoding === 'br'
                    ? zlib.createBrotliCompress(brotliOptions(FAST_BROTLI_QUALITY, statsMainFile.size))
                    : zlib.createGzip({level: 6})

                const fileStream = fs.createReadStream(filename)
                fileStream.pipe(fastCompressor).pipe(res)
                destroyOnResponseClose(res, fileStream, fastCompressor)
                fileStream.on('error', (err) => {
                    console.error('sendFile: read error', filename, err)
                    res.destroy()
                })
            }

            // 2. max-quality cache build in the background (nobody waits for it)
            const cacheKey = filename + fileExt
            if (inFlightCompressions.has(cacheKey) ||
                (MAX_BACKGROUND_COMPRESSIONS > 0 && inFlightCompressions.size >= MAX_BACKGROUND_COMPRESSIONS)) {
                return
            }
            inFlightCompressions.add(cacheKey)

            const tmpFile = `${cacheKey}.tmp${process.pid}`
            const slowCompressor = encoding === 'br'
                ? zlib.createBrotliCompress(brotliOptions(CACHE_BROTLI_QUALITY, statsMainFile.size))
                : zlib.createGzip({level: 9})

            const cacheRead = fs.createReadStream(filename)
            const writeStream = fs.createWriteStream(tmpFile)
            cacheRead.pipe(slowCompressor).pipe(writeStream)

            writeStream.on('finish', () => {
                // atomic rename - concurrent readers never see a partial file
                fs.rename(tmpFile, cacheKey, err => {
                    if (err) {
                        fs.unlink(tmpFile, () => {})
                    }
                    inFlightCompressions.delete(cacheKey)
                })
            })
            const cleanup = (err) => {
                if (err) {
                    console.error('sendFile: cache build error', cacheKey, err)
                }
                // pipe() does not propagate errors: close all three streams,
                // otherwise the tmp file stays open and - more important since
                // the concurrency limit - the slot is never released
                cacheRead.destroy()
                slowCompressor.destroy()
                writeStream.destroy()
                fs.unlink(tmpFile, () => {})
                inFlightCompressions.delete(cacheKey)
            }
            writeStream.on('error', cleanup)
            cacheRead.on('error', cleanup)
            slowCompressor.on('error', cleanup)
        }

        if (!neverCompress && acceptEncoding.match(/\bbr\b/)) {

            const brStats = await statCompressedIfValid(filename + '.br')
            if (brStats) {
                // pre-compressed br version is available - serve it directly
                res.writeHead(statusCode, {...headers, 'Content-Length': brStats.size, 'Content-Encoding': 'br'})
                if (isHeadRequest(req)) {
                    res.end()
                } else {
                    const fileStream = fs.createReadStream(filename + '.br')
                    fileStream.on('error', (err) => console.error('sendFile: Stream error:', err))
                    fileStream.pipe(res)
                    destroyOnResponseClose(res, fileStream)
                }
            } else {
                streamCompressAndCache('br', '.br')
            }

        } else if (!neverCompress && acceptEncoding.match(/\bgzip\b/)) {

            const gzStats = await statCompressedIfValid(filename + '.gz')
            if (gzStats) {
                // pre-compressed gz version is available - serve it directly
                res.writeHead(statusCode, {...headers, 'Content-Length': gzStats.size, 'Content-Encoding': 'gzip'})
                if (isHeadRequest(req)) {
                    res.end()
                } else {
                    const fileStream = fs.createReadStream(filename + '.gz')
                    fileStream.on('error', (err) => console.error('sendFile: Stream error:', err))
                    fileStream.pipe(res)
                    destroyOnResponseClose(res, fileStream)
                }
            } else {
                streamCompressAndCache('gzip', '.gz')
            }

        } else {
            // note: deflate branch removed intentionally - every client that
            // supports deflate also supports gzip

            let streamOption
            if (isMimeTypeStreamable(headers['Content-Type'])) {

                streamOption = extendHeaderWithRange(headers, req, statsMainFile)
                //delete headers.ETag
                //delete headers['Cache-Control']
                if (streamOption) {
                    statusCode = 206
                }
            }

            res.writeHead(statusCode, {
                'Content-Length': statsMainFile.size,
                ...headers
            })

            if (isHeadRequest(req)) {
                res.end()
            } else {
                const fileStream = fs.createReadStream(filename, streamOption)
                fileStream.on('error', (err) => console.error('sendFile: Stream error:', err))
                fileStream.pipe(res).on('error', (err) => console.error('sendFile: Pipe error:', err))
                destroyOnResponseClose(res, fileStream)
            }

        }
    } catch (err) {
        // note: this catches more than missing files (e.g. zlib option errors),
        // so log the actual error instead of claiming the file doesn't exist
        console.error('sendFile: failed for ' + filename, err)
        sendError(res, 404)
    }
}

export const sendError = (res, code, msg = '') => {
    if (!msg) {
        if (code === 404) {
            msg = 'Not Found'
        } else if (code === 403) {
            msg = 'Not Allowed'
        } else if (code === 429) {
            msg = 'Too Many Requests. Please try again later.'
        }
    }

    try {
        res.writeHead(code, {'Content-Type': 'text/plain'})
        res.write(`${code} ${msg}\n`)
        res.end()
    } catch (e) {
        console.error(`Error sending error: ${e.message}`)
    }
}


// 103 Early Hints: the index html is only sent once the api preload is done, so the browser discovers
// the main bundle late. With the hint it already loads the bundle while the api is working.
// - only HTTP/2 and newer: browsers ignore a 103 over HTTP/1.1 and old HTTP/1.1 clients may not
//   cope with an interim response
// - the url is taken from the script tag of the index file itself, so it always matches the request
//   of the page (otherwise the bundle would be loaded twice). No such tag -> no hint
// LUNUC_EARLY_HINTS=false -> old behaviour
const EARLY_HINTS_ENABLED = process.env.LUNUC_EARLY_HINTS !== 'false'
const RE_MAIN_BUNDLE_SCRIPT = /<script\b[^>]*\bsrc="(\/main\.bundle\.js[^"\s<>]*)"[^>]*>/
// attributes that change how the script is requested - a plain preload would not match it
const RE_SCRIPT_FETCH_ATTRIBUTES = /\b(crossorigin|integrity|nomodule|type="module")/
export const getEarlyHintLink = (html) => {
    const match = RE_MAIN_BUNDLE_SCRIPT.exec(html)
    if (!match || RE_SCRIPT_FETCH_ATTRIBUTES.test(match[0])) {
        return null
    }
    return `<${match[1]}>; rel=preload; as=script`
}
const sendEarlyHints = (req, res, link) => {
    if (EARLY_HINTS_ENABLED && link && req.httpVersionMajor >= 2 && req.method === 'GET' &&
        !res.headersSent && typeof res.writeEarlyHints === 'function') {
        try {
            res.writeEarlyHints({link})
        } catch (e) {
            // only a hint - the response is sent as usual
            console.warn('early hints not sent', e.message)
        }
    }
}

// Icon and manifest links of the index html get ?v=<mtime of the hostrule file>. iOS keeps a home
// screen icon per icon url - without a new url a replaced favicon (system/hostrules) was never picked up.
// Only for hostrules with own files (fileMapping), the default files only change with a build.
// The mtime is cached per file for a short time - no stat per request
const RE_ICON_LINK = /(<link\b[^>]*\bhref="\/(?:favicon|apple-touch-icon)[^"?]*)"/g
const RE_HAS_ICON_LINK = /<link\b[^>]*\bhref="\/(?:favicon|apple-touch-icon)[^"?]*"/
const RE_MANIFEST_LINK = /(<link\b[^>]*\bhref="\/manifest\.json)(?:\?[^"]*)?"/
const RE_HAS_MANIFEST_LINK = /<link\b[^>]*\brel=["']?manifest\b/
const LINK_VERSION_TTL_MS = 60000
const LINK_CONTENT_CACHE_MAX = 20
const ICON_URL_PATHS = ['/favicon-192x192.png', '/favicon.ico']
const MANIFEST_URL_PATHS = ['/manifest.json']

// Keyed by the fileMapping object: it is stable as long as the hostrule is not reloaded. Subdomain
// hostrules are a new object per request ({...hostrule, ...subDomain}), but they share the
// fileMapping object of the subdomain entry -> one entry per (sub)domain, gone with a reload
const linkVersionsCache = new WeakMap()

const resolveMappedFile = (hostrule, urlPaths) => {
    for (const urlPath of urlPaths) {
        const mapped = hostrule.fileMapping[urlPath]
        if (mapped) {
            return mapped.startsWith(config.UPLOAD_URL + '/') ? publicUploadPath(mapped) : path.join(hostrule._basedir, mapped)
        }
    }
    return null
}

const fileVersion = (stat) => stat ? Math.floor(stat.mtimeMs).toString(36) : ''

// {icon, manifest, key} versions of the hostrule files, null if the hostrule has none of them.
// The files are resolved once, the mtimes checked at most every LINK_VERSION_TTL_MS
const getLinkVersions = async (hostrule) => {
    const fileMapping = hostrule && hostrule._basedir && hostrule.fileMapping
    if (!fileMapping) {
        return null
    }
    let entry = linkVersionsCache.get(fileMapping)
    if (!entry) {
        entry = {
            iconFile: resolveMappedFile(hostrule, ICON_URL_PATHS),
            manifestFile: resolveMappedFile(hostrule, MANIFEST_URL_PATHS),
            icon: '', manifest: '', key: '', expires: 0
        }
        linkVersionsCache.set(fileMapping, entry)
    }
    if (!entry.iconFile && !entry.manifestFile) {
        return null
    }
    const now = Date.now()
    if (entry.expires < now) {
        // set first: parallel requests use the current versions instead of starting another stat
        entry.expires = now + LINK_VERSION_TTL_MS
        const [iconStat, manifestStat] = await Promise.all([
            entry.iconFile ? statSafe(entry.iconFile) : null,
            entry.manifestFile ? statSafe(entry.manifestFile) : null
        ])
        entry.icon = fileVersion(iconStat)
        entry.manifest = fileVersion(manifestStat)
        entry.key = entry.icon + '|' + entry.manifest
    }
    return entry
}

// index html with versioned icon/manifest links. The result is cached on the template data (a
// reloaded template is a new object) per version combination -> the regex runs once per change
const applyLinkVersions = (data, versions) => {
    if (!versions || (!versions.manifest && !(versions.icon && data.hasIconLinks))) {
        return data.content
    }
    if (!data.linkContent) {
        data.linkContent = new Map()
    }
    let content = data.linkContent.get(versions.key)
    if (content === undefined) {
        content = data.content
        if (versions.icon && data.hasIconLinks) {
            content = content.replace(RE_ICON_LINK, `$1?v=${versions.icon}"`)
        }
        // without a manifest link JsonDom creates one in the browser (page title as name) and the
        // manifest.json of the hostrule (name, short_name, ...) is never used -> add it
        if (versions.manifest) {
            content = data.hasManifestLink
                ? content.replace(RE_MANIFEST_LINK, `$1?v=${versions.manifest}"`)
                : content.replace('</head>', `<link rel="manifest" href="/manifest.json?v=${versions.manifest}">\n</head>`)
        }
        if (data.linkContent.size >= LINK_CONTENT_CACHE_MAX) {
            data.linkContent.clear()
        }
        data.linkContent.set(versions.key, content)
    }
    return content
}

// ---------------------------------------------------------------------------------------------
// Link preview (Telegram, WhatsApp, iMessage, Slack ...): these crawlers don't run javascript, so
// title, description and image have to be in the html of the server. Name and description of the page
// win (headMeta.mjs), these are the values for the rest of the domain: hostrule
// (system/hostrules: metaTitle, metaDescription, metaImage) - empty = name / description of the
// manifest.json of the hostrule and its app icon. Only for hostrules with one of these values or metaAuto. Existing tags of the template are replaced.
// Cached per (sub)domain like the link versions, the manifest is read at most every SHARE_META_TTL_MS
const SHARE_META_TTL_MS = 60000
const SHARE_META_ICON_PATHS = ['/favicon-512x512.png', '/favicon-192x192.png', '/apple-touch-icon.png']
const shareMetaCache = new WeakMap()

const readManifestSafe = async (file) => {
    if (!file) {
        return {}
    }
    try {
        const json = JSON.parse(await fs.promises.readFile(file, 'utf8'))
        return json && json.constructor === Object ? json : {}
    } catch (e) {
        return {}
    }
}

const getShareMeta = async (hostrule) => {
    // opt-in per hostrule: other domains keep the tags of their template
    if (!hostrule || (!hostrule.metaTitle && !hostrule.metaDescription && !hostrule.metaImage && hostrule.metaAuto !== true)) {
        return null
    }
    const cacheKey = hostrule.fileMapping || hostrule
    const cache = hostrule.fileMapping ? shareMetaCache : null
    let entry = cache ? cache.get(cacheKey) : null
    const now = Date.now()
    const source = (hostrule.metaTitle || '') + '|' + (hostrule.metaDescription || '') + '|' + (hostrule.metaImage || '')
    if (!entry || entry.expires < now || entry.source !== source) {
        let manifest = {}, icon = ''
        if (hostrule.fileMapping && hostrule._basedir) {
            manifest = await readManifestSafe(resolveMappedFile(hostrule, MANIFEST_URL_PATHS))
            for (const iconPath of SHARE_META_ICON_PATHS) {
                if (hostrule.fileMapping[iconPath]) {
                    icon = iconPath
                    break
                }
            }
            if (!icon && Array.isArray(manifest.icons)) {
                // biggest png of the manifest (svg is not shown by most crawlers)
                const png = manifest.icons.filter(i => i && typeof i.src === 'string' && (i.type === 'image/png' || /\.png(\?|$)/i.test(i.src)))
                    .sort((a, b) => (parseInt(b.sizes) || 0) - (parseInt(a.sizes) || 0))[0]
                icon = png ? png.src : ''
            }
        }
        const str = (v, max) => typeof v === 'string' ? v.trim().substring(0, max) : ''
        entry = {
            expires: now + SHARE_META_TTL_MS,
            source,
            title: str(hostrule.metaTitle, 200) || str(manifest.name, 200),
            description: str(hostrule.metaDescription, 500) || str(manifest.description, 500),
            image: str(hostrule.metaImage, 1000) || icon
        }
        if (cache) {
            cache.set(cacheKey, entry)
        }
    }
    return entry.title || entry.description || entry.image ? entry : null
}

// Template with everything that is the same for all requests of a (sub)domain (headMeta.mjs). Kept on the
// template data like linkContent (a reloaded template is a new object). The key holds all values that go
// into the html, so a changed hostrule or icon is a new key
const HEAD_CACHE_MAX = 20
const getPreparedHead = (data, hostrule, versions, hasShareMeta) => {
    // <meta name="author"> of the hostrule (system/hostrules, field "Autor"), also for crawlers without javascript
    const author = hostrule && typeof hostrule.author === 'string' ? hostrule.author.trim().substring(0, 200) : '',
        appHead = appHeadContent(hostrule),
        key = (versions ? versions.key : '') + '\n' + hasShareMeta + '\n' + author + '\n' + appHead
    if (!data.heads) {
        data.heads = new Map()
    }
    let head = data.heads.get(key)
    if (!head) {
        head = prepareHead(applyLinkVersions(data, versions).replace(HEAD_DATA_PLACEHOLDER, appHead), {author, hasShareMeta})
        if (data.heads.size >= HEAD_CACHE_MAX) {
            data.heads.clear()
        }
        data.heads.set(key, head)
    }
    return head
}

// a changed index html is active after at most this time
const INDEX_TEMPLATE_CHECK_MS = 1000

const PRELOAD_DATA_PLACEHOLDER = '<%=preloadData%>'
const APP_DATA_PLACEHOLDER = '<%=appData%>'
const HEAD_DATA_PLACEHOLDER = '<%=appHead%>'

// "appColor" of the hostrule json: color of the loading animation (util/appLoader.css, css variable).
// Written into the html -> only a plain color value. Before htmlHead, which can still override it
const RE_CSS_COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d\s.,%/]+\))$/i
const appHeadContent = (hostrule) => {
    if (!hostrule) {
        return ''
    }
    const color = hostrule.appColor
    return (typeof color === 'string' && RE_CSS_COLOR.test(color) ? `<style>:root{--lunuc-loader-color:${color}}</style>` : '') +
        (hostrule.htmlHead || '')
}
export const parseAndSendFile = async (req, res, {filename, headers, statusCode, parsedUrl, remoteAddress, host, hostrule, isBot, cspNonce}) => {


    let data = Cache.get('IndexFile' + filename)

    // reload the template when there is no cache entry yet or the file on disk has changed.
    // The file is checked at most every INDEX_TEMPLATE_CHECK_MS (no stat per request)
    const now = Date.now()
    let currentStat
    if (data && data.checkedAt + INDEX_TEMPLATE_CHECK_MS < now) {
        data.checkedAt = now
        currentStat = await statSafe(filename)
        if (currentStat && (currentStat.mtimeMs !== data.mtimeMs || currentStat.size !== data.size)) {
            data = null
        }
    }

    if (!data) {
        data = {checkedAt: now}
        try {
            if (!currentStat) {
                currentStat = await fs.promises.stat(filename)
            }
            data.content = await fs.promises.readFile(filename, 'utf8')
        } catch (err) {
            console.error(`parseAndSendFile: ${filename} does not exist`, err)
            sendError(res, 404)
            return
        }
        // mtime of the file (Last-Modified), not the time the template was loaded
        data.mtime = currentStat.mtime
        data.mtimeMs = currentStat.mtimeMs
        data.size = currentStat.size
        data.earlyHintLink = getEarlyHintLink(data.content)
        data.hasIconLinks = RE_HAS_ICON_LINK.test(data.content)
        data.hasManifestLink = RE_HAS_MANIFEST_LINK.test(data.content)
        data.hasAppData = data.content.indexOf(APP_DATA_PLACEHOLDER) >= 0
        Cache.set('IndexFile' + filename, data)
    }

    /*

        Add meta data to the html head with the placeholder HEAD_DATA_PLACEHOLDER:
        <meta name="theme-color" content="${APP_COLOR}">
        <meta name="author" content="lunuc.com">
    */
    const shareMeta = await getShareMeta(hostrule),
        head = getPreparedHead(data, hostrule, await getLinkVersions(hostrule), !!shareMeta)
    let finalContent = applyNonce(head, cspNonce).replace('<%=encodedUrl%>', encodeURIComponent(parsedUrl.href))

    // title and meta tags, once per response: with the page as soon as it is loaded, otherwise (editor,
    // error) with the values of the domain
    let hasHeadTags = false
    const setHeadTags = (cmsPage, lang, tags) => {
        if (hasHeadTags) {
            return
        }
        hasHeadTags = true
        const proto = req.socket && req.socket.encrypted ? 'https' : String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim()
        finalContent = addHeadTags(finalContent, {
            page: getPageMeta(cmsPage, lang),
            share: shareMeta,
            isEntryUrl: parsedUrl.pathname.indexOf(`/${config.PRETTYURL_SEPERATOR}/`) >= 0,
            hasDescription: head.hasDescription,
            origin: proto + '://' + host,
            pathname: parsedUrl.pathname,
            tags
        })
    }

    if (data.hasAppData) {
        // hostrule.page404: slug of a cms page that is shown instead of the built-in error page
        // (e.g. "404" -> with slugContext "lixs" the page lixs/404). Only slug characters are allowed
        const page404 = typeof hostrule?.page404 === 'string' ? hostrule.page404.replace(/[^\w\-\/]/g, '') : ''
        const appData = `_app_ = {redirect404:'/404',page404:'${page404}',start:new Date(),detectLang:${!!hostrule?.detectLang},defaultLang:'${hostrule?.defaultLanguage || config.DEFAULT_LANGUAGE}',languages:['${(hostrule?.languages || ['de']).join("','")}'],slugContext:'${hostrule?.slugContext || ''}',login:{hideDomain:${(hostrule?.hideDomain === true)}, hideLogo:${(hostrule?.hideLogo === true)}, defaultDomain:'${(hostrule?.defaultDomain || '')}'}}`
        finalContent = finalContent.replace(APP_DATA_PLACEHOLDER, appData)
    }
    const preloadPlaceHolderIndex = finalContent.indexOf(PRELOAD_DATA_PLACEHOLDER)

    if (preloadPlaceHolderIndex >= 0) {
        // make first graphql request and return result
        const startTime = Date.now(),
            preloadStart = performance.now(),
            cookies = parseCookies(req),
            query = getCmsPageQuery({dynamic: false}),
            cleanPathname = parsedUrl.pathname.substring(1).split(`/${config.PRETTYURL_SEPERATOR}/`)[0],
            contextLanguage = Util.urlContext(parsedUrl.pathname)

        let slug = Util.removeTrailingSlash(contextLanguage ? cleanPathname.substring(contextLanguage.length + 1) : cleanPathname)
        if (slug.startsWith('[admin]')) {
            slug = slug.substring(8)
        }

        slug = removePrettyUrlPart(slug)

        // parsedUrl.pathname is still percent-encoded ("tourismus/unterk%C3%BCnfte"), slugs are stored
        // decoded ("tourismus/unterkünfte") -> without this every page with an umlaut in its slug got a 404
        slug = decodeSlug(slug)

        const auth = cookies.auth || req.headers[AUTH_HEADER],
            token = auth ? decodeToken(auth, {silent: true}) : null

        // page as own app: manifest, icon and app title in the html (Safari reads them only from there).
        // Also when nothing is preloaded (editor). Editors (also old tokens without cmsEditor) get the current list
        const pageApp = findPageApp(await getPageApps(!!(token && token.cmsEditor !== false)), slug, hostrule && hostrule.slugContext)
        if (pageApp) {
            finalContent = applyPageAppToHtml(finalContent, pageApp.slug, pageApp.pwa)
        }

        const preloadQuery = parsedUrl.search ? parsedUrl.search.substring(1) : ''

        if (noPagePreload(token, parsedUrl) || slug.startsWith(config.ADMIN_BASE_URL.slice(1))) {
            // no preload in the editor (see noPagePreload)
            setHeadTags()
            finalContent = finalContent.replace(PRELOAD_DATA_PLACEHOLDER, '/*preload disabled*/')
            compressContentAndSend(req, res, finalContent, statusCode, data, headers)
        } else if (!isDecodableUri(preloadQuery)) {
            // malformed percent-encoding (scanners, e.g. "?%ADd+allow_url_include..."):
            // the cmsPage resolver would throw "URI malformed" -> no cmsPage -> 404 page.
            // same response as before, but without the api roundtrip and the error log
            setHeadTags()
            finalContent = finalContent.replace(PRELOAD_DATA_PLACEHOLDER, () => '_app_.show404=true;_app_.show404Path=location.pathname')
            compressContentAndSend(req, res, finalContent, 404, data, headers)
        } else {

            const variables = {
                dynamic: false,
                slug,
                query: preloadQuery
            }
            const clientId = Date.now().toString(36) + Math.random().toString(36).substring(2, 9)
            const timing = {}

            // the browser loads the main bundle while the api request below is running
            // (not for bots: many of them don't run javascript)
            if (!isBot) {
                sendEarlyHints(req, res, data.earlyHintLink)
            }

            // IP instead of 'localhost': see util/apiHost.mjs
            const apiFetch = (body, signal) => postToApi({
                body,
                signal,
                headers: {
                    'Content-Language': contextLanguage,
                    'Content-Type': 'application/json',
                    // loopback request: compressing in the api and decompressing
                    // here again is pure overhead - ask for the plain response
                    'Accept-Encoding': 'identity',
                    'User-Agent': req.headers['user-agent'],
                    // remoteAddress = clientAddress(req), it already contains x-track-ip if the request comes from a trusted proxy
                    [TRACK_IP_HEADER]: remoteAddress,
                    [TRACK_URL_HEADER]: req.headers[TRACK_URL_HEADER] || req.url,
                    [TRACK_REFERER_HEADER]: req.headers[TRACK_REFERER_HEADER] || '',
                    [TRACK_IS_BOT_HEADER]: req.headers[TRACK_IS_BOT_HEADER] || '',
                    [TRACK_USER_AGENT_HEADER]: req.headers[TRACK_USER_AGENT_HEADER] || '',
                    [CLIENT_ID_HEADER]: clientId,
                    [HOSTRULE_HEADER]: req.headers[HOSTRULE_HEADER] || host,
                    [SESSION_HEADER]: req.headers[SESSION_HEADER] || '',
                    /* cookies and auth_header not needed at the moment*/
                    'Cookie': req.headers.cookie,
                    [AUTH_HEADER]: req.headers[AUTH_HEADER]
                }
            })

            // root components of the page (e.g. the layout), see findPreloadComponents
            // not for bots: many of them don't run javascript and would never load the components
            const preloadComponents = PRELOAD_COMPONENTS_ENABLED && !isBot
            const componentQuery = getCmsPageQuery({dynamic: true}),
                hostKey = req.headers[HOSTRULE_HEADER] || host,
                componentPageKey = hostKey + '|' + slug,
                componentFetches = {}
            const getFetchKey = (spec) => spec.slug + (spec.query ? '|query' : '') + (spec.props ? '|' + spec.props : '')
            const fetchComponent = (spec) => {
                const fetchKey = getFetchKey(spec)
                if (!componentFetches[fetchKey]) {
                    componentFetches[fetchKey] = apiFetch({
                        query: componentQuery,
                        variables: preloadComponentVariables(spec, preloadQuery)
                    }, AbortSignal.timeout(PRELOAD_COMPONENTS_TIMEOUT_MS)).then(response => {
                        // embedded as it is (bytes, no parse + stringify): only a plain result
                        // without errors is used
                        if (response.statusCode === 200 && isPageResponse(response.body)) {
                            return response.body
                        }
                        return null
                    }).catch(error => {
                        // timeout or error: the browser loads the component itself
                        console.warn(`preload component ${spec.slug} skipped: ${error.message}`)
                        return null
                    })
                }
                return componentFetches[fetchKey]
            }
            if (preloadComponents) {
                // known from the last request of this page -> in parallel to the page itself
                const knownComponents = preloadComponentsByPage.get(componentPageKey)
                if (knownComponents) {
                    knownComponents.forEach(fetchComponent)
                }
            }

            // the response of the page as bytes - embedded without stringify if possible (pageDataBytes)
            let pageBody
            apiFetch({
                query,
                variables: Object.assign({}, variables, {meta: JSON.stringify({referer: req.headers.referer})})
            }).then(response => {
                // pass the api timings through to the browser (diagnostic only)
                timing.api = response.headers['server-timing']
                pageBody = response.body
                return JSON.parse(pageBody.toString('utf8'))
            })
                .then(async result => {
                    // the html is put together from strings and bytes (componentParts, additionalContent)
                    let componentParts = [], componentSpecs = [], componentSlugs = [], componentBodies = [], includesChanged = false
                    if (preloadComponents && result?.data?.cmsPage) {
                        try {
                            componentSpecs = findPreloadComponents(result.data.cmsPage.template)
                            const componentResults = await Promise.all(componentSpecs.map(fetchComponent))
                            // the components at the root of these components, together at most MAX_PRELOAD_COMPONENTS.
                            // Only those already requested in parallel to the page (known from the last request)
                            // are used: the html never waits for one request after the other
                            const allSpecs = componentSpecs.slice()
                            componentResults.forEach((componentBody, index) => {
                                if (componentBody) {
                                    findNestedPreloadComponents(hostKey + '|' + getFetchKey(componentSpecs[index]), componentBody).forEach(spec => {
                                        if (allSpecs.length < MAX_PRELOAD_COMPONENTS && !allSpecs.some(s => isSameSpec(s, spec))) {
                                            allSpecs.push(spec)
                                        }
                                    })
                                }
                            })
                            rememberPreloadComponents(componentPageKey, allSpecs)
                            const nestedSpecs = allSpecs.slice(componentSpecs.length).filter(spec => componentFetches[getFetchKey(spec)])
                            if (nestedSpecs.length > 0) {
                                componentResults.push(...await Promise.all(nestedSpecs.map(fetchComponent)))
                                componentSpecs = componentSpecs.concat(nestedSpecs)
                            }
                            componentSlugs = componentSpecs.map(spec => spec.slug)
                            componentBodies = componentResults
                            includesChanged = removePreloadedIncludes(result.data.cmsPage, componentSpecs.filter((spec, index) => !spec.query && !!componentResults[index]).map(includeKey))
                            componentResults.forEach((componentBody, index) => {
                                if (componentBody) {
                                    // same variables as the client (getGqlVariables) -> same cache key
                                    componentParts.push(`
    event.detail.client.writeQuery({
        query: '${componentQuery}',
        variables: ${jsonForScript(preloadComponentVariables(componentSpecs[index], preloadQuery))},
        data: (`, jsonBytesForScript(componentBody), `).data
    })`)
                                }
                            })
                        } catch (error) {
                            console.warn('preload components failed', error)
                            componentParts = []
                        }
                    }
                    timing.preload = performance.now() - preloadStart
                    let additionalContent = [`/*time${Date.now() - startTime}ms*/\n`]
                    if (result?.data?.cmsPage) {
                        // LCP image and web fonts are requested while the main bundle loads - inserted
                        // before the data, which is placed in the body
                        setHeadTags(result.data.cmsPage, contextLanguage || config.DEFAULT_LANGUAGE,
                            headPreloadLinks(result.data.cmsPage, hostKey, componentSlugs, componentBodies))
                        // before the default fetchPolicy below (the bytes get it themselves)
                        const pageData = includesChanged ? null : pageDataBytes(pageBody, result)
                        if (!result.data.cmsPage.fetchPolicy) {
                            result.data.cmsPage.fetchPolicy = 'cache-first'
                        }

                        // inline script -> must stay ES5 (IE11): no arrow functions, no computed keys etc.
                        additionalContent.push(`
window.addEventListener('appReady', function (event) {
    _app_.clientId = '${clientId}'
    _app_.defaultFetchPolicy = {}
    _app_.defaultFetchPolicy['${result.data.cmsPage.slug}'] = '${result.data.cmsPage.fetchPolicy || (result.data.cmsPage.subscriptions ? 'cache-first' : 'cache-first')}'
    event.detail.client.writeQuery({
        query: '${query}',
        variables: ${jsonForScript(variables)},
        data: `, pageData ? jsonBytesForScript(pageData) : jsonForScript(result.data), `
    })`, ...componentParts, `
})`)

                        headers['x-no-serviceworker-cache'] = true
                        if (slug === '404') {
                            // the error page itself (also target of soft 404 redirects, see
                            // extensions/cms/util/redirect404.mjs) always answers with 404
                            statusCode = 404
                        }
                    } else {
                        setHeadTags()
                        statusCode = 404
                        // show404Path: only this url shows the error page, a click on a link renders the next page normally
                        additionalContent = ['_app_.show404=true;_app_.show404Path=location.pathname']
                    }
                    // the template with the data instead of the placeholder (first occurrence, like replace)
                    const pos = finalContent.indexOf(PRELOAD_DATA_PLACEHOLDER)
                    compressContentAndSend(req, res, pos < 0 ? finalContent : [finalContent.substring(0, pos),
                        ...additionalContent, finalContent.substring(pos + PRELOAD_DATA_PLACEHOLDER.length)], statusCode, data, headers, timing)
                })
                .catch(error => {
                    console.error('parseAndSendFile Error:', error)
                    setHeadTags()
                    if (timing.preload === undefined) {
                        timing.preload = performance.now() - preloadStart
                    }
                    compressContentAndSend(req, res, finalContent, statusCode, data, headers, timing)
                })
        }
    } else {
        setHeadTags()
        compressContentAndSend(req, res, finalContent, statusCode, data, headers)
    }
}

// Server-Timing header value for the index response (diagnostic only)
const buildIndexServerTiming = (req, timing, compressMs, compressName = 'gzip') => {
    const entries = []
    if (timing && timing.api) {
        entries.push(timing.api)
    }
    if (timing && timing.preload !== undefined) {
        entries.push(timingEntry('preload', timing.preload))
    }
    if (compressMs !== undefined) {
        entries.push(timingEntry(compressName, compressMs))
    }
    if (req._lunucStartTime !== undefined) {
        entries.push(timingEntry('server-total', performance.now() - req._lunucStartTime))
    }
    const el = eventLoopEntry('server-eventloop')
    if (el) {
        entries.push(el)
    }
    return entries.length ? entries.join(', ') : undefined
}

// level 4: roughly twice as fast as the default (6) at only a few percent
// larger output - same trade-off as the api compression (api/server.mjs)
const INDEX_GZIP_OPTIONS = {level: 4}

// brotli quality 4: about the same cpu time as gzip level 4, but a clearly
// smaller html (preload data included). LUNUC_INDEX_BROTLI=false -> gzip only (old behaviour)
const INDEX_BROTLI_ENABLED = process.env.LUNUC_INDEX_BROTLI !== 'false'
const INDEX_BROTLI_QUALITY = 4

// the response differs by Accept-Encoding - tell shared caches (Cache-Control is public).
// a Vary set by the hostrule headers is kept as it is
const withVary = (headers) => {
    for (const key in headers) {
        if (key.toLowerCase() === 'vary') {
            return headers
        }
    }
    return {...headers, 'Vary': 'Accept-Encoding'}
}

// content: a string or an array of strings and Buffers (the preload data is embedded as bytes)
const contentToBody = (content) => Array.isArray(content)
    ? Buffer.concat(content.map(part => typeof part === 'string' ? Buffer.from(part) : part))
    : content

const compressContentAndSend = (req, res, content, statusCode, data, headers, timing) => {
    const acceptEncoding = req.headers['accept-encoding']
    // same detection as sendFile for br, unchanged check for gzip
    const encoding = acceptEncoding
        ? (INDEX_BROTLI_ENABLED && /\bbr\b/.test(acceptEncoding) ? 'br' : (acceptEncoding.includes('gzip') ? 'gzip' : null))
        : null

    if (encoding) {
        const compressStart = performance.now()
        const body = contentToBody(content)
        const done = (err, compressed) => {
            if (!err) {
                const timingValue = SERVER_TIMING_ENABLED ? buildIndexServerTiming(req, timing, performance.now() - compressStart, encoding) : undefined
                const timingHeader = timingValue ? {'Server-Timing': timingValue} : null
                res.writeHead(statusCode, withVary({
                    'Last-Modified': data.mtime.toUTCString(),
                    'Content-Length': compressed.length,
                    ...timingHeader,
                    ...headers,
                    'Content-Encoding': encoding
                }))
                res.write(compressed)
                res.end()
            } else {
                console.error(err)
                res.writeHead(500)
                res.end('Error occurred during compression.')
            }
        }
        if (encoding === 'br') {
            const input = typeof body === 'string' ? Buffer.from(body) : body
            zlib.brotliCompress(input, {
                params: {
                    [zlib.constants.BROTLI_PARAM_QUALITY]: INDEX_BROTLI_QUALITY,
                    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
                    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length
                }
            }, done)
        } else {
            zlib.gzip(body, INDEX_GZIP_OPTIONS, done)
        }
    } else {
        // If compression is not accepted, send the uncompressed data.
        // Buffer.byteLength: Content-Length must be bytes, not string length
        // (differs as soon as the HTML contains umlauts or other multi-byte chars)
        const body = contentToBody(content)
        const timingValue = SERVER_TIMING_ENABLED ? buildIndexServerTiming(req, timing) : undefined
        const timingHeader = timingValue ? {'Server-Timing': timingValue} : null
        res.writeHead(statusCode, withVary({
            'Last-Modified': data.mtime.toUTCString(),
            'Content-Length': Buffer.byteLength(body),
            ...timingHeader,
            ...headers
        }))
        res.write(body)
        res.end()
    }
}


const ACTIVE_CONTENT_MIME_TYPES = new Set([
    'text/html', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml',
    'text/javascript', 'application/javascript', 'application/x-javascript'
])

// Cache policy of uploads. A media can be replaced under the same url (same _id), so the browser
// must not keep it for long without asking:
// - max-age: for this time the browser uses its copy without asking the server at all. It is also
//   the time a replaced file can stay invisible for someone who has just loaded the old one
// - stale-while-revalidate: afterwards the browser still shows its copy at once and checks it in the
//   background (304 or the new file) instead of waiting for the server - a replaced file is shown
//   with the next load. Before: 'max-age=60, must-revalidate' (the browser waited for the check)
// LUNUC_UPLOAD_MAX_AGE / LUNUC_UPLOAD_STALE_WHILE_REVALIDATE in seconds,
// LUNUC_UPLOAD_STALE_WHILE_REVALIDATE=0 -> must-revalidate as before
const envSeconds = (name, defaultValue) => {
    const value = parseInt(process.env[name])
    return isNaN(value) || value < 0 ? defaultValue : value
}
const UPLOAD_MAX_AGE = envSeconds('LUNUC_UPLOAD_MAX_AGE', 300) // 5 min
const UPLOAD_STALE_WHILE_REVALIDATE = envSeconds('LUNUC_UPLOAD_STALE_WHILE_REVALIDATE', 30 * 24 * 60 * 60) // 30 days
export const UPLOAD_CACHE_CONTROL = `public, max-age=${UPLOAD_MAX_AGE}` +
    (UPLOAD_STALE_WHILE_REVALIDATE > 0 ? `, stale-while-revalidate=${UPLOAD_STALE_WHILE_REVALIDATE}` : ', must-revalidate')
// private uploads (the access is checked by the server): after max-age the browser must always wait for
// that check before it shows its copy. "private": only the browser of the user may keep a copy - with
// "public" a shared cache (CDN, proxy) could serve the file to visitors without access for a minute
const PRIVATE_UPLOAD_CACHE_CONTROL = 'private, max-age=60, must-revalidate'

// may a missing file be loaded from another server? Asks the hook UploadedFileFetchAllowed (media
// extension: not for a private or a deleted media) - only for missing files
const isFetchAllowed = async (name) => {
    const hooks = Hook.hooks['UploadedFileFetchAllowed']
    if (hooks) {
        for (let i = 0; i < hooks.length; ++i) {
            if (!await hooks[i].callback({name})) {
                return false
            }
        }
    }
    return true
}

// a file generated from a media original: "<id>@300x...", "<id>-videoframe...", "<id>.br" ...
const GENERATED_UPLOAD_FILE = /^([0-9a-f]{24})[^/]/

// Absolute path of a public upload for an upload url (e.g. /uploads/<id>/-/name.png), null if the url
// does not point to a public upload. Used for hostrule fileMapping targets: private uploads (and
// generated files of a private media) are never resolved, hidden files/folders neither
export const publicUploadPath = (uri) => {
    if (!uri || !uri.startsWith(config.UPLOAD_URL + '/')) {
        return null
    }
    // query (e.g. ?width=512&format=png) and pretty url part are not part of the file name
    const queryPos = uri.indexOf('?')
    if (queryPos >= 0) {
        uri = uri.substring(0, queryPos)
    }
    const pos = uri.indexOf('/' + config.PRETTYURL_SEPERATOR + '/')
    const urlWithoutUploadDir = (pos >= 0 ? uri.substring(0, pos) : uri).substring(config.UPLOAD_URL.length + 1)

    const filename = path.resolve(ABS_UPLOAD_DIR, '.' + path.sep + urlWithoutUploadDir)
    if (!filename.startsWith(ABS_UPLOAD_DIR + path.sep)) {
        return null
    }
    const relativeParts = path.relative(ABS_UPLOAD_DIR, filename).split(path.sep)
    if (relativeParts[0] === 'private' || relativeParts.some(part => part.startsWith('.'))) {
        return null
    }
    const generated = GENERATED_UPLOAD_FILE.exec(urlWithoutUploadDir)
    if (generated && fs.existsSync(path.join(ABS_UPLOAD_DIR, 'private' + generated[1]))) {
        return null
    }
    return filename
}

export const resolveUploadedFile = async (req, res, uri, parsedUrl) => {

    // remove pretty url part
    const pos = uri.indexOf('/' + config.PRETTYURL_SEPERATOR + '/')
    let modUri
    if (pos >= 0) {
        modUri = uri.substring(0, pos)
    } else {
        modUri = uri
    }

    const urlWithoutUploadDir = modUri.substring(config.UPLOAD_URL.length + 1)

    // resolve and verify the path stays inside the upload dir
    // (prevents path traversal like /uploads/..%2F..%2Fserver%2Fkey.pem)
    const baseFilename = path.resolve(ABS_UPLOAD_DIR, '.' + path.sep + urlWithoutUploadDir)
    if (!baseFilename.startsWith(ABS_UPLOAD_DIR + path.sep)) {
        sendError(res, 404)
        return
    }

    // private uploads are only accessible via the hook check below,
    // hidden files and folders (e.g. the trash of deleted media ".trash") are never served
    if (baseFilename.startsWith(path.join(ABS_UPLOAD_DIR, 'private')) || path.relative(ABS_UPLOAD_DIR, baseFilename).split(path.sep).some(part => part.startsWith('.'))) {
        sendError(res, 404)
        return
    }

    // generated files of a private media (e.g. left over from the time it was public) are never
    // served directly - the extra stat is only needed for these rarely requested names
    const generated = GENERATED_UPLOAD_FILE.exec(urlWithoutUploadDir)
    if (generated && await statSafe(path.join(ABS_UPLOAD_DIR, 'private' + generated[1]))) {
        sendError(res, 404)
        return
    }

    let filename = baseFilename, isPrivateUpload = false, privateFileExists = false

    // the stats are read once and handed on (before: up to three stat calls for the same file)
    let fileStat = await statSafe(filename)

    if (!fileStat) {
        // check for private upload
        let context
        if (USE_COOKIES) {
            const cookies = parseCookies(req)
            context = decodeToken(cookies.auth)
            if (context) {
                context.session = cookies.session
            }
        } else {
            //context = decodeToken(payload.auth)
            //context.session = payload.session
        }
        if (context && context.role) {
            if (Hook.hooks['UploadedFilePrivateAccess']) {
                for (let i = 0; i < Hook.hooks['UploadedFilePrivateAccess'].length; ++i) {
                    if (await Hook.hooks['UploadedFilePrivateAccess'][i].callback({name: urlWithoutUploadDir, context})) {
                        filename = path.join(ABS_UPLOAD_DIR, 'private' + urlWithoutUploadDir)
                        isPrivateUpload = true
                        fileStat = await statSafe(filename)
                        break
                    }
                }
            }
        }
        if (!isPrivateUpload) {
            // no access: a private file must not be loaded from another server either
            // (it would be served and stored here under the public name)
            privateFileExists = !!await statSafe(path.join(ABS_UPLOAD_DIR, 'private' + urlWithoutUploadDir))
        }
    }


    if (!fileStat && !privateFileExists && (!parsedUrl || parsedUrl.query.remoteserver !== 'false') &&
        // a private media whose file is missing is only loaded for users with access (isPrivateUpload)
        // and then stored under the private name - never under the public one. A deleted media is not
        // loaded again (its file is in the trash, the backups still have it)
        (isPrivateUpload || await isFetchAllowed(urlWithoutUploadDir))) {
        if (await getFileFromOtherServer(modUri, filename, res, req, {name: urlWithoutUploadDir, isPrivate: isPrivateUpload})) {
            return
        }
    }

    // Uploads can come from anyone (also anonymous users) and the content type is derived from
    // the url (/uploads/<id>/-/name.html or ?ext=html). Active content (html, svg, xml, js) is
    // therefore served in a sandbox with an opaque origin: scripts still run, but they cannot
    // access cookies or call the api with the session of the visitor (stored XSS).
    const uploadHeaders = {'X-Content-Type-Options': 'nosniff'}
    const urlMimeType = parsedUrl ? MimeType.takeOrDetect(undefined, parsedUrl) : MimeType.detectByFileName(filename)
    if (ACTIVE_CONTENT_MIME_TYPES.has(urlMimeType)) {
        uploadHeaders['Content-Security-Policy'] = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads'
    }

    if (await sendFileFromDir(req, res, {
        filename, fileStat, parsedUrl, headers: uploadHeaders,
        cacheControl: isPrivateUpload ? PRIVATE_UPLOAD_CACHE_CONTROL : UPLOAD_CACHE_CONTROL
    })) {
        // track file access
        Hook.call('UploadedFileAccess', {name: urlWithoutUploadDir, filename})
    } else {
        console.log('not exists: ' + filename)
        sendError(res, 404)
        Hook.call('UploadedFileAccessError', {name: urlWithoutUploadDir, filename})
    }
}