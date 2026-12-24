import React, {useEffect, useMemo, useRef, useState} from 'react'
import IconButton from '@mui/material/IconButton'
import UnfoldMoreIcon from '@mui/icons-material/UnfoldMore'
import UnfoldLessIcon from '@mui/icons-material/UnfoldLess'
import styled from '@emotion/styled'
import {alpha} from '@mui/material/styles'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import {SimpleMenu, SimpleDialog} from 'ui/admin'
import SidebarSearch from './SidebarSearch'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import DeleteIcon from '@mui/icons-material/Delete'
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward'
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward'
import BuildIcon from '@mui/icons-material/Build'
import {_t} from '../../../util/i18n.mjs'
import {addComponent, removeComponent, isTargetAbove, getParentKey, getCmsComponentSlug} from '../util/jsonDomUtil'
import {ALLOW_DROP, ALLOW_DROP_IN, ALLOW_DROP_FROM} from '../util/jsonDomDragUtil'
import {editElementOfNode, contextMenuOfNode, editKeyViaNode} from '../util/jsonDomHelperRegistry'
import SettingsInputComponentIcon from '@mui/icons-material/SettingsInputComponent'

/*
 * Structure of the page template as tree (Elements tab).
 * - keys are the same paths the canvas uses (_key): the root of the page is "0.0", children "0.0.<i>"
 *   (an array as root is wrapped in {t:'#div'} like JsonDom.getJsonRaw does)
 * - search, expand/collapse all (expanded nodes are remembered per page), marks the element under the mouse in the page,
 *   loops, conditions (crossed out if not in the page at the moment) and cms components
 * - right click / ⋮: the context menu of the element in the page
 * - double click: opens the edit dialog of the element (same as a double click in the page)
 * - click: scrolls to the element in the page and outlines it; a click on an element in the page selects it here
 * - drag & drop: moves the element with the same functions and rules as drag & drop in the canvas
 * Only expanded branches are rendered, the tree is only mounted while its panel is open.
 */

const ROOT_KEY = '0.0'

const baseTag = (t) => {
    if (!t || typeof t !== 'string') return 'div'
    let tag = t
    if (tag.charAt(0) === '#') tag = tag.substring(1)
    if (tag.slice(-1) === '$') tag = tag.slice(0, -1)
    tag = tag.split('.')[0]
    return tag || 'div'
}

const childrenOf = (node) => {
    if (!node || typeof node !== 'object' || node.$for || node.$loop) {
        // loops: the children are a template rendered for every entry, not editable as structure here
        return null
    }
    const c = node.c
    if (Array.isArray(c)) return c
    if (c && typeof c === 'object') return [c]
    return null
}

const textOf = (node) => {
    const raw = typeof node.c === 'string' ? node.c : (typeof node.$c === 'string' ? node.$c : '')
    return raw.replace(/<[^>]*>/g, ' ').replace(/\$\{[^}]*\}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 48)
}

const labelOf = (node) => {
    const tag = baseTag(node.t)
    const p = node.p && typeof node.p === 'object' ? node.p : {}
    const elementKey = node.$inlineEditor && node.$inlineEditor.elementKey
    let name = tag
    // the name of the element in the palette, otherwise of the tag (if there is one)
    for (const k of elementKey ? [elementKey, tag] : [tag]) {
        const translated = _t('elements.key.' + k)
        if (translated && translated !== 'elements.key.' + k) {
            name = translated
            break
        }
    }
    const extra = []
    if (tag === 'Cms') {
        // same as the label in the page: id, otherwise the slug of the component
        const label = typeof p.id === 'string' && p.id ? p.id.replace(/\$\.\w+\{[^}]*\}/g, '') : getCmsComponentSlug(node)
        if (label) extra.push(label)
        else if (typeof p.slug === 'string' && p.slug) extra.push(p.slug)
    } else {
        if (p.id && typeof p.id === 'string') extra.push('#' + p.id)
        const classes = typeof node.t === 'string' && node.t.indexOf('.') > 0 ? node.t.substring(node.t.indexOf('.')) :
            (typeof p.className === 'string' && p.className ? '.' + p.className.trim().split(/\s+/).join('.') : '')
        if (classes) extra.push(classes.slice(0, 40))
        const text = textOf(node)
        if (text) extra.push('“' + text + '”')
    }
    return {name, extra: extra.join(' ')}
}

const canHaveChildren = (node) => !!childrenOf(node) || ALLOW_DROP.indexOf(baseTag(node.t)) >= 0

// the rules of drag & drop in the canvas (jsonDomDragUtil)
const canDropInto = (sourceNode, parentNode) => {
    if (!parentNode || typeof parentNode !== 'object') return false
    const sourceTag = baseTag(sourceNode.t), parentTag = baseTag(parentNode.t)
    if (ALLOW_DROP_IN[sourceTag] && ALLOW_DROP_IN[sourceTag].indexOf(parentTag) < 0) return false
    if (ALLOW_DROP_FROM[parentTag] && ALLOW_DROP_FROM[parentTag].indexOf(sourceTag) < 0) return false
    return true
}

const nodeByKey = (root, key) => {
    if (key === ROOT_KEY) return root
    if (key.indexOf(ROOT_KEY + '.') !== 0) return null
    const parts = key.substring(ROOT_KEY.length + 1).split('.')
    let cur = root
    for (const part of parts) {
        const children = childrenOf(cur)
        if (!children) return null
        cur = children[parseInt(part)]
        if (!cur) return null
    }
    return cur
}

const ancestorsOf = (key) => {
    const list = []
    let k = key
    while (k.length > ROOT_KEY.length) {
        k = getParentKey(k)
        list.push(k)
    }
    return list
}

// calls fn for every node of the tree (not into loops, like the tree itself)
const walk = (node, key, fn) => {
    fn(node, key)
    const children = childrenOf(node)
    if (children) {
        for (let i = 0; i < children.length; i++) {
            const child = children[i]
            if (child && typeof child === 'object') walk(child, key + '.' + i, fn)
        }
    }
}

const isConditional = (node) => !!(node.$if || node.$is || node.$ifexist)
const isLoop = (node) => !!(node.$for || node.$loop)

const searchTextOf = (node) => {
    const {name, extra} = labelOf(node)
    return (name + ' ' + extra + ' ' + (typeof node.t === 'string' ? node.t : '')).toLowerCase()
}

const EMPTY_SET = new Set()
const sameSet = (a, b) => {
    if (a.size !== b.size) return false
    for (const v of a) if (!b.has(v)) return false
    return true
}

// the expanded nodes are remembered per page (local storage of the browser)
const STORAGE_PREFIX = 'lunuc_cms_structure_'
const loadExpanded = (storageKey) => {
    const set = new Set([ROOT_KEY])
    if (storageKey) {
        try {
            const list = JSON.parse(localStorage.getItem(STORAGE_PREFIX + storageKey) || '[]')
            if (Array.isArray(list)) list.forEach(k => typeof k === 'string' && set.add(k))
        } catch (e) {
        }
    }
    return set
}
const saveExpanded = (storageKey, set) => {
    if (storageKey) {
        try {
            localStorage.setItem(STORAGE_PREFIX + storageKey, JSON.stringify([...set].slice(0, 2000)))
        } catch (e) {
        }
    }
}

// $inlineEditor: false - the element is not edited itself (e.g. the Cms inside a custom element)
const isLocked = (node) => !!node && node.$inlineEditor === false

// nearest ancestor that is editable (the element that edits a locked one), null if there is none
const editableAncestorOf = (root, key) => {
    for (const ancestor of ancestorsOf(key)) {
        const node = nodeByKey(root, ancestor)
        if (node && !isLocked(node)) {
            return ancestor
        }
    }
    return null
}

const findDomElement = (key) => {
    try {
        return document.querySelector(`[_key="${key.replace(/"/g, '\\"')}"]:not([_rootkey])`)
    } catch (e) {
        return null
    }
}

const isInViewport = (el) => {
    const rect = el.getBoundingClientRect()
    return rect.bottom > 0 && rect.top < window.innerHeight && (rect.width > 0 || rect.height > 0)
}

// brings the element of a key into view: smooth, and if the smooth scrolling was interrupted
// (another scrolling or a re-render of the page) it jumps there
let revealTimeout = null
const revealElement = (key, always) => {
    clearTimeout(revealTimeout)
    const el = key && findDomElement(key)
    if (!el) {
        return null
    }
    if (always || !isInViewport(el)) {
        el.scrollIntoView({block: 'center', behavior: 'smooth'})
        revealTimeout = setTimeout(() => {
            if (el.isConnected && !isInViewport(el)) {
                el.scrollIntoView({block: 'center'})
            }
        }, 600)
    }
    return el
}

// outline of an element in the page (own element, the editor highlighter is not touched)
// follows the element while the page (or any scroll container) scrolls or resizes;
// the listeners only exist while the outline is visible
let outlineEl = null, outlineTarget = null, outlineTimeout = null, outlineFrame = 0

const positionOutline = () => {
    outlineFrame = 0
    if (!outlineEl || !outlineTarget) return
    if (!outlineTarget.isConnected) {
        hideOutline()
        return
    }
    const rect = outlineTarget.getBoundingClientRect()
    Object.assign(outlineEl.style, {
        left: rect.left + 'px', top: rect.top + 'px',
        width: Math.max(rect.width, 4) + 'px', height: Math.max(rect.height, 4) + 'px'
    })
}
const scheduleOutline = () => {
    if (!outlineFrame) outlineFrame = requestAnimationFrame(positionOutline)
}
const listenOutline = (on) => {
    const m = on ? 'addEventListener' : 'removeEventListener'
    // capture: also scroll events of inner scroll containers (they don't bubble)
    window[m]('scroll', scheduleOutline, {capture: true, passive: true})
    window[m]('resize', scheduleOutline, {passive: true})
}

const showOutline = (key, keep) => {
    clearTimeout(outlineTimeout)
    const el = key && findDomElement(key)
    if (!el) {
        hideOutline()
        return
    }
    if (!outlineEl) {
        outlineEl = document.createElement('div')
        outlineEl.setAttribute('data-cms-structure-outline', '')
        Object.assign(outlineEl.style, {
            position: 'fixed', pointerEvents: 'none', zIndex: 99999, border: '2px solid #1e88e5',
            background: 'rgba(30,136,229,0.08)', borderRadius: '2px', display: 'none'
        })
        document.body.appendChild(outlineEl)
    }
    if (!outlineTarget) listenOutline(true)
    outlineTarget = el
    outlineEl.style.display = 'block'
    positionOutline()
    if (!keep) {
        outlineTimeout = setTimeout(hideOutline, 2000)
    }
}
const hideOutline = () => {
    clearTimeout(outlineTimeout)
    if (outlineTarget) listenOutline(false)
    outlineTarget = null
    if (outlineFrame) {
        cancelAnimationFrame(outlineFrame)
        outlineFrame = 0
    }
    if (outlineEl) outlineEl.style.display = 'none'
}

const StyledTree = styled('div')(({theme}) => ({
    fontSize: '0.875rem',
    userSelect: 'none',
    maxHeight: '60vh',
    // only vertical: long names are cut off in the row
    overflowX: 'hidden',
    overflowY: 'auto',
    '.st-row': {
        display: 'flex',
        alignItems: 'center',
        minHeight: 30,
        paddingRight: 6,
        cursor: 'pointer',
        borderRadius: 3,
        whiteSpace: 'nowrap',
        position: 'relative',
        '&:hover': {background: theme.palette.action.hover}
    },
    '.st-row.st-selected': {background: theme.palette.action.selected},
    // drag & drop: the dragged element is dimmed, the container that receives the element is tinted,
    // the insert position is an indented line (with a dot) or, for "inside", a framed row
    '.st-row.st-dragging': {opacity: 0.4},
    '.st-row.st-drop-parent': {background: alpha(theme.palette.primary.main, 0.12)},
    '.st-row.st-drop-inside': {
        background: alpha(theme.palette.primary.main, 0.25),
        outline: '2px solid ' + theme.palette.primary.main, outlineOffset: -2
    },
    '.st-row.st-drop-before::before, .st-row.st-drop-after::after': {
        content: '""', position: 'absolute', left: 'var(--st-indent)', right: 0, height: 3, borderRadius: 2,
        background: theme.palette.primary.main, zIndex: 1, pointerEvents: 'none',
        boxShadow: '-4px 0 0 2px ' + theme.palette.primary.main
    },
    '.st-row.st-drop-before::before': {top: -2},
    '.st-row.st-drop-after::after': {bottom: -2},
    '.st-more': {
        marginLeft: 'auto', flexShrink: 0, width: 24, height: 24, display: 'inline-flex', alignItems: 'center',
        justifyContent: 'center', borderRadius: 3, visibility: 'hidden', opacity: 0.7,
        '&:hover': {opacity: 1, background: theme.palette.action.selected}
    },
    '.st-more svg': {fontSize: 18},
    '.st-row:hover .st-more, .st-row.st-selected .st-more': {visibility: 'visible'},
    '.st-row.st-match .st-name': {color: theme.palette.primary.main},
    '.st-row.st-match': {background: alpha(theme.palette.warning.main, 0.12)},
    '.st-row.st-page-hover': {boxShadow: 'inset 0 0 0 1px ' + theme.palette.primary.main},
    '.st-row.st-not-rendered .st-name, .st-row.st-not-rendered .st-extra': {opacity: 0.45, textDecoration: 'line-through'},
    '.st-row.st-locked .st-name, .st-row.st-locked .st-extra': {opacity: 0.55},
    '.st-chip': {
        flexShrink: 0, fontSize: '0.6875rem', lineHeight: '16px', padding: '0 5px', marginRight: 5, borderRadius: 3,
        border: '1px solid ' + theme.palette.divider, color: theme.palette.text.secondary, textTransform: 'uppercase'
    },
    '.st-chip.st-chip-loop': {borderColor: theme.palette.info.main, color: theme.palette.info.main},
    '.st-chip.st-chip-if': {borderColor: theme.palette.warning.main, color: theme.palette.warning.main},
    '.st-chip.st-chip-cms': {borderColor: theme.palette.secondary.main, color: theme.palette.secondary.main},
    '.st-toolbar': {
        position: 'sticky', top: 0, zIndex: 2, display: 'flex', alignItems: 'center', gap: 2, padding: '0 0 6px 0',
        background: theme.palette.background.paper
    },
    '.st-count': {fontSize: '0.6875rem', color: theme.palette.text.secondary, whiteSpace: 'nowrap', padding: '0 4px'},
    '.st-toolbar .MuiIconButton-root svg': {fontSize: 18},
    '.st-drop-hint': {
        marginLeft: 'auto', paddingLeft: 8, flexShrink: 0, fontSize: '0.6875rem', fontWeight: 600,
        color: theme.palette.primary.main, pointerEvents: 'none'
    },
    '.st-toggle': {width: 20, height: 20, display: 'inline-flex', flexShrink: 0, opacity: 0.7},
    '.st-toggle svg': {fontSize: 20},
    '.st-name': {fontWeight: 600, marginRight: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis'},
    // shrinks before the name
    '.st-extra': {flexShrink: 1000, color: theme.palette.text.secondary, overflow: 'hidden', textOverflow: 'ellipsis'},
    '.st-hint': {color: theme.palette.text.secondary, padding: 8}
}))

// does a change at key k concern the node (the node itself or a descendant, which is rendered by the node)?
const concerns = (k, nodeKey) => !!k && (k === nodeKey || k.indexOf(nodeKey + '.') === 0)
const keyChanged = (a, b, nodeKey) => a !== b && (concerns(a, nodeKey) || concerns(b, nodeKey))
const NO_DROP = {}
/*
 * Without this every node would render on each change (the state objects are new),
 * with it only the changed nodes and the path to them render: a few nodes instead of the whole tree
 */
const treeNodePropsEqual = (prev, next) => {
    const k = next.nodeKey
    if (prev.node !== next.node || prev.nodeKey !== k || prev.depth !== next.depth || prev.handlers !== next.handlers) {
        return false
    }
    // filter / not rendered elements: changes rarely (search input, template), then all nodes render
    if (prev.view !== next.view) {
        return false
    }
    if (keyChanged(prev.selectedKey, next.selectedKey, k) || keyChanged(prev.hoverKey, next.hoverKey, k)) {
        return false
    }
    const pd = prev.drop || NO_DROP, nd = next.drop || NO_DROP
    if (pd !== nd) {
        if (keyChanged(pd.key, nd.key, k) || keyChanged(pd.parentKey, nd.parentKey, k) || keyChanged(pd.source, nd.source, k) ||
            (pd.pos !== nd.pos && (concerns(pd.key, k) || concerns(nd.key, k)))) {
            return false
        }
    }
    if (prev.expanded !== next.expanded) {
        const changed = next.expanded.changed
        for (let i = 0; i < changed.length; i++) {
            if (concerns(changed[i], k)) {
                return false
            }
        }
    }
    return true
}

const TreeNode = React.memo(function TreeNode({node, nodeKey, depth, expanded, selectedKey, hoverKey, drop, view, handlers, editableParent}) {
    const children = childrenOf(node)
    const filter = view.filter
    // while searching: the paths to the matches are open
    const isOpen = !!children && (filter ? filter.open.has(nodeKey) : expanded.set.has(nodeKey))
    const {name, extra} = labelOf(node)
    const draggable = nodeKey !== ROOT_KEY
    const isDropTarget = !!drop && drop.key === nodeKey
    const dropClass = (isDropTarget ? ' st-drop-' + drop.pos : '') +
        (drop && drop.parentKey === nodeKey && drop.pos !== 'inside' ? ' st-drop-parent' : '') +
        (drop && drop.source === nodeKey ? ' st-dragging' : '') +
        (filter && filter.matches.has(nodeKey) ? ' st-match' : '') +
        (hoverKey === nodeKey ? ' st-page-hover' : '') +
        (view.notRendered.has(nodeKey) ? ' st-not-rendered' : '') +
        (isLocked(node) && editableParent ? ' st-locked' : '')
    const indent = 4 + depth * 16
    return <>
        <div className={'st-row' + (selectedKey === nodeKey ? ' st-selected' : '') + dropClass}
             data-structure-key={nodeKey}
             title={isLocked(node) && editableParent ? _t('CmsStructureTree.editedBy', {name: editableParent}) : undefined}
             style={{paddingLeft: indent, '--st-indent': (indent + 20) + 'px'}}
             draggable={draggable}
             onClick={() => handlers.select(nodeKey)}
             onDoubleClick={() => handlers.edit(nodeKey)}
             onContextMenu={e => handlers.menu(e, nodeKey)}
             onMouseEnter={() => showOutline(nodeKey, true)}
             onMouseLeave={hideOutline}
             onDragStart={e => handlers.dragStart(e, nodeKey)}
             onDragOver={e => handlers.dragOver(e, nodeKey, node)}
             onDrop={e => handlers.drop(e, nodeKey)}
             onDragEnd={handlers.dragEnd}>
            <span className="st-toggle" onClick={e => {
                if (children && !filter) {
                    e.stopPropagation()
                    handlers.toggle(nodeKey)
                }
            }}>{children ? (isOpen ? <ExpandMoreIcon/> : <ChevronRightIcon/>) : null}</span>
            {isLoop(node) && <span className="st-chip st-chip-loop" title={_t('CmsStructureTree.loop')}>loop</span>}
            {isConditional(node) && <span className="st-chip st-chip-if"
                                          title={view.notRendered.has(nodeKey) ? _t('CmsStructureTree.notRendered') : _t('CmsStructureTree.condition')}>if</span>}
            {node.t === 'Cms' && <span className="st-chip st-chip-cms" title={_t('CmsStructureTree.component')}>cms</span>}
            <span className="st-name" title={typeof node.t === 'string' ? node.t : ''}>{name}</span>
            {extra && <span className="st-extra">{extra}</span>}
            {isDropTarget && drop.pos ? <span className="st-drop-hint">{_t('CmsStructureTree.drop.' + drop.pos)}</span> :
                <span className="st-more" title={_t('CmsStructureTree.menu')}
                      onClick={e => handlers.menu(e, nodeKey, true)}><MoreVertIcon/></span>}
        </div>
        {isOpen && children.map((child, i) => child && typeof child === 'object' &&
        (!filter || filter.visible.has(nodeKey + '.' + i)) ?
            <TreeNode key={i} node={child} nodeKey={nodeKey + '.' + i} depth={depth + 1} expanded={expanded}
                      selectedKey={selectedKey} hoverKey={hoverKey} drop={drop} view={view} handlers={handlers}
                      editableParent={isLocked(node) ? editableParent : name}/> : null)}
    </>
}, treeNodePropsEqual)

function CmsStructureTree({template, onTemplateChange, onEditJson, storageKey}) {
    const root = useMemo(() => {
        if (!template || typeof template !== 'string' || template.trim().charAt(0) === '<') {
            return null
        }
        try {
            const json = JSON.parse(template)
            // same shape as JsonDom.getJsonRaw, otherwise the keys would not match the ones in the page
            return Array.isArray(json) ? {t: '#div', c: json} : json
        } catch (e) {
            return null
        }
    }, [template])

    // changed: the keys of the last change (for treeNodePropsEqual)
    const [expanded, setExpanded] = useState(() => ({set: loadExpanded(storageKey), changed: [ROOT_KEY]}))
    const [hoverKey, setHoverKey] = useState(null)
    const hoverKeyRef = useRef(null)
    const [search, setSearch] = useState('')
    const [query, setQuery] = useState('')
    const [notRendered, setNotRendered] = useState(EMPTY_SET)
    const [renderCheck, setRenderCheck] = useState(0)
    const lastRenderCheck = useRef(0)

    // search: debounced, only the matches and the paths to them are shown
    useEffect(() => {
        const t = setTimeout(() => setQuery(search.trim().toLowerCase()), 200)
        return () => clearTimeout(t)
    }, [search])
    const filter = useMemo(() => {
        if (!query || !root || typeof root !== 'object') return null
        const matches = new Set(), visible = new Set(), open = new Set()
        walk(root, ROOT_KEY, (node, key) => {
            if (searchTextOf(node).indexOf(query) >= 0) {
                matches.add(key)
                visible.add(key)
                ancestorsOf(key).forEach(a => {
                    visible.add(a)
                    open.add(a)
                })
            }
        })
        visible.add(ROOT_KEY)
        return {matches, visible, open}
    }, [root, query])

    // conditional elements ($if, $is, $ifexist) that are not in the page at the moment.
    // Only these nodes are looked up, after a template change and when the tree is entered (max. every 2s)
    useEffect(() => {
        if (!root || typeof root !== 'object') return
        const t = setTimeout(() => {
            const set = new Set()
            walk(root, ROOT_KEY, (node, key) => {
                if (key !== ROOT_KEY && isConditional(node) && !findDomElement(key)) set.add(key)
            })
            setNotRendered(prev => sameSet(prev, set) ? prev : set)
        }, 500)
        return () => clearTimeout(t)
    }, [root, renderCheck])

    const view = useMemo(() => ({filter, notRendered}), [filter, notRendered])

    // remember the expanded nodes
    useEffect(() => {
        const t = setTimeout(() => saveExpanded(storageKey, expanded.set), 400)
        return () => clearTimeout(t)
    }, [expanded, storageKey])

    const setAllExpanded = (open) => setExpanded(prev => {
        if (!open) {
            const changed = [...prev.set].filter(k => k !== ROOT_KEY)
            return changed.length ? {set: new Set([ROOT_KEY]), changed} : prev
        }
        const all = []
        walk(root, ROOT_KEY, (node, key) => {
            if (childrenOf(node)) all.push(key)
        })
        const changed = all.filter(k => !prev.set.has(k))
        return changed.length ? {set: new Set([...prev.set, ...all]), changed} : prev
    })
    // one button for both: collapses if a branch below the root is open, otherwise expands
    // (remembered keys that don't exist anymore are ignored)
    const hasOpenBranch = useMemo(() => {
        if (!root || !expanded.set.has(ROOT_KEY)) return false
        for (const key of expanded.set) {
            if (key !== ROOT_KEY && childrenOf(nodeByKey(root, key))) return true
        }
        return false
    }, [root, expanded])
    const [menu, setMenu] = useState(null)
    const [deleteKey, setDeleteKey] = useState(null)
    const [selectedKey, setSelectedKey] = useState(null)
    const [drop, setDrop] = useState(null)
    const dragKey = useRef(null)
    const expandTimer = useRef(null)
    const treeRef = useRef(null)
    const scrollToSelected = useRef(false)

    const expandTo = (key) => setExpanded(prev => {
        const changed = ancestorsOf(key).filter(k => !prev.set.has(k))
        if (changed.length === 0) {
            return prev
        }
        const set = new Set(prev.set)
        changed.forEach(k => set.add(k))
        return {set, changed}
    })

    // a click on an element in the page selects it in the tree (listener only, the click itself is not changed)
    useEffect(() => {
        const onClick = (e) => {
            const target = e.target
            if (!target || !target.closest || (treeRef.current && treeRef.current.contains(target))) {
                return
            }
            const el = target.closest('[_key]:not([_rootkey])')
            const key = el && el.getAttribute('_key')
            if (key && (key === ROOT_KEY || key.indexOf(ROOT_KEY + '.') === 0) && key.indexOf('$loop') < 0) {
                scrollToSelected.current = true
                setSelectedKey(key)
                expandTo(key)
            }
        }
        // the element under the mouse in the page is marked in the tree (state only changes with the element)
        const onOver = (e) => {
            const target = e.target
            if (!target || !target.closest || (treeRef.current && treeRef.current.contains(target))) {
                return
            }
            const el = target.closest('[_key]:not([_rootkey])')
            let key = el && el.getAttribute('_key')
            if (key && ((key !== ROOT_KEY && key.indexOf(ROOT_KEY + '.') !== 0) || key.indexOf('$loop') >= 0)) {
                key = null
            }
            if (hoverKeyRef.current !== key) {
                hoverKeyRef.current = key
                setHoverKey(key)
            }
        }
        document.addEventListener('click', onClick, true)
        document.addEventListener('mouseover', onOver, {passive: true})
        return () => {
            clearTimeout(expandTimer.current)
            document.removeEventListener('click', onClick, true)
            document.removeEventListener('mouseover', onOver, {passive: true})
            hideOutline()
        }
    }, [])

    useEffect(() => {
        if (scrollToSelected.current && selectedKey && treeRef.current) {
            scrollToSelected.current = false
            const row = treeRef.current.querySelector(`[data-structure-key="${selectedKey}"]`)
            if (row) {
                row.scrollIntoView({block: 'nearest'})
            }
        }
    }, [selectedKey, expanded])

    // stable handlers for the memoized nodes (they call the functions of the latest render)
    const latest = useRef({})
    latest.current = {
        select: (key) => {
            setSelectedKey(key)
            if (revealElement(key, true)) {
                // follows the scrolling
                showOutline(key)
            }
        },
        toggle: (key) => setExpanded(prev => {
            const set = new Set(prev.set)
            if (set.has(key)) set.delete(key)
            else set.add(key)
            return {set, changed: [key]}
        }),
        // the context menu of the element in the page (same items, rules and dialogs);
        // for an element that is not in the page (e.g. condition not met) a menu that works on the template
        menu: (e, key, fromButton) => {
            const el = findDomElement(key)
            let items = contextMenuOfNode(el, key)
            if (!items || items.length === 0) {
                items = latest.current.templateMenu(key)
            }
            if (!items || items.length === 0) {
                // no menu: the browser menu stays (right click)
                return
            }
            e.preventDefault()
            e.stopPropagation()
            setSelectedKey(key)
            showOutline(key)
            const rect = fromButton ? e.currentTarget.getBoundingClientRect() : null
            setMenu({key, items, top: rect ? rect.bottom : e.clientY, left: rect ? rect.left : e.clientX})
        },
        edit: (key) => {
            setSelectedKey(key)
            const lockedBy = isLocked(nodeByKey(root, key)) ? editableAncestorOf(root, key) : null
            if (lockedBy) {
                // edited by the parent (e.g. the Cms inside a custom element): the settings of the parent
                if (!editElementOfNode(findDomElement(lockedBy), lockedBy) && !latest.current.editNotRendered(lockedBy)) {
                    showOutline(lockedBy)
                }
                return
            }
            const el = findDomElement(key)
            // same dialog as a double click on the element in the page (element settings, otherwise the json);
            // not in the page: the settings are opened via a rendered parent of the same page
            if (!editElementOfNode(el, key) && !latest.current.editNotRendered(key)) {
                showOutline(key)
            }
        },
        // changes a fresh copy of the template (the parsed json of the tree is not changed)
        changeTemplate: (fn) => {
            let json
            try {
                json = JSON.parse(template)
            } catch (err) {
                return
            }
            if (Array.isArray(json)) {
                json = {t: '#div', c: json}
            }
            if (fn(json) !== false) {
                onTemplateChange(json, true)
            }
        },
        // settings of an element that is not in the page: the helper of the nearest rendered ancestor hosts the dialog
        editNotRendered: (key) => {
            for (const ancestor of ancestorsOf(key)) {
                if (editKeyViaNode(findDomElement(ancestor), key, ancestor)) {
                    return true
                }
            }
            return false
        },
        templateMenu: (key) => {
            if (key === ROOT_KEY) {
                return null
            }
            const node = nodeByKey(root, key)
            const inlineEditor = node && node.$inlineEditor && node.$inlineEditor.constructor === Object ? node.$inlineEditor : null
            const parentKey = getParentKey(key)
            const index = parseInt(key.substring(key.lastIndexOf('.') + 1))
            const parentNode = nodeByKey(root, parentKey)
            const siblings = childrenOf(parentNode) || []
            const change = latest.current.changeTemplate
            const moveTo = (newIndex) => change(json => {
                const node = nodeByKey(json, key)
                if (!node || !removeComponent(key, json)) return false
                addComponent({key: parentKey, json, index: newIndex, component: node})
                setSelectedKey(parentKey + '.' + newIndex)
            })
            const items = []
            const lockedBy = isLocked(node) ? editableAncestorOf(root, key) : null
            if (lockedBy) {
                items.push({
                    name: _t('CmsStructureTree.settingsOf', {name: labelOf(nodeByKey(root, lockedBy)).name}),
                    icon: <SettingsInputComponentIcon/>,
                    onClick: () => latest.current.edit(key)
                })
            }
            // Cms components: settings of the component also without elementKey (older templates)
            // not with $inlineEditor: false (not editable in the page either)
            if (node && node.$inlineEditor !== false &&
                ((inlineEditor && inlineEditor.elementKey) || baseTag(node.t) === 'Cms') &&
                !(inlineEditor && inlineEditor.menu && inlineEditor.menu.edit === false)) {
                items.push({
                    name: (inlineEditor && inlineEditor.menuTitle && inlineEditor.menuTitle.edit) || _t('JsonDomHelper.elementSettings'),
                    icon: <SettingsInputComponentIcon/>,
                    onClick: () => latest.current.editNotRendered(key)
                })
            }
            if (onEditJson) {
                items.push({
                    name: _t('JsonDomHelper.edit.template'), icon: <BuildIcon/>,
                    onClick: () => {
                        let json
                        try {
                            json = JSON.parse(template)
                        } catch (err) {
                            return
                        }
                        onEditJson(key, Array.isArray(json) ? {t: '#div', c: json} : json)
                    }
                })
            }
            items.push({
                name: _t('JsonDomHelper.copy.element'), icon: <ContentCopyIcon/>,
                onClick: () => change(json => {
                    const node = nodeByKey(json, key)
                    if (!node) return false
                    addComponent({key: parentKey, json, index: index + 1, component: node, newKeys: true})
                })
            })
            if (index > 0) {
                items.push({name: _t('JsonDomHelper.move.element.up'), icon: <ArrowUpwardIcon/>, onClick: () => moveTo(index - 1)})
            }
            if (index < siblings.length - 1) {
                items.push({name: _t('JsonDomHelper.move.element.down'), icon: <ArrowDownwardIcon/>, onClick: () => moveTo(index + 1)})
            }
            items.push({name: _t('JsonDomHelper.delete.element'), icon: <DeleteIcon/>, danger: true, onClick: () => setDeleteKey(key)})
            return items
        },
        dragStart: (e, key) => {
            dragKey.current = key
            setDrop({source: key})
            // the page jumps to the dragged element
            if (revealElement(key)) {
                showOutline(key, true)
            }
            e.dataTransfer.effectAllowed = 'move'
            // some browsers only start a drag with data
            e.dataTransfer.setData('text/plain', key)
        },
        dragOver: (e, key, node) => {
            const source = dragKey.current
            if (!source || source === key || key.indexOf(source + '.') === 0) {
                return
            }
            const sourceNode = nodeByKey(root, source)
            const rect = e.currentTarget.getBoundingClientRect()
            const y = (e.clientY - rect.top) / rect.height
            let pos = y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'inside'
            if (key === ROOT_KEY) {
                pos = 'inside'
            }
            if (pos === 'inside' && !canHaveChildren(node)) {
                pos = y < 0.5 ? 'before' : 'after'
            }
            const parent = pos === 'inside' ? node : nodeByKey(root, getParentKey(key))
            if (!sourceNode || !canDropInto(sourceNode, parent)) {
                return
            }
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (!drop || drop.key !== key || drop.pos !== pos) {
                const parentKey = pos === 'inside' ? key : getParentKey(key)
                setDrop({key, pos, parentKey, source})
                // the container that receives the element, in the page (scrolled into view if it is outside)
                const outlineKey = parentKey === ROOT_KEY ? key : parentKey
                revealElement(outlineKey)
                showOutline(outlineKey, true)
                // a closed node opens when the element is held over it
                clearTimeout(expandTimer.current)
                if (pos === 'inside' && childrenOf(node) && !expanded.set.has(key)) {
                    expandTimer.current = setTimeout(() => {
                        if (dragKey.current) expandTo(key + '.0')
                    }, 700)
                }
            }
        },
        drop: (e, key) => {
            e.preventDefault()
            const source = dragKey.current, target = drop
            dragKey.current = null
            clearTimeout(expandTimer.current)
            hideOutline()
            setDrop(null)
            if (!source || !target || target.key !== key) {
                return
            }
            let targetKey, index
            if (target.pos === 'inside') {
                targetKey = key
                index = -1
            } else {
                targetKey = getParentKey(key)
                index = parseInt(key.substring(key.lastIndexOf('.') + 1)) + (target.pos === 'after' ? 1 : 0)
            }
            // a fresh copy of the template: the parsed json of the tree is not changed
            let json
            try {
                json = JSON.parse(template)
            } catch (err) {
                return
            }
            if (Array.isArray(json)) {
                json = {t: '#div', c: json}
            }
            const sourceNode = nodeByKey(json, source)
            if (!sourceNode) {
                return
            }
            if (index < 0) {
                // at the end (a text as only child counts as one child, like addComponent treats it)
                const targetNode = nodeByKey(json, targetKey)
                const children = childrenOf(targetNode)
                index = children ? children.length : (targetNode && typeof targetNode.c === 'string' && targetNode.c ? 1 : 0)
            }
            // same order as JsonDomHelper.moveElementFromTo (the positions of the keys stay valid)
            if (isTargetAbove(source, targetKey + '.' + index)) {
                if (!removeComponent(source, json)) return
                addComponent({key: targetKey, json, index, component: sourceNode})
            } else {
                addComponent({key: targetKey, json, index, component: sourceNode})
                removeComponent(source, json)
            }
            setSelectedKey(null)
            expandTo(targetKey + '.0')
            onTemplateChange(json, true)
        },
        dragEnd: () => {
            dragKey.current = null
            clearTimeout(expandTimer.current)
            hideOutline()
            setDrop(null)
        }
    }
    const handlers = useMemo(() => ({
        select: (...a) => latest.current.select(...a),
        toggle: (...a) => latest.current.toggle(...a),
        menu: (...a) => latest.current.menu(...a),
        edit: (...a) => latest.current.edit(...a),
        dragStart: (...a) => latest.current.dragStart(...a),
        dragOver: (...a) => latest.current.dragOver(...a),
        drop: (...a) => latest.current.drop(...a),
        dragEnd: (...a) => latest.current.dragEnd(...a)
    }), [])

    if (!root || typeof root !== 'object') {
        return <StyledTree><div className="st-hint">{_t('CmsStructureTree.notAvailable')}</div></StyledTree>
    }

    return <StyledTree ref={treeRef} onMouseLeave={hideOutline} onMouseEnter={() => {
        const now = Date.now()
        if (now - lastRenderCheck.current > 2000) {
            lastRenderCheck.current = now
            setRenderCheck(c => c + 1)
        }
    }}>
        <div className="st-toolbar">
            <SidebarSearch value={search} onChange={setSearch} sx={{flex: 1}}
                           placeholder={_t('CmsStructureTree.search')}/>
            {filter && <span className="st-count">{_t('CmsStructureTree.matches', {count: filter.matches.size})}</span>}
            <IconButton size="small" disabled={!!filter}
                        title={_t(hasOpenBranch ? 'CmsStructureTree.collapseAll' : 'CmsStructureTree.expandAll')}
                        onClick={() => setAllExpanded(!hasOpenBranch)}>
                {hasOpenBranch ? <UnfoldLessIcon/> : <UnfoldMoreIcon/>}
            </IconButton>
        </div>
        <TreeNode node={root} nodeKey={ROOT_KEY} depth={0} expanded={expanded} selectedKey={selectedKey}
                  hoverKey={hoverKey} drop={drop} view={view} handlers={handlers}/>
        {deleteKey && <SimpleDialog open={true} maxWidth="xs" fullWidth={true}
                                    title={_t('JsonDomHelper.confirm.deletion')}
                                    actions={[{key: 'cancel', label: _t('core.cancel'), type: 'secondary'},
                                        {key: 'delete', label: _t('core.delete'), type: 'primary'}]}
                                    onClose={e => {
                                        if (e && e.key === 'delete') {
                                            const key = deleteKey
                                            latest.current.changeTemplate(json => removeComponent(key, json) ? undefined : false)
                                            setSelectedKey(null)
                                        }
                                        setDeleteKey(null)
                                    }}>
            {_t('JsonDomHelper.delete.element.question')}
        </SimpleDialog>}
        {menu && <SimpleMenu noButton open={true} items={menu.items}
                             anchorReference="anchorPosition"
                             anchorPosition={{top: menu.top, left: menu.left}}
                             onClose={() => setMenu(null)}/>}
    </StyledTree>
}

// only rendered again when the template changes (the editor container renders often)
export default React.memo(CmsStructureTree, (prev, next) => prev.template === next.template && prev.storageKey === next.storageKey)
