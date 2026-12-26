import Util from './index.mjs'
import {CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_MANAGE_SAME_GROUP} from '../../util/capabilities.mjs'

// view_cms_editor: extension cms (role contributor)
const STAFF_CAPABILITIES = [CAPABILITY_MANAGE_SAME_GROUP, CAPABILITY_ACCESS_ADMIN_PAGE, 'view_cms_editor']

/** true for people who work on the content, false for visitors and everybody who has only signed up */
export const isContentStaff = async (db, context) => {
    for (const capability of STAFF_CAPABILITIES) {
        if (await Util.userHasCapability(db, context, capability)) {
            return true
        }
    }
    return false
}

/**
 * Rights through a group (ownerGroup) are for people who work on the content. A site can put everybody who
 * signs up into the group that owns its entries (hook beforeSignUp): with nothing but the rights of a
 * subscriber they must not read, change or delete the entries of all others.
 * @returns {Promise<Object>} the context, without groups if they give no rights
 */
export const groupRightsContext = async (db, context) =>
    !context?.group?.length || await isContentStaff(db, context) ? context : {...context, group: []}

export const userHasAccessToObject =(context, item) =>{
    const createdByIdAsString = item.createdBy?(item.createdBy._id?item.createdBy._id.toString():item.createdBy.toString()):''
    if(createdByIdAsString === context.id){
        return true
    }
    if(context.junior && context.junior.indexOf(createdByIdAsString)>=0){
        return true
    }
    if(item?.ownerGroup?.length>0 && context?.group?.length>0){
        for(const ownerGroup of item.ownerGroup){
            const ownerGroupAsString = ownerGroup.toString()
            if(context.group.indexOf(ownerGroupAsString)>=0){
                return true
            }
        }
    }
    return false
}