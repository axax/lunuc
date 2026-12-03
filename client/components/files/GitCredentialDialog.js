import React, {useState, useEffect} from 'react'
import {SimpleDialog, TextField, CircularProgress} from 'ui/admin'
import {_t} from 'util/i18n.mjs'
import {client} from '../../middleware/graphql'
import {GIT_CREDENTIAL_QUERY, GIT_SET_CREDENTIAL_MUTATION, tr, notify, showError, errorMessage} from './util'

// page to create a fine-grained token (only GitHub)
const TOKEN_URLS = {'github.com': 'https://github.com/settings/personal-access-tokens/new'}

/*
 * access token of the https remote of a git repository (e.g. GitHub personal access token), used by
 * fetch / push / pull (api/util/vcs/credentials.mjs). The stored token never comes back, only a mask.
 * onSaved(): a token was stored (e.g. to repeat the failed push)
 */
const GitCredentialDialog = ({space, reason, onClose, onSaved}) => {
    const [info, setInfo] = useState(null)
    const [username, setUsername] = useState('')
    const [token, setToken] = useState('')
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        client.query({query: GIT_CREDENTIAL_QUERY, fetchPolicy: 'no-cache', variables: {space}}).then(response => {
            const result = response.data.gitCredential
            setInfo(result)
            setUsername(result.username || '')
        }).catch(e => {
            showError(errorMessage(e))
            onClose()
        })
    }, [space])

    const save = (remove) => {
        if (busy || (!remove && !token.trim())) return
        setBusy(true)
        client.mutate({
            mutation: GIT_SET_CREDENTIAL_MUTATION,
            silent: true,
            variables: {space, username: username.trim(), token: remove ? '' : token.trim()}
        }).then(() => {
            notify(tr(remove ? 'git.credentialRemoved' : 'git.credentialSaved', {host: info.host}))
            onClose()
            if (!remove && onSaved) onSaved()
        }).catch(e => {
            setBusy(false)
            showError(tr('git.credentialError', {message: errorMessage(e)}))
        })
    }

    const canSave = info && info.supported && !busy
    return <SimpleDialog open title={tr('git.credentialTitle')} maximizable={false}
                         onClose={(e) => {
                             if (e && e.key === 'save') save(false)
                             else if (e && e.key === 'remove') save(true)
                             else if (!busy) onClose()
                         }}
                         actions={[
                             info && info.tokenSet ? {key: 'remove', label: tr('git.credentialRemove'), disabled: busy} : null,
                             {key: 'cancel', label: _t('core.cancel'), divider: true},
                             {key: 'save', label: tr('git.credentialSave'), type: 'primary', disabled: !canSave || !token.trim()}
                         ]}>
        {!info ? <CircularProgress size={20}/> : !info.supported ?
            <p>{tr('git.credentialUnsupported', {remote: info.remote || '-'})}</p> : <>
                {reason && <p style={{marginTop: 0}}>{reason}</p>}
                <p style={{marginTop: 0}}>
                    {info.tokenSet ? tr('git.credentialStored', {host: info.host, masked: info.masked}) : tr('git.credentialNone', {host: info.host})}
                    {TOKEN_URLS[info.host] && <> <a href={TOKEN_URLS[info.host]} target="_blank" rel="noopener noreferrer">{tr('git.credentialCreate')}</a></>}
                </p>
                <TextField fullWidth size="small" label={tr('git.credentialUsername')} value={username}
                           placeholder="x-access-token" autoComplete="off" disabled={busy}
                           onChange={(e) => setUsername(e.target.value)}/>
                <TextField fullWidth size="small" type="password" label={tr('git.credentialToken')} value={token}
                           autoFocus autoComplete="new-password" disabled={busy} sx={{mt: 2}}
                           helperText={tr('git.credentialHelp')}
                           onChange={(e) => setToken(e.target.value)}
                           onKeyDown={(e) => {
                               if (e.key === 'Enter') save(false)
                           }}/>
            </>}
    </SimpleDialog>
}

export default GitCredentialDialog
