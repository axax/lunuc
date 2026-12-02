import React from 'react'
import {IconButton, FolderIcon, InsertDriveFileIcon, LinkIcon, ArrowUpwardIcon, ArrowDownwardIcon} from 'ui/admin'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import CheckBoxIcon from '@mui/icons-material/CheckBox'
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank'
import {formatBytes} from 'client/util/format.mjs'
import {tr, isDir, formatMtime} from './util'
import {StyledBreadcrumb, StyledRow} from './styles'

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

export const SortButton = ({sortKey, sort, onSort, children}) => <button type="button" onClick={() => onSort(sortKey)}>
    {children}
    {sort.key === sortKey && (sort.desc ? <ArrowDownwardIcon/> : <ArrowUpwardIcon/>)}
</button>

/*
 * one row of the tree. entry: list entry with path (e.g. '/client/app.js') and depth (0 = root of the list).
 * expanded: folder is open. gitMark: letter of gitCode (file) or 'dir' (folder with changes)
 * dropTarget: files can be dropped here (folder highlighted), dnd: drag & drop handlers of the container
 */
export const EntryRow = ({entry, selected, checked, expanded, gitMark, dropTarget, dnd, onOpen, onCheck, onMenu}) => {
    const dir = isDir(entry)
    const Icon = entry.type === 'link' && !dir ? LinkIcon : dir ? FolderIcon : InsertDriveFileIcon
    const openMenu = (e) => {
        e.preventDefault()
        e.stopPropagation()
        onMenu(entry, {left: e.clientX + 2, top: e.clientY - 6})
    }
    const CheckIcon = checked ? CheckBoxIcon : CheckBoxOutlineBlankIcon
    return <StyledRow data-selected={selected} data-checked={checked} data-path={entry.path} data-drop={dropTarget ? 'true' : undefined}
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
                      title={entry.mode ? `${entry.name} (${entry.mode})` : entry.name}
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
            </div>
        </div>
        <div data-meta>{dir ? '' : formatBytes(entry.size || 0)}</div>
        <div data-meta>{formatMtime(entry.mtime)}</div>
        <IconButton data-more size="small" aria-label={tr('actions')} onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            e.stopPropagation()
            onMenu(entry, {left: rect.left, top: rect.bottom})
        }}><MoreVertIcon fontSize="small"/></IconButton>
    </StyledRow>
}

export const sortEntries = (entries, sort) => {
    const factor = sort.desc ? -1 : 1
    return entries.slice().sort((a, b) => {
        const dirs = isDir(b) - isDir(a)
        if (dirs) return dirs
        if (sort.key === 'size') return factor * ((a.size || 0) - (b.size || 0))
        if (sort.key === 'mtime') return factor * ((a.mtime || 0) - (b.mtime || 0))
        return factor * a.name.localeCompare(b.name, undefined, {numeric: true, sensitivity: 'base'})
    })
}
