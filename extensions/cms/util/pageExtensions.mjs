/*
 pageExtensions of a CmsPage ({pwa, seo, …}): an object in the database, a json string in graphql.
 Pure module: used by the api and the client
 */
export const parsePageExtensions = (pageExtensions) => {
    if (typeof pageExtensions === 'string') {
        try {
            pageExtensions = JSON.parse(pageExtensions)
        } catch (e) {
            return undefined
        }
    }
    return pageExtensions && pageExtensions.constructor === Object ? pageExtensions : undefined
}

// json string for graphql
export const stringifyPageExtensions = (pageExtensions) =>
    pageExtensions && typeof pageExtensions !== 'string' ? JSON.stringify(pageExtensions) : pageExtensions

// first level merge, the same as the server does when changed extensions are saved. Returns a json string
export const mergePageExtensions = (current, changed) =>
    JSON.stringify({...parsePageExtensions(current), ...parsePageExtensions(changed)})

/*
 Values of a write (any way: editor, MCP / AI, import), changed in place: always a plain object, so GenericResolver
 merges it into the stored extensions (a save of the app keeps the seo values and the other way round).
 null removes an extension: stored as empty object, as the merge can't delete a key
 */
export const normalizePageExtensions = (data) => {
    if (!data || data.pageExtensions === undefined) {
        return
    }
    if (data.pageExtensions === null || data.pageExtensions === '') {
        // not set (e.g. import of a page without extensions)
        delete data.pageExtensions
        return
    }
    const pageExtensions = parsePageExtensions(data.pageExtensions)
    if (!pageExtensions) {
        throw new Error('pageExtensions must be a JSON object, e.g. {"pwa": {"name": "…"}}')
    }
    data.pageExtensions = {}
    Object.keys(pageExtensions).forEach(key => {
        data.pageExtensions[key] = pageExtensions[key] === null ? {} : pageExtensions[key]
    })
}
