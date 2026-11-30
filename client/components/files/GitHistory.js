import React, {useState, useEffect} from 'react'
import {SimpleDialog, SimpleButton, CircularProgress} from 'ui/admin'
import HistoryIcon from '@mui/icons-material/History'
import styled from '@emotion/styled'
import {client} from '../../middleware/graphql'
import {
    GIT_LOG_QUERY, GIT_COMMIT_FILES_QUERY, GIT_BASE_QUERY,
    tr, splitPath, formatAgo, errorMessage, CodeEditor, editorType
} from './util'
import {gitMarkStyles} from './styles'

/*
 * History of the git panel: the last commits, a click shows the changed files of the commit,
 * a click on a file its diff against the parent commit (read only).
 */

const PAGE_SIZE = 30

const StyledHistory = styled('div')(({theme}) => ({
    borderTop: `1px solid ${theme.palette.divider}`,
    fontSize: '0.75rem',
    color: theme.palette.text.secondary,
    '& > button': {
        display: 'flex', alignItems: 'center', gap: '0.375rem', width: '100%', border: 0, background: 'none',
        color: 'inherit', font: 'inherit', cursor: 'pointer', padding: '0.5rem 0.75rem', textAlign: 'left'
    },
    '& > button:hover': {background: theme.palette.action.hover},
    '& > button svg': {fontSize: '1rem'},
    '& [data-list]': {maxHeight: '18rem', overflowY: 'auto', paddingBottom: '0.25rem'},
    '& [data-commit]': {padding: '0.25rem 0.75rem 0.25rem 2.125rem', cursor: 'pointer', lineHeight: 1.3},
    '& [data-commit]:hover': {background: theme.palette.action.hover},
    '& [data-commit][data-open="true"]': {background: theme.palette.action.selected},
    '& [data-commit] > div': {color: theme.palette.text.primary, fontSize: '0.8125rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-file]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.125rem 0.75rem 0.125rem 2.75rem', cursor: 'pointer',
        overflow: 'hidden', whiteSpace: 'nowrap'
    },
    '& [data-file]:hover': {background: theme.palette.action.hover, color: theme.palette.text.primary},
    '& [data-file] > span:last-of-type': {overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left'},
    ...gitMarkStyles(theme),
    '& [data-git]': {...gitMarkStyles(theme)['& [data-git]'], marginLeft: 0, width: '0.75rem'},
    '& [data-more]': {padding: '0.25rem 0.75rem 0.25rem 2.125rem'}
}))

// letter of a status of git diff-tree (A, M, D, R, C, T) like gitCode of the panel
const statusCode = (status) => status === 'T' ? 'M' : status

const CommitDiff = ({space, commit, file, onClose}) => {
    const [texts, setTexts] = useState(null)
    useEffect(() => {
        const load = (ref, p) => client.query({query: GIT_BASE_QUERY, fetchPolicy: 'no-cache', variables: {space, path: p, ref}})
            .then(response => response.data.gitFileBase)
        Promise.all([
            file.status === 'A' ? null : load(commit.hash + '^', file.origPath || file.path),
            file.status === 'D' ? null : load(commit.hash, file.path)
        ]).then(([before, after]) => setTexts({before, after})).catch(e => setTexts({error: errorMessage(e)}))
    }, [space, commit.hash, file.path])

    const {name} = splitPath('/' + file.path)
    let body
    if (!texts) {
        body = <CircularProgress size={24}/>
    } else if (texts.error) {
        body = texts.error
    } else if ([texts.before, texts.after].some(t => t && (t.binary || t.tooLarge))) {
        body = tr('git.diffBinary')
    } else {
        body = <CodeEditor identifier={'commitdiff-' + commit.hash + '-' + file.path} lineNumbers readOnly mergeView mergeUnified
                           mergeLabels={[commit.shortHash + '^', commit.shortHash]} type={editorType(name)}
                           style={{height: '65vh'}}
                           mergeValue={texts.after ? texts.after.content || '' : ''}>{texts.before ? texts.before.content || '' : ''}</CodeEditor>
    }
    return <SimpleDialog open fullWidth maxWidth="lg" title={file.path + ' · ' + commit.shortHash + ' ' + commit.subject}
                         onClose={onClose} actions={[{key: 'close', label: tr('shortcuts.close'), type: 'primary'}]}>
        {body}
    </SimpleDialog>
}

const GitHistory = ({space, revision}) => {
    const [open, setOpen] = useState(false)
    const [commits, setCommits] = useState(null)
    const [more, setMore] = useState(false)
    const [selected, setSelected] = useState(null)
    const [files, setFiles] = useState({})
    const [diff, setDiff] = useState(null)

    const load = (skip) => client.query({query: GIT_LOG_QUERY, fetchPolicy: 'no-cache', variables: {space, limit: PAGE_SIZE, skip}})
        .then(response => {
            const page = response.data.gitLog.commits
            setCommits(c => skip ? [...(c || []), ...page] : page)
            setMore(page.length === PAGE_SIZE)
        }).catch(() => setCommits(c => c || []))

    // loaded when opened, again after a commit / pull (revision)
    useEffect(() => {
        if (open) load(0)
    }, [open, space, revision])

    useEffect(() => {
        setSelected(null)
        setFiles({})
    }, [space])

    const toggleCommit = (commit) => {
        if (selected === commit.hash) {
            setSelected(null)
            return
        }
        setSelected(commit.hash)
        if (!files[commit.hash]) {
            client.query({query: GIT_COMMIT_FILES_QUERY, fetchPolicy: 'no-cache', variables: {space, hash: commit.hash}})
                .then(response => setFiles(f => ({...f, [commit.hash]: response.data.gitCommitFiles})))
                .catch(() => setFiles(f => ({...f, [commit.hash]: []})))
        }
    }

    return <StyledHistory>
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}>
            <HistoryIcon/>{tr('git.history')}
        </button>
        {open && <div data-list>
            {!commits ? <div data-more><CircularProgress size={14}/></div> :
                !commits.length ? <div data-more>{tr('git.noCommits')}</div> :
                    commits.map(commit => <React.Fragment key={commit.hash}>
                        <div data-commit data-open={selected === commit.hash} title={commit.hash}
                             onClick={() => toggleCommit(commit)}>
                            <div>{commit.subject}</div>
                            {commit.shortHash} · {commit.author} · {formatAgo(new Date(commit.date).getTime())}
                        </div>
                        {selected === commit.hash && (!files[commit.hash] ? <div data-more><CircularProgress size={14}/></div> :
                            files[commit.hash].map(file => <div data-file key={file.path}
                                                                title={file.origPath ? file.origPath + ' → ' + file.path : file.path}
                                                                onClick={() => setDiff({commit, file})}>
                                <span data-git={statusCode(file.status)}>{statusCode(file.status)}</span>
                                <span>{'‎' + file.path}</span>
                            </div>))}
                    </React.Fragment>)}
            {commits && more && <div data-more>
                <SimpleButton size="small" onClick={() => load(commits.length)}>{tr('git.loadMore')}</SimpleButton>
            </div>}
        </div>}
        {diff && <CommitDiff space={space} commit={diff.commit} file={diff.file} onClose={() => setDiff(null)}/>}
    </StyledHistory>
}

export default GitHistory
