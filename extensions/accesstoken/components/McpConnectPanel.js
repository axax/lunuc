import React from 'react'
import {Paper, Typography, Button, SimpleButton, EmptyState, LoadingState} from 'ui/admin'
import config from 'gen/config-client'
import {_t} from 'util/i18n.mjs'
import {CopyLine, styles, formatDate} from './AccessTokenSettings'
import {loadMcpConnections, revokeMcpConnection} from '../util/mcpConnections'
import {MCP_PATH, CLAUDE_ADD_CONNECTOR_URL, CLAUDE_ADD_ORG_CONNECTOR_URL} from '../constants.mjs'

const {ADMIN_BASE_URL} = config

/*
 Tab "MCP" of /admin/system: connects an AI app with the MCP server of this host (system/ai/mcp).
 The button opens the "add custom connector" dialog of claude.ai with name and url prefilled -
 the login is done with OAuth (util/mcpOAuth.mjs, page /admin/profile/mcp-login), no token to copy.
 Everything is derived from the current host: on staging.example.com the agent works on staging.
 */

// Claude connects from the cloud of Anthropic - a local or private address can't be reached from there
const isPrivateHost = host => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(host) ||
    /\.(local|localhost|test|internal)$/.test(host)

const sectionStyle = {p: 2, mb: 3}

// the apps that are connected now (OAuth tokens and own tokens with MCP access) - revocable right here
const McpConnections = () => {
    const [connections, setConnections] = React.useState(null)
    const [error, setError] = React.useState(null)

    const load = React.useCallback(() => {
        loadMcpConnections().then(setConnections).catch(e => setError(e.message))
    }, [])

    React.useEffect(load, [load])

    const revoke = token => {
        if (window.confirm(_t('AccessToken.revokeConfirm', {name: token.name}))) {
            revokeMcpConnection(token._id).then(load).catch(e => setError(e.message))
        }
    }

    return <Paper variant="outlined" sx={sectionStyle}>
        <Typography variant="h5" gutterBottom>{_t('McpConnect.connected')}</Typography>
        {error && <Typography color="error" variant="body2">{error}</Typography>}
        {!connections && !error && <LoadingState compact delay={200}/>}
        {connections && connections.length === 0 && <EmptyState compact text={_t('McpConnect.noConnections')}/>}
        {connections && connections.length > 0 && <ul style={styles.list}>
            {connections.map(token => <li key={token._id} style={styles.item}>
                <div style={styles.main}>
                    <div style={styles.name}>{token.name}</div>
                    <div style={styles.meta}>
                        {token.lastUsedAt ? _t('AccessToken.lastUsed', {date: formatDate(token.lastUsedAt)}) : _t('AccessToken.neverUsed')}
                        {' · '}{_t('AccessToken.expires', {date: formatDate(token.expiresAt)})}
                    </div>
                </div>
                <SimpleButton size="small" color="secondary" onClick={() => revoke(token)}>{_t('AccessToken.revoke')}</SimpleButton>
            </li>)}
        </ul>}
    </Paper>
}

const McpConnectPanel = () => {
    const {origin, hostname} = window.location
    const mcpUrl = origin + MCP_PATH
    // name in the connector list of Claude, e.g. "lixs.ch" / "staging.lixs.ch"
    const name = hostname.replace(/^www\./, '')
    const query = '&connectorName=' + encodeURIComponent(name) + '&connectorUrl=' + encodeURIComponent(mcpUrl)
    // name of the server in Claude Code: letters, digits and dashes only
    const cliName = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'lunuc'
    const privateHost = isPrivateHost(hostname)

    return <>
        <Typography variant="subtitle1" gutterBottom>{_t('McpConnect.intro', {host: name})}</Typography>

        {privateHost && <Paper variant="outlined" sx={{...sectionStyle, borderColor: 'warning.main'}}>
            <Typography variant="body2">{_t('McpConnect.privateHost', {host: hostname})}</Typography>
        </Paper>}

        <Paper variant="outlined" sx={sectionStyle}>
            <Typography variant="h5" gutterBottom>Claude</Typography>
            <Typography variant="body2" color="text.secondary" gutterBottom>{_t('McpConnect.claudeHint')}</Typography>
            <Button variant="contained" color="primary" sx={{mt: 1, mr: 1}} disabled={privateHost}
                    href={CLAUDE_ADD_CONNECTOR_URL + query} target="_blank" rel="noopener noreferrer">
                {_t('McpConnect.addToClaude')}
            </Button>
            <Button variant="outlined" sx={{mt: 1}} disabled={privateHost}
                    href={CLAUDE_ADD_ORG_CONNECTOR_URL + query} target="_blank" rel="noopener noreferrer">
                {_t('McpConnect.addToOrg')}
            </Button>
            <Typography variant="caption" component="div" color="text.secondary" sx={{mt: 1}}>
                {_t('McpConnect.orgHint')}
            </Typography>
        </Paper>

        <Paper variant="outlined" sx={sectionStyle}>
            <Typography variant="h5" gutterBottom>Claude Code</Typography>
            <Typography variant="body2" color="text.secondary">{_t('McpConnect.claudeCodeHint')}</Typography>
            <CopyLine command={`claude mcp add --transport http ${cliName} ${mcpUrl}`}/>
        </Paper>

        <Paper variant="outlined" sx={sectionStyle}>
            <Typography variant="h5" gutterBottom>{_t('McpConnect.otherApps')}</Typography>
            <Typography variant="body2" color="text.secondary">{_t('McpConnect.otherAppsHint')}</Typography>
            <CopyLine command={mcpUrl}/>
        </Paper>

        <McpConnections/>

        <Typography variant="body2" color="text.secondary">
            {_t('McpConnect.manageAll')}{' '}
            <a href={ADMIN_BASE_URL + '/profile'} onClick={e => {
                e.preventDefault()
                _app_.history.push(ADMIN_BASE_URL + '/profile')
            }}>{_t('McpConnect.manageLink')}</a>
        </Typography>
    </>
}

export default McpConnectPanel
