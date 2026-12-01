import {client} from '../../../client/middleware/graphql'
import Util from '../../../client/util/index.mjs'
import React from 'react'
import {
    Typography,
    SimpleSelect,
    SimpleDialog,
    Pagination,
    Stack,
    SimpleTab,
    SimpleTabPanel,
    SimpleTabs,
    Slider,
    Chip,
    Box,
    Button,
    LinearProgress,
    SimpleSwitch
} from 'ui/admin'
import Async from '../../../client/components/Async'
import {alpha} from '@mui/material/styles'
import {_t} from '../../../util/i18n.mjs'
import JsonDomIFrame from './JsonDomIFrame'
import RevisionCalendar from './RevisionCalendar'
import {
    REVISION_FIELDS,
    CONTENT_FIELDS,
    parseEntryMeta,
    groupSessions,
    loadStates,
    summarizeChange,
    resolvedDataForState,
    relativeTime
} from '../util/revisionUtil'

const CodeEditor = (props) => <Async {...props}
                                     load={() => import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor')}/>

// newest entries that are loaded for one page (only the meta data, the content is loaded on demand)
const ENTRY_LIMIT = 1000

const CODE_TYPES = {template: 'json', dataResolver: 'json', style: 'css', script: 'js', serverScript: 'js'}

const fieldLabel = (field) => _t('CmsRevision.field.' + field)

const summaryLabels = () => ({
    elementsAdded: (count) => _t('CmsRevision.elementsAdded', {count}),
    elementsRemoved: (count) => _t('CmsRevision.elementsRemoved', {count}),
    textsMoved: _t('CmsRevision.textsMoved'),
    properties: _t('CmsRevision.properties'),
    fieldChanged: (field) => _t('CmsRevision.fieldChanged', {field: fieldLabel(field)}),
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

const formatTime = (time, options) => Util.getDateTimeFormat(options).format(new Date(time))

const isSameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()

// at most this many labels on the timeline, period changes in between are shown as ticks without label
const MAX_TIMELINE_LABELS = 10
const DAY_MS = 864e5
const NO_TIME = {hour: undefined, minute: undefined, second: undefined}
const TIMELINE_UNITS = {
    year: {
        key: (d) => d.getFullYear(),
        format: {...NO_TIME, year: 'numeric', month: undefined, day: undefined}
    },
    month: {
        key: (d) => d.getFullYear() * 12 + d.getMonth(),
        format: {...NO_TIME, year: '2-digit', month: 'short', day: undefined}
    },
    day: {
        key: (d) => d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate(),
        format: NO_TIME
    }
}

// slider marks: the label granularity depends on the time span, labels keep a minimum distance to each other
const timelineMarks = (entries) => {
    const n = entries.length
    if (n < 2) return []
    const spanDays = (entries[n - 1].time - entries[0].time) / DAY_MS
    const unit = TIMELINE_UNITS[spanDays > 730 ? 'year' : spanDays > 60 ? 'month' : 'day']
    const minGap = n / MAX_TIMELINE_LABELS
    const marks = []
    let lastKey, lastLabelIndex = -Infinity
    for (let i = 0; i < n; i++) {
        const key = unit.key(new Date(entries[i].time))
        if (key === lastKey) continue
        lastKey = key
        if (i - lastLabelIndex >= minGap) {
            marks.push({value: i, label: formatTime(entries[i].time, unit.format)})
            lastLabelIndex = i
        } else {
            marks.push({value: i})
        }
    }
    return marks
}

// "heute 14:05-14:32" / "12.10.2026 14:05-14:32"
const formatSpan = (start, end) => {
    const from = formatTime(start)
    if (start === end) {
        return from
    }
    if (isSameDay(start, end)) {
        return from + '–' + formatTime(end, {year: undefined, month: undefined, day: undefined})
    }
    return from + ' – ' + formatTime(end)
}

// reverted: several saves that end with the state they started with
const TextChanges = ({summary, max = 2, reverted, emptyLabel, onMore}) => {
    if (!summary) {
        return null
    }
    const items = summary.texts.slice(0, max).map((t, i) =>
        <Box key={'t' + i} component="span" sx={{display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
            <Box component="span" sx={{textDecoration: 'line-through', opacity: 0.6}}>„{t.from}“</Box>
            {' → '}„{t.to}“
        </Box>)
    if (summary.texts.length > max) {
        items.push(<Box key="more" component="span" onClick={onMore}
                        sx={{display: 'block', opacity: 0.6, ...(onMore && {cursor: 'pointer', textDecoration: 'underline'})}}>
            {_t('CmsRevision.moreTexts', {count: summary.texts.length - max})}</Box>)
    }
    summary.lines.forEach((line, i) => items.push(<Box key={'l' + i} component="span" sx={{display: 'block'}}>{line}</Box>))
    if (items.length === 0) {
        items.push(<Box key="none" component="span" sx={{display: 'block', opacity: 0.6}}>
            {emptyLabel || _t(reverted ? 'CmsRevision.reverted' : 'CmsRevision.noChange')}</Box>)
    }
    return items
}

const sameSummary = (a, b) => !!a && !!b && JSON.stringify([a.texts, a.lines]) === JSON.stringify([b.texts, b.lines])

// compact list of changes with a small caption: max. 3 texts, the rest on click
const ChangeList = ({label, summary, emptyLabel, children}) => {
    const [all, setAll] = React.useState(false)
    return <Box sx={{flex: '1 1 18rem', minWidth: 0}}>
        <Box sx={{color: 'text.secondary', fontSize: '0.75rem', mb: 0.25}}>{label}</Box>
        {children || <TextChanges summary={summary} max={all ? 1000 : 3} emptyLabel={emptyLabel} onMore={() => setAll(true)}/>}
    </Box>
}

const FieldChips = ({fields, small}) => fields.map(field => <Chip key={field} size="small" label={fieldLabel(field)}
                                                           sx={small ? {height: '1rem', fontSize: '0.625rem', ml: 0.5, '.MuiChip-label': {px: 0.75}} :
                                                               {height: '1.25rem', fontSize: '0.7rem', mr: 0.5}}/>)

// day header of the history list: today / yesterday / date
const dayLabel = (time) => {
    const d = new Date(time), now = new Date()
    if (isSameDay(d, now)) return _t('CmsRevision.today')
    if (isSameDay(d, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return _t('CmsRevision.yesterday')
    return formatTime(time, {
        ...NO_TIME, weekday: 'short', day: 'numeric', month: 'long',
        year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric'
    })
}
const timeOnly = (time) => formatTime(time, {year: undefined, month: undefined, day: undefined, second: undefined})


function CmsRevisionDialog(props) {
    const {
        entries, filtered, position, setPosition, cmsPage, canMangeCmsTemplate, allowedFields, shownFields,
        getCurrentValues, onRestore, onClose, ...rest
    } = props

    const [tab, setTab] = React.useState(0)
    const [compareMode, setCompareMode] = React.useState('previous')
    const [codeField, setCodeField] = React.useState(null)
    const [loaded, setLoaded] = React.useState(null)
    const [error, setError] = React.useState(null)
    const [confirm, setConfirm] = React.useState(false)
    // simple view (default): differences to the current page and a preview; developer view (only with the right
    // to manage templates): timeline, summary against the previous version and the code comparison
    const [advanced, setAdvanced] = React.useState(() => {
        try {
            return !!canMangeCmsTemplate && localStorage.getItem('lunuc_revision_advanced') === '1'
        } catch (e) {
            return false
        }
    })
    const toggleAdvanced = (value) => {
        setAdvanced(value)
        if (!value) setTab(0)
        try {
            localStorage.setItem('lunuc_revision_advanced', value ? '1' : '0')
        } catch (e) {
        }
    }
    // simple view: the preview shows this version or the current page
    const [previewOf, setPreviewOf] = React.useState('version')
    // view before "restore" (tab, comparison, area), back to it when the restore is cancelled
    const viewBeforeConfirm = React.useRef(null)
    // the slider moves freely while dragging, the version is only loaded when it is released
    const [sliderValue, setSliderValue] = React.useState(position)
    React.useEffect(() => setSliderValue(position), [position])

    const item = filtered[position]
    const fullIndex = item.index

    React.useEffect(() => {
        let cancelled = false
        setError(null)
        const indices = [fullIndex, fullIndex - 1]
        loadStates(entries, indices, cmsPage).then(states => {
            if (!cancelled) {
                setLoaded({fullIndex, state: states[0], prev: states[1] || null})
            }
        }).catch(e => {
            if (!cancelled) setError(e.message)
        })
        return () => {
            cancelled = true
        }
    }, [fullIndex, entries])

    // arrow keys step through the versions (not while typing or inside the code editor / slider)
    React.useEffect(() => {
        const onKeyDown = (e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            const target = e.target
            if (target && target.closest && target.closest('input,textarea,[contenteditable],.cm-editor,.MuiSlider-root')) return
            e.preventDefault()
            setConfirm(false)
            setPosition(p => Math.max(0, Math.min(filtered.length - 1, p + (e.key === 'ArrowLeft' ? -1 : 1))))
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [filtered.length])

    const ready = loaded && loaded.fullIndex === fullIndex
    const state = ready ? loaded.state : (loaded ? loaded.state : null)
    const prev = ready ? loaded.prev : null

    const current = React.useMemo(() => getCurrentValues(), [ready, fullIndex])

    const summary = React.useMemo(() => ready && prev ? summarizeChange(prev, state, summaryLabels(), shownFields) : null, [ready, fullIndex])

    const restoreFields = state ? allowedFields.filter(field => state[field] !== undefined && state[field] !== current[field]) : []

    // what restoring changes: from the current state to this version (only the restored areas)
    const restoreSummary = React.useMemo(() => {
        if (!ready || restoreFields.length === 0) return null
        const from = {...state}
        restoreFields.forEach(field => from[field] = current[field])
        return summarizeChange(from, state, summaryLabels(), restoreFields)
    }, [ready, fullIndex, current])

    const startConfirm = () => {
        setConfirm(true)
        if (canMangeCmsTemplate && advanced) {
            viewBeforeConfirm.current = {tab, compareMode, codeField}
            // the code diff against the current state, first restored area
            setTab(1)
            setCompareMode('current')
            setCodeField(restoreFields[0])
        }
    }
    const cancelConfirm = () => {
        setConfirm(false)
        const view = viewBeforeConfirm.current
        if (view) {
            viewBeforeConfirm.current = null
            setTab(view.tab)
            setCompareMode(view.compareMode)
            setCodeField(view.codeField)
        }
    }

    const makeJsonDom = (values) => values ? {
        history: {
            listen: () => {
            },
            push: () => {
            }
        },
        location: {},
        template: values.template,
        script: values.script,
        style: values.style,
        ssrStyle: cmsPage.ssrStyle,
        resolvedData: resolvedDataForState(values, cmsPage),
        parseResolvedData: cmsPage.parseResolvedData,
        resources: cmsPage.resources,
        title: cmsPage.name,
        dynamic: true,
        editMode: false,
        inEditor: false,
        ...rest
    } : null
    const jsonDom = React.useMemo(() => makeJsonDom(state), [state])
    // the current page, only built when it is shown
    const jsonDomCurrent = React.useMemo(() => previewOf === 'current' && state ? makeJsonDom({...state, ...current}) : null, [previewOf, current, state])
    const showCode = canMangeCmsTemplate && advanced

    const compareState = compareMode === 'current' ? current : prev
    const codeFields = state && compareState ? allowedFields.filter(f => state[f] !== compareState[f]) : []
    const activeCodeField = codeFields.indexOf(codeField) >= 0 ? codeField : (codeFields[0] || allowedFields[0])

    const time = item.time
    const marks = React.useMemo(() => timelineMarks(filtered), [filtered])

    const actions = confirm ? [
        {key: 'cancelRestore', label: _t('CmsRevision.cancel')},
        {key: 'confirmRestore', label: _t('CmsRevision.confirmYes'), type: 'secondary', variant: 'contained', autoFocus: true}
    ] : [
        {key: 'restore', label: _t('CmsRevisionDialog.restore'), type: 'secondary', disabled: !ready || restoreFields.length === 0},
        {key: 'ok', label: _t('CmsRevisionDialog.close'), type: 'primary'}
    ]

    // content as column: the preview / code takes the remaining height and scrolls itself (no second scrollbar)
    return <SimpleDialog contentSx={{display: 'flex', flexDirection: 'column'}}
                         fullWidth={true}
                         maxWidth="lg"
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
                         title={_t('CmsRevisionDialog.title', {username: item.username, date: formatTime(time)})}>

        <Box sx={{display: 'flex', alignItems: 'center', gap: 2, mb: 1.5, flexWrap: 'wrap'}}>
            <Box sx={{flex: '1 1 16rem', minWidth: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5}}>
                {showCode && <FieldChips fields={summary ? summary.fields : item.fields}/>}
                <Typography component="span" variant="body2" sx={{color: 'text.secondary', lineHeight: '1.25rem'}}>
                    {relativeTime(time)}
                    {showCode ? ' · ' + _t('CmsRevision.version', {index: position + 1, total: filtered.length}) : ''}
                </Typography>
            </Box>
            <Stack direction="row" spacing={1} alignItems="center">
                {canMangeCmsTemplate && <SimpleSwitch label={_t('CmsRevision.developerView')} size="small"
                                                      checked={advanced}
                                                      onChange={e => toggleAdvanced(e.target.checked)}/>}
                {filtered.length > 1 && <RevisionCalendar entries={filtered} position={position}
                                                          onSelect={(pos) => {
                                                              setConfirm(false)
                                                              setPosition(pos)
                                                          }}/>}
                <Button size="small" variant="outlined" disabled={position === 0}
                        onClick={() => {
                            setConfirm(false)
                            setPosition(position - 1)
                        }}>‹ {_t('CmsRevision.older')}</Button>
                <Button size="small" variant="outlined" disabled={position === filtered.length - 1}
                        onClick={() => {
                            setConfirm(false)
                            setPosition(position + 1)
                        }}>{_t('CmsRevision.newer')} ›</Button>
            </Stack>
        </Box>

        {/* the essential: what is different from the page as it is now (developer view: also to the previous version) */}
        <Box sx={{
            mb: 1, px: 1.5, py: 1, borderRadius: 1, fontSize: '0.8125rem', lineHeight: 1.5, border: '1px solid',
            borderColor: confirm ? 'warning.main' : 'divider', borderLeftWidth: confirm ? 4 : 1,
            bgcolor: theme => confirm ? alpha(theme.palette.warning.main, 0.08) : 'transparent'
        }}>
            {confirm && <Box sx={{fontWeight: 600, mb: 0.5}}>{_t('CmsRevision.confirmTitle', {date: formatTime(time)})}</Box>}
            <Box sx={{display: 'flex', gap: 3, flexWrap: 'wrap'}}>
                {!ready ? <Box sx={{color: 'text.secondary'}}>{_t('CmsRevision.loading')}</Box> :
                    restoreFields.length === 0 ? <Box sx={{color: 'success.main'}}>✓ {_t('CmsRevision.sameAsCurrentPage')}</Box> :
                        <ChangeList key={'c' + fullIndex}
                                    label={showCode && fullIndex > 0 && sameSummary(summary, restoreSummary) ?
                                        _t('CmsRevision.differencesToCurrentAndPrevious') : _t('CmsRevision.differencesToCurrent')}
                                    summary={restoreSummary} emptyLabel={_t('CmsRevision.onlyTechnical')}/>}
                {showCode && ready && !(restoreFields.length > 0 && sameSummary(summary, restoreSummary)) &&
                    <ChangeList key={'p' + fullIndex} label={_t('CmsRevision.changesToPrevious')} summary={summary}>
                        {fullIndex === 0 ? <Box sx={{opacity: 0.6}}>{_t('CmsRevision.oldest')}</Box> : null}
                    </ChangeList>}
            </Box>
            {confirm && <Box sx={{mt: 0.5, color: 'text.secondary', fontSize: '0.75rem'}}>
                {_t('CmsRevision.undoHint')}{showCode ? ' ' + _t('CmsRevision.restoreDiffHint') : ''}
            </Box>}
        </Box>

        {showCode && <>
            {filtered.length > 1 && <Box sx={{px: 2, mb: 1}}>
                <Slider value={sliderValue}
                        min={0}
                        max={filtered.length - 1}
                        step={1}
                        marks={marks}
                        valueLabelDisplay="auto"
                        valueLabelFormat={(value) => filtered[value] ? formatTime(filtered[value].time) + ' · ' + filtered[value].username : ''}
                        onChange={(e, value) => setSliderValue(value)}
                        onChangeCommitted={(e, value) => {
                            setConfirm(false)
                            setPosition(value)
                        }}/>
            </Box>}
            <SimpleTabs style={{width: '100%'}} value={tab} onChange={(e, value) => setTab(value)}>
                <SimpleTab key="tabView" label={_t('CmsRevision.view')}/>
                <SimpleTab key="tabCode" label={_t('CmsRevision.code')}/>
            </SimpleTabs>
        </>}

        {!showCode && <Stack direction="row" spacing={1} sx={{mb: 1}}>
            <Button size="small" variant={previewOf === 'version' ? 'contained' : 'outlined'}
                    onClick={() => setPreviewOf('version')}>{_t('CmsRevision.previewVersion')}</Button>
            <Button size="small" variant={previewOf === 'current' ? 'contained' : 'outlined'}
                    onClick={() => setPreviewOf('current')}>{_t('CmsRevision.previewCurrent')}</Button>
        </Stack>}

        <Box sx={{height: '0.25rem'}}>{(!ready && !error) && <LinearProgress/>}</Box>
        {error && <Typography color="error">{_t('CmsRevision.error', {message: error})}</Typography>}

        <SimpleTabPanel style={{
            border: 'solid 1px rgba(234,234,234)', flex: '1 1 0', minHeight: '20rem', flexDirection: 'column',
            display: (showCode ? tab : 0) === 0 ? 'flex' : 'none'
        }} contentSx={{flex: 1, minHeight: 0, display: 'flex'}}
                        key="tabPanelView" value={showCode ? tab : 0} index={0}>
            {(showCode || previewOf === 'version') ? jsonDom &&
                <JsonDomIFrame key="version" style={{border: 0, width: '100%', height: '100%', display: 'block'}}
                               jsonDom={jsonDom}/> : jsonDomCurrent &&
                <JsonDomIFrame key="current" style={{border: 0, width: '100%', height: '100%', display: 'block'}}
                               jsonDom={jsonDomCurrent}/>}
        </SimpleTabPanel>

        {showCode && <SimpleTabPanel key="tabPanelCode" value={tab} index={1}
                                     style={{flex: '1 1 0', minHeight: '20rem', flexDirection: 'column', display: tab === 1 ? 'flex' : 'none'}}
                                     contentSx={{flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column'}}>
            <Stack direction="row" spacing={2} sx={{mb: 1, mt: 1, flexShrink: 0}}>
                <SimpleSelect label={_t('CmsRevision.area')}
                              value={activeCodeField}
                              style={{marginTop: 0, marginBottom: 0, minWidth: '12rem'}}
                              onChange={(e) => setCodeField(e.target.value)}
                              items={allowedFields.map(f => ({
                                  value: f,
                                  name: fieldLabel(f) + (codeFields.indexOf(f) >= 0 ? ' •' : '')
                              }))}/>
                <SimpleSelect label={_t('CmsRevision.compareWith')}
                              value={compareMode}
                              style={{marginTop: 0, marginBottom: 0, minWidth: '12rem'}}
                              onChange={(e) => setCompareMode(e.target.value)}
                              items={[{value: 'previous', name: _t('CmsRevision.compare.previous')},
                                  {value: 'current', name: _t('CmsRevision.compare.current')}]}/>
            </Stack>
            {state && <Box sx={{flex: 1, minHeight: 0, overflow: 'auto'}}><CodeEditor key={activeCodeField + compareMode + fullIndex}
                                  mergeView={true}
                                  style={{border: 0, width: '100%'}}
                                  mergeValue={(compareState && compareState[activeCodeField]) || ''}
                                  mergeLabels={[_t('CmsRevision.side.version', {date: formatTime(time)}),
                                      _t(compareMode === 'current' ? 'CmsRevision.side.current' : 'CmsRevision.side.previous')]}
                                  lineNumbers type={CODE_TYPES[activeCodeField]}
                                  readOnly={true}>{state[activeCodeField] || ''}</CodeEditor></Box>}
        </SimpleTabPanel>}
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
                    return <React.Fragment key={key}>
                        {newDay && <Box sx={{
                            fontSize: '0.6875rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em',
                            color: 'text.secondary', px: 1, pt: i === 0 ? 0 : 1.25, pb: 0.5
                        }}>{dayLabel(session.end)}</Box>}
                        <Box role="button"
                             tabIndex={0}
                             onClick={open}
                             onKeyDown={(e) => e.key === 'Enter' && open()}
                             title={formatSpan(session.start, session.end)}
                             sx={{
                                 display: 'grid', gridTemplateColumns: '2.75rem 1fr', columnGap: 1,
                                 px: 1, py: 0.75, borderRadius: 1, cursor: 'pointer', fontSize: '0.8125rem', lineHeight: 1.45,
                                 '&:hover': {bgcolor: 'action.hover'}
                             }}>
                            <Box sx={{fontWeight: 600, fontVariantNumeric: 'tabular-nums'}}>{timeOnly(session.end)}</Box>
                            <Box sx={{minWidth: 0}}>
                                <Box sx={{display: 'flex', alignItems: 'center', fontSize: '0.75rem', color: 'text.secondary'}}>
                                    <Box component="span" sx={{overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                                        {session.username}
                                        {session.count > 1 ? ' · ' + _t('CmsRevision.savedTimes', {count: session.count}) : ''}
                                    </Box>
                                    <Box sx={{ml: 'auto', display: 'flex', flexShrink: 0}}>
                                        <FieldChips small fields={summary ? summary.fields : session.fields}/>
                                    </Box>
                                </Box>
                                <Box sx={{mt: 0.25}}>
                                    {first.index === 0 ? <Box component="span" sx={{opacity: 0.6}}>{_t('CmsRevision.oldest')}</Box> :
                                        <TextChanges summary={summary} reverted={session.count > 1}/>}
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
                               shownFields={shownFields}
                               getCurrentValues={getCurrentValues}
                               onRestore={onRestore}
                               onClose={() => setDialogPosition(null)}
                               {...rest}/> : null}
    </>
}
