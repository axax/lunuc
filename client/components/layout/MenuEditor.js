import React, {useState, useRef, useMemo, useImperativeHandle, forwardRef, memo} from 'react'
import Box from '@mui/material/Box'
import TextField from '@mui/material/TextField'
import Switch from '@mui/material/Switch'
import FormControlLabel from '@mui/material/FormControlLabel'
import IconButton from '@mui/material/IconButton'
import Button from '@mui/material/Button'
import ButtonGroup from '@mui/material/ButtonGroup'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import Chip from '@mui/material/Chip'
import Popover from '@mui/material/Popover'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import Alert from '@mui/material/Alert'
import Tabs from '@mui/material/Tabs'
import Tab from '@mui/material/Tab'
import SwapHorizIcon from '@mui/icons-material/SwapHoriz'
import DragIndicatorIcon from '@mui/icons-material/DragIndicator'
import DeleteIcon from '@mui/icons-material/Delete'
import AddIcon from '@mui/icons-material/Add'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ExpandLessIcon from '@mui/icons-material/ExpandLess'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import SubdirectoryArrowRightIcon from '@mui/icons-material/SubdirectoryArrowRight'
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward'
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward'
import FormatIndentIncreaseIcon from '@mui/icons-material/FormatIndentIncrease'
import FormatIndentDecreaseIcon from '@mui/icons-material/FormatIndentDecrease'
import HorizontalRuleIcon from '@mui/icons-material/HorizontalRule'
import TitleIcon from '@mui/icons-material/Title'
import SettingsIcon from '@mui/icons-material/Settings'
import BlockIcon from '@mui/icons-material/Block'
import VisibilityIcon from '@mui/icons-material/Visibility'
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff'
import {getIconByKey, getIconKeys} from '../ui/impl/material/icon'
import {getTypes} from 'util/types.mjs'
import {getSortedMenu, getDefaultKey, getReferenceKey} from '../../util/adminMenu.mjs'
import {_t} from 'util/i18n.mjs'
import Async from 'client/components/Async'
import {client} from '../../middleware/graphql'
import SimpleAutosuggest from '../ui/impl/material/SimpleAutosuggest'

const CodeEditor = (props) => <Async {...props} load={() => import(/* webpackChunkName: "codeeditor" */ '../CodeEditor')}/>

/*
 * Visual editor for the admin menu (key value BaseLayoutSettings).
 * Same ref interface as the CodeEditor (getValue returns a json string, getStateError),
 * so BaseLayout can save it the same way. Unknown attributes of the settings and of
 * every menu item are kept as they are.
 * The built-in entries (defaultItems) are shown too, as references {key}. The menu is only stored in
 * the new format (menu.sorted, see util/adminMenu.mjs) if an entry was changed.
 */

// SimpleDialog has zIndex 9999 - popovers, menus and tooltips must be rendered above it
const POPUP_Z = 10000
const popupSx = {zIndex: POPUP_Z}
const Tip = ({children, ...rest}) => <Tooltip slotProps={{popper: {sx: {zIndex: POPUP_Z + 1}}}} {...rest}>{children}</Tooltip>

// the tree has two root nodes: menu.items and menu.genericTypes
const ROOT_ITEMS = 'root_items', ROOT_GENERIC = 'root_generic'
const isRoot = id => id === ROOT_ITEMS || id === ROOT_GENERIC

const settingsToTree = (settings, defaultItems) => {
    const menu = getSortedMenu(settings.menu, defaultItems)
    return [
        {id: ROOT_ITEMS, item: {}, children: itemsToNodes(menu.items)},
        {id: ROOT_GENERIC, item: {}, children: itemsToNodes(menu.genericTypes)}
    ]
}

// attributes that define the kind - kept as empty string while typing, otherwise the kind would change
const KEEP_EMPTY = ['type', 'name', 'to', 'key']

// a link to a cms page that is shown inside the admin (see the route in extensions/cms/client.js)
const PAGE_PREFIX = '/[admin]/'
const isPageLink = to => !!to && to.constructor === String && to.indexOf(PAGE_PREFIX) === 0

const KINDS = ['type', 'generic', 'page', 'link', 'group', 'existing', 'form', 'subheader', 'divider']
// attributes that decide the kind of an entry - removed when the kind changes
const KIND_ATTRIBUTES = ['type', 'name', 'to', 'key', 'remove', 'divider', 'subheader', 'keyDefinition', 'keyValues', 'sort', 'baseFilter']

const getKind = item => {
    if (item.divider) return 'divider'
    if (item.subheader) return 'subheader'
    if (item.key !== undefined) return 'existing'
    if (item.type === 'form') return 'form'
    if (item.to !== undefined) return isPageLink(item.to) ? 'page' : 'link'
    if (item.name !== undefined) return 'generic'
    if (item.type !== undefined) return 'type'
    return 'group'
}

const canHaveChildren = kind => kind !== 'divider' && kind !== 'subheader'

let nodeCounter = 0
const newId = () => 'm' + (++nodeCounter)

const itemsToNodes = items => (items || []).filter(item => item && item.constructor === Object).map(item => {
    const {items: children, ...rest} = item
    return {id: newId(), item: rest, children: itemsToNodes(children)}
})

const nodesToItems = nodes => nodes.map(({item, children}) => {
    const result = Object.assign({}, item)
    if (children.length > 0) {
        result.items = nodesToItems(children)
    }
    return result
})

const treeToMenu = tree => ({items: nodesToItems(tree[0].children), genericTypes: nodesToItems(tree[1].children)})

const cloneNodes = nodes => nodes.map(n => ({id: newId(), item: JSON.parse(JSON.stringify(n.item)), children: cloneNodes(n.children)}))

// returns {list, index} of the node with the id (list is the array that contains it)
const findNode = (nodes, id, parent = null) => {
    for (let i = 0; i < nodes.length; i++) {
        if (nodes[i].id === id) {
            return {list: nodes, index: i, node: nodes[i], parent}
        }
        const found = findNode(nodes[i].children, id, nodes[i])
        if (found) return found
    }
    return null
}

const containsNode = (node, id) => node.children.some(c => c.id === id || containsNode(c, id))

// tree operations work on a deep copy of the structure (items are shared, they are replaced on change)
const copyTree = nodes => nodes.map(n => Object.assign({}, n, {children: copyTree(n.children)}))

const moveNode = (tree, dragId, targetId, position) => {
    if (dragId === targetId) return tree
    const newTree = copyTree(tree)
    const source = findNode(newTree, dragId)
    if (!source || containsNode(source.node, targetId)) return tree
    source.list.splice(source.index, 1)
    const target = findNode(newTree, targetId)
    if (position === 'inside') {
        target.node.children.push(source.node)
    } else {
        target.list.splice(target.index + (position === 'after' ? 1 : 0), 0, source.node)
    }
    return newTree
}

// copies only the nodes and lists on the path to the node with the id - all other nodes keep
// their identity, so the memoized rows of unchanged entries are not rendered again
const clonePath = (nodes, id) => {
    for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i]
        if (n.id === id) {
            const copy = nodes.slice()
            copy[i] = Object.assign({}, n)
            return copy
        }
        const sub = clonePath(n.children, id)
        if (sub) {
            const copy = nodes.slice()
            copy[i] = Object.assign({}, n, {children: sub})
            return copy
        }
    }
    return null
}

// fn may replace attributes of the found node and change the list it is in (both are copies),
// other nodes (e.g. the siblings in the list) must be replaced instead of changed
const updateTree = (tree, id, fn) => {
    const newTree = clonePath(tree, id)
    if (!newTree) return tree
    fn(findNode(newTree, id), newTree)
    return newTree
}

const rowSx = (theme, drop, kind) => {
    const primary = theme.palette.primary.main
    let boxShadow
    if (drop === 'before') boxShadow = `0 -3px 0 0 ${primary}`
    else if (drop === 'after') boxShadow = `0 3px 0 0 ${primary}`
    return {
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        pl: 0.5,
        pr: 1,
        py: kind === 'divider' ? 0 : 0.25,
        mb: 0.5,
        borderRadius: 2,
        border: '1px solid',
        borderColor: drop === 'inside' ? primary : theme.palette.divider,
        borderStyle: drop === 'inside' ? 'dashed' : 'solid',
        bgcolor: drop === 'inside' ? theme.palette.action.selected : theme.palette.background.paper,
        boxShadow,
        transition: 'border-color .15s, background-color .15s',
        '&:hover': {borderColor: drop ? primary : theme.palette.text.secondary},
        '&:hover .menu-editor-actions': {opacity: 1}
    }
}

const KindIcon = ({kind, icon, defaultItem}) => {
    if (!icon && defaultItem && defaultItem.icon) return defaultItem.icon
    if (kind === 'divider') return <HorizontalRuleIcon/>
    if (kind === 'subheader') return <TitleIcon/>
    const Icon = getIconByKey(icon, SettingsIcon)
    return <Icon/>
}

const IconPicker = ({anchorEl, onClose, onSelect, value}) => {
    const [search, setSearch] = useState('')
    const keys = useMemo(() => getIconKeys().sort(), [])
    const filtered = search ? keys.filter(k => k.toLowerCase().indexOf(search.toLowerCase()) >= 0) : keys
    return <Popover open={!!anchorEl} anchorEl={anchorEl} onClose={onClose} sx={popupSx}
                    anchorOrigin={{vertical: 'bottom', horizontal: 'left'}}
                    slotProps={{paper: {sx: {p: 1.5, width: 360, maxWidth: '90vw'}}}}>
        <TextField size="small" fullWidth autoFocus placeholder={_t('MenuEditor.searchIcon')}
                   value={search} onChange={e => setSearch(e.target.value)} sx={{mb: 1}}/>
        <Box sx={{display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(40px, 1fr))', gap: 0.5, maxHeight: 260, overflowY: 'auto'}}>
            <IconButton size="small" title={_t('MenuEditor.noIcon')} onClick={() => onSelect(undefined)}
                        sx={{borderRadius: 1, bgcolor: !value ? 'action.selected' : undefined}}><BlockIcon/></IconButton>
            {filtered.map(key => {
                const Icon = getIconByKey(key)
                return <IconButton key={key} size="small" title={key} onClick={() => onSelect(key)}
                                   sx={{borderRadius: 1, color: key === value ? 'primary.main' : undefined, bgcolor: key === value ? 'action.selected' : undefined}}>
                    <Icon/>
                </IconButton>
            })}
        </Box>
    </Popover>
}

const kindLabel = kind => _t('MenuEditor.kind.' + kind)

const summary = (item, kind, defaultItem) => {
    if (defaultItem) return (defaultItem.to || '') + (item.remove ? ' · ' + _t('MenuEditor.hidden') : '')
    if (kind === 'type') return item.type
    if (kind === 'generic') return item.name
    if (kind === 'link') return item.to
    if (kind === 'page') return item.to.substring(PAGE_PREFIX.length)
    if (kind === 'existing') return item.key + (item.remove ? ' · ' + _t('MenuEditor.hidden') : '')
    return ''
}

// only slug and name are searched (a filter without a field would also search all scripts and templates)
const loadPages = text => {
    // regex filter of the api: special characters escaped, spaces match anything
    const term = text.replace(/[^\p{L}\p{N}\s/_-]/gu, '.').replace(/\s+/g, '.*')
    const lang = _app_.lang
    return client.query({
        fetchPolicy: 'network-only',
        query: `query cmsPages($filter:String,$limit:Int,$sort:String){cmsPages(filter:$filter,limit:$limit,sort:$sort){results{_id slug name{${lang}}}}}`,
        variables: {filter: `slug=~${term} || name.${lang}=~${term}`, limit: 20, sort: 'slug asc'}
    }).then(({data}) => ((data && data.cmsPages && data.cmsPages.results) || []).filter(page => page.slug).map(page => {
        const title = (page.name && page.name[lang]) || ''
        return {key: page._id, name: page.slug, secondary: title, title}
    }))
}

const allOptions = options => options

const PagePicker = ({item, onChange}) => <SimpleAutosuggest
    freeSolo
    fullWidth
    labelShrink
    label={_t('MenuEditor.kind.page')}
    placeholder={_t('MenuEditor.searchPage')}
    value={item.to.substring(PAGE_PREFIX.length)}
    loadOptions={loadPages}
    filterOptions={allOptions}
    // typed or chosen (then it is the slug). Without an event it is only the initial value
    onInputChange={(e, slug) => e && onChange({to: PAGE_PREFIX + slug.trim().replace(/^\/+/, '')})}
    onChange={(e, page) => {
        // take over the name of the page as long as there is no own label
        if (page.title && (!item.label || item.label === _t('MenuEditor.newEntry'))) {
            onChange({label: page.title})
        }
    }}/>

const DetailFields = memo(({node, defaultItem, actions, typeNames, otherSection}) => {
    const {item} = node
    const kind = getKind(item)
    const onChange = changes => actions.changeItem(node.id, changes)
    const onMove = direction => actions.moveItem(node.id, direction)
    const field = (key, label, props = {}) => <TextField size="small" label={label} value={item[key] || ''}
                                                       onChange={e => onChange({[key]: e.target.value || (KEEP_EMPTY.indexOf(key) >= 0 ? '' : undefined)})}
                                                       {...props}/>
    return <Box sx={{display: 'grid', gridTemplateColumns: {xs: '1fr', sm: '1fr 1fr'}, gap: 1.5, p: 1.5, pt: 1}}>
        <TextField select size="small" label={_t('MenuEditor.kind')} value={kind} disabled={!!defaultItem}
                   slotProps={{select: {MenuProps: {sx: popupSx}}}}
                   onChange={e => actions.changeKind(node.id, e.target.value)}>
            {KINDS.map(k => <MenuItem key={k} value={k}>{kindLabel(k)}</MenuItem>)}
        </TextField>
        {kind === 'subheader' && field('name', _t('MenuEditor.text'))}
        {kind !== 'divider' && kind !== 'subheader' && field('label', _t('MenuEditor.label'), defaultItem ? {placeholder: defaultItem.name, slotProps: {inputLabel: {shrink: true}}} : undefined)}
        {kind !== 'divider' && kind !== 'subheader' &&
        <Box sx={{display: 'flex', alignItems: 'center', gap: 1}}>
            <Button variant="outlined" onClick={e => actions.pickIcon(e.currentTarget, node.id, item.icon)} startIcon={<KindIcon kind={kind} icon={item.icon} defaultItem={defaultItem}/>}
                    sx={{textTransform: 'none'}}>
                {item.icon || _t(defaultItem ? 'MenuEditor.default' : 'MenuEditor.noIcon')}
            </Button>
            <Typography variant="caption" color="textSecondary">{_t('MenuEditor.chooseIcon')}</Typography>
        </Box>}
        {kind === 'type' && field('type', _t('MenuEditor.type'), {
            slotProps: {htmlInput: {list: 'menu-editor-types'}},
            helperText: typeNames.indexOf(item.type) < 0 && item.type ? _t('MenuEditor.unknownType') : undefined
        })}
        {kind === 'generic' && field('name', _t('MenuEditor.genericName'))}
        {(kind === 'type' || kind === 'generic') && field('sort', _t('MenuEditor.sort'), {placeholder: 'date desc'})}
        {(kind === 'type' || kind === 'generic') && field('baseFilter', _t('MenuEditor.baseFilter'))}
        {kind === 'page' && <PagePicker item={item} onChange={onChange}/>}
        {kind === 'link' && field('to', _t('MenuEditor.to'), {placeholder: '/admin/...'})}
        {kind === 'existing' && !defaultItem && field('key', _t('MenuEditor.key'), {placeholder: 'home', helperText: _t('MenuEditor.keyHelp')})}
        {kind === 'existing' && <FormControlLabel label={_t('MenuEditor.remove')}
                                                  control={<Switch checked={!!item.remove} onChange={e => onChange({remove: e.target.checked || undefined})}/>}/>}
        {kind === 'form' && <Alert severity="info" sx={{gridColumn: '1 / -1'}}>{_t('MenuEditor.formHint')}</Alert>}
        {canHaveChildren(kind) && node.children.length > 0 &&
        <FormControlLabel label={_t('MenuEditor.open')}
                          control={<Switch checked={!!item.open} onChange={e => onChange({open: e.target.checked || undefined})}/>}/>}
        <Box sx={{gridColumn: '1 / -1', display: 'flex', gap: 0.5, alignItems: 'center'}}>
            <Typography variant="caption" color="textSecondary" sx={{mr: 1}}>{_t('MenuEditor.move')}</Typography>
            <Tip title={_t('MenuEditor.moveUp')}><IconButton size="small" onClick={() => onMove('up')}><ArrowUpwardIcon fontSize="small"/></IconButton></Tip>
            <Tip title={_t('MenuEditor.moveDown')}><IconButton size="small" onClick={() => onMove('down')}><ArrowDownwardIcon fontSize="small"/></IconButton></Tip>
            <Tip title={_t('MenuEditor.indent')}><IconButton size="small" onClick={() => onMove('indent')}><FormatIndentIncreaseIcon fontSize="small"/></IconButton></Tip>
            <Tip title={_t('MenuEditor.outdent')}><IconButton size="small" onClick={() => onMove('outdent')}><FormatIndentDecreaseIcon fontSize="small"/></IconButton></Tip>
            <Button size="small" startIcon={<SwapHorizIcon/>} onClick={() => actions.moveToSection(node.id)} sx={{ml: 1, textTransform: 'none'}}>
                {_t('MenuEditor.moveToSection')}: {_t(otherSection === ROOT_ITEMS ? 'MenuEditor.sectionItems' : 'MenuEditor.sectionGeneric')}
            </Button>
        </Box>
    </Box>
})

// one row of the tree. Memoized: it gets only scalar props and the stable actions object, so
// typing in an entry or dragging over the list renders just the rows whose state changed
const MenuRow = memo(({node, defaultItem, isExpanded, childrenOpen, dropPosition, armed, actions}) => {
    const {item} = node
    const kind = getKind(item)
    const label = kind === 'subheader' ? item.name : kind === 'existing' ? (item.label || (defaultItem && defaultItem.name) || item.key) : (item.label || item.type || item.name)
    const sub = summary(item, kind, defaultItem)
    const toggle = () => actions.toggle(node.id)

    return <Box draggable={armed}
                onDragStart={e => actions.dragStart(e, node)}
                onDragEnd={actions.dragEnd}
                onDragOver={e => actions.dragOver(e, node)}
                onDragLeave={e => {
                    if (dropPosition && !e.currentTarget.contains(e.relatedTarget)) actions.clearDrop()
                }}
                onDrop={e => actions.drop(e, node.id)}
                sx={theme => Object.assign(rowSx(theme, dropPosition, kind), {opacity: item.remove ? 0.55 : 1})}>
        <Box onMouseDown={() => actions.arm(node.id)} onMouseUp={() => actions.arm(null)}
             onTouchStart={() => actions.arm(node.id)}
             sx={{display: 'flex', cursor: 'grab', color: 'text.secondary', p: 0.5, '&:active': {cursor: 'grabbing'}}}>
            <DragIndicatorIcon fontSize="small"/>
        </Box>
        {kind === 'divider' ?
            <Box sx={{flex: 1, display: 'flex', alignItems: 'center', gap: 1}}>
                <Box sx={{flex: 1, borderTop: '2px solid', borderColor: 'divider'}}/>
                <Typography variant="caption" color="textSecondary">{kindLabel('divider')}</Typography>
                <Box sx={{flex: 1, borderTop: '2px solid', borderColor: 'divider'}}/>
            </Box> : <>
                <IconButton size="small" disabled={kind === 'subheader'} title={kind === 'subheader' ? undefined : _t('MenuEditor.chooseIcon')}
                            onClick={e => actions.pickIcon(e.currentTarget, node.id, item.icon)}
                            sx={{color: 'primary.main', border: '1px solid', borderColor: 'divider', borderRadius: 1.5, p: 0.5}}>
                    <KindIcon kind={kind} icon={item.icon} defaultItem={defaultItem}/>
                </IconButton>
                <Box sx={{flex: 1, minWidth: 0, cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 1}} onClick={toggle}>
                    <Typography variant={kind === 'subheader' ? 'overline' : 'body2'} noWrap
                                sx={{fontWeight: kind === 'subheader' ? 600 : 500, textDecoration: item.remove ? 'line-through' : undefined}}>
                        {label || <em>{_t('MenuEditor.noLabel')}</em>}
                    </Typography>
                    {sub && <Typography variant="caption" color="textSecondary" noWrap>{sub}</Typography>}
                </Box>
            </>}
        <Typography variant="caption" color="textSecondary" sx={{display: {xs: 'none', sm: 'block'}, whiteSpace: 'nowrap'}}>{defaultItem ? _t('MenuEditor.default') : kindLabel(kind)}</Typography>
        {node.children.length > 0 &&
        <Chip size="small" label={node.children.length} color="primary"
              title={childrenOpen ? _t('MenuEditor.collapse') : _t('MenuEditor.expand')}
              onClick={() => actions.toggle(node.id + '_children', true)}/>}
        <Box className="menu-editor-actions" sx={{display: 'flex', opacity: {xs: 1, md: 0.35}, transition: 'opacity .15s'}}>
            {canHaveChildren(kind) &&
            <IconButton size="small" title={_t('MenuEditor.addChild')} onClick={() => actions.addItem('type', node.id)}>
                <SubdirectoryArrowRightIcon fontSize="small"/></IconButton>}
            {defaultItem ?
                // built-in entries can't be deleted, only hidden
                <IconButton size="small" title={_t(item.remove ? 'MenuEditor.show' : 'MenuEditor.hide')}
                            onClick={() => actions.changeItem(node.id, {remove: item.remove ? undefined : true})}>
                    {item.remove ? <VisibilityOffIcon fontSize="small"/> : <VisibilityIcon fontSize="small"/>}</IconButton> : <>
                    <IconButton size="small" title={_t('MenuEditor.duplicate')} onClick={() => actions.duplicateItem(node.id)}>
                        <ContentCopyIcon fontSize="small"/></IconButton>
                    <IconButton size="small" title={_t('MenuEditor.delete')} onClick={() => actions.removeItem(node.id)}>
                        <DeleteIcon fontSize="small"/></IconButton>
                </>}
        </Box>
        <IconButton size="small" onClick={toggle}>
            {isExpanded ? <ExpandLessIcon/> : <ExpandMoreIcon/>}
        </IconButton>
    </Box>
})

const NodeList = ({nodes, defaultsByKey, expanded, drop, armed, actions, typeNames, otherSection}) => nodes.map(node => {
    const isExpanded = !!expanded[node.id]
    const childrenOpen = expanded[node.id + '_children'] !== false
    const defaultItem = defaultsByKey.get(getReferenceKey(node.item))
    return <Box key={node.id}>
        <MenuRow node={node} defaultItem={defaultItem} isExpanded={isExpanded} childrenOpen={childrenOpen}
                 dropPosition={drop && drop.id === node.id ? drop.position : null}
                 armed={armed === node.id} actions={actions}/>
        {isExpanded &&
        <Box sx={{mt: -0.25, mb: 1, ml: 4, border: '1px solid', borderColor: 'divider', borderTop: 0, borderRadius: '0 0 8px 8px', bgcolor: 'action.hover'}}>
            <DetailFields node={node} defaultItem={defaultItem} actions={actions} typeNames={typeNames} otherSection={otherSection}/>
        </Box>}
        {node.children.length > 0 && childrenOpen &&
        <Box sx={{ml: 2.5, pl: 1.5, borderLeft: '2px dashed', borderColor: 'divider'}}>
            <NodeList nodes={node.children} defaultsByKey={defaultsByKey} expanded={expanded} drop={drop} armed={armed}
                      actions={actions} typeNames={typeNames} otherSection={otherSection}/>
        </Box>}
    </Box>
})

const MenuEditor = forwardRef(({settings, defaultItems = [], saveError}, ref) => {
    const baseSettings = useMemo(() => JSON.parse(JSON.stringify(settings || {})), [])
    const [tree, setTree] = useState(() => settingsToTree(baseSettings, defaultItems))
    const defaultsByKey = useMemo(() => new Map(defaultItems.filter(getDefaultKey).reverse().map(item => [getDefaultKey(item), item])), [defaultItems])
    // to see if the menu was changed
    const loadedMenuRef = useRef(null)
    if (loadedMenuRef.current === null) {
        loadedMenuRef.current = JSON.stringify(treeToMenu(tree))
    }
    const [title, setTitle] = useState(baseSettings.title || '')
    const [history, setHistory] = useState(baseSettings.history === true)
    const [mode, setMode] = useState('visual')
    const [tab, setTab] = useState(0)
    const [jsonValue, setJsonValue] = useState(null)
    const [jsonError, setJsonError] = useState(null)
    const [expanded, setExpanded] = useState({})
    const [drop, setDrop] = useState(null)
    const [armed, setArmed] = useState(null)
    const [iconPicker, setIconPicker] = useState(null)
    const [addMenu, setAddMenu] = useState(null)
    const dragRef = useRef(null)
    const dropRef = useRef(null)
    dropRef.current = drop
    const codeRef = useRef()
    const typeNames = useMemo(() => Object.keys(getTypes()).sort(), [])

    const buildSettings = () => {
        const result = JSON.parse(JSON.stringify(baseSettings))
        if (title) {
            result.title = title
        } else {
            delete result.title
        }
        result.history = history
        const menu = treeToMenu(tree)
        // an unchanged menu stays exactly as it was stored
        if (JSON.stringify(menu) !== loadedMenuRef.current) {
            result.menu = Object.assign({}, result.menu, menu, {sorted: true})
        }
        return result
    }

    const applySettings = value => {
        const newTree = settingsToTree(value, defaultItems)
        loadedMenuRef.current = JSON.stringify(treeToMenu(newTree))
        setTree(newTree)
        setTitle(value.title || '')
        setHistory(value.history === true)
        // keep the other attributes that were added in the json editor
        Object.keys(baseSettings).forEach(k => delete baseSettings[k])
        Object.assign(baseSettings, value)
    }

    useImperativeHandle(ref, () => ({
        getValue: () => mode === 'json' && codeRef.current ? codeRef.current.getValue() : JSON.stringify(buildSettings(), null, 2),
        getStateError: () => mode === 'json' && codeRef.current ? codeRef.current.getStateError() : false
    }))

    const switchMode = newMode => {
        if (newMode === mode) return
        if (newMode === 'json') {
            setJsonValue(buildSettings())
            setJsonError(null)
            setMode('json')
        } else {
            try {
                const value = JSON.parse(codeRef.current ? codeRef.current.getValue() : '{}')
                applySettings(value || {})
                setJsonError(null)
                setMode('visual')
            } catch (e) {
                setJsonError(e.message)
            }
        }
    }

    const expand = changes => setExpanded(e => Object.assign({}, e, changes))

    // created once - all functions only use setters with updater functions and refs,
    // so the memoized rows can keep the same object
    const actions = useMemo(() => {
        const a = {
            toggle: (key, defaultOpen) => setExpanded(e => {
                const current = defaultOpen ? e[key] !== false : !!e[key]
                return Object.assign({}, e, {[key]: !current})
            }),
            changeItem: (id, changes) => setTree(t => updateTree(t, id, ({node}) => {
                node.item = Object.assign({}, node.item, changes)
                Object.keys(node.item).forEach(k => node.item[k] === undefined && delete node.item[k])
            })),
            changeKind: (id, kind) => setTree(t => updateTree(t, id, ({node}) => {
                const item = Object.assign({}, node.item)
                KIND_ATTRIBUTES.forEach(k => delete item[k])
                if (kind === 'divider') {
                    node.item = {divider: true}
                    node.children = []
                    return
                }
                if (kind === 'subheader') {
                    node.item = {subheader: true, name: item.label || ''}
                    node.children = []
                    return
                }
                if (kind === 'type') item.type = typeNames[0] || ''
                else if (kind === 'generic') item.name = ''
                else if (kind === 'page') item.to = PAGE_PREFIX
                else if (kind === 'link') item.to = '/'
                else if (kind === 'existing') item.key = 'home'
                else if (kind === 'form') item.type = 'form'
                node.item = item
            })),
            removeItem: id => setTree(t => updateTree(t, id, ({list, index}) => list.splice(index, 1))),
            duplicateItem: id => setTree(t => updateTree(t, id, ({list, index, node}) => list.splice(index + 1, 0, cloneNodes([node])[0]))),
            moveItem: (id, direction) => setTree(t => updateTree(t, id, ({list, index, node, parent}, newTree) => {
                if (direction === 'up' && index > 0) {
                    list.splice(index, 1)
                    list.splice(index - 1, 0, node)
                } else if (direction === 'down' && index < list.length - 1) {
                    list.splice(index, 1)
                    list.splice(index + 1, 0, node)
                } else if (direction === 'indent' && index > 0 && canHaveChildren(getKind(list[index - 1].item))) {
                    const prev = list[index - 1]
                    list.splice(index, 1)
                    list[index - 1] = Object.assign({}, prev, {children: [...prev.children, node]})
                    expand({[prev.id + '_children']: true})
                } else if (direction === 'outdent' && parent && !isRoot(parent.id)) {
                    const p = findNode(newTree, parent.id)
                    list.splice(index, 1)
                    p.list.splice(p.index + 1, 0, node)
                }
            })),
            // moves the entry to the end of the other tab (menu entries <-> generic types)
            moveToSection: id => setTree(t => {
                const found = findNode(t, id)
                if (!found) return t
                const targetRoot = findNode(t[0].children, id) ? ROOT_GENERIC : ROOT_ITEMS
                const withoutNode = updateTree(t, id, ({list, index}) => list.splice(index, 1))
                return updateTree(withoutNode, targetRoot, ({node: root}) => {
                    root.children = [...root.children, found.node]
                })
            }),
            addItem: (kind, parentId) => {
                const id = newId()
                let item
                if (kind === 'divider') item = {divider: true}
                else if (kind === 'subheader') item = {subheader: true, name: _t('MenuEditor.newSubheader')}
                else {
                    item = {label: _t('MenuEditor.newEntry'), icon: 'settings'}
                    if (kind === 'type') item.type = typeNames[0] || ''
                    else if (kind === 'generic') item.name = ''
                    else if (kind === 'page') {
                        item.to = PAGE_PREFIX
                        item.icon = 'web'
                    }
                    else if (kind === 'link') item.to = '/'
                    else if (kind === 'existing') item = {key: 'home'}
                }
                const node = {id, item, children: []}
                setTree(t => updateTree(t, parentId, ({node: p}) => {
                    p.children = [...p.children, node]
                }))
                expand({[id]: kind !== 'divider', [parentId + '_children']: true})
            },
            pickIcon: (anchorEl, id, value) => setIconPicker({anchorEl, id, value}),
            arm: id => setArmed(id),
            clearDrop: () => setDrop(null),
            // drag and drop (native html5)
            dragStart: (e, node) => {
                dragRef.current = node
                e.dataTransfer.effectAllowed = 'move'
                try {
                    e.dataTransfer.setData('text/plain', node.id)
                } catch (err) {
                    // old browsers only allow 'text'
                }
                e.stopPropagation()
            },
            dragEnd: () => {
                dragRef.current = null
                setDrop(null)
                setArmed(null)
            },
            dragOver: (e, node) => {
                const dragged = dragRef.current
                if (!dragged || dragged.id === node.id || containsNode(dragged, node.id)) {
                    return
                }
                e.preventDefault()
                e.stopPropagation()
                e.dataTransfer.dropEffect = 'move'
                const rect = e.currentTarget.getBoundingClientRect()
                const ratio = (e.clientY - rect.top) / rect.height
                let position
                if (canHaveChildren(getKind(node.item))) {
                    position = ratio < 0.3 ? 'before' : ratio > 0.7 ? 'after' : 'inside'
                } else {
                    position = ratio < 0.5 ? 'before' : 'after'
                }
                const current = dropRef.current
                if (!current || current.id !== node.id || current.position !== position) {
                    setDrop({id: node.id, position})
                }
            },
            drop: (e, targetId) => {
                e.preventDefault()
                e.stopPropagation()
                const dragged = dragRef.current
                if (dragged) {
                    const current = dropRef.current
                    const position = isRoot(targetId) ? 'inside' : current && current.id === targetId ? current.position : 'after'
                    setTree(t => moveNode(t, dragged.id, targetId, position))
                    if (position === 'inside') {
                        expand({[targetId + '_children']: true})
                    }
                }
                a.dragEnd()
            }
        }
        return a
    }, [])

    const root = tree[tab]
    const otherSection = root.id === ROOT_ITEMS ? ROOT_GENERIC : ROOT_ITEMS

    return <Box sx={{minHeight: 400}}>
        <Box sx={{display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap'}}>
            <Typography variant="h6" sx={{flex: 1}}>{_t('BaseLayout.editMenu')}</Typography>
            <ButtonGroup size="small">
                <Button variant={mode === 'visual' ? 'contained' : 'outlined'} onClick={() => switchMode('visual')}>{_t('MenuEditor.visual')}</Button>
                <Button variant={mode === 'json' ? 'contained' : 'outlined'} onClick={() => switchMode('json')}>JSON</Button>
            </ButtonGroup>
        </Box>

        {saveError && <Alert severity="error" sx={{mb: 2}}>{_t('MenuEditor.saveError')}: {saveError}</Alert>}
        {jsonError && <Alert severity="error" sx={{mb: 2}} onClose={() => setJsonError(null)}>{_t('MenuEditor.jsonError')}: {jsonError}</Alert>}

        {mode === 'json' ?
            <CodeEditor lineNumbers type="json" forceJson={true} identifier="menuEditorJson" asyncRef={codeRef}>
                {jsonValue}
            </CodeEditor> :
            <>
                <Box sx={{display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap', mb: 1}}>
                    <TextField size="small" label={_t('MenuEditor.title')} value={title}
                               onChange={e => setTitle(e.target.value)} sx={{minWidth: 240, flex: 1}}/>
                    <FormControlLabel label={_t('MenuEditor.history')}
                                      control={<Switch checked={history} onChange={e => setHistory(e.target.checked)}/>}/>
                </Box>

                <Tabs value={tab} onChange={(e, v) => setTab(v)} sx={{mb: 1, borderBottom: 1, borderColor: 'divider'}}>
                    {tree.map(r => <Tab key={r.id} sx={{textTransform: 'none'}} label={<Box sx={{display: 'flex', alignItems: 'center', gap: 1}}>
                        {_t(r.id === ROOT_ITEMS ? 'MenuEditor.sectionItems' : 'MenuEditor.sectionGeneric')}
                        <Chip size="small" label={r.children.length}/>
                    </Box>}/>)}
                </Tabs>

                <Typography variant="caption" color="textSecondary" component="div" sx={{mb: 1}}>
                    {_t(root.id === ROOT_ITEMS ? 'MenuEditor.sectionItemsHelp' : 'MenuEditor.sectionGenericHelp')} · {_t('MenuEditor.help')}
                </Typography>

                {root.children.length === 0 && <Box sx={{p: 2, mb: 0.75, textAlign: 'center', border: '2px dashed', borderColor: 'divider', borderRadius: 2, color: 'text.secondary'}}>
                    {_t('MenuEditor.empty')}
                </Box>}

                <NodeList nodes={root.children} defaultsByKey={defaultsByKey} expanded={expanded} drop={drop} armed={armed}
                          actions={actions} typeNames={typeNames} otherSection={otherSection}/>

                <Box onDragOver={e => {
                    if (dragRef.current) {
                        e.preventDefault()
                        if (!drop || drop.id !== root.id) setDrop({id: root.id, position: 'inside'})
                    }
                }}
                     onDragLeave={e => {
                         if (drop && drop.id === root.id && !e.currentTarget.contains(e.relatedTarget)) setDrop(null)
                     }}
                     onDrop={e => actions.drop(e, root.id)}
                     sx={{
                         p: 0.5, borderRadius: 2, border: '2px dashed',
                         borderColor: drop && drop.id === root.id ? 'primary.main' : 'transparent',
                         display: 'flex', justifyContent: 'center'
                     }}>
                    <Button startIcon={<AddIcon/>} variant="outlined" size="small"
                            onClick={e => setAddMenu({anchorEl: e.currentTarget, root: root.id})}>
                        {_t('MenuEditor.add')}
                    </Button>
                </Box>

                <Menu anchorEl={addMenu && addMenu.anchorEl} open={!!addMenu} onClose={() => setAddMenu(null)} sx={popupSx}>
                    {(addMenu && addMenu.root === ROOT_GENERIC ? ['generic', 'type', 'page', 'link', 'group', 'subheader', 'divider'] : KINDS.filter(k => k !== 'form' && k !== 'existing')).map(k =>
                        <MenuItem key={k} onClick={() => {
                            const r = addMenu.root
                            setAddMenu(null)
                            actions.addItem(k, r)
                        }}>
                            <ListItemIcon><KindIcon kind={k} icon={{type: 'build', generic: 'storage', page: 'web', link: 'link', group: 'folder'}[k]}/></ListItemIcon>
                            <ListItemText primary={kindLabel(k)} secondary={_t('MenuEditor.kindHelp.' + k)}/>
                        </MenuItem>)}
                </Menu>

                <datalist id="menu-editor-types">
                    {typeNames.map(t => <option key={t} value={t}/>)}
                </datalist>

                {iconPicker && <IconPicker anchorEl={iconPicker.anchorEl} value={iconPicker.value}
                                           onClose={() => setIconPicker(null)}
                                           onSelect={icon => {
                                               actions.changeItem(iconPicker.id, {icon})
                                               setIconPicker(null)
                                           }}/>}
            </>}
    </Box>
})

export default MenuEditor
