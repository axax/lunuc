import React, {memo, useState, useMemo, useRef, useEffect} from 'react'
import Popover from '@mui/material/Popover'
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown'
import SearchIcon from '@mui/icons-material/Search'
import AddIcon from '@mui/icons-material/Add'
import CloseIcon from '@mui/icons-material/Close'
import AddProjectDialog from './AddProjectDialog'
import styled from '@emotion/styled'
import {tr} from './util'

/*
 * project / space switcher of the toolbar (like the project menu of IntelliJ): letter icon and name,
 * a list with filter: recently used, projects (FILE_PROJECTS), system spaces (application, config, ...)
 */

// colors of the letter icons, chosen by the name
const COLORS = ['#e06c4c', '#d19a2e', '#3f9f5f', '#3a8fd1', '#8b62d9', '#c7508f', '#2aa3a3', '#7d8c3a', '#c05d5d', '#5b6fd6']
const colorOf = (name) => {
    let hash = 0
    for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0
    return COLORS[Math.abs(hash) % COLORS.length]
}
const initials = (name) => {
    // "next-generation-frontend" -> "NF", "lunuc" -> "L"
    const words = name.replace(/[()]/g, '').split(/[\s_\-.]+/).filter(w => w)
    return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] || '?')[0]).toUpperCase()
}

export const ProjectIcon = ({name, size}) => <span data-project-icon style={{
    background: colorOf(name), width: size, height: size, fontSize: size === '1.25rem' ? '0.625rem' : '0.75rem'
}}>{initials(name)}</span>

// home folder shortened like in IntelliJ (/Users/x/projects/lunuc -> ~/projects/lunuc)
const shortPath = (p) => p ? p.replace(/^\/(Users|home)\/[^/]+/, '~') : ''

const StyledPopover = styled('div')(({theme}) => ({
    width: '24rem',
    maxWidth: 'calc(100vw - 2rem)',
    maxHeight: '70vh',
    display: 'flex',
    flexDirection: 'column',
    '& [data-filter]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.75rem',
        borderBottom: `1px solid ${theme.palette.divider}`, color: theme.palette.text.secondary
    },
    '& [data-filter] input': {flex: 1, border: 0, outline: 'none', background: 'none', font: 'inherit', color: theme.palette.text.primary},
    '& [data-list]': {overflowY: 'auto', padding: '0.25rem 0'},
    '& [data-section]': {
        padding: '0.5rem 0.75rem 0.25rem', fontSize: '0.75rem', fontWeight: 600, color: theme.palette.text.secondary
    },
    '& [data-item]': {
        display: 'flex', alignItems: 'center', gap: '0.625rem', padding: '0.375rem 0.75rem', cursor: 'pointer', minWidth: 0
    },
    '& [data-item][data-active="true"]': {background: theme.palette.action.selected},
    '& [data-item][data-current="true"] [data-name]': {fontWeight: 700},
    '& [data-item] > div': {minWidth: 0, lineHeight: 1.25},
    '& [data-name]': {fontSize: '0.875rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-item] small': {
        display: 'block', fontSize: '0.75rem', color: theme.palette.text.secondary,
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
    },
    '& [data-item] [data-remove]': {
        marginLeft: 'auto', display: 'none', border: 0, background: 'none', cursor: 'pointer', padding: '0.125rem',
        borderRadius: '4px', color: theme.palette.text.secondary
    },
    '& [data-item]:hover [data-remove]': {display: 'inline-flex'},
    '& [data-item] [data-remove]:hover': {background: theme.palette.action.hover, color: theme.palette.error.main},
    '& [data-add]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.625rem 0.75rem', cursor: 'pointer',
        fontSize: '0.875rem', color: theme.palette.primary.main, borderTop: `1px solid ${theme.palette.divider}`
    },
    '& [data-add]:hover': {background: theme.palette.action.hover},
    '& [data-empty]': {padding: '1rem', fontSize: '0.875rem', color: theme.palette.text.secondary, textAlign: 'center'},
    '& [data-project-icon]': {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '6px', color: '#fff',
        fontWeight: 700, flexShrink: 0
    }
}))

const ProjectSwitcher = ({spaces, current, recentSpaces, onSelect, onAdd, onRemove}) => {
    const [anchor, setAnchor] = useState(null)
    const [adding, setAdding] = useState(false)
    const [filter, setFilter] = useState('')
    const [active, setActive] = useState(0)
    const listRef = useRef(null)

    const currentSpace = spaces.find(s => s.value === current)
    const currentName = currentSpace ? currentSpace.name : current

    // sections in the order of the list, every space only once
    const sections = useMemo(() => {
        const f = filter.trim().toLowerCase()
        const matches = (s) => !f || s.name.toLowerCase().indexOf(f) >= 0 || (s.root || '').toLowerCase().indexOf(f) >= 0
        const used = new Set()
        const take = (list) => list.filter(s => {
            if (used.has(s.value) || !matches(s)) return false
            used.add(s.value)
            return true
        })
        const recent = take(recentSpaces.map(v => spaces.find(s => s.value === v)).filter(s => s && s.value !== current).slice(0, 5))
        const projects = take(spaces.filter(s => s.project || s.value === '.'))
        const system = take(spaces.filter(s => !s.project && s.value !== '.'))
        return [
            {key: 'recent', label: tr('projects.recent'), items: recent},
            {key: 'projects', label: tr('projects.projects'), items: projects},
            {key: 'system', label: tr('projects.system'), items: system}
        ].filter(section => section.items.length)
    }, [spaces, recentSpaces, current, filter])
    const flat = sections.reduce((all, section) => all.concat(section.items), [])

    useEffect(() => setActive(0), [filter])
    useEffect(() => {
        const item = listRef.current && listRef.current.querySelector('[data-active="true"]')
        if (item && item.scrollIntoView) item.scrollIntoView({block: 'nearest'})
    }, [active])

    const close = () => {
        setAnchor(null)
        setFilter('')
    }
    const select = (space) => {
        close()
        if (space && space.value !== current) onSelect(space.value)
    }

    return <>
        <button type="button" data-project title={currentSpace ? currentSpace.root : current}
                onClick={(e) => setAnchor(e.currentTarget)}>
            <ProjectIcon name={currentName} size="1.25rem"/>
            <span>{currentName}</span>
            <ArrowDropDownIcon/>
        </button>
        <Popover open={!!anchor} anchorEl={anchor} onClose={close}
                 anchorOrigin={{vertical: 'bottom', horizontal: 'left'}} transformOrigin={{vertical: 'top', horizontal: 'left'}}>
            <StyledPopover>
                <div data-filter>
                    <SearchIcon fontSize="small"/>
                    <input autoFocus value={filter} placeholder={tr('projects.filter')}
                           onChange={(e) => setFilter(e.target.value)}
                           onKeyDown={(e) => {
                               if (e.key === 'ArrowDown') {
                                   e.preventDefault()
                                   setActive(a => Math.min(a + 1, flat.length - 1))
                               } else if (e.key === 'ArrowUp') {
                                   e.preventDefault()
                                   setActive(a => Math.max(a - 1, 0))
                               } else if (e.key === 'Enter') {
                                   e.preventDefault()
                                   select(flat[active])
                               }
                           }}/>
                </div>
                <div data-list ref={listRef} role="listbox">
                    {!flat.length && <div data-empty>{tr('projects.noMatch')}</div>}
                    {sections.map(section => <React.Fragment key={section.key}>
                        <div data-section>{section.label}</div>
                        {section.items.map(space => {
                            const index = flat.indexOf(space)
                            return <div data-item key={space.value} role="option" aria-selected={index === active}
                                        data-active={index === active} data-current={space.value === current}
                                        onMouseMove={() => index !== active && setActive(index)}
                                        onClick={() => select(space)}>
                                <ProjectIcon name={space.name} size="1.75rem"/>
                                <div>
                                    <div data-name>{space.name}{space.value === current ? ' ✓' : ''}</div>
                                    <small>{shortPath(space.root)}</small>
                                </div>
                                {space.removable && onRemove && <button type="button" data-remove title={tr('projects.remove')}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation()
                                                                            onRemove(space)
                                                                        }}><CloseIcon fontSize="small"/></button>}
                            </div>
                        })}
                    </React.Fragment>)}
                </div>
                {onAdd && <div data-add role="button" onClick={() => {
                    close()
                    setAdding(true)
                }}><AddIcon fontSize="small"/>{tr('projects.add')}</div>}
            </StyledPopover>
        </Popover>
        {onAdd && <AddProjectDialog open={adding} onClose={() => setAdding(false)}
                                    onAdded={(root) => {
                                        setAdding(false)
                                        onAdd(root)
                                    }}/>}
    </>
}

export default memo(ProjectSwitcher)
