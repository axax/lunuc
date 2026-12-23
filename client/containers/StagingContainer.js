import React from 'react'
import {
    Typography, Box, Button, ButtonGroup, Chip, Checkbox, Tooltip, Tabs, Tab, Paper, Divider,
    FormControlLabel, SimpleDialog, EmptyState, LoadingState
} from 'ui/admin'
import {client} from '../middleware/graphql'
import Util from '../util/index.mjs'
import {getDataVersionState, subscribeDataVersion, switchDataVersion, versionLink, copyText} from '../util/dataVersion.mjs'
import {CAPABILITY_PUBLISH_STAGING} from '../../util/capabilities.mjs'
import {diffLines, diffHunks} from '../util/lineDiff.mjs'
import {suggestMerge} from '../util/aiMerge.mjs'
import {askLlm} from '../util/llmChat.mjs'
import {_t} from 'util/i18n.mjs'

/**
 * /admin/staging: the changes of the versions of the data (staging) against live - look at them,
 * take them over to live or discard them (api/util/dataVersion.mjs). Taking over needs the capability
 * publish_staging, everybody with admin access sees the changes.
 */

const VERSIONS_QUERY = 'query dataVersions{dataVersions{name total}}'
const COMPARE_QUERY = 'query compareDataVersion($version:String!){compareDataVersion(version:$version){entry collection _id state action reason label fields modifiedAt url previewUrl}}'
const APPLY_MUTATION = 'mutation applyDataVersion($version:String!,$entries:[String],$force:Boolean){applyDataVersion(version:$version,entries:$entries,force:$force){applied conflicts failed}}'
const RESET_MUTATION = 'mutation resetDataVersion($version:String!,$entries:[String]){resetDataVersion(version:$version,entries:$entries){count}}'
// diff of one entry: loaded only when it is opened
const DIFF_QUERY = 'query dataVersionEntryDiff($version:String!,$entry:String!){dataVersionEntryDiff(version:$version,entry:$entry){entry state action reason hasBase fields{field live version text}}}'
// what the AI suggestion needs in addition: only loaded when it is asked for
const AI_QUERY = 'query dataVersionEntryDiff($version:String!,$entry:String!){dataVersionEntryDiff(version:$version,entry:$entry){fields{field live version base hash}}}'
// three way merge with live (dryRun: preview), see api/util/versionMerge.mjs
const MERGE_MUTATION = 'mutation mergeDataVersionEntry($version:String!,$entry:String!,$fromLive:[String],$dryRun:Boolean,$resolveRemaining:Boolean,$values:String){mergeDataVersionEntry(version:$version,entry:$entry,fromLive:$fromLive,dryRun:$dryRun,resolveRemaining:$resolveRemaining,values:$values){entry state hasBase fromLive merged conflicts written}}'
const RESOLVE_MUTATION = 'mutation resolveDataVersionConflict($version:String!,$entry:String!,$fromLive:[String],$values:String){resolveDataVersionConflict(version:$version,entry:$entry,fromLive:$fromLive,values:$values){entry state}}'

const DEFAULT_VERSION = 'staging'
const STATE_COLORS = {new: 'success', changed: 'info', deleted: 'error', conflict: 'warning', same: 'default'}
// fields that change with every save - not worth showing
const HIDDEN_FIELDS = ['modifiedAt', 'createdBy', '_version', '_meta']

const tr = (key, replacements) => _t('StagingContainer.' + key, replacements)
const reasonText = reason => _t('StagingContainer.reason.' + String(reason).replace(/[^a-z]+/gi, '_'), null, reason)
const notify = message => _app_.dispatcher.addNotification({key: 'staging', message})
const showError = e => _app_.dispatcher.addError({key: 'staging', msg: e && e.error ? e.error.message : (e && e.message) || String(e)})

// runs at most max loads at the same time. The returned function adds one (load: returns a promise) and
// returns a function that takes it out again if it has not started yet
const createQueue = max => {
    const waiting = []
    let running = 0
    const next = () => {
        while (running < max && waiting.length) {
            running++
            waiting.shift()().finally(() => {
                running--
                next()
            })
        }
    }
    return load => {
        waiting.push(load)
        next()
        return () => {
            const i = waiting.indexOf(load)
            if (i >= 0) waiting.splice(i, 1)
        }
    }
}
// all conflicts opened at once: only a few diffs are loaded at the same time, the AI is asked one after the other
const queueDiffLoad = createQueue(4)
const queueAi = createQueue(1)

const versionFromUrl = () => new URLSearchParams(window.location.search).get('version')

const StagingContainer = () => {
    const current = React.useSyncExternalStore(subscribeDataVersion, getDataVersionState, getDataVersionState)
    const canPublish = Util.hasCapability(_app_.user, CAPABILITY_PUBLISH_STAGING)
    const [versions, setVersions] = React.useState(null)
    const [version, setVersion] = React.useState(versionFromUrl() || current.version || null)
    const [entries, setEntries] = React.useState(null)
    const [selected, setSelected] = React.useState([])
    const [confirm, setConfirm] = React.useState(null)
    const [force, setForce] = React.useState(false)
    const [busy, setBusy] = React.useState(false)
    // filter: only the conflicts
    const [showConflicts, setShowConflicts] = React.useState(false)
    // all filtered conflicts opened
    const [expandAll, setExpandAll] = React.useState(false)
    // counted up: every opened conflict asks the AI for a suggestion
    const [aiAll, setAiAll] = React.useState(0)

    const loadVersions = React.useCallback(() =>
        client.query({query: VERSIONS_QUERY, fetchPolicy: 'network-only'}).then(res => {
            const list = (res.data && res.data.dataVersions) || []
            setVersions(list)
            // the version shown: the chosen one, the one worked in, otherwise the first with changes
            setVersion(v => v || (list[0] && list[0].name) || null)
        }).catch(showError), [])

    // quiet: the list stays while it is loaded again (opened entries and the scroll position are kept)
    const loadEntries = React.useCallback(quiet => {
        if (!version) return Promise.resolve()
        if (!quiet) setEntries(null)
        return client.query({query: COMPARE_QUERY, variables: {version}, fetchPolicy: 'network-only'}).then(res => {
            setEntries((res.data && res.data.compareDataVersion) || [])
            setSelected([])
        }).catch(showError)
    }, [version])

    React.useEffect(() => {
        loadVersions()
    }, [])
    React.useEffect(() => {
        setShowConflicts(false)
        setExpandAll(false)
        setAiAll(0)
        loadEntries()
    }, [version])

    const reload = () => {
        loadVersions()
        loadEntries()
    }
    const reloadQuiet = () => {
        loadVersions()
        return loadEntries(true)
    }

    const open = (entries || []).filter(e => e.state !== 'same')
    const same = (entries || []).filter(e => e.state === 'same')
    const allConflicts = open.filter(e => e.state === 'conflict')
    const onlyConflicts = showConflicts && allConflicts.length > 0
    const shown = onlyConflicts ? allConflicts : open
    const target = selected.length ? open.filter(e => selected.includes(e.entry)) : open
    const conflicts = target.filter(e => e.state === 'conflict')

    const apply = () => {
        setBusy(true)
        client.mutate({
            mutation: APPLY_MUTATION,
            variables: {version, entries: selected.length ? selected : null, force}
        }).then(res => {
            const r = res.data.applyDataVersion
            notify(tr('applied', {count: r.applied.length}) +
                (r.conflicts.length ? ' · ' + tr('notAppliedConflicts', {count: r.conflicts.length}) : '') +
                (r.failed.length ? ' · ' + tr('failed', {list: r.failed.join(', ')}) : ''))
            reload()
        }).catch(showError).finally(() => setBusy(false))
    }

    const reset = (list) => {
        setBusy(true)
        client.mutate({mutation: RESET_MUTATION, variables: {version, entries: list}}).then(res => {
            notify(tr('discarded', {count: res.data.resetDataVersion.count}))
            reload()
        }).catch(showError).finally(() => setBusy(false))
    }

    // all conflicts with a known base: merged automatically, the others stay (one after the other, few entries)
    const mergeAll = async () => {
        setBusy(true)
        let written = 0, remaining = 0
        try {
            for (const e of allConflicts) {
                const res = await client.mutate({mutation: MERGE_MUTATION, variables: {version, entry: e.entry}})
                const r = res.data.mergeDataVersionEntry
                if (r.written) written++
                else remaining++
            }
            notify(tr('mergedAll', {count: written}) + (remaining ? ' · ' + tr('mergeRemaining', {count: remaining}) : ''))
        } catch (e) {
            showError(e)
        }
        setBusy(false)
        reload()
    }

    const closeConfirm = action => {
        const what = confirm
        setConfirm(null)
        if (!action || action.key !== 'yes') return
        if (what === 'apply') apply()
        else reset(selected.length ? selected : null)
    }

    // the diff of an entry is read later than the list: take over its state if the entry was changed in the meantime
    const updateEntry = (entry, diff) => {
        setEntries(list => list && list.map(e => e.entry === entry.entry ?
            {...e, state: diff.state, action: diff.action, reason: diff.reason, fields: diff.fields.map(f => f.field)} : e))
        if (diff.state === 'same') setSelected(s => s.filter(e => e !== entry.entry))
        notify(tr('entryUpdated', {label: entry.label, state: tr('state.' + diff.state)}))
    }

    const toggle = entry => setSelected(s => s.includes(entry) ? s.filter(e => e !== entry) : [...s, entry])

    const workingHere = current.version && current.version === version

    return <>
        <Typography variant="h4" component="h1" gutterBottom>{tr('title')}</Typography>
        <Typography variant="body1" color="text.secondary" sx={{mb: 3, maxWidth: '50rem'}}>{tr('intro')}</Typography>

        {versions && versions.length > 1 &&
        <Tabs value={versions.some(v => v.name === version) ? version : false} onChange={(e, v) => setVersion(v)} sx={{mb: 2}}
              variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile>
            {versions.map(v => <Tab key={v.name} value={v.name} label={`${v.name} (${v.total})`}/>)}
        </Tabs>}

        {!versions && <LoadingState delay={300}/>}
        {versions && !version && <StagingEmpty/>}

        {version && <Paper variant="outlined" sx={{p: 2}}>
            <Box sx={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 2}}>
                <Box sx={{flex: '1 1 16rem'}}>
                    <Typography variant="h5">{tr('version', {name: version})}</Typography>
                    <Typography variant="body2" color="text.secondary">
                        {entries ? (open.length ? tr('openChanges', {count: open.length}) : tr('noChanges')) : tr('loading')}
                    </Typography>
                </Box>
                {workingHere ?
                    <Chip color="warning" label={tr('workingHere')}/> :
                    <Button variant="outlined" onClick={() => switchDataVersion(version)}>{tr('workHere')}</Button>}
                <Tooltip title={tr('copyLinkHint')}>
                    <Button onClick={() => {
                        const link = versionLink(version, '/')
                        copyText(link).then(ok => ok ? notify(tr('linkCopied')) : showError(tr('copyFailed', {link})))
                    }}>{tr('copyLink')}</Button>
                </Tooltip>
                {canPublish && open.length > 0 && <>
                    <Button variant="contained" disabled={busy} onClick={() => {
                        setForce(false)
                        setConfirm('apply')
                    }}>
                        {selected.length ? tr('applySelected', {count: selected.length}) : tr('applyAll', {count: open.length})}
                    </Button>
                    {allConflicts.length > 0 &&
                    <Tooltip title={tr('mergeAllHint')}>
                        <Button color="warning" variant="outlined" disabled={busy} onClick={mergeAll}>{tr('mergeAll')}</Button>
                    </Tooltip>}
                    <Button color="error" disabled={busy} onClick={() => setConfirm('reset')}>
                        {selected.length ? tr('discardSelected', {count: selected.length}) : tr('discardAll')}
                    </Button>
                </>}
            </Box>

            {!canPublish && open.length > 0 &&
            <Typography variant="body2" sx={{mb: 2, p: 1.5, borderRadius: 1, bgcolor: 'action.hover'}}>{tr('noRight')}</Typography>}

            {!entries && <LoadingState label={tr('loading')}/>}

            {entries && open.length === 0 && <StagingEmpty version={version} workingHere={workingHere}/>}

            {open.length > 0 && <Box>
                <Box sx={{display: 'flex', alignItems: 'center'}}>
                    {canPublish && <Checkbox checked={selected.length === shown.length}
                              indeterminate={selected.length > 0 && selected.length < shown.length}
                              onChange={() => setSelected(selected.length ? [] : shown.map(e => e.entry))}/>}
                    <Typography variant="body2" color="text.secondary" sx={{flex: 1}}>
                        {canPublish && (selected.length ? tr('selected', {count: selected.length}) : tr('selectHint'))}
                    </Typography>
                    {onlyConflicts && <Button size="small" onClick={() => {
                        setAiAll(0)
                        setExpandAll(!expandAll)
                    }}>{expandAll ? tr('collapseAll') : tr('expandAll')}</Button>}
                    {canPublish && onlyConflicts && <Tooltip title={tr('aiHint')}>
                        <Button size="small" onClick={() => {
                            // the suggestions are shown in the opened entries
                            setExpandAll(true)
                            setAiAll(n => n + 1)
                        }}>{tr('aiSuggestAll')}</Button>
                    </Tooltip>}
                    {allConflicts.length > 0 && <Button size="small" color="warning" onClick={() => {
                        // no selected entries that are not visible
                        setSelected([])
                        setAiAll(0)
                        setExpandAll(false)
                        setShowConflicts(!onlyConflicts)
                    }}>{onlyConflicts ? tr('showAll', {count: open.length}) : tr('showConflicts', {count: allConflicts.length})}</Button>}
                </Box>
                <Divider/>
                {shown.map(e => <EntryRow key={e.entry} entry={e} opened={onlyConflicts && expandAll} aiAll={aiAll} canPublish={canPublish} version={version}
                                         checked={selected.includes(e.entry)} onToggle={() => toggle(e.entry)}
                                         onResolved={reloadQuiet} onStale={updateEntry}/>)}
            </Box>}

            {canPublish && same.length > 0 &&
            <Typography variant="body2" color="text.secondary" sx={{mt: 2}}>
                {tr('same', {count: same.length})}{' '}
                <Button size="small" disabled={busy} onClick={() => reset(same.map(e => e.entry))}>{tr('cleanUp')}</Button>
            </Typography>}
        </Paper>}

        {confirm && <SimpleDialog open={true} maxWidth="sm" onClose={closeConfirm}
                                  title={confirm === 'apply' ? tr('applyTitle') : tr('discardTitle')}
                                  actions={[{key: 'no', label: _t('core.cancel')},
                                      {key: 'yes', type: 'primary', label: confirm === 'apply' ?
                                              tr('applyButton', {count: force ? target.length : target.length - conflicts.length}) :
                                              tr('discardButton', {count: target.length})}]}>
            {confirm === 'apply' ? <>
                <Typography gutterBottom>{tr('applyText', {count: target.length})}</Typography>
                {conflicts.length > 0 && <Box sx={{mt: 2, p: 1.5, borderRadius: 1, bgcolor: 'warning.light', color: 'warning.contrastText'}}>
                    <Typography variant="body2">{tr('conflictText', {count: conflicts.length})}</Typography>
                    <FormControlLabel control={<Checkbox checked={force} onChange={e => setForce(e.target.checked)}/>}
                                      label={tr('force')}/>
                </Box>}
            </> : <Typography>{tr('discardText', {count: target.length})}</Typography>}
        </SimpleDialog>}
    </>
}

const EntryRow = ({entry, canPublish, checked, onToggle, version, onResolved, onStale, opened, aiAll}) => {
    const [showDiff, setShowDiff] = React.useState(opened)
    React.useEffect(() => setShowDiff(opened), [opened])
    const fields = (entry.fields || []).filter(f => !HIDDEN_FIELDS.includes(f))
    const details = [entry.collection]
    if (fields.length) details.push(tr('fields', {list: fields.join(', ')}))
    if (entry.modifiedAt) details.push(Util.formattedDatetime(entry.modifiedAt))
    // new / deleted entries have nothing to compare field by field, conflicts always
    const canDiff = entry.state === 'changed' || entry.state === 'conflict'
    return <Box sx={{borderBottom: 1, borderColor: 'divider'}}>
    <Box sx={{display: 'flex', alignItems: 'center', gap: 1, py: 1}}>
        {canPublish && <Checkbox checked={checked} onChange={onToggle}/>}
        <Tooltip title={entry.reason ? reasonText(entry.reason) : ''}>
            <Chip size="small" color={STATE_COLORS[entry.state] || 'default'} label={tr('state.' + entry.state)}
                  sx={{minWidth: '6rem'}}/>
        </Tooltip>
        <Box sx={{flex: 1, minWidth: 0}}>
            <Typography sx={{fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{entry.label}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                {details.join(' · ')}
            </Typography>
            {entry.reason && <Typography variant="body2" color="warning.main">{reasonText(entry.reason)}</Typography>}
        </Box>
        {canDiff && <Button size="small" color={entry.state === 'conflict' ? 'warning' : 'primary'}
                            variant={showDiff ? 'outlined' : 'text'} onClick={() => setShowDiff(v => !v)}>
            {entry.state === 'conflict' ? tr('diffResolve') : tr('diff')}
        </Button>}
        {entry.previewUrl && <Button size="small" href={entry.previewUrl} target="_blank">{tr('viewStaging')}</Button>}
        {entry.url && <Button size="small" color="inherit" href={entry.url} target="_blank">{tr('viewLive')}</Button>}
    </Box>
    {showDiff && <EntryDiff entry={entry} version={version} canPublish={canPublish} onResolved={onResolved} onStale={onStale} aiAll={aiAll}/>}
    </Box>
}

// one field: line diff for text (code), otherwise the two json values
// one line json (template, dataResolver) formatted, so the line diff shows the changed keys
const prettyJson = value => {
    if (typeof value !== 'string') return value
    const t = value.trim()
    if (!t || (t[0] !== '{' && t[0] !== '[')) return value
    try {
        return JSON.stringify(JSON.parse(t), null, 2)
    } catch (e) {
        return value
    }
}

const FieldDiff = ({live, version, text}) => {
    const lines = React.useMemo(() => text ?
        diffHunks(diffLines(prettyJson(live), prettyJson(version))) : null, [live, version, text])
    const mono = {fontFamily: 'monospace', fontSize: '0.8rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word', m: 0}
    if (!lines) {
        return <Box sx={{display: 'grid', gridTemplateColumns: {xs: '1fr', md: '1fr 1fr'}, gap: 1}}>
            {[['live', live], ['version', version]].map(([side, value]) => <Box key={side} sx={{minWidth: 0}}>
                <Typography variant="caption" color="text.secondary">{tr(side === 'live' ? 'diffLive' : 'diffVersion')}</Typography>
                <Box component="pre" sx={{...mono, p: 1, borderRadius: 1, bgcolor: 'action.hover', maxHeight: '20rem', overflow: 'auto'}}>
                    {value === null ? tr('diffNotSet') : value}
                </Box>
            </Box>)}
        </Box>
    }
    return <Box component="pre" sx={{...mono, p: 1, borderRadius: 1, bgcolor: 'action.hover', maxHeight: '28rem', overflow: 'auto'}}>
        {lines.map((l, i) => l.type === 'skip' ?
            <Box key={i} component="div" sx={{color: 'text.secondary', fontStyle: 'italic'}}>{tr('diffSkipped', {count: l.count})}</Box> :
            <Box key={i} component="div" sx={{
                bgcolor: l.type === 'del' ? 'rgba(244, 67, 54, 0.14)' : l.type === 'add' ? 'rgba(76, 175, 80, 0.16)' : 'transparent'
            }}>{(l.type === 'del' ? '- ' : l.type === 'add' ? '+ ' : '  ') + l.text}</Box>)}
    </Box>
}

/*
 Differences of one entry between live and the version (- live, + version). For a conflict: per field keep the
 version or take live, then "Konflikt auflösen" (api/util/dataVersion.mjs resolveDataVersionConflict) - only the
 version is changed, afterwards the entry can be applied as usual.
 */
const EntryDiff = ({entry, version, canPublish, onResolved, onStale, aiAll}) => {
    const [diff, setDiff] = React.useState(null)
    const [fromLive, setFromLive] = React.useState([])
    const [busy, setBusy] = React.useState(false)
    // preview of the automatic merge (only with a known base)
    const [merge, setMerge] = React.useState(null)
    // the preview is loaded (or not needed): it is known which fields need a decision
    const [ready, setReady] = React.useState(false)
    // suggestions of the AI: {field: {text, hash, note, places} | {error}}, aiUse: fields that take it
    const [ai, setAi] = React.useState({})
    const [aiUse, setAiUse] = React.useState([])
    const [aiBusy, setAiBusy] = React.useState(false)
    const aiCancel = React.useRef(null)
    React.useEffect(() => () => aiCancel.current && aiCancel.current(), [])
    // counted up after resolving: loads the diff again
    const [loads, setLoads] = React.useState(0)
    React.useEffect(() => queueDiffLoad(() =>
        client.query({query: DIFF_QUERY, variables: {version, entry: entry.entry}, fetchPolicy: 'no-cache'})
            .then(res => {
                const result = res.data && res.data.dataVersionEntryDiff
                // no result without an error: the api doesn't know the query yet (api not restarted / older version)
                setDiff(result || {fields: [], error: tr('diffUnavailable')})
                if (result && result.state !== entry.state) onStale(entry, result)
                if (result && result.state === 'conflict' && result.hasBase && result.action === 'replace') {
                    client.mutate({mutation: MERGE_MUTATION, variables: {version, entry: entry.entry, dryRun: true}})
                        .then(r => setMerge(r.data.mergeDataVersionEntry)).catch(() => setMerge(null)).finally(() => setReady(true))
                } else {
                    setReady(true)
                }
            })
            .catch(e => setDiff({fields: [], error: (e && e.error && e.error.message) || (e && e.message) || String(e)}))
        // not entry.state: it is set from this diff (onStale)
    ), [entry.entry, loads])
    // the list first, so the diff is compared with the new state
    const resolved = () => onResolved().then(() => {
        setMerge(null)
        setFromLive([])
        setAi({})
        setAiUse([])
        setReady(false)
        setLoads(n => n + 1)
    })

    const conflict = diff && diff.state === 'conflict'
    // the accepted suggestions, undefined: none
    const aiValues = () => aiUse.length ?
        JSON.stringify(Object.fromEntries(aiUse.map(f => [f, {value: ai[f].text, hash: ai[f].hash}]))) : undefined
    const resolve = () => {
        setBusy(true)
        client.mutate({mutation: RESOLVE_MUTATION, variables: {version, entry: entry.entry, fromLive, values: aiValues()}}).then(res => {
            notify(tr('resolved', {state: tr('state.' + res.data.resolveDataVersionConflict.state)}))
            return resolved()
        }).catch(showError).finally(() => setBusy(false))
    }
    const runMerge = () => {
        setBusy(true)
        client.mutate({
            mutation: MERGE_MUTATION,
            variables: {version, entry: entry.entry, resolveRemaining: true, fromLive: fromLive.filter(f => merge.conflicts.includes(f)), values: aiValues()}
        }).then(res => {
            notify(tr('merged', {state: tr('state.' + res.data.mergeDataVersionEntry.state)}))
            return resolved()
        }).catch(showError).finally(() => setBusy(false))
    }
    // with a merge preview only the fields in conflict need a choice
    const autoField = field => merge && (merge.fromLive.includes(field) || merge.merged.includes(field))
    const fields = diff ? diff.fields.filter(f => !HIDDEN_FIELDS.includes(f.field)) : []
    // e.g. only modifiedAt differs: say so instead of an empty diff
    const hiddenChanged = diff && !fields.length ? diff.fields.map(f => f.field) : []
    // side: version | live | ai
    const choose = (field, side) => {
        const set = on => list => on ? [...list.filter(f => f !== field), field] : list.filter(f => f !== field)
        setFromLive(set(side === 'live'))
        setAiUse(set(side === 'ai'))
    }
    const sideOf = field => aiUse.includes(field) ? 'ai' : fromLive.includes(field) ? 'live' : 'version'

    // texts changed on both sides. Not KeyValueGlobal: it is saved in its own way (values in files)
    const aiFields = conflict && ready && canPublish && diff.action === 'replace' && entry.collection !== 'KeyValueGlobal' ?
        fields.filter(f => f.text && f.live !== null && f.version !== null && !autoField(f.field)).map(f => f.field) : []
    const suggest = () => {
        const controller = new AbortController(), {signal} = controller
        setAiBusy(true)
        const remove = queueAi(async () => {
            try {
                const res = await client.query({query: AI_QUERY, variables: {version, entry: entry.entry}, fetchPolicy: 'no-cache'})
                for (const f of res.data.dataVersionEntryDiff.fields.filter(f => aiFields.includes(f.field))) {
                    if (signal.aborted) return
                    let result
                    try {
                        result = await suggestMerge({
                            // without a stored base (or a field that did not exist then) every difference is decided by the AI
                            base: diff.hasBase ? f.base : null, live: f.live, version: f.version,
                            name: `${entry.collection} "${entry.label}", ${f.field}`,
                            lang: _app_.lang === 'de' ? 'German' : 'English',
                            ask: prompt => askLlm(prompt, {signal})
                        })
                        result.hash = f.hash
                    } catch (e) {
                        result = {error: e.code ? tr('aiError.' + e.code) : e.message}
                    }
                    if (signal.aborted) return
                    setAi(all => ({...all, [f.field]: result}))
                    // selected at once, saved only with "Konflikt auflösen"
                    choose(f.field, result.error ? 'version' : 'ai')
                }
            } catch (e) {
                if (!signal.aborted) showError(e)
            } finally {
                if (!signal.aborted) setAiBusy(false)
            }
        })
        aiCancel.current = () => {
            controller.abort()
            remove()
        }
    }
    React.useEffect(() => {
        if (aiAll && aiFields.length && !aiBusy && !Object.keys(ai).length) suggest()
    }, [aiAll, ready])

    return <Box sx={{pl: {xs: 0, sm: 6}, pb: 2}}>
        {!diff && <LoadingState compact label={tr('loading')}/>}
        {diff && <>
            <Typography variant="body2" color="text.secondary" sx={{mb: 1}}>
                {diff.error ? '' : conflict ? (diff.action === 'replace' ? tr('diffConflictIntro') : tr('diffConflictWhole')) : tr('diffIntro')}
            </Typography>
            {diff.error && <Typography variant="body2" color="error">{tr('diffError', {message: diff.error})}</Typography>}
            {!diff.error && fields.length === 0 && <Typography variant="body2">
                {hiddenChanged.length ? tr('diffOnlyHidden', {list: hiddenChanged.join(', ')}) : tr('diffNone')}
            </Typography>}
            {fields.map(f => <Box key={f.field} sx={{mb: 2}}>
                <Box sx={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 0.5}}>
                    <Typography variant="subtitle2" component="span">{f.field}</Typography>
                    {autoField(f.field) && <Chip size="small" color="success" variant="outlined"
                                                  label={merge.fromLive.includes(f.field) ? tr('autoFromLive') : tr('autoMerged')}/>}
                    {conflict && canPublish && diff.action === 'replace' && !autoField(f.field) &&
                    <ButtonGroup size="small">
                        {/* a choice, not an action: the selected one is filled and checked, "Konflikt auflösen" saves */}
                        {['version', 'live', ...(ai[f.field] && !ai[f.field].error ? ['ai'] : [])].map(side => {
                            const active = sideOf(f.field) === side
                            return <Button key={side} variant={active ? 'contained' : 'outlined'} aria-pressed={active}
                                           onClick={() => choose(f.field, side)}>
                                {(active ? '✓ ' : '') + tr(side === 'version' ? 'keepVersion' : side === 'live' ? 'takeLive' : 'aiTake')}
                            </Button>
                        })}
                    </ButtonGroup>}
                </Box>
                {ai[f.field] && <Typography variant="body2" color={ai[f.field].error ? 'error' : 'text.secondary'} sx={{mb: 0.5}}>
                    {ai[f.field].error ? tr('aiFailed', {message: ai[f.field].error}) :
                        tr(ai[f.field].places ? 'aiNote' : 'aiNoteNone', {count: ai[f.field].places}) + ' ' + ai[f.field].note}
                </Typography>}
                <FieldDiff live={f.live} version={sideOf(f.field) === 'ai' ? ai[f.field].text : f.version} text={f.text}/>
            </Box>)}
            {aiFields.length > 0 && <Box sx={{mb: 1.5}}>
                <Tooltip title={tr('aiHint')}>
                    <Button size="small" variant="outlined" disabled={busy || aiBusy} onClick={suggest}>
                        {aiBusy ? tr('aiRunning') : tr('aiSuggest')}
                    </Button>
                </Tooltip>
            </Box>}
            {conflict && merge && <Box sx={{mb: 1.5, p: 1.5, borderRadius: 1, bgcolor: 'action.hover'}}>
                <Typography variant="body2">{tr('mergePreview', {
                    live: merge.fromLive.join(', ') || '–',
                    merged: merge.merged.join(', ') || '–',
                    conflicts: merge.conflicts.join(', ') || '–'
                })}</Typography>
                {canPublish && <Box sx={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 1}}>
                    <Button variant="contained" color="warning" disabled={busy || aiBusy} onClick={runMerge}>
                        {merge.conflicts.length ? tr('mergeWithChoice') : tr('mergeAuto')}
                    </Button>
                    <Typography variant="body2" color="text.secondary">{tr('resolveHint')}</Typography>
                </Box>}
            </Box>}
            {conflict && diff.action === 'replace' && !diff.hasBase && !diff.error &&
            <Typography variant="body2" color="text.secondary" sx={{mb: 1}}>{tr('noBase')}</Typography>}
            {conflict && canPublish && !merge && <Box sx={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1}}>
                <Button variant="contained" color="warning" disabled={busy || aiBusy} onClick={resolve}>{tr('resolve')}</Button>
                <Typography variant="body2" color="text.secondary">
                    {diff.action === 'replace' && fields.length > 0 ? tr('resolveSummary', {
                        version: fields.filter(f => sideOf(f.field) === 'version').map(f => f.field).join(', ') || '–',
                        live: fromLive.join(', ') || '–'
                    }) + ' ' + (aiUse.length ? tr('aiSummary', {list: aiUse.join(', ')}) + ' ' : '') : ''}{tr('resolveHint')}
                </Typography>
            </Box>}
        </>}
    </Box>
}

// no changes (yet): how staging works, with the switch to it
const StagingEmpty = ({version = DEFAULT_VERSION, workingHere}) =>
    <EmptyState title={tr('emptyTitle')} text={tr('emptyText')}
                action={!workingHere && <Button variant="contained" onClick={() => switchDataVersion(version, '/')}>{tr('startStaging')}</Button>}/>

export default StagingContainer
