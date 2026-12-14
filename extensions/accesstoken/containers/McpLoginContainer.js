import React from 'react'
import {Paper, Typography, SimpleButton} from 'ui/admin'
import {client} from 'client/middleware/graphql'
import {firstError} from 'client/util/typeFiles.js'
import config from 'gen/config-client'
import {registerTrs, _t} from '../../../util/i18n.mjs'
import {translations} from '../translations/admin'

registerTrs(translations, 'AccessToken')

const {ADMIN_BASE_URL} = config

/*
 An AI app (e.g. Claude, custom connector) connects to the MCP server with OAuth: /oauth/mcp/authorize
 keeps the request and sends the browser here (?request=<id>, util/mcpOAuth.mjs). After "Allow" the
 server issues a one-time code and the browser goes back to the redirect uri of the app; the app
 exchanges the code (PKCE) for a token with the scope lunuc:mcp (revocable in the profile).
 */
const McpLoginContainer = () => {
    const requestId = React.useMemo(() => new URLSearchParams(window.location.search).get('request') || '', [])
    const [request, setRequest] = React.useState(null)
    const [error, setError] = React.useState(null)
    const [sending, setSending] = React.useState(false)
    const user = _app_.user

    React.useEffect(() => {
        if (requestId && !user.isAuthenticated) {
            _app_.history.replace(ADMIN_BASE_URL + '/login?forward=' + encodeURIComponent(window.location.pathname + window.location.search))
            return
        }
        if (!requestId) return
        client.query({
            fetchPolicy: 'network-only',
            query: 'query mcpAuthorizationRequest($requestId:String!){mcpAuthorizationRequest(requestId:$requestId){clientName redirectHost scope expiresInDays}}',
            variables: {requestId}
        }).then(response => {
            const err = firstError(response)
            if (err) throw err
            setRequest(response.data.mcpAuthorizationRequest)
        }).catch(e => setError(/access_tokens/.test(e.message) ? _t('AccessToken.cliNoScope') : e.message))
    }, [])

    if (requestId && !user.isAuthenticated) {
        return null
    }

    const answer = allow => {
        setSending(true)
        setError(null)
        client.mutate({
            mutation: 'mutation answerMcpAuthorization($requestId:String!,$allow:Boolean!){answerMcpAuthorization(requestId:$requestId,allow:$allow){redirectUrl}}',
            variables: {requestId, allow}
        }).then(response => {
            const err = firstError(response)
            if (err) throw err
            window.location.href = response.data.answerMcpAuthorization.redirectUrl
        }).catch(e => {
            setSending(false)
            setError(/access_tokens|scope not available/.test(e.message) ? _t('AccessToken.cliNoScope') : e.message)
        })
    }

    return <Paper sx={{p: 3, maxWidth: 560}} variant="outlined">
        <Typography variant="h5" gutterBottom>{_t('AccessToken.mcpTitle')}</Typography>
        {!requestId && <Typography color="error">{_t('AccessToken.cliInvalid')}</Typography>}
        {request && <>
            <Typography gutterBottom>{_t('AccessToken.mcpText', {
                client: request.clientName,
                redirectHost: request.redirectHost,
                user: user.username,
                host: window.location.host
            })}</Typography>
            <Typography component="div" sx={{my: 2}}>
                <strong>{request.scope}</strong> - {_t('AccessToken.scopeMcpDescription')}
            </Typography>
            <Typography variant="body2" color="text.secondary" gutterBottom>{_t('AccessToken.cliValid', {days: request.expiresInDays})}</Typography>
            <Typography variant="body2" color="warning.main" gutterBottom>{_t('AccessToken.mcpWarning')}</Typography>
        </>}
        {error && <Typography color="error" sx={{mt: 2}}>{error}</Typography>}
        {request && (sending && !error ?
            <Typography sx={{mt: 2}}>{_t('AccessToken.mcpRedirecting')}</Typography> :
            <div style={{display: 'flex', gap: '0.75rem', marginTop: '1.5rem'}}>
                <SimpleButton variant="contained" color="primary" onClick={() => answer(true)}>{_t('AccessToken.cliAllow')}</SimpleButton>
                <SimpleButton variant="outlined" onClick={() => answer(false)}>{_t('AccessToken.cliDeny')}</SimpleButton>
            </div>)}
    </Paper>
}

export default McpLoginContainer
