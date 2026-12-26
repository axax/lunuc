/**
 * Target of a redirect that comes from the address (?forward=...): only a path or url of this site, otherwise fallback.
 * No other host ("//host", "/\host") and no "javascript:" url. Browsers ignore control characters in urls.
 */
export const sameSiteUrl = (url, fallback) => {
    url = String(url || '').replace(/[\u0000-\u001f]/g, '').trim()
    return url.indexOf(location.origin + '/') === 0 || /^\/(?![\/\\])/.test(url) ? url : fallback
}
