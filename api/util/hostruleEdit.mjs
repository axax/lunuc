/*
 Changing a hostrule: one function for every way of writing - the admin page system/hostrules, the export /
 import as files (api/util/hostruleFiles.mjs, admin ZIP and lunuc push) and the restore from the history.

 - rights: api/util/hostruleAccess.mjs (administrators all domains and fields, everybody else with
   manage_cms_pages only the own domains and only HOSTRULE_EDITABLE_KEYS)
 - every value is validated / normalized here (texts end up in the html, regex patterns run on every request)
 - null = remove the value from the hostrule file (a subdomain then inherits the value of the main domain)
 - only fields that really change are written; the file is replaced atomically (tmp file + rename), the
   watcher of util/hostrules.mjs reloads it
 - after a write the hook "hostruleUpdated" gets the values before the change (the history extension stores
   them, so every change can be undone with restoreHostrule)
*/
import fs from 'fs'
import path from 'path'
import {fileURLToPath} from 'url'
import config from '../../gensrc/config.mjs'
import Hook from '../../util/hook.cjs'
import {getBestMatchingHostRule, getHostRules} from '../../util/hostrules.mjs'
import {
    accessibleHostrules, allowsHostrule, normalizeHostruleKey, HOSTRULE_EDITABLE_KEYS, HOSTRULE_META_KEYS, HOSTRULE_USER_KEYS
} from './hostruleAccess.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const UPLOAD_ABSPATH = path.join(__dirname, '../..' + config.UPLOAD_DIR)

// versions of the data (staging, api/util/requestVersion.mjs) - admins only
export const HOSTRULE_STAGING_KEYS = ['protectLive', 'stagingVersion', 'stagingPublic', 'version', 'versionPublic']
// login defaults of the domain (LoginContainer: _app_.login.defaultDomain / hideDomain) - admins only
const LOGIN_KEYS = ['defaultDomain', 'hideDomain', 'hideLogo']
// let's encrypt profiles (certbot --preferred-profile), same list as system/hostrules
export const HOSTRULE_CERT_PROFILES = ['classic', 'tlsserver']
// fields in the export as files: the editable ones without the favicon fields (the icons are created by
// saveFavicon of system/hostrules, a changed template name alone would change nothing)
export const HOSTRULE_FILE_KEYS = HOSTRULE_EDITABLE_KEYS.filter(key => key !== 'faviconTemplate' && key !== 'faviconBackground')

const LLMS_MAX_PAGES = 100
const SITEMAP_MAX_ENTRIES = 200
const SITEMAP_MAX_SOURCES = 50
const REDIRECTS_MAX = 2000
const REGEX_REDIRECTS_MAX = 200
const HTML_HEAD_MAX = 20000
const REDIRECT_STATUS_CODES = [301, 302, 303, 307, 308]

const isValidVersionName = (name) => /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name) && name !== 'default' && name !== 'live'
const isPlainObject = (value) => !!value && value.constructor === Object
const text = (v, max) => typeof v === 'string' ? v.trim().substring(0, max) : ''
const sameJson = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b)
const clone = (value) => value === undefined ? null : JSON.parse(JSON.stringify(value))


// ─── normalize / validate (return the value, null = nothing set, false = invalid) ─────────────────────

// '/lunucapps/tv/' -> 'lunucapps/tv'; '' -> ''; invalid -> false
export const normalizeSlugContext = (value) => {
    if (value === undefined || value === null) {
        return ''
    }
    if (typeof value !== 'string') {
        return false
    }
    const slugContext = value.trim().replace(/^\/+|\/+$/g, '')
    if (slugContext === '') {
        return ''
    }
    return /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(slugContext) && slugContext.indexOf('..') < 0 ? slugContext : false
}

// {disabled, exclude, include}. Paths only: the sitemap.xml api turns them into escaped regex (* = any characters)
export const normalizeSitemap = (value) => {
    if (!isPlainObject(value)) {
        return false
    }
    const paths = (list, allowStar) => {
        if (list === undefined || list === null) return []
        if (!Array.isArray(list) || list.length > SITEMAP_MAX_ENTRIES) return false
        const result = []
        for (const entry of list) {
            if (typeof entry !== 'string') return false
            let p = entry.trim()
            if (!p) continue
            if (/^https?:\/\//i.test(p)) {
                try { const u = new URL(p); p = u.pathname + u.search } catch (e) { return false } // own domain only
            }
            if (p[0] !== '/') p = '/' + p
            if (p.length > 500 || !(allowStar ? /^\/[A-Za-z0-9\-._~\/%?=&+,;:@!$()*]*$/ : /^\/[A-Za-z0-9\-._~\/%?=&+,;:@!$()]*$/).test(p)) return false
            if (result.indexOf(p) < 0) result.push(p)
        }
        return result
    }
    const exclude = paths(value.exclude, true), include = paths(value.include, false)
    if (exclude === false || include === false) {
        return false
    }
    const disabled = value.disabled === true
    return disabled || exclude.length || include.length ? {disabled, exclude, include} : null
}

// Data sources of the sitemap: one url per entry of a KeyValueGlobal, a generic type or the pages with a keyword
// (format: docs/hostrules.md). They publish data -> admins only (prepareHostruleValues), a separate field
// because every user of the domain may change "sitemap"
const isPathMap = (value, isValid) => isPlainObject(value) && Object.values(value).every(isValid)
const isShortText = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 500
const isScalar = (v) => v === null || ['string', 'number', 'boolean'].indexOf(typeof v) >= 0
const SITEMAP_SOURCE_TYPES = ['keyValueGlobal', 'genericData', 'cmsPageKeyword']
const SITEMAP_SOURCE_FIELDS = {
    page: isShortText,
    includePage: v => typeof v === 'boolean',
    keyValueGlobal: isShortText,
    genericData: isShortText,
    cmsPageKeyword: isShortText,
    items: isShortText,
    match: isPlainObject,
    join: v => isPathMap(v, isShortText),
    unique: isShortText,
    where: v => isPathMap(v, isScalar),
    url: v => isShortText(v) && !/[\s"'<>\\]/.test(v),
    lastmod: isShortText
}
export const normalizeSitemapSources = (value) => {
    if (!Array.isArray(value) || value.length > SITEMAP_MAX_SOURCES) {
        return false
    }
    const result = []
    for (const source of value) {
        // unknown fields are refused: a typo would silently change what is published
        if (!isPlainObject(source) || !source.page || !source.url ||
            SITEMAP_SOURCE_TYPES.filter(key => source[key]).length !== 1 ||
            Object.keys(source).some(key => !Object.hasOwn(SITEMAP_SOURCE_FIELDS, key) || !SITEMAP_SOURCE_FIELDS[key](source[key]))) {
            return false
        }
        const page = '/' + source.page.trim().replace(/^\/+|\/+$/g, '')
        if (!/^\/[A-Za-z0-9\-._~\/]*$/.test(page)) {
            return false
        }
        result.push({...source, page})
    }
    return result.length ? result : null
}

// {name, summary, description, pages, agents, note} - text for /llms.txt (inserted into the template, not evaluated)
export const normalizeLlms = (value) => {
    if (!isPlainObject(value)) {
        return false
    }
    const multiline = (v, max) => typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().substring(0, max) : ''
    const line = (v, max) => multiline(v, max).replace(/\s*\n\s*/g, ' ')
    if (value.pages !== undefined && value.pages !== null && (!Array.isArray(value.pages) || value.pages.length > LLMS_MAX_PAGES)) {
        return false
    }
    const pages = []
    for (const page of value.pages || []) {
        if (!isPlainObject(page)) return false
        let p = line(page.path, 500)
        if (!p) continue
        if (!/^https?:\/\//i.test(p) && p[0] !== '/') p = '/' + p
        // own path or a full http(s) address, no spaces and no brackets (they would break the markdown link)
        if (!/^(https?:\/\/[^\s()<>]+|\/[^\s()<>]*)$/i.test(p)) return false
        pages.push({path: p, title: line(page.title, 200) || p, description: line(page.description, 500)})
    }
    const result = {
        name: line(value.name, 200),
        summary: multiline(value.summary, 1000),
        description: multiline(value.description, 20000),
        pages,
        agents: value.agents === true,
        note: multiline(value.note, 5000)
    }
    return result.name || result.summary || result.description || pages.length || result.agents || result.note ? result : null
}

// robots.txt rules: only lines robots.txt knows
const ROBOTS_EXTRA_LINE = /^(#[^\r\n]{0,300}|(user-agent|allow|disallow|crawl-delay|sitemap|host|clean-param)[ \t]*:[^\r\n]{0,300})$/i
export const normalizeRobots = (value) => {
    if (value === undefined || value === null || value === '') {
        return null
    }
    if (!isPlainObject(value)) {
        return false
    }
    const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/\r?\n/)).map(l => String(l).trim()).filter(Boolean)
    const robots = {}
    if (value.disallowAll === true) robots.disallowAll = true
    if (value.sitemap === false) robots.sitemap = false
    for (const key of ['allow', 'disallow']) {
        const paths = list(value[key])
        if (paths.length > 100 || paths.some(p => p.length > 300 || !/^[\/*][^\s]*$/.test(p))) {
            return false
        }
        if (paths.length) robots[key] = paths
    }
    const extra = list(value.extra)
    if (extra.length > 100 || extra.some(l => !ROBOTS_EXTRA_LINE.test(l))) {
        return false
    }
    if (extra.length) robots.extra = extra
    return Object.keys(robots).length ? robots : null
}

// {"/from": "/to"} - the web server sends the value as Location (server/server.mjs): strings without line breaks
export const normalizeRedirects = (value) => {
    if (value === undefined || value === null) {
        return null
    }
    if (!isPlainObject(value)) {
        return false
    }
    const keys = Object.keys(value)
    if (keys.length > REDIRECTS_MAX) {
        return false
    }
    const result = {}
    for (const from of keys) {
        const to = value[from]
        if (!from || from.length > 1000 || /[\s]/.test(from) || typeof to !== 'string' || !to.trim() || to.length > 2000 || /[\r\n]/.test(to)) {
            return false
        }
        result[from] = to.trim()
    }
    // {} stays: an own empty list overrides the redirects of general.json (null removes it)
    return result
}

// {"pattern": "target {1}"} or {"pattern": {url, statusCode}} - the pattern runs as ^pattern$ on every request
// (server/util/index.mjs regexRedirectUrl), an invalid pattern would throw on every request
export const normalizeRegexRedirects = (value) => {
    if (value === undefined || value === null) {
        return null
    }
    if (!isPlainObject(value)) {
        return false
    }
    const keys = Object.keys(value)
    if (keys.length > REGEX_REDIRECTS_MAX) {
        return false
    }
    const result = {}
    for (const pattern of keys) {
        if (!pattern || pattern.length > 500) {
            return false
        }
        try {
            new RegExp(`^${pattern}$`)
        } catch (e) {
            return false
        }
        const target = value[pattern]
        const url = isPlainObject(target) ? target.url : target
        if (typeof url !== 'string' || !url.trim() || url.length > 2000 || /[\r\n]/.test(url)) {
            return false
        }
        if (isPlainObject(target)) {
            const statusCode = target.statusCode === undefined || target.statusCode === null ? null : Number(target.statusCode)
            if (statusCode !== null && REDIRECT_STATUS_CODES.indexOf(statusCode) < 0) {
                return false
            }
            result[pattern] = statusCode ? {url: url.trim(), statusCode} : url.trim()
        } else {
            result[pattern] = url.trim()
        }
    }
    return result
}

const fail = (message) => ({error: message})

/**
 * validates and normalizes the values to save
 * @param hostrule {key: value} - null = remove
 * @returns {values: {key: value}} or {error}
 */
export const prepareHostruleValues = async (hostrule, {isAdmin}) => {
    const keys = Object.keys(hostrule).filter(key => isAdmin || HOSTRULE_EDITABLE_KEYS.indexOf(key) >= 0)
    const values = {}
    const has = (key) => keys.indexOf(key) >= 0
    const toRemove = (key) => has(key) && hostrule[key] === null

    for (const key of keys) {
        if (hostrule[key] === null) {
            values[key] = null
        }
    }
    const setNormalized = (key, normalize, message) => {
        if (!has(key) || toRemove(key)) return null
        const value = normalize(hostrule[key])
        if (value === false) return fail(message)
        values[key] = value === '' ? null : value
        return null
    }
    let error
    if (has('slugContext') && !toRemove('slugContext')) {
        if (!isAdmin) return fail('Nur Administratoren können den Slug-Kontext ändern')
        if ((error = setNormalized('slugContext', normalizeSlugContext, 'Ungültiger Slug-Kontext. Erlaubt sind Buchstaben, Ziffern, - _ . und / als Trenner, z. B. «lunucapps/tv»'))) return error
    }
    if ((error = setNormalized('sitemap', normalizeSitemap, `Ungültige Sitemap-Einstellung. Erlaubt sind Pfade wie «/seite» oder «/seite/*» (max. ${SITEMAP_MAX_ENTRIES} pro Feld), ohne Leerzeichen und Anführungszeichen.`))) return error
    if (has('sitemapSources') && !toRemove('sitemapSources')) {
        if (!isAdmin) return fail('Nur Administratoren können Datenquellen der Sitemap ändern')
        if ((error = setNormalized('sitemapSources', normalizeSitemapSources, `Ungültige Datenquellen der Sitemap. Erwartet: eine Liste (max. ${SITEMAP_MAX_SOURCES}) mit page, url und genau einem von ${SITEMAP_SOURCE_TYPES.join(', ')}; erlaubte Felder: ${Object.keys(SITEMAP_SOURCE_FIELDS).join(', ')}.`))) return error
    }
    if ((error = setNormalized('llms', normalizeLlms, `Ungültige llms.txt-Angaben. Wichtige Seiten: eine Zeile pro Seite «/pfad | Titel | Beschreibung» (max. ${LLMS_MAX_PAGES}), Pfade ohne Leerzeichen und Klammern.`))) return error
    if ((error = setNormalized('robots', normalizeRobots, 'Ungültige robots.txt-Regeln. Pfade beginnen mit / oder *, ohne Leerzeichen; weitere Regeln nur mit User-agent, Allow, Disallow, Crawl-delay, Sitemap oder # Kommentar.'))) return error
    if ((error = setNormalized('redirects', normalizeRedirects, `Ungültige Weiterleitungen. Erwartet: {"/alt": "/neu"}, Pfade ohne Leerzeichen (max. ${REDIRECTS_MAX}).`))) return error
    if ((error = setNormalized('regexRedirects', normalizeRegexRedirects, `Ungültige Regex-Weiterleitungen. Jedes Muster muss ein gültiger regulärer Ausdruck sein, das Ziel ein Text oder {url, statusCode} (max. ${REGEX_REDIRECTS_MAX}).`))) return error

    // query parameters the prerendering for bots keeps (server/util/index.mjs createCanonicalSsrQuery): null = all
    if (has('ssrQueryWhitelist') && !toRemove('ssrQueryWhitelist')) {
        const list = Array.isArray(hostrule.ssrQueryWhitelist) ? hostrule.ssrQueryWhitelist : String(hostrule.ssrQueryWhitelist).split(/[,;\s]+/)
        const names = list.map(l => String(l).trim()).filter(Boolean)
        if (names.length > 50 || names.some(n => !/^[A-Za-z0-9_.\-\[\]]{1,50}$/.test(n))) {
            return fail('Ungültige Parameter. Erlaubt sind Namen aus Buchstaben, Ziffern, _ - . [ ], mit Komma getrennt.')
        }
        values.ssrQueryWhitelist = names.filter((n, i) => names.indexOf(n) === i)
    }
    if (LOGIN_KEYS.some(key => has(key) && !toRemove(key))) {
        if (!isAdmin) return fail('Nur Administratoren können die Login-Einstellungen ändern')
        if (has('defaultDomain') && !toRemove('defaultDomain')) {
            const defaultDomain = text(hostrule.defaultDomain, 1000)
            // ends up in an inline script (server/util/file.mjs) -> only harmless characters
            if (!/^[A-Za-z0-9._-]{0,100}$/.test(defaultDomain)) {
                return fail('Ungültige Domain. Erlaubt sind Buchstaben, Ziffern, - _ und .')
            }
            values.defaultDomain = defaultDomain || null
        }
        if (has('hideDomain') && !toRemove('hideDomain')) values.hideDomain = hostrule.hideDomain === true || null
        if (has('hideLogo') && !toRemove('hideLogo')) values.hideLogo = hostrule.hideLogo === true || null
    }
    // link preview (server/util/file.mjs applyShareMeta) and languages: texts are escaped when written into
    // the page, the image must be a path or http(s) url without quotes/brackets, languages are 2-letter codes
    if (HOSTRULE_META_KEYS.some(key => has(key) && !toRemove(key))) {
        const set = (key, value) => {
            if (has(key) && !toRemove(key)) values[key] = value || null
        }
        set('metaAuto', hostrule.metaAuto === true)
        set('detectLang', hostrule.detectLang === true)
        set('metaTitle', text(hostrule.metaTitle, 200))
        set('metaDescription', text(hostrule.metaDescription, 500))
        set('author', text(hostrule.author, 200))
        if (has('metaImage') && !toRemove('metaImage')) {
            const metaImage = text(hostrule.metaImage, 1000)
            if (metaImage && !/^(\/|https?:\/\/)[^\s"'<>]+$/i.test(metaImage)) {
                return fail('Ungültiges Bild. Erlaubt ist ein Pfad (/bild.png) oder eine https-Adresse.')
            }
            values.metaImage = metaImage || null
        }
        // image chosen in the media picker -> metaImage = public url of the upload
        if (has('metaImageMedia') && !toRemove('metaImageMedia')) {
            const list = Array.isArray(hostrule.metaImageMedia) ? hostrule.metaImageMedia : [hostrule.metaImageMedia]
            const media = list[0]
            if (media && media._id) {
                if (!/^[0-9a-f]{24}$/i.test(media._id)) {
                    return fail('Ungültiges Medium')
                }
                try {
                    await fs.promises.access(path.join(UPLOAD_ABSPATH, media._id))
                } catch (e) {
                    return fail('Die Bilddatei wurde nicht gefunden')
                }
                const mimeType = text(media.mimeType, 100)
                if (mimeType && mimeType.indexOf('image/') !== 0) {
                    return fail('Bitte ein Bild auswählen')
                }
                const name = text(media.name, 200)
                const pretty = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'bild'
                // most link preview crawlers don't show svg/webp -> png variant (server/util/resizeImage.mjs)
                const toPng = /svg|webp|avif|heic|tiff/i.test(mimeType) || /\.(svg|webp|avif|heic|tiff?)$/i.test(name)
                values.metaImageMedia = [{_id: media._id, name, mimeType}]
                values.metaImage = `${config.UPLOAD_URL}/${media._id}/-/${pretty}${toPng ? '?width=1200&format=png' : ''}`
            } else {
                values.metaImageMedia = null
            }
        }
        // both end up in an inline script (_app_ in server/util/file.mjs) -> only language codes
        if (has('defaultLanguage') && !toRemove('defaultLanguage')) {
            const defaultLanguage = text(hostrule.defaultLanguage, 5).toLowerCase()
            if (defaultLanguage && !/^[a-z]{2}$/.test(defaultLanguage)) {
                return fail('Ungültige Standardsprache (zweistelliger Code, z. B. de)')
            }
            values.defaultLanguage = defaultLanguage || null
        }
        if (has('languages') && !toRemove('languages')) {
            const list = Array.isArray(hostrule.languages) ? hostrule.languages : String(hostrule.languages || '').split(/[,;\s]+/)
            const languages = list.map(l => String(l).trim().toLowerCase()).filter(Boolean)
            if (languages.length > 20 || languages.some(l => !/^[a-z]{2}$/.test(l))) {
                return fail('Ungültige Sprachen (zweistellige Codes mit Komma getrennt, z. B. de, en)')
            }
            const unique = languages.filter((l, i) => languages.indexOf(l) === i)
            values.languages = unique.length ? unique : null
        }
    }
    // htmlHead is inserted into every page of the domain (also scripts) -> admins only
    if (has('htmlHead') && !toRemove('htmlHead')) {
        if (!isAdmin) return fail('Nur Administratoren können den HTML-Kopf ändern')
        if (hostrule.htmlHead !== undefined && typeof hostrule.htmlHead !== 'string') {
            return fail('Ungültiger HTML-Kopf')
        }
        const htmlHead = (hostrule.htmlHead || '').trim()
        if (htmlHead.length > HTML_HEAD_MAX) {
            return fail(`HTML-Kopf ist zu lang (max. ${HTML_HEAD_MAX} Zeichen)`)
        }
        values.htmlHead = htmlHead || null
    }
    if (HOSTRULE_STAGING_KEYS.some(key => has(key) && !toRemove(key))) {
        if (!isAdmin) return fail('Nur Administratoren können Staging einrichten')
        for (const key of ['stagingVersion', 'version']) {
            if (has(key) && !toRemove(key)) {
                const name = typeof hostrule[key] === 'string' ? hostrule[key].trim().toLowerCase() : ''
                if (name && !isValidVersionName(name)) {
                    return fail(`Ungültiger Name «${name}». Erlaubt sind a–z, 0–9, - und _ (max. 32 Zeichen), nicht «default» oder «live».`)
                }
                values[key] = name || null
            }
        }
        for (const key of ['protectLive', 'versionPublic', 'stagingPublic']) {
            if (has(key) && !toRemove(key)) values[key] = hostrule[key] === true || null
        }
    }
    // let's encrypt profile (the renew cronjob puts the value into the certbot command) -> known names only
    if (has('sslCertProfile') && !toRemove('sslCertProfile')) {
        const sslCertProfile = text(hostrule.sslCertProfile, 50)
        if (sslCertProfile && HOSTRULE_CERT_PROFILES.indexOf(sslCertProfile) < 0) {
            return fail(`Ungültiges Zertifikatsprofil. Erlaubt: ${HOSTRULE_CERT_PROFILES.join(', ')}`)
        }
        values.sslCertProfile = sslCertProfile || null
    }
    // all other keys (admins only, e.g. paths, fileMapping, faviconTemplate): stored as they are
    keys.forEach(key => {
        if (values[key] === undefined) {
            values[key] = clone(hostrule[key])
        }
    })
    return {values}
}


// ─── reading and writing the file ────────────────────────────────────────────────────────────────────

/*
 The hostrule file of exactly this domain (or www.<domain>), and the part of it that belongs to the domain
 (main rule or subdomain). getBestMatchingHostRule falls back to the parent domain - that is refused here,
 otherwise a key "shop.lixs.ch" without own rule would change the file of lixs.ch.
 @returns {rule, filePath, fileContent, ruleInFile, host, subKey}
 */
export const readHostruleFile = async (hostruleKey, {fileCache} = {}) => {
    const key = normalizeHostruleKey(hostruleKey)
    // a lookup of a host without own file (subdomain) never reloads changed hostrule files -> do it here
    getHostRules(false)
    const current = getBestMatchingHostRule(key, false, false)
    if (!key || !current || !current.hostrule || !current.hostrule._basedir) {
        throw new Error(`Hostrule ${hostruleKey} nicht gefunden`)
    }
    const rule = current.hostrule
    const filePath = path.join(rule._basedir, rule._filename)
    // fileCache (read only, e.g. the export): every file is read once
    let fileContent = fileCache && fileCache.get(filePath)
    if (!fileContent) {
        try {
            fileContent = JSON.parse(await fs.promises.readFile(filePath, 'utf8'))
        } catch (e) {
            throw new Error(`Hostrule ${hostruleKey} kann nicht gelesen werden`)
        }
        if (fileCache) fileCache.set(filePath, fileContent)
    }
    let ruleInFile = fileContent
    // a subdomain that was just created may not be in the loaded hostrules yet -> the file decides
    const subKey = rule._subDomain ||
        (current.host !== key && fileContent.subDomains && fileContent.subDomains[key] ? key : '')
    if (!subKey && !current._exactMatch) {
        throw new Error(`Für ${hostruleKey} gibt es keine Hostrule`)
    }
    if (subKey) {
        ruleInFile = fileContent.subDomains && fileContent.subDomains[subKey]
        if (!ruleInFile) {
            throw new Error(`Subdomain ${subKey} nicht gefunden`)
        }
    }
    return {rule, filePath, fileContent, ruleInFile, host: current.host, subKey}
}

// atomic: a reader (the watcher reloads at once) never sees a half written file
const writeJsonAtomic = async (filePath, content) => {
    const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.tmp`)
    await fs.promises.writeFile(tmp, JSON.stringify(content, null, 2), 'utf8')
    await fs.promises.rename(tmp, filePath)
}

// one write at a time (read - change - write), in this process. Hostrules are written rarely and a main
// domain and its subdomains share a file, so one queue for all is enough
let writeQueue = Promise.resolve()
const withWriteLock = (fn) => {
    const run = writeQueue.then(fn, fn)
    writeQueue = run.catch(() => {})
    return run
}

// writes a file read with readHostruleFile (e.g. after the favicon / manifest of system/hostrules changed it):
// atomic and in the same queue as saveHostrule
export const writeHostruleFile = ({filePath, fileContent}) => withWriteLock(() => writeJsonAtomic(filePath, fileContent))

// values of the fields as they are stored in the file of the domain (null = not set)
export const storedHostruleValues = (ruleInFile, keys) => {
    const values = {}
    keys.forEach(key => {
        values[key] = ruleInFile && ruleInFile[key] !== undefined ? clone(ruleInFile[key]) : null
    })
    return values
}


// ─── saving ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Saves fields of a hostrule with the rights of the user.
 * @param hostrule {key: value} - null removes the value
 * @param dryRun only check rights and values, nothing is written
 * @param batchId groups the history entries of one operation (e.g. one import)
 * @returns {success, message, keys: [changed keys], values: {key: new value}}
 */
export const saveHostrule = async ({db, context, hostruleKey, hostrule, dryRun = false, batchId}) => {
    try {
        const key = normalizeHostruleKey(hostruleKey)
        const access = await accessibleHostrules(db, context)
        if (!isPlainObject(hostrule) || !allowsHostrule(access, key)) {
            return {success: false, message: 'Keine Berechtigung', keys: []}
        }
        const isAdmin = access.all
        if (!Object.keys(hostrule).some(k => isAdmin || HOSTRULE_EDITABLE_KEYS.indexOf(k) >= 0)) {
            return {success: false, message: 'Keine Änderungen zum Speichern', keys: []}
        }
        const prepared = await prepareHostruleValues(hostrule, {isAdmin})
        if (prepared.error) {
            return {success: false, message: prepared.error, keys: []}
        }
        const {values} = prepared
        return await withWriteLock(async () => {
            const ruleData = await readHostruleFile(key)
            const {ruleInFile} = ruleData
            const changed = Object.keys(values).filter(k => !sameJson(ruleInFile[k], values[k]))
            if (!changed.length || dryRun) {
                return {success: true, message: changed.length ? 'Prüfung ok' : 'Keine Änderung', keys: changed, values}
            }
            const before = storedHostruleValues(ruleInFile, changed)
            changed.forEach(k => {
                if (values[k] === null) {
                    // empty / off = default (a subdomain inherits the value of the main domain)
                    delete ruleInFile[k]
                } else {
                    ruleInFile[k] = values[k]
                }
            })
            await writeJsonAtomic(ruleData.filePath, ruleData.fileContent)
            // history (extension history) and other listeners - they must not slow down or break the save
            try {
                Hook.call('hostruleUpdated', {db, context, hostruleKey: key, keys: changed, before, batchId})
            } catch (e) {
                console.warn('hostruleUpdated hook failed', e.message)
            }
            return {success: true, message: 'Gespeichert', keys: changed, values}
        })
    } catch (e) {
        return {success: false, message: e && e.message ? e.message : String(e), keys: []}
    }
}


// ─── history ─────────────────────────────────────────────────────────────────────────────────────────

const HISTORY_TYPE = 'Hostrule'
const HISTORY_MAX = 100

const visibleData = (data, isAdmin) => {
    if (isAdmin) {
        return data
    }
    const result = {_id: data._id}
    Object.keys(data).forEach(k => {
        if (HOSTRULE_USER_KEYS.indexOf(k) >= 0) result[k] = data[k]
    })
    return result
}

/**
 * Changes of a hostrule, newest first (entries of the history extension: values before each change).
 * @returns {success, entries: [{_id, date, keys, before, user, via, token}]}
 */
export const hostruleHistory = async ({db, context, hostruleKey, limit = 50}) => {
    const key = normalizeHostruleKey(hostruleKey)
    const access = await accessibleHostrules(db, context)
    if (!allowsHostrule(access, key)) {
        return {success: false, message: 'Keine Berechtigung', entries: []}
    }
    const max = Math.min(Math.max(parseInt(limit) || 50, 1), HISTORY_MAX)
    // index data._id (extension history), only the needed fields
    const docs = await db.collection('History').find({'data._id': key, type: HISTORY_TYPE},
        {projection: {data: 1, 'meta.keys': 1, 'meta.via': 1, 'meta.token': 1, createdBy: 1}})
        .sort({_id: -1}).limit(max).toArray()
    // user names with one query
    const userIds = [...new Set(docs.map(d => d.createdBy && String(d.createdBy)).filter(Boolean))]
    const users = {}
    if (userIds.length) {
        const {ObjectId} = await import('mongodb')
        const list = await db.collection('User').find({_id: {$in: userIds.filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))}},
            {projection: {username: 1}}).toArray()
        list.forEach(u => users[String(u._id)] = u.username)
    }
    const entries = docs.map(d => {
        const data = visibleData(d.data || {}, access.all)
        const keys = ((d.meta && d.meta.keys) || []).filter(k => data[k] !== undefined)
        const before = {}
        keys.forEach(k => before[k] = data[k])
        return {
            _id: String(d._id),
            date: d._id.getTimestamp().toISOString(),
            keys,
            before,
            user: users[String(d.createdBy)] || null,
            via: (d.meta && d.meta.via) || null,
            token: (d.meta && d.meta.token) || null
        }
    }).filter(e => e.keys.length)
    return {success: true, entries}
}

/**
 * Sets the fields of a history entry back to their values before that change. Goes through saveHostrule
 * (rights, validation) and is itself recorded in the history, so a restore can be undone too.
 * @returns {success, message, keys}
 */
export const restoreHostrule = async ({db, context, historyId}) => {
    const {ObjectId} = await import('mongodb')
    if (!historyId || !ObjectId.isValid(String(historyId))) {
        return {success: false, message: 'Ungültiger Eintrag', keys: []}
    }
    const entry = await db.collection('History').findOne({_id: new ObjectId(String(historyId)), type: HISTORY_TYPE},
        {projection: {data: 1, 'meta.keys': 1}})
    if (!entry || !entry.data || !entry.data._id) {
        return {success: false, message: 'Eintrag nicht gefunden', keys: []}
    }
    const access = await accessibleHostrules(db, context)
    if (!allowsHostrule(access, entry.data._id)) {
        // same answer as for an entry that doesn't exist
        return {success: false, message: 'Eintrag nicht gefunden', keys: []}
    }
    const keys = ((entry.meta && entry.meta.keys) || []).filter(k => access.all || HOSTRULE_EDITABLE_KEYS.indexOf(k) >= 0)
    if (!keys.length) {
        return {success: false, message: 'Dieser Eintrag enthält nur Felder, die nur Administratoren ändern können', keys: []}
    }
    const values = {}
    keys.forEach(k => values[k] = entry.data[k] === undefined ? null : entry.data[k])
    return saveHostrule({db, context, hostruleKey: entry.data._id, hostrule: values})
}
