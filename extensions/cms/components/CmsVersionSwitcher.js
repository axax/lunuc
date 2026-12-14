import React from 'react'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import ListItemText from '@mui/material/ListItemText'
import ListItemIcon from '@mui/material/ListItemIcon'
import Divider from '@mui/material/Divider'
import CheckIcon from '@mui/icons-material/Check'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import LockOutlinedIcon from '@mui/icons-material/LockOutlined'
import config from 'gen/config-client'
import {client} from '../../../client/middleware/graphql'
import {getDataVersionState, subscribeDataVersion, switchDataVersion} from '../../../client/util/dataVersion.mjs'
import {_t} from '../../../util/i18n.mjs'
import {getSlugVersion} from '../util/cmsView.mjs'

const VERSIONS_QUERY = 'query dataVersions{dataVersions{name total}}'
const DEFAULT_VERSION = 'staging'

const CHIP_STYLE = {
    display: 'inline-flex', alignItems: 'center', cursor: 'pointer', marginLeft: '0.5rem',
    padding: '0.0625rem 0.25rem 0.0625rem 0.5rem', borderRadius: '1rem', fontSize: '0.8125rem',
    verticalAlign: 'middle', whiteSpace: 'nowrap'
}
const CHIP_COLORS = {
    live: {background: 'rgba(46,125,50,0.15)', color: '#2e7d32'},
    protected: {background: 'rgba(2,132,199,0.15)', color: '#0369a1'},
    version: {background: 'rgba(237,108,2,0.2)', color: '#b45309', fontWeight: 'bold'}
}

/*
 * Where the page is edited, in the editor header: Live or a version of the data (staging).
 * - the versions are loaded only when the menu is opened
 * - switching sets the version for the whole browser (cookie, client/util/dataVersion.mjs) and reloads
 * - live protected (hostrule protectLive): live is read only, the switch to staging is offered
 * - host with a version (hostrule version, e.g. a preview domain): it always shows that version, live is
 *   not offered (it is edited on the real domain)
 * - "Review & apply" leads to the staging overview (/admin/staging)
 * - notPublic: the page is not public in its settings - visitors do not see it in any version
 * A /@version/slug url (preview link) shows that version, without changing the one of the browser.
 */
const CmsVersionSwitcher = ({slug, notPublic}) => {
    const [anchor, setAnchor] = React.useState(null)
    const [versions, setVersions] = React.useState(null)
    const [error, setError] = React.useState(null)
    const state = React.useSyncExternalStore(subscribeDataVersion, getDataVersionState, getDataVersionState)

    const {slug: plainSlug, _version: urlVersion} = getSlugVersion(slug || '')
    const edited = urlVersion || state.version
    const mode = edited ? 'version' : state.protectedFor ? 'protected' : 'live'
    const pageUrl = '/' + plainSlug

    const open = (e) => {
        setAnchor(e.currentTarget)
        if (!versions) {
            client.query({query: VERSIONS_QUERY, fetchPolicy: 'network-only'})
                .then(res => setVersions((res.data && res.data.dataVersions) || []))
                .catch(e => setError(e && e.error ? e.error.message : String(e)))
        }
    }

    const goTo = (version) => {
        setAnchor(null)
        if ((version || null) !== (edited || null)) {
            switchDataVersion(version, pageUrl)
        }
    }

    // the versions with changes, plus the one to work in (also without changes yet)
    const names = [...new Set([state.protectedFor || DEFAULT_VERSION, edited, ...(versions || []).map(v => v.name)].filter(Boolean))]
    const totals = Object.fromEntries((versions || []).map(v => [v.name, v.total]))

    return <>
        <span role="button" tabIndex={0} onClick={open}
              onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && open(e)}
              title={_t('CmsVersionSwitcher.hint')}
              style={{...CHIP_STYLE, ...CHIP_COLORS[mode]}}>
            {mode === 'version' ? _t('CmsVersionSwitcher.staging', {name: edited}) :
                <>{mode === 'protected' && <LockOutlinedIcon style={{fontSize: '0.875rem', marginRight: '0.25rem'}}/>}
                    {_t(mode === 'protected' ? 'CmsVersionSwitcher.liveProtected' : 'CmsVersionSwitcher.online')}</>}
            {notPublic && <>{' · '}<LockOutlinedIcon style={{fontSize: '0.875rem', margin: '0 0.125rem'}}/>
                {_t('CmsVersionSwitcher.notPublic')}</>}
            <ExpandMoreIcon style={{fontSize: '1rem'}}/>
        </span>
        <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)} sx={{zIndex: 10001}}>
            {notPublic && <MenuItem disabled sx={{opacity: '1 !important', whiteSpace: 'normal', maxWidth: '22rem'}}>
                <ListItemIcon><LockOutlinedIcon fontSize="small"/></ListItemIcon>
                <ListItemText primary={_t('CmsVersionSwitcher.notPublic')}
                              secondary={_t('CmsVersionSwitcher.notPublicHint')}/>
            </MenuItem>}
            {notPublic && <Divider/>}
            {state.hostVersion ?
                <MenuItem disabled sx={{opacity: '1 !important', whiteSpace: 'normal', maxWidth: '22rem'}}>
                    <ListItemIcon><LockOutlinedIcon fontSize="small"/></ListItemIcon>
                    <ListItemText primary={_t('CmsVersionSwitcher.live')}
                                  secondary={_t('CmsVersionSwitcher.liveHostVersionHint', {name: state.hostVersion})}/>
                </MenuItem> :
                <MenuItem selected={!edited} onClick={() => goTo(null)} sx={{whiteSpace: 'normal', maxWidth: '22rem'}}>
                    <ListItemIcon>{!edited ? <CheckIcon fontSize="small"/> : null}</ListItemIcon>
                    <ListItemText primary={_t('CmsVersionSwitcher.live')}
                                  secondary={_t(state.protectedFor ? 'CmsVersionSwitcher.liveProtectedHint' : 'CmsVersionSwitcher.liveHint')}/>
                </MenuItem>}
            {names.map(name => <MenuItem key={name} selected={name === edited} onClick={() => goTo(name)}
                                         sx={{whiteSpace: 'normal', maxWidth: '22rem'}}>
                <ListItemIcon>{name === edited ? <CheckIcon fontSize="small"/> : null}</ListItemIcon>
                <ListItemText primary={_t('CmsVersionSwitcher.staging', {name})}
                              secondary={totals[name] ? _t('CmsVersionSwitcher.openChanges', {count: totals[name]}) :
                                  versions ? _t('CmsVersionSwitcher.stagingHint') : _t('CmsVersionSwitcher.loading')}/>
            </MenuItem>)}
            {error && <MenuItem disabled>{error}</MenuItem>}
            <Divider/>
            <MenuItem onClick={() => {
                setAnchor(null)
                window.open(config.ADMIN_BASE_URL + '/staging' + (edited ? '?version=' + edited : ''), '_blank')
            }}>
                <ListItemText primary={_t('CmsVersionSwitcher.review')}
                              secondary={_t('CmsVersionSwitcher.reviewHint')}/>
            </MenuItem>
        </Menu>
    </>
}

export default CmsVersionSwitcher
