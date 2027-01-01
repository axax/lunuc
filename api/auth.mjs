import jwt from 'jsonwebtoken'
import Util from './util/index.mjs'
import {_t} from '../util/i18nServer.mjs'
import {SECRET_KEY,AUTH_EXPIRES_IN} from './constants/index.mjs'
import {contextByRequest, removeAuthCookies, setAuthCookies} from './util/sessionContext.mjs'
import {validateContextUser, removeLogin} from './util/userSession.mjs'
import {isScopedContext, isScopedRequestAllowed, RENDER_SCOPE} from './util/accessScope.mjs'
import {USE_COOKIES} from './constants/index.mjs'
import {runRequestContext} from './util/versionOverlay.mjs'
import {requestVersionContext, chosenVersion, VERSION_HEADER, LIVE_PROTECTED_HEADER, HOST_VERSION_HEADER} from './util/requestVersion.mjs'
import {ObjectId} from 'mongodb'
import crypto from 'crypto'
import HookAsync from '../util/hookAsync.mjs'
import Hook from '../util/hook.cjs'

/*
 Two-factor authentication: after a correct password, users with "twoFactor" only get a short
 lived pending token. The real login token is issued after the second factor (passkey or
 recovery code - see extensions/webauthn). The pending token is signed with its own key, so it
 can never be used as a login token.
 */
const TWO_FACTOR_SECRET = crypto.createHash('sha256').update('lunuc-2fa:' + SECRET_KEY).digest()
const TWO_FACTOR_EXPIRES_IN = '5m'
const RENDER_EXPIRES_IN = '5m'

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/*
 Accounts a domain can see: its own ones and $ALL. Without domain only accounts that have none.
 Used by the login, the password reset and the "already taken" checks - they have to agree, otherwise
 a sign up is refused because of an account that can not be used for the login there.
 */
export const userDomainMatch = domain => domain ? {$in: [domain, '$ALL']} : {$in: [null, '', '$ALL']}

/*
 Finds the account for a login or a password reset - same domain rules for both.
 Exact match first (username or email). Email addresses are case-insensitive in practice
 (mobile keyboards capitalize the first letter), so for an email a case-insensitive match
 is used as fallback. Usernames stay case-sensitive.
 */
export const findUserForLogin = async (db, {username, domain}) => {
    if (typeof username !== 'string') {
        // only a plain name - an object would be a mongodb operator in the queries below
        // (e.g. username[$regex]=^adm from the urlencoded login form, see /graphql/login)
        return null
    }
    const domainMatch = userDomainMatch(domain)
    const userCollection = db.collection('User')

    let user = await userCollection.findOne({domain: domainMatch, $or: [{'email': username}, {'username': username}]})

    if (!user && typeof username === 'string' && username.indexOf('@') > 0) {
        user = await userCollection.findOne({domain: domainMatch, email: {$regex: `^${escapeRegex(username)}$`, $options: 'i'}})
    }
    return user
}

export const auth = {
    createToken: async ({username, password, domain, db, context}) => {

        // lastLogin is only written after a successful login (before: on every attempt, also with a
        // wrong password). The returned user is the document before the update, as before.
        const user = await findUserForLogin(db, {username, domain})


        // "anonymous" is the shared identity of all visitors that are not logged in - never a login
        if (!user || !password || user.username === 'anonymous') {
            return {error: _t('core.login.invalid', context.lang), token: null, user: null}
        }else if(user.blocked){
            return {error: _t('core.login.blocked', context.lang), token: null, user: null}
        } else if (await Util.compareWithHashedPasswordAsync(password, user.password)) {
            if (user.twoFactor) {
                // second factor still missing - no login yet
                return {twoFactorToken: auth.createTwoFactorToken(user), token: null, user: null}
            }
            await db.collection('User').updateOne({_id: user._id}, {$set: {lastLogin: new Date().getTime()}})
            return await auth.signPayload(db, user)
        } else {
            // knownUser: the account exists, only the password was wrong - the login resolver
            // counts per-username attempts only for existing accounts (never sent to the client)
            return {error: _t('core.login.invalid', context.lang), token: null, user: null, knownUser: true}
        }
    },
    signPayload: async (db, user, payload, {expiresIn = AUTH_EXPIRES_IN} = {}) => {
        if(user && ObjectId.isValid(user)){
            user = await Util.userById(db, user)
        }

        user.role = await Util.getUserRoles(db, user.role)
        // from now on we'll identify the user by the id and the id is the only personalized value that goes into our token
        const fullPayload = {
            username: user.username,
            id: user._id,
            role: user.role.name,
            domain: user.domain,
            group: user.group,
            junior: user.junior,
            // increased on password change - older tokens are no longer accepted (see userSession.mjs)
            tokenVersion: user.tokenVersion || 0,
        ...payload}
        // extensions add flags the web server needs without a db (e.g. cms: cmsEditor)
        Hook.call('tokenPayload', {payload: fullPayload, user})
        const token = jwt.sign(fullPayload, SECRET_KEY, {expiresIn})
        return {token: token, user}

    },
    /*
     Short login to show a page as this user in a browser of the server: limited to the scope
     lunuc:render, because the scripts of the page run with it.
     */
    signRenderToken: async (db, userId) => {
        const {token} = await auth.signPayload(db, userId, {accessScope: [RENDER_SCOPE]}, {expiresIn: RENDER_EXPIRES_IN})
        return token
    },
    createTwoFactorToken: (user) => {
        return jwt.sign({uid: String(user._id), tv: user.tokenVersion || 0}, TWO_FACTOR_SECRET, {expiresIn: TWO_FACTOR_EXPIRES_IN})
    },
    // returns the user of a valid pending token or null
    verifyTwoFactorToken: async (db, twoFactorToken) => {
        let decoded
        try {
            decoded = jwt.verify(twoFactorToken, TWO_FACTOR_SECRET)
        } catch (e) {
            return null
        }
        if (!decoded || !ObjectId.isValid(decoded.uid)) {
            return null
        }
        const user = await db.collection('User').findOne({_id: new ObjectId(decoded.uid)})
        // password changed or 2fa disabled in the meantime
        if (!user || user.blocked || !user.twoFactor || (user.tokenVersion || 0) !== decoded.tv) {
            return null
        }
        return user
    },
    /*
     Everything after a successful login (password, password + second factor or passkey):
     cookies, forced password change and the login hook.
     */
    completeLogin: async ({db, req, result, metaObj = {}}) => {
        const {context} = req
        if (USE_COOKIES && !metaObj.oauth) {
            setAuthCookies(result, req, req.res)
            // delete token because it is handled by cookies
            delete result.token
        }

        if (result.user.requestNewPassword) {
            // generate reset token
            const resetToken = crypto.randomBytes(16).toString('hex')
            await db.collection('User').updateOne({_id: new ObjectId(result.user._id)}, {
                $set: {
                    passwordReset: new Date().getTime(),
                    resetToken
                }
            })
            result.resetToken = resetToken
        }

        await HookAsync.call('login', {req, result, context, db, user: result.user, metaObj})
        return result
    },
    initialize: (app, db) => {

        app.use(async (req, res, next) => {
            try {
                req.isHttps = req.headers['x-forwarded-proto'] === 'https'

                const context = contextByRequest(req, res)

                // blocked / deleted user or password changed since the token was issued
                req.context = await validateContextUser(db, context)
                if (req.context.loginRevoked && USE_COOKIES) {
                    removeAuthCookies(req, res)
                }

                // other kinds of login, e.g. personal access tokens (extension accesstoken).
                // Only for requests without login (a cookie login always wins).
                if (!req.context.id) {
                    await HookAsync.call('requestContext', {req, res, db})
                }

                // a login limited to lunuc: scopes only works for POST /graphql and the apis of its scopes
                // (see api/util/accessScope.mjs)
                if (isScopedContext(req.context) && !isScopedRequestAllowed(req)) {
                    removeLogin(req.context)
                }

                // the version of the data (staging) the request works in - always run in a fresh
                // context, so nothing carries over to the next request on the same connection
                // req.chooseVersion: for the graphql variable _version (util/graphqlExecute.mjs)
                req.chooseVersion = value => chosenVersion(db, req.context, value)
                const versionContext = await requestVersionContext(db, req)
                // the client shows that it works in a version, or that live is protected and where to
                // work instead (client/util/dataVersion.mjs)
                if (versionContext.version) {
                    res.setHeader(VERSION_HEADER, versionContext.version)
                } else if (versionContext.stagingVersion) {
                    res.setHeader(LIVE_PROTECTED_HEADER, versionContext.stagingVersion)
                }
                if (versionContext.hostVersion) {
                    res.setHeader(HOST_VERSION_HEADER, versionContext.hostVersion)
                }
                runRequestContext(versionContext, next)
            } catch (e) {
                next(e)
            }
        })
    }
}
