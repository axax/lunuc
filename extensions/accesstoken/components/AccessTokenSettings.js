import React from 'react'
import {Paper, Typography, SimpleButton, SimpleDialog, TextField, Checkbox, FormControlLabel} from 'ui/admin'
import {client} from 'client/middleware/graphql'
import {firstError} from 'client/util/typeFiles.js'
import Util from 'client/util/index.mjs'
import {_t} from 'util/i18n.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'

export const TOKEN_FIELDS = '_id name prefix scopes createdAt expiresAt lastUsedAt lastUsedIp revoked username'
const DEFAULT_DAYS = 90

const DefaultWrapper = ({title, hint, children}) => <Paper sx={{p: 2, mb: 4}} variant="outlined">
    <Typography variant="h5" gutterBottom>{title}</Typography>
    <Typography variant="body2" color="text.secondary" gutterBottom>{hint}</Typography>
    {children}
</Paper>

export const styles = {
    list: {listStyle: 'none', margin: '0.5rem 0 1rem', padding: 0},
    item: {display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.5rem 0', borderBottom: '1px solid rgba(127,127,127,0.18)'},
    main: {flex: 1, minWidth: 0},
    name: {fontWeight: 500, wordBreak: 'break-word'},
    meta: {fontSize: '0.8rem', opacity: 0.7, wordBreak: 'break-word'},
    inactive: {opacity: 0.5},
    token: {fontFamily: 'monospace', fontSize: '0.85rem'},
    install: {
        display: 'flex', alignItems: 'center', gap: '0.5rem', margin: '0.25rem 0 1rem', padding: '0.5rem 0.75rem',
        borderRadius: '6px', background: 'rgba(127,127,127,0.12)', fontFamily: 'monospace', fontSize: '0.85rem',
        overflowX: 'auto', whiteSpace: 'nowrap'
    }
}

// also used by the MCP tab of /admin/system (McpConnectPanel)
export const CopyLine = ({command}) => {
    const [copied, setCopied] = React.useState(false)
    return <div style={styles.install}>
        <span style={{flex: 1}}>{command}</span>
        <SimpleButton size="small" onClick={() => {
            try {
                navigator.clipboard.writeText(command).then(() => setCopied(true)).catch(() => {})
            } catch (e) {
            }
        }}>{copied ? _t('AccessToken.copied') : _t('AccessToken.copy')}</SimpleButton>
    </div>
}

// one line: installs the cli of this server and signs in (server/util/cliDownload.mjs,
// installers static_template/cli.sh and cli.ps1)
const InstallLine = () => <>
    <Typography variant="body2" sx={{mt: 1}}>{_t('AccessToken.cliInstall')}</Typography>
    <CopyLine command={`curl -fsSL ${window.location.origin}/cli.sh | sh`}/>
    <Typography variant="body2">{_t('AccessToken.cliInstallWindows')}</Typography>
    <CopyLine command={`irm ${window.location.origin}/cli.ps1 | iex`}/>
</>

export const formatDate = ts => ts ? new Date(ts).toLocaleDateString() : ''

// also used by the MCP tab (McpConnectPanel, util/mcpConnections.js)
export const graphql = (operation, variables) => {
    const isMutation = operation.trim().startsWith('mutation')
    return (isMutation ?
        client.mutate({mutation: operation, variables}) :
        client.query({fetchPolicy: 'network-only', query: operation, variables})
    ).then(response => {
        const error = firstError(response)
        if (error) throw error
        return response.data
    })
}

/*
 Personal access tokens of the logged in user (profile section, hook UserProfileSections).
 Users without the capability access_tokens don't see the section (the query fails).
 */
const AccessTokenSettings = ({Wrapper = DefaultWrapper}) => {
    const [tokens, setTokens] = React.useState(null)
    const [scopes, setScopes] = React.useState([])
    const [all, setAll] = React.useState(false)
    const [error, setError] = React.useState(null)
    const [createDialog, setCreateDialog] = React.useState(null)
    const [created, setCreated] = React.useState(null)
    const [copied, setCopied] = React.useState(false)
    const canSeeAll = Util.hasCapability(_app_.user, CAPABILITY_MANAGE_OTHER_USERS)

    const load = React.useCallback((showAll = all) => {
        graphql(`query accessTokenList($all:Boolean){accessTokenList(all:$all){${TOKEN_FIELDS}} accessTokenScopes{name description}}`, {all: showAll})
            .then(data => {
                setTokens(data.accessTokenList || [])
                setScopes(data.accessTokenScopes || [])
            })
            // no capability: the section is not shown
            .catch(() => setTokens(false))
    }, [all])

    React.useEffect(() => load(), [load])

    if (tokens === false || tokens === null) {
        return null
    }

    const openCreate = () => {
        setError(null)
        setCreateDialog({name: '', days: DEFAULT_DAYS, scopes: scopes.map(s => s.name)})
    }

    const create = () => {
        const {name, days, scopes: selected} = createDialog
        setError(null)
        graphql(`mutation issueAccessToken($name:String!,$scopes:[String]!,$expiresInDays:Int){issueAccessToken(name:$name,scopes:$scopes,expiresInDays:$expiresInDays){token accessToken{${TOKEN_FIELDS}}}}`,
            {name, scopes: selected, expiresInDays: parseInt(days) || DEFAULT_DAYS})
            .then(data => {
                setCreateDialog(null)
                setCopied(false)
                setCreated(data.issueAccessToken)
                load()
            })
            .catch(e => setError(e.message))
    }

    const revoke = (token) => {
        if (!window.confirm(_t('AccessToken.revokeConfirm', {name: token.name}))) {
            return
        }
        graphql('mutation revokeAccessToken($_id:ID!){revokeAccessToken(_id:$_id){_id}}', {_id: token._id})
            .then(() => load())
            .catch(e => setError(e.message))
    }

    const copy = () => {
        try {
            navigator.clipboard.writeText(created.token).then(() => setCopied(true)).catch(() => {})
        } catch (e) {
            // no clipboard api: the token can still be selected in the field
        }
    }

    const now = Date.now()

    return <Wrapper title={_t('AccessToken.title')} hint={_t('AccessToken.hint')}>
        {scopes.some(s => s.name === 'lunuc:files') && <InstallLine/>}
        {canSeeAll && <FormControlLabel control={<Checkbox size="small" checked={all} onChange={e => {
            setAll(e.target.checked)
        }}/>} label={_t('AccessToken.allUsers')}/>}

        {tokens.length === 0 ?
            <Typography variant="body2" sx={{my: 1}}>{_t('AccessToken.none')}</Typography> :
            <ul style={styles.list}>
                {tokens.map(token => {
                    const inactive = token.revoked || token.expiresAt < now
                    const state = token.revoked ? _t('AccessToken.revoked') :
                        token.expiresAt < now ? _t('AccessToken.expired') :
                            _t('AccessToken.expires', {date: formatDate(token.expiresAt)})
                    return <li key={token._id} style={{...styles.item, ...(inactive ? styles.inactive : {})}}>
                        <div style={styles.main}>
                            <div style={styles.name}>{token.name}{token.username ? ` · ${token.username}` : ''}</div>
                            <div style={styles.meta}>
                                <span style={styles.token}>{token.prefix}…</span> · {(token.scopes || []).join(', ')} · {state} · {token.lastUsedAt ?
                                _t('AccessToken.lastUsed', {date: formatDate(token.lastUsedAt)}) + (token.lastUsedIp ? ` (${token.lastUsedIp})` : '') :
                                _t('AccessToken.neverUsed')}
                            </div>
                        </div>
                        {!token.revoked && <SimpleButton size="small" variant="outlined" color="secondary"
                                                         onClick={() => revoke(token)}>{_t('AccessToken.revoke')}</SimpleButton>}
                    </li>
                })}
            </ul>}

        {!all && scopes.length > 0 && <SimpleButton variant="contained" color="primary" onClick={openCreate}>
            {_t('AccessToken.create')}
        </SimpleButton>}
        {error && !createDialog && <Typography color="error" variant="body2" sx={{mt: 1}}>{error}</Typography>}

        {createDialog && <SimpleDialog open={true} title={_t('AccessToken.create')}
                                       onClose={action => action && action.key === 'create' ? create() : setCreateDialog(null)}
                                       actions={[
                                           {key: 'cancel', label: _t('AccessToken.cancel')},
                                           {key: 'create', label: _t('AccessToken.createNow'), type: 'primary',
                                               disabled: !createDialog.name.trim() || createDialog.scopes.length === 0}
                                       ]}>
            <TextField fullWidth autoFocus sx={{mb: 2}} label={_t('AccessToken.name')}
                       placeholder={_t('AccessToken.namePlaceholder')} value={createDialog.name}
                       onChange={e => setCreateDialog({...createDialog, name: e.target.value})}/>
            <TextField type="number" sx={{mb: 2}} label={_t('AccessToken.days')} value={createDialog.days}
                       inputProps={{min: 1, max: 365}}
                       onChange={e => setCreateDialog({...createDialog, days: e.target.value})}/>
            <Typography variant="subtitle2">{_t('AccessToken.scopes')}</Typography>
            {scopes.map(scope => <div key={scope.name}>
                <FormControlLabel control={<Checkbox size="small" checked={createDialog.scopes.indexOf(scope.name) >= 0}
                                                     onChange={e => setCreateDialog({
                                                         ...createDialog,
                                                         scopes: e.target.checked ?
                                                             createDialog.scopes.concat([scope.name]) :
                                                             createDialog.scopes.filter(s => s !== scope.name)
                                                     })}/>}
                                  label={scope.name}/>
                {scope.description && <Typography variant="caption" color="text.secondary" component="div" sx={{ml: 4, mt: -1, mb: 1}}>
                    {scope.description}
                </Typography>}
            </div>)}
            {error && <Typography color="error" variant="body2">{error}</Typography>}
        </SimpleDialog>}

        {created && <SimpleDialog open={true} title={_t('AccessToken.created')}
                                  onClose={() => setCreated(null)}
                                  actions={[{key: 'close', label: _t('AccessToken.close'), type: 'primary'}]}>
            <Typography variant="body2" sx={{mb: 2}}>{_t('AccessToken.copyHint')}</Typography>
            <TextField fullWidth value={created.token} inputProps={{readOnly: true, style: styles.token}}
                       onFocus={e => e.target.select()}/>
            <SimpleButton sx={{mt: 1}} size="small" variant="outlined" onClick={copy}>
                {copied ? _t('AccessToken.copied') : _t('AccessToken.copy')}
            </SimpleButton>
        </SimpleDialog>}
    </Wrapper>
}

export default AccessTokenSettings
