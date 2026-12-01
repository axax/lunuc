import React from 'react'
import Popover from '@mui/material/Popover'
import {alpha} from '@mui/material/styles'
import {Box, Button} from 'ui/admin'
import {_t} from '../../../util/i18n.mjs'

/*
 * Calendar to pick a version: the days with changes are marked (number of versions),
 * a click on a day lists its versions (time, user). Weeks start on Monday.
 * entries: the (filtered) versions, sorted from old to new, each with time and username
 */

const dayKey = (d) => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate()
const monthKey = (d) => d.getFullYear() * 12 + d.getMonth()

const formatter = (options) => {
    try {
        return new Intl.DateTimeFormat(_app_.lang, options)
    } catch (e) {
        return new Intl.DateTimeFormat(undefined, options)
    }
}

function CalendarPanel({entries, position, onSelect}) {
    // versions per day (positions in entries)
    const byDay = React.useMemo(() => {
        const map = {}
        entries.forEach((entry, pos) => {
            const key = dayKey(new Date(entry.time))
            if (!map[key]) map[key] = []
            map[key].push(pos)
        })
        return map
    }, [entries])

    const current = entries[position] ? new Date(entries[position].time) : new Date()
    const [month, setMonth] = React.useState(() => new Date(current.getFullYear(), current.getMonth(), 1))
    const [day, setDay] = React.useState(() => dayKey(current))

    const first = entries.length ? new Date(entries[0].time) : current
    const last = entries.length ? new Date(entries[entries.length - 1].time) : current
    const canPrev = monthKey(month) > monthKey(first)
    const canNext = monthKey(month) < monthKey(last)

    const monthLabel = formatter({month: 'long', year: 'numeric'}).format(month)
    const weekdayFormat = formatter({weekday: 'narrow'})
    // Monday 2024-01-01 .. Sunday 2024-01-07
    const weekdays = [1, 2, 3, 4, 5, 6, 7].map(d => weekdayFormat.format(new Date(2024, 0, d)))
    const timeFormat = formatter({hour: '2-digit', minute: '2-digit'})
    const dayFormat = formatter({weekday: 'long', day: 'numeric', month: 'long'})

    const offset = (month.getDay() + 6) % 7
    const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
    const cells = []
    for (let i = 0; i < offset; i++) cells.push(null)
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(month.getFullYear(), month.getMonth(), d))

    const todayKey = dayKey(new Date())
    const currentKey = dayKey(current)
    const dayPositions = byDay[day] || []

    const goMonth = (delta) => setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1))
    // jumps to the newest/oldest month with changes
    const jumpTo = (date) => {
        setMonth(new Date(date.getFullYear(), date.getMonth(), 1))
        setDay(dayKey(date))
    }

    return <Box sx={{p: 1.5, width: 300, fontSize: '0.8125rem'}}>
        <Box sx={{display: 'flex', alignItems: 'center', mb: 1}}>
            <Button size="small" sx={{minWidth: 32}} disabled={!canPrev} onClick={() => goMonth(-1)}>‹</Button>
            <Box sx={{flex: 1, textAlign: 'center', fontWeight: 600, textTransform: 'capitalize'}}>{monthLabel}</Box>
            <Button size="small" sx={{minWidth: 32}} disabled={!canNext} onClick={() => goMonth(1)}>›</Button>
        </Box>
        <Box sx={{display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px', textAlign: 'center'}}>
            {weekdays.map((w, i) => <Box key={'w' + i} sx={{color: 'text.secondary', fontSize: '0.6875rem', py: 0.5}}>{w}</Box>)}
            {cells.map((date, i) => {
                if (!date) return <Box key={'e' + i}/>
                const key = dayKey(date)
                const count = byDay[key] ? byDay[key].length : 0
                const selected = key === day
                return <Box key={key}
                            onClick={count ? () => {
                                setDay(key)
                                if (count === 1) onSelect(byDay[key][0])
                            } : undefined}
                            title={count ? _t('CmsRevision.calendarVersions', {count}) : ''}
                            sx={theme => ({
                                position: 'relative', height: 34, borderRadius: 1, lineHeight: '26px',
                                cursor: count ? 'pointer' : 'default',
                                color: count ? 'text.primary' : 'text.disabled',
                                fontWeight: count ? 600 : 400,
                                bgcolor: selected ? alpha(theme.palette.primary.main, 0.25) :
                                    count ? alpha(theme.palette.primary.main, 0.08) : 'transparent',
                                outline: key === currentKey ? '2px solid ' + theme.palette.primary.main :
                                    key === todayKey ? '1px dashed ' + theme.palette.divider : 'none',
                                outlineOffset: -2,
                                '&:hover': count ? {bgcolor: alpha(theme.palette.primary.main, 0.2)} : {}
                            })}>
                    {date.getDate()}
                    {count > 0 && <Box sx={{
                        position: 'absolute', left: 0, right: 0, bottom: 2, lineHeight: 1,
                        fontSize: '0.5625rem', color: 'primary.main', fontWeight: 600
                    }}>{count > 1 ? count : '•'}</Box>}
                </Box>
            })}
        </Box>
        <Box sx={{display: 'flex', justifyContent: 'space-between', mt: 0.5}}>
            <Button size="small" onClick={() => jumpTo(first)}>{_t('CmsRevision.calendarFirst')}</Button>
            <Button size="small" onClick={() => jumpTo(last)}>{_t('CmsRevision.calendarLast')}</Button>
        </Box>
        {dayPositions.length > 0 && <Box sx={{mt: 1, borderTop: '1px solid', borderColor: 'divider', pt: 1}}>
            <Box sx={{color: 'text.secondary', fontSize: '0.75rem', mb: 0.5}}>
                {dayFormat.format(new Date(entries[dayPositions[0]].time))}
            </Box>
            <Box sx={{maxHeight: 180, overflow: 'auto'}}>
                {dayPositions.slice().reverse().map(pos => {
                    const entry = entries[pos]
                    return <Box key={pos} onClick={() => onSelect(pos)}
                                sx={theme => ({
                                    display: 'flex', gap: 1, px: 1, py: 0.5, borderRadius: 1, cursor: 'pointer',
                                    bgcolor: pos === position ? alpha(theme.palette.primary.main, 0.2) : 'transparent',
                                    '&:hover': {bgcolor: alpha(theme.palette.primary.main, 0.12)}
                                })}>
                        <Box sx={{fontWeight: 600, fontVariantNumeric: 'tabular-nums'}}>{timeFormat.format(new Date(entry.time))}</Box>
                        <Box sx={{color: 'text.secondary', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                            {entry.username}
                        </Box>
                    </Box>
                })}
            </Box>
        </Box>}
    </Box>
}

export default function RevisionCalendar({entries, position, onSelect}) {
    const [anchor, setAnchor] = React.useState(null)
    return <>
        <Button size="small" variant="outlined" onClick={e => setAnchor(e.currentTarget)}>
            📅 {_t('CmsRevision.calendar')}
        </Button>
        {anchor && <Popover open={true} anchorEl={anchor} onClose={() => setAnchor(null)}
                            anchorOrigin={{vertical: 'bottom', horizontal: 'right'}}
                            transformOrigin={{vertical: 'top', horizontal: 'right'}}
                            slotProps={{root: {style: {zIndex: 10000}}}}>
            <CalendarPanel entries={entries} position={position} onSelect={(pos) => {
                onSelect(pos)
                setAnchor(null)
            }}/>
        </Popover>}
    </>
}
