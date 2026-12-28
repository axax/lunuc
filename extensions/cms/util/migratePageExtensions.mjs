/**
 * Moves the page extensions (SEO, app settings) from KeyValueGlobal "PageExtensions-<slug>" into the field
 * pageExtensions of the CmsPage. Runs on every start of the api (hook dbready), after the first run there is
 * nothing left to find (indexed prefix query on key).
 *
 * The old entries are not deleted but renamed to "Migrated-PageExtensions-<slug>".
 */
export const OLD_KEY_PREFIX = 'PageExtensions-'
export const MIGRATED_PREFIX = 'Migrated-'

const parseValue = (value) => {
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value)
        } catch (e) {
            return null
        }
    }
    return value && value.constructor === Object ? value : null
}

/**
 * @param entries [{_id, key, value}] of KeyValueGlobal
 * @param pages [{_id, slug, pageExtensions}] - pageExtensions only has to show if there are some
 * @returns {pageUpdates, keyUpdates, skipped} operations for bulkWrite, keys that stay as they are
 */
export const planPageExtensionsMigration = (entries, pages, now = Date.now()) => {
    const pageBySlug = new Map(pages.map(page => [page.slug || '', page]))
    const pageUpdates = [], keyUpdates = [], skipped = []
    entries.forEach(({_id, key, value}) => {
        const page = pageBySlug.get(key.substring(OLD_KEY_PREFIX.length))
        const pageExtensions = parseValue(value)
        if (!page || !pageExtensions) {
            // no page with this slug (renamed or deleted), or not readable: needs a person
            skipped.push(key)
            return
        }
        if (!page.pageExtensions) {
            pageUpdates.push({
                updateOne: {
                    filter: {_id: page._id},
                    // modifiedAt: other servers with the same database notice the change of a cached page
                    update: {$set: {pageExtensions, modifiedAt: now}}
                }
            })
        }
        keyUpdates.push({updateOne: {filter: {_id}, update: {$set: {key: MIGRATED_PREFIX + key}}}})
    })
    return {pageUpdates, keyUpdates, skipped}
}

export const migratePageExtensions = async (db) => {
    const entries = await db.collection('KeyValueGlobal').find(
        {key: {$regex: '^' + OLD_KEY_PREFIX}},
        {projection: {key: 1, value: 1}}).toArray()
    if (!entries.length) {
        return
    }
    const pages = await db.collection('CmsPage').find(
        {slug: {$in: entries.map(({key}) => key.substring(OLD_KEY_PREFIX.length))}},
        {projection: {slug: 1, pageExtensions: 1}}).toArray()

    const {pageUpdates, keyUpdates, skipped} = planPageExtensionsMigration(entries, pages)
    // pages first: if this fails, the old entries are still there for the next start
    if (pageUpdates.length) {
        await db.collection('CmsPage').bulkWrite(pageUpdates, {ordered: false})
    }
    if (keyUpdates.length) {
        await db.collection('KeyValueGlobal').bulkWrite(keyUpdates, {ordered: false})
        console.log(`PageExtensions: ${pageUpdates.length} entries moved into their CmsPage`)
    }
    if (skipped.length) {
        console.warn(`PageExtensions: not moved, no page with this slug or no valid JSON: ${skipped.join(', ')}`)
    }
}
