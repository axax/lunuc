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
