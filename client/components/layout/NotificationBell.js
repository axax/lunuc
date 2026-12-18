import React from 'react'
import ListItemButton from '@mui/material/ListItemButton'
import {Badge, IconButton, Tooltip, Typography, EmptyState} from 'ui/admin'
import Hook from 'util/hook.cjs'
import config from 'gen/config-client'
import {_t} from 'util/i18n.mjs'
import Util from '../../util/index.mjs'
import {client} from '../../middleware/graphql'
import HeaderPopover from './HeaderPopover'
import {CAPABILITY_RUN_COMMAND} from '../../../util/capabilities.mjs'

const {ADMIN_BASE_URL} = config

/*
 Bell in the admin header: everything that needs attention, with the number of new things as badge.
 Sources (fixed for the session, registered once):
 - core: a Lunuc update is available (capability run_command)
 - extensions with the hook "NotificationSources": sources.push({key, useItems})
   useItems is a React hook (called on every render of the bell, so keep it cheap) that returns
   [{key, title, text, count, icon, to}] - e.g. the messenger: unread messages
 */

// the update check runs git on the server: at most once per this time per browser tab
const UPDATE_CHECK_MS = 30 * 60 * 1000
const UPDATE_CHECK_KEY = 'lunucUpdateCheck'
const UPDATE_QUERY = 'query systemUpdateInfo{systemUpdateInfo(fetch:false){behind latestVersion}}'

const readUpdateCheck = () => {
    try {
        const check = JSON.parse(sessionStorage.getItem(UPDATE_CHECK_KEY))
        return check && Date.now() - check.time < UPDATE_CHECK_MS ? check : null
    } catch (e) {
        return null
    }
}

const useUpdateItems = () => {
    const allowed = Util.hasCapability(_app_.user, CAPABILITY_RUN_COMMAND)
    const [check, setCheck] = React.useState(() => allowed ? readUpdateCheck() : null)

    React.useEffect(() => {
        if (!allowed || check) return
        let active = true
        client.query({query: UPDATE_QUERY, fetchPolicy: 'no-cache', silent: true}).then(res => {
            const info = res.data && res.data.systemUpdateInfo
            const next = {time: Date.now(), behind: (info && info.behind) || 0, latestVersion: info && info.latestVersion}
            try {
                sessionStorage.setItem(UPDATE_CHECK_KEY, JSON.stringify(next))
            } catch (e) {
                // private mode: checked again on the next page load
            }
            if (active) setCheck(next)
        }).catch(() => {})
        return () => { active = false }
    }, [allowed])

    if (!check || !check.behind) return []
    return [{
        key: 'lunucUpdate',
        title: _t('NotificationBell.update'),
        text: check.latestVersion ? _t('NotificationBell.updateVersion', {version: check.latestVersion, count: check.behind})
            : _t('NotificationBell.updateCommits', {count: check.behind}),
        count: 1,
        to: ADMIN_BASE_URL + '/system/update'
    }]
}

// read once: the hooks of the sources must be the same on every render
let sources = null
const getSources = () => {
    if (!sources) {
        sources = [{key: 'update', useItems: useUpdateItems}]
        Hook.call('NotificationSources', {sources})
    }
    return sources
}

const BellIcon = () => <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
    <path d="M12 22c1.1 0 2-.9 2-2h-4a2 2 0 0 0 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/>
</svg>

const NotificationBell = () => {
    const [anchor, setAnchor] = React.useState(null)
    const items = []
    getSources().forEach(source => items.push(...source.useItems()))
    const total = items.reduce((sum, item) => sum + (item.count || 0), 0)
    const label = _t('NotificationBell.title') + (total ? ` (${total})` : '')

    const open = item => {
        setAnchor(null)
        if (item.to) _app_.history.push(item.to)
    }

    return <>
        <Tooltip title={label}>
            <IconButton color="inherit" aria-label={label} onClick={e => setAnchor(e.currentTarget)}>
                <Badge badgeContent={total} max={99} color="error"><BellIcon/></Badge>
            </IconButton>
        </Tooltip>
        <HeaderPopover anchor={anchor} onClose={() => setAnchor(null)}>
            <Typography variant="subtitle1" sx={{px: 2, pt: 1.5, pb: 1, fontWeight: 600}}>{_t('NotificationBell.title')}</Typography>
            {items.length === 0 ? <EmptyState compact text={_t('NotificationBell.empty')}/> :
                <ul style={{listStyle: 'none', margin: 0, padding: '0 0 8px'}}>
                    {items.map(item => <li key={item.key}>
                        <ListItemButton onClick={() => open(item)} sx={{gap: 1.5, alignItems: 'flex-start', px: 2, py: 1.25}}>
                            {item.icon && <span style={{flexShrink: 0, display: 'inline-flex'}}>{item.icon}</span>}
                            <span style={{minWidth: 0}}>
                                <Typography variant="body2" component="span" sx={{display: 'block', fontWeight: 600}}>{item.title}</Typography>
                                {item.text && <Typography variant="caption" component="span" color="text.secondary" sx={{display: 'block'}}>{item.text}</Typography>}
                            </span>
                        </ListItemButton>
                    </li>)}
                </ul>}
        </HeaderPopover>
    </>
}

export default NotificationBell
