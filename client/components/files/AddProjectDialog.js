import React, {useState, useEffect, useRef} from 'react'
import Dialog from '@mui/material/Dialog'
import DialogTitle from '@mui/material/DialogTitle'
import DialogContent from '@mui/material/DialogContent'
import DialogActions from '@mui/material/DialogActions'
import Button from '@mui/material/Button'
import FolderIcon from '@mui/icons-material/Folder'
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward'
import HomeIcon from '@mui/icons-material/Home'
import styled from '@emotion/styled'
import {client} from '../../middleware/graphql'
import {tr, DIRS_QUERY, PROJECT_ADD_MUTATION, errorMessage} from './util'

/*
 * "Add project" of the project switcher: pick a folder of this host (like "Open" in an IDE).
 * Path field (also accepts a pasted path or ~/...) + folder list; repositories are marked.
 */

const StyledBody = styled('div')(({theme}) => ({
    minWidth: 'min(32rem, calc(100vw - 4rem))',
    '& [data-bar]': {display: 'flex', gap: '0.25rem', alignItems: 'center', marginBottom: '0.5rem'},
    '& [data-bar] input': {
        flex: 1, padding: '0.4rem 0.6rem', font: 'inherit', fontSize: '0.875rem',
        border: `1px solid ${theme.palette.divider}`, borderRadius: '6px', outline: 'none',
        background: 'none', color: theme.palette.text.primary
    },
    '& [data-bar] input:focus': {borderColor: theme.palette.primary.main},
    '& [data-bar] button': {
        display: 'inline-flex', border: 0, background: 'none', cursor: 'pointer', padding: '0.35rem', borderRadius: '6px',
        color: theme.palette.text.secondary
    },
    '& [data-bar] button:hover:not(:disabled)': {background: theme.palette.action.hover},
    '& [data-bar] button:disabled': {opacity: 0.35, cursor: 'default'},
    '& [data-dirs]': {height: '18rem', overflowY: 'auto', border: `1px solid ${theme.palette.divider}`, borderRadius: '6px'},
    '& [data-dir]': {display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.3rem 0.75rem', cursor: 'pointer', fontSize: '0.875rem'},
    '& [data-dir]:hover': {background: theme.palette.action.hover},
    '& [data-dir] span': {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-dir] em': {fontStyle: 'normal', fontSize: '0.7rem', color: theme.palette.text.secondary},
    '& [data-hint]': {padding: '1rem', textAlign: 'center', fontSize: '0.875rem', color: theme.palette.text.secondary},
    '& [data-error]': {color: theme.palette.error.main, fontSize: '0.8125rem', marginTop: '0.5rem'}
}))

const AddProjectDialog = ({open, onClose, onAdded}) => {
    const [list, setList] = useState(null)
    const [text, setText] = useState('')
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const requestId = useRef(0)

    const load = (dirPath) => {
        const id = ++requestId.current
        client.query({query: DIRS_QUERY, variables: {path: dirPath || null}, fetchPolicy: 'network-only'}).then(response => {
            if (id !== requestId.current) return
            setList(response.data.fileDirs)
            setText(response.data.fileDirs.path)
            setError('')
        }).catch(e => id === requestId.current && setError(errorMessage(e)))
    }

    useEffect(() => {
        if (open) load('')
        else setList(null)
    }, [open])

    const add = () => {
        if (!list || busy) return
        setBusy(true)
        client.mutate({mutation: PROJECT_ADD_MUTATION, variables: {path: list.path}}).then(response => {
            setBusy(false)
            onAdded(response.data.fileProjectAdd.path)
        }).catch(e => {
            setBusy(false)
            setError(errorMessage(e))
        })
    }

    return <Dialog open={open} onClose={onClose} maxWidth="sm">
        <DialogTitle>{tr('projects.add.title')}</DialogTitle>
        <DialogContent>
            <StyledBody>
                <div data-bar>
                    <button type="button" title={tr('projects.add.home')} disabled={!list}
                            onClick={() => load(list.home)}><HomeIcon fontSize="small"/></button>
                    <button type="button" title={tr('projects.add.up')} disabled={!list || !list.parent}
                            onClick={() => load(list.parent)}><ArrowUpwardIcon fontSize="small"/></button>
                    <input value={text} spellCheck={false} autoFocus placeholder={tr('projects.add.path')}
                           onChange={(e) => setText(e.target.value)}
                           onKeyDown={(e) => {
                               if (e.key === 'Enter') {
                                   e.preventDefault()
                                   load(text)
                               }
                           }}/>
                </div>
                <div data-dirs>
                    {list && !list.dirs.length && <div data-hint>{tr('projects.add.empty')}</div>}
                    {list && list.dirs.map(d => <div data-dir key={d.path} onClick={() => load(d.path)}
                                                     onDoubleClick={() => load(d.path)}>
                        <FolderIcon fontSize="small" color={d.vcs ? 'primary' : 'disabled'}/>
                        <span>{d.name}</span>
                        {d.vcs && <em>{d.vcs}</em>}
                    </div>)}
                </div>
                {error && <div data-error>{error}</div>}
            </StyledBody>
        </DialogContent>
        <DialogActions>
            <Button onClick={onClose}>{tr('projects.add.cancel')}</Button>
            <Button variant="contained" disabled={!list || busy} onClick={add}>
                {list ? tr('projects.add.submit', {name: list.path.split('/').filter(x => x).pop() || '/'}) : tr('projects.add.title')}
            </Button>
        </DialogActions>
    </Dialog>
}

export default AddProjectDialog
