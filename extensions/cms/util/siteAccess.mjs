import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import ClientUtil from '../../../client/util/index.mjs'
import {getHostRules} from '../../../util/hostrules.mjs'
import {createMatchForCurrentUser} from '../../../api/util/dbquery.mjs'
import {accessibleHostrules, findHostruleExact} from '../../../api/util/hostruleAccess.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'

// shown on every domain (SHARED_PAGE_PATTERNS in cmsPage.mjs)
const SHARED_SITES = ['core', 'system']

const siteOf = slug => String(slug).split('/')[0]

// sites with a domain of their own
const getSitesWithDomain = () => {
    const sites = new Set()
    const add = ({slugContext, slugFallback}) => [slugContext].concat(slugFallback?.slugContexts).forEach(context => {
        if (context && typeof context === 'string') {
            sites.add(siteOf(context))
        }
    })
    Object.values(getHostRules(false)).forEach(hostrule => {
        add(hostrule)
        Object.values(hostrule.subDomains || {}).forEach(add)
    })
    return sites
}

/*
 The pages of all sites are in one collection. The first part of the slug is the site: bbf/kontakt is
 www.bbf.ch/kontakt (slugContext of the hostrule). So the slug decides on whose domain a page is published.
 Without manage_other_users a page can only be created in, or moved to, a site
 - with a page the user may change (own, of a junior or of one of his groups), or
 - of one of his hostrules (user.hostrule), or
 - that is still free: no domain and no pages
 Nothing is checked on an installation with only one site (no hostrule with a slugContext).
 */
export const checkSiteAccess = async ({db, context, slug, _id}) => {
    if (slug === undefined || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        return
    }
    const sitesWithDomain = getSitesWithDomain()
    if (sitesWithDomain.size === 0) {
        return
    }
    slug = slug || ''
    const pageExists = async match => !!await db.collection('CmsPage').findOne(match, {projection: {_id: 1}})
    if (_id && await pageExists({_id: new ObjectId(String(_id)), slug})) {
        // the slug doesn't change
        return
    }
    const {keys} = await accessibleHostrules(db, context)
    const isInside = slugContext => !!slugContext && (slug + '/').startsWith(slugContext + '/')
    if (keys.some(key => isInside(findHostruleExact(key)?.hostrule.slugContext))) {
        return
    }
    const site = siteOf(slug)
    const pagesOfSite = {slug: {$regex: `^${ClientUtil.escapeRegex(site)}(/|$)`}}
    const access = await createMatchForCurrentUser({typeName: 'CmsPage', db, context, operation: 'update'})
    if (access && await pageExists({$and: [pagesOfSite, access]})) {
        return
    }
    if (SHARED_SITES.includes(site) || sitesWithDomain.has(site) || await pageExists(pagesOfSite)) {
        throw new Error(`No permission to create pages in "${site}"`)
    }
}
