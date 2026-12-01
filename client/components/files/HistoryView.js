import React, {useState, useEffect, useMemo, useRef, useCallback} from 'react'
import {SimpleDialog, SimpleButton, CircularProgress, IconButton, Tooltip} from 'ui/admin'
import RefreshIcon from '@mui/icons-material/Refresh'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import CallSplitIcon from '@mui/icons-material/CallSplit'
import LocalOfferIcon from '@mui/icons-material/LocalOffer'
import CloudIcon from '@mui/icons-material/Cloud'
import FolderIcon from '@mui/icons-material/Folder'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import SearchIcon from '@mui/icons-material/Search'
import styled from '@emotion/styled'
import Util from 'client/util/index.mjs'
import {_t} from 'util/i18n.mjs'
import {client} from '../../middleware/graphql'
import {
    GIT_GRAPH_QUERY, GIT_BRANCHES_QUERY, GIT_COMMIT_FILES_QUERY, GIT_BASE_QUERY, GIT_CHECKOUT_MUTATION,
    tr, notify, showError, errorMessage, formatAgo, splitPath, CodeEditor, editorType, HISTORY_PATH
} from './util'
import {gitMarkStyles} from './styles'
import {layoutGraph, laneColor} from './graphLayout'

/*
 * History of a repository (git / mercurial) like SourceTree: branches on the left (folders by "/",
 * click = only this branch, double click = check out), the commits with the graph, below the details of the
 * selected commit (message, parents, files, diff). Opened as tab (path HISTORY_PATH) of the file browser.
 * Server: gitGraph / gitBranches / gitCommitFiles in api/resolver/git.mjs (adapters api/util/vcs/).
 */

export {HISTORY_PATH}

const PAGE_SIZE = 150
const ROW_HEIGHT = 28
const LANE_WIDTH = 14
const MAX_GRAPH_LANES = 24

// ─── styles ─────────────────────────────────────────────────────────────────

const StyledView = styled('div')(({theme}) => ({
    flex: 1,
    minHeight: 0,
    display: 'grid',
    gridTemplateColumns: 'minmax(11rem, 15rem) minmax(0, 1fr)',
    fontSize: '0.8125rem',
    '& > aside': {
        borderRight: `1px solid ${theme.palette.divider}`, display: 'flex', flexDirection: 'column', minHeight: 0,
        background: theme.palette.action.hover
    },
    '& > main': {display: 'grid', gridTemplateRows: 'minmax(8rem, 1.2fr) minmax(8rem, 1fr)', minHeight: 0, minWidth: 0}
}))

const StyledSidebar = styled('div')(({theme}) => ({
    overflowY: 'auto',
    flex: 1,
    padding: '0.25rem 0 0.5rem',
    '& [data-section]': {
        display: 'flex', alignItems: 'center', gap: '0.375rem', padding: '0.625rem 0.75rem 0.25rem',
        fontSize: '0.6875rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: theme.palette.text.secondary,
        cursor: 'pointer', userSelect: 'none'
    },
    '& [data-section] svg': {fontSize: '0.875rem'},
    '& [data-node]': {
        display: 'flex', alignItems: 'center', gap: '0.25rem', padding: '0.1875rem 0.5rem', cursor: 'pointer',
        whiteSpace: 'nowrap', userSelect: 'none', minWidth: 0
    },
    '& [data-node]:hover': {background: theme.palette.action.hover},
    '& [data-node][data-selected="true"]': {background: theme.palette.primary.main, color: theme.palette.primary.contrastText},
    '& [data-node] > span': {overflow: 'hidden', textOverflow: 'ellipsis'},
    '& [data-node] svg': {fontSize: '0.875rem', flexShrink: 0, opacity: 0.7},
    '& [data-node] svg[data-open="true"]': {transform: 'rotate(90deg)'},
    '& [data-dot]': {width: '0.5rem', height: '0.5rem', borderRadius: '50%', background: theme.palette.primary.main, flexShrink: 0},
    '& [data-node][data-selected="true"] [data-dot]': {background: theme.palette.primary.contrastText},
    '& [data-current="true"] > span': {fontWeight: 700},
    '& [data-closed="true"]': {opacity: 0.55}
}))

const StyledFilter = styled('div')(({theme}) => ({
    display: 'flex', alignItems: 'center', gap: '0.375rem', padding: '0.375rem 0.5rem',
    borderBottom: `1px solid ${theme.palette.divider}`, color: theme.palette.text.secondary,
    '& input': {flex: 1, minWidth: 0, border: 0, outline: 'none', background: 'none', font: 'inherit', color: theme.palette.text.primary}
}))

const StyledLog = styled('div')(({theme}) => ({
    display: 'flex', flexDirection: 'column', minHeight: 0, borderBottom: `1px solid ${theme.palette.divider}`,
    '& [data-head]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.25rem 0.5rem 0.25rem 0.75rem',
        borderBottom: `1px solid ${theme.palette.divider}`, minHeight: '2.25rem'
    },
    '& [data-head] > strong': {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-rows]': {flex: 1, overflow: 'auto', minHeight: 0},
    '& [data-row]': {
        display: 'grid', gridTemplateColumns: 'var(--graph-width) minmax(0, 1fr) minmax(5rem, 9rem) minmax(5rem, 8rem) 5.5rem',
        alignItems: 'center', height: ROW_HEIGHT, paddingRight: '0.5rem', cursor: 'pointer', whiteSpace: 'nowrap'
    },
    '& [data-row]:hover': {background: theme.palette.action.hover},
    '& [data-row][data-selected="true"]': {background: theme.palette.action.selected},
    '& [data-row] > svg': {display: 'block'},
    '& [data-row] > span': {overflow: 'hidden', textOverflow: 'ellipsis', paddingRight: '0.75rem'},
    '& [data-row] > span[data-meta]': {color: theme.palette.text.secondary, fontSize: '0.75rem'},
    '& [data-row] > span[data-hash]': {fontFamily: 'monospace', fontSize: '0.75rem', color: theme.palette.text.secondary},
    '& [data-row][data-merge="true"] [data-subject]': {color: theme.palette.text.secondary},
    '& [data-ref]': {
        display: 'inline-flex', alignItems: 'center', gap: '0.25rem', marginRight: '0.375rem', padding: '0 0.375rem',
        borderRadius: '4px', fontSize: '0.75rem', lineHeight: '1.25rem', border: '1px solid', verticalAlign: 'middle'
    },
    '& [data-ref] svg': {fontSize: '0.75rem'},
    '& [data-ref][data-current="true"]': {fontWeight: 700},
    '& [data-ref][data-type="tag"], & [data-ref][data-type="bookmark"]': {borderStyle: 'dashed'},
    '& [data-ref][data-closed="true"]': {opacity: 0.6, textDecoration: 'line-through'},
    '& [data-more]': {padding: '0.5rem', textAlign: 'center'}
}))

const StyledDetails = styled('div')(({theme}) => ({
    display: 'grid',
    gridTemplateColumns: 'minmax(14rem, 22rem) minmax(0, 1fr)',
    minHeight: 0,
    '& > [data-left]': {display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: `1px solid ${theme.palette.divider}`},
    '& [data-files]': {overflowY: 'auto', flex: 1, minHeight: '4rem', borderBottom: `1px solid ${theme.palette.divider}`},
    '& [data-file]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.25rem 0.75rem', cursor: 'pointer', whiteSpace: 'nowrap'
    },
    '& [data-file]:hover': {background: theme.palette.action.hover},
    '& [data-file][data-selected="true"]': {background: theme.palette.action.selected},
    '& [data-file] > span:last-of-type': {overflow: 'hidden', textOverflow: 'ellipsis', direction: 'rtl', textAlign: 'left'},
    ...gitMarkStyles(theme),
    '& [data-git]': {...gitMarkStyles(theme)['& [data-git]'], marginLeft: 0, width: '0.75rem', textAlign: 'center'},
    '& [data-info]': {overflowY: 'auto', padding: '0.75rem', maxHeight: '45%'},
    '& [data-info] p': {margin: '0 0 0.75rem', whiteSpace: 'pre-wrap', fontWeight: 600},
    '& dl': {display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: '0.25rem 0.75rem', margin: 0},
    '& dt': {color: theme.palette.text.secondary},
    '& dd': {margin: 0, wordBreak: 'break-all'},
    '& dd button': {border: 0, background: 'none', padding: 0, color: theme.palette.primary.main, cursor: 'pointer', font: 'inherit'},
    '& > [data-diff]': {minWidth: 0, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column'},
    '& [data-diff-head]': {
        display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.25rem 0.5rem 0.25rem 0.75rem',
        borderBottom: `1px solid ${theme.palette.divider}`, minHeight: '2.25rem'
    },
    '& [data-diff-head] > span': {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600},
    '& [data-empty]': {padding: '1.5rem', color: theme.palette.text.secondary, textAlign: 'center'}
}))

// ─── graph cell ─────────────────────────────────────────────────────────────

const x = (lane) => LANE_WIDTH / 2 + lane * LANE_WIDTH

const GraphCell = React.memo(({row, width, isHead, isMerge}) => {
    const mid = ROW_HEIGHT / 2
    const lines = []
    row.before.forEach((hash, i) => {
        if (hash === null || i >= MAX_GRAPH_LANES) return
        if (row.after.indexOf(hash) >= 0 && hash !== row.hash) {
            // line passing this row
            const j = row.after.indexOf(hash)
            lines.push(<path key={'p' + i} d={`M${x(i)} 0 C${x(i)} ${mid} ${x(j)} ${mid} ${x(j)} ${ROW_HEIGHT}`} stroke={laneColor(row.beforeColors[i])}/>)
        }
    })
    row.before.forEach((hash, i) => {
        // lines that end in the node (children above)
        if (hash === row.hash && i < MAX_GRAPH_LANES) {
            lines.push(<path key={'i' + i} d={`M${x(i)} 0 C${x(i)} ${mid * 0.7} ${x(row.col)} ${mid * 0.3} ${x(row.col)} ${mid}`} stroke={laneColor(row.beforeColors[i])}/>)
        }
    })
    row.parentLanes.forEach((lane, i) => {
        if (lane >= MAX_GRAPH_LANES) return
        lines.push(<path key={'o' + i} d={`M${x(row.col)} ${mid} C${x(row.col)} ${mid * 1.7} ${x(lane)} ${mid * 1.3} ${x(lane)} ${ROW_HEIGHT}`}
                         stroke={laneColor(row.afterColors[lane])}/>)
    })
    const color = laneColor(row.color)
    return <svg width={width} height={ROW_HEIGHT} fill="none" strokeWidth="2">
        {lines}
        {isHead ? <circle cx={x(row.col)} cy={mid} r="5" fill="#fff" stroke={color} strokeWidth="3"/> :
            <circle cx={x(row.col)} cy={mid} r={isMerge ? 3 : 4} fill={color}/>}
    </svg>
})

// ─── branches ───────────────────────────────────────────────────────────────

// "feature/a/b" -> nested folders; leaves keep the branch object
const buildTree = (list) => {
    const root = {folders: {}, branches: []}
    list.forEach(branch => {
        const parts = branch.label.split('/')
        let node = root
        parts.slice(0, -1).forEach(part => {
            node.folders[part] = node.folders[part] || {folders: {}, branches: []}
            node = node.folders[part]
        })
        node.branches.push({...branch, short: parts[parts.length - 1]})
    })
    return root
}

// forceOpen: all folders open (while filtering)
const BranchTree = ({node, depth, path, open, forceOpen, onToggle, selected, onSelect, onCheckout}) => <>
    {Object.keys(node.folders).sort((a, b) => a.localeCompare(b)).map(name => {
        const key = path + name + '/'
        const isOpen = forceOpen || open.has(key)
        return <React.Fragment key={key}>
            <div data-node style={{paddingLeft: 0.5 + depth * 0.875 + 'rem'}} onClick={() => onToggle(key)}>
                <ChevronRightIcon data-open={isOpen ? 'true' : 'false'}/><FolderIcon/><span>{name}</span>
            </div>
            {isOpen && <BranchTree node={node.folders[name]} depth={depth + 1} path={key} open={open} forceOpen={forceOpen} onToggle={onToggle}
                                   selected={selected} onSelect={onSelect} onCheckout={onCheckout}/>}
        </React.Fragment>
    })}
    {node.branches.map(branch => <div data-node key={branch.name} data-selected={selected === branch.name}
                                      data-current={!!branch.current} data-closed={!!branch.closed}
                                      title={branch.name + (branch.current ? ' ✓' : '') + (branch.remote ? '' : ' – ' + tr('history.doubleClickCheckout'))}
                                      style={{paddingLeft: 0.5 + depth * 0.875 + 1.125 + 'rem'}}
                                      onClick={() => onSelect(branch.name)}
                                      onDoubleClick={() => !branch.current && !branch.remote && !branch.closed && onCheckout(branch.name)}>
        {branch.current ? <span data-dot/> : null}<span>{branch.short}</span>
    </div>)}
</>

const OPEN_KEY = 'lunucHistoryOpenFolders:'
const readOpen = (space) => {
    try {
        return new Set(JSON.parse(localStorage.getItem(OPEN_KEY + space)) || ['local/'])
    } catch (e) {
        return new Set(['local/'])
    }
}

// ─── view ───────────────────────────────────────────────────────────────────

const statusCode = (status) => status === 'T' ? 'M' : status

const HistoryView = ({space, spaceName, revision, onOpenFile, onFilesChanged}) => {
    const [branches, setBranches] = useState(null)
    const [branch, setBranch] = useState(null)
    const [data, setData] = useState(null)
    const [loading, setLoading] = useState(false)
    const [more, setMore] = useState(false)
    const [selected, setSelected] = useState(null)
    const [files, setFiles] = useState(null)
    const [file, setFile] = useState(null)
    const [texts, setTexts] = useState(null)
    const [filter, setFilter] = useState('')
    const [open, setOpen] = useState(() => readOpen(space))
    const [checkout, setCheckout] = useState(null)
    const requestRef = useRef(0)

    const loadBranches = useCallback(() => client.query({query: GIT_BRANCHES_QUERY, fetchPolicy: 'no-cache', variables: {space}})
        .then(response => setBranches(response.data.gitBranches)).catch(e => showError(errorMessage(e))), [space])

    const loadPage = useCallback((skip) => {
        const id = ++requestRef.current
        setLoading(true)
        return client.query({query: GIT_GRAPH_QUERY, fetchPolicy: 'no-cache', variables: {space, branch, limit: PAGE_SIZE, skip}})
            .then(response => {
                if (id !== requestRef.current) return
                const result = response.data.gitGraph
                setData(d => skip && d ? {...result, commits: [...d.commits, ...result.commits]} : result)
                setMore(result.commits.length === PAGE_SIZE)
            })
            .catch(e => id === requestRef.current && showError(errorMessage(e)))
            .finally(() => id === requestRef.current && setLoading(false))
    }, [space, branch])

    // reload after commits / checkouts (revision of the container) and when the branch filter changes
    useEffect(() => {
        loadBranches()
    }, [loadBranches, revision])
    useEffect(() => {
        loadPage(0)
    }, [loadPage, revision])

    const toggleFolder = (key) => setOpen(o => {
        const next = new Set(o)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        try {
            localStorage.setItem(OPEN_KEY + space, JSON.stringify([...next]))
        } catch (e) {
            // no storage
        }
        return next
    })

    const commits = data ? data.commits : []
    const graph = useMemo(() => layoutGraph(commits), [commits])
    const graphWidth = Math.min(graph.maxLanes, MAX_GRAPH_LANES) * LANE_WIDTH + 4
    const byHash = useMemo(() => new Map(commits.map(c => [c.hash, c])), [commits])
    const commit = selected ? byHash.get(selected) : null
    const isHg = data && data.vcs === 'hg'

    // changed files of the selected commit
    useEffect(() => {
        setFiles(null)
        setFile(null)
        if (!selected) return
        client.query({query: GIT_COMMIT_FILES_QUERY, fetchPolicy: 'no-cache', variables: {space, hash: selected}})
            .then(response => {
                const list = response.data.gitCommitFiles
                setFiles(list)
                if (list.length) setFile(list[0])
            }).catch(() => setFiles([]))
    }, [space, selected])

    // diff of the selected file: first parent vs commit
    useEffect(() => {
        setTexts(null)
        if (!file || !selected) return
        const load = (ref, p) => client.query({query: GIT_BASE_QUERY, fetchPolicy: 'no-cache', variables: {space, path: p, ref}})
            .then(response => response.data.gitFileBase)
        Promise.all([
            file.status === 'A' ? null : load(selected + '^', file.origPath || file.path),
            file.status === 'D' ? null : load(selected, file.path)
        ]).then(([before, after]) => setTexts({before, after})).catch(e => setTexts({error: errorMessage(e)}))
    }, [space, selected, file])

    // keyboard: up / down in the list
    const onKeyDown = (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const index = commits.findIndex(c => c.hash === selected)
        const next = commits[Math.max(0, Math.min(commits.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]
        if (next) setSelected(next.hash)
    }
    const rowsRef = useRef(null)
    useEffect(() => {
        const row = rowsRef.current && rowsRef.current.querySelector('[data-selected="true"]')
        if (row) row.scrollIntoView({block: 'nearest'})
    }, [selected])

    const runCheckout = (name) => {
        client.mutate({mutation: GIT_CHECKOUT_MUTATION, silent: true, variables: {space, branch: name, create: false}}).then(() => {
            notify(tr('git.branchSwitched', {branch: name}))
            if (onFilesChanged) onFilesChanged()
        }).catch(e => showError(tr('git.checkoutError', {message: errorMessage(e)})))
    }

    // sidebar: local branches (folders by "/"), closed (hg), remote (git)
    const f = filter.trim().toLowerCase()
    const visible = (branches || []).filter(b => !f || b.name.toLowerCase().indexOf(f) >= 0)
    const local = buildTree(visible.filter(b => !b.remote && !b.closed).map(b => ({...b, label: b.name})))
    const closed = buildTree(visible.filter(b => b.closed).map(b => ({...b, label: b.name})))
    const remote = buildTree(visible.filter(b => b.remote).map(b => ({...b, label: b.name})))
    const section = (key, label, Icon, tree, count) => count > 0 && <React.Fragment key={key}>
        <div data-section onClick={() => toggleFolder(key + '/')}>
            <ChevronRightIcon data-open={open.has(key + '/') || f ? 'true' : 'false'}/><Icon/>{label} ({count})
        </div>
        {(open.has(key + '/') || f) && <BranchTree node={tree} depth={0} path={key + '/'} open={open} forceOpen={!!f}
                                                   onToggle={toggleFolder} selected={branch} onSelect={setBranch} onCheckout={setCheckout}/>}
    </React.Fragment>

    const message = commit ? commit.subject : ''

    let diffBody
    if (!commit) {
        diffBody = <div data-empty>{tr('history.selectCommit')}</div>
    } else if (!file) {
        diffBody = <div data-empty>{files ? tr('history.noFiles') : <CircularProgress size={18}/>}</div>
    } else if (!texts) {
        diffBody = <div data-empty><CircularProgress size={18}/></div>
    } else if (texts.error) {
        diffBody = <div data-empty>{texts.error}</div>
    } else if ([texts.before, texts.after].some(t => t && (t.binary || t.tooLarge))) {
        diffBody = <div data-empty>{tr('git.diffBinary')}</div>
    } else {
        diffBody = <CodeEditor key={selected + file.path} identifier={'history-' + selected + '-' + file.path} lineNumbers readOnly
                               mergeView mergeUnified type={editorType(splitPath('/' + file.path).name)} height="100%"
                               mergeValue={texts.after ? texts.after.content || '' : ''}>{texts.before ? texts.before.content || '' : ''}</CodeEditor>
    }

    return <StyledView>
        <aside>
            <StyledFilter>
                <SearchIcon fontSize="small"/>
                <input value={filter} placeholder={tr('history.filterBranches')} onChange={(e) => setFilter(e.target.value)}/>
            </StyledFilter>
            <StyledSidebar>
                <div data-node data-selected={!branch} onClick={() => setBranch(null)} style={{paddingLeft: '0.75rem'}}>
                    <span>{tr('history.allBranches')}</span>
                </div>
                {!branches ? <div data-section><CircularProgress size={14}/></div> : <>
                    {section('local', tr('history.branches'), CallSplitIcon, local, visible.filter(b => !b.remote && !b.closed).length)}
                    {section('remote', tr('history.remotes'), CloudIcon, remote, visible.filter(b => b.remote).length)}
                    {section('closed', tr('history.closed'), CallSplitIcon, closed, visible.filter(b => b.closed).length)}
                </>}
            </StyledSidebar>
        </aside>
        <main>
            <StyledLog style={{'--graph-width': graphWidth + 'px'}}>
                <div data-head>
                    <strong>{spaceName} · {branch || tr('history.allBranches')}</strong>
                    <small>{isHg ? 'Mercurial' : 'Git'}</small>
                    {loading && <CircularProgress size={14}/>}
                    <Tooltip title={tr('reload')}>
                        <IconButton size="small" aria-label={tr('reload')} onClick={() => {
                            loadBranches()
                            loadPage(0)
                        }}><RefreshIcon fontSize="small"/></IconButton>
                    </Tooltip>
                </div>
                <div data-rows ref={rowsRef} tabIndex={0} onKeyDown={onKeyDown} style={{outline: 'none'}}>
                    {data && !commits.length && <div data-more>{tr('git.noCommits')}</div>}
                    {commits.map((c, i) => {
                        const row = graph.rows[i]
                        const isMerge = c.parents.length > 1
                        return <div data-row key={c.hash} data-selected={c.hash === selected} data-merge={isMerge}
                                    title={c.hash} onClick={() => setSelected(c.hash)}>
                            <GraphCell row={row} width={graphWidth} isHead={c.hash === data.head} isMerge={isMerge}/>
                            <span>
                                {c.refs.map(ref => <span data-ref key={ref.type + ref.name} data-type={ref.type}
                                                         data-current={!!ref.current} data-closed={!!ref.closed}
                                                         style={{color: laneColor(graph.rows[i].color), borderColor: laneColor(graph.rows[i].color)}}>
                                    {ref.type === 'tag' ? <LocalOfferIcon/> : ref.type === 'remote' ? <CloudIcon/> : <CallSplitIcon/>}{ref.name}
                                </span>)}
                                {isHg && c.branch && !c.refs.some(r => r.type === 'branch') && i > 0 && commits[i - 1].branch !== c.branch &&
                                    <span data-ref data-type="branch-name" style={{color: laneColor(graph.rows[i].color), borderColor: 'transparent'}}>
                                        {c.branch}
                                    </span>}
                                <span data-subject>{c.subject}</span>
                            </span>
                            <span data-meta>{c.author}</span>
                            <span data-meta title={c.date}>{formatAgo(new Date(c.date).getTime())}</span>
                            <span data-hash>{isHg && c.rev !== null && c.rev !== undefined ? c.rev + ':' : ''}{c.shortHash.substring(0, 7)}</span>
                        </div>
                    })}
                    {more && <div data-more>
                        <SimpleButton size="small" disabled={loading} onClick={() => loadPage(commits.length)}>{tr('git.loadMore')}</SimpleButton>
                    </div>}
                </div>
            </StyledLog>
            <StyledDetails>
                <div data-left>
                    <div data-files>
                        {commit && !files && <div data-empty><CircularProgress size={18}/></div>}
                        {files && files.map(item => <div data-file key={item.path} data-selected={file && file.path === item.path}
                                                         title={item.origPath ? item.origPath + ' → ' + item.path : item.path}
                                                         onClick={() => setFile(item)}>
                            <span data-git={statusCode(item.status)}>{statusCode(item.status)}</span>
                            <span>{'‎' + item.path}</span>
                        </div>)}
                    </div>
                    {commit && <div data-info>
                        <p>{message}</p>
                        <dl>
                            {isHg && <><dt>{tr('history.revision')}</dt><dd>{commit.rev}</dd></>}
                            <dt>{isHg ? 'Changeset' : 'Commit'}</dt><dd>{commit.hash}</dd>
                            <dt>{tr('history.parents')}</dt>
                            <dd>{commit.parents.length ? commit.parents.map(p => <React.Fragment key={p}>
                                <button type="button" onClick={() => byHash.has(p) && setSelected(p)}>{p.substring(0, 12)}</button>{' '}
                            </React.Fragment>) : '–'}</dd>
                            <dt>{tr('history.author')}</dt><dd>{commit.author}</dd>
                            <dt>{tr('history.date')}</dt><dd>{Util.formatDate(new Date(commit.date))}</dd>
                            {commit.branch && <><dt>{tr('history.branch')}</dt><dd>{commit.branch}</dd></>}
                            {commit.refs.length > 0 && <><dt>{tr('history.labels')}</dt><dd>{commit.refs.map(r => r.name).join(', ')}</dd></>}
                        </dl>
                    </div>}
                </div>
                <div data-diff>
                    {file && <div data-diff-head>
                        <span title={file.path}>{file.path}</span>
                        {file.status !== 'D' && onOpenFile && <Tooltip title={tr('history.openFile')}>
                            <IconButton size="small" aria-label={tr('history.openFile')} onClick={() => onOpenFile('/' + file.path)}>
                                <OpenInNewIcon fontSize="small"/>
                            </IconButton>
                        </Tooltip>}
                    </div>}
                    {diffBody}
                </div>
            </StyledDetails>
        </main>

        {checkout && <SimpleDialog open title={tr('git.switchBranch')}
                                   onClose={(e) => {
                                       const name = checkout
                                       setCheckout(null)
                                       if (e.key === 'yes') runCheckout(name)
                                   }}
                                   actions={[{key: 'no', label: _t('core.cancel')}, {key: 'yes', label: tr('history.checkout'), type: 'primary'}]}>
            {tr('history.checkoutText', {branch: checkout})}
        </SimpleDialog>}
    </StyledView>
}

export default HistoryView
