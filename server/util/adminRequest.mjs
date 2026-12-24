import {contextByRequest} from '../../api/util/sessionContext.mjs'
import {validateContextUser} from '../../api/util/userSession.mjs'
import {getServerDb} from '../../api/database.mjs'

// admin only routes of the web server (backup download, server commands, heap dump, free ffmpeg options).
// The role comes from the token, the user is checked in the db: blocked / deleted users or
// tokens from before a password change are refused (no cache - this process doesn't get the
// cache invalidation of the api server).
export const isValidAdminRequest = async (req) => {
    const context = contextByRequest(req)
    if (!context.id || context.role !== 'administrator') {
        return false
    }
    const {db} = await getServerDb()
    if (!db) {
        return false
    }
    const validated = await validateContextUser(db, context, {noCache: true})
    return !!validated.id
}
