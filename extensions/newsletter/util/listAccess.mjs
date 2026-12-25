import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import {filterReadableIds} from '../../../api/util/dbquery.mjs'
import {ApiError} from '../../../api/error.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'

// "id" | ObjectId | {_id}
const idsOf = values => (Array.isArray(values) ? values : [values]).filter(Boolean).map(v => (v._id || v).toString())

const throwIfNotReadable = async ({db, context, typeName, ids, message}) => {
    const readable = await filterReadableIds({db, context, typeName, ids: ids.filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))})
    if (!ids.every(id => readable.has(id))) {
        throw new ApiError(message)
    }
}

/*
 Several customers can share one installation: with send_newsletter somebody may only use the lists he sees in the
 admin (own ones, with manage_other_users all of them).
 known: lists that may be used anyway - the ones that are already saved in the mailing, maybe by an administrator
 */
export const checkListAccess = async ({db, context, lists, known}) => {
    if (!lists || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        return
    }
    const knownIds = idsOf(known)
    await throwIfNotReadable({
        db, context, typeName: 'NewsletterList', ids: idsOf(lists).filter(id => !knownIds.includes(id)),
        message: 'No permission to use this newsletter list'
    })
}

export const checkMailingAccess = ({db, context, mailing}) =>
    throwIfNotReadable({
        db, context, typeName: 'NewsletterMailing', ids: idsOf(mailing), message: 'No permission to send this mailing'
    })
