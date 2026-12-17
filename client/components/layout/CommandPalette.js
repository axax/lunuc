import React from 'react'
import Dialog from '@mui/material/Dialog'
import {Box, InputBase, Typography} from 'ui/admin'
import Hook from 'util/hook.cjs'
import Util from '../../util/index.mjs'
import config from 'gen/config-client'
import {_t} from 'util/i18n.mjs'
import {loadOptions} from './GlobalSearch'
import {
    CAPABILITY_EXTRA_OPTIONS, CAPABILITY_MANAGE_BACKUPS, CAPABILITY_RUN_COMMAND, CAPABILITY_EXPORT_IMPORT_DATA,
    CAPABILITY_MANAGE_TYPES
} from '../../../util/capabilities.mjs'

const {ADMIN_BASE_URL} = config

/*
 Command palette of the admin (Cmd+K / Ctrl+K, or the search icon in the header): jump to every page of
 the menu, the tabs of /admin/system and other actions by typing. With the capability extra_options the
 content (pages, data, medias) is searched too, with the same api as the quick search (GlobalSearch).
 Extensions add entries with the hook "CommandPaletteItems": items.push({key, name, hint, to | onClick})
 */

export const COMMAND_PALETTE_EVENT = 'lunuc-command-palette'
// opens the palette from anywhere (e.g. the header icon)
export const openCommandPalette = () => window.dispatchEvent(new Event(COMMAND_PALETTE_EVENT))

const MAX_RESULTS = 30
const SEARCH_DELAY = 250

const label = name => !name ? '' : (typeof name === 'object' ? _t(name) : String(name))

// all entries of the menu with a target, also the nested ones ("Pages › Blog")
const flattenMenu = (items, parent, result = []) => {
    (items || []).forEach(item => {
        if (!item || item.divider || item.subheader) return
        const name = label(item.name)
        if (item.to && name) {
            result.push({key: 'menu:' + item.to, name, hint: parent, to: item.to})
        }
        if (item.items) {
            flattenMenu(item.items, parent ? parent + ' › ' + name : name, result)
        }
    })
    return result
}

const coreItems = user => {
    const system = _t('CommandPalette.system')
    return [
        Util.hasCapability(user, CAPABILITY_MANAGE_TYPES) && {key: 'sys:extensions', name: 'Extensions', hint: system, to: ADMIN_BASE_URL + '/system/extensions'},
        Util.hasCapability(user, CAPABILITY_MANAGE_TYPES) && {key: 'sys:database', name: 'Database / Indexes', hint: system, to: ADMIN_BASE_URL + '/system/database'},
        Util.hasCapability(user, CAPABILITY_RUN_COMMAND) && {key: 'sys:update', name: _t('SystemUpdate.tab'), hint: system, to: ADMIN_BASE_URL + '/system/update'},
        Util.hasCapability(user, CAPABILITY_MANAGE_BACKUPS) && {key: 'sys:backup', name: _t('BackupContainer.title'), hint: system, to: ADMIN_BASE_URL + '/system/backup'},
        Util.hasCapability(user, CAPABILITY_EXPORT_IMPORT_DATA) && {key: 'sys:export', name: _t('SystemContainer.exportImport'), hint: system, to: ADMIN_BASE_URL + '/system/export'},
        {key: 'profile', name: _t('CommandPalette.profile'), to: ADMIN_BASE_URL + '/profile'},
        {key: 'website', name: _t('BaseLayout.website'), to: '/'},
        {key: 'logout', name: _t('CommandPalette.logout'), to: ADMIN_BASE_URL + '/logout'}
    ].filter(Boolean)
}

// every word of the query must be in the name or the hint
const matches = (item, words) => {
    const text = (item.name + ' ' + (item.hint || '')).toLowerCase()
    return words.every(word => text.indexOf(word) >= 0)
}

const run = item => {
    if (item.onClick) {
        item.onClick()
    } else if (item.href) {
        window.location = item.href
    } else if (item.to) {
        _app_.history.push(item.to)
    }
}

const CommandPalette = ({menuItems}) => {
    const [open, setOpen] = React.useState(false)
    const [text, setText] = React.useState('')
    const [selected, setSelected] = React.useState(0)
    const [found, setFound] = React.useState([])
    const listRef = React.useRef()
    const searchContent = Util.hasCapability(_app_.user, CAPABILITY_EXTRA_OPTIONS)

    React.useEffect(() => {
        const onKey = e => {
            if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
                e.preventDefault()
                setOpen(o => !o)
            }
        }
        const onOpen = () => setOpen(true)
        window.addEventListener('keydown', onKey)
        window.addEventListener(COMMAND_PALETTE_EVENT, onOpen)
        return () => {
            window.removeEventListener('keydown', onKey)
            window.removeEventListener(COMMAND_PALETTE_EVENT, onOpen)
        }
    }, [])

    // built when the palette opens (not on every render of the layout)
    const items = React.useMemo(() => {
        if (!open) return []
        const items = [...flattenMenu(menuItems), ...coreItems(_app_.user)]
        Hook.call('CommandPaletteItems', {items, user: _app_.user})
        const seen = new Set()
        return items.filter(item => !seen.has(item.key) && seen.add(item.key))
    }, [open, menuItems])

    // content search (debounced), only with a few letters
    React.useEffect(() => {
        setFound([])
        if (!open || !searchContent || text.trim().length < 2) return
        let active = true
        const timer = setTimeout(() => {
            loadOptions(text.trim()).then(options => {
                if (active) setFound(options.filter(o => o.href).map(o => ({key: 'search:' + o.key, name: o.name, hint: o.secondary, href: o.href})))
            }).catch(() => {})
        }, SEARCH_DELAY)
        return () => {
            active = false
            clearTimeout(timer)
        }
    }, [text, open])

    const words = text.toLowerCase().split(/\s+/).filter(Boolean)
    const results = (words.length ? items.filter(item => matches(item, words)) : items).concat(found).slice(0, MAX_RESULTS)
    const current = Math.min(selected, Math.max(results.length - 1, 0))

    const close = () => {
        setOpen(false)
        setText('')
        setSelected(0)
    }

    const choose = item => {
        close()
        run(item)
    }

    const onKeyDown = e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const next = (current + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % Math.max(results.length, 1)
            setSelected(next)
            const el = listRef.current && listRef.current.children[next]
            if (el) el.scrollIntoView({block: 'nearest'})
        } else if (e.key === 'Enter' && results[current]) {
            e.preventDefault()
            choose(results[current])
        }
    }

    return <Dialog open={open} onClose={close} fullWidth maxWidth="sm" PaperProps={{sx: {alignSelf: 'flex-start', mt: '12vh'}}}>
        <InputBase autoFocus fullWidth value={text} placeholder={_t(searchContent ? 'CommandPalette.placeholderSearch' : 'CommandPalette.placeholder')}
                   onChange={e => {
                       setText(e.target.value)
                       setSelected(0)
                   }}
                   onKeyDown={onKeyDown}
                   sx={{px: 2, py: 1.5, fontSize: '1.1rem', borderBottom: '1px solid', borderColor: 'divider'}}/>
        <Box ref={listRef} role="listbox" sx={{maxHeight: '55vh', overflowY: 'auto', py: 0.5}}>
            {results.map((item, i) => <Box key={item.key} role="option" aria-selected={i === current}
                                           onMouseEnter={() => setSelected(i)} onClick={() => choose(item)}
                                           sx={{px: 2, py: 0.75, cursor: 'pointer', bgcolor: i === current ? 'action.selected' : 'transparent'}}>
                <Typography variant="body2" noWrap>{item.name}</Typography>
                {item.hint && <Typography variant="caption" color="text.secondary" noWrap component="div">{item.hint}</Typography>}
            </Box>)}
            {results.length === 0 && <Typography variant="body2" color="text.secondary" sx={{px: 2, py: 1.5}}>{_t('CommandPalette.noResults')}</Typography>}
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{px: 2, py: 0.75, borderTop: '1px solid', borderColor: 'divider'}}>
            {_t('CommandPalette.keys')}
        </Typography>
    </Dialog>
}

export default CommandPalette
