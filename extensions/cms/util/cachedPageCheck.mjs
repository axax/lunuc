import {ObjectId} from 'mongodb'

/*
 A loaded page stays in the cache of the api server for 24h. Every write through GenericResolver clears it there
 (../server.mjs), but not on the other servers with the same database, and a script can write directly to the
 collection. So a cached page is compared with the database when it is used: at most once a minute per page, one
 small query, and nobody waits for it - the next request gets the new version.
 */
const CHECK_INTERVAL_MS = 60 * 1000

// cached result of getCmsPage -> time it was loaded or checked
const checkedAt = new WeakMap()

export const markPageAsChecked = (cmsPages) => {
    checkedAt.set(cmsPages, Date.now())
}

/**
 * @param onOutdated called with the cached page if it was changed or deleted in the database
 */
export const checkCachedPage = (db, cmsPages, onOutdated) => {
    const page = cmsPages.results && cmsPages.results[0]
    if (!page || Date.now() - checkedAt.get(cmsPages) < CHECK_INTERVAL_MS) {
        return
    }
    markPageAsChecked(cmsPages)

    const compare = async () => {
        const current = await db.collection('CmsPage').findOne({_id: new ObjectId(page._id)}, {projection: {modifiedAt: 1}})
        if (!current || (current.modifiedAt || 0) !== (page.modifiedAt || 0)) {
            onOutdated(page)
        }
    }
    compare().catch(e => console.warn(`cached page ${page.slug} not checked: ${e.message}`))
}
