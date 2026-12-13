import React from 'react'
import {
    Typography, Box, Button, Chip, Checkbox, Tooltip, Tabs, Tab, Paper, Divider, CircularProgress,
    FormControlLabel, SimpleDialog
} from 'ui/admin'
import {client} from '../middleware/graphql'
import Util from '../util/index.mjs'
import {getDataVersionState, subscribeDataVersion, switchDataVersion, versionLink, copyText} from '../util/dataVersion.mjs'
import {CAPABILITY_PUBLISH_STAGING} from '../../util/capabilities.mjs'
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

const DEFAULT_VERSION = 'staging'
const STATE_COLORS = {new: 'success', changed: 'info', deleted: 'error', conflict: 'warning', same: 'default'}
// fields that change with every save - not worth showing
const HIDDEN_FIELDS = ['modifiedAt', 'createdBy', '_version', '_meta']

const tr = (key, replacements) => _t('StagingContainer.' + key, replacements)
const reasonText = reason => _t('StagingContainer.reason.' + String(reason).replace(/[^a-z]+/gi, '_'), null, reason)
const notify = message => _app_.dispatcher.addNotification({key: 'staging', message})
const showError = e => _app_.dispatcher.addError({key: 'staging', msg: e && e.error ? e.error.message : (e && e.message) || String(e)})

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

    const loadVersions = React.useCallback(() =>
        client.query({query: VERSIONS_QUERY, fetchPolicy: 'network-only'}).then(res => {
            const list = (res.data && res.data.dataVersions) || []
            setVersions(list)
            // the version shown: the chosen one, the one worked in, otherwise the first with changes
            setVersion(v => v || (list[0] && list[0].name) || null)
        }).catch(showError), [])

    const loadEntries = React.useCallback(() => {
        if (!version) return
        setEntries(null)
        client.query({query: COMPARE_QUERY, variables: {version}, fetchPolicy: 'network-only'}).then(res => {
            setEntries((res.data && res.data.compareDataVersion) || [])
            setSelected([])
        }).catch(showError)
    }, [version])

    React.useEffect(() => {
        loadVersions()
    }, [])
    React.useEffect(loadEntries, [version])

    const reload = () => {
        loadVersions()
        loadEntries()
    }

    const open = (entries || []).filter(e => e.state !== 'same')
    const same = (entries || []).filter(e => e.state === 'same')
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

    const closeConfirm = action => {
        const what = confirm
        setConfirm(null)
        if (!action || action.key !== 'yes') return
        if (what === 'apply') apply()
        else reset(selected.length ? selected : null)
    }

    const toggle = entry => setSelected(s => s.includes(entry) ? s.filter(e => e !== entry) : [...s, entry])

    const workingHere = current.version && current.version === version

    return <>
        <Typography variant="h3" component="h1" gutterBottom>{tr('title')}</Typography>
        <Typography variant="body1" color="text.secondary" sx={{mb: 3, maxWidth: '50rem'}}>{tr('intro')}</Typography>

        {versions && versions.length > 1 &&
        <Tabs value={versions.some(v => v.name === version) ? version : false} onChange={(e, v) => setVersion(v)} sx={{mb: 2}}>
            {versions.map(v => <Tab key={v.name} value={v.name} label={`${v.name} (${v.total})`}/>)}
        </Tabs>}

        {versions && !version && <EmptyState/>}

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
                    <Button color="error" disabled={busy} onClick={() => setConfirm('reset')}>
                        {selected.length ? tr('discardSelected', {count: selected.length}) : tr('discardAll')}
                    </Button>
                </>}
            </Box>

            {!canPublish && open.length > 0 &&
            <Typography variant="body2" sx={{mb: 2, p: 1.5, borderRadius: 1, bgcolor: 'action.hover'}}>{tr('noRight')}</Typography>}

            {!entries && <Box sx={{textAlign: 'center', py: 4}}><CircularProgress/></Box>}

            {entries && open.length === 0 && <EmptyState version={version} workingHere={workingHere}/>}

            {open.length > 0 && <Box>
                {canPublish && <Box sx={{display: 'flex', alignItems: 'center'}}>
                    <Checkbox checked={selected.length === open.length}
                              indeterminate={selected.length > 0 && selected.length < open.length}
                              onChange={() => setSelected(selected.length ? [] : open.map(e => e.entry))}/>
                    <Typography variant="body2" color="text.secondary">
                        {selected.length ? tr('selected', {count: selected.length}) : tr('selectHint')}
                    </Typography>
                </Box>}
                <Divider/>
                {open.map(e => <EntryRow key={e.entry} entry={e} canPublish={canPublish}
                                         checked={selected.includes(e.entry)} onToggle={() => toggle(e.entry)}/>)}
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

const EntryRow = ({entry, canPublish, checked, onToggle}) => {
    const fields = (entry.fields || []).filter(f => !HIDDEN_FIELDS.includes(f))
    const details = [entry.collection]
    if (fields.length) details.push(tr('fields', {list: fields.join(', ')}))
    if (entry.modifiedAt) details.push(Util.formattedDatetime(entry.modifiedAt))
    return <Box sx={{display: 'flex', alignItems: 'center', gap: 1, py: 1, borderBottom: 1, borderColor: 'divider'}}>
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
        {entry.previewUrl && <Button size="small" href={entry.previewUrl} target="_blank">{tr('viewStaging')}</Button>}
        {entry.url && <Button size="small" color="inherit" href={entry.url} target="_blank">{tr('viewLive')}</Button>}
    </Box>
}

// no changes (yet): how staging works, with the switch to it
const EmptyState = ({version = DEFAULT_VERSION, workingHere}) =>
    <Box sx={{textAlign: 'center', py: 4, px: 2}}>
        <Typography variant="h6" gutterBottom>{tr('emptyTitle')}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{maxWidth: '36rem', mx: 'auto', mb: 2}}>{tr('emptyText')}</Typography>
        {!workingHere && <Button variant="contained" onClick={() => switchDataVersion(version, '/')}>{tr('startStaging')}</Button>}
    </Box>

export default StagingContainer
