/*
 Login with Google (OpenID Connect, authorization code flow with PKCE).

 GET /oauth/google?domain=&redirect=&login=   -> Google
 GET /oauth/google/callback                   <- Google: login, or a new account
 GET /oauth/google/enabled                    -> {enabled} (shows the button on the login page)

 Configuration (env of the api server):
   LUNUC_GOOGLE_CLIENT_ID, LUNUC_GOOGLE_CLIENT_SECRET   OAuth client of the Google Cloud console
   LUNUC_GOOGLE_LOGIN_HOSTS (optional)                  e.g. "lunuc.com,www.lunuc.com" - only these hosts
 Redirect uri to register at Google for every host: https://<host>/oauth/google/callback

 Accounts: only an email Google reports as verified counts. An account of the same domain with this
 email (or a former Google login, field googleId) is used, otherwise a new one is created like a
 sign up (role subscriber, hook beforeSignUp). Accounts with a second factor (twoFactor) can't log
 in with Google - it would bypass the second factor.
 */
import crypto from 'crypto'
import jwt from 'jsonwebtoken'
import {ObjectId} from 'mongodb'
import {auth} from '../../api/auth.mjs'
import {createUser} from '../../api/resolver/user.mjs'
import {SECRET_KEY} from '../../api/constants/index.mjs'
import {parseCookies} from '../../api/util/parseCookies.mjs'
import {clientAddress} from '../../util/host.mjs'
import {isTemporarilyBlocked} from '../../server/util/requestBlocker.mjs'
import Util from '../../api/util/index.mjs'
import Hook from '../../util/hook.cjs'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com']
const CALLBACK_PATH = '/oauth/google/callback'
const STATE_COOKIE = 'lunucGoogleLogin'
const STATE_EXPIRES_IN = 600 // seconds: time to choose the account at Google
// own key: a state token can never be used as a login token
const STATE_SECRET = crypto.createHash('sha256').update('lunuc-google-login:' + SECRET_KEY).digest()
const DEFAULT_LOGIN_PATH = '/core/login-signup'

const config = () => {
    const clientId = (process.env.LUNUC_GOOGLE_CLIENT_ID || '').trim()
    const clientSecret = (process.env.LUNUC_GOOGLE_CLIENT_SECRET || '').trim()
    const hosts = (process.env.LUNUC_GOOGLE_LOGIN_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)
    return {clientId, clientSecret, hosts}
}

// host with port as the browser sees it (redirect uri must match exactly what is registered at Google)
const requestHost = req => String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase()

const hostAllowed = (req, conf) => {
    const host = requestHost(req)
    return !!host && (conf.hosts.length === 0 || conf.hosts.includes(host) || conf.hosts.includes(host.split(':')[0]))
}

export const googleLoginEnabled = req => {
    const conf = config()
    return !!(conf.clientId && conf.clientSecret && typeof fetch === 'function' && hostAllowed(req, conf))
}

// only a path on this site (no other host, no javascript: url)
const safePath = (path, fallback) => {
    path = typeof path === 'string' ? path.trim() : ''
    return /^\/(?![\/\\])/.test(path) && path.length < 2000 && !/[\u0000-\u001f]/.test(path) ? path : fallback
}

// like the login form: a plain name, never $ALL (matches every domain)
const safeDomain = domain => typeof domain === 'string' && /^[\w.\-]{1,100}$/.test(domain) ? domain : ''

const base64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const escapeRegex = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const stateCookieOptions = req => ({
    httpOnly: true,
    secure: !!req.isHttps,
    // Lax: the cookie must come along when Google sends the browser back (top level GET)
    sameSite: 'Lax',
    path: '/oauth/google'
})

/*
 The auth cookie is SameSite=Strict: on a redirect chain that started at Google the browser would
 not send it to the next page (looks logged out). A page of this site that navigates on is same-site.
 */
const sendNavigate = (res, url) => {
    const htmlUrl = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
    const jsUrl = JSON.stringify(url).replace(/</g, '\\u003c')
    res.status(200)
    res.set({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer'
    })
    res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${htmlUrl}"><title>Login</title></head>` +
        `<body><script>location.replace(${jsUrl})</script><a href="${htmlUrl}">Weiter / Continue</a></body></html>`)
}

const withParams = (path, params) => {
    const query = Object.keys(params).filter(k => params[k]).map(k => k + '=' + encodeURIComponent(params[k])).join('&')
    return query ? path + (path.indexOf('?') >= 0 ? '&' : '?') + query : path
}

export async function googleStart(db, req, res) {
    const conf = config()
    const loginPath = safePath(req.query.login, DEFAULT_LOGIN_PATH)
    const redirect = safePath(req.query.redirect, '/')
    const domain = safeDomain(req.query.domain)

    if (!googleLoginEnabled(req)) {
        return sendNavigate(res, withParams(loginPath, {googleError: 'disabled', redirect}))
    }

    const state = base64url(crypto.randomBytes(24))
    const nonce = base64url(crypto.randomBytes(24))
    const verifier = base64url(crypto.randomBytes(48))
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest())
    const redirectUri = (req.isHttps ? 'https' : 'http') + '://' + requestHost(req) + CALLBACK_PATH

    const stateToken = jwt.sign({s: state, n: nonce, v: verifier, d: domain, r: redirect, l: loginPath, u: redirectUri},
        STATE_SECRET, {expiresIn: STATE_EXPIRES_IN})
    res.cookie(STATE_COOKIE, stateToken, {...stateCookieOptions(req), maxAge: STATE_EXPIRES_IN * 1000})

    const url = new URL(AUTH_URL)
    url.searchParams.set('client_id', conf.clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'openid email profile')
    url.searchParams.set('state', state)
    url.searchParams.set('nonce', nonce)
    url.searchParams.set('code_challenge', challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('prompt', 'select_account')
    res.set('Cache-Control', 'no-store')
    res.redirect(url.toString())
}

// code -> verified Google identity {sub, email, name, picture} (throws with a short error code)
const exchangeCode = async (conf, code, data) => {
    const response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({
            code,
            client_id: conf.clientId,
            client_secret: conf.clientSecret,
            redirect_uri: data.u,
            grant_type: 'authorization_code',
            code_verifier: data.v
        }).toString(),
        signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok || !json.id_token) {
        console.warn('google login: token exchange failed', response.status, json.error || '')
        throw new Error('google')
    }
    /*
     The id token comes straight from Google's token endpoint over TLS (not through the browser),
     so the signature check is not needed (OpenID Connect Core 3.1.3.7). The claims are checked.
     */
    const claims = jwt.decode(json.id_token) || {}
    if (claims.aud !== conf.clientId || !ISSUERS.includes(claims.iss) || !claims.sub ||
        !(claims.exp * 1000 > Date.now()) || claims.nonce !== data.n) {
        console.warn('google login: invalid id token claims')
        throw new Error('google')
    }
    if (!claims.email || !(claims.email_verified === true || claims.email_verified === 'true')) {
        throw new Error('unverified')
    }
    return {sub: String(claims.sub), email: String(claims.email).trim(), name: claims.name, picture: claims.picture}
}

const usernameCandidates = email => {
    const local = email.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 30) || 'user'
    const list = [local]
    for (let i = 0; i < 8; i++) {
        list.push(local + '-' + crypto.randomBytes(3).toString('hex'))
    }
    return list
}

// account of the domain with this Google identity or email - or a new one
const findOrCreateUser = async (db, req, identity, domain) => {
    const users = db.collection('User')
    const domainMatch = domain ? {$in: [domain, '$ALL']} : {$in: [null, '', '$ALL']}

    let user = await users.findOne({domain: domainMatch, googleId: identity.sub})
    if (!user) {
        // only the email field - a username that looks like this email is somebody else
        user = await users.findOne({domain: domainMatch, email: {$regex: `^${escapeRegex(identity.email)}$`, $options: 'i'}})
        if (user) {
            const $set = {googleId: identity.sub, emailConfirmed: true}
            const update = {$set}
            if (!user.emailConfirmed) {
                /*
                 Somebody may have registered this address without owning it (the email was never
                 confirmed). Google proves the owner: the old password and its sessions end.
                 */
                $set.password = await Util.hashPasswordAsync(base64url(crypto.randomBytes(32)))
                update.$inc = {tokenVersion: 1}
            }
            await users.updateOne({_id: user._id}, update)
            user = await users.findOne({_id: user._id})
        }
    }
    if (user) {
        return user
    }

    // new account, like a sign up (random password - can be set later with "forgot password")
    const context = req.context || {}
    let lastError
    for (const username of usernameCandidates(identity.email)) {
        const newUserData = {
            username,
            email: identity.email,
            password: base64url(crypto.randomBytes(32)),
            meta: {},
            domain: domain || undefined
        }
        const options = {override: false}
        const hooks = Hook.hooks['beforeSignUp'] || []
        for (let i = 0; i < hooks.length; ++i) {
            await hooks[i].callback({context, options, db, newUserData, ...newUserData})
        }
        try {
            const insertResult = await createUser({db, context, ...newUserData, emailConfirmed: true}, options)
            const created = insertResult.ops && insertResult.ops[0]
            if (created && created._id) {
                await users.updateOne({_id: created._id}, {$set: {googleId: identity.sub}})
                return await users.findOne({_id: created._id})
            }
        } catch (e) {
            // username taken -> next candidate
            lastError = e
            if (await users.findOne({domain: domainMatch, email: {$regex: `^${escapeRegex(identity.email)}$`, $options: 'i'}})) {
                break
            }
        }
    }
    console.warn('google login: account could not be created', lastError && lastError.message)
    throw new Error('account')
}

export async function googleCallback(db, req, res) {
    const conf = config()
    const cookieToken = parseCookies(req)[STATE_COOKIE]
    res.clearCookie(STATE_COOKIE, stateCookieOptions(req))

    let data = null
    try {
        data = cookieToken ? jwt.verify(cookieToken, STATE_SECRET) : null
    } catch (e) {
        data = null
    }
    const loginPath = safePath(data && data.l, DEFAULT_LOGIN_PATH)
    const redirect = safePath(data && data.r, '/')
    const fail = code => sendNavigate(res, withParams(loginPath, {googleError: code, redirect}))

    if (isTemporarilyBlocked({requestTimeInMs: 600000, requestPerTime: 20, requestBlockForInMs: 600000, key: 'googleLogin-' + clientAddress(req)})) {
        return fail('toomany')
    }
    if (req.query.error) {
        // e.g. access_denied: the user cancelled at Google
        return fail(req.query.error === 'access_denied' ? 'cancelled' : 'google')
    }
    if (!data || typeof req.query.state !== 'string' || req.query.state !== data.s || typeof req.query.code !== 'string') {
        return fail('expired')
    }
    if (!googleLoginEnabled(req)) {
        return fail('disabled')
    }

    try {
        const identity = await exchangeCode(conf, req.query.code, data)
        const user = await findOrCreateUser(db, req, identity, safeDomain(data.d))

        if (user.username === 'anonymous') {
            return fail('account')
        }
        if (user.blocked) {
            return fail('blocked')
        }
        if (user.twoFactor) {
            return fail('twofactor')
        }

        await db.collection('User').updateOne({_id: new ObjectId(user._id)}, {$set: {lastLogin: new Date().getTime()}})
        const result = await auth.signPayload(db, user)
        // cookies + hook "login" (same as a password login)
        await auth.completeLogin({db, req, result})
        return sendNavigate(res, redirect)
    } catch (e) {
        const code = ['unverified', 'account'].includes(e.message) ? e.message : 'google'
        if (code === 'google' && e.message !== 'google') {
            console.warn('google login failed', e.message)
        }
        return fail(code)
    }
}
