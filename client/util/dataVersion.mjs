/*
 Versions of the data (staging), client side.

 The server tells with every response (api/auth.mjs, api/util/graphqlExecute.mjs):
   x-lunuc-version         the response comes from this version (hostrule, cookie, /@version/ url)
   x-lunuc-live-protected  live is read only for this user, changes are made in this version
   x-lunuc-host-version    the host always shows this version (hostrule version, e.g. a preview domain):
                           there is no switch to live on it - live is edited on the real domain
 Only what the server confirms is shown - a cookie the server ignores (no admin access) shows nothing.

 Shown on every page (site and admin), without changing its layout:
   version:        a striped stripe at the top, a badge at the bottom left (link to the staging overview,
                   back to live) and [STAGING] in the title - nobody mistakes a version for live
   protected live: a badge with the switch to the version to work in
 The badge is small at first, open / small is remembered in the browser (per host). The stripe always stays.

 Activation for a browser: the cookie lunucVersion. ?lunucVersion=staging in any url sets it,
 ?lunucVersion=live removes it. "Link kopieren" copies such a url, to test the version in another browser or
 a private window (there too only a login with view_staging sees it - the cookie survives the login). The admin uses getDataVersionState / subscribeDataVersion /
 switchDataVersion (React: useSyncExternalStore).
 */
export const VERSION_COOKIE = 'lunucVersion'
const STRIPE_ID = 'lunuc-data-version-stripe'
const BADGE_ID = 'lunuc-data-version-badge'
const SMALL_KEY = 'lunucDataVersionSmall'
const TITLE_PREFIX = '[STAGING]'
const STRIPES = 'repeating-linear-gradient(-45deg,#fbbf24 0 10px,#f59e0b 10px 20px)'

let state = {version: null, protectedFor: null, hostVersion: null}
const listeners = new Set()

export const getDataVersionState = () => state
export const subscribeDataVersion = fn => {
    listeners.add(fn)
    return () => listeners.delete(fn)
}

const cookieVersion = () => {
    const match = document.cookie.match(new RegExp('(?:^|;\\s*)' + VERSION_COOKIE + '=([^;]*)'))
    return match ? decodeURIComponent(match[1]) : null
}

export const setVersionCookie = (version) => {
    document.cookie = version ?
        `${VERSION_COOKIE}=${encodeURIComponent(version)}; path=/; max-age=2592000; SameSite=Lax` :
        `${VERSION_COOKIE}=; path=/; max-age=0; SameSite=Lax`
}

/**
 * works from now on in the version (null: live) - reloads, because everything loaded so far comes
 * from the other version. href: where to go (default: the current page, without /@version/)
 */
export const switchDataVersion = (version, href) => {
    setVersionCookie(version)
    window.location.href = href || window.location.href.replace(/\/@[a-z0-9_-]+\//, '/')
}

/** url that opens href (default: the current page) in the version - in any browser */
export const versionLink = (version, href) => {
    const url = new URL(href || window.location.href, window.location.href)
    url.pathname = url.pathname.replace(/^\/@[a-z0-9_-]+\//, '/')
    url.searchParams.set(VERSION_COOKIE, version)
    return url.toString()
}

/** copies text to the clipboard - resolves true when it worked */
export const copyText = (text) => {
    if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text).then(() => true, () => false)
    }
    // http (e.g. a local test host) has no clipboard api
    const area = document.createElement('textarea')
    area.value = text
    area.style.cssText = 'position:fixed;top:-1000px;opacity:0'
    document.body.appendChild(area)
    area.select()
    let ok = false
    try {
        ok = document.execCommand('copy')
    } catch (e) {
        // not possible - the caller shows the link
    }
    area.remove()
    return Promise.resolve(ok)
}

// version of a ?lunucVersion= link without login: checked with the first answer of the api (noteDataVersion)
let versionToConfirm = null

/**
 * ?lunucVersion=... in the url (at the start of the app): set / remove the cookie, url without the parameter.
 * Without login: if the server doesn't show the version (only logins with view_staging, or a hostrule with
 * versionPublic - api/util/requestVersion.mjs), the first answer of the api sends to the login - the cookie
 * survives the login.
 */
export const applyVersionFromUrl = () => {
    const url = new URL(window.location.href)
    const value = url.searchParams.get(VERSION_COOKIE)
    if (value === null) return
    const live = /^(live|default)?$/.test(value)
    setVersionCookie(live ? null : value)
    url.searchParams.delete(VERSION_COOKIE)
    // authRole: the readable part of the login cookie (api/util/sessionContext.mjs)
    if (!live && !/(?:^|;\s*)authRole=/.test(document.cookie)) {
        versionToConfirm = value
        // middleware/graphql.js loads this file only with a version header - also needed for the check without it
        _app_.confirmDataVersion = true
    }
    window.history.replaceState(window.history.state, '', url.toString())
}

const loginIfVersionNotShown = version => {
    const wanted = versionToConfirm
    versionToConfirm = null
    _app_.confirmDataVersion = false
    if (version === wanted || window.location.pathname.startsWith(adminUrl(''))) return false
    const loc = window.location
    window.location.replace(adminUrl('/login?forward=' + encodeURIComponent(loc.pathname + loc.search + loc.hash)))
    return true
}

// ─── display ───────────────────────────────────────────────────────────────────────────────
const keepTitlePrefix = () => {
    const prefix = () => {
        // compared without a trailing space: the browser trims document.title, an empty title got the prefix twice
        if (!document.title.startsWith(TITLE_PREFIX)) document.title = TITLE_PREFIX + ' ' + document.title
    }
    prefix()
    const title = document.querySelector('title')
    if (title && window.MutationObserver) {
        new MutationObserver(prefix).observe(title, {childList: true, characterData: true, subtree: true})
    }
}

const element = (tag, text, style, onClick) => {
    const el = document.createElement(tag)
    if (text) el.textContent = text
    if (style) el.style.cssText = style
    if (onClick) el.onclick = onClick
    return el
}

const BUTTON_STYLE = 'font:inherit;font-weight:600;padding:4px 10px;border:1px solid currentColor;border-radius:6px;' +
    'background:#fff;color:#1f2937;cursor:pointer;text-decoration:none;white-space:nowrap'

// null: not read yet. Kept here too, so the badge can be opened even without storage
let small = null

const isSmall = () => {
    if (small === null) {
        try {
            // only an explicit '0' (opened by the user) shows the badge open
            small = localStorage.getItem(SMALL_KEY) !== '0'
        } catch (e) {
            small = true
        }
    }
    return small
}

const setSmall = value => {
    small = value
    try {
        localStorage.setItem(SMALL_KEY, value ? '1' : '0')
    } catch (e) {
        // only remembered as long as the page is open
    }
    render()
}

const hasAdminAccess = () => {
    const role = _app_.user && _app_.user.role
    return !!(role && role.capabilities && role.capabilities.includes('access_admin_page'))
}

const adminUrl = path => ((_app_.config && _app_.config.ADMIN_BASE_URL) || '/admin') + path

const render = () => {
    const {version, protectedFor} = state
    let badge = document.getElementById(BADGE_ID)
    if (!version && !protectedFor) {
        if (badge) badge.remove()
        return
    }
    if (version && !document.getElementById(STRIPE_ID)) {
        // the stripe is never hidden: in a version every page is marked
        document.body.appendChild(element('div', null, `position:fixed;top:0;left:0;right:0;height:5px;z-index:2147483647;pointer-events:none;background:${STRIPES}`))
            .id = STRIPE_ID
        keepTitlePrefix()
    }
    if (!badge) {
        badge = document.body.appendChild(element('div'))
        badge.id = BADGE_ID
        badge.setAttribute('role', 'status')
    }
    badge.textContent = ''
    const collapsed = isSmall()
    badge.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;display:flex;align-items:center;gap:8px;' +
        'max-width:calc(100vw - 24px);box-sizing:border-box;padding:' + (collapsed ? '6px 10px' : '8px 10px 8px 14px') + ';' +
        'border-radius:10px;font:13px/1.3 system-ui,sans-serif;color:#1f2937;box-shadow:0 4px 16px rgba(0,0,0,.25);' +
        (version ? `background:${STRIPES};` : 'background:#e0f2fe;border:1px solid #7dd3fc;')

    const title = element('span', null, 'cursor:pointer;font-weight:700', () => setSmall(!collapsed))
    title.title = collapsed ? 'Mehr anzeigen' : 'Verkleinern'
    if (version) {
        title.textContent = collapsed ? `STAGING${version === 'staging' ? '' : ` «${version}»`} · nicht live` : `STAGING · Version «${version}»`
        badge.appendChild(title)
        if (collapsed) return
        badge.appendChild(element('span', 'Änderungen sind noch nicht live'))
        if (hasAdminAccess()) {
            // the overview is part of the admin - a reviewer without admin access only sees the version
            const review = element('a', 'Änderungen prüfen', BUTTON_STYLE)
            review.href = adminUrl('/staging')
            badge.appendChild(review)
        }
        const copy = element('button', 'Link kopieren', BUTTON_STYLE, () => {
            // on a host of the version (hostrule) the page itself is the link, otherwise the cookie parameter
            const link = cookieVersion() === version ? versionLink(version) : window.location.href
            copyText(link).then(ok => {
                copy.textContent = ok ? 'Kopiert ✓' : 'Kopieren nicht möglich'
                copy.title = link
                setTimeout(() => copy.textContent = 'Link kopieren', 2000)
            })
        })
        copy.title = 'Link zu dieser Seite in der Version, z. B. für einen anderen Browser oder ein privates Fenster'
        badge.appendChild(copy)
        if (cookieVersion() === version && state.hostVersion !== version) {
            badge.appendChild(element('button', 'Zur Live-Version', BUTTON_STYLE, () => switchDataVersion(null)))
        }
    } else {
        title.textContent = collapsed ? '🔒 Live' : '🔒 Live ist schreibgeschützt'
        badge.appendChild(title)
        if (collapsed) return
        badge.appendChild(element('span', 'Änderungen machst du auf Staging'))
        badge.appendChild(element('button', 'Auf Staging arbeiten', BUTTON_STYLE, () => switchDataVersion(protectedFor)))
    }
    badge.appendChild(element('button', '–', 'border:0;background:none;font:inherit;font-weight:700;cursor:pointer;padding:0 4px;color:inherit',
        () => setSmall(true))).title = 'Verkleinern'
}

/**
 * every response of the api: what the server says about the version (headers x-lunuc-version and
 * x-lunuc-live-protected) - shown as soon as it is known
 */
export const noteDataVersion = (version, protectedFor, hostVersion) => {
    if (typeof document === 'undefined') return
    if (versionToConfirm && loginIfVersionNotShown(version)) return
    // a version wins: in a version live can't be changed anyway
    const next = version ? {version, protectedFor: null} : {version: null, protectedFor: protectedFor || null}
    // a response without headers (e.g. a request of another kind) never removes what is known
    if (!next.version && !next.protectedFor) return
    next.hostVersion = hostVersion || state.hostVersion || null
    if (next.version === state.version && next.protectedFor === state.protectedFor && next.hostVersion === state.hostVersion) return
    // once in a version, this page stays marked (everything loaded comes from it)
    if (state.version && !next.version) return
    state = next
    _app_.dataVersion = state.version
    listeners.forEach(fn => fn())
    // in an iframe (editor preview, LunucOS) the page around it shows it
    if (window.top !== window) return
    if (document.body) {
        render()
    } else {
        document.addEventListener('DOMContentLoaded', render)
    }
}
