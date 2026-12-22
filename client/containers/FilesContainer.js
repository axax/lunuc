import React, {memo, useState, useEffect, useRef, useMemo, useCallback} from 'react'
import {
    Typography,
    TextField,
    SimpleDialog,
    SimpleMenu,
    IconButton,
    Tooltip,
    Chip,
    InputAdornment,
    CircularProgress,
    Tab,
    SearchIcon,
    RefreshIcon,
    CloseIcon,
    CloudUploadIcon,
    ClearIcon
} from 'ui/admin'
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder'
import NoteAddIcon from '@mui/icons-material/NoteAdd'
import DeleteIcon from '@mui/icons-material/Delete'
import SelectAllIcon from '@mui/icons-material/SelectAll'
import Util from 'client/util/index.mjs'
import UploadUtil from 'client/util/upload.js'
import DriveFileMoveIcon from '@mui/icons-material/DriveFileMove'
import PropTypes from 'prop-types'
import {client} from '../middleware/graphql'
import FileDrop from '../components/FileDrop'
import {lazy} from '../components/Async'
import {_t} from 'util/i18n.mjs'
import {
    SPACES_QUERY, PROJECT_REMOVE_MUTATION, LIST_QUERY, SEARCH_QUERY, OPERATION_MUTATION, DELETE_MUTATION, GIT_STATUS_QUERY, MAX_DELETE_NAMES,
    tr, notify, showError, errorMessage, joinPath, splitPath, isValidName, isDir, readRecent, addRecent, updateUrl, download, gitCode,
    MAX_TABS, tabKey, readTabs, storeTabs, readExpanded, storeExpanded, readEdited, addEdited, createStatusStore,
    readListWidth, storeListWidth, DEFAULT_LIST_WIDTH, MIN_LIST_WIDTH, isMod, shortcut,
    readTerminal, storeTerminal, DEFAULT_TERMINAL_HEIGHT, MIN_TERMINAL_HEIGHT, readLocation, storeLocation,
    HISTORY_PATH, createStableHandlers, loadIndex, clearIndex, filterIndex
} from '../components/files/util'
import {
    StyledSpaces, StyledLayout, StyledPanel, StyledToolbar, StyledHeader, StyledRows, StyledSelectionBar,
    StyledDeleteList, StyledSearchRow, StyledEmpty, StyledDropOverlay, StyledTabs, StyledResizer, ResizeHandle, StyledPane,
    StyledEditorColumn, StyledTerminalResizer, StyledFilter
} from '../components/files/styles'
import {Breadcrumb, SortButton, TreeList, sortEntries} from '../components/files/FileList'
import FileEditor from '../components/files/FileEditor'
import GitPanel from '../components/files/GitPanel'
import EditorTabs from '../components/files/EditorTabs'
import RecentPanel from '../components/files/RecentPanel'
import QuickOpen from '../components/files/QuickOpen'
import ShortcutsDialog from '../components/files/ShortcutsDialog'
import FileInfoDialog from '../components/files/FileInfoDialog'
import TerminalPanel from '../components/files/TerminalPanel'
import ProjectSwitcher from '../components/files/ProjectSwitcher'
import BranchSwitcher from '../components/files/BranchSwitcher'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import CallSplitIcon from '@mui/icons-material/CallSplit'
import TerminalIcon from '@mui/icons-material/Terminal'
import KeyboardIcon from '@mui/icons-material/Keyboard'

/*
 * File browser of the admin (/admin/files), also embedded as editor (editOnly, e.g. ResourceEditor).
 * Server side: api/resolver/files.mjs (fs based, every path is checked against the spaces).
 * Files of system spaces (/etc/...) are only saved explicitly (Cmd+S / button, with a diff first)
 * and get a .bak on the first save; all other files are saved automatically.
 * Spaces that are git repositories (e.g. project folders, option FILE_PROJECTS / env LUNUC_FILE_PROJECTS)
 * get the tab "Changes" (GitPanel, api/resolver/git.mjs), markers in the list and a diff in the editor.
 * Several files are open as tabs (EditorTabs), the width of the list can be dragged, the tab "Recent"
 * shows the recently edited and opened files (RecentPanel); all of it is kept in the localStorage.
 * Parts: client/components/files/ (util, styles, FileList, FileEditor, EditorTabs, RecentPanel, GitPanel).
 */


// pause after the last save before the list and the git status are refreshed (autosave while typing)
const SAVE_REFRESH_DELAY = 2000

// only loaded when the history is opened
const HistoryView = lazy(() => import(/* webpackChunkName: "fileshistory" */ '../components/files/HistoryView'), {asyncKey: 'FilesHistoryView'})

const BRANCH_ICON = <CallSplitIcon/>

// handlers of the latest render with a fixed identity (memoized children), see createStableHandlers
const HANDLERS = ['openEntry', 'checkEntry', 'openMenu', 'renameEntry', 'deleteEntry', 'dragStart', 'dragOver', 'dragDrop', 'dragEnd', 'scrolled',
    'selectTab', 'closeTab', 'openTabMenu', 'closeAllTabs', 'saved', 'toggleDiff', 'closeEditor', 'gotoChangedFile',
    'openRecent', 'historyOpenFile', 'historyFilesChanged', 'selectProject', 'addProject', 'removeProject', 'branchSwitched',
    'loadGitStatus', 'openGitFile', 'discarded', 'filesChanged', 'openHistory', 'committed', 'gitInfo', 'gitReveal', 'toggleTerminal']

/*
 * content of an editor tab. memo: all open tabs stay mounted, they must not render with every change of the
 * file browser (filter, selection, other tabs). Only plain values and the stable handlers (on) as props.
 */
const EditorTab = memo(({space, path, root, explicit, git, diff, diffBase, changedIndex, changedTotal, goTo, statusStore, on}) =>
    <FileEditor space={space} spaceRoot={root} explicitSave={explicit} filePath={path}
                onSaved={() => on.saved(space, path)}
                onStatus={(status) => statusStore.set(tabKey({space, path}), status)}
                gitDiff={git} diff={diff} diffBase={diffBase} goTo={goTo}
                changedFiles={changedTotal ? {
                    index: changedIndex,
                    total: changedTotal,
                    onPrevious: () => on.gotoChangedFile(-1),
                    onNext: () => on.gotoChangedFile(1)
                } : null}
                onToggleDiff={() => on.toggleDiff(space, path, !diff)}
                onClose={on.closeEditor}/>)

const HistoryTab = memo(({space, spaceName, revision, on}) =>
    <HistoryView space={space} spaceName={spaceName} revision={revision}
                 onOpenFile={(p) => on.historyOpenFile(space, p)}
                 onFilesChanged={() => on.historyFilesChanged(space)}/>)

const FilesContainer = (props) => {
    const {embedded, editOnly, history} = props
    const params = useMemo(() => Util.extractQueryParams(), [])

    const [spaces, setSpaces] = useState([])
    // without space in the url (or props): the last location (space, folder, file) of the file browser
    const [lastLocation] = useState(() => !props.editOnly && !props.space && !params.space ? readLocation() : null)
    const [space, setSpace] = useState(props.space || params.space || (lastLocation && lastLocation.space) || '.')
    const [dir, setDir] = useState(params.dir || (lastLocation && lastLocation.dir) || '')
    const [file, setFile] = useState(props.file ? joinPath('', props.file) : (params.file || (lastLocation && lastLocation.file) || null))
    // tree: listFiles result per loaded folder ('' = root of the space), expanded folders (kept per space)
    const [tree, setTree] = useState({})
    const [expanded, setExpandedState] = useState(() => readExpanded(props.space || params.space || (lastLocation && lastLocation.space) || '.'))
    const expandedRef = useRef(expanded)
    const [listError, setListError] = useState(null)
    const [loading, setLoading] = useState(false)
    const [filter, setFilter] = useState('')
    const [search, setSearch] = useState(null)
    // all files of the space {space, data}, loaded as soon as the filter is used
    const [index, setIndex] = useState(null)
    const [sort, setSort] = useState({key: 'name', desc: false})
    const [menu, setMenu] = useState(null)
    // multi selection: paths of the entries (e.g. '/client/app.js')
    const [checked, setChecked] = useState(() => new Set())
    const anchorRef = useRef(null)
    const nameValueRef = useRef('')
    const [dialog, setDialogState] = useState(null)
    const setDialog = (d) => {
        if (d && d.key === 'name') {
            nameValueRef.current = d.value || ''
        }
        setDialogState(d)
    }
    // upload overlay: folder the files go to (default the root of the list)
    const [showDrop, setShowDrop] = useState(false)
    const [uploadTarget, setUploadTarget] = useState(null)
    // folder under the pointer while dragging (dir of the list for the root), see dnd
    const [dropTarget, setDropTarget] = useState(null)
    const [recent, setRecent] = useState(readRecent)
    const dropTimerRef = useRef(null)
    // tab of the list panel: 'files', 'recent' or 'git' (changes)
    const [view, setView] = useState(params.view === 'git' || params.view === 'recent' ? params.view : 'files')
    const [gitStatus, setGitStatus] = useState(null)
    const [gitLoading, setGitLoading] = useState(false)
    // open files [{space, path, diff, rev, goTo}]; the active one is `file` of `space`.
    // goTo: line to show {line, text}, see FileEditor (not stored)
    // rev changes when the file was changed from outside (git discard) -> its editor loads it again
    const [tabs, setTabsState] = useState(() => editOnly ? [] : readTabs())
    const setTabs = useCallback((update) => setTabsState(prev => {
        const next = typeof update === 'function' ? update(prev) : update
        if (next !== prev) storeTabs(next)
        return next
    }), [])
    const statusStore = useMemo(createStatusStore, [])
    // tabs whose editor was shown once stay mounted (undo history, scroll position)
    const mountedRef = useRef(new Set())
    const [edited, setEdited] = useState(readEdited)
    const layoutRef = useRef(null)
    const [listWidth, setListWidth] = useState(readListWidth)
    // overlays: quick open (⌘P), overview of the shortcuts
    const [quickOpen, setQuickOpen] = useState(false)
    const [showShortcuts, setShowShortcuts] = useState(false)
    const [tabMenu, setTabMenu] = useState(null)
    // changes after commits / checkouts / pulls: the history tab loads again
    const [historyRevision, setHistoryRevision] = useState(0)
    // terminal below the editor {open, height}, kept in the browser
    const [terminal, setTerminalState] = useState(readTerminal)
    const editorColumnRef = useRef(null)
    // file / folder of the info dialog {space, path}
    const [infoTarget, setInfoTarget] = useState(null)
    // row of the tree to scroll to once it is rendered (reveal in tree)
    const [scrollTarget, setScrollTarget] = useState(null)
    const latestRef = useRef({})
    const on = useMemo(() => createStableHandlers(latestRef, HANDLERS), [])
    const dnd = useMemo(() => ({start: on.dragStart, over: on.dragOver, drop: on.dragDrop, end: on.dragEnd}), [on])
    const filterRef = useRef(null)
    // global shortcuts: one listener, the handler (latest render) is in the ref
    const keyHandlerRef = useRef(null)
    useEffect(() => {
        if (editOnly) return
        const listener = (e) => keyHandlerRef.current && keyHandlerRef.current(e)
        window.addEventListener('keydown', listener, true)
        return () => window.removeEventListener('keydown', listener, true)
    }, [editOnly])
    const gitRequestRef = useRef({id: 0, running: false, again: false, space: null})

    const loadSpaces = () => client.query({query: SPACES_QUERY, fetchPolicy: 'network-only'}).then(response => {
        const list = response.data.fileSpaces || []
        setSpaces(list)
        return list
    })
    // project switcher: "Add project" -> reload the list and open the new project
    const addProject = (root) => loadSpaces().then(() => navigate(root, '', null)).catch(e => showError(errorMessage(e)))
    const removeProject = (s) => client.mutate({mutation: PROJECT_REMOVE_MUTATION, variables: {path: s.root}}).then(() => {
        notify(tr('projects.removed', {name: s.name}))
        if (s.value === space) navigate('.', '', null)
        return loadSpaces()
    }).catch(e => showError(errorMessage(e)))

    useEffect(() => {
        client.query({query: SPACES_QUERY}).then(response => {
            const list = response.data.fileSpaces || []
            setSpaces(list)
            // the stored space no longer exists (e.g. project folder removed): back to the application
            if (lastLocation && !list.some(s => s.value === lastLocation.space)) {
                setSpace('.')
                setDir('')
                setFile(null)
            }
        }).catch(() => {})
    }, [])

    useEffect(() => {
        if (!editOnly) storeLocation({space, dir, file})
    }, [space, dir, file, editOnly])

    const currentSpace = spaces.find(s => s.value === space)
    const spaceName = currentSpace ? currentSpace.name : space
    // absolute path of the space as shown in the editor header (spaces like './build/' are not in the list)
    const spaceRoot = currentSpace ? currentSpace.root : space.replace(/\/$/, '')
    const explicitSave = currentSpace ? !!currentSpace.system : space.indexOf('/etc/') === 0
    const isGit = !!(currentSpace && currentSpace.git)
    const activeKey = file ? tabKey({space, path: file}) : null
    const urlView = view !== 'files' ? view : undefined

    const spaceInfo = (value) => {
        const s = spaces.find(x => x.value === value)
        return {
            root: s ? s.root : value.replace(/\/$/, ''),
            explicit: s ? !!s.system : value.indexOf('/etc/') === 0,
            git: !!(s && s.git)
        }
    }

    // opens the tab if needed (too many: the oldest other tab is closed); patch: e.g. {diff: true}
    const updateTab = useCallback((tabSpace, path, patch) => setTabs(prev => {
        const key = tabKey({space: tabSpace, path})
        const index = prev.findIndex(t => tabKey(t) === key)
        if (index >= 0) {
            if (!patch) return prev
            const next = prev.slice()
            next[index] = {...prev[index], ...patch}
            return next
        }
        const next = [...prev, {space: tabSpace, path, ...patch}]
        while (next.length > MAX_TABS) {
            const drop = next.findIndex(t => tabKey(t) !== key)
            mountedRef.current.delete(tabKey(next[drop]))
            next.splice(drop, 1)
        }
        return next
    }), [setTabs])

    // the file of the url / of a navigation is always a tab
    useEffect(() => {
        if (!editOnly && file) updateTab(space, file)
    }, [space, file, editOnly, updateTab])

    // one request at a time; calls while one is running (e.g. autosave) result in one more request afterwards
    const loadGitStatus = useCallback((fetch) => {
        if (!isGit || editOnly) return
        const request = gitRequestRef.current
        if (request.running && request.space === space && !fetch) {
            request.again = true
            return
        }
        const id = ++request.id
        Object.assign(request, {running: true, again: false, space})
        setGitLoading(true)
        client.query({query: GIT_STATUS_QUERY, fetchPolicy: 'no-cache', variables: {space, fetch: !!fetch}}).then(response => {
            if (request.id === id) setGitStatus(response.data.gitStatus)
        }).catch(() => {
            if (request.id === id) setGitStatus(null)
        }).finally(() => {
            if (request.id !== id) return
            request.running = false
            setGitLoading(false)
            if (request.again) loadGitStatus()
        })
    }, [space, isGit, editOnly])

    useEffect(() => {
        setGitStatus(null)
        if (!isGit) return
        loadGitStatus()
        // changes made outside (terminal, IDE) show up when coming back to the tab
        const onFocus = () => loadGitStatus()
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
    }, [loadGitStatus, isGit])

    // letter per changed file and a dot for each folder containing changes (paths like the url: '/a/b')
    const gitMarks = useMemo(() => {
        const marks = new Map()
        if (!gitStatus) return marks
        gitStatus.files.forEach(f => {
            // a new folder comes as "dir/": the folder itself gets the letter
            const filePath = f.path.replace(/\/$/, '')
            const parts = filePath.split('/')
            for (let i = 1; i < parts.length; i++) {
                const d = '/' + parts.slice(0, i).join('/')
                if (!marks.has(d)) marks.set(d, 'dir')
            }
            marks.set('/' + filePath, gitCode(f))
        })
        return marks
    }, [gitStatus])
    const tabGitMark = useCallback((tab) => tab.space === space ? gitMarks.get(tab.path) : undefined, [space, gitMarks])
    const recentSpaces = useMemo(() => [...new Set([...edited, ...recent].map(r => r.space))], [edited, recent])

    const setExpanded = (next) => {
        expandedRef.current = next
        setExpandedState(next)
        storeExpanded(space, next)
    }

    // silent: errors are shown by the list itself (no error dialog)
    const loadDir = (d) => client.query({query: LIST_QUERY, fetchPolicy: 'no-cache', silent: true, variables: {space, dir: d}})
        .then(response => response.data.listFiles)

    // root of the list and every expanded folder below it, in parallel
    const listRequestRef = useRef({id: 0, space: null, dir: null})
    const loadList = useCallback(() => {
        if (editOnly) return
        const request = listRequestRef.current
        const id = ++request.id
        const sameSpace = request.space === space, firstLoad = !sameSpace || request.dir !== dir
        // entries of the space before must not be clickable while the new one is loading
        if (!sameSpace) setTree(t => Object.keys(t).length ? {} : t)
        setLoading(true)
        setListError(null)
        // called again after a change (new, moved, deleted files) or by the reload button
        if (!firstLoad) clearIndex(space)
        const below = [...expandedRef.current].filter(d => d.indexOf(dir + '/') === 0)
        const rootRequest = loadDir(dir).then(root => {
            // first load: the root is shown right away, expanded folders have a loading row until they are here
            if (firstLoad && below.length && request.id === id) {
                Object.assign(request, {space, dir})
                setTree(t => sameSpace ? {...t, [dir]: root} : {[dir]: root})
            }
            return root
        })
        Promise.all([rootRequest, ...below.map(d => loadDir(d).catch(() => null))]).then(([root, ...children]) => {
            // a newer request is running (other folder or space)
            if (request.id !== id) return
            Object.assign(request, {space, dir})
            const next = {[dir]: root}
            const gone = []
            below.forEach((d, i) => {
                if (children[i]) next[d] = children[i]
                else gone.push(d)
            })
            setTree(next)
            // expanded folders that no longer exist (deleted outside, e.g. in a terminal) are forgotten
            if (gone.length) {
                setExpanded(new Set([...expandedRef.current].filter(d => gone.indexOf(d) < 0)))
            }
            // selected entries that are gone (deleted, renamed) are deselected
            setChecked(c => {
                if (!c.size) return c
                const kept = new Set([...c].filter(p => {
                    const {dir: parent, name} = splitPath(p)
                    return next[parent] && next[parent].entries.some(e => e.name === name)
                }))
                return kept.size === c.size ? c : kept
            })
            setLoading(false)
        }).catch(e => {
            if (request.id !== id) return
            request.space = null
            setListError(errorMessage(e))
            setTree({})
            setLoading(false)
        })
    }, [space, dir, editOnly])

    // the expanded folders belong to the space
    useEffect(() => {
        if (editOnly) return
        const stored = readExpanded(space)
        expandedRef.current = stored
        setExpandedState(stored)
    }, [space, editOnly])

    const toggleDir = (path) => {
        const next = new Set(expandedRef.current)
        if (next.has(path)) {
            next.delete(path)
        } else {
            next.add(path)
            if (!tree[path]) {
                loadDir(path).then(result => setTree(t => ({...t, [path]: result}))).catch(e => notify(errorMessage(e)))
            }
        }
        setExpanded(next)
    }

    useEffect(() => {
        loadList()
    }, [loadList])

    /*
     * after a save (autosave while typing: every 1.5s) the list and the git status are refreshed once the
     * saving stopped for a moment, and only the folders of the saved files (not the whole tree)
     */
    const savedRef = useRef({timer: null, space: null, dirs: new Set()})
    const refreshAfterSaveRef = useRef(null)
    const onSaved = useCallback((tabSpace, path) => {
        setEdited(addEdited(tabSpace, path))
        if (tabSpace !== space) return
        const pending = savedRef.current
        if (pending.space !== tabSpace) pending.dirs.clear()
        pending.space = tabSpace
        pending.dirs.add(splitPath(path).dir)
        clearTimeout(pending.timer)
        pending.timer = setTimeout(() => {
            const dirs = [...pending.dirs]
            pending.dirs.clear()
            if (refreshAfterSaveRef.current) refreshAfterSaveRef.current(pending.space, dirs)
        }, SAVE_REFRESH_DELAY)
    }, [space])
    useEffect(() => () => clearTimeout(savedRef.current.timer), [])
    // latest render: tree / space / loadGitStatus of now, not of the save
    refreshAfterSaveRef.current = (savedSpace, dirs) => {
        if (savedSpace !== space) return
        dirs.forEach(d => {
            // only folders that are loaded (visible or expanded once)
            if (tree[d]) {
                loadDir(d).then(result => setTree(t => t[d] ? {...t, [d]: result} : t)).catch(() => {})
            }
        })
        loadGitStatus()
    }

    useEffect(() => {
        if (!search || !search.text) return
        setSearch(s => ({...s, loading: true}))
        client.query({query: SEARCH_QUERY, fetchPolicy: 'no-cache', variables: {space, dir, text: search.text}}).then(response => {
            setSearch(s => s && s.text === search.text ? {...s, loading: false, result: response.data.searchFiles} : s)
        }).catch(() => setSearch(s => s ? {...s, loading: false} : s))
    }, [search && search.text, space, dir])

    // newView: also switches the tab of the list ('files', 'recent', 'git')
    const navigate = (newSpace, newDir, newFile, newView) => {
        if (newView) setView(newView)
        setSpace(newSpace)
        setDir(newDir)
        setFile(newFile || null)
        // filter and search stay while only the file changes (e.g. a click in the filtered tree)
        if (newSpace !== space || newDir !== dir) {
            setFilter('')
            setSearch(null)
            setChecked(new Set())
            anchorRef.current = null
        }
        // the history tab is no file (not in the recent files)
        if (newFile && newFile !== HISTORY_PATH) {
            addRecent(newSpace, newFile)
            setRecent(readRecent())
        }
        const viewParam = newView ? (newView !== 'files' ? newView : undefined) : urlView
        updateUrl(history, {space: newSpace, dir: newDir, file: newFile || undefined, view: viewParam})
    }

    const openEntry = (entry) => {
        const path = entry.path
        if (isDir(entry)) {
            toggleDir(path)
        } else if (path !== file) {
            navigate(space, dir, path)
        }
    }

    // keeps the list (search, dir) as it is, only the file changes
    const openFileHere = (p, showDiff) => {
        setFile(p)
        if (showDiff !== undefined) updateTab(space, p, {diff: !!showDiff})
        if (p !== HISTORY_PATH) {
            addRecent(space, p)
            setRecent(readRecent())
        }
        updateUrl(history, {space, dir, file: p, view: urlView})
    }
    // the editor jumps to the line of the hit (a new object for every click)
    const openSearchHit = (hit) => {
        const p = joinPath('', hit.path)
        if (hit.line) updateTab(space, p, {diff: false, goTo: {line: hit.line, text: search && search.text}})
        openFileHere(p)
    }
    const openGitFile = (f) => openFileHere(joinPath('', f.path), f.index !== '?' && f.index !== 'A')

    // tab of another space: the space (and the folder of the file) is shown too
    const selectTab = (tab) => {
        if (tab.space === space) {
            openFileHere(tab.path)
        } else {
            navigate(tab.space, splitPath(tab.path).dir, tab.path)
        }
    }
    const closeEditor = () => {
        setFile(null)
        updateUrl(history, {space, dir, view: urlView})
    }
    // closes the tabs matching remove(tab); if the active one is closed, its neighbour is activated
    const removeTabs = (remove) => {
        const closing = tabs.filter(remove)
        if (!closing.length) return
        const index = tabs.findIndex(t => tabKey(t) === activeKey)
        const rest = tabs.filter(t => !remove(t))
        closing.forEach(t => {
            mountedRef.current.delete(tabKey(t))
            statusStore.remove(tabKey(t))
        })
        setTabs(rest)
        if (activeKey && !rest.some(t => tabKey(t) === activeKey)) {
            const next = rest[Math.min(index, rest.length - 1)]
            if (next) selectTab(next)
            else closeEditor()
        }
    }
    const removeListedTabs = (list) => {
        const keys = new Set(list.map(tabKey))
        removeTabs(t => keys.has(tabKey(t)))
    }
    // system files are only saved explicitly: unsaved changes would be lost -> confirmation first
    const closeTabs = (list) => {
        const unsaved = list.filter(t => statusStore.get(tabKey(t)) === 'unsaved' && spaceInfo(t.space).explicit)
        if (unsaved.length) {
            setDialog({key: 'closeTab', tabs: list, unsaved})
        } else {
            removeListedTabs(list)
        }
    }
    const closeTab = (tab) => closeTabs([tab])
    const tabMenuItems = (tab) => {
        const index = tabs.findIndex(t => tabKey(t) === tabKey(tab))
        const isFile = tab.path !== HISTORY_PATH
        return [
            isFile && {name: tr('info.title'), icon: 'view', onClick: () => setInfoTarget({space: tab.space, path: tab.path})},
            {name: tr('closeTab'), icon: 'delete', divider: true, onClick: () => closeTab(tab)},
            {name: tr('closeOtherTabs'), onClick: () => closeTabs(tabs.filter(t => tabKey(t) !== tabKey(tab)))},
            {name: tr('closeTabsRight'), onClick: () => closeTabs(tabs.slice(index + 1))},
            {name: tr('closeAllTabs'), onClick: () => closeTabs(tabs)},
            isFile && {name: tr('revealInTree'), icon: 'tree', divider: true, onClick: () => revealFile(tab.space, tab.path)}
        ]
    }
    const openRecent = (r) => navigate(r.space, splitPath(r.path).dir, r.path)

    // the editor of the tab loads the file again
    const reloadTab = (t) => ({...t, rev: (t.rev || 0) + 1, goTo: undefined})
    // files reset to HEAD: their editors load them again; new files were deleted: their tabs are closed
    const onDiscarded = ({restored, removed}) => {
        loadList()
        const matches = (paths) => (t) => t.space === space && paths.indexOf(t.path.substring(1)) >= 0
        removeTabs(matches(removed))
        setTabs(prev => prev.map(t => matches(restored)(t) ? reloadTab(t) : t))
    }
    // branch switch / pull: every open file of the space may have changed (the history tab keeps its state)
    const onFilesChanged = () => {
        loadList()
        setTabs(prev => prev.map(t => t.space === space && t.path !== HISTORY_PATH ? reloadTab(t) : t))
        setHistoryRevision(r => r + 1)
    }
    // history of the repository as tab (HistoryView)
    const openHistory = () => {
        if (!isGit) return
        updateTab(space, HISTORY_PATH)
        openFileHere(HISTORY_PATH)
    }

    const changeView = (newView) => {
        setView(newView)
        updateUrl(history, {space, dir, file: file || undefined, view: newView !== 'files' ? newView : undefined})
    }

    // drag handle between list and editor: only the css variable changes while dragging (no render)
    const startResize = (e) => {
        if (e.button !== 0 || !layoutRef.current) return
        e.preventDefault()
        const handle = e.currentTarget, layout = layoutRef.current
        const startX = e.clientX, startWidth = listWidth
        const max = Math.max(MIN_LIST_WIDTH, layout.getBoundingClientRect().width - 400)
        let width = startWidth
        handle.setPointerCapture(e.pointerId)
        handle.classList.add('dragging')
        const move = (ev) => {
            width = Math.round(Math.min(max, Math.max(MIN_LIST_WIDTH, startWidth + ev.clientX - startX)))
            layout.style.setProperty('--files-list-width', width + 'px')
        }
        const end = () => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            handle.classList.remove('dragging')
            setListWidth(width)
            storeListWidth(width)
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
    }
    const setTerminal = (next) => {
        setTerminalState(next)
        storeTerminal(next)
    }
    const toggleTerminal = () => setTerminal({...terminal, open: !terminal.open})
    // drag handle above the terminal (like the one of the list): only the css variable changes while dragging
    const startTerminalResize = (e) => {
        if (e.button !== 0 || !editorColumnRef.current) return
        e.preventDefault()
        const handle = e.currentTarget, column = editorColumnRef.current
        const startY = e.clientY, startHeight = terminal.height
        const max = Math.max(MIN_TERMINAL_HEIGHT, column.getBoundingClientRect().height - 160)
        let height = startHeight
        handle.setPointerCapture(e.pointerId)
        handle.classList.add('dragging')
        const move = (ev) => {
            height = Math.round(Math.min(max, Math.max(MIN_TERMINAL_HEIGHT, startHeight - (ev.clientY - startY))))
            column.style.setProperty('--files-terminal-height', height + 'px')
        }
        const end = () => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            handle.classList.remove('dragging')
            setTerminal({...terminal, height})
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
    }

    const resetWidth = () => {
        setListWidth(DEFAULT_LIST_WIDTH)
        storeListWidth(DEFAULT_LIST_WIDTH)
    }

    const runOperation = (operation, path, newName) => client.mutate({
        mutation: OPERATION_MUTATION,
        variables: {space, path, operation, newName}
    }).then(response => {
        loadList()
        return response.data.fileOperation
    })

    // moves files / folders (paths) into the folder target; open tabs and expanded folders follow
    const moveEntries = async (paths, target) => {
        const moves = []
        for (const p of paths) {
            // already there, or a folder into itself
            if (splitPath(p).dir === target || target === p || target.indexOf(p + '/') === 0) continue
            try {
                const response = await client.mutate({mutation: OPERATION_MUTATION, silent: true, variables: {space, path: p, operation: 'move', target}})
                moves.push([p, joinPath('', response.data.fileOperation.path)])
            } catch (e) {
                showError(tr('moveError', {name: splitPath(p).name, message: errorMessage(e)}))
            }
        }
        if (!moves.length) return
        const moved = (p) => {
            for (const [from, to] of moves) {
                if (p === from) return to
                if (p.indexOf(from + '/') === 0) return to + p.substring(from.length)
            }
            return null
        }
        setTabs(prev => prev.map(t => t.space === space && moved(t.path) ? {...t, path: moved(t.path)} : t))
        const nextExpanded = new Set([...expandedRef.current].map(d => moved(d) || d))
        if (target !== dir) nextExpanded.add(target)
        setExpanded(nextExpanded)
        setChecked(new Set())
        if (file && moved(file)) navigate(space, dir, moved(file))
        loadList()
        notify(moves.length === 1 ? tr('moved', {name: splitPath(moves[0][0]).name, target: target || '/'}) :
            tr('movedMulti', {count: moves.length, target: target || '/'}))
    }

    // uploads files (from the desktop) into the folder target, one after the other
    const uploadFiles = async (fileList, target) => {
        const list = [...fileList].filter(f => f && f.name)
        if (!list.length) return
        let done = 0
        for (const f of list) {
            notify(tr('uploading', {name: f.name, index: done + 1, count: list.length}))
            const ok = await new Promise(resolve => UploadUtil.uploadData({
                blob: f, fileName: f.name, uploadTo: '/graphql/upload',
                data: {keepFileName: true, createMediaEntry: false, uploadDir: space + target},
                onLoad: (e) => {
                    const result = e.target.response
                    const status = result && (typeof result === 'string' ? JSON.parse(result) : result).status
                    if (status !== 'success') showError(tr('uploadError', {name: f.name}))
                    resolve(status === 'success')
                },
                onError: () => {
                    showError(tr('uploadError', {name: f.name}))
                    resolve(false)
                }
            }))
            if (ok) done++
        }
        if (target !== dir && !expandedRef.current.has(target)) {
            setExpanded(new Set([...expandedRef.current, target]))
        }
        loadList()
        if (done) notify(tr('uploaded', {count: done, target: target || '/'}))
    }

    /*
     * drag & drop in the tree: rows are dragged to move them (with the selection), files from the desktop are
     * uploaded. Target: the folder under the pointer (or the folder of the file under it), else the root.
     */
    const DRAG_TYPE = 'application/x-lunuc-files'
    const dragKind = (e) => {
        const types = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.types) || [])
        return types.indexOf(DRAG_TYPE) >= 0 ? 'move' : types.indexOf('Files') >= 0 ? 'upload' : null
    }
    const dragHandlers = {
        start: (e, entry) => {
            const paths = checked.has(entry.path) ? checkedEntries.map(c => c.path) : [entry.path]
            e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({space, paths}))
            e.dataTransfer.setData('text/plain', paths.join('\n'))
            e.dataTransfer.effectAllowed = 'move'
        },
        over: (e, entry) => {
            const kind = dragKind(e)
            if (!kind) return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = kind === 'move' ? 'move' : 'copy'
            const target = entry ? (isDir(entry) ? entry.path : entry.parent) : dir
            if (target !== dropTarget) setDropTarget(target)
        },
        drop: (e, entry) => {
            const kind = dragKind(e)
            if (!kind) return
            e.preventDefault()
            e.stopPropagation()
            const target = entry ? (isDir(entry) ? entry.path : entry.parent) : dir
            setDropTarget(null)
            if (kind === 'move') {
                try {
                    const data = JSON.parse(e.dataTransfer.getData(DRAG_TYPE))
                    // only inside the same space
                    if (data.space === space) moveEntries(data.paths, target)
                } catch (err) {
                    // no data
                }
            } else {
                uploadFiles(e.dataTransfer.files, target)
            }
        },
        end: () => setDropTarget(null)
    }

    /*
     * visible rows of the tree (depth first). With a filter: matching entries and the folders leading to them.
     * Expanded folders that are not loaded yet show a loading row.
     */
    const filterText = filter.trim().toLowerCase()
    const treeEntries = useMemo(() => {
        const f = filterText
        // all: inside a folder that matches the filter everything is shown (its content is not filtered)
        const walk = (d, depth, all) => {
            const node = tree[d]
            if (!node) return []
            const rows = []
            sortEntries(node.entries, sort).forEach(e => {
                const path = joinPath(d, e.name)
                const row = {...e, path, parent: d, depth}
                const matches = all || !f || e.name.toLowerCase().indexOf(f) >= 0
                const open = isDir(e) && expanded.has(path)
                let children = []
                if (open) {
                    children = tree[path] ? walk(path, depth + 1, matches) :
                        (matches ? [{placeholder: true, path: path + '/…', depth: depth + 1}] : [])
                }
                if (matches || children.length) {
                    rows.push(row, ...children)
                }
            })
            return rows
        }
        return walk(dir, 0, false)
    }, [tree, expanded, dir, filterText, sort])

    // from two characters on the filter also finds files in folders that are not open (index of the space)
    const indexNeeded = !editOnly && filterText.length > 1
    useEffect(() => {
        if (!indexNeeded) return
        let active = true
        // tree: after a change the index is loaded again (clearIndex), otherwise it comes from the cache
        const timer = setTimeout(() => loadIndex(space).then(data => {
            if (active) setIndex(i => i && i.data === data ? i : {space, data})
        }).catch(() => {
            // no index: only the loaded folders are filtered
            if (active) setIndex({space, data: {paths: []}})
        }), 150)
        return () => {
            active = false
            clearTimeout(timer)
        }
    }, [indexNeeded, space, tree])
    const spaceIndex = indexNeeded && index && index.space === space ? index.data : null
    const entries = useMemo(() => {
        if (!spaceIndex) return treeEntries
        const {hits, count} = filterIndex(spaceIndex.paths, filterText, dir, new Set(treeEntries.map(e => e.path)))
        return count ? [...treeEntries, {heading: tr('moreHits', {count}), path: '::more', truncated: hits.length < count}, ...hits] : treeEntries
    }, [treeEntries, spaceIndex, filterText, dir])
    const selectable = useMemo(() => entries.filter(e => !e.placeholder && !e.heading), [entries])

    const checkEntry = (entry, range) => {
        const anchor = anchorRef.current
        const from = range && anchor ? selectable.findIndex(e => e.path === anchor) : -1
        setChecked(c => {
            const next = new Set(c)
            if (from >= 0) {
                const to = selectable.findIndex(e => e.path === entry.path)
                for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
                    next.add(selectable[i].path)
                }
            } else if (next.has(entry.path)) {
                next.delete(entry.path)
            } else {
                next.add(entry.path)
            }
            return next
        })
        if (from < 0) {
            anchorRef.current = entry.path
        }
    }
    const clearChecked = () => {
        setChecked(new Set())
        anchorRef.current = null
    }
    const checkedEntries = checked.size ? selectable.filter(e => checked.has(e.path)) : []

    const deleteEntries = (toDelete) => {
        const paths = toDelete.map(e => e.path)
        return client.mutate({mutation: DELETE_MUTATION, variables: {space, paths}}).then(() => {
            // deleted folders (and folders inside them) are no longer expanded
            const expandedLeft = [...expandedRef.current].filter(d => !paths.some(p => d === p || d.indexOf(p + '/') === 0))
            if (expandedLeft.length !== expandedRef.current.size) {
                setExpanded(new Set(expandedLeft))
            }
            loadList()
            notify(toDelete.length === 1 ? tr('done.delete', {name: toDelete[0].name}) : tr('done.deleteMulti', {count: toDelete.length}))
            removeTabs(t => t.space === space && paths.some(p => t.path === p || t.path.indexOf(p + '/') === 0))
        }).catch(() => {})
    }

    // search in the file contents instead of the names
    const searchContent = () => {
        setSearch({text: filter.trim()})
        setFilter('')
    }

    const onSort = (key) => setSort(s => ({key, desc: s.key === key ? !s.desc : key !== 'name'}))

    const renameEntry = (entry) => setDialog({key: 'name', operation: 'rename', entry, value: entry.name})

    const menuItems = menu ? [
        {name: tr('info.title'), icon: 'view', onClick: () => setInfoTarget({space, path: menu.entry.path})},
        {name: tr('renameFile'), icon: 'edit', onClick: () => renameEntry(menu.entry)},
        {name: tr('copyFile'), icon: 'contentCopy', onClick: () => {
            const n = menu.entry.name
            const pos = n.lastIndexOf('.')
            setDialog({key: 'name', operation: 'copy', entry: menu.entry, value: pos > 0 ? n.substring(0, pos) + '_copy' + n.substring(pos) : n + '_copy'})
        }},
        isDir(menu.entry) && {name: tr('createFileHere'), icon: 'add', onClick: () => setDialog({key: 'name', operation: 'touch', parent: menu.entry.path, value: ''})},
        isDir(menu.entry) && {name: tr('createFolderHere'), icon: 'folder', onClick: () => setDialog({key: 'name', operation: 'mkdir', parent: menu.entry.path, value: ''})},
        isDir(menu.entry) && {name: tr('uploadHere'), icon: 'upload', onClick: () => showUpload(menu.entry.path)},
        isDir(menu.entry) && {name: tr('openAsRoot'), icon: 'tree', onClick: () => navigate(space, menu.entry.path, file)},
        {name: checked.has(menu.entry.path) && checked.size > 1 ? tr('moveSelected', {count: checkedEntries.length}) : tr('moveTo'), icon: 'launch',
            onClick: () => setDialog({
                key: 'move', value: menu.entry.parent || '/',
                entries: checked.has(menu.entry.path) && checked.size > 1 ? checkedEntries : [menu.entry]
            })},
        !isDir(menu.entry) && {name: tr('download'), icon: 'download', onClick: () => download(space, menu.entry.path, menu.entry.name)},
        {name: tr(checked.has(menu.entry.path) ? 'deselect' : 'select'), icon: 'done', onClick: () => checkEntry(menu.entry)},
        checked.has(menu.entry.path) && checked.size > 1 ?
            {name: tr('deleteSelected', {count: checkedEntries.length}), icon: 'delete', danger: true, divider: true, onClick: () => setDialog({key: 'delete', entries: checkedEntries})} :
            {name: tr('deleteFile'), icon: 'delete', danger: true, divider: true, onClick: () => setDialog({key: 'delete', entries: [menu.entry]})}
    ] : []

    const closeNameDialog = (e) => {
        if (e.key !== 'save') {
            setDialog(null)
            return
        }
        // ref: always the latest input, independent of the render the dialog's handler comes from
        const value = nameValueRef.current.trim()
        if (!isValidName(value)) {
            setDialog({...dialog, error: tr('invalidName')})
            return
        }
        const {operation, entry} = dialog
        // new entries: in the folder of the menu (parent) or the root of the list
        const parent = entry ? entry.parent : (dialog.parent !== undefined ? dialog.parent : dir)
        const path = entry ? entry.path : joinPath(parent, value)
        if (!entry && parent !== dir && !expandedRef.current.has(parent)) {
            setExpanded(new Set([...expandedRef.current, parent]))
        }
        runOperation(operation, path, entry ? value : undefined).then(() => {
            setDialog(null)
            notify(tr('done.' + operation, {name: value}))
            if (operation === 'touch') {
                navigate(space, dir, path)
            } else if (operation === 'rename') {
                // open tabs of the file (or of files inside the renamed folder) follow
                const target = joinPath(parent, value)
                const moved = (p) => p === path ? target : p.indexOf(path + '/') === 0 ? target + p.substring(path.length) : null
                setTabs(prev => prev.map(t => t.space === space && moved(t.path) ? {...t, path: moved(t.path)} : t))
                if (file && moved(file)) {
                    navigate(space, dir, moved(file))
                }
            }
        }).catch(() => {})
    }

    if (editOnly) {
        return file ? <FileEditor key={space + '|' + file} space={space} spaceRoot={spaceRoot} explicitSave={explicitSave}
                                  filePath={file} editOnly/> : null
    }

    const scrollToRow = (p) => {
        setScrollTarget(p)
        // not found (e.g. hidden by the list limit): stop trying
        setTimeout(() => setScrollTarget(t => t === p ? null : t), 5000)
    }

    // expands the folders leading to a file (quick open), if it is below the root of the list
    const reveal = (p) => {
        if (p.indexOf(dir + '/') !== 0) return
        const next = new Set(expandedRef.current)
        const parts = splitPath(p).dir.substring(dir.length).split('/').filter(x => x)
        let current = dir
        parts.forEach(part => {
            current += '/' + part
            if (!next.has(current)) {
                next.add(current)
                const d = current
                if (!tree[d]) loadDir(d).then(result => setTree(t => ({...t, [d]: result}))).catch(() => {})
            }
        })
        if (next.size !== expandedRef.current.size) setExpanded(next)
    }

    /*
     * shows a file in the tree: tab "Files", folders leading to it expanded, file opened and scrolled into view.
     * File of another space or outside of the root of the list: the space is opened at its root; the expanded
     * folders are stored first, the list loads them with the root.
     */
    const revealFile = (targetSpace, p) => {
        setSearch(null)
        setFilter('')
        if (targetSpace === space && p.indexOf(dir + '/') === 0) {
            reveal(p)
            navigate(space, dir, p, 'files')
        } else {
            const parts = splitPath(p).dir.split('/').filter(x => x)
            const next = readExpanded(targetSpace)
            parts.forEach((part, i) => next.add('/' + parts.slice(0, i + 1).join('/')))
            storeExpanded(targetSpace, next)
            if (targetSpace === space) {
                expandedRef.current = next
                setExpandedState(next)
            }
            navigate(targetSpace, '', p, 'files')
        }
        scrollToRow(p)
    }

    // changed files of the repository that can be opened (F8 / arrows in the diff)
    const changedFiles = gitStatus ? gitStatus.files.filter(f => gitCode(f) !== 'D' && !f.path.endsWith('/')) : []
    const gotoChangedFile = (delta) => {
        if (!changedFiles.length) return
        const index = changedFiles.findIndex(f => '/' + f.path === file)
        const next = changedFiles[index < 0 ? (delta > 0 ? 0 : changedFiles.length - 1) : (index + delta + changedFiles.length) % changedFiles.length]
        openGitFile(next)
    }

    keyHandlerRef.current = (e) => {
        if (quickOpen || showShortcuts) return
        const target = e.target
        const typing = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
        if (isMod(e) && !e.shiftKey && !e.altKey && e.code === 'KeyP') {
            e.preventDefault()
            setQuickOpen(true)
        } else if (isMod(e) && e.shiftKey && !e.altKey && e.code === 'KeyF') {
            e.preventDefault()
            if (view !== 'files') changeView('files')
            setSearch(null)
            setTimeout(() => filterRef.current && filterRef.current.focus())
        } else if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyW') {
            e.preventDefault()
            if (tabs.length) closeTabs(tabs)
        } else if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyW') {
            e.preventDefault()
            const tab = tabs.find(t => tabKey(t) === activeKey)
            if (tab) closeTab(tab)
        } else if (e.ctrlKey && e.altKey && !e.metaKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && tabs.length) {
            e.preventDefault()
            const index = tabs.findIndex(t => tabKey(t) === activeKey)
            const delta = e.key === 'ArrowRight' ? 1 : -1
            selectTab(tabs[index < 0 ? 0 : (index + delta + tabs.length) % tabs.length])
        } else if (e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'Backquote') {
            e.preventDefault()
            toggleTerminal()
        } else if (e.ctrlKey && e.altKey && !e.metaKey && e.code === 'KeyH' && isGit) {
            e.preventDefault()
            openHistory()
        } else if (e.key === 'F8' && isGit) {
            e.preventDefault()
            gotoChangedFile(e.shiftKey ? -1 : 1)
        } else if (e.key === '?' && !typing && !e.metaKey && !e.ctrlKey) {
            e.preventDefault()
            setShowShortcuts(true)
        }
    }

    if (activeKey) {
        mountedRef.current.add(activeKey)
    }
    const editors = tabs.filter(t => mountedRef.current.has(tabKey(t))).map(tab => {
        const key = tabKey(tab), info = spaceInfo(tab.space)
        if (tab.path === HISTORY_PATH) {
            const tabSpace = spaces.find(s => s.value === tab.space)
            return <StyledPane key={key} data-active={key === activeKey}>
                <HistoryTab space={tab.space} spaceName={tabSpace ? tabSpace.name : tab.space} revision={historyRevision} on={on}/>
            </StyledPane>
        }
        // old path of a renamed file (base of the diff) and position in the changed files, known for the current space
        const inDiff = !!tab.diff && tab.space === space
        const gitFile = inDiff && gitStatus ? gitStatus.files.find(f => '/' + f.path === tab.path) : null
        return <StyledPane key={key + '|' + (tab.rev || 0)} data-active={key === activeKey}>
            <EditorTab space={tab.space} path={tab.path} root={info.root} explicit={info.explicit} git={info.git}
                       diff={!!tab.diff} diffBase={(gitFile && gitFile.origPath) || undefined}
                       changedIndex={inDiff ? changedFiles.findIndex(f => '/' + f.path === tab.path) : -1}
                       changedTotal={inDiff ? changedFiles.length : 0}
                       goTo={tab.goTo} statusStore={statusStore} on={on}/>
        </StyledPane>
    })

    // target: folder for the upload (from the menu of a folder), else the root of the list
    const showUpload = (target) => {
        clearTimeout(dropTimerRef.current)
        setUploadTarget(typeof target === 'string' ? target : null)
        setShowDrop(true)
    }

    let listContent
    if (search) {
        const hits = search.result ? search.result.hits : []
        listContent = search.loading ? <StyledEmpty><CircularProgress size={20}/></StyledEmpty> :
            !hits.length ? <StyledEmpty>{search.result && search.result.timedOut ? tr('searchTimedOut') : tr('noHits')}</StyledEmpty> :
                [hits.map(hit => <StyledSearchRow key={hit.path} data-selected={joinPath('', hit.path) === file}
                                                  onClick={() => openSearchHit(hit)}>
                    <div data-text>
                        <div>{hit.path}{hit.count > 1 && <small style={{display: 'inline', marginLeft: '0.5rem'}}>{tr('hitCount', {count: hit.count})}</small>}</div>
                        <small>{hit.line ? hit.line + ': ' : ''}{hit.text}</small>
                    </div>
                </StyledSearchRow>), search.result.truncated && <StyledEmpty key="more">{tr(search.result.timedOut ? 'searchTimedOut' : 'searchTruncated')}</StyledEmpty>]
    } else if (listError) {
        listContent = <StyledEmpty><Typography color="error" variant="body2">{listError}</Typography></StyledEmpty>
    } else if (!tree[dir]) {
        listContent = <StyledEmpty><CircularProgress size={20}/></StyledEmpty>
    } else if (!entries.length) {
        listContent = <StyledEmpty>{!filter ? tr('emptyFolder') : indexNeeded && !spaceIndex ? tr('loadingIndex') : tr('noMatch')}</StyledEmpty>
    } else {
        listContent = null
    }

    latestRef.current = {
        openEntry, checkEntry, renameEntry, selectTab, closeTab, closeEditor, gotoChangedFile, openRecent, addProject, removeProject,
        loadGitStatus, openGitFile, openHistory, toggleTerminal,
        openMenu: (entry, position) => setMenu({entry, position}),
        deleteEntry: (entry) => setDialog({key: 'delete', entries: [entry]}),
        dragStart: dragHandlers.start,
        dragOver: dragHandlers.over,
        dragDrop: dragHandlers.drop,
        dragEnd: dragHandlers.end,
        scrolled: () => setScrollTarget(null),
        openTabMenu: (tab, position) => setTabMenu({tab, position}),
        closeAllTabs: () => closeTabs(tabs),
        saved: onSaved,
        toggleDiff: (tabSpace, path, diff) => updateTab(tabSpace, path, {diff}),
        historyOpenFile: (tabSpace, p) => tabSpace === space ? openFileHere(p) : navigate(tabSpace, splitPath(p).dir, p),
        historyFilesChanged: (tabSpace) => {
            if (tabSpace === space) {
                loadGitStatus()
                onFilesChanged()
            }
        },
        selectProject: (value) => navigate(value, '', null),
        branchSwitched: () => {
            loadGitStatus()
            onFilesChanged()
        },
        discarded: onDiscarded,
        filesChanged: onFilesChanged,
        committed: () => setHistoryRevision(r => r + 1),
        gitInfo: (p) => setInfoTarget({space, path: '/' + p}),
        gitReveal: (p) => revealFile(space, '/' + p)
    }

    const showGitPanel = isGit && view === 'git'
    const listView = view === 'git' && !isGit ? 'files' : view
    const recentPanel = <RecentPanel edited={edited} opened={recent} spaces={spaces} activeKey={activeKey} onOpen={on.openRecent}/>

    const content = <>
        <StyledSpaces>
            <ProjectSwitcher spaces={spaces} current={space} onSelect={on.selectProject}
                             onAdd={on.addProject} onRemove={on.removeProject}
                             recentSpaces={recentSpaces}/>
            {isGit && gitStatus && <BranchSwitcher space={space} status={gitStatus} icon={BRANCH_ICON}
                                                   onSwitched={on.branchSwitched}/>}
            {isGit && <Tooltip title={tr('history.open') + ' (' + shortcut('ctrl+alt+H') + ')'}>
                <IconButton size="small" aria-label={tr('history.open')} onClick={openHistory}><AccountTreeIcon fontSize="small"/></IconButton>
            </Tooltip>}
            <span data-spacer/>
            <Tooltip title={tr('quickOpen') + ' (' + shortcut('mod+P') + ')'}>
                <IconButton size="small" aria-label={tr('quickOpen')} onClick={() => setQuickOpen(true)}><SearchIcon fontSize="small"/></IconButton>
            </Tooltip>
            <Tooltip title={tr(terminal.open ? 'terminal.hide' : 'terminal.show') + ' (' + shortcut('ctrl+`') + ')'}>
                <IconButton size="small" aria-label={tr('terminal.show')} color={terminal.open ? 'primary' : 'default'}
                            onClick={toggleTerminal}><TerminalIcon fontSize="small"/></IconButton>
            </Tooltip>
            <Tooltip title={tr('shortcuts.title') + ' (?)'}>
                <IconButton size="small" aria-label={tr('shortcuts.title')} onClick={() => setShowShortcuts(true)}><KeyboardIcon fontSize="small"/></IconButton>
            </Tooltip>
        </StyledSpaces>
        <StyledLayout ref={layoutRef} data-has-file={file ? 'true' : 'false'} data-fill={props.fill ? 'true' : undefined}
                      data-page={embedded ? undefined : 'true'}
                      style={{'--files-list-width': listWidth + 'px'}}>
            <StyledPanel data-panel="list" tabIndex={-1} style={{outline: 'none'}}
                         onKeyDown={(e) => {
                             if (e.key === 'Escape' && checked.size) {
                                 clearChecked()
                             } else if ((e.key === 'Delete' || e.key === 'Backspace') && checkedEntries.length && e.target.tagName !== 'INPUT') {
                                 e.preventDefault()
                                 setDialog({key: 'delete', entries: checkedEntries})
                             }
                         }}
>
                <StyledTabs value={listView} onChange={(e, v) => changeView(v)} variant="fullWidth">
                    <Tab value="files" label={tr('git.tabFiles')}/>
                    <Tab value="recent" label={tr('tabRecent')}/>
                    {isGit && <Tab value="git" aria-label={gitStatus && gitStatus.files.length ? tr('git.tabChangesCount', {count: gitStatus.files.length}) : undefined}
                                   label={<>{tr('git.tabChanges')}{gitStatus && gitStatus.files.length > 0 && <span data-count>{gitStatus.files.length}</span>}</>}/>}
                </StyledTabs>
                {showGitPanel ? <GitPanel space={space} status={gitStatus} loading={gitLoading} currentFile={file}
                                          onRefresh={on.loadGitStatus} onOpenFile={on.openGitFile} onDiscarded={on.discarded} onFilesChanged={on.filesChanged}
                                          onOpenHistory={on.openHistory} onCommitted={on.committed}
                                          onInfo={on.gitInfo} onReveal={on.gitReveal}/> :
                    listView === 'recent' ? recentPanel : <>
                <StyledToolbar>
                    <Breadcrumb spaceName={spaceName} dir={dir} onNavigate={(d) => navigate(space, d, null)}/>
                    {loading && <CircularProgress size={16}/>}
                    <Tooltip title={tr('reload')}>
                        <IconButton size="small" aria-label={tr('reload')} onClick={loadList}><RefreshIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <Tooltip title={tr('createFile')}>
                        <IconButton size="small" aria-label={tr('createFile')}
                                    onClick={() => setDialog({key: 'name', operation: 'touch', value: ''})}><NoteAddIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <Tooltip title={tr('createFolder')}>
                        <IconButton size="small" aria-label={tr('createFolder')}
                                    onClick={() => setDialog({key: 'name', operation: 'mkdir', value: ''})}><CreateNewFolderIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <Tooltip title={tr('upload')}>
                        <IconButton size="small" aria-label={tr('upload')} onClick={showUpload}><CloudUploadIcon fontSize="small"/></IconButton>
                    </Tooltip>
                </StyledToolbar>
                <StyledFilter>
                    {search ?
                        <Chip label={tr('searchChip', {text: search.text})} onDelete={() => setSearch(null)}
                              deleteIcon={<ClearIcon/>} color="primary" variant="outlined"/>
                        :
                        <TextField size="small" fullWidth type="search" placeholder={tr('filterPlaceholder')} inputRef={filterRef}
                                   value={filter}
                                   onChange={(e) => setFilter(e.target.value)}
                                   onKeyDown={(e) => {
                                       if (e.key === 'Enter' && filter.trim()) {
                                           searchContent()
                                       } else if (e.key === 'ArrowDown') {
                                           // on to the hits
                                           const list = layoutRef.current && layoutRef.current.querySelector('[role="tree"]')
                                           if (list) {
                                               e.preventDefault()
                                               list.focus()
                                           }
                                       } else if (e.key === 'Escape') {
                                           setFilter('')
                                       }
                                   }}
                                   slotProps={{input: {
                                       startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small"/></InputAdornment>,
                                       endAdornment: filterText ? <button type="button" data-content-search title={tr('filterHelp')}
                                                                          onClick={searchContent}>{shortcut('enter') + ' ' + tr('filterContent')}</button> : null
                                   }}}/>
                    }
                </StyledFilter>
                {!search && checkedEntries.length > 0 && <StyledSelectionBar>
                    <span>{tr('selected', {count: checkedEntries.length})}</span>
                    <Tooltip title={tr('selectAll')}>
                        <IconButton size="small" aria-label={tr('selectAll')}
                                    onClick={() => setChecked(new Set(selectable.map(e => e.path)))}><SelectAllIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <Tooltip title={tr('moveSelected', {count: checkedEntries.length})}>
                        <IconButton size="small" aria-label={tr('moveSelected', {count: checkedEntries.length})}
                                    onClick={() => setDialog({key: 'move', value: dir || '/', entries: checkedEntries})}><DriveFileMoveIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <Tooltip title={tr('deleteSelected', {count: checkedEntries.length})}>
                        <IconButton size="small" color="error" aria-label={tr('deleteSelected', {count: checkedEntries.length})}
                                    onClick={() => setDialog({key: 'delete', entries: checkedEntries})}><DeleteIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <Tooltip title={tr('clearSelection') + ' (Esc)'}>
                        <IconButton size="small" aria-label={tr('clearSelection')} onClick={clearChecked}><CloseIcon fontSize="small"/></IconButton>
                    </Tooltip>
                </StyledSelectionBar>}
                {!search && <StyledHeader>
                    <SortButton sortKey="name" sort={sort} onSort={onSort}>{tr('name')}</SortButton>
                    <SortButton sortKey="size" sort={sort} onSort={onSort}>{tr('size')}</SortButton>
                    <SortButton sortKey="mtime" sort={sort} onSort={onSort}>{tr('modified')}</SortButton>
                </StyledHeader>}
                {/* empty folder: files can be dropped too */}
                {listContent ? <StyledRows data-drop-root={dropTarget !== null && dropTarget === dir ? 'true' : undefined}
                                           onDragOver={(e) => dnd.over(e, null)}
                                           onDrop={(e) => dnd.drop(e, null)}
                                           onDragLeave={(e) => {
                                               if (!e.currentTarget.contains(e.relatedTarget)) dnd.end()
                                           }}>{listContent}</StyledRows> :
                    <TreeList entries={entries} file={file} checked={checked} expanded={expanded} gitMarks={gitMarks}
                              dropTarget={dropTarget} dropRoot={dropTarget !== null && dropTarget === dir}
                              selecting={checkedEntries.length > 0} dnd={dnd}
                              footer={tree[dir].truncated ? tr('listTruncated') : spaceIndex && spaceIndex.truncated ? tr('indexTruncated') :
                                  spaceIndex && entries.some(e => e.truncated) ? tr('searchTruncated') : null}
                              scrollTarget={scrollTarget} onScrolled={on.scrolled}
                              onOpen={on.openEntry} onCheck={on.checkEntry} onMenu={on.openMenu}
                              onRename={on.renameEntry} onDelete={on.deleteEntry}/>}

                </>}

                {showDrop && <StyledDropOverlay onDragLeave={(e) => {
                    // only when the pointer leaves the overlay itself (not one of its children)
                    if (!e.currentTarget.contains(e.relatedTarget)) {
                        setShowDrop(false)
                    }
                }}>
                    <div style={{display: 'flex', alignItems: 'center', marginBottom: '0.5rem'}}>
                        <Typography variant="subtitle2" style={{flex: 1}}>{tr('uploadTo', {path: spaceName + ((uploadTarget !== null ? uploadTarget : dir) || '/')})}</Typography>
                        <IconButton size="small" aria-label={_t('core.cancel')} onClick={() => setShowDrop(false)}><CloseIcon fontSize="small"/></IconButton>
                    </div>
                    <FileDrop maxSize={10000000} multi style={{width: '100%', height: '100%'}}
                              accept="*/*"
                              uploadTo="/graphql/upload"
                              data={{keepFileName: true, createMediaEntry: false, uploadDir: space + (uploadTarget !== null ? uploadTarget : dir)}}
                              resizeImages={false}
                              onSuccess={() => {
                                  loadList()
                                  clearTimeout(dropTimerRef.current)
                                  dropTimerRef.current = setTimeout(() => setShowDrop(false), 2000)
                              }}
                              label={tr('dropHere')}/>
                </StyledDropOverlay>}
            </StyledPanel>

            <StyledResizer data-resizer>
                <ResizeHandle title={tr('resizeHint')} onPointerDown={startResize} onDoubleClick={resetWidth}/>
            </StyledResizer>

            <StyledEditorColumn data-panel="editor" ref={editorColumnRef}
                                style={{'--files-terminal-height': terminal.height + 'px'}}>
                <StyledPanel data-editor>
                    <EditorTabs tabs={tabs} activeKey={activeKey} spaces={spaces} statusStore={statusStore}
                                gitMark={tabGitMark} onSelect={on.selectTab} onClose={on.closeTab}
                                onMenu={on.openTabMenu} onCloseAll={on.closeAllTabs}/>
                    {editors}
                    {!activeKey && recentPanel}
                </StyledPanel>
                {/* only with the absolute root of the space (known when the spaces are loaded) */}
                {terminal.open && currentSpace && <>
                    <StyledTerminalResizer data-terminal-resizer title={tr('terminal.resizeHint')}
                                           onPointerDown={startTerminalResize}
                                           onDoubleClick={() => setTerminal({...terminal, height: DEFAULT_TERMINAL_HEIGHT})}/>
                    <TerminalPanel cwd={spaceRoot} onClose={on.toggleTerminal}/>
                </>}
            </StyledEditorColumn>
        </StyledLayout>

        {quickOpen && <QuickOpen space={space} spaceName={spaceName} recent={[...edited, ...recent]}
                                 onClose={() => setQuickOpen(false)}
                                 onOpen={(p) => {
                                     setQuickOpen(false)
                                     // the file must be visible in the tree
                                     setFilter('')
                                     reveal(p)
                                     navigate(space, dir, p)
                                     scrollToRow(p)
                                 }}/>}
        {showShortcuts && <ShortcutsDialog onClose={() => setShowShortcuts(false)}/>}
        {infoTarget && <FileInfoDialog space={infoTarget.space} path={infoTarget.path} onClose={() => setInfoTarget(null)}/>}

        {menu && <SimpleMenu open={menu.position} anchorReference="anchorPosition" anchorPosition={menu.position}
                             onClose={() => setMenu(null)} noButton items={menuItems}/>}

        {dialog && dialog.key === 'delete' && <SimpleDialog open title={tr('confirmDeletionTitle')}
                                                           onClose={(e) => {
                                                               const toDelete = dialog.entries
                                                               setDialog(null)
                                                               if (e.key === 'yes') {
                                                                   deleteEntries(toDelete).then(() => {
                                                                       if (toDelete.length > 1) clearChecked()
                                                                   })
                                                               }
                                                           }}
                                                           actions={[{key: 'no', label: _t('core.cancel'), type: 'primary'}, {key: 'yes', label: tr('deleteFile')}]}>
            {dialog.entries.length === 1 ?
                tr(isDir(dialog.entries[0]) ? 'confirmFolderDeletion' : 'confirmDeletion', {fileName: dialog.entries[0].name}) :
                <>
                    {tr(dialog.entries.some(isDir) ? 'confirmMultiDeletionFolders' : 'confirmMultiDeletion', {count: dialog.entries.length})}
                    <StyledDeleteList>
                        {dialog.entries.slice(0, MAX_DELETE_NAMES).map(e => <li key={e.path}>{e.path.substring(1)}{isDir(e) ? '/' : ''}</li>)}
                        {dialog.entries.length > MAX_DELETE_NAMES && <li>{tr('andMore', {count: dialog.entries.length - MAX_DELETE_NAMES})}</li>}
                    </StyledDeleteList>
                </>}
        </SimpleDialog>}

        {tabMenu && <SimpleMenu open={tabMenu.position} anchorReference="anchorPosition" anchorPosition={tabMenu.position}
                                onClose={() => setTabMenu(null)} noButton items={tabMenuItems(tabMenu.tab)}/>}

        {dialog && dialog.key === 'closeTab' && <SimpleDialog open title={tr('closeTabTitle')}
                                                             onClose={(e) => {
                                                                 const list = dialog.tabs
                                                                 setDialog(null)
                                                                 if (e.key === 'yes') removeListedTabs(list)
                                                             }}
                                                             actions={[{key: 'no', label: _t('core.cancel'), type: 'primary'}, {key: 'yes', label: tr('discard')}]}>
            {dialog.unsaved.length === 1 ? tr('closeTabText', {name: splitPath(dialog.unsaved[0].path).name}) :
                tr('closeTabsText', {count: dialog.unsaved.length})}
        </SimpleDialog>}

        {dialog && dialog.key === 'move' && <SimpleDialog open title={dialog.entries.length === 1 ?
            tr('moveTitle', {name: dialog.entries[0].name}) : tr('moveSelected', {count: dialog.entries.length})}
                                                         onClose={(e) => {
                                                             const {entries: toMove, value} = dialog
                                                             setDialog(null)
                                                             if (e.key === 'move') {
                                                                 const target = '/' + value.trim().replace(/^\/+|\/+$/g, '')
                                                                 moveEntries(toMove.map(x => x.path), target === '/' ? '' : target)
                                                             }
                                                         }}
                                                         actions={[{key: 'cancel', label: _t('core.cancel')}, {key: 'move', label: tr('move'), type: 'primary'}]}>
            <TextField autoFocus fullWidth size="small" value={dialog.value} helperText={tr('moveHelp')}
                       inputProps={{list: 'lunuc-move-folders'}}
                       onChange={(e) => setDialog({...dialog, value: e.target.value})}/>
            {/* known folders (loaded in the tree) as suggestions */}
            <datalist id="lunuc-move-folders">
                {['/', ...Object.keys(tree).filter(d => d)].sort().map(d => <option key={d} value={d}/>)}
            </datalist>
        </SimpleDialog>}

        {dialog && dialog.key === 'name' && <SimpleDialog open onClose={closeNameDialog}
                                                         title={tr({rename: 'renameFile', copy: 'copyFile', mkdir: 'createFolder', touch: 'createFile'}[dialog.operation])}
                                                         actions={[{key: 'cancel', label: _t('core.cancel')}, {key: 'save', label: _t('core.save'), type: 'primary'}]}>
            <TextField autoFocus fullWidth placeholder={tr('name')} value={dialog.value}
                       error={!!dialog.error} helperText={dialog.error}
                       onChange={(e) => {
                           nameValueRef.current = e.target.value
                           setDialog({...dialog, value: e.target.value, error: null})
                       }}
                       onKeyDown={(e) => {
                           if (e.key === 'Enter') closeNameDialog({key: 'save'})
                       }}/>
        </SimpleDialog>}
    </>

    return content
}

FilesContainer.propTypes = {
    file: PropTypes.string,
    space: PropTypes.string,
    embedded: PropTypes.bool,
    // fills the window (no admin layout around it, e.g. /admin/filesblank)
    fill: PropTypes.bool,
    editOnly: PropTypes.bool
}

export default FilesContainer
