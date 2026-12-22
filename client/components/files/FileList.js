import React, {memo, useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {IconButton, CircularProgress, FolderIcon, InsertDriveFileIcon, LinkIcon, ArrowUpwardIcon, ArrowDownwardIcon} from 'ui/admin'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import CheckBoxIcon from '@mui/icons-material/CheckBox'
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank'
import {formatBytes} from 'client/util/format.mjs'
import {tr, isDir, formatMtime} from './util'
import {StyledBreadcrumb, StyledRow, StyledRows, StyledEmpty, StyledRowsHeading} from './styles'

export const Breadcrumb = ({spaceName, dir, onNavigate}) => {
    const parts = dir ? dir.split('/').filter(x => x) : []
    return <StyledBreadcrumb>
        <button type="button" title={spaceName} onClick={() => onNavigate('')}>{spaceName}</button>
        {parts.map((part, i) => [
            <span key={'s' + i}>/</span>,
            <button type="button" key={'b' + i} title={part}
                    onClick={() => onNavigate('/' + parts.slice(0, i + 1).join('/'))}>{part}</button>
        ])}
    </StyledBreadcrumb>
}

export const SortButton = ({sortKey, sort, onSort, children}) => <button type="button" data-col={sortKey} onClick={() => onSort(sortKey)}>
    {children}
    {sort.key === sortKey && (sort.desc ? <ArrowDownwardIcon/> : <ArrowUpwardIcon/>)}
</button>

// id for aria-activedescendant (no spaces allowed)
const rowId = (path) => 'files-row-' + encodeURIComponent(path)

/*
 * one row of the tree. entry: list entry with path (e.g. '/client/app.js') and depth (0 = root of the list).
 * expanded: folder is open. gitMark: letter of gitCode (file) or 'dir' (folder with changes)
 * cursor: row of the keyboard. entry.hint: folder of a file found by the filter (no size and date)
 * dropTarget: files can be dropped here (folder highlighted), dnd: drag & drop handlers of the container
 * memo: the handlers must have a fixed identity (createStableHandlers)
 */
export const EntryRow = memo(({entry, selected, checked, expanded, cursor, gitMark, dropTarget, dnd, onOpen, onCheck, onMenu}) => {
    const dir = isDir(entry)
    const Icon = entry.type === 'link' && !dir ? LinkIcon : dir ? FolderIcon : InsertDriveFileIcon
    const openMenu = (e) => {
        e.preventDefault()
        e.stopPropagation()
        onMenu(entry, {left: e.clientX + 2, top: e.clientY - 6})
    }
    const size = dir || entry.size === undefined ? '' : formatBytes(entry.size || 0), mtime = formatMtime(entry.mtime)
    const CheckIcon = checked ? CheckBoxIcon : CheckBoxOutlineBlankIcon
    return <StyledRow data-selected={selected} data-checked={checked} data-path={entry.path} data-cursor={cursor ? 'true' : undefined}
                      data-hit={entry.hint ? 'true' : undefined} data-drop={dropTarget ? 'true' : undefined}
                      draggable={!!dnd}
                      onDragStart={dnd && ((e) => dnd.start(e, entry))}
                      onDragOver={dnd && ((e) => dnd.over(e, entry))}
                      onDrop={dnd && ((e) => dnd.drop(e, entry))}
                      onDragEnd={dnd && dnd.end}
                      onClick={(e) => {
                          // cmd/ctrl: toggle, shift: range (like the Finder)
                          if (e.metaKey || e.ctrlKey || e.shiftKey) {
                              onCheck(entry, e.shiftKey)
                          } else {
                              onOpen(entry)
                          }
                      }}
                      onContextMenu={openMenu}
                      title={entry.hint ? entry.path : [entry.name, [size, mtime, entry.mode].filter(x => x).join(' · ')].join('\n')}
                      id={rowId(entry.path)} role="treeitem" aria-level={entry.depth + 1} aria-selected={selected}
                      aria-expanded={dir ? !!expanded : undefined}>
        <div data-name style={entry.depth ? {paddingLeft: entry.depth * 1.125 + 'rem'} : undefined}>
            {dir ? <ChevronRightIcon data-chevron data-open={expanded ? 'true' : 'false'}/> : <span data-chevron/>}
            <span data-check role="checkbox" aria-checked={checked} aria-label={tr('select')} onClick={(e) => {
                e.stopPropagation()
                onCheck(entry, e.shiftKey)
            }}>
                <Icon data-dir={dir ? 'true' : undefined}/>
                <CheckIcon data-on={checked ? 'true' : undefined}/>
            </span>
            <div data-text>
                <div>{entry.name}{gitMark && <span data-git={gitMark} title={tr('git.code.' + gitMark)}>{gitMark === 'dir' ? '●' : gitMark}</span>}</div>
                {entry.target && <small data-broken={entry.targetType === 'broken' ? 'true' : undefined}>
                    → {entry.target}{entry.targetType === 'broken' ? ' (' + tr('brokenLink') + ')' : ''}
                </small>}
                {entry.hint && <small>{entry.hint}</small>}
            </div>
        </div>
        {!entry.hint && <div data-meta data-col="size">{size}</div>}
        {!entry.hint && <div data-meta data-col="mtime">{mtime}</div>}
        <IconButton data-more size="small" aria-label={tr('actions')} onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            e.stopPropagation()
            onMenu(entry, {left: rect.left, top: rect.bottom})
        }}><MoreVertIcon fontSize="small"/></IconButton>
    </StyledRow>
})

// rows are added in steps of this size while scrolling, one step more is rendered above and below
const ROW_STEP = 8

// height of a row in rem: fixed, the visible rows are calculated with it. Higher rows for fingers
const readRowHeight = () => window.matchMedia && window.matchMedia('(pointer: coarse)').matches ? 2.25 : 1.75
const isRow = (entry) => !entry.placeholder && !entry.heading

/*
 * the tree: only the visible rows are in the DOM (a folder can have thousands of entries), the space of the
 * others is kept free above and below. Scrolling only renders this component, not the file browser.
 * Keyboard: the tree itself has the focus, the arrow keys move the cursor (path of a row).
 * entries: visible rows of the tree (depth first), {placeholder} = folder is loading, {heading: text}; scrollTarget: path to scroll to as soon as it is in the list
 */
export const TreeList = memo(({entries, file, checked, expanded, gitMarks, dropTarget, dropRoot, selecting, dnd, footer, scrollTarget, onScrolled, onOpen, onCheck, onMenu, onRename, onDelete}) => {
    const ref = useRef(null)
    const [rowHeight] = useState(readRowHeight)
    const rowHeightPx = () => rowHeight * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
    const [cursor, setCursor] = useState(null)
    // position of the cursor, used when its entry is gone (deleted, renamed, filtered)
    const cursorIndexRef = useRef(0)
    const [range, setRange] = useState({start: 0, end: ROW_STEP * 5})

    const updateRange = useCallback(() => {
        const el = ref.current
        // hidden (small screens while a file is open): keep the rows
        if (!el || !el.clientHeight) return
        const height = rowHeightPx()
        const start = Math.max(0, Math.floor(el.scrollTop / height / ROW_STEP) - 1) * ROW_STEP
        const end = (Math.ceil((el.scrollTop + el.clientHeight) / height / ROW_STEP) + 1) * ROW_STEP
        setRange(r => r.start === start && r.end === end ? r : {start, end})
    }, [])

    // a shorter list moves the scroll position
    useLayoutEffect(updateRange, [entries.length, updateRange])

    useEffect(() => {
        if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(updateRange)
            observer.observe(ref.current)
            return () => observer.disconnect()
        }
        window.addEventListener('resize', updateRange)
        return () => window.removeEventListener('resize', updateRange)
    }, [updateRange])

    // the folders leading to the target may still be loading: tried again with the next entries
    useEffect(() => {
        const el = ref.current
        if (!scrollTarget || !el) return
        const index = entries.findIndex(e => e.path === scrollTarget)
        if (index < 0) return
        const height = rowHeightPx(), top = index * height
        // already completely visible: no jump
        if (top < el.scrollTop || top + height > el.scrollTop + el.clientHeight) {
            el.scrollTop = top - (el.clientHeight - height) / 2
            updateRange()
        }
        onScrolled()
    }, [scrollTarget, entries, updateRange, onScrolled])

    // -> {index, found}, found false: no cursor yet or its entry is gone, index is the row to start with
    const findCursor = () => {
        const current = cursor === null ? -1 : entries.findIndex(e => e.path === cursor)
        if (current >= 0) return {index: current, found: true}
        let index = Math.max(0, cursor === null ? entries.findIndex(e => e.path === file) : Math.min(cursorIndexRef.current, entries.length - 1))
        // not on a heading or a loading row
        while (index < entries.length - 1 && !isRow(entries[index])) index++
        while (index > 0 && !isRow(entries[index])) index--
        return {index, found: false}
    }

    const moveCursor = (index, direction) => {
        // headings and loading rows are skipped
        while (entries[index] && !isRow(entries[index])) index += direction
        const el = ref.current
        if (!entries[index] || !el) return
        cursorIndexRef.current = index
        setCursor(entries[index].path)
        const height = rowHeightPx(), top = index * height
        if (top < el.scrollTop) el.scrollTop = top
        else if (top + height > el.scrollTop + el.clientHeight) el.scrollTop = top + height - el.clientHeight
        updateRange()
    }

    const onKeyDown = (e) => {
        // only keys of the tree itself (not of the buttons in the rows)
        if (e.target !== ref.current || e.metaKey || e.ctrlKey || e.altKey || !entries.length) return
        const {index, found} = findCursor(), entry = entries[index]
        if (!isRow(entry)) return
        const folder = isDir(entry), open = folder && expanded.has(entry.path)
        const page = Math.max(1, Math.floor(ref.current.clientHeight / rowHeightPx()) - 1)
        const last = entries.length - 1
        const actions = {
            // the first key only shows the cursor
            ArrowDown: () => moveCursor(found ? index + 1 : index, 1),
            ArrowUp: () => moveCursor(found ? index - 1 : index, -1),
            Home: () => moveCursor(0, 1),
            End: () => moveCursor(last, -1),
            PageDown: () => moveCursor(Math.min(last, index + page), -1),
            PageUp: () => moveCursor(Math.max(0, index - page), 1),
            ArrowRight: () => {
                if (folder && !open) onOpen(entry)
                else if (open && entries[index + 1] && entries[index + 1].parent === entry.path) moveCursor(index + 1, 1)
            },
            ArrowLeft: () => {
                if (open) onOpen(entry)
                else if (!entry.hint) {
                    const parent = entries.findIndex(p => p.path === entry.parent)
                    if (parent >= 0) moveCursor(parent, -1)
                }
            },
            Enter: () => onOpen(entry),
            ' ': () => onCheck(entry, e.shiftKey),
            F2: () => onRename(entry)
        }
        // selected entries are deleted by the panel
        if (!selecting) actions.Delete = actions.Backspace = () => onDelete(entry)
        if (!actions[e.key]) return
        e.preventDefault()
        if (!found && e.key.indexOf('Arrow') !== 0) {
            cursorIndexRef.current = index
            setCursor(entry.path)
        }
        actions[e.key]()
    }

    // a click moves the cursor too, the arrow keys continue from there
    const onRowClick = (e) => {
        const row = e.target.closest && e.target.closest('[data-path]')
        if (!row) return
        const path = row.getAttribute('data-path')
        cursorIndexRef.current = entries.findIndex(entry => entry.path === path)
        setCursor(path)
    }

    const start = Math.min(range.start, entries.length)
    const end = Math.min(range.end, entries.length)
    return <StyledRows ref={ref} style={{'--files-row-height': rowHeight + 'rem'}}
                       tabIndex={0} role="tree" aria-label={tr('git.tabFiles')} aria-multiselectable="true"
                       aria-activedescendant={cursor !== null ? rowId(cursor) : undefined}
                       onKeyDown={onKeyDown} onClick={onRowClick}
                       data-selecting={selecting} data-drop-root={dropRoot ? 'true' : undefined}
                       onScroll={updateRange}
                       onDragOver={(e) => dnd.over(e, null)}
                       onDrop={(e) => dnd.drop(e, null)}
                       onDragLeave={(e) => {
                           if (!e.currentTarget.contains(e.relatedTarget)) dnd.end()
                       }}>
        <div key="before" style={{height: start * rowHeight + 'rem'}}/>
        {entries.slice(start, end).map(entry => entry.heading ?
            <StyledRowsHeading key={entry.path}>{entry.heading}</StyledRowsHeading> : entry.placeholder ?
            <StyledEmpty key={entry.path} style={{
                height: rowHeight + 'rem', boxSizing: 'border-box', textAlign: 'left',
                padding: '0.375rem 0 0 ' + (entry.depth * 1.125 + 2.5) + 'rem'
            }}><CircularProgress size={14}/></StyledEmpty> :
            <EntryRow key={entry.path} entry={entry}
                      selected={file === entry.path}
                      checked={checked.has(entry.path)}
                      expanded={expanded.has(entry.path)}
                      cursor={cursor === entry.path}
                      dropTarget={dropTarget !== null && dropTarget === entry.path && isDir(entry)}
                      dnd={dnd}
                      gitMark={gitMarks.get(entry.path)}
                      onOpen={onOpen} onCheck={onCheck} onMenu={onMenu}/>)}
        <div key="after" style={{height: (entries.length - end) * rowHeight + 'rem'}}/>
        {footer && <StyledEmpty key="footer">{footer}</StyledEmpty>}
    </StyledRows>
})

// one collator: localeCompare with options is much slower
let collator
const compareNames = (a, b) => {
    if (!collator) collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'})
    return collator.compare(a, b)
}
// last order per list of a folder: typing in the filter or opening a folder does not sort again
const sortCache = new WeakMap()

export const sortEntries = (entries, sort) => {
    const cached = sortCache.get(entries)
    if (cached && cached.key === sort.key && cached.desc === sort.desc) return cached.sorted
    const factor = sort.desc ? -1 : 1
    const sorted = entries.slice().sort((a, b) => {
        const dirs = isDir(b) - isDir(a)
        if (dirs) return dirs
        if (sort.key === 'size') return factor * ((a.size || 0) - (b.size || 0))
        if (sort.key === 'mtime') return factor * ((a.mtime || 0) - (b.mtime || 0))
        return factor * compareNames(a.name, b.name)
    })
    sortCache.set(entries, {key: sort.key, desc: sort.desc, sorted})
    return sorted
}
