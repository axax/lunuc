import React, {useState, useEffect, useMemo, useRef} from 'react'
import {CircularProgress} from 'ui/admin'
import SearchIcon from '@mui/icons-material/Search'
import styled from '@emotion/styled'
import {client} from '../../middleware/graphql'
import {INDEX_QUERY, tr, splitPath, fuzzyMatch, errorMessage, shortcut} from './util'

/*
 * Quick open (⌘P): files of the current space by fuzzy search (index: fileIndex in api/resolver/files.mjs,
 * git ls-files for repositories). Without input: the recently edited / opened files.
 */

const MAX_RESULTS = 60
const INDEX_CACHE_MS = 60000
// index per space, kept while the page is open
const indexCache = new Map()

const loadIndex = (space) => {
    const cached = indexCache.get(space)
    if (cached && Date.now() - cached.time < INDEX_CACHE_MS) {
        return cached.promise
    }
    const promise = client.query({query: INDEX_QUERY, fetchPolicy: 'no-cache', variables: {space}})
        .then(response => response.data.fileIndex)
    promise.catch(() => indexCache.delete(space))
    indexCache.set(space, {time: Date.now(), promise})
    return promise
}

const StyledBackdrop = styled('div')(() => ({
    position: 'fixed',
    inset: 0,
    zIndex: 1400,
    background: 'rgba(0,0,0,0.35)',
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'flex-start',
    paddingTop: '12vh'
}))

const StyledBox = styled('div')(({theme}) => ({
    width: 'min(40rem, calc(100vw - 2rem))',
    maxHeight: '70vh',
    display: 'flex',
    flexDirection: 'column',
    background: theme.palette.background.paper,
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: '12px',
    boxShadow: theme.shadows[16],
    overflow: 'hidden',
    '& [data-input]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem 1rem',
        borderBottom: `1px solid ${theme.palette.divider}`, color: theme.palette.text.secondary
    },
    '& input': {
        flex: 1, border: 0, outline: 'none', background: 'none', font: 'inherit', fontSize: '1rem',
        color: theme.palette.text.primary
    },
    '& [data-list]': {overflowY: 'auto', padding: '0.25rem 0'},
    '& [data-item]': {
        display: 'flex', alignItems: 'baseline', gap: '0.5rem', padding: '0.375rem 1rem', cursor: 'pointer',
        fontSize: '0.875rem', minWidth: 0
    },
    '& [data-item] > span': {flexShrink: 0},
    '& [data-item] > small': {
        color: theme.palette.text.secondary, fontSize: '0.75rem', overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left', minWidth: 0
    },
    '& [data-item][data-active="true"]': {background: theme.palette.action.selected},
    '& [data-empty]': {padding: '1rem', fontSize: '0.875rem', color: theme.palette.text.secondary, textAlign: 'center'},
    '& [data-hint]': {
        padding: '0.375rem 1rem', fontSize: '0.75rem', color: theme.palette.text.disabled,
        borderTop: `1px solid ${theme.palette.divider}`
    }
}))

const QuickOpen = ({space, spaceName, recent, onOpen, onClose}) => {
    const [query, setQuery] = useState('')
    const [index, setIndex] = useState(null)
    const [error, setError] = useState(null)
    const [active, setActive] = useState(0)
    const listRef = useRef(null)

    useEffect(() => {
        let alive = true
        loadIndex(space).then(data => alive && setIndex(data)).catch(e => alive && setError(errorMessage(e)))
        return () => {
            alive = false
        }
    }, [space])

    const results = useMemo(() => {
        if (!query.trim()) {
            // recently used files of this space first
            return [...new Set(recent.filter(r => r.space === space).map(r => r.path.substring(1)))].slice(0, MAX_RESULTS)
        }
        if (!index) return []
        const scored = []
        for (const p of index.paths) {
            const score = fuzzyMatch(query, p)
            if (score >= 0) scored.push({p, score})
        }
        scored.sort((a, b) => b.score - a.score)
        return scored.slice(0, MAX_RESULTS).map(s => s.p)
    }, [query, index, recent, space])

    useEffect(() => setActive(0), [query])

    useEffect(() => {
        const item = listRef.current && listRef.current.querySelector('[data-active="true"]')
        if (item && item.scrollIntoView) item.scrollIntoView({block: 'nearest'})
    }, [active])

    const open = (p) => {
        if (p) onOpen('/' + p)
    }

    const onKeyDown = (e) => {
        if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive(a => Math.min(a + 1, results.length - 1))
        } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive(a => Math.max(a - 1, 0))
        } else if (e.key === 'Enter') {
            e.preventDefault()
            open(results[active])
        } else if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
        }
    }

    return <StyledBackdrop onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
    }}>
        <StyledBox role="dialog" aria-label={tr('quickOpen')}>
            <div data-input>
                <SearchIcon fontSize="small"/>
                <input autoFocus value={query} placeholder={tr('quickOpenPlaceholder', {space: spaceName})}
                       onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown}
                       role="combobox" aria-expanded="true" aria-autocomplete="list"/>
                {!index && !error && query && <CircularProgress size={16}/>}
            </div>
            <div data-list ref={listRef} role="listbox">
                {error ? <div data-empty>{error}</div> :
                    results.length ? results.map((p, i) => {
                        const {dir, name} = splitPath('/' + p)
                        return <div data-item key={p} role="option" aria-selected={i === active} data-active={i === active}
                                    onMouseMove={() => i !== active && setActive(i)}
                                    onClick={() => open(p)}>
                            <span>{name}</span>
                            <small>{'‎' + (dir.substring(1) || '/')}</small>
                        </div>
                    }) : <div data-empty>{query ? (index ? tr('noMatch') : tr('loadingIndex')) : tr('quickOpenEmpty')}</div>}
            </div>
            <div data-hint>
                {tr('quickOpenHint', {up: shortcut('up'), down: shortcut('down'), enter: shortcut('enter')})}
                {index && index.truncated ? ' · ' + tr('indexTruncated') : ''}
            </div>
        </StyledBox>
    </StyledBackdrop>
}

export default QuickOpen
