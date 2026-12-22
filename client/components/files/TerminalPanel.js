import React, {memo} from 'react'
import {IconButton, Tooltip} from 'ui/admin'
import CloseIcon from '@mui/icons-material/Close'
import TerminalIcon from '@mui/icons-material/Terminal'
import styled from '@emotion/styled'
import {tr, shortcut} from './util'
import {StyledPanel} from './styles'

/*
 * Terminal below the editor: the console page (CmsPage system/console) in an iframe, started in the folder
 * of the space (?cwd=, one shell session per folder). Closing only hides it: the shell keeps running on the
 * server and is reattached (with its output) when the terminal is opened again.
 */

const StyledHeader = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    padding: '0.125rem 0.25rem 0.125rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    fontSize: '0.8125rem',
    '& > svg': {fontSize: '1rem', color: theme.palette.text.secondary},
    '& > span': {fontWeight: 600},
    '& > small': {
        flex: 1, minWidth: 0, color: theme.palette.text.secondary, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left'
    }
}))

const StyledFrame = styled('iframe')(() => ({
    flex: 1,
    minHeight: 0,
    width: '100%',
    border: 0,
    background: '#16181d'
}))

const TerminalPanel = ({cwd, onClose}) => <StyledPanel data-terminal>
    <StyledHeader>
        <TerminalIcon/>
        <span>{tr('terminal.title')}</span>
        <small title={cwd}>{'‎' + cwd}</small>
        <Tooltip title={tr('terminal.hide') + ' (' + shortcut('ctrl+`') + ')'}>
            <IconButton size="small" aria-label={tr('terminal.hide')} onClick={onClose}><CloseIcon fontSize="small"/></IconButton>
        </Tooltip>
    </StyledHeader>
    <StyledFrame key={cwd} title={tr('terminal.title')}
                 src={'/system/console?preview=true&embedded=true&fill=true&cwd=' + encodeURIComponent(cwd)}/>
</StyledPanel>

export default memo(TerminalPanel)
