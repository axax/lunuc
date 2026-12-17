import React, {useState, useEffect, useRef} from 'react'
import styled from '@emotion/styled'
import {client} from '../../middleware/graphql'
import {GIT_LOG_QUERY, GIT_COMMIT_FILES_QUERY, tr} from './util'
import {gitMarkStyles} from './styles'

/*
 * Shown in the git panel when there is nothing to commit: the last commit (message, time, author,
 * files on demand) and whether it is pushed - so you see at a glance that nothing is open.
 * Loaded again with every new status (after a commit, pull, push, fetch, branch switch).
 */

const StyledLastCommit = styled('div')(({theme}) => ({
    margin: '0.5rem 0.75rem 1rem', padding: '0.625rem 0.75rem', borderRadius: 6,
    border: '1px solid ' + theme.palette.divider, fontSize: '0.8125rem',
    '& [data-label]': {fontSize: '0.6875rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: theme.palette.text.secondary},
    '& [data-subject]': {fontWeight: 600, margin: '0.25rem 0', wordBreak: 'break-word'},
    '& [data-meta]': {color: theme.palette.text.secondary, fontSize: '0.75rem'},
    '& [data-hash]': {fontFamily: 'monospace'},
    '& [data-push]': {marginTop: '0.375rem', fontSize: '0.75rem', fontWeight: 600},
    '& [data-push="pending"]': {color: theme.palette.warning.main},
    '& [data-push="done"]': {color: theme.palette.success.main},
    '& button[data-toggle]': {
        border: 0, background: 'none', padding: 0, marginTop: '0.375rem', cursor: 'pointer',
        color: theme.palette.primary.main, fontSize: '0.75rem'
    },
    '& ul': {listStyle: 'none', margin: '0.375rem 0 0', padding: 0, maxHeight: '14rem', overflow: 'auto'},
    '& li': {display: 'flex', gap: '0.5rem', padding: '0.125rem 0', fontSize: '0.75rem', ...gitMarkStyles(theme)},
    '& li [data-git]': {marginLeft: 0, width: '0.75rem', textAlign: 'center', flexShrink: 0},
    '& li span[data-path]': {overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left'}
}))

const UNITS = [['year', 365 * 86400], ['month', 30 * 86400], ['week', 7 * 86400], ['day', 86400], ['hour', 3600], ['minute', 60]]

// "vor 6 Minuten" / "6 minutes ago"
const relativeTime = (date) => {
    const seconds = (new Date(date).getTime() - Date.now()) / 1000
    try {
        const format = new Intl.RelativeTimeFormat(_app_.lang || undefined, {numeric: 'auto'})
        for (const [unit, size] of UNITS) {
            if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit)
        }
        return format.format(0, 'minute')
    } catch (e) {
        return new Date(date).toLocaleString()
    }
}

const LastCommit = ({space, status}) => {
    const [commit, setCommit] = useState(null)
    const [files, setFiles] = useState(null)
    const [open, setOpen] = useState(false)
    const hashRef = useRef(null)

    useEffect(() => {
        let active = true
        if (status.initial) {
            setCommit(null)
            return
        }
        client.query({query: GIT_LOG_QUERY, fetchPolicy: 'no-cache', variables: {space, limit: 1}}).then(response => {
            const last = response.data.gitLog && response.data.gitLog.commits && response.data.gitLog.commits[0]
            if (!active) return
            const hash = last ? last.hash : null
            if (hash !== hashRef.current) {
                // another commit: its files are loaded again when opened
                hashRef.current = hash
                setFiles(null)
                setOpen(false)
            }
            setCommit(last || null)
        }).catch(() => active && setCommit(null))
        return () => { active = false }
    }, [space, status])

    const toggleFiles = () => {
        if (!open && !files) {
            client.query({query: GIT_COMMIT_FILES_QUERY, fetchPolicy: 'no-cache', variables: {space, hash: commit.hash}})
                .then(response => setFiles(response.data.gitCommitFiles || []))
                .catch(() => setFiles([]))
        }
        setOpen(o => !o)
    }

    if (!commit) {
        return null
    }

    // without upstream nothing can be said about pushing
    const push = status.upstream && (status.ahead > 0 ?
        <div data-push="pending">↑ {tr('git.ahead', {count: status.ahead})}</div> :
        <div data-push="done">✓ {tr('git.lastCommitPushed', {upstream: status.upstream})}</div>)

    return <StyledLastCommit>
        <div data-label>{tr('git.lastCommit')}</div>
        <div data-subject>{commit.subject}</div>
        <div data-meta title={new Date(commit.date).toLocaleString()}>
            <span data-hash>{commit.shortHash}</span> · {relativeTime(commit.date)}{commit.author ? ' · ' + commit.author : ''}
        </div>
        {push}
        <button type="button" data-toggle onClick={toggleFiles} aria-expanded={open}>
            {open ? '▾' : '▸'} {files ? tr('git.filesCount', {count: files.length}) : tr('git.lastCommitFiles')}
        </button>
        {open && files && <ul>
            {files.map(file => {
                const code = file.status === 'T' ? 'M' : file.status
                return <li key={file.path} title={file.origPath ? file.origPath + ' → ' + file.path : file.path}>
                    <span data-git={code}>{code}</span><span data-path>{'‎' + file.path}</span>
                </li>
            })}
        </ul>}
    </StyledLastCommit>
}

export default LastCommit
