import React from 'react'
import {styled, alpha} from '@mui/material/styles'
import InputBase from '@mui/material/InputBase'
import IconButton from '@mui/material/IconButton'
import SearchIcon from '@mui/icons-material/Search'
import CloseIcon from '@mui/icons-material/Close'

/*
 * Search field of the editor sidebar (elements, structure, pages): same look and the same height as the small
 * MUI fields (40px), e.g. the type select of the editing history. Escape and the x button clear it.
 * onChange gets the new value (string)
 */
export const SIDEBAR_INPUT_HEIGHT = 40

const Root = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    height: SIDEBAR_INPUT_HEIGHT,
    boxSizing: 'border-box',
    minWidth: 0,
    padding: '0 4px 0 10px',
    borderRadius: 8,
    border: `1px solid ${theme.palette.divider}`,
    backgroundColor: theme.palette.background.paper,
    color: theme.palette.text.secondary,
    transition: 'border-color .15s, box-shadow .15s',
    '&:focus-within': {
        borderColor: theme.palette.primary.main,
        boxShadow: `0 0 0 3px ${alpha(theme.palette.primary.main, 0.15)}`
    }
}))

export default function SidebarSearch({value, onChange, placeholder, clearLabel, autoFocus, inputRef, sx, className}) {
    return <Root sx={sx} className={className}>
        <SearchIcon sx={{fontSize: 18, flexShrink: 0}}/>
        <InputBase value={value}
                   placeholder={placeholder}
                   autoFocus={autoFocus}
                   inputRef={inputRef}
                   inputProps={{'aria-label': placeholder}}
                   sx={{flex: 1, minWidth: 0, fontSize: '0.85rem', color: 'text.primary'}}
                   onKeyDown={(e) => {
                       if (e.key === 'Escape') {
                           onChange('')
                       }
                   }}
                   onChange={(e) => onChange(e.target.value)}/>
        {value && <IconButton size="small"
                              aria-label={clearLabel || 'Clear'}
                              onClick={() => onChange('')}><CloseIcon sx={{fontSize: 16}}/></IconButton>}
    </Root>
}
