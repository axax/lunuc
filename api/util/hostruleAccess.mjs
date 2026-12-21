/*
 Which hostrules (domains) a user may see and change. Every check of user.hostrule goes through this file:
 system/hostrules (dataResolver system.hostrules and serverScript), the statistics api, web projects and
 later the cli export / import of hostrules.

 Rules:
 - administrators (manage_other_users) have every hostrule
 - everybody else needs the capability of the caller (default manage_cms_pages) and only gets the hostrules
   listed in user.hostrule (comma separated, see the field hostrule in util/typesAdmin.mjs)
 - the comparison is exact (trimmed, lower case): "shop.lixs.ch" gives no rights on "lixs.ch" and the other
   way round. A subdomain needs its own entry. "general" is never a hostrule of a user
 - limited logins (cli / mcp tokens) get no more than their user (Util.userHasCapability)
 - users that are not administrators only see the fields of HOSTRULE_USER_KEYS, never paths, certificates,
   proxies and the like
*/
import {getHostRules, hostListFromString} from '../../util/hostrules.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../util/capabilities.mjs'

// same value as CAPABILITY_MANAGE_CMS_PAGES of the cms extension (core must not import an extension)
export const CAPABILITY_MANAGE_HOSTRULE = 'manage_cms_pages'

// link preview, author and languages of the domain (server/util/file.mjs applyShareMeta, _app_ inline script)
export const HOSTRULE_META_KEYS = ['metaAuto', 'metaTitle', 'metaDescription', 'metaImage', 'metaImageMedia', 'author',
    'defaultLanguage', 'languages', 'detectLang']

// fields a user with rights on the domain may change (system/hostrules saveHostrule). Everything else
// (paths, reverseProxy, certDir, htmlHead, slugContext, ...) could expose files of the server or run code
// and is reserved for administrators
export const HOSTRULE_EDITABLE_KEYS = ['redirects', 'regexRedirects', 'faviconTemplate', 'faviconBackground', 'sitemap',
    'llms', 'robots', 'ssrQueryWhitelist', 'sslCertProfile', ...HOSTRULE_META_KEYS]

// fields a user that is not an administrator sees: the editable ones plus a few read only values the page
// system/hostrules shows (login defaults, own index.html / favicon files, certificate switch)
export const HOSTRULE_USER_KEYS = [...HOSTRULE_EDITABLE_KEYS, 'defaultDomain', 'hideDomain', 'hideLogo', 'fileMapping',
    'createSSLCert', '_subDomain']

const NOT_A_HOSTRULE = ['general']

export const normalizeHostruleKey = (key) => typeof key === 'string' ? key.trim().toLowerCase() : ''

// value of user.hostrule ("a.ch, b.ch" or an array) -> ['a.ch', 'b.ch'] (trimmed, lower case, unique)
export const parseHostruleKeys = (value) => {
    const list = Array.isArray(value) ? value : String(value || '').split(',')
    const keys = []
    list.forEach(entry => {
        const key = normalizeHostruleKey(String(entry || ''))
        if (key && NOT_A_HOSTRULE.indexOf(key) < 0 && keys.indexOf(key) < 0) {
            keys.push(key)
        }
    })
    return keys
}

// pure part of accessibleHostrules (tested in test/unit/hostruleAccess.test.js)
export const resolveAccessibleHostrules = ({isAdmin, hasCapability, userHostrule}) => {
    if (isAdmin) {
        return {all: true, keys: []}
    }
    if (!hasCapability) {
        return {all: false, keys: []}
    }
    return {all: false, keys: parseHostruleKeys(userHostrule)}
}

export const allowsHostrule = (access, hostruleKey) => {
    const key = normalizeHostruleKey(hostruleKey)
    if (!key || !access) {
        return false
    }
    // administrators also have "general" (the file is edited by them anyway)
    return access.all === true || access.keys.indexOf(key) >= 0
}

// lazy: importing the api util pulls in the database code, the pure functions above don't need it
let _util
const loadUtil = async () => {
    if (!_util) {
        const mod = await import('./index.mjs')
        _util = mod.default || mod
    }
    return _util
}

/**
 * Hostrules of the logged in user.
 * @param options.capability capability a user that is not an administrator needs (default manage_cms_pages,
 *        null = none, e.g. for the statistics that check their own capability before)
 * @returns {all: true, keys: []} for administrators, otherwise {all: false, keys: ['lixs.ch', ...]}
 */
export const accessibleHostrules = async (db, context, {capability = CAPABILITY_MANAGE_HOSTRULE} = {}) => {
    if (!context || !context.id) {
        return {all: false, keys: []}
    }
    const Util = await loadUtil()
    if (await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        return resolveAccessibleHostrules({isAdmin: true})
    }
    const hasCapability = !capability || await Util.userHasCapability(db, context, capability)
    const user = hasCapability ? await Util.userById(db, context.id) : null
    return resolveAccessibleHostrules({isAdmin: false, hasCapability, userHostrule: user && user.hostrule})
}

// true if the logged in user may see / change the hostrule (options like accessibleHostrules)
export const hasHostruleAccess = async (db, context, hostruleKey, options) =>
    allowsHostrule(await accessibleHostrules(db, context, options), hostruleKey)

/*
 Exact lookup of a hostrule: its own rule, or the subdomain of a main rule (subDomains, merged like
 getBestMatchingHostRule). Unlike getBestMatchingHostRule there is no fallback to a parent domain - an entry
 "shop.lixs.ch" without own rule must not return the rule of lixs.ch.
 @returns {hostrule, host} or null
 */
export const findHostruleExact = (hostruleKey, hostrules = getHostRules(false)) => {
    const key = normalizeHostruleKey(hostruleKey)
    if (!key || !hostrules || NOT_A_HOSTRULE.indexOf(key) >= 0) {
        return null
    }
    if (hostrules[key]) {
        return {hostrule: hostrules[key], host: key}
    }
    const parents = hostListFromString(key).slice(1)
    for (let i = 0; i < parents.length; i++) {
        const parent = hostrules[parents[i]]
        if (parent && parent.subDomains && parent.subDomains[key]) {
            return {hostrule: {...parent, ...parent.subDomains[key], _subDomain: key}, host: parents[i]}
        }
    }
    return null
}

// fields of a hostrule a user that is not an administrator may see (see HOSTRULE_USER_KEYS)
export const hostruleForUser = (hostrule) => {
    const result = {}
    if (!hostrule) {
        return result
    }
    HOSTRULE_USER_KEYS.forEach(key => {
        if (hostrule[key] !== undefined) {
            result[key] = hostrule[key]
        }
    })
    return result
}

/**
 * Hostrules of the logged in user with their data, for lists (dataResolver system.hostrules).
 * Administrators: getHostRules() unchanged. Everybody else: {key: {hostrule, host}} of the own hostrules
 * that exist, only with the fields of HOSTRULE_USER_KEYS.
 */
export const listAccessibleHostrules = async (db, context, options) => {
    const access = await accessibleHostrules(db, context, options)
    if (access.all) {
        return getHostRules()
    }
    const hostrules = getHostRules(false)
    const result = {}
    access.keys.forEach(key => {
        const found = findHostruleExact(key, hostrules)
        if (found) {
            result[key] = {hostrule: hostruleForUser(found.hostrule), host: found.host}
        }
    })
    return result
}
