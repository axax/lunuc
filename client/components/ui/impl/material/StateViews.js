import React from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import CircularProgress from '@mui/material/CircularProgress'

/*
 The same look for "nothing here yet" and "loading" in every admin view.
 EmptyState: title, optional text and an action (e.g. a button "create"), compact for lists in a section.
 LoadingState: spinner with an optional label - with delay (ms) it only appears when the loading takes
 longer, so quick requests don't flicker.
 */

export const EmptyState = ({title, text, action, icon, compact, sx}) =>
    <Box sx={{textAlign: 'center', py: compact ? 2 : 4, px: 2, color: 'text.secondary', ...sx}}>
        {icon && <Box sx={{fontSize: compact ? 32 : 48, lineHeight: 1, mb: 1, opacity: 0.5}}>{icon}</Box>}
        {title && <Typography variant={compact ? 'body1' : 'h6'} color="text.primary" gutterBottom={!!(text || action)}>{title}</Typography>}
        {text && <Typography variant="body2" sx={{maxWidth: '36rem', mx: 'auto', mb: action ? 2 : 0}}>{text}</Typography>}
        {action}
    </Box>

export const LoadingState = ({label, delay = 0, compact, sx}) => {
    const [show, setShow] = React.useState(!delay)
    React.useEffect(() => {
        if (!delay) return
        const timer = setTimeout(() => setShow(true), delay)
        return () => clearTimeout(timer)
    }, [delay])
    if (!show) return null
    return <Box role="status" sx={{display: 'flex', alignItems: 'center', justifyContent: compact ? 'flex-start' : 'center',
        gap: 1.5, py: compact ? 1 : 4, color: 'text.secondary', ...sx}}>
        <CircularProgress size={compact ? 18 : 24}/>
        {label && <Typography variant="body2">{label}</Typography>}
    </Box>
}
