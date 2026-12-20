import React from 'react'
import {Box, Chip, CircularProgress, IconButton, Tooltip} from 'ui/admin'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import BlockIcon from '@mui/icons-material/Block'
import {getNextCronRuns} from '../util/cronexpression.mjs'
import {parseBuilderState} from './CronExpressionField'
import {_t} from '../../../util/i18n.mjs'

// compact cells for the CronJob list (see TypeTable hook in client-admin.js)

const MAX_FILTER_CHIPS = 2
const subSx = {fontSize: '0.75rem', color: 'text.secondary', whiteSpace: 'nowrap', lineHeight: 1.4}
const pad2 = v => String(v).padStart(2, '0')
const time = (h, m) => `${pad2(h)}:${pad2(m)}`

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

const formatShort = (date, now = new Date()) => {
    const hm = time(date.getHours(), date.getMinutes())
    if (sameDay(date, now)) return hm
    const yesterday = new Date(now.getTime() - 86400000)
    if (sameDay(date, yesterday)) return _t('CronJob.list.yesterday', {time: hm})
    return `${date.getDate()}.${date.getMonth() + 1}.${date.getFullYear() !== now.getFullYear() ? date.getFullYear() : ''} ${hm}`
}

const formatRelative = (ts) => {
    const diff = Math.round((Date.now() - ts) / 60000)
    if (diff < 1) return _t('CronJob.list.justNow')
    if (diff < 60) return _t('CronJob.list.minutesAgo', {n: diff})
    if (diff < 360) return _t('CronJob.list.hoursAgo', {n: Math.round(diff / 60)})
    return formatShort(new Date(ts))
}

// human readable schedule for the expressions the builder knows, null otherwise
export const describeCron = (expression) => {
    if (!expression) return null
    const s = parseBuilderState(expression)
    switch (s.mode) {
        case 'startup':
            return _t('CronJob.cron.mode.startup')
        case 'minutes':
            return s.interval > 1 ? _t('CronJob.cron.everyNMinutes', {n: s.interval}) : _t('CronJob.cron.preset.everyMinute')
        case 'hourly':
            return (s.interval > 1 ? _t('CronJob.cron.everyNHours', {n: s.interval}) : _t('CronJob.cron.mode.hourly')) + ` :${pad2(s.minute)}`
        case 'daily':
            return _t('CronJob.list.daily', {time: time(s.hour, s.minute)})
        case 'weekly':
            return s.weekdays.map(d => _t('CronJob.cron.weekday.' + d)).join(', ') + ' ' + time(s.hour, s.minute)
        case 'monthly':
            return _t('CronJob.list.monthly', {day: s.dayOfMonth, time: time(s.hour, s.minute)})
        default:
            return null
    }
}

// "hostname!=\.local$|^MacBookPro\.lan$" -> [{exclude, key, label, raw}, ...] (same syntax as Util.matchFilterExpression)
export const parseExecFilter = (filter) => {
    const result = []
    if (!filter) return result
    filter.split(' ').forEach(part => {
        let pos = part.indexOf('!=')
        const exclude = pos !== -1
        if (!exclude) pos = part.indexOf('=')
        if (pos < 0) return
        const key = part.substring(0, pos).trim()
        const value = part.substring(pos + (exclude ? 2 : 1)).trim()
        value.split('|').forEach(alt => {
            if (!alt) return
            const wildcardStart = /^\\?\./.test(alt) || /^\.\*/.test(alt)
            let label = alt.replace(/^\^|\$$/g, '').replace(/^\.\*/, '').replace(/\\(.)/g, '$1')
            if (key === 'hostname') {
                // only the first part of the host name, e.g. vmi329158.contaboserver.net -> vmi329158
                label = wildcardStart ? '*' + label : label.split('.')[0]
            } else {
                label = `${key}: ${label}`
            }
            result.push({exclude, key, label, raw: `${key}${exclude ? '!=' : '='}${alt}`})
        })
    })
    return result
}

const ExecFilterCell = ({value}) => {
    const items = React.useMemo(() => parseExecFilter(value), [value])
    if (!items.length) {
        return <Box component="span" sx={subSx}>{value ? value : _t('CronJob.list.everywhere')}</Box>
    }
    const visible = items.slice(0, MAX_FILTER_CHIPS)
    const rest = items.length - visible.length
    const chip = (item, i) => <Chip key={i} size="small" variant={item.exclude ? 'outlined' : 'filled'}
                                    color={item.exclude ? 'default' : 'success'}
                                    icon={item.exclude ? <BlockIcon/> : undefined}
                                    label={item.label}
                                    sx={{mr: 0.5, mb: 0.25, maxWidth: '12rem'}}/>
    return <Tooltip title={<Box sx={{whiteSpace: 'pre-line'}}>{items.map(i => i.raw).join('\n')}</Box>}>
        <Box sx={{display: 'flex', flexWrap: 'wrap', alignItems: 'center'}}>
            {visible.map(chip)}
            {rest > 0 && <Chip size="small" variant="outlined" label={`+${rest}`} sx={{mb: 0.25}}/>}
        </Box>
    </Tooltip>
}

const CronCell = ({value}) => {
    const text = React.useMemo(() => describeCron(value), [value])
    return text ? <Box sx={subSx}>{text}</Box> : null
}

const LastRunCell = ({value, expression, active}) => {
    const next = React.useMemo(() => {
        if (!active || !expression || expression.trim().toUpperCase() === 'STARTUP') return null
        try {
            const runs = getNextCronRuns(expression, 1)
            return runs && runs[0] ? formatShort(runs[0]) : null
        } catch (e) {
            return null
        }
    }, [active, expression])

    return <Box sx={{whiteSpace: 'nowrap'}}>
        {value ? <Tooltip title={new Date(value).toLocaleString()}><span>{formatRelative(value)}</span></Tooltip> : '–'}
        {next && <Box sx={subSx}>{_t('CronJob.list.next', {time: next})}</Box>}
    </Box>
}

const RunButton = ({onRun}) => {
    const [running, setRunning] = React.useState(false)
    const mounted = React.useRef(true)
    React.useEffect(() => () => {mounted.current = false}, [])

    return <Tooltip title={_t('CronJob.list.runNow')}>
        <span>
            <IconButton size="small" disabled={running} onClick={e => {
                e.stopPropagation()
                setRunning(true)
                Promise.resolve(onRun()).finally(() => mounted.current && setRunning(false))
            }}>
                {running ? <CircularProgress size={18}/> : <PlayArrowIcon fontSize="small"/>}
            </IconButton>
        </span>
    </Tooltip>
}

const CronJobCell = ({kind, ...props}) => {
    switch (kind) {
        case 'execfilter':
            return <ExecFilterCell {...props}/>
        case 'cron':
            return <CronCell {...props}/>
        case 'lastRun':
            return <LastRunCell {...props}/>
        case 'run':
            return <RunButton {...props}/>
        case 'sub':
            return <Box sx={subSx}>{props.value}</Box>
        default:
            return null
    }
}

export default CronJobCell
