import React, {useState, useEffect} from 'react'
import {SimpleDialog, SimpleButton, CircularProgress, IconButton, Tooltip} from 'ui/admin'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import styled from '@emotion/styled'
import Util from 'client/util/index.mjs'
import {formatBytes} from 'client/util/format.mjs'
import {client} from '../../middleware/graphql'
import {FILE_INFO_QUERY, tr, notify, errorMessage, formatAgo} from './util'

/*
 * details of a file or folder (context menu "Info"): path, size, dates, permissions, owner, type,
 * lines / line ending of text files, image size, git status and last commit. Server: fileInfo in api/resolver/files.mjs
 */

const StyledTable = styled('dl')(({theme}) => ({
    display: 'grid',
    gridTemplateColumns: 'minmax(8rem, max-content) minmax(0, 1fr)',
    gap: '0.375rem 1.5rem',
    margin: 0,
    fontSize: '0.875rem',
    '& dt': {color: theme.palette.text.secondary},
    '& dd': {margin: 0, wordBreak: 'break-word', display: 'flex', alignItems: 'center', gap: '0.25rem', flexWrap: 'wrap'},
    '& dd small': {color: theme.palette.text.secondary},
    '& code': {fontSize: '0.8125rem'},
    '& [data-section]': {
        gridColumn: '1 / -1', marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: `1px solid ${theme.palette.divider}`,
        fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: theme.palette.text.secondary
    }
}))

const copy = (text) => {
    try {
        navigator.clipboard.writeText(text).then(() => notify(tr('info.copied')))
    } catch (e) {
        // no clipboard (http): nothing to do
    }
}

const formatDate = (time) => time ? <>
    {Util.formatDate(new Date(time))} <small>({formatAgo(time)})</small>
</> : '–'

// porcelain status (XY) as text
const statusText = (status) => {
    if (!status) return tr('info.git.clean')
    if (status === '??') return tr('git.code.U')
    if (status === '!!') return tr('info.git.ignored')
    const parts = []
    if (status[0] !== ' ') parts.push(tr('info.git.staged', {code: status[0]}))
    if (status[1] !== ' ') parts.push(tr('info.git.unstaged', {code: status[1]}))
    return parts.join(', ')
}

const FileInfoDialog = ({space, path, onClose}) => {
    const [info, setInfo] = useState(null)
    const [error, setError] = useState(null)
    const [sizeLoading, setSizeLoading] = useState(false)

    const load = (dirSize) => client.query({query: FILE_INFO_QUERY, fetchPolicy: 'no-cache', variables: {space, path, dirSize: !!dirSize}})
        .then(response => setInfo(response.data.fileInfo))
        .catch(e => setError(errorMessage(e)))

    useEffect(() => {
        load(false)
    }, [space, path])

    const row = (label, value) => value !== null && value !== undefined && value !== '' ? [
        <dt key={label + 't'}>{label}</dt>, <dd key={label + 'd'}>{value}</dd>
    ] : null

    let body
    if (error) {
        body = error
    } else if (!info) {
        body = <CircularProgress size={24}/>
    } else {
        const isFolder = info.type === 'dir' || info.targetType === 'dir'
        const git = info.git
        body = <StyledTable>
            {row(tr('info.path'), <>
                <code>{info.absPath}</code>
                <Tooltip title={tr('info.copyPath')}>
                    <IconButton size="small" aria-label={tr('info.copyPath')} onClick={() => copy(info.absPath)}><ContentCopyIcon fontSize="inherit"/></IconButton>
                </Tooltip>
            </>)}
            {row(tr('info.type'), tr('info.types.' + (isFolder ? 'dir' : info.type === 'link' ? 'link' : info.type)) + (info.mime ? ' · ' + info.mime : ''))}
            {info.target && row(tr('info.target'), <>{info.target}{info.targetType === 'broken' && <small>({tr('brokenLink')})</small>}</>)}
            {isFolder ? <>
                {row(tr('info.entries'), info.entries)}
                {row(tr('size'), info.dirSize !== null && info.dirSize !== undefined ? formatBytes(info.dirSize) :
                    <SimpleButton size="small" disabled={sizeLoading} onClick={() => {
                        setSizeLoading(true)
                        load(true).finally(() => setSizeLoading(false))
                    }}>{sizeLoading ? <CircularProgress size={14}/> : tr('info.computeSize')}</SimpleButton>)}
            </> : row(tr('size'), <>{formatBytes(info.size || 0)} <small>({(info.size || 0).toLocaleString()} Bytes)</small></>)}
            {row(tr('info.dimensions'), info.width ? info.width + ' × ' + info.height + ' px' : null)}
            {row(tr('info.lines'), info.lines !== null && info.lines !== undefined ? info.lines.toLocaleString() : null)}
            {row(tr('info.encoding'), [info.encoding, info.lineEnding].filter(x => x).join(' · '))}

            <div data-section>{tr('info.permissionsSection')}</div>
            {row(tr('info.permissions'), <><code>{info.permissions}</code><small>({info.mode})</small></>)}
            {row(tr('info.owner'), info.owner)}

            <div data-section>{tr('info.dates')}</div>
            {row(tr('modified'), formatDate(info.modified))}
            {info.created ? row(tr('info.created'), formatDate(info.created)) : null}
            {row(tr('info.accessed'), formatDate(info.accessed))}
            {row(tr('info.changed'), formatDate(info.changed))}

            {git && <>
                <div data-section>{tr('info.vcs')}</div>
                {row(tr('info.git.status'), git.ignored ? tr('info.git.ignored') : !git.tracked && git.status === '??' ? tr('git.code.U') :
                    statusText(git.status))}
                {git.tracked && row(tr('info.git.commits'), git.commits)}
                {git.lastCommit && row(tr('info.git.lastCommit'), <>
                    <span>{git.lastCommit.subject}</span>
                    <small>{git.lastCommit.shortHash} · {git.lastCommit.author} · {formatAgo(new Date(git.lastCommit.date).getTime())}</small>
                </>)}
            </>}
        </StyledTable>
    }

    return <SimpleDialog open fullWidth maxWidth="sm" title={info ? info.name : tr('info.title')} onClose={onClose}
                         actions={[{key: 'close', label: tr('shortcuts.close'), type: 'primary'}]}>
        {body}
    </SimpleDialog>
}

export default FileInfoDialog
