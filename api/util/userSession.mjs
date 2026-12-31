import Util from './index.mjs'
import {ObjectId} from 'mongodb'

/*
 A login token (JWT) is valid for a long time (AUTH_EXPIRES_IN). Blocking a user, deleting a user
 or changing the password must end existing logins right away, so every request with a login is
 checked against the user:
 - the user must still exist and must not be blocked
 - the tokenVersion in the token must match the one of the user (it is increased on password change)
 Role, groups, juniors and domain are taken from the user as well: the ones in the token are from the
 time of the login, a role or group that was taken away must not work any longer.

 With the cache of the users and roles (Util.userById, Util.getUserRoles) this needs no query per request.
 */

// fields of the context that come from the login token
const LOGIN_FIELDS = ['id', 'username', 'role', 'domain', 'group', 'junior', 'tokenVersion',
    'accessScope', 'oauth', 'groupName', 'exp', 'iat', 'auth', 'accessTokenId']

/**
 * removes the login from the context itself (the request then counts as not logged in).
 * In place: properties that are not enumerable (requestInfo) stay.
 */
export const removeLogin = (context) => {
    if (context) {
        LOGIN_FIELDS.forEach(key => delete context[key])
    }
    return context
}

const toStringIds = list => list ? [].concat(list).map(String) : list

/**
 * The fields of the login that decide about the rights, as they look in a decoded token (ids as strings).
 */
export const getUserRights = async (db, user) => {
    const role = await Util.getUserRoles(db, user.role)
    return {
        role: role && role.name,
        domain: user.domain,
        group: toStringIds(user.group),
        junior: toStringIds(user.junior)
    }
}

export const isLoginStillValid = (user, context) =>
    !!user && !user.blocked && (user.tokenVersion || 0) === (context.tokenVersion || 0)

/**
 * Returns the context with the current rights of the user (set on the context itself) if its login is
 * still valid, otherwise a copy without the login (the request then counts as not logged in).
 * @param noCache read the user from the db instead of the cache - for processes that don't get
 *                the cache invalidation of the api (e.g. the web server)
 */
export const validateContextUser = async (db, context, {noCache = false} = {}) => {
    if (!context || !context.id || !db) {
        return context
    }
    const withoutLogin = () => {
        const result = {...context}
        LOGIN_FIELDS.forEach(key => delete result[key])
        return result
    }

    if (!ObjectId.isValid(context.id)) {
        return {...withoutLogin(), loginRevoked: true}
    }

    try {
        let user = await Util.userById(db, context.id, {noCache})
        if (!noCache && !isLoginStillValid(user, context)) {
            // The cache of this process may be outdated: a password change or an unblock on another
            // api process / node only clears the cache there. Check the db before rejecting, so a
            // valid login is never thrown out (only happens for rejected logins, so it is rare).
            user = await Util.userById(db, context.id, {noCache: true})
        }
        if (isLoginStillValid(user, context)) {
            return Object.assign(context, await getUserRights(db, user))
        }
    } catch (e) {
        // db not reachable: this request runs without login, but the login itself is not
        // revoked (no loginRevoked) - otherwise a short db outage would log out everybody
        console.warn('validateContextUser: could not load user', e.message)
        return withoutLogin()
    }
    // blocked, deleted or password changed - the auth cookie can be removed
    return {...withoutLogin(), loginRevoked: true}
}
