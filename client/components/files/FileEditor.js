import React, {useState, useEffect, useRef, useCallback} from 'react'
import {
    Typography,
    SimpleDialog,
    SimpleButton,
    IconButton,
    Tooltip,
    Chip,
    CircularProgress,
    RefreshIcon,
    DownloadIcon,
    SaveIcon,
    HistoryIcon
} from 'ui/admin'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import DifferenceIcon from '@mui/icons-material/Difference'
import VerticalSplitIcon from '@mui/icons-material/VerticalSplit'
import ViewStreamIcon from '@mui/icons-material/ViewStream'
import VisibilityIcon from '@mui/icons-material/Visibility'
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp'
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown'
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore'
import NavigateNextIcon from '@mui/icons-material/NavigateNext'
import Async from '../Async'
import {formatBytes} from 'client/util/format.mjs'
import {COMMAND_QUERY} from '../../constants/admin.mjs'
import {client} from '../../middleware/graphql'
import {_t} from 'util/i18n.mjs'
import {
    READ_QUERY, WRITE_MUTATION, GIT_BASE_QUERY, SYSTEMD_SPACE, SERVICE_NAME_REGEX, AUTOSAVE_DELAY,
    tr, notify, showError, errorMessage, CodeEditor, splitPath, editorType, download, tokenUrl, isImage, isMarkdown, shortcut
} from './util'
import {StyledPanel, StyledEditorHeader, StyledStatus, StyledEditorBody, StyledSystemdBar} from './styles'
import styled from '@emotion/styled'

const StyledEditorRoot = styled('div')(() => ({
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column'
}))

const MarkDown = (props) => <Async {...props} load={() => import(/* webpackChunkName: "markdown" */ '../MarkDown')}/>

const StyledBar = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    padding: '0.125rem 0.5rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    fontSize: '0.75rem',
    color: theme.palette.text.secondary,
    '& [data-sep]': {width: 1, alignSelf: 'stretch', margin: '0.25rem 0.5rem', background: theme.palette.divider}
}))

const StyledPreview = styled('div')(({theme}) => ({
    padding: '1rem 1.5rem',
    maxWidth: '56rem',
    '& img': {maxWidth: '100%'},
    '& pre': {overflow: 'auto', padding: '0.75rem', borderRadius: '6px', background: theme.palette.action.hover},
    // images on a checkerboard (transparency)
    '&[data-image]': {
        maxWidth: 'none', display: 'flex', justifyContent: 'center', alignItems: 'flex-start',
        '& img': {
            maxHeight: 'calc(100vh - 22rem)', objectFit: 'contain',
            backgroundImage: 'conic-gradient(#8884 25%, transparent 0 50%, #8884 0 75%, transparent 0)', backgroundSize: '16px 16px'
        }
    }
}))

const MARKDOWN_OPTIONS = {strict: true}

const DIFF_LAYOUT_KEY = 'lunucFilesDiffLayout'
// default: two columns, one column on small screens
const readDiffLayout = () => {
    try {
        const stored = localStorage.getItem(DIFF_LAYOUT_KEY)
        if (stored === 'split' || stored === 'unified') return stored
    } catch (e) {
        // no storage
    }
    return window.innerWidth < 1100 ? 'unified' : 'split'
}
const storeDiffLayout = (layout) => {
    try {
        localStorage.setItem(DIFF_LAYOUT_KEY, layout)
    } catch (e) {
        // no storage (private mode) -> only for this page
    }
    return layout
}

/*
 * gitDiff: the space is a git repository -> button to show the changes against HEAD (read only, unified)
 * diff / onToggleDiff: controlled by the container (the git panel opens files in diff mode)
 * diffBase: path of the file in HEAD (old path of a renamed file)
 * goTo: {line, text} line to show (hit of the content search), text is selected in it. A new object jumps again
 * changedFiles: {index, total, onPrevious, onNext} navigation to the other changed files of the repository (diff)
 */
const FileEditor = ({space, spaceRoot, explicitSave, filePath, editOnly, onClose, onSaved, gitDiff, diff, diffBase, onToggleDiff, onStatus, changedFiles, goTo}) => {
    const {name} = splitPath(filePath)
    const [info, setInfo] = useState(null)
    const [loadError, setLoadError] = useState(null)
    const [version, setVersion] = useState(0)
    const [status, setStatus] = useState('')
    const [dialog, setDialog] = useState(null)
    const [base, setBase] = useState(null)
    // diff layout: 'split' (two columns with revert arrows) or 'unified' (one column), remembered in the browser
    const [diffLayout, setDiffLayout] = useState(readDiffLayout)
    // preview of markdown / svg (rendered instead of the code), url of an image
    const [preview, setPreview] = useState(false)
    const [imageUrl, setImageUrl] = useState(null)
    // view of the code editor (MergeView in the split diff: its editor b is the file)
    const cmRef = useRef(null)
    const editorView = () => {
        const view = cmRef.current && cmRef.current.current
        return view && view.b ? view.b : view
    }
    // next / previous change of the diff (F7 / shift F7)
    const gotoChange = (delta) => {
        import('@codemirror/merge').then(merge => {
            const view = editorView()
            if (!view) return
            const command = delta > 0 ? merge.goToNextChunk : merge.goToPreviousChunk
            command({state: view.state, dispatch: view.dispatch})
            view.focus()
        })
    }

    const contentRef = useRef(null)
    const loadedRef = useRef(null)
    const mtimeRef = useRef(null)
    const timerRef = useRef(null)
    const backedUpRef = useRef({})
    const statusRef = useRef('')

    // onStatus: status for the tab bar (latest prop, the callbacks below are created once per file)
    const onStatusRef = useRef(onStatus)
    onStatusRef.current = onStatus
    const onSavedRef = useRef(onSaved)
    onSavedRef.current = onSaved
    const setStatusIfChanged = (newStatus) => {
        if (statusRef.current !== newStatus) {
            statusRef.current = newStatus
            setStatus(newStatus)
            if (onStatusRef.current) onStatusRef.current(newStatus)
        }
    }

    const load = useCallback(() => {
        setInfo(null)
        setLoadError(null)
        client.query({query: READ_QUERY, fetchPolicy: 'no-cache', variables: {space, path: filePath}}).then(response => {
            const data = response.data.readFile
            loadedRef.current = data.content
            contentRef.current = data.content
            mtimeRef.current = data.mtime
            setStatusIfChanged('')
            setInfo(data)
            setVersion(v => v + 1)
        }).catch(e => setLoadError(errorMessage(e)))
    }, [space, filePath])

    const save = useCallback((content, force) => {
        clearTimeout(timerRef.current)
        const backup = explicitSave && !backedUpRef.current[filePath]
        setStatusIfChanged('saving')
        return client.mutate({
            mutation: WRITE_MUTATION,
            silent: true,
            variables: {space, path: filePath, content, expectedMtime: mtimeRef.current, backup, force: !!force}
        }).then(response => {
            const result = response.data.writeFile
            if (backup) {
                backedUpRef.current[filePath] = true
            }
            loadedRef.current = content
            mtimeRef.current = result.mtime
            if (result.backup) {
                setInfo(i => i ? {...i, hasBackup: true} : i)
            }
            setStatusIfChanged(contentRef.current === content ? 'saved' : 'unsaved')
            if (onSavedRef.current) onSavedRef.current()
            if (explicitSave) notify(tr('saved', {name}))
        }).catch(e => {
            setStatusIfChanged('error')
            const message = errorMessage(e)
            if (message === 'FILE_CHANGED') {
                setDialog({key: 'conflict', content})
            } else {
                showError(tr('saveError', {name, message}))
            }
        })
    }, [space, filePath, explicitSave, name])

    // saves a pending automatic save right away (before switching the file or running systemctl)
    const flush = useCallback(() => {
        if (timerRef.current && !explicitSave && contentRef.current !== loadedRef.current) {
            clearTimeout(timerRef.current)
            timerRef.current = null
            if (contentRef.current && contentRef.current.trim()) {
                return save(contentRef.current)
            }
        }
        return Promise.resolve()
    }, [explicitSave, save])

    useEffect(() => {
        load()
        return () => {
            flush()
        }
    }, [load])

    const showDiff = !!(gitDiff && diff)
    useEffect(() => {
        if (!showDiff) return
        let active = true
        setBase(null)
        client.query({query: GIT_BASE_QUERY, fetchPolicy: 'no-cache', variables: {space, path: diffBase || filePath}}).then(response => {
            if (active) setBase(response.data.gitFileBase)
        }).catch(e => {
            if (active) setBase({error: errorMessage(e)})
        })
        return () => {
            active = false
        }
    }, [showDiff, space, filePath, diffBase, version])

    const canGoTo = !!(goTo && info && !info.binary && !info.tooLarge && !showDiff)
    useEffect(() => {
        if (!canGoTo) return
        setPreview(false)
        let timer, tries = 0
        const jump = () => {
            const view = editorView()
            // the code editor is loaded on demand; after the preview the ref still has the removed editor
            if (!view || !view.dom.isConnected) {
                if (tries++ < 100) timer = setTimeout(jump, 50)
                return
            }
            const {doc} = view.state
            const line = doc.line(Math.max(1, Math.min(goTo.line, doc.lines)))
            const text = goTo.text || ''
            let found = text ? line.text.indexOf(text) : -1
            if (found < 0 && text) found = line.text.toLowerCase().indexOf(text.toLowerCase())
            const from = line.from + Math.max(0, found)
            view.dispatch({
                selection: {anchor: from, head: found < 0 ? from : from + text.length},
                // static method of EditorView, without loading CodeMirror here
                effects: view.constructor.scrollIntoView(from, {y: 'center'})
            })
            view.focus()
        }
        jump()
        return () => clearTimeout(timer)
    }, [goTo, canGoTo])

    const image = isImage(name)
    const showImage = !!(info && image && (info.binary || info.tooLarge || preview))
    useEffect(() => {
        if (!showImage || imageUrl) return
        tokenUrl(space, filePath, name).then(setImageUrl).catch(() => {})
    }, [showImage, imageUrl, space, filePath, name])

    // explicit save: warn before leaving the page with unsaved changes
    useEffect(() => {
        if (!explicitSave) return
        const handler = (e) => {
            if (contentRef.current !== loadedRef.current) {
                e.preventDefault()
                e.returnValue = ''
            }
        }
        window.addEventListener('beforeunload', handler)
        return () => window.removeEventListener('beforeunload', handler)
    }, [explicitSave])

    const onChange = (content) => {
        contentRef.current = content
        const changed = content !== loadedRef.current
        clearTimeout(timerRef.current)
        if (!changed) {
            setStatusIfChanged('')
            return
        }
        setStatusIfChanged('unsaved')
        if (!explicitSave) {
            timerRef.current = setTimeout(() => {
                timerRef.current = null
                if (!content.trim()) {
                    // never auto save an empty file (guard against wiping files)
                    notify(tr('emptyNotSaved', {name}))
                    return
                }
                save(content)
            }, AUTOSAVE_DELAY)
        }
    }

    const requestSave = () => {
        if (contentRef.current === loadedRef.current) {
            return
        }
        if (explicitSave) {
            setDialog({key: 'save'})
        } else {
            save(contentRef.current)
        }
    }

    const onKeyDown = (e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
            e.preventDefault()
            requestSave()
        } else if (e.key === 'F7' && gitDiff && diff) {
            e.preventDefault()
            gotoChange(e.shiftKey ? -1 : 1)
        }
    }

    const showBackup = () => {
        client.query({query: READ_QUERY, fetchPolicy: 'no-cache', variables: {space, path: filePath, backup: true}}).then(response => {
            setDialog({key: 'backup', backup: response.data.readFile.content || ''})
        }).catch(() => {})
    }

    const runSystemctl = (restart) => {
        if (explicitSave && contentRef.current !== loadedRef.current) {
            notify(tr('saveFirst'))
            return
        }
        // restart is detached (systemd-run) because restarting lunuc-api would kill the process running this command
        const command = 'systemctl daemon-reload' + (restart ? ` && systemd-run --on-active=2 --unit="lunuc-restart-$(date +%s)" systemctl restart "${name}"` : '')
        flush().then(() => client.query({
            fetchPolicy: 'no-cache',
            query: COMMAND_QUERY,
            variables: {sync: true, command: command + ' 2>&1'}
        })).then(response => {
            const out = (response.data && response.data.run && response.data.run.response || '').trim()
            notify((restart ? tr('restartScheduled', {name}) : tr('daemonReloaded')) + (out ? ': ' + out : ''))
        }).catch(e => showError('Error: ' + errorMessage(e)))
    }

    const absPath = spaceRoot + filePath
    const closeDialog = () => setDialog(null)
    const isSystemd = space === SYSTEMD_SPACE && SERVICE_NAME_REGEX.test(name)

    let body
    if (loadError) {
        body = <Typography data-message color="error">{loadError}</Typography>
    } else if (!info) {
        body = <div data-message><CircularProgress size={24}/></div>
    } else if (showImage && !showDiff) {
        body = <StyledPreview data-image>{imageUrl ? <img src={imageUrl} alt={name}/> : <CircularProgress size={24}/>}</StyledPreview>
    } else if (info.binary || info.tooLarge) {
        body = <div data-message>
            <Typography gutterBottom>{tr(info.binary ? 'binaryFile' : 'largeFile', {size: formatBytes(info.size)})}</Typography>
            <SimpleButton variant="contained" startIcon={DownloadIcon}
                          onClick={() => download(space, filePath, name)}>{tr('download')}</SimpleButton>
        </div>
    } else if (showDiff) {
        if (!base) {
            body = <div data-message><CircularProgress size={24}/></div>
        } else if (base.error || base.binary || base.tooLarge) {
            body = <Typography data-message color={base.error ? 'error' : 'textSecondary'}>
                {base.error || tr(base.binary ? 'git.diffBinary' : 'git.diffLarge')}
            </Typography>
        } else {
            // split: HEAD left, file right, an arrow per change; unified: removed lines above the added ones.
            // Both editable: each change can be reverted to HEAD, saved like any other edit
            const split = diffLayout === 'split'
            body = <CodeEditor key={filePath + ':diff:' + diffLayout + ':' + version} identifier={filePath + '-gitdiff-' + diffLayout} lineNumbers
                               onRef={(ref) => cmRef.current = ref}
                               readOnly={!info.writable} onChange={onChange}
                               mergeView mergeUnified={!split} mergeRevert={split}
                               mergeLabels={['HEAD', tr('current')]}
                               mergeRevertLabel={tr('git.revertChunk')} height="100%"
                               mergeValue={contentRef.current} type={editorType(name)}>{base.content || ''}</CodeEditor>
        }
    } else if (preview && isMarkdown(name)) {
        // strict: files of a project are of unknown origin (no raw html, no attributes, safe urls)
        body = <StyledPreview><MarkDown options={MARKDOWN_OPTIONS}>{contentRef.current}</MarkDown></StyledPreview>
    } else {
        // contentRef: the editor is uncontrolled, when coming back from the diff it starts with the latest text
        body = <CodeEditor key={filePath + ':' + version} identifier={filePath} lineNumbers
                           onRef={(ref) => cmRef.current = ref}
                           height={editOnly ? '50rem' : '100%'}
                           readOnly={!info.writable}
                           onChange={onChange} type={editorType(name)}>{contentRef.current}</CodeEditor>
    }

    // in the tabs of the file browser the panel is around the tab bar, embedded (editOnly) it is its own panel
    const Root = editOnly ? StyledPanel : StyledEditorRoot
    return <Root data-panel={editOnly ? 'editor' : undefined} onKeyDown={onKeyDown}>
        <StyledEditorHeader>
            {onClose && <IconButton data-back size="small" aria-label={tr('back')} onClick={onClose}><ArrowBackIcon/></IconButton>}
            <div data-title>
                <div title={name}>{name}</div>
                <small title={absPath}>{'‎' + absPath}</small>
            </div>
            {info && <div data-info>
                {info.mode && <Chip size="small" variant="outlined" label={info.mode + (info.owner ? ' · ' + info.owner : '')}/>}
                {!info.writable && <Chip size="small" color="warning" variant="outlined" label={tr('readOnly')}/>}
                {explicitSave && <Chip size="small" variant="outlined" label={tr('manualSave')}/>}
                {showDiff && <Chip size="small" color="info" variant="outlined" label={tr('git.diffChip')}
                                   onDelete={onToggleDiff}/>}
                <StyledStatus data-status={status}>{status ? tr('status.' + status) : ''}</StyledStatus>
            </div>}
            <div data-actions>
                {info && !info.binary && !info.tooLarge && !showDiff && (isMarkdown(name) || image) && <Tooltip title={tr(preview ? 'hidePreview' : 'showPreview')}>
                    <IconButton size="small" color={preview ? 'primary' : 'default'} aria-label={tr('showPreview')}
                                onClick={() => setPreview(p => !p)}><VisibilityIcon/></IconButton>
                </Tooltip>}
                {showDiff && <Tooltip title={tr(diffLayout === 'split' ? 'git.layoutUnified' : 'git.layoutSplit')}>
                    <IconButton size="small" aria-label={tr(diffLayout === 'split' ? 'git.layoutUnified' : 'git.layoutSplit')}
                                onClick={() => setDiffLayout(storeDiffLayout(diffLayout === 'split' ? 'unified' : 'split'))}>
                        {diffLayout === 'split' ? <ViewStreamIcon/> : <VerticalSplitIcon/>}
                    </IconButton>
                </Tooltip>}
                {gitDiff && onToggleDiff && info && !info.binary && !info.tooLarge && <Tooltip title={tr(showDiff ? 'git.hideDiff' : 'git.showDiff')}>
                    <IconButton size="small" color={showDiff ? 'primary' : 'default'} aria-label={tr('git.showDiff')}
                                onClick={onToggleDiff}><DifferenceIcon/></IconButton>
                </Tooltip>}
                {info && info.writable && !info.binary && !info.tooLarge && <Tooltip title={tr('save') + ' (⌘S)'}>
                    <span><IconButton size="small" color={status === 'unsaved' ? 'primary' : 'default'}
                                      disabled={status !== 'unsaved' && status !== 'error'}
                                      aria-label={tr('save')} onClick={requestSave}><SaveIcon/></IconButton></span>
                </Tooltip>}
                {info && info.hasBackup && <Tooltip title={tr('backup')}>
                    <IconButton size="small" aria-label={tr('backup')} onClick={showBackup}><HistoryIcon/></IconButton>
                </Tooltip>}
                <Tooltip title={tr('reload')}>
                    <IconButton size="small" aria-label={tr('reload')} onClick={() => {
                        if (contentRef.current !== loadedRef.current) {
                            setDialog({key: 'reload'})
                        } else {
                            load()
                        }
                    }}><RefreshIcon/></IconButton>
                </Tooltip>
                <Tooltip title={tr('download')}>
                    <IconButton size="small" aria-label={tr('download')} onClick={() => download(space, filePath, name)}><DownloadIcon/></IconButton>
                </Tooltip>
            </div>
        </StyledEditorHeader>
        {showDiff && <StyledBar>
            <Tooltip title={tr('git.previousChange') + ' (' + shortcut('shift+F7') + ')'}>
                <IconButton size="small" aria-label={tr('git.previousChange')} onClick={() => gotoChange(-1)}><KeyboardArrowUpIcon fontSize="small"/></IconButton>
            </Tooltip>
            <Tooltip title={tr('git.nextChange') + ' (F7)'}>
                <IconButton size="small" aria-label={tr('git.nextChange')} onClick={() => gotoChange(1)}><KeyboardArrowDownIcon fontSize="small"/></IconButton>
            </Tooltip>
            {changedFiles && <>
                <span data-sep/>
                <Tooltip title={tr('git.previousFile') + ' (' + shortcut('shift+F8') + ')'}>
                    <IconButton size="small" aria-label={tr('git.previousFile')} onClick={changedFiles.onPrevious}><NavigateBeforeIcon fontSize="small"/></IconButton>
                </Tooltip>
                <span>{tr('git.fileOf', {index: changedFiles.index >= 0 ? changedFiles.index + 1 : '–', total: changedFiles.total})}</span>
                <Tooltip title={tr('git.nextFile') + ' (F8)'}>
                    <IconButton size="small" aria-label={tr('git.nextFile')} onClick={changedFiles.onNext}><NavigateNextIcon fontSize="small"/></IconButton>
                </Tooltip>
            </>}
        </StyledBar>}
        {isSystemd && <StyledSystemdBar>
            <SimpleButton variant="outlined" size="small" onClick={() => runSystemctl(false)}>daemon-reload</SimpleButton>
            <SimpleButton variant="outlined" size="small" onClick={() => runSystemctl(true)}>daemon-reload + restart</SimpleButton>
        </StyledSystemdBar>}
        <StyledEditorBody>{body}</StyledEditorBody>

        {dialog && dialog.key === 'save' && <SimpleDialog open fullWidth maxWidth="lg" title={tr('confirmSave', {name})}
                                                         onClose={(e) => {
                                                             closeDialog()
                                                             if (e.key === 'save') save(contentRef.current)
                                                         }}
                                                         actions={[{key: 'cancel', label: _t('core.cancel')}, {key: 'save', label: tr('save'), type: 'primary'}]}>
            <CodeEditor identifier={filePath + '-savediff'} lineNumbers readOnly mergeView
                        mergeLabels={[tr('onServer'), tr('yourChanges')]}
                        mergeValue={contentRef.current} type={editorType(name)}
                        style={{height: '60vh'}}>{loadedRef.current}</CodeEditor>
        </SimpleDialog>}

        {dialog && dialog.key === 'backup' && <SimpleDialog open fullWidth maxWidth="lg" title={tr('backupTitle', {name})}
                                                           onClose={(e) => {
                                                               closeDialog()
                                                               if (e.key === 'restore') {
                                                                   save(dialog.backup).then(load)
                                                               }
                                                           }}
                                                           actions={[{key: 'cancel', label: _t('core.cancel')}, {key: 'restore', label: tr('restoreBackup'), type: 'primary'}]}>
            <CodeEditor identifier={filePath + '-backupdiff'} lineNumbers readOnly mergeView
                        mergeLabels={['.bak', tr('current')]}
                        mergeValue={contentRef.current} type={editorType(name)}
                        style={{height: '60vh'}}>{dialog.backup}</CodeEditor>
        </SimpleDialog>}

        {dialog && dialog.key === 'conflict' && <SimpleDialog open title={tr('conflictTitle')}
                                                             onClose={(e) => {
                                                                 closeDialog()
                                                                 if (e.key === 'overwrite') save(dialog.content, true)
                                                                 else if (e.key === 'reload') load()
                                                             }}
                                                             actions={[{key: 'cancel', label: _t('core.cancel')},
                                                                 {key: 'reload', label: tr('reloadDiscard')},
                                                                 {key: 'overwrite', label: tr('overwrite'), type: 'primary'}]}>
            {tr('conflictText', {name})}
        </SimpleDialog>}

        {dialog && dialog.key === 'reload' && <SimpleDialog open title={tr('discardTitle')}
                                                           onClose={(e) => {
                                                               closeDialog()
                                                               if (e.key === 'yes') load()
                                                           }}
                                                           actions={[{key: 'no', label: _t('core.cancel')}, {key: 'yes', label: tr('discard'), type: 'primary'}]}>
            {tr('discardText', {name})}
        </SimpleDialog>}
    </Root>
}

export default FileEditor
