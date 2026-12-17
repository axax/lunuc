import Hook from '../../util/hook.cjs'
import schemaGen from './gensrc/schema.mjs'
import resolverGen from './gensrc/resolver.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {issueCode, oauthAuthorize, oauthToken} from './oauth.mjs'
import {
    checkClientParams,
    checkOidcAuthorizeParams,
    isOidcClient,
    oidcCodeData,
    oidcDiscovery,
    oidcJwks,
    oidcUserInfo
} from './oidc.mjs'
import {googleCallback, googleLoginEnabled, googleStart} from './google.mjs'

Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolverGen(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schemaGen)
})

Hook.on('login', async ({req, db, metaObj, result, context}) => {

    if (!metaObj.oauth) {
        return
    }

    // A login for an OAuth client doesn't set the auth cookies (auth.completeLogin) - the Lunuc
    // session token must not reach the client either. Before, it was returned (and stored in the
    // localStorage) whenever no code could be issued below, and the login page forwarded to
    // /oauth/authorize again -> back to the login page (loop).
    delete result.token

    const fail = () => {
        result.error = context?.lang === 'de'
            ? 'Die Anmeldung für diese Anwendung ist fehlgeschlagen (ungültiger Client oder ungültige Parameter).'
            : 'Login for this application failed (invalid client or invalid parameters).'
    }

    const query = metaObj.forward ? metaObj.forward.split('?')[1] : null
    if (!query) {
        return fail()
    }
    const params = new URLSearchParams(query)

    const clientData = await db.collection('OAuthClient').findOne({clientId: params.get('client_id')})

    if (!clientData) {
        return fail()
    }

    let oidc
    if (isOidcClient(clientData)) {
        // OpenID Connect: forward-Parameter erneut prüfen (der Login-Link kann manipuliert sein)
        const forwardParams = Object.fromEntries(params)
        if (checkClientParams(clientData, forwardParams) || checkOidcAuthorizeParams(forwardParams)) {
            return fail()
        }
        oidc = oidcCodeData(forwardParams)
    }
    result.redirectUrl = await issueCode(db, req, {
        clientData,
        user: result.user,
        scope: params.get('scope'),
        state: params.get('state'),
        redirect_uri: params.get('redirect_uri'),
        oidc
    })
})




// Hook when db is ready
Hook.on('appready', ({app, db}) => {

    // curl -v "http://localhost:8080/oauth/authorize?client_id=test&redirect_uri=http://localhost:8080/callback&response_type=code&state=xyz"
    app.get('/oauth/authorize', async (req,res)=>{
        await oauthAuthorize(db,req, res)
    })

    app.post('/oauth/token', async (req,res)=>{
        await oauthToken(db,req, res)
    })

    // OpenID Connect (nur für Clients mit Scope "openid")
    app.get('/oauth/.well-known/openid-configuration', (req, res) => {
        oidcDiscovery(req, res)
    })

    app.get('/oauth/jwks', async (req, res) => {
        await oidcJwks(db, req, res)
    })

    app.get('/oauth/userinfo', async (req, res) => {
        await oidcUserInfo(db, req, res)
    })

    app.post('/oauth/userinfo', async (req, res) => {
        await oidcUserInfo(db, req, res)
    })

    // login with Google (see google.mjs)
    app.get('/oauth/google', async (req, res) => {
        await googleStart(db, req, res)
    })

    app.get('/oauth/google/callback', async (req, res) => {
        await googleCallback(db, req, res)
    })

    // the login page only shows the button when it works on this host
    app.get('/oauth/google/enabled', (req, res) => {
        res.set('Cache-Control', 'no-store')
        res.json({enabled: googleLoginEnabled(req)})
    })
})
