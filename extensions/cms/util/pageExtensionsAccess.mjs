import Util from '../../../api/util/index.mjs'
import {userHasAccessToObject} from '../../../api/util/access.mjs'
import {CAPABILITY_MANAGE_TYPES, CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {CAPABILITY_MANAGE_CMS_CONTENT} from '../constants/index.mjs'
import {PAGE_APP_KEY_PREFIX} from './pageApp.mjs'

/*
 PageExtensions-<slug> (editor: SEO incl. Vorschaubild / og:image, PWA of a page) is a KeyValueGlobal.
 Changing an existing entry follows the normal KeyValueGlobal rules (own / junior / ownerGroup).
 Creating one needs manage_types - so a page editor can't set the SEO of a page that has no entry yet.
 Here: whoever may edit the page (manage_cms_content + own page / page of a junior or of one of the
 user's groups / manage_other_users, like userHasRightsToChangePage in the cms resolver) may create it.
 The new entry gets the owner (createdBy, ownerGroup) of the page, later changes go the normal way.
*/
const isPageExtensionsKey = (key) => typeof key === 'string' && key.startsWith(PAGE_APP_KEY_PREFIX)

const pageEditableBy = async (db, context, slug) => {
    if (!Util.isUserLoggedIn(context) || !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_CMS_CONTENT)) {
        return null
    }
    const page = await db.collection('CmsPage').findOne({slug}, {projection: {createdBy: 1, ownerGroup: 1}})
    if (!page) {
        return null
    }
    if (await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS) || userHasAccessToObject(context, page)) {
        return page
    }
    return null
}

export const extendSetKeyValueGlobal = (db, resolvers) => {
    const original = resolvers.Mutation && resolvers.Mutation.setKeyValueGlobal
    if (!original) {
        return
    }
    resolvers.Mutation.setKeyValueGlobal = async (args, req, ...rest) => {
        const context = req && req.context
        if (args && isPageExtensionsKey(args.key) &&
            !await db.collection('KeyValueGlobal').findOne({key: args.key}, {projection: {_id: 1}}) &&
            !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_TYPES)) {
            const page = await pageEditableBy(db, context, args.key.substring(PAGE_APP_KEY_PREFIX.length))
            const admin = page && await Util.userByName(db, 'admin')
            if (admin) {
                // create with the rights of admin, then hand it over to the owner of the page
                const adminContext = Object.assign({}, context, {id: admin._id.toString(), username: admin.username})
                const result = await original(args, Object.assign({}, req, {context: adminContext}), ...rest)
                const owner = {createdBy: page.createdBy || admin._id}
                if (page.ownerGroup && page.ownerGroup.length) {
                    owner.ownerGroup = page.ownerGroup
                }
                await db.collection('KeyValueGlobal').updateOne({key: args.key}, {$set: owner})
                console.log(`setKeyValueGlobal: ${args.key} created by ${context.username} (page editor), owner = owner of the page`)
                return result
            }
        }
        return original(args, req, ...rest)
    }
}
