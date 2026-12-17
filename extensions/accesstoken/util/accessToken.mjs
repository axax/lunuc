/**
 * Personal access tokens: "lunuc_pat_<random>", only accepted as "Authorization: Bearer ..." on
 * POST /graphql and always limited to lunuc: scopes (see api/util/accessScope.mjs).
 *
 * Only the sha256 hash is stored. A token is valid while it is not revoked, not expired, the user
 * exists and is not blocked and the tokenVersion of the user is the one at creation time (a
 * password change ends all tokens of the user, like all logins).
 */
import crypto from 'crypto'
import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import Hook from '../../../util/hook.cjs'
import {getLunucScopes} from '../../../api/util/accessScope.mjs'
import {ACCESS_TOKEN_PREFIX, ACCESS_TOKEN_COLLECTION, MAX_TOKENS_PER_USER} from '../constants.mjs'

// 32 bytes -> 43 chars base64url
const TOKEN_RE = new RegExp('^' + ACCESS_TOKEN_PREFIX + '[A-Za-z0-9_-]{43}$')

export const generateAccessToken = () => ACCESS_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url')

export const hashAccessToken = (token) => crypto.createHash('sha256').update(token, 'utf8').digest('hex')

// shown in the list to recognize a token ("lunuc_pat_AbC123…")
export const displayPrefix = (token) => token.substring(0, ACCESS_TOKEN_PREFIX.length + 6)

/**
 * the token of an "Authorization: Bearer lunuc_pat_..." header or null (cheap - called for every
 * request without login)
 */
export const bearerAccessToken = (req) => {
    const header = req.headers && req.headers.authorization
    if (!header || header.length > 200 || !header.startsWith('Bearer ' + ACCESS_TOKEN_PREFIX)) {
        return null
    }
    const token = header.substring(7).trim()
    return TOKEN_RE.test(token) ? token : null
}


// ─── cache of looked up tokens (hash -> {doc, at}) ───────────────────────────────────────────
// Positive and negative results are kept shortly. Revoking in this process clears the entry right
// away; another api process (cluster) notices it after at most CACHE_TTL_MS.
const CACHE_TTL_MS = 60 * 1000
const CACHE_MAX = 1000
const cache = new Map()

export const clearAccessTokenCache = (tokenHash) => {
    if (tokenHash) {
        cache.delete(tokenHash)
    } else {
        cache.clear()
    }
}

const loadTokenDoc = async (db, tokenHash) => {
    const cached = cache.get(tokenHash)
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
        return cached.doc
    }
    const doc = await db.collection(ACCESS_TOKEN_COLLECTION).findOne({tokenHash})
    if (cache.size >= CACHE_MAX) {
        // oldest first (insertion order)
        cache.delete(cache.keys().next().value)
    }
    cache.set(tokenHash, {doc, at: Date.now()})
    return doc
}

// lastUsedAt / lastUsedIp at most once per minute and token, never awaited
const LAST_USED_INTERVAL_MS = 60 * 1000
const touchLastUsed = (db, doc, ip) => {
    const now = Date.now()
    if (doc.lastUsedAt && now - doc.lastUsedAt < LAST_USED_INTERVAL_MS) {
        return
    }
    doc.lastUsedAt = now
    db.collection(ACCESS_TOKEN_COLLECTION).updateOne({_id: doc._id}, {$set: {lastUsedAt: now, lastUsedIp: ip || null}})
        .catch(e => console.warn('accesstoken: could not update lastUsedAt', e.message))
}

/**
 * the login context of a token, or null if the token is not valid (any reason - the caller
 * treats the request as not logged in)
 */
export const contextForAccessToken = async (db, token, {ip} = {}) => {
    const doc = await loadTokenDoc(db, hashAccessToken(token))
    if (!doc || doc.revoked || !doc.expiresAt || doc.expiresAt < Date.now()) {
        return null
    }
    // a token without lunuc: scope would be an unlimited login - never accepted
    const accessScope = getLunucScopes({accessScope: doc.scopes})
    if (accessScope.length === 0 || !doc.createdBy) {
        return null
    }
    const user = await Util.userById(db, doc.createdBy.toString())
    if (!user || user.blocked || (user.tokenVersion || 0) !== (doc.tokenVersion || 0)) {
        return null
    }
    const role = await Util.getUserRoles(db, user.role)

    // same fields as the login token (api/auth.mjs signPayload), as they look after the JWT round trip
    const payload = {
        username: user.username,
        id: user._id.toString(),
        role: role && role.name,
        domain: user.domain,
        group: user.group ? user.group.map(g => g.toString()) : user.group,
        junior: user.junior ? user.junior.map(j => j.toString()) : user.junior,
        tokenVersion: user.tokenVersion || 0,
        accessScope,
        accessTokenId: doc._id.toString(),
        // shown in the history ("changed by Claude"), no extra query: the doc is loaded anyway
        accessTokenName: doc.name
    }
    Hook.call('tokenPayload', {payload, user})
    touchLastUsed(db, doc, ip)
    return payload
}

/**
 * hook requestContext (api/auth.mjs): login with "Authorization: Bearer lunuc_pat_..."
 */
export const applyAccessTokenLogin = async ({req, db}) => {
    const token = bearerAccessToken(req)
    if (!token) {
        return
    }
    try {
        const payload = await contextForAccessToken(db, token, {ip: req.context.requestInfo && req.context.requestInfo.ip})
        if (payload) {
            // in place: session, lang, clientId and the non enumerable requestInfo stay
            Object.assign(req.context, payload)
        }
    } catch (e) {
        // db not reachable etc.: the request runs without login
        console.warn('accesstoken: login failed', e.message)
    }
}

export const toObjectId = id => (id && ObjectId.isValid(id) ? new ObjectId(id) : null)

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * creates a token for the user (createAccessToken of the profile / cli, and the OAuth of an AI app,
 * util/mcpOAuth.mjs). The scopes must already be checked against the rights of the user.
 * @returns {token, doc} - the token itself is never stored, only its hash
 */
export const createAccessTokenDoc = async (db, {userId, name, scopes, days, userAgent, meta}) => {
    const collection = db.collection(ACCESS_TOKEN_COLLECTION)
    const createdBy = toObjectId(userId)
    const now = Date.now()
    const active = await collection.countDocuments({createdBy, revoked: {$ne: true}, expiresAt: {$gt: now}})
    if (active >= MAX_TOKENS_PER_USER) {
        throw new Error(`too many active tokens (max. ${MAX_TOKENS_PER_USER}), revoke some first`)
    }
    const user = await Util.userById(db, userId)
    const token = generateAccessToken()
    const doc = {
        name,
        tokenHash: hashAccessToken(token),
        prefix: displayPrefix(token),
        scopes,
        createdBy,
        createdAt: now,
        expiresAt: now + days * DAY_MS,
        // a password change (higher tokenVersion) ends the token
        tokenVersion: (user && user.tokenVersion) || 0,
        revoked: false,
        createdUserAgent: userAgent,
        ...meta
    }
    const {insertedId} = await collection.insertOne(doc)
    doc._id = insertedId
    return {token, doc}
}
