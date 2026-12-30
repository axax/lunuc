import React from 'react'
import {alpha} from '@mui/material/styles'

/*
 Native checkbox and switch for the rows of SimpleTable: one element each instead of the 4 - 6 components of the
 mui versions, which were almost half of the render time of a list. They look like the mui versions, colors and
 sizes come from the same theme overrides (MuiCheckbox / MuiSwitch).
 The styles (tableInputStyles) are set once by SimpleTable, so use them only inside of it.
 */
export const TableCheckbox = props => <input type="checkbox" className="table-checkbox" {...props}/>

// onChange may return a promise (save request): if it fails the switch goes back. Use the _id of the item as key
export const TableSwitch = ({checked, onChange, ...props}) =>
    <input type="checkbox" role="switch" className="table-switch" checked={checked} {...props}
           onChange={e => {
               const input = e.target, result = onChange(e)
               if (result && result.then) {
                   result.then(null, () => {
                       input.checked = checked
                   })
               }
           }}/>

const icon = path => `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='${path}'/%3E%3C/svg%3E") center / 24px no-repeat`
const iconMask = path => ({WebkitMask: icon(path), mask: icon(path)})

const UNCHECKED = 'M19 5v14H5V5h14m0-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z'
const CHECKED = 'M19 3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.11 0 2-.9 2-2V5c0-1.1-.89-2-2-2zm-9 14l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z'

// the overrides of the theme are objects (see themeBuilder)
const rootOverrides = (theme, name) => theme.components?.[name]?.styleOverrides?.root || {}

export const tableInputStyles = theme => {
    const {palette} = theme, primary = palette.primary.main
    const checkbox = rootOverrides(theme, 'MuiCheckbox')
    const checkboxHover = checkbox['&:hover'] || {}
    const toggle = rootOverrides(theme, 'MuiSwitch'),
        toggleBase = toggle['& .MuiSwitch-switchBase'] || {},
        toggleOn = toggleBase['&.Mui-checked'] || {},
        thumbOffset = toggleBase.padding ?? 9
    return {
        '& .table-checkbox, & .table-switch': {
            appearance: 'none',
            position: 'relative',
            display: 'inline-block',
            verticalAlign: 'middle',
            boxSizing: 'border-box',
            margin: 0,
            cursor: 'pointer',
            '&::before, &::after': {
                position: 'absolute'
            },
            '&:focus-visible': {
                outline: '2px solid ' + primary
            },
            '&:disabled': {
                opacity: 0.4,
                cursor: 'default'
            }
        },
        '& .table-checkbox': {
            width: 42,
            height: 42,
            borderRadius: checkbox.borderRadius ?? '50%',
            transition: 'background-color 150ms',
            '&::before': {
                content: '""',
                inset: 0,
                backgroundColor: checkbox.color || palette.text.secondary,
                ...iconMask(UNCHECKED)
            },
            '&:checked::before': {
                backgroundColor: checkbox['&.Mui-checked']?.color || primary,
                ...iconMask(CHECKED)
            },
            '&:hover': {
                backgroundColor: checkboxHover.backgroundColor || alpha(palette.action.active, palette.action.hoverOpacity)
            },
            '&:checked:hover': {
                backgroundColor: checkboxHover.backgroundColor || alpha(primary, palette.action.hoverOpacity)
            }
        },
        '& .table-switch': {
            width: toggle.width || 58,
            height: toggle.height || 38,
            borderRadius: 13,
            // track
            '&::before': {
                content: '""',
                inset: toggle.padding ?? 12,
                borderRadius: 7,
                background: palette.mode === 'light' ? palette.common.black : palette.common.white,
                opacity: palette.mode === 'light' ? 0.38 : 0.3,
                transition: 'opacity 150ms, background-color 150ms',
                ...toggle['& .MuiSwitch-track']
            },
            '&:checked::before': {
                background: primary,
                opacity: 0.5,
                ...toggleOn['& + .MuiSwitch-track']
            },
            // thumb
            '&::after': {
                content: '""',
                top: thumbOffset,
                left: thumbOffset,
                width: 20,
                height: 20,
                borderRadius: '50%',
                backgroundColor: palette.mode === 'light' ? palette.common.white : palette.grey[300],
                boxShadow: theme.shadows[1],
                transition: 'transform 150ms',
                ...toggle['& .MuiSwitch-thumb']
            },
            '&:checked::after': {
                backgroundColor: toggleOn.color || primary,
                transform: toggleOn.transform || 'translateX(20px)'
            }
        }
    }
}
