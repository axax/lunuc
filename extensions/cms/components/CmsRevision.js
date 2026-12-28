import {client} from '../../../client/middleware/graphql'
import Util from '../../../client/util/index.mjs'
import React from 'react'
import {
    SimpleSelect,
    SimpleDialog,
    Pagination,
    Stack,
    SimpleTab,
    SimpleTabs,
    Chip,
    Box,
    LinearProgress
} from 'ui/admin'
import Async from '../../../client/components/Async'
import {alpha} from '@mui/material/styles'
import {_t} from '../../../util/i18n.mjs'
import JsonDomIFrame from './JsonDomIFrame'
import {
    REVISION_FIELDS,
    CONTENT_FIELDS,
    parseEntryMeta,
    groupSessions,
    loadStates,
    summarizeChange,
    resolvedDataForState,
    relativeTime,
    uiLang
} from '../util/revisionUtil'

const CodeEditor = (props) => <Async {...props}
                                     load={() => import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor')}/>

// newest entries that are loaded for one page (only the meta data, the content is loaded on demand)
const ENTRY_LIMIT = 1000
// versions that are rendered in the list of the dialog, more when scrolling
const LIST_STEP = 50
// stepping quickly through the versions (key held down) only loads the one where it stops
const LOAD_DELAY = 120

const CODE_TYPES = {template: 'json', dataResolver: 'json', style: 'css', script: 'js', serverScript: 'js'}

const fieldLabel = (field) => _t('CmsRevision.field.' + field)
const fieldLabels = (fields) => fields.map(fieldLabel).join(', ')

const summaryLabels = () => ({
    elementsAdded: (count) => _t('CmsRevision.elementsAdded', {count}),
    elementsRemoved: (count) => _t('CmsRevision.elementsRemoved', {count}),
    textsMoved: _t('CmsRevision.textsMoved'),
    properties: _t('CmsRevision.properties'),
    firstRecorded: (field) => _t('CmsRevision.firstRecorded', {field: fieldLabel(field)}),
    // "Button «eine Stelle»: Link, CSS class changed"
    propertyChanged: (element, props) => {
        const type = element.key ? _t('elements.key.' + element.key, null, element.key) : element.tag
        const name = type + (element.text ? ' «' + element.text + '»' : '')
        return _t('CmsRevision.propertyChanged', {
            element: name,
            props: props.map(prop => _t('CmsRevision.prop.' + prop, null, prop)).join(', ')
        })
    },
    moreElements: (count) => _t('CmsRevision.moreElements', {count})
})

// in the language of the admin ui, like the texts around it
const formatTime = (time, options) => Util.getDateTimeFormat({lang: uiLang(), ...options}).format(new Date(time))

const isSameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()

const NO_TIME = {hour: undefined, minute: undefined, second: undefined}
const timeOnly = (time) => formatTime(time, {
    year: undefined, month: undefined, day: undefined, second: undefined, hour: '2-digit', minute: '2-digit'
})

// day header of the lists: today / yesterday / date
const dayLabel = (time) => {
    const d = new Date(time), now = new Date()
    if (isSameDay(d, now)) return _t('CmsRevision.today')
    if (isSameDay(d, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return _t('CmsRevision.yesterday')
    return formatTime(time, {
        ...NO_TIME, weekday: 'short', day: 'numeric', month: 'long',
        year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric'
    })
}

const dateAndTime = (time) => dayLabel(time) + ', ' + timeOnly(time)

const hasSeveralUsers = (entries) => entries.some(entry => entry.username !== entries[0].username)

const DAY_SX = {fontSize: '0.75rem', fontWeight: 600, color: 'text.secondary', px: 1, pt: 1.5, pb: 0.5}

// one text: "old" -> "new", + "new text", - "removed text"
const TextChange = ({from, to}) => {
    if (from === undefined) return <>+ „{to}“</>
    if (to === undefined) return <>− <Box component="span" sx={{textDecoration: 'line-through', opacity: 0.6}}>„{from}“</Box></>
    return <><Box component="span" sx={{textDecoration: 'line-through', opacity: 0.6}}>„{from}“</Box>{' → '}„{to}“</>
}

// the first detail of a summary, for the list in the sidebar
const SummaryLine = ({summary, reverted}) => {
    if (!summary) return null
    if (summary.texts.length > 0) return <TextChange {...summary.texts[0]}/>
    if (summary.lines.length > 0) return summary.lines[0]
    // style / script: the names of the changed areas say it all
    return summary.fields.length > 0 ? null : _t(reverted ? 'CmsRevision.reverted' : 'CmsRevision.noChange')
}

const MAX_TEXTS = 5

const SummaryDetails = ({summary}) => {
    const [all, setAll] = React.useState(false)
    if (summary.texts.length === 0 && summary.lines.length === 0) {
        return null
    }
    const texts = all ? summary.texts : summary.texts.slice(0, MAX_TEXTS)
    return <Box sx={{fontSize: '0.8125rem', lineHeight: 1.6, mb: 1.5}}>
        {texts.map((text, i) => <Box key={'t' + i} sx={{overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
            <TextChange {...text}/></Box>)}
        {summary.texts.length > texts.length && <Box component="button" type="button" onClick={() => setAll(true)}
             sx={{border: 0, p: 0, bgcolor: 'transparent', font: 'inherit', color: 'primary.main', cursor: 'pointer'}}>
            {_t('CmsRevision.moreTexts', {count: summary.texts.length - texts.length})}</Box>}
        {summary.lines.map((line, i) => <Box key={'l' + i} sx={{color: 'text.secondary'}}>{line}</Box>)}
    </Box>
}

// small switch between a few options
const Segmented = ({value, options, onChange, label}) =>
    <Box role="group" aria-label={label} sx={{
        display: 'inline-flex', flexWrap: 'wrap', gap: '2px', p: '2px', borderRadius: 1, bgcolor: 'action.hover', flexShrink: 0,
        '& button': {
            border: 0, borderRadius: 1, px: 1.25, py: 0.5, font: 'inherit', fontSize: '0.8125rem', cursor: 'pointer',
            color: 'text.secondary', bgcolor: 'transparent'
        },
        '& button[aria-pressed="true"]': {bgcolor: 'background.paper', color: 'text.primary', boxShadow: 1}
    }}>
        {options.map(option => <button key={option.value} type="button" aria-pressed={option.value === value}
                                       onClick={() => onChange(option.value)}>{option.name}</button>)}
    </Box>

// plain elements with the style of the list (no styled component per row), only changed rows render again
const VersionRow = React.memo(({pos, active, time, fields, username, isCurrent, onSelect}) => {
    const ref = React.useRef(null)
    React.useEffect(() => {
        if (active && ref.current) ref.current.scrollIntoView({block: 'nearest'})
    }, [active])
    return <button ref={ref} type="button" className="rev-row" aria-current={active ? 'true' : undefined}
                   onClick={() => onSelect(pos)}>
        <span className="rev-time">{time}</span>
        <span className="rev-text">{fields}{username && <small>{username}</small>}</span>
        {isCurrent && <small>{_t('CmsRevision.isCurrent')}</small>}
    </button>
})

const LIST_SX = {
    '& .rev-row': {
        display: 'flex', alignItems: 'baseline', gap: 1, width: '100%', px: 1, py: 0.75, border: 0, borderRadius: 1,
        bgcolor: 'transparent', color: 'text.primary', font: 'inherit', fontSize: '0.8125rem', textAlign: 'left', cursor: 'pointer'
    },
    '& .rev-row:hover': {bgcolor: 'action.hover'},
    '& .rev-row[aria-current]': {bgcolor: theme => alpha(theme.palette.primary.main, 0.12)},
    '& .rev-time': {fontWeight: 600, fontVariantNumeric: 'tabular-nums', flexShrink: 0},
    '& .rev-text': {flex: 1, minWidth: 0},
    '& .rev-text small': {display: 'block'},
    '& small': {color: 'text.secondary', fontSize: '0.75rem'}
}

// all versions, newest first
const VersionList = React.memo(({versions, position, currentIndex, onSelect}) => {
    const count = versions.length
    const [limit, setLimit] = React.useState(LIST_STEP)
    // the selected version is always part of the list
    const shown = Math.min(count, Math.max(limit, count - position + 5))
    const showUser = React.useMemo(() => hasSeveralUsers(versions), [versions])
    const rows = React.useMemo(() => {
        const result = []
        for (let pos = count - 1; pos >= count - shown; pos--) {
            const version = versions[pos], newer = versions[pos + 1]
            result.push({
                pos,
                day: !newer || !isSameDay(newer.time, version.time) ? dayLabel(version.time) : null,
                time: timeOnly(version.time),
                fields: fieldLabels(version.fields),
                username: showUser ? version.username : null,
                isCurrent: version.index === currentIndex
            })
        }
        return result
    }, [versions, shown, showUser, currentIndex])

    return <Box component="nav" aria-label={_t('CmsRevision.versions')}
                onScroll={(e) => {
                    const el = e.currentTarget
                    if (shown < count && el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
                        setLimit(shown + LIST_STEP)
                    }
                }}
                sx={{
                    width: {xs: '100%', md: '17rem'}, height: {xs: '9rem', md: 'auto'}, flexShrink: 0, overflowY: 'auto', px: 1, pb: 1,
                    borderRight: {md: '1px solid'}, borderBottom: {xs: '1px solid', md: 0}, borderColor: {xs: 'divider', md: 'divider'},
                    ...LIST_SX
                }}>
        {rows.map(({day, ...row}) => <React.Fragment key={row.pos}>
            {day && <Box sx={DAY_SX}>{day}</Box>}
            <VersionRow {...row} active={row.pos === position} onSelect={onSelect}/>
        </React.Fragment>)}
    </Box>
})

// json on one line can't be compared line by line
const formatForDiff = (field, values) => {
    if (CODE_TYPES[field] !== 'json' || values.every(value => !value || value.indexOf('\n') >= 0)) {
        return values.map(value => value || '')
    }
    return values.map(value => {
        try {
            return value ? JSON.stringify(JSON.parse(value), null, 2) : ''
        } catch (e) {
            return value
        }
    })
}

// differences to another version, only mounted (and computed) while the tab is open
const ChangesPanel = ({id, state, base, baseLabel, time, fields, showCode, field, setField}) => {
    const summary = React.useMemo(() => summarizeChange(base, state, summaryLabels(), fields), [base, state])
    const changed = React.useMemo(() => fields.filter(f => (state[f] || '') !== (base[f] || '')), [base, state])
    const active = changed.indexOf(field) >= 0 ? field : changed[0]
    const [before, after] = React.useMemo(() => showCode && active ? formatForDiff(active, [base[active], state[active]]) : [],
        [base, state, active])

    if (changed.length === 0) {
        return <Box sx={{color: 'text.secondary', fontSize: '0.875rem'}}>{_t('CmsRevision.noDifference')}</Box>
    }
    const hasDetails = summary.texts.length > 0 || summary.lines.length > 0
    return <>
        <SummaryDetails key={id} summary={summary}/>
        {!showCode && !hasDetails && <Box sx={{color: 'text.secondary', fontSize: '0.875rem'}}>{_t('CmsRevision.onlyTechnical')}</Box>}
        {showCode && <>
            <Box sx={{mb: 1}}>
                <Segmented value={active} onChange={setField} options={changed.map(f => ({value: f, name: fieldLabel(f)}))}/>
            </Box>
            <CodeEditor key={id + active}
                        identifier={'revision-' + id + active}
                        mergeView={true}
                        mergeValue={after}
                        mergeLabels={[baseLabel, _t('CmsRevision.side.version', {date: dateAndTime(time)})]}
                        style={{border: 0, width: '100%', margin: 0}}
                        lineNumbers type={CODE_TYPES[active]}
                        readOnly={true}>{before}</CodeEditor>
        </>}
    </>
}

const noop = () => {
}
const never = () => new Promise(noop)

// the script of an old version runs in the preview: it must not change or load anything on the server. The requests
// stay open, so the page keeps its initial state instead of failing
const PREVIEW_PROPS = {
    history: {listen: noop, push: noop, replace: noop},
    location: {},
    serverMethod: never,
    clientQuery: never,
    setKeyValue: noop,
    getKeyValue: noop,
    updateResolvedData: noop,
    setUpSubscriptions: noop,
    onFetchMore: noop,
    // the editor has the style as it was written
    ssrStyle: false,
    dynamic: true,
    editMode: false,
    inEditor: false
}

function CmsRevisionDialog(props) {
    const {
        entries, filtered, position, setPosition, cmsPage, canMangeCmsTemplate, allowedFields,
        getCurrentValues, onRestore, onClose, ...rest
    } = props

    const [tab, setTab] = React.useState(0)
    // the preview shows this version or the current page
    const [previewOf, setPreviewOf] = React.useState('version')
    const [compareMode, setCompareMode] = React.useState('previous')
    const [codeField, setCodeField] = React.useState(null)
    const [loaded, setLoaded] = React.useState(null)
    const [error, setError] = React.useState(null)
    const [confirm, setConfirm] = React.useState(false)
    // tab and comparison before "restore", back to it when the restore is cancelled
    const viewBeforeConfirm = React.useRef(null)

    const item = filtered[position]
    const fullIndex = item.index

    const hasLoaded = React.useRef(false)
    React.useEffect(() => {
        let cancelled = false
        setError(null)
        const load = () => loadStates(entries, [fullIndex, fullIndex - 1], cmsPage).then(([state, prev]) => {
            if (!cancelled) {
                hasLoaded.current = true
                setLoaded({fullIndex, state, prev})
            }
        }).catch(e => {
            if (!cancelled) setError(e.message)
        })
        const timer = setTimeout(load, hasLoaded.current ? LOAD_DELAY : 0)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [fullIndex, entries])

    const select = React.useCallback((pos) => {
        setConfirm(false)
        setPosition(pos)
    }, [])

    // arrow keys step through the versions (not while typing or inside the code editor)
    React.useEffect(() => {
        const onKeyDown = (e) => {
            const step = {ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1}[e.key]
            if (!step || e.metaKey || e.ctrlKey || e.altKey) return
            const target = e.target
            if (target && target.closest && target.closest('input,textarea,[contenteditable],.cm-editor,[role=tablist]')) return
            e.preventDefault()
            setConfirm(false)
            setPosition(p => Math.max(0, Math.min(filtered.length - 1, p + step)))
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [filtered.length])

    // while another version is loading the last one stays visible
    const ready = !!loaded && loaded.fullIndex === fullIndex
    const state = loaded && loaded.state

    const current = React.useMemo(() => getCurrentValues(), [loaded])

    const restoreFields = state ? allowedFields.filter(field => state[field] !== undefined && state[field] !== current[field]) : []
    const isCurrent = ready && restoreFields.length === 0

    const startConfirm = () => {
        viewBeforeConfirm.current = {tab, compareMode}
        // what the restore changes
        setTab(1)
        setCompareMode('current')
        setConfirm(true)
    }
    const cancelConfirm = () => {
        setConfirm(false)
        setTab(viewBeforeConfirm.current.tab)
        setCompareMode(viewBeforeConfirm.current.compareMode)
    }

    // the preview is created when it is shown first and stays (hidden) when the tab changes: the iframe loads only once
    const showCurrent = previewOf === 'current' && !isCurrent
    const lastJsonDom = React.useRef(null)
    const jsonDom = React.useMemo(() => {
        if (tab !== 0 || !state) {
            return lastJsonDom.current
        }
        const values = showCurrent ? {...state, ...current} : state
        return lastJsonDom.current = {
            ...PREVIEW_PROPS,
            template: values.template,
            script: values.script,
            style: values.style,
            uniqueStyle: cmsPage.uniqueStyle,
            meta: cmsPage.meta,
            pageExtensions: cmsPage.pageExtensions,
            resolvedData: resolvedDataForState(values, cmsPage),
            parseResolvedData: cmsPage.parseResolvedData,
            resources: cmsPage.resources,
            title: cmsPage.name,
            ...rest
        }
    }, [state, current, tab === 0, showCurrent])

    const showUser = React.useMemo(() => hasSeveralUsers(filtered), [filtered])
    const time = item.time

    const actions = confirm ? [
        {key: 'cancelRestore', label: _t('CmsRevision.cancel')},
        {key: 'confirmRestore', label: _t('CmsRevision.confirmYes'), type: 'secondary', variant: 'contained', autoFocus: true}
    ] : [
        restoreFields.length > 0 && {key: 'restore', label: _t('CmsRevisionDialog.restore'), type: 'secondary', disabled: !ready},
        {key: 'ok', label: _t('CmsRevisionDialog.close'), type: 'primary'}
    ]

    return <SimpleDialog contentSx={{display: 'flex', flexDirection: {xs: 'column', md: 'row'}, p: 0, overflow: 'hidden'}}
                         fullScreen={true}
                         key="revisionDialog"
                         open={true}
                         onClose={(action) => {
                             const key = action && action.key
                             if (key === 'restore') {
                                 startConfirm()
                             } else if (key === 'cancelRestore') {
                                 cancelConfirm()
                             } else if (key === 'confirmRestore') {
                                 const values = {}
                                 restoreFields.forEach(field => values[field] = state[field])
                                 onRestore(values)
                                 onClose()
                             } else {
                                 onClose()
                             }
                         }}
                         actions={actions}
                         title={<Box component="span" sx={{display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5}}>
                             {dateAndTime(time)}
                             {isCurrent && <Chip size="small" color="success" variant="outlined" sx={{m: 0}} label={_t('CmsRevision.isCurrent')}/>}
                             <Box component="span" sx={{fontSize: '0.8125rem', fontWeight: 400, color: 'text.secondary'}}>
                                 {[showUser && item.username, Date.now() - time < 864e5 && relativeTime(time)].filter(Boolean).join(' · ')}
                             </Box>
                         </Box>}>

        {filtered.length > 1 && <VersionList versions={filtered} position={position} currentIndex={entries.length - 1} onSelect={select}/>}

        <Box sx={{flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative'}}>
            {!ready && !error && <LinearProgress sx={{position: 'absolute', top: 0, left: 0, right: 0, height: 2, zIndex: 1}}/>}

            {confirm && <Box role="alert" sx={{
                px: 2, py: 1, fontSize: '0.875rem', bgcolor: theme => alpha(theme.palette.warning.main, 0.1)
            }}>
                <strong>{_t('CmsRevision.confirmTitle', {date: formatTime(time, {second: undefined})})}</strong> {_t('CmsRevision.undoHint')}
            </Box>}

            <Box sx={{display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, px: 2, borderBottom: '1px solid', borderColor: 'divider'}}>
                <SimpleTabs style={{flex: '1 1 auto', borderBottom: 0}} value={tab} onChange={(e, value) => setTab(value)}>
                    <SimpleTab key="tabView" label={_t('CmsRevision.view')}/>
                    <SimpleTab key="tabChanges" label={_t('CmsRevision.changes')}/>
                </SimpleTabs>
                {tab === 0 && !isCurrent && <Segmented value={previewOf} onChange={setPreviewOf} label={_t('CmsRevision.view')} options={[
                    {value: 'version', name: _t('CmsRevision.previewVersion')},
                    {value: 'current', name: _t('CmsRevision.previewCurrent')}]}/>}
                {tab === 1 && !confirm && <Segmented value={compareMode} onChange={setCompareMode} label={_t('CmsRevision.changes')} options={[
                    {value: 'previous', name: _t('CmsRevision.toPrevious')},
                    {value: 'current', name: _t('CmsRevision.toCurrent')}]}/>}
            </Box>

            {error && <Box sx={{color: 'error.main', px: 2, py: 1}}>{_t('CmsRevision.error', {message: error})}</Box>}

            {jsonDom && <Box sx={{flex: 1, minHeight: 0, display: tab === 0 ? 'block' : 'none'}}>
                <JsonDomIFrame title={_t('CmsRevision.view')}
                               style={{border: 0, width: '100%', height: '100%', display: 'block'}}
                               jsonDom={jsonDom}/>
            </Box>}

            {tab === 1 && state && <Box sx={{flex: 1, minHeight: 0, overflow: 'auto', px: 2, py: 1.5}}>
                <ChangesPanel id={loaded.fullIndex + compareMode}
                              state={state}
                              base={compareMode === 'current' ? current : loaded.prev}
                              baseLabel={_t(compareMode === 'current' ? 'CmsRevision.side.current' : 'CmsRevision.side.previous')}
                              time={entries[loaded.fullIndex] ? entries[loaded.fullIndex].time : time}
                              fields={allowedFields}
                              showCode={canMangeCmsTemplate}
                              field={codeField}
                              setField={setCodeField}/>
            </Box>}
        </Box>
    </SimpleDialog>
}

export default function CmsRevision(props) {
    const {historyLimit = 10, cmsPage, canMangeCmsTemplate, getCurrentValues, onRestore, ...rest} = props

    const [entries, setEntries] = React.useState(null)
    const [error, setError] = React.useState(null)
    const [typeFilter, setTypeFilter] = React.useState('all')
    const [page, setPage] = React.useState(1)
    const [dialogPosition, setDialogPosition] = React.useState(null)
    const [summaries, setSummaries] = React.useState({})

    const pageId = cmsPage && cmsPage._id
    const modifiedAt = cmsPage && cmsPage.modifiedAt

    // reload after a save, so the new version shows up. Debounced: while typing the page is saved every
    // ~1.5 s, the list is only reloaded after a pause (the first load right away)
    const loadedFor = React.useRef(null)
    React.useEffect(() => {
        if (!pageId) return
        let cancelled = false
        const load = () => client.query({
            fetchPolicy: 'network-only',
            query: 'query historys($sort:String,$filter:String,$limit:Int){historys(sort:$sort,filter:$filter,limit:$limit){results{_id meta createdBy{username}}}}',
            variables: {sort: '_id desc', limit: ENTRY_LIMIT, filter: `data._id==${pageId}`}
        }).then(res => {
            if (cancelled) return
            const results = (res && res.data && res.data.historys && res.data.historys.results) || []
            setEntries(results.map(parseEntryMeta).reverse())
            setError(null)
        }).catch(e => {
            if (!cancelled) setError(e.message)
        })
        // another page: right away
        const timer = setTimeout(load, loadedFor.current === pageId ? 3000 : 0)
        loadedFor.current = pageId
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [pageId, modifiedAt])

    const allowedFields = canMangeCmsTemplate ? REVISION_FIELDS : CONTENT_FIELDS
    const shownFields = typeFilter === 'all' ? allowedFields : [typeFilter]

    // entries of the selected type, with the position in the complete list (needed to rebuild the state)
    // (an entry only contains fields that really changed)
    const filtered = React.useMemo(() => {
        return (entries || [])
            .map((entry, index) => ({
                ...entry,
                index,
                fields: entry.fields.filter(f => shownFields.indexOf(f) >= 0)
            }))
            .filter(entry => entry.fields.length > 0)
    }, [entries, typeFilter, canMangeCmsTemplate])

    const showUser = React.useMemo(() => hasSeveralUsers(filtered), [filtered])
    const sessions = React.useMemo(() => groupSessions(filtered), [filtered])
    const pageCount = Math.ceil(sessions.length / historyLimit)
    const pageSessions = sessions.slice((page - 1) * historyLimit, page * historyLimit)

    // summary per session: state before the first save compared to the state after the last save
    React.useEffect(() => {
        if (!entries || pageSessions.length === 0) return
        let cancelled = false
        const pairs = pageSessions.map(s => ({
            key: typeFilter + ':' + filtered[s.first].index + '-' + filtered[s.last].index,
            from: filtered[s.first].index - 1,
            to: filtered[s.last].index
        })).filter(p => !summaries[p.key])
        if (pairs.length === 0) return
        const indices = []
        pairs.forEach(p => [p.from, p.to].forEach(i => indices.indexOf(i) < 0 && indices.push(i)))
        loadStates(entries, indices, cmsPage).then(states => {
            if (cancelled) return
            const byIndex = {}
            indices.forEach((index, i) => byIndex[index] = states[i])
            const labels = summaryLabels()
            const next = {}
            pairs.forEach(p => {
                next[p.key] = summarizeChange(byIndex[p.from], byIndex[p.to], labels, shownFields)
            })
            setSummaries(s => ({...s, ...next}))
        }).catch(e => console.warn('revision summary failed', e))
        return () => {
            cancelled = true
        }
    }, [entries, page, filtered])

    if (!cmsPage) {
        return null
    }

    let content
    if (error) {
        content = <p>{_t('CmsRevision.error', {message: error})}</p>
    } else if (!entries) {
        content = <p>{_t('CmsRevision.loading')}</p>
    } else if (sessions.length === 0) {
        content = <p>{_t('CmsRevision.noRevisionEntries')}</p>
    } else {
        content = <>
            <Box sx={{mt: 1}}>
                {pageSessions.map((session, i) => {
                    const first = filtered[session.first], last = filtered[session.last]
                    const key = typeFilter + ':' + first.index + '-' + last.index
                    const summary = summaries[key]
                    const prevSession = pageSessions[i - 1]
                    const newDay = !prevSession || !isSameDay(prevSession.end, session.end)
                    const open = () => setDialogPosition(session.last)
                    const info = [showUser && session.username,
                        session.count > 1 && _t('CmsRevision.savedTimes', {count: session.count})].filter(Boolean).map(text => text + ' ·').join(' ')
                    return <React.Fragment key={key}>
                        {newDay && <Box sx={{...DAY_SX, pt: i === 0 ? 0 : 1.5}}>{dayLabel(session.end)}</Box>}
                        <Box role="button"
                             tabIndex={0}
                             onClick={open}
                             onKeyDown={(e) => e.key === 'Enter' && open()}
                             title={relativeTime(session.end)}
                             sx={{
                                 display: 'grid', gridTemplateColumns: '2.75rem 1fr', columnGap: 1,
                                 px: 1, py: 0.75, borderRadius: 1, cursor: 'pointer', fontSize: '0.8125rem', lineHeight: 1.45,
                                 '&:hover': {bgcolor: 'action.hover'}
                             }}>
                            <Box sx={{fontWeight: 600, fontVariantNumeric: 'tabular-nums'}}>{timeOnly(session.end)}</Box>
                            <Box sx={{minWidth: 0}}>
                                <Box>{fieldLabels(summary && summary.fields.length > 0 ? summary.fields : session.fields)}</Box>
                                <Box sx={{
                                    fontSize: '0.75rem', color: 'text.secondary',
                                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                                }}>
                                    {info && <>{info} </>}
                                    <SummaryLine summary={summary} reverted={session.count > 1}/>
                                </Box>
                            </Box>
                        </Box>
                    </React.Fragment>
                })}
            </Box>
            {pageCount > 1 && <Stack spacing={2} justifyContent="center" alignItems="center">
                <Pagination size="small"
                            page={page}
                            onChange={(e, p) => setPage(p)}
                            count={pageCount}/>
            </Stack>}
        </>
    }

    return <>
        {canMangeCmsTemplate && <SimpleSelect
            fullWidth={true}
            size="small"
            label={_t('CmsRevision.type')}
            value={typeFilter}
            style={{marginBottom: 0, marginTop: 0}}
            onChange={(e) => {
                setPage(1)
                setTypeFilter(e.target.value)
            }}
            items={[{name: _t('CmsRevision.all'), value: 'all'},
                ...REVISION_FIELDS.map(field => ({name: fieldLabel(field), value: field}))]}
        />}
        {content}
        {dialogPosition !== null && filtered[dialogPosition] ?
            <CmsRevisionDialog entries={entries}
                               filtered={filtered}
                               position={dialogPosition}
                               setPosition={setDialogPosition}
                               cmsPage={cmsPage}
                               canMangeCmsTemplate={canMangeCmsTemplate}
                               allowedFields={allowedFields}
                               getCurrentValues={getCurrentValues}
                               onRestore={onRestore}
                               onClose={() => setDialogPosition(null)}
                               {...rest}/> : null}
    </>
}
