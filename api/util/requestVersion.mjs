/**
 * Protected live: a hostrule with {protectLive: true} (e.g. lixs.ch) - editors (access to the admin) and
 * logins limited to scopes (ai tokens) without the capability publish_staging can't change versioned data
 * on live, only in a version (staging), from where somebody with publish_staging takes it over. Visitors,
 * other logins (e.g. a form of the website) and the server code itself are not affected. The version to work in is {stagingVersion} of the hostrule (default
 * "staging"), the client offers to switch to it (header x-lunuc-live-protected).
 *
 * The version of the data (api/util/versionOverlay.mjs) a request works in:
 *
 *   1. chosen by the user: header x-lunuc-version, cookie lunucVersion (admin version switch) or the
 *      graphql variable _version (/@version/slug urls, admin lists) - only for logged in users with the
 *      capability view_staging (all roles but subscriber), for everybody else it is ignored (visitors
 *      always see live)
 *      "live" / "default" chooses live explicitly
 *   2. the hostrule of the host: {version: "staging"} (e.g. staging.lixs.ch) - like 1. only for logged in
 *      users with view_staging, unless the hostrule has {versionPublic: true}; everybody else sees live
 *      (server/server.mjs sends them to the login)
 *   3. live
 *
 * Hostrule {stagingPublic: true}: its stagingVersion (default "staging") can be chosen by everybody, also without
 * login (cookie / ?lunucVersion= link, util/hostrules.mjs publicLinkVersion) - and left again with "live".
 *
 * Which names are versions (isAllowedVersion): the ones of the hostrules (version, stagingVersion), "staging"
 * and the versions that already have changes. A new name only for users with publish_staging - a typo or
 * a link of somebody else never creates a version silently. Never a name that another collection
 * <Type>_<name> uses (e.g. the full copies of "manage versions").
 */
import Util from './index.mjs'
import {parseCookies} from './parseCookies.mjs'
import {getBestMatchingHostRule, getHostRules, publicLinkVersion} from '../../util/hostrules.mjs'
import {CAPABILITY_VIEW_STAGING, CAPABILITY_PUBLISH_STAGING, CAPABILITY_ACCESS_ADMIN_PAGE} from '../../util/capabilities.mjs'
import {isScopedContext} from './accessScope.mjs'
import {getHostFromHeaders} from '../../util/host.mjs'
import {isValidVersion, scanVersionCollections} from './versionOverlay.mjs'

export const VERSION_HEADER = 'x-lunuc-version'
export const VERSION_COOKIE = 'lunucVersion'
export const LIVE_PROTECTED_HEADER = 'x-lunuc-live-protected'
// the host always shows this version (hostrule version): the client offers no switch to live there
export const HOST_VERSION_HEADER = 'x-lunuc-host-version'
const DEFAULT_STAGING_VERSION = 'staging'
const LIVE_NAMES = ['live', 'default']

// like everywhere in the api (util/host.mjs): x-host-rule, x-forwarded-host, host. The web server sets
// x-host-rule for its proxy (a value of the client is removed there) and for its preload of the page data
// (server/util/file.mjs) - that request has no x-forwarded-host: without it the preloaded page and layout
// in the html came from live on a host of a version
const requestHost = req => String(getHostFromHeaders(req.headers) || '').split(',')[0].trim()

// like server/server.mjs (getMergedHostrule): general.json applies to every host, the own hostrule wins -
// the web server (login, noindex) and the api (data) see the same version
const hostruleOf = req => {
    const host = requestHost(req)
    if (!host) return {}
    const general = (getHostRules(false) || {}).general || {}
    const {hostrule} = getBestMatchingHostRule(host, false, false) || {}
    return {...general, ...(hostrule || {})}
}

const versionOfHostrule = hostrule => isValidVersion(hostrule.version) ? hostrule.version : undefined

// versions named in the hostrules (+ the default)
const configuredVersions = () => {
    const names = new Set([DEFAULT_STAGING_VERSION])
    Object.values(getHostRules(false) || {}).forEach(entry => {
        const rule = entry && (entry.hostrule || entry)
        if (!rule) return
        if (isValidVersion(rule.version)) names.add(rule.version)
        if (isValidVersion(rule.stagingVersion)) names.add(rule.stagingVersion)
    })
    return names
}

// the existing version collections - listCollections is not run per request
const SCAN_TTL_MS = 30 * 1000
const SCAN_MIN_INTERVAL_MS = 5 * 1000
let scan = null, scanAt = 0, scanRunning = null
const versionCollections = async (db, fresh) => {
    const age = Date.now() - scanAt
    if (scan && age < SCAN_TTL_MS && !(fresh && age >= SCAN_MIN_INTERVAL_MS)) return scan
    if (!scanRunning) {
        scanRunning = scanVersionCollections(db).then(result => {
            scan = result
            scanAt = Date.now()
            return result
        }).finally(() => scanRunning = null)
    }
    return scanRunning
}

const refusedLogged = new Set()
const refused = (name, reason) => {
    if (refusedLogged.size < 100 && !refusedLogged.has(name)) {
        refusedLogged.add(name)
        console.warn(`version "${name}" refused: ${reason}`)
    }
    return false
}

/** may the request work in the version name (see above) */
export const isAllowedVersion = async (db, context, name) => {
    let found = await versionCollections(db)
    if (found.foreign.has(name)) return refused(name, 'another collection uses this name')
    if (configuredVersions().has(name) || found.overlays.has(name)) return true
    // maybe created a moment ago (in another process): look again
    found = await versionCollections(db, true)
    if (found.foreign.has(name)) return refused(name, 'another collection uses this name')
    if (found.overlays.has(name)) return true
    if (context && context.id && await Util.userHasCapability(db, context, CAPABILITY_PUBLISH_STAGING)) return true
    return refused(name, 'unknown version - only users with publish_staging create new ones')
}

/**
 * a version chosen by the user: the version, null for live, undefined if there is no (allowed) choice
 * @param hostrule of the request: its public version (stagingPublic) can be chosen without login / view_staging
 */
export const chosenVersion = async (db, context, value, hostrule) => {
    if (!value) return undefined
    const name = String(value).trim()
    const live = LIVE_NAMES.includes(name)
    if (!live && !isValidVersion(name)) return undefined
    const canViewStaging = !!(context && context.id && await Util.userHasCapability(db, context, CAPABILITY_VIEW_STAGING))
    if (!canViewStaging) {
        // without the right only the public version of the host - and back to live from it
        const publicVersion = publicLinkVersion(hostrule)
        if (!publicVersion || !(live || name === publicVersion)) return undefined
    }
    if (live) return null
    return await isAllowedVersion(db, context, name) ? name : undefined
}

/**
 * context of the request (after the login is known) for runRequestContext:
 *   version:        the chosen one, otherwise the one of the hostrule
 *   liveReadOnly:   live of the host is protected for this user
 *   stagingVersion: with liveReadOnly, the version to work in instead
 *   hostVersion:    the version of the hostrule (the host always shows it, without a choice)
 */
export const requestVersionContext = async (db, req) => {
    const hostrule = hostruleOf(req)
    const context = req.context
    const liveReadOnly = !!(hostrule.protectLive && context && context.id &&
        (isScopedContext(context) || await Util.userHasCapability(db, context, CAPABILITY_ACCESS_ADMIN_PAGE)) &&
        !await Util.userHasCapability(db, context, CAPABILITY_PUBLISH_STAGING))
    const stagingVersion = liveReadOnly ? (isValidVersion(hostrule.stagingVersion) ? hostrule.stagingVersion : DEFAULT_STAGING_VERSION) : undefined
    const choice = req.headers[VERSION_HEADER] || parseCookies(req)[VERSION_COOKIE]
    if (choice) {
        const version = await chosenVersion(db, context, choice, hostrule)
        if (version !== undefined) return {version: version || undefined, liveReadOnly, stagingVersion, hostVersion: versionOfHostrule(hostrule)}
    }
    const hostVersion = versionOfHostrule(hostrule)
    const version = hostVersion && (hostrule.versionPublic === true ? hostVersion : await chosenVersion(db, context, hostVersion, hostrule))
    return {version: version || undefined, liveReadOnly, stagingVersion, hostVersion}
}
