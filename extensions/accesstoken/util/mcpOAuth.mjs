/**
 * OAuth 2.1 for the MCP server (api system/ai/mcp), so an AI app (e.g. Claude: Settings ->
 * Connectors -> custom connector with the url https://<host>/lunucapi/system/ai/mcp) can connect
 * without copying a token. Flow of the MCP spec (authorization, 2025-06):
 *
 *  1. POST to the MCP server without token -> 401 with
 *     WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/..."
 *  2. GET /.well-known/oauth-protected-resource[/<mcp path>]  -> resource + authorization server (this host)
 *  3. GET /.well-known/oauth-authorization-server             -> endpoints below
 *  4. POST /oauth/mcp/register   dynamic client registration (public client, no secret)
 *  5. GET  /oauth/mcp/authorize  PKCE S256 required -> page /admin/profile/mcp-login (login + "Allow")
 *  6. POST /oauth/mcp/token      code + code_verifier -> personal access token lunuc_pat_... with
 *                                the only scope lunuc:mcp (same as "lunuc init", revocable in the profile)
 *
 * The token never has more than the rights of the user (scoped login, api/util/accessScope.mjs).
 * No refresh token: after expiry (DEFAULT_EXPIRES_IN_DAYS) the app asks for a new login.
 * Optional env LUNUC_MCP_OAUTH_REDIRECT_HOSTS (comma list, e.g. "claude.ai,claude.com") limits the
 * hosts an app may be registered with; without it every https host (and http on loopback) is allowed,
 * the page shows the host the access goes to.
 */
import crypto from 'crypto'
import {getDynamicConfig} from '../../../util/config.mjs'
import {
    MCP_LOGIN_PATH, MCP_PATH, MCP_SCOPE, DEFAULT_EXPIRES_IN_DAYS, ACCESS_TOKEN_COLLECTION
} from '../constants.mjs'
import {createAccessTokenDoc, clearAccessTokenCache, toObjectId} from './accessToken.mjs'

const CLIENT_COLLECTION = 'McpOAuthClient'
const REQUEST_COLLECTION = 'McpOAuthRequest'
const CODE_COLLECTION = 'McpOAuthCode'

const REQUEST_TTL_MS = 10 * 60 * 1000
const CODE_TTL_MS = 60 * 1000
// a registered app that never gets a token is removed after this time (extended with each token)
const CLIENT_TTL_MS = 180 * 24 * 60 * 60 * 1000
const MAX_REDIRECT_URIS = 5
const MAX_REGISTRATIONS_PER_HOUR = 30

const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex')
const randomId = () => crypto.randomBytes(32).toString('base64url')

export const mcpOrigin = req => {
    const h = req.headers || {}
    const host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim().toLowerCase()
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    const forwarded = String(h['x-forwarded-proto'] || '').split(',')[0].trim()
    const proto = forwarded === 'http' || forwarded === 'https' ? forwarded : (local ? 'http' : 'https')
    return `${proto}://${host}`
}

export const protectedResourceMetadataUrl = req => mcpOrigin(req) + '/.well-known/oauth-protected-resource' + MCP_PATH

const noStore = res => res.set({'Cache-Control': 'no-store', Pragma: 'no-cache'})
// the app's backend calls these endpoints, no cookies are used -> open for every origin
const cors = res => res.set({'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization'})

const oauthError = (res, status, error, description) => {
    noStore(res)
    return res.status(status).json(description ? {error, error_description: description} : {error})
}

const allowedRedirectHosts = () => String(process.env.LUNUC_MCP_OAUTH_REDIRECT_HOSTS || '')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean)

const isLoopbackHost = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname)

const checkRedirectUri = uri => {
    let url
    try {
        url = new URL(uri)
    } catch (e) {
        return 'invalid redirect_uri'
    }
    if (url.hash) return 'redirect_uri must not have a fragment'
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
        return 'redirect_uri must use https (http only on localhost)'
    }
    const hosts = allowedRedirectHosts()
    if (hosts.length && !isLoopbackHost(url.hostname) &&
        !hosts.some(h => url.hostname === h || url.hostname.endsWith('.' + h))) {
        return 'redirect_uri host not allowed on this server'
    }
    return null
}

// the resource parameter (RFC 8707) must name this MCP server (on the host that was called)
const checkResource = (req, resource) => {
    if (!resource) return true
    try {
        const url = new URL(resource)
        return url.origin === new URL(mcpOrigin(req)).origin && url.pathname.replace(/\/$/, '') === MCP_PATH
    } catch (e) {
        return false
    }
}

let registrationWindow = 0, registrationCount = 0
const registrationAllowed = () => {
    const now = Date.now()
    if (now - registrationWindow > 60 * 60 * 1000) {
        registrationWindow = now
        registrationCount = 0
    }
    return ++registrationCount <= MAX_REGISTRATIONS_PER_HOUR
}

// open requests are stored before anybody logged in: limit them per process (TTL 10 min)
const MAX_AUTHORIZE_PER_MINUTE = 120
let authorizeWindow = 0, authorizeCount = 0
const authorizeAllowed = () => {
    const now = Date.now()
    if (now - authorizeWindow > 60 * 1000) {
        authorizeWindow = now
        authorizeCount = 0
    }
    return ++authorizeCount <= MAX_AUTHORIZE_PER_MINUTE
}

const appendParams = (uri, params) => {
    const url = new URL(uri)
    Object.keys(params).forEach(key => params[key] !== undefined && params[key] !== null && url.searchParams.set(key, params[key]))
    return url.toString()
}

// ---- metadata ----

const protectedResource = (req, res) => {
    cors(res)
    const origin = mcpOrigin(req)
    res.json({
        resource: origin + MCP_PATH,
        authorization_servers: [origin],
        scopes_supported: [MCP_SCOPE],
        bearer_methods_supported: ['header'],
        resource_name: 'lunuc MCP'
    })
}

const authorizationServer = (req, res) => {
    cors(res)
    const origin = mcpOrigin(req)
    res.json({
        issuer: origin,
        authorization_endpoint: origin + '/oauth/mcp/authorize',
        token_endpoint: origin + '/oauth/mcp/token',
        registration_endpoint: origin + '/oauth/mcp/register',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [MCP_SCOPE]
    })
}

// ---- dynamic client registration (RFC 7591) ----

const register = async (db, req, res) => {
    cors(res)
    const body = req.body || {}
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter(u => typeof u === 'string') : []
    if (!redirectUris.length || redirectUris.length > MAX_REDIRECT_URIS) {
        return oauthError(res, 400, 'invalid_redirect_uri', `1 to ${MAX_REDIRECT_URIS} redirect_uris required`)
    }
    for (const uri of redirectUris) {
        const error = checkRedirectUri(uri)
        if (error) return oauthError(res, 400, 'invalid_redirect_uri', error)
    }
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') {
        return oauthError(res, 400, 'invalid_client_metadata', 'only public clients (token_endpoint_auth_method none)')
    }
    if (!registrationAllowed()) {
        return oauthError(res, 429, 'temporarily_unavailable', 'too many registrations, try again later')
    }
    const clientName = String(body.client_name || '').replace(/[\u0000-\u001f<>]/g, '').trim().substring(0, 80) || 'AI app'
    const clientId = 'mcp_' + randomId()
    const now = Date.now()
    await db.collection(CLIENT_COLLECTION).insertOne({
        clientId, clientName, redirectUris, createdAt: now, expiresAt: new Date(now + CLIENT_TTL_MS)
    })
    noStore(res)
    res.status(201).json({
        client_id: clientId,
        client_id_issued_at: Math.floor(now / 1000),
        client_name: clientName,
        redirect_uris: redirectUris,
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: MCP_SCOPE
    })
}

// ---- authorize: check, keep the request, send the browser to the page to allow it ----

const authorize = async (db, req, res) => {
    const q = req.query || {}
    const client = q.client_id ? await db.collection(CLIENT_COLLECTION).findOne({clientId: String(q.client_id)}) : null
    // without a valid client / redirect uri never redirect (open redirect)
    if (!client) {
        return oauthError(res, 400, 'invalid_client', 'unknown client_id, register the app again')
    }
    const redirectUri = String(q.redirect_uri || (client.redirectUris.length === 1 ? client.redirectUris[0] : ''))
    if (!client.redirectUris.includes(redirectUri)) {
        return oauthError(res, 400, 'invalid_request', 'redirect_uri not registered for this client')
    }
    const back = (error, description) => res.redirect(appendParams(redirectUri, {error, error_description: description, state: q.state}))

    if (q.response_type !== 'code') {
        return back('unsupported_response_type')
    }
    if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(String(q.code_challenge || ''))) {
        return back('invalid_request', 'PKCE with code_challenge_method S256 required')
    }
    const scopes = String(q.scope || MCP_SCOPE).split(/\s+/).filter(Boolean)
    if (scopes.some(s => s !== MCP_SCOPE)) {
        return back('invalid_scope', `only ${MCP_SCOPE}`)
    }
    if (!checkResource(req, q.resource)) {
        return back('invalid_target', 'resource is not the MCP server of this host')
    }
    if (!authorizeAllowed()) {
        return back('temporarily_unavailable', 'too many requests, try again in a minute')
    }
    const requestId = randomId()
    const now = Date.now()
    await db.collection(REQUEST_COLLECTION).insertOne({
        requestId,
        clientId: client.clientId,
        redirectUri,
        codeChallenge: String(q.code_challenge),
        state: q.state !== undefined ? String(q.state).substring(0, 2000) : undefined,
        resource: q.resource ? String(q.resource) : undefined,
        createdAt: now,
        expiresAt: new Date(now + REQUEST_TTL_MS)
    })
    const adminBase = getDynamicConfig().ADMIN_BASE_URL || '/admin'
    res.redirect(`${adminBase}/profile${MCP_LOGIN_PATH}?request=${encodeURIComponent(requestId)}`)
}

const loadOpenRequest = async (db, requestId) => {
    if (typeof requestId !== 'string' || !requestId) return null
    const request = await db.collection(REQUEST_COLLECTION).findOne({requestId})
    if (!request || request.answered || request.expiresAt < new Date()) return null
    return request
}

/** for the page /profile/mcp-login (resolver mcpAuthorizationRequest) */
export const getMcpAuthorizationRequest = async (db, requestId) => {
    const request = await loadOpenRequest(db, requestId)
    if (!request) {
        throw new Error('The request has expired. Start the connection in the app again.')
    }
    const client = await db.collection(CLIENT_COLLECTION).findOne({clientId: request.clientId})
    return {
        clientName: client ? client.clientName : '?',
        redirectHost: new URL(request.redirectUri).host,
        scope: MCP_SCOPE,
        expiresInDays: DEFAULT_EXPIRES_IN_DAYS
    }
}

/** "Allow" / "Cancel" on the page (resolver answerMcpAuthorization) -> url back to the app */
export const answerMcpAuthorization = async (db, {requestId, allow, userId}) => {
    const request = await loadOpenRequest(db, requestId)
    if (!request) {
        throw new Error('The request has expired. Start the connection in the app again.')
    }
    // one answer per request (atomic)
    const marked = await db.collection(REQUEST_COLLECTION).updateOne(
        {_id: request._id, answered: {$ne: true}}, {$set: {answered: true}})
    if (marked.modifiedCount !== 1) {
        throw new Error('The request was already answered.')
    }
    if (!allow) {
        return {redirectUrl: appendParams(request.redirectUri, {error: 'access_denied', state: request.state})}
    }
    const code = randomId()
    const now = Date.now()
    await db.collection(CODE_COLLECTION).insertOne({
        codeHash: sha256(code),
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        resource: request.resource,
        userId: toObjectId(userId),
        createdAt: now,
        expiresAt: new Date(now + CODE_TTL_MS)
    })
    return {redirectUrl: appendParams(request.redirectUri, {code, state: request.state})}
}

// ---- token ----

const token = async (db, req, res) => {
    cors(res)
    const body = req.body || {}
    if (body.grant_type !== 'authorization_code') {
        return oauthError(res, 400, 'unsupported_grant_type')
    }
    const {code, redirect_uri, client_id, code_verifier} = body
    if (!code || !client_id || !code_verifier) {
        return oauthError(res, 400, 'invalid_request', 'code, client_id and code_verifier required')
    }
    const codes = db.collection(CODE_COLLECTION)
    // atomic: a code is redeemed once
    const codeData = await codes.findOneAndDelete({codeHash: sha256(code)})
    const doc = codeData && codeData.value !== undefined && codeData.ok !== undefined ? codeData.value : codeData
    if (!doc || doc.expiresAt < new Date()) {
        return oauthError(res, 400, 'invalid_grant', 'invalid or expired code')
    }
    if (doc.clientId !== String(client_id) || (redirect_uri && doc.redirectUri !== String(redirect_uri))) {
        return oauthError(res, 400, 'invalid_grant', 'code was issued for another client or redirect_uri')
    }
    const challenge = crypto.createHash('sha256').update(String(code_verifier)).digest('base64url')
    if (challenge !== doc.codeChallenge) {
        return oauthError(res, 400, 'invalid_grant', 'PKCE verification failed')
    }
    if (body.resource && !checkResource(req, body.resource)) {
        return oauthError(res, 400, 'invalid_target')
    }
    const client = await db.collection(CLIENT_COLLECTION).findOne({clientId: doc.clientId})
    if (!client) {
        return oauthError(res, 400, 'invalid_client')
    }

    // one token per user and app: a new connection ends the previous token of the same app
    const tokens = db.collection(ACCESS_TOKEN_COLLECTION)
    const previous = await tokens.find({createdBy: doc.userId, mcpClientId: client.clientId, revoked: {$ne: true}},
        {projection: {tokenHash: 1}}).toArray()
    if (previous.length) {
        await tokens.updateMany({_id: {$in: previous.map(p => p._id)}}, {$set: {revoked: true, revokedAt: Date.now()}})
        previous.forEach(p => clearAccessTokenCache(p.tokenHash))
    }

    let created
    try {
        created = await createAccessTokenDoc(db, {
            userId: doc.userId,
            name: client.clientName + ' (' + new URL(doc.redirectUri).host + ')',
            scopes: [MCP_SCOPE],
            days: DEFAULT_EXPIRES_IN_DAYS,
            userAgent: req.headers['user-agent'],
            meta: {mcpClientId: client.clientId}
        })
    } catch (e) {
        return oauthError(res, 400, 'invalid_grant', e.message)
    }
    await db.collection(CLIENT_COLLECTION).updateOne({_id: client._id},
        {$set: {lastUsedAt: Date.now(), expiresAt: new Date(Date.now() + CLIENT_TTL_MS)}})

    noStore(res)
    res.json({
        access_token: created.token,
        token_type: 'Bearer',
        expires_in: Math.floor((created.doc.expiresAt - Date.now()) / 1000),
        scope: MCP_SCOPE
    })
}

export const createMcpOAuthIndexes = db => {
    const warn = e => console.warn('accesstoken: could not create mcp oauth index', e.message)
    db.collection(CLIENT_COLLECTION).createIndex({clientId: 1}, {unique: true}).catch(warn)
    db.collection(CLIENT_COLLECTION).createIndex({expiresAt: 1}, {expireAfterSeconds: 0}).catch(warn)
    db.collection(REQUEST_COLLECTION).createIndex({requestId: 1}, {unique: true}).catch(warn)
    db.collection(REQUEST_COLLECTION).createIndex({expiresAt: 1}, {expireAfterSeconds: 0}).catch(warn)
    db.collection(CODE_COLLECTION).createIndex({codeHash: 1}, {unique: true}).catch(warn)
    db.collection(CODE_COLLECTION).createIndex({expiresAt: 1}, {expireAfterSeconds: 0}).catch(warn)
}

const wrap = fn => async (req, res) => {
    try {
        await fn(req, res)
    } catch (e) {
        console.error('mcp oauth', e)
        if (!res.headersSent) oauthError(res, 500, 'server_error')
    }
}

export const registerMcpOAuthRoutes = (app, db) => {
    const preflight = (req, res) => {
        cors(res)
        res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        res.status(204).end()
    }
    app.get('/.well-known/oauth-protected-resource', protectedResource)
    app.get('/.well-known/oauth-protected-resource' + MCP_PATH, protectedResource)
    app.get('/.well-known/oauth-authorization-server', authorizationServer)
    app.options('/oauth/mcp/register', preflight)
    app.options('/oauth/mcp/token', preflight)
    app.post('/oauth/mcp/register', wrap((req, res) => register(db, req, res)))
    app.get('/oauth/mcp/authorize', wrap((req, res) => authorize(db, req, res)))
    app.post('/oauth/mcp/token', wrap((req, res) => token(db, req, res)))
}
