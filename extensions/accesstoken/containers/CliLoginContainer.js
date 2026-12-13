import React from 'react'
import {Paper, Typography, SimpleButton} from 'ui/admin'
import {client} from 'client/middleware/graphql'
import {firstError} from 'client/util/typeFiles.js'
import config from 'gen/config-client'
import {registerTrs, _t} from '../../../util/i18n.mjs'
import {translations} from '../translations/admin'

registerTrs(translations, 'AccessToken')

const {ADMIN_BASE_URL} = config

// scopes the cli may ask for (?scopes=...); without the parameter (older cli) only lunuc:files
const CLI_SCOPES = ['lunuc:files', 'lunuc:mcp']
const DEFAULT_CLI_SCOPE = 'lunuc:files'
const SCOPE_DESCRIPTION = {
    'lunuc:files': 'AccessToken.scopeFilesDescription',
    'lunuc:mcp': 'AccessToken.scopeMcpDescription'
}
const CLI_DAYS = 90

/*
 "lunuc login" of the cli: the cli starts a server on 127.0.0.1:<port> and opens
 /admin/profile/cli-login?port=<port>&state=<random>&device=<hostname>&scopes=<scopes>. After "Allow" a
 token with the asked scopes the user may have (lunuc:files, lunuc:mcp) is created and posted (form, top level navigation) to http://127.0.0.1:<port>/callback.
 The token only goes to the loopback address of this computer - never to another host.
 */
const readParams = () => {
    const params = new URLSearchParams(window.location.search)
    const port = parseInt(params.get('port'), 10)
    const state = params.get('state') || ''
    const device = (params.get('device') || '').substring(0, 60)
    if (!(port >= 1024 && port <= 65535) || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) {
        return null
    }
    const asked = (params.get('scopes') || DEFAULT_CLI_SCOPE).split(/[\s,]+/).filter(s => CLI_SCOPES.includes(s))
    return {port, state, device, scopes: asked.length ? asked : [DEFAULT_CLI_SCOPE]}
}

const postToCli = ({port, state}, values) => {
    const form = document.createElement('form')
    form.method = 'POST'
    form.action = `http://127.0.0.1:${port}/callback`
    form.style.display = 'none'
    Object.keys({state, ...values}).forEach(key => {
        const input = document.createElement('input')
        input.type = 'hidden'
        input.name = key
        input.value = key === 'state' ? state : values[key]
        form.appendChild(input)
    })
    document.body.appendChild(form)
    form.submit()
}

const CliLoginContainer = () => {
    const params = React.useMemo(readParams, [])
    const [error, setError] = React.useState(null)
    const [sending, setSending] = React.useState(false)
    // the asked scopes the user may have (null while loading)
    const [scopes, setScopes] = React.useState(null)
    const user = _app_.user

    React.useEffect(() => {
        if (!params || !user.isAuthenticated) return
        client.query({fetchPolicy: 'network-only', query: '{accessTokenScopes{name}}'}).then(response => {
            const available = ((response.data && response.data.accessTokenScopes) || []).map(s => s.name)
            setScopes(params.scopes.filter(s => available.includes(s)))
        }).catch(() => setScopes([]))
    }, [])

    React.useEffect(() => {
        if (params && !user.isAuthenticated) {
            // the router keeps only the path in "forward" - port and state are needed after the login
            _app_.history.replace(ADMIN_BASE_URL + '/login?forward=' + encodeURIComponent(window.location.pathname + window.location.search))
        }
    }, [])

    if (!params) {
        return <Paper sx={{p: 3, maxWidth: 560}} variant="outlined">
            <Typography variant="h5" gutterBottom>{_t('AccessToken.cliTitle')}</Typography>
            <Typography color="error">{_t('AccessToken.cliInvalid')}</Typography>
        </Paper>
    }
    if (!user.isAuthenticated || scopes === null) {
        return null
    }

    const allow = () => {
        setSending(true)
        setError(null)
        const name = 'CLI ' + (params.device || _t('AccessToken.unknownDevice'))
        client.mutate({
            mutation: 'mutation createAccessToken($name:String!,$scopes:[String]!,$expiresInDays:Int){createAccessToken(name:$name,scopes:$scopes,expiresInDays:$expiresInDays){token accessToken{expiresAt scopes}}}',
            variables: {name, scopes, expiresInDays: CLI_DAYS}
        }).then(response => {
            const err = firstError(response)
            if (err) throw err
            const {token, accessToken} = response.data.createAccessToken
            postToCli(params, {
                token,
                username: user.username || '',
                host: window.location.origin,
                scopes: (accessToken.scopes || []).join(' '),
                expiresAt: String(accessToken.expiresAt)
            })
        }).catch(e => {
            setSending(false)
            setError(/access_tokens|scope not available/.test(e.message) ? _t('AccessToken.cliNoScope') : e.message)
        })
    }

    const deny = () => postToCli(params, {error: 'access_denied'})

    return <Paper sx={{p: 3, maxWidth: 560}} variant="outlined">
        <Typography variant="h5" gutterBottom>{_t('AccessToken.cliTitle')}</Typography>
        <Typography gutterBottom>{_t('AccessToken.cliText', {
            device: params.device || _t('AccessToken.unknownDevice'),
            user: user.username,
            host: window.location.host
        })}</Typography>
        {scopes.map(scope => <Typography component="div" sx={{my: 2}} key={scope}>
            <strong>{scope}</strong> - {_t(SCOPE_DESCRIPTION[scope])}
        </Typography>)}
        {!scopes.length && <Typography color="error" sx={{mt: 2}}>{_t('AccessToken.cliNoScope')}</Typography>}
        <Typography variant="body2" color="text.secondary" gutterBottom>{_t('AccessToken.cliValid', {days: CLI_DAYS})}</Typography>
        {error && <Typography color="error" sx={{mt: 2}}>{error}</Typography>}
        {sending && !error ?
            <Typography sx={{mt: 2}}>{_t('AccessToken.cliSending')}</Typography> :
            <div style={{display: 'flex', gap: '0.75rem', marginTop: '1.5rem'}}>
                <SimpleButton variant="contained" color="primary" onClick={allow} disabled={!scopes.length}>{_t('AccessToken.cliAllow')}</SimpleButton>
                <SimpleButton variant="outlined" onClick={deny}>{_t('AccessToken.cliDeny')}</SimpleButton>
            </div>}
    </Paper>
}

export default CliLoginContainer
