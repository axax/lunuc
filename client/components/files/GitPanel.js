import React, {memo, useState, useEffect, useMemo, useRef} from 'react'
import {
    TextField,
    SimpleButton,
    SimpleDialog,
    SimpleMenu,
    FormControlLabel,
    IconButton,
    Tooltip,
    Checkbox,
    CircularProgress
} from 'ui/admin'
import CallSplitIcon from '@mui/icons-material/CallSplit'
import SyncIcon from '@mui/icons-material/Sync'
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward'
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward'
import UndoIcon from '@mui/icons-material/Undo'
import RestoreIcon from '@mui/icons-material/Restore'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import KeyIcon from '@mui/icons-material/Key'
import BranchSwitcher from './BranchSwitcher'
import GitCredentialDialog from './GitCredentialDialog'
import LastCommit from './LastCommit'
import Util from 'client/util/index.mjs'
import styled from '@emotion/styled'
import {client} from '../../middleware/graphql'
import {askLlm} from '../../util/llmChat.mjs'
import {
    GIT_COMMIT_MUTATION, GIT_PUSH_MUTATION, GIT_PULL_MUTATION, GIT_DISCARD_MUTATION, GIT_RESTORE_MUTATION, MAX_DELETE_NAMES,
    GIT_LOG_QUERY, GIT_DIFF_TEXT_QUERY, GIT_IGNORE_MUTATION, GIT_REPAIR_AMENDED_MUTATION,
    tr, notify, showError, errorMessage, gitCode, splitPath, isGitAuthError, isGitAmendedError
} from './util'
import {StyledRows, StyledEmpty, StyledDeleteList, gitMarkStyles} from './styles'
import {_t} from 'util/i18n.mjs'

/*
 * Git panel of the file browser (tab "Changes" of a space that is a git repository).
 * Server side: api/resolver/git.mjs. All changed files are selected by default; unchecked files are
 * remembered (excluded), so files that appear later are selected automatically.
 */

const MESSAGE_KEY = 'lunucGitMessage:'
// discarded files that can be restored (copies in the repository, see gitDiscard in api/resolver/git.mjs)
const DISCARDS_KEY = 'lunucGitDiscards:'
const MAX_DISCARDS = 10
// git gc removes unreferenced copies after about two weeks
const DISCARD_MAX_AGE = 13 * 24 * 60 * 60 * 1000

const readDiscards = (space) => {
    try {
        const list = JSON.parse(localStorage.getItem(DISCARDS_KEY + space)) || []
        return list.filter(d => Date.now() - d.time < DISCARD_MAX_AGE)
    } catch (e) {
        return []
    }
}
const storeDiscards = (space, list) => {
    try {
        localStorage.setItem(DISCARDS_KEY + space, JSON.stringify(list.slice(0, MAX_DISCARDS)))
    } catch (e) {
        // no storage -> only the undo of the notification
    }
    return list.slice(0, MAX_DISCARDS)
}

const readMessage = (space) => {
    try {
        return localStorage.getItem(MESSAGE_KEY + space) || ''
    } catch (e) {
        return ''
    }
}
const storeMessage = (space, message) => {
    try {
        if (message) {
            localStorage.setItem(MESSAGE_KEY + space, message)
        } else {
            localStorage.removeItem(MESSAGE_KEY + space)
        }
    } catch (e) {
        // no storage (private mode) -> the draft is not kept
    }
}

const StyledBranch = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    padding: '0.5rem 0.5rem 0.5rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    minHeight: '3rem',
    fontSize: '0.875rem',
    '& > svg': {fontSize: '1.125rem', color: theme.palette.text.secondary},
    '& [data-branch]': {
        display: 'inline-flex', alignItems: 'center', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        border: 0, background: 'none', color: theme.palette.text.primary, font: 'inherit', cursor: 'pointer', padding: '0 0 0 0.125rem',
        borderRadius: '4px', minWidth: 0, flexShrink: 1
    },
    '& [data-branch]:hover': {background: theme.palette.action.hover},
    '& [data-branch] > span': {overflow: 'hidden', textOverflow: 'ellipsis'},
    '& [data-branch] svg': {fontSize: '1.125rem', color: theme.palette.text.secondary},
    '& [data-upstream]': {
        flex: 1, minWidth: 0, color: theme.palette.text.secondary, fontSize: '0.75rem',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
    },
    '& [data-count]': {
        display: 'inline-flex', alignItems: 'center', fontSize: '0.75rem', fontVariantNumeric: 'tabular-nums',
        color: theme.palette.text.secondary, '& svg': {fontSize: '0.875rem'}
    }
}))

const StyledWarning = styled('div')(({theme}) => ({
    padding: '0.375rem 0.75rem',
    fontSize: '0.75rem',
    color: theme.palette.warning.main,
    borderBottom: `1px solid ${theme.palette.divider}`,
    wordBreak: 'break-word'
}))

const StyledFilesHeader = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    padding: '0 0.75rem 0 0.25rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    fontSize: '0.75rem',
    color: theme.palette.text.secondary,
    '& > span': {flex: 1}
}))

const StyledFile = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    minHeight: '2.25rem',
    padding: '0 0.75rem 0 0.25rem',
    cursor: 'pointer',
    userSelect: 'none',
    '&:hover': {background: theme.palette.action.hover},
    '&[data-selected="true"]': {background: theme.palette.action.selected},
    '&[data-deleted="true"]': {cursor: 'default'},
    '&[data-deleted="true"] [data-text] > div': {textDecoration: 'line-through'},
    '& [data-text]': {flex: 1, minWidth: 0, lineHeight: 1.2},
    // revert button: visible on hover (always on touch devices)
    '& [data-revert]': {opacity: 0, padding: '0.25rem'},
    '&:hover [data-revert], & [data-revert]:focus-visible': {opacity: 1},
    '@media (hover: none)': {'& [data-revert]': {opacity: 1}},
    '& [data-text] > div': {overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.875rem'},
    '& [data-text] > small': {
        display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        fontSize: '0.75rem', color: theme.palette.text.secondary, direction: 'rtl', textAlign: 'left'
    },
    ...gitMarkStyles(theme),
    '& [data-git]': {...gitMarkStyles(theme)['& [data-git]'], width: '1rem', textAlign: 'center', marginLeft: '0.5rem'}
}))

const StyledDiscards = styled('div')(({theme}) => ({
    borderTop: `1px solid ${theme.palette.divider}`,
    fontSize: '0.75rem',
    color: theme.palette.text.secondary,
    '& > button': {
        display: 'flex', alignItems: 'center', gap: '0.375rem', width: '100%', border: 0, background: 'none',
        color: 'inherit', font: 'inherit', cursor: 'pointer', padding: '0.5rem 0.75rem', textAlign: 'left'
    },
    '& > button:hover': {background: theme.palette.action.hover},
    '& > button svg': {fontSize: '1rem'},
    '& [data-entry]': {display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.125rem 0.5rem 0.125rem 2.125rem'},
    '& [data-entry] > span': {flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}
}))

const StyledCommit = styled('div')(({theme}) => ({
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    padding: '0.75rem',
    borderTop: `1px solid ${theme.palette.divider}`,
    '& [data-buttons]': {display: 'flex', gap: '0.5rem', flexWrap: 'wrap'},
    // ai button inside the message field (bottom right), relative to the input: independent of the theme's margins
    '& [data-ai]': {position: 'absolute', right: '0.375rem', bottom: '0.375rem', lineHeight: 0},
    '& textarea': {paddingRight: '1.5rem'},
    '& .MuiFormControlLabel-root': {margin: '-0.375rem 0', fontSize: '0.8125rem'},
    '& .MuiFormControlLabel-label': {fontSize: '0.8125rem'},
    '& [data-inline]': {padding: 0, border: 0},
    '& [data-buttons] > *': {flex: 1, whiteSpace: 'nowrap'}
}))

// ai commit message (client/util/llmChat.mjs)
const COMMIT_PROMPT = 'Write a git commit message for the changes of the user.\n' +
    'Rules: first line in English, imperative mood, at most 72 characters, no period at the end. ' +
    'If the change is not trivial: a blank line and up to 5 short bullet points ("- ..."). ' +
    'Reply with the commit message only: no explanation, no quotes, no code fences.'

const cleanMessage = (text) => text.replace(/^```[a-z]*\n?|```$/gm, '').trim()

const suggestMessage = async (diff, {onText, signal}) => {
    const message = cleanMessage(await askLlm(diff, {system: COMMIT_PROMPT, signal, onText: text => onText(cleanMessage(text))}))
    if (!message) throw new Error('system/llm: ' + tr('git.aiEmpty'))
    return message
}

// new folder: one entry "dir/" for all its files (git status --untracked-files=normal)
const isFolder = (file) => file.path.endsWith('/')

const formatTime = (time) => Util.formatDate(new Date(time), {year: undefined, second: undefined})

/*
 * onFilesChanged: files of the working tree changed (discard, branch switch, pull) -> the open editors reload
 */
// onInfo(path) / onReveal(path): context menu of a file (info dialog, show in the tree), path relative to the repository
// onOpenHistory: opens the history tab, onCommitted: commit / pull / branch switch done (history changed)
const GitPanel = ({space, status, loading, currentFile, onRefresh, onOpenFile, onDiscarded, onFilesChanged, onInfo, onReveal, onOpenHistory, onCommitted}) => {
    const [excluded, setExcluded] = useState(() => new Set())
    const [message, setMessage] = useState(() => readMessage(space))
    const [busy, setBusy] = useState(null)
    // files to reset to HEAD, waiting for the confirmation
    const [discard, setDiscard] = useState(null)
    const [discards, setDiscards] = useState(() => readDiscards(space))
    const [showDiscards, setShowDiscards] = useState(false)
    // amend: the commit replaces the last one
    const [amendChecked, setAmend] = useState(false)
    // a pushed commit is never amended (checked on the server too)
    const pushed = !!status && !!status.upstream && status.ahead === 0
    const amend = amendChecked && !pushed
    // context menu of a changed file {file, position}
    const [fileMenu, setFileMenu] = useState(null)
    // changes after a commit / pull / branch switch: the history loads again
    const [revision, setRevision] = useState(0)
    // token dialog: {reason, retry: 'push' | 'pull' | null}
    const [credential, setCredential] = useState(null)
    // a pushed commit was amended: 'push' | 'pull' (what failed), waiting for the confirmation to repair it
    const [amended, setAmended] = useState(null)
    useEffect(() => {
        if (revision && onCommitted) onCommitted()
    }, [revision])
    const messageRef = useRef(message)
    // running ai suggestion, stopped when the space changes or the panel is closed
    const aiRef = useRef(null)

    useEffect(() => {
        const draft = readMessage(space)
        messageRef.current = draft
        setMessage(draft)
        setExcluded(new Set())
        setDiscards(readDiscards(space))
        setShowDiscards(false)
        return () => aiRef.current && aiRef.current.abort()
    }, [space])

    const files = status ? status.files : []
    const selected = useMemo(() => files.filter(f => !excluded.has(f.path)), [files, excluded])
    const allSelected = files.length > 0 && selected.length === files.length

    const changeMessage = (value) => {
        messageRef.current = value
        setMessage(value)
        storeMessage(space, value)
    }

    const toggle = (file) => setExcluded(ex => {
        const next = new Set(ex)
        if (next.has(file.path)) {
            next.delete(file.path)
        } else {
            next.add(file.path)
        }
        return next
    })

    const toggleAll = () => setExcluded(allSelected ? new Set(files.map(f => f.path)) : new Set())

    const run = (key, promise) => {
        setBusy(key)
        return promise.then(result => {
            setBusy(null)
            onRefresh()
            return result
        }, e => {
            setBusy(null)
            onRefresh()
            throw e
        })
    }

    const commit = (push) => {
        const text = messageRef.current.trim()
        if (busy || (!selected.length && !amend)) return
        if (!text) {
            notify(tr('git.messageMissing'))
            return
        }
        // a rename needs the old path too, otherwise the old file stays in the repository
        const paths = selected.reduce((all, f) => f.origPath ? [...all, f.path, f.origPath] : [...all, f.path], [])
        run(push ? 'push' : 'commit', client.mutate({
            mutation: GIT_COMMIT_MUTATION,
            silent: true,
            variables: {space, paths, message: text, push: !!push, amend}
        })).then(response => {
            const result = response.data.gitCommit
            changeMessage('')
            setExcluded(new Set())
            setAmend(false)
            setRevision(r => r + 1)
            notify(tr(result.pushed ? 'git.committedPushed' : 'git.committed', {hash: result.commit ? result.commit.shortHash : ''}))
            if (result.pushError) {
                // the commit is done: after storing a token only the push is repeated
                remoteError(result.pushError, false)
            }
        }).catch(e => showError(tr('git.commitError', {message: errorMessage(e)})))
    }

    // pull or push without commit (busy key 'pushOnly': the commit button shows its own progress for 'push')
    // amend: the message of the last commit as starting point
    const toggleAmend = (checked) => {
        setAmend(checked)
        if (checked && !messageRef.current.trim()) {
            client.query({query: GIT_LOG_QUERY, fetchPolicy: 'no-cache', variables: {space, limit: 1}})
                .then(response => changeMessage(response.data.gitLog.headMessage || '')).catch(() => {})
        }
    }

    const generateMessage = () => {
        if (busy || !selected.length) return
        const paths = selected.reduce((all, f) => f.origPath ? [...all, f.path, f.origPath] : [...all, f.path], [])
        const controller = new AbortController(), {signal} = controller
        aiRef.current = controller
        setBusy('ai')
        client.query({query: GIT_DIFF_TEXT_QUERY, fetchPolicy: 'no-cache', variables: {space, paths}})
            // the text appears while it is written, only the complete one is stored
            .then(response => suggestMessage(response.data.gitDiffText || '', {signal, onText: text => !signal.aborted && text && setMessage(text)}))
            .then(text => !signal.aborted && changeMessage(text))
            .catch(e => {
                if (signal.aborted) return
                setMessage(messageRef.current)
                showError(tr('git.aiError', {message: errorMessage(e)}))
            })
            .finally(() => {
                aiRef.current = null
                setBusy(null)
            })
    }

    // adds the file or its folder to the .gitignore (untracked files only disappear from the list then)
    const ignore = (pattern) => {
        run('ignore', client.mutate({mutation: GIT_IGNORE_MUTATION, silent: true, variables: {space, pattern}})).then(response => {
            const result = response.data.gitIgnore
            notify(tr(result.status === 'exists' ? 'git.ignoreExists' : 'git.ignoreDone', {pattern: result.output || pattern}))
        }).catch(e => showError(errorMessage(e)))
    }

    const fileMenuItems = (file) => {
        const code = gitCode(file)
        // new folder (git status shows a folder with only new files as one entry "dir/")
        if (isFolder(file)) {
            const folder = file.path.replace(/\/$/, '')
            return [
                {name: tr('info.title'), icon: 'view', onClick: () => onInfo && onInfo(folder)},
                {name: tr('revealInTree'), icon: 'tree', onClick: () => onReveal && onReveal(folder)},
                {name: tr('git.ignoreFolder', {folder: file.path}), icon: 'visibilityOff', divider: true, onClick: () => ignore('/' + file.path)},
                {name: tr('git.discard'), icon: 'replay', danger: true, divider: true, onClick: () => setDiscard([file])}
            ]
        }
        const {dir, name} = splitPath('/' + file.path)
        const extension = name.lastIndexOf('.') > 0 ? '*' + name.substring(name.lastIndexOf('.')) : null
        return [
            {name: tr('info.title'), icon: 'view', onClick: () => onInfo && onInfo(file.path)},
            code !== 'D' && {name: tr('git.showDiff'), icon: 'source', onClick: () => onOpenFile(file)},
            code !== 'D' && {name: tr('revealInTree'), icon: 'tree', onClick: () => onReveal && onReveal(file.path)},
            code === 'U' && {name: tr('git.ignoreFile'), icon: 'visibilityOff', divider: true, onClick: () => ignore('/' + file.path)},
            code === 'U' && dir && {name: tr('git.ignoreFolder', {folder: dir.substring(1) + '/'}), icon: 'visibilityOff', onClick: () => ignore(dir + '/')},
            code === 'U' && extension && {name: tr('git.ignoreExtension', {pattern: extension}), icon: 'visibilityOff', onClick: () => ignore(extension)},
            {name: tr('git.discard'), icon: 'replay', danger: true, divider: true, onClick: () => setDiscard([file])}
        ]
    }

    const runDiscard = (toDiscard) => {
        // a rename needs the old path too (the old file is restored, the new one deleted)
        const paths = toDiscard.reduce((all, f) => f.origPath ? [...all, f.path, f.origPath] : [...all, f.path], [])
        run('discard', client.mutate({mutation: GIT_DISCARD_MUTATION, silent: true, variables: {space, paths}})).then(response => {
            const result = response.data.gitDiscard
            const entry = {
                time: Date.now(), space,
                files: result.backup.map(({path, hash, mode}) => ({path, hash, mode}))
            }
            setDiscards(storeDiscards(space, [entry, ...readDiscards(space)]))
            notify(toDiscard.length === 1 ? tr('git.discarded', {name: splitPath(toDiscard[0].path).name}) : tr('git.discardedMulti', {count: toDiscard.length}),
                {label: tr('git.undo'), onClick: () => restoreDiscard(entry)})
            if (onDiscarded) onDiscarded(result)
        }).catch(e => showError(tr('git.discardError', {message: errorMessage(e)})))
    }

    // writes the copies made before the discard back
    const restoreDiscard = (entry) => {
        client.mutate({mutation: GIT_RESTORE_MUTATION, silent: true, variables: {space: entry.space, files: entry.files}}).then(response => {
            const result = response.data.gitRestoreBackup
            const rest = readDiscards(entry.space).filter(d => d.time !== entry.time)
            const stored = storeDiscards(entry.space, rest)
            if (entry.space === space) {
                setDiscards(stored)
                onRefresh()
                if (onDiscarded) onDiscarded({restored: result.restored, removed: []})
            }
            if (result.restored.length) {
                notify(tr('git.restored', {count: result.restored.length}))
            }
            if (result.failed.length) {
                showError(tr('git.restoreFailed', {files: result.failed.join(', ')}))
            }
        }).catch(e => showError(tr('git.restoreError', {message: errorMessage(e)})))
    }

    // errors the panel can fix get a dialog
    const remoteError = (message, pull) => {
        const action = pull ? 'pull' : 'push'
        if (isGitAmendedError(message)) {
            setAmended(action)
            return
        }
        if (isGitAuthError(message)) {
            setCredential({reason: tr('git.credentialNeeded'), retry: action})
        }
        showError(tr(pull ? 'git.pullError' : 'git.pushError', {message}))
    }

    const repairAmended = (push) => {
        run('repair', client.mutate({mutation: GIT_REPAIR_AMENDED_MUTATION, silent: true, variables: {space}})).then(response => {
            setRevision(r => r + 1)
            notify(tr('git.amendedDone', {commit: response.data.gitRepairAmended.output}))
            if (push) remote(false)
        }).catch(e => showError(tr('git.amendedError', {message: errorMessage(e)})))
    }

    const remote = (pull) => {
        if (busy) return
        const field = pull ? 'gitPull' : 'gitPush'
        run(pull ? 'pull' : 'pushOnly', client.mutate({
            mutation: pull ? GIT_PULL_MUTATION : GIT_PUSH_MUTATION,
            silent: true,
            variables: {space}
        })).then(response => {
            const output = (response.data[field].output || '').trim()
            notify(tr(pull ? 'git.pullDone' : 'git.pushDone') + (output ? ': ' + output.split('\n').pop() : ''))
            if (pull) {
                setRevision(r => r + 1)
                if (onFilesChanged) onFilesChanged()
            }
        }).catch(e => remoteError(errorMessage(e), pull))
    }

    if (!status) {
        return <StyledRows><StyledEmpty>{loading ? <CircularProgress size={20}/> : tr('git.notLoaded')}</StyledEmpty></StyledRows>
    }

    const canPush = !status.detached && !status.initial && (status.ahead > 0 || !status.upstream)

    return <>
        <StyledBranch>
            <CallSplitIcon/>
            <BranchSwitcher space={space} status={status} disabled={!!busy} onSwitched={() => {
                setRevision(r => r + 1)
                onRefresh()
                if (onFilesChanged) onFilesChanged()
            }}/>
            <span data-upstream title={status.upstream || ''}>{status.upstream ? '→ ' + status.upstream : tr('git.noUpstream')}</span>
            {status.behind > 0 && <span data-count title={tr('git.behind', {count: status.behind})}><ArrowDownwardIcon/>{status.behind}</span>}
            {status.ahead > 0 && <span data-count title={tr('git.ahead', {count: status.ahead})}><ArrowUpwardIcon/>{status.ahead}</span>}
            {(loading || busy === 'pull' || busy === 'pushOnly') && <CircularProgress size={16}/>}
            <Tooltip title={tr('git.fetch')}>
                <span><IconButton size="small" aria-label={tr('git.fetch')} disabled={!!busy}
                                  onClick={() => onRefresh(true)}><SyncIcon fontSize="small"/></IconButton></span>
            </Tooltip>
            {status.vcs === 'git' && <Tooltip title={tr('git.credential')}>
                <span><IconButton size="small" aria-label={tr('git.credential')} disabled={!!busy}
                                  onClick={() => setCredential({reason: null, retry: null})}><KeyIcon fontSize="small"/></IconButton></span>
            </Tooltip>}
            {status.upstream && <Tooltip title={tr('git.pull')}>
                <span><IconButton size="small" aria-label={tr('git.pull')} disabled={!!busy}
                                  color={status.behind > 0 ? 'primary' : 'default'}
                                  onClick={() => remote(true)}><ArrowDownwardIcon fontSize="small"/></IconButton></span>
            </Tooltip>}
            {canPush && <Tooltip title={tr('git.push')}>
                <span><IconButton size="small" aria-label={tr('git.push')} disabled={!!busy} color="primary"
                                  onClick={() => remote(false)}><ArrowUpwardIcon fontSize="small"/></IconButton></span>
            </Tooltip>}
        </StyledBranch>

        {status.fetchError && <StyledWarning>
            {tr('git.fetchError', {message: status.fetchError})}
            {status.vcs === 'git' && isGitAuthError(status.fetchError) && <> <a href="#" onClick={(e) => {
                e.preventDefault()
                setCredential({reason: null, retry: null})
            }}>{tr('git.credentialAdd')}</a></>}
        </StyledWarning>}

        {files.length > 0 && <StyledFilesHeader>
            <Checkbox size="small" checked={allSelected} indeterminate={selected.length > 0 && !allSelected}
                      onChange={toggleAll} inputProps={{'aria-label': tr('selectAll')}}/>
            <span>{tr('git.changes', {count: files.length})}</span>
            <Tooltip title={tr('git.discardSelected', {count: selected.length})}>
                <span><IconButton size="small" aria-label={tr('git.discardSelected', {count: selected.length})}
                                  disabled={!!busy || !selected.length}
                                  onClick={() => setDiscard(selected)}><UndoIcon fontSize="small"/></IconButton></span>
            </Tooltip>
        </StyledFilesHeader>}

        <StyledRows>
            {files.length ? files.map(file => {
                const code = gitCode(file)
                const deleted = code === 'D'
                const folder = isFolder(file)
                const {dir, name} = splitPath(file.path.replace(/\/$/, ''))
                return <StyledFile key={file.path}
                                   data-selected={currentFile === '/' + file.path}
                                   data-deleted={deleted}
                                   title={folder ? tr('git.newFolder', {folder: file.path}) : file.origPath ? file.origPath + ' → ' + file.path : file.path}
                                   onClick={() => {
                                       // a new folder has no diff: it is shown in the tree
                                       if (folder) onReveal && onReveal(file.path.replace(/\/$/, ''))
                                       else if (!deleted) onOpenFile(file)
                                   }}
                                   onContextMenu={(e) => {
                                       e.preventDefault()
                                       setFileMenu({file, position: {left: e.clientX + 2, top: e.clientY - 6}})
                                   }}>
                    <Checkbox size="small" checked={!excluded.has(file.path)}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggle(file)}
                              inputProps={{'aria-label': tr('select')}}/>
                    <div data-text>
                        <div>{name}{folder ? '/' : ''}</div>
                        {dir && <small>{'‎' + dir.substring(1)}</small>}
                    </div>
                    <Tooltip title={tr('git.discard')}>
                        <IconButton data-revert size="small" aria-label={tr('git.discard')} disabled={!!busy}
                                    onClick={(e) => {
                                        e.stopPropagation()
                                        setDiscard([file])
                                    }}><UndoIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <span data-git={code} title={tr('git.code.' + code)}>{code}</span>
                </StyledFile>
            }) : <>
                <StyledEmpty>{loading ? <CircularProgress size={20}/> : tr('git.clean')}</StyledEmpty>
                {!loading && status.vcs === 'git' && <LastCommit space={space} status={status}/>}
            </>}
            {status.truncated && <StyledEmpty>{tr('git.truncated')}</StyledEmpty>}
        </StyledRows>

        {discards.length > 0 && <StyledDiscards>
            <button type="button" onClick={() => setShowDiscards(s => !s)} aria-expanded={showDiscards}>
                <RestoreIcon/>{tr('git.recentDiscards', {count: discards.length})}
            </button>
            {showDiscards && discards.map(entry => <div data-entry key={entry.time}
                                                         title={entry.files.map(f => f.path).join('\n')}>
                <span>{formatTime(entry.time)} · {entry.files.length === 1 ? entry.files[0].path : tr('git.filesCount', {count: entry.files.length})}</span>
                <SimpleButton size="small" disabled={!!busy} onClick={() => restoreDiscard(entry)}>{tr('git.restore')}</SimpleButton>
            </div>)}
        </StyledDiscards>}

        {onOpenHistory && <StyledDiscards>
            <button type="button" onClick={onOpenHistory}><AccountTreeIcon/>{tr('history.open')}</button>
        </StyledDiscards>}

        <StyledCommit>
            <TextField size="small" fullWidth multiline minRows={2} maxRows={8}
                       placeholder={tr('git.messagePlaceholder')}
                       value={message}
                       onChange={(e) => changeMessage(e.target.value)}
                       onKeyDown={(e) => {
                           if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                               e.preventDefault()
                               commit(e.shiftKey)
                           }
                       }}
                       slotProps={{input: {
                           readOnly: busy === 'ai',
                           endAdornment: <Tooltip title={tr('git.aiMessage')}>
                               <span data-ai><IconButton size="small" aria-label={tr('git.aiMessage')} disabled={!!busy || !selected.length}
                                                         onClick={generateMessage}>
                                   {busy === 'ai' ? <CircularProgress size={16}/> : <AutoAwesomeIcon fontSize="small"/>}
                               </IconButton></span>
                           </Tooltip>
                       }}}/>
            {!status.initial && <Tooltip title={pushed ? tr('git.amendPushed') : ''}>
                <FormControlLabel disabled={pushed}
                                  control={<Checkbox size="small" checked={amend} onChange={(e) => toggleAmend(e.target.checked)}/>}
                                  label={tr('git.amend')}/>
            </Tooltip>}
            <div data-buttons>
                <SimpleButton variant="contained" size="small"
                              disabled={!!busy || (!selected.length && !amend) || !message.trim()}
                              onClick={() => commit(false)}>
                    {busy === 'commit' ? <CircularProgress size={16} color="inherit"/> :
                        amend ? tr('git.amendButton', {count: selected.length}) : tr('git.commit', {count: selected.length})}
                </SimpleButton>
                {!status.detached && !amend && <SimpleButton variant="outlined" size="small"
                                                   disabled={!!busy || !selected.length || !message.trim()}
                                                   onClick={() => commit(true)}>
                    {busy === 'push' ? <CircularProgress size={16} color="inherit"/> : tr('git.commitPush')}
                </SimpleButton>}
            </div>
        </StyledCommit>

        {fileMenu && <SimpleMenu open={fileMenu.position} anchorReference="anchorPosition" anchorPosition={fileMenu.position}
                                 onClose={() => setFileMenu(null)} noButton items={fileMenuItems(fileMenu.file)}/>}

        {discard && <SimpleDialog open title={tr('git.discardTitle')}
                                  onClose={(e) => {
                                      const toDiscard = discard
                                      setDiscard(null)
                                      if (e.key === 'yes') runDiscard(toDiscard)
                                  }}
                                  actions={[{key: 'no', label: _t('core.cancel'), type: 'primary'}, {key: 'yes', label: tr('git.discard')}]}>
            {discard.length === 1 ? tr('git.discardText', {name: discard[0].path}) : tr('git.discardTextMulti', {count: discard.length})}
            {discard.length > 1 && <StyledDeleteList>
                {discard.slice(0, MAX_DELETE_NAMES).map(f => <li key={f.path}>{f.path}</li>)}
                {discard.length > MAX_DELETE_NAMES && <li>{tr('andMore', {count: discard.length - MAX_DELETE_NAMES})}</li>}
            </StyledDeleteList>}
            {discard.some(f => f.index === '?' || f.index === 'A' || f.index === 'R') &&
                <p style={{marginBottom: 0}}><strong>{tr('git.discardNewFiles')}</strong></p>}
        </SimpleDialog>}

        {amended && <SimpleDialog open title={tr('git.amendedTitle')} maximizable={false}
                                  onClose={(e) => {
                                      const push = amended === 'push'
                                      setAmended(null)
                                      if (e.key === 'yes') repairAmended(push)
                                  }}
                                  actions={[{key: 'no', label: _t('core.cancel')},
                                      {key: 'yes', label: tr(amended === 'push' ? 'git.amendedRepairPush' : 'git.amendedRepair'), type: 'primary'}]}>
            {tr('git.amendedText')}
        </SimpleDialog>}

        {credential && <GitCredentialDialog space={space} reason={credential.reason}
                                            onClose={() => setCredential(null)}
                                            onSaved={() => {
                                                if (credential.retry) remote(credential.retry === 'pull')
                                                else onRefresh(true)
                                            }}/>}
    </>
}

export default memo(GitPanel)
