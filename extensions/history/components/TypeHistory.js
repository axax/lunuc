import React from 'react'
import {client} from '../../../client/middleware/graphql'
import Util from '../../../client/util/index.mjs'
import {Box, Typography, Button, SimpleSelect, LinearProgress} from 'ui/admin'
import Async from '../../../client/components/Async'
import {_t} from '../../../util/i18n.mjs'

const CodeEditor = (props) => <Async {...props}
                                     load={() => import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor')}/>

/*
 * Tab "Änderungen" in the edit dialog of a type.
 *
 * A History entry holds the fields that really changed (meta.keys) with the value BEFORE the save.
 * The value after the save is the value before the next newer entry with the field, or the saved value of the document.
 *
 * A change can be undone: the value is set in the form (not saved), the user saves it like any other change.
 */

// entries (only meta data) loaded per page, the content is loaded on demand
const PAGE_SIZE = 50
// keys of an update that are no real fields
const IGNORE_KEYS = ['_id', '_meta', '_version', 'modifiedAt']
// short single line values are shown inline instead of in a diff
const INLINE_MAX_LENGTH = 160
// up to this number of changed fields they are opened right away
const AUTO_OPEN_MAX = 3
// value the server stores instead of a password
const HIDDEN_VALUE = '********'
const LAYOUT_KEY = 'TypeHistory.layout'

// _id -> data
const dataCache = new Map()

const loadEntryData = async (ids) => {
    const missing = [...new Set(ids.filter(id => id && !dataCache.has(id)))]
    if (missing.length === 0) {
        return
    }
    const res = await client.query({
        fetchPolicy: 'no-cache',
        query: 'query historys($filter:String,$limit:Int){historys(filter:$filter,limit:$limit){results{_id data}}}',
        variables: {filter: `_id=[${missing.join(',')}]`, limit: missing.length}
    })
    const results = (res && res.data && res.data.historys && res.data.historys.results) || []
    results.forEach(r => {
        let data = {}
        try {
            data = JSON.parse(r.data) || {}
        } catch (e) {
        }
        dataCache.set(r._id, data)
    })
    // keep the cache small, a save of a large object can be big
    while (dataCache.size > 200) {
        dataCache.delete(dataCache.keys().next().value)
    }
}

const parseEntry = (entry) => {
    let meta = {}
    try {
        meta = (entry.meta ? JSON.parse(entry.meta) : {}) || {}
    } catch (e) {
    }
    return {
        _id: entry._id,
        action: entry.action,
        username: entry.createdBy ? entry.createdBy.username : '?',
        // written with an access token: "mcp" (AI app like Claude) or "token" (cli, own token)
        via: meta.via,
        token: meta.token,
        fields: (meta.keys || []).filter(k => IGNORE_KEYS.indexOf(k) < 0)
    }
}

// "via Claude" / "via token MacBook" behind the user name
const viaLabel = (entry) => entry.via ? ' · ' + _t(entry.via === 'mcp' ? 'TypeHistory.viaAi' : 'TypeHistory.viaToken', {name: entry.token || '?'}) : ''

const cachedValue = (id, field) => (dataCache.get(id) || {})[field]

/*
 * where the values of a field before and after the save entries[index] come from (entries are sorted newest first):
 * {ids: entries to load, before(), value() -> after the save}
 * getSaved: the saved values of the document (for the value after the newest change)
 */
const fieldSource = (entries, index, field, getSaved) => {
    const entry = entries[index]
    let newerId = null
    for (let i = index - 1; i >= 0; i--) {
        if (entries[i].fields.indexOf(field) >= 0) {
            newerId = entries[i]._id
            break
        }
    }
    return {
        ids: [entry._id, newerId],
        before: () => cachedValue(entry._id, field),
        value: () => newerId ? cachedValue(newerId, field) : (getSaved() || {})[field]
    }
}

const referenceIds = (value) => {
    if (Array.isArray(value)) {
        return value.map(v => v && v._id ? v._id : v)
    }
    return value && value._id ? value._id : value
}

const stripLocalized = (value) => {
    if (value && value.constructor === Object && value._localized) {
        const copy = Object.assign({}, value)
        delete copy._localized
        return copy
    }
    return value
}

/* value of a field as text for the diff: {text, json} */
const valueToText = (value, fieldDef) => {
    if (value === undefined || value === null) {
        return {text: '', json: false}
    }
    if (fieldDef && fieldDef.reference) {
        value = referenceIds(value)
    }
    value = stripLocalized(value)
    if (typeof value === 'string') {
        const trimmed = value.trim()
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
            try {
                return {text: JSON.stringify(JSON.parse(trimmed), null, 2), json: true}
            } catch (e) {
            }
        }
        return {text: value, json: false}
    }
    if (typeof value === 'object') {
        return {text: JSON.stringify(value, null, 2), json: true}
    }
    return {text: String(value), json: false}
}

/* value from the history as value for the form (references are objects with an _id in the form) */
const toFormValue = (value, fieldDef) => {
    if (value === undefined) {
        return null
    }
    if (fieldDef && fieldDef.reference && value) {
        return (Array.isArray(value) ? value : [value]).map(v => v && v.constructor === Object ? v : {_id: v})
    }
    return value
}

const canRestoreField = (fieldDef, value) => value !== HIDDEN_VALUE && !(fieldDef && (fieldDef.readOnly || fieldDef.hash))

const formatEntryTime = (id) => Util.formattedDateFromObjectId(id)

const entryDate = (id) => new Date(Util.dateFromObjectId(id, new Date()))
const dayKey = (date) => date.getFullYear() + '-' + date.getMonth() + '-' + date.getDate()
const timeFormat = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit'})
const dayFormat = new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric'})

const dayLabel = (date) => {
    const today = new Date()
    if (dayKey(date) === dayKey(today)) {
        return _t('TypeHistory.today')
    }
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
    if (dayKey(date) === dayKey(yesterday)) {
        return _t('TypeHistory.yesterday')
    }
    return dayFormat.format(date)
}

// up to this number of field names are listed in an entry of the list
const LIST_MAX_FIELDS = 3

/*
 * list of the saves, grouped by day. memo: only rendered again when the entries or the selection change
 * (not when a field is opened or a diff is loaded). Arrow up/down select the next/previous save.
 */
const EntryList = React.memo(({entries, total, selected, onSelect, fieldLabel, loadingMore, onLoadMore}) => {
    const listRef = React.useRef()

    // date, day group and field names are computed once per list
    const rows = React.useMemo(() => {
        let lastDay = null
        return entries.map((e, i) => {
            const date = entryDate(e._id)
            const key = dayKey(date)
            const day = key !== lastDay ? dayLabel(date) : null
            lastDay = key
            const names = e.fields.slice(0, LIST_MAX_FIELDS).map(fieldLabel).join(', ')
            return {
                e, i, day, time: timeFormat.format(date),
                fields: names + (e.fields.length > LIST_MAX_FIELDS ? ' +' + (e.fields.length - LIST_MAX_FIELDS) : '')
            }
        })
    }, [entries, fieldLabel])

    const onKeyDown = (event) => {
        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
        const next = selected + step
        if (step && next >= 0 && next < entries.length) {
            event.preventDefault()
            onSelect(next)
            const el = listRef.current && listRef.current.querySelector('[data-index="' + next + '"]')
            if (el) {
                el.scrollIntoView({block: 'nearest'})
            }
        }
    }

    return <Box ref={listRef} tabIndex={0} onKeyDown={onKeyDown} className="type-history-list" sx={{
        width: '15rem', flexShrink: 0, maxHeight: '65vh', overflow: 'auto', outline: 'none',
        borderRight: '1px solid', borderColor: 'divider', pr: 1
    }}>
        <Typography variant="caption" sx={{display: 'block', opacity: 0.6}}>
            {_t('TypeHistory.count', {count: total})}
        </Typography>
        {rows.map(({e, i, day, time, fields}) => <React.Fragment key={e._id}>
            {day && <Typography variant="overline" sx={{
                display: 'block', position: 'sticky', top: 0, zIndex: 1, bgcolor: 'background.paper',
                lineHeight: 1.6, pt: 1, pb: 0.25, opacity: 0.75
            }}>{day}</Typography>}
            <Box data-index={i} onClick={() => onSelect(i)} title={formatEntryTime(e._id)} sx={{
                py: 0.75, pl: 1.25, pr: 1, mb: 0.25, borderRadius: 1, cursor: 'pointer',
                borderLeft: '3px solid', borderLeftColor: i === selected ? 'primary.main' : 'transparent',
                bgcolor: i === selected ? 'action.selected' : 'transparent',
                '&:hover': {bgcolor: i === selected ? 'action.selected' : 'action.hover'}
            }}>
                <Box sx={{display: 'flex', alignItems: 'baseline', gap: 0.75, minWidth: 0}}>
                    <Typography variant="body2" sx={{fontWeight: 600, fontVariantNumeric: 'tabular-nums'}}>{time}</Typography>
                    <Typography variant="caption" noWrap sx={{opacity: 0.65}}>{e.username}</Typography>
                    {e.via === 'mcp' && <Typography variant="caption" noWrap title={viaLabel(e).substring(3)}
                                                     sx={{px: 0.5, borderRadius: 0.5, bgcolor: 'secondary.main', color: 'secondary.contrastText', lineHeight: 1.4}}>
                        {_t('TypeHistory.aiBadge')}</Typography>}
                </Box>
                {fields && <Typography variant="caption" noWrap component="div" sx={{opacity: 0.85}}>{fields}</Typography>}
            </Box>
        </React.Fragment>)}
        {entries.length < total &&
        <Button size="small" disabled={loadingMore} onClick={onLoadMore} sx={{mt: 1}}>
            {_t('TypeHistory.loadMore')}
        </Button>}
    </Box>
})

const isShort = (text) => text.length <= INLINE_MAX_LENGTH && text.indexOf('\n') < 0

const editorStyle = {border: '1px solid', borderColor: 'divider', maxHeight: '55vh', overflow: 'auto'}

const DiffContent = ({id, before, after, labels, layout}) => {
    if (before.text === after.text) {
        return <Typography variant="body2" sx={{opacity: 0.6}}>{_t('TypeHistory.unchanged')}</Typography>
    }
    if (isShort(before.text) && isShort(after.text)) {
        return <Box sx={{fontFamily: 'monospace', fontSize: '0.85rem', wordBreak: 'break-word'}}>
            <Box component="span" sx={{bgcolor: 'rgba(220,0,0,0.15)', textDecoration: 'line-through', px: 0.5}}>
                {before.text || <i>{_t('TypeHistory.empty')}</i>}</Box>
            {' → '}
            <Box component="span" sx={{bgcolor: 'rgba(0,160,0,0.18)', px: 0.5}}>
                {after.text || <i>{_t('TypeHistory.empty')}</i>}</Box>
        </Box>
    }
    const editorId = id + '|' + layout + '|' + labels.join('|')
    return <Box sx={editorStyle}>
        <CodeEditor key={editorId}
                    identifier={editorId}
                    mergeView={true}
                    mergeUnified={layout === 'unified'}
                    mergeLabels={labels}
                    readOnly={true}
                    lineNumbers
                    lineWrapping
                    height="auto"
                    type={before.json || after.json ? 'json' : undefined}
                    mergeValue={after.text}>{before.text}</CodeEditor>
    </Box>
}

/*
 * one changed field of an entry. Collapsed nothing is loaded or rendered,
 * the data of the entry (and of the entry with the value before) is only loaded when it is opened
 */
const FieldRow = ({entries, index, field, label, fieldDef, compareMode, getCurrent, getSaved, open, onToggle, onRestore, layout, revision}) => {
    const entry = entries[index]
    const source = fieldSource(entries, index, field, getSaved)
    const loadKey = source.ids.join('|')
    const [loaded, setLoaded] = React.useState(null)
    const [error, setError] = React.useState(null)

    React.useEffect(() => {
        if (!open) {
            return
        }
        let cancelled = false
        setError(null)
        loadEntryData(source.ids).then(() => {
            if (!cancelled) {
                setLoaded(loadKey)
            }
        }).catch(e => !cancelled && setError(e.message))
        return () => {
            cancelled = true
        }
    }, [open, loadKey])

    let content = null, restore = null
    if (open) {
        if (error) {
            content = <Typography color="error" variant="body2">{_t('TypeHistory.error')}: {error}</Typography>
        } else if (loaded !== loadKey) {
            content = <LinearProgress/>
        } else {
            const rawValue = source.value()
            const value = valueToText(rawValue, fieldDef)
            let before, after, labels
            if (compareMode === 'current') {
                before = value
                after = valueToText((getCurrent() || {})[field], fieldDef)
                labels = [_t('TypeHistory.thisVersion'), _t('TypeHistory.currentVersion')]
                if (before.text !== after.text && canRestoreField(fieldDef, rawValue)) {
                    restore = {label: 'TypeHistory.restoreVersion', value: rawValue}
                }
            } else {
                after = value
                labels = [_t('TypeHistory.before'), _t('TypeHistory.after')]
                const rawBefore = source.before()
                before = valueToText(rawBefore, fieldDef)
                if (before.text !== after.text && canRestoreField(fieldDef, rawBefore)) {
                    restore = {label: 'TypeHistory.undo', value: rawBefore}
                }
            }
            content = <DiffContent id={entry._id + field + revision} before={before} after={after}
                                   labels={labels} layout={layout}/>
        }
    }

    return <Box sx={{mb: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1}}>
        <Box sx={{display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 0.5, minHeight: '2.5rem'}}>
            <Box onClick={() => onToggle(field)}
                 sx={{
                     display: 'flex', alignItems: 'center', gap: 1, flex: 1, cursor: 'pointer', userSelect: 'none',
                     alignSelf: 'stretch'
                 }}>
                <Box component="span" sx={{
                    display: 'inline-block', width: '1rem', transition: 'transform 0.15s',
                    transform: open ? 'rotate(90deg)' : 'none'
                }}>▸</Box>
                <Typography variant="subtitle2">
                    {label}{label !== field &&
                <Box component="span" sx={{opacity: 0.5, fontWeight: 'normal'}}> ({field})</Box>}
                </Typography>
            </Box>
            {restore && <Button size="small" onClick={() => onRestore({[field]: restore.value})}>
                ↶ {_t(restore.label)}</Button>}
        </Box>
        {open && <Box sx={{px: 1.5, pb: 1.5}}>{content}</Box>}
    </Box>
}

const readLayout = () => {
    try {
        return localStorage.getItem(LAYOUT_KEY) || 'unified'
    } catch (e) {
        return 'unified'
    }
}

export default function TypeHistory({_id, fieldDefs, getCurrent, getSaved, setValues}) {
    const [entries, setEntries] = React.useState(null)
    const [total, setTotal] = React.useState(0)
    const [error, setError] = React.useState(null)
    const [selected, setSelected] = React.useState(0)
    const [compareMode, setCompareMode] = React.useState('previous')
    const [layout, setLayout] = React.useState(readLayout)
    // explicitly opened/closed fields, they stay so when another entry is selected
    const [openFields, setOpenFields] = React.useState({})
    const [loadingMore, setLoadingMore] = React.useState(false)
    // fields set in the form by an undo, increased on every undo (the diffs to the current state change)
    const [restored, setRestored] = React.useState(null)
    const [restoring, setRestoring] = React.useState(false)

    const fieldDef = React.useCallback((field) => fieldDefs && fieldDefs[field], [fieldDefs])
    const fieldLabel = React.useCallback((field) => {
        const def = fieldDefs && fieldDefs[field]
        return def && def.label ? def.label : field
    }, [fieldDefs])

    const loadEntries = React.useCallback(async (offset) => {
        const res = await client.query({
            fetchPolicy: 'no-cache',
            query: 'query historys($sort:String,$filter:String,$limit:Int,$offset:Int){historys(sort:$sort,filter:$filter,limit:$limit,offset:$offset){total results{_id action meta createdBy{username}}}}',
            variables: {sort: '_id desc', limit: PAGE_SIZE, offset, filter: `data._id==${_id}`}
        })
        const historys = res && res.data && res.data.historys
        return {
            total: historys ? historys.total : 0,
            results: ((historys && historys.results) || []).filter(e => e.action !== 'delete').map(parseEntry)
        }
    }, [_id])

    React.useEffect(() => {
        let cancelled = false
        setError(null)
        loadEntries(0).then(({results, total}) => {
            if (!cancelled) {
                setEntries(results)
                setTotal(total)
                setSelected(0)
            }
        }).catch(e => !cancelled && setError(e.message))
        return () => {
            cancelled = true
        }
    }, [loadEntries])

    // stable for the memoized list (changes only with the entries)
    const loadMore = React.useCallback(() => {
        setLoadingMore(true)
        loadEntries(entries.length).then(({results}) => {
            setEntries(entries.concat(results))
            setLoadingMore(false)
        }).catch(e => {
            setError(e.message)
            setLoadingMore(false)
        })
    }, [entries, loadEntries])

    if (error) {
        return <Typography color="error">{_t('TypeHistory.error')}: {error}</Typography>
    }
    if (!entries) {
        return <LinearProgress/>
    }
    if (entries.length === 0) {
        return <Typography sx={{opacity: 0.7}}>{_t('TypeHistory.noEntries')}</Typography>
    }

    const entry = entries[selected]
    const autoOpen = entry.fields.length <= AUTO_OPEN_MAX
    const isOpen = (field) => openFields[field] !== undefined ? openFields[field] : autoOpen
    const allOpen = entry.fields.length > 0 && entry.fields.every(isOpen)
    const toggleField = (field) => setOpenFields(open => Object.assign({}, open, {[field]: !isOpen(field)}))

    const restore = (values) => {
        const changes = {}
        Object.keys(values).forEach(field => changes[field] = toFormValue(values[field], fieldDef(field)))
        if (!setValues) {
            return
        }
        if (Object.keys(changes).length > 0) {
            setValues(changes)
        }
        setRestored(prev => ({fields: Object.keys(changes), revision: ((prev && prev.revision) || 0) + 1}))
    }

    // undo all fields of the selected save (or restore all of them in "compare with current state")
    const restoreEntry = () => {
        const sources = entry.fields.map(field => ({field, source: fieldSource(entries, selected, field, getSaved)}))
        setRestoring(true)
        loadEntryData([].concat(...sources.map(s => s.source.ids))).then(() => {
            const values = {}
            const current = getCurrent() || {}
            sources.forEach(({field, source}) => {
                const value = compareMode === 'current' ? source.value() : source.before()
                if (canRestoreField(fieldDef(field), value) &&
                    valueToText(value, fieldDef(field)).text !== valueToText(current[field], fieldDef(field)).text) {
                    values[field] = value
                }
            })
            setRestoring(false)
            restore(values)
        }).catch(e => {
            setRestoring(false)
            setError(e.message)
        })
    }

    const revision = restored ? restored.revision : 0
    const diffs = entry.fields.length === 0 ?
        <Typography sx={{opacity: 0.7}}>{_t('TypeHistory.noFields')}</Typography> :
        entry.fields.map(field => <FieldRow key={field} entries={entries} index={selected} field={field}
                                            label={fieldLabel(field)} fieldDef={fieldDef(field)}
                                            compareMode={compareMode} getCurrent={getCurrent} getSaved={getSaved}
                                            open={isOpen(field)} onToggle={toggleField}
                                            onRestore={restore} layout={layout}
                                            revision={compareMode === 'current' ? revision : 0}/>)

    // container query: in a narrow dialog the list is shown above the changes
    return <Box sx={{containerType: 'inline-size'}}><Box sx={{
        display: 'flex', gap: 3, alignItems: 'flex-start',
        '@container (max-width: 760px)': {
            flexDirection: 'column', gap: 2,
            '& .type-history-list': {
                width: '100%', maxHeight: '13rem', borderRight: 'none', borderBottom: '1px solid', borderColor: 'divider',
                pr: 0, pb: 1
            }
        }
    }}>
        <EntryList entries={entries} total={total} selected={selected} onSelect={setSelected} fieldLabel={fieldLabel}
                   loadingMore={loadingMore} onLoadMore={loadMore}/>
        <Box sx={{flex: 1, minWidth: 0}}>
            <Box sx={{display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap'}}>
                <Box sx={{flex: 1, minWidth: '12rem'}}>
                    <Typography variant="subtitle1">{formatEntryTime(entry._id)} · {entry.username}{viaLabel(entry)}</Typography>
                    {entry.fields.length > 0 && <Typography variant="caption" sx={{opacity: 0.7}}>
                        {_t('TypeHistory.changedFields')}: {entry.fields.map(fieldLabel).join(', ')}
                    </Typography>}
                </Box>
                {setValues && entry.fields.length > 0 &&
                <Button size="small" disabled={restoring} onClick={restoreEntry}>
                    ↶ {_t(compareMode === 'current' ? 'TypeHistory.restoreVersionAll' : 'TypeHistory.undoAll')}
                </Button>}
                {entry.fields.length > 1 && <Button size="small" onClick={() => {
                    const open = {}
                    entry.fields.forEach(f => open[f] = !allOpen)
                    setOpenFields(Object.assign({}, openFields, open))
                }}>{_t(allOpen ? 'TypeHistory.collapseAll' : 'TypeHistory.expandAll')}</Button>}
                <Button size="small" onClick={() => {
                    const newLayout = layout === 'unified' ? 'split' : 'unified'
                    setLayout(newLayout)
                    try {
                        localStorage.setItem(LAYOUT_KEY, newLayout)
                    } catch (e) {
                    }
                }}>{_t(layout === 'unified' ? 'TypeHistory.layout.split' : 'TypeHistory.layout.unified')}</Button>
                <SimpleSelect label={_t('TypeHistory.compareWith')}
                              value={compareMode}
                              style={{marginTop: 0, marginBottom: 0, minWidth: '12rem'}}
                              onChange={(e) => setCompareMode(e.target.value)}
                              items={[{value: 'previous', name: _t('TypeHistory.compare.previous')},
                                  {value: 'current', name: _t('TypeHistory.compare.current')}]}/>
            </Box>
            {restored && <Box sx={{
                mb: 2, px: 1.5, py: 1, borderRadius: 1, border: '1px solid', borderColor: 'success.main',
                bgcolor: 'rgba(0,160,0,0.08)', display: 'flex', alignItems: 'center', gap: 1
            }}>
                <Typography variant="body2" sx={{flex: 1}}>
                    {restored.fields.length === 0 ? _t('TypeHistory.nothingToRestore') :
                        _t('TypeHistory.restored', {fields: restored.fields.map(fieldLabel).join(', ')})}
                </Typography>
                <Button size="small" onClick={() => setRestored(null)}>OK</Button>
            </Box>}
            {diffs}
        </Box>
    </Box></Box>
}
