import React from 'react'
import Util from 'client/util/index.mjs'
import {client} from '../../middleware/graphql'
import Async from '../Async'
import {_t} from 'util/i18n.mjs'

/*
 * File browser of the admin (/admin/files), also embedded as editor (editOnly, e.g. ResourceEditor).
 * Server side: api/resolver/files.mjs (fs based, every path is checked against the spaces).
 * Files of system spaces (/etc/...) are only saved explicitly (Cmd+S / button, with a diff first)
 * and get a .bak on the first save; all other files are saved automatically.
 */

export const SPACES_QUERY = 'query fileSpaces{fileSpaces{value name root system project removable git vcs}}'
export const DIRS_QUERY = 'query fileDirs($path:String){fileDirs(path:$path){path parent home vcs dirs{name path vcs}}}'
export const PROJECT_ADD_MUTATION = 'mutation fileProjectAdd($path:String!){fileProjectAdd(path:$path){status path}}'
export const PROJECT_REMOVE_MUTATION = 'mutation fileProjectRemove($path:String!){fileProjectRemove(path:$path){status path}}'
export const GIT_STATUS_QUERY = 'query gitStatus($space:String!,$fetch:Boolean){gitStatus(space:$space,fetch:$fetch){vcs branch upstream ahead behind initial detached truncated fetchError files{path index worktree origPath}}}'
export const GIT_BASE_QUERY = 'query gitFileBase($space:String!,$path:String!,$ref:String){gitFileBase(space:$space,path:$path,ref:$ref){path content exists binary tooLarge}}'
export const GIT_LOG_QUERY = 'query gitLog($space:String!,$limit:Int,$skip:Int){gitLog(space:$space,limit:$limit,skip:$skip){headMessage commits{hash shortHash date author subject}}}'
export const GIT_GRAPH_QUERY = 'query gitGraph($space:String!,$branch:String,$limit:Int,$skip:Int){gitGraph(space:$space,branch:$branch,limit:$limit,skip:$skip){vcs head commits{hash shortHash parents author date subject branch rev closes refs{name type current closed}}}}'
export const GIT_COMMIT_FILES_QUERY = 'query gitCommitFiles($space:String!,$hash:String!){gitCommitFiles(space:$space,hash:$hash){path status origPath}}'
export const GIT_BRANCHES_QUERY = 'query gitBranches($space:String!){gitBranches(space:$space){name upstream current remote closed head}}'
export const GIT_DIFF_TEXT_QUERY = 'query gitDiffText($space:String!,$paths:[String]!){gitDiffText(space:$space,paths:$paths)}'
export const GIT_CHECKOUT_MUTATION = 'mutation gitCheckout($space:String!,$branch:String!,$create:Boolean){gitCheckout(space:$space,branch:$branch,create:$create){status output}}'
export const FILE_INFO_QUERY = 'query fileInfo($space:String!,$path:String!,$dirSize:Boolean){fileInfo(space:$space,path:$path,dirSize:$dirSize){path absPath name type size mode permissions owner created modified accessed changed target targetType entries dirSize mime lines lineEnding encoding width height git{tracked ignored status commits lastCommit{hash shortHash date author subject}}}}'
export const GIT_IGNORE_MUTATION = 'mutation gitIgnore($space:String!,$pattern:String!){gitIgnore(space:$space,pattern:$pattern){status output}}'
export const INDEX_QUERY = 'query fileIndex($space:String!){fileIndex(space:$space){paths truncated}}'
export const GIT_COMMIT_MUTATION = 'mutation gitCommit($space:String!,$paths:[String]!,$message:String!,$push:Boolean,$amend:Boolean){gitCommit(space:$space,paths:$paths,message:$message,push:$push,amend:$amend){pushed pushError commit{shortHash subject}}}'
export const GIT_DISCARD_MUTATION = 'mutation gitDiscard($space:String!,$paths:[String]!){gitDiscard(space:$space,paths:$paths){restored removed backup{path hash mode}}}'
export const GIT_RESTORE_MUTATION = 'mutation gitRestoreBackup($space:String!,$files:[GitBackupFileInput]!){gitRestoreBackup(space:$space,files:$files){restored failed}}'
export const GIT_PUSH_MUTATION = 'mutation gitPush($space:String!){gitPush(space:$space){status output}}'
export const GIT_PULL_MUTATION = 'mutation gitPull($space:String!){gitPull(space:$space){status output}}'
export const GIT_REPAIR_AMENDED_MUTATION = 'mutation gitRepairAmended($space:String!){gitRepairAmended(space:$space){status output}}'
export const GIT_CREDENTIAL_QUERY = 'query gitCredential($space:String!){gitCredential(space:$space){remote host supported tokenSet username masked}}'
export const GIT_SET_CREDENTIAL_MUTATION = 'mutation gitSetCredential($space:String!,$username:String,$token:String){gitSetCredential(space:$space,username:$username,token:$token){remote host supported tokenSet username masked}}'
// git failed because the remote wants credentials (missing or wrong token) -> the panel offers the token dialog
export const isGitAuthError = (message) => /could not read (Username|Password)|terminal prompts disabled|Authentication failed|Invalid username or (password|token)|HTTP Basic: Access denied|returned error: 40[13]/i.test(message || '')
// pull / push failed because a pushed commit was amended (api/util/vcs/git.mjs pull) -> the panel offers to repair it
export const isGitAmendedError = (message) => /a pushed commit was amended locally/.test(message || '')
export const LIST_QUERY = 'query listFiles($space:String!,$dir:String){listFiles(space:$space,dir:$dir){dir truncated entries{name type size mtime mode target targetType}}}'
export const READ_QUERY = 'query readFile($space:String!,$path:String!,$backup:Boolean){readFile(space:$space,path:$path,backup:$backup){path content size mtime mode owner writable binary tooLarge hasBackup}}'
export const SEARCH_QUERY = 'query searchFiles($space:String!,$dir:String,$text:String!){searchFiles(space:$space,dir:$dir,text:$text){truncated timedOut hits{path line text count}}}'
export const WRITE_MUTATION = 'mutation writeFile($space:String!,$path:String!,$content:String!,$expectedMtime:Float,$backup:Boolean,$force:Boolean){writeFile(space:$space,path:$path,content:$content,expectedMtime:$expectedMtime,backup:$backup,force:$force){path mtime size backup}}'
export const OPERATION_MUTATION = 'mutation fileOperation($space:String!,$path:String!,$operation:String!,$newName:String,$target:String){fileOperation(space:$space,path:$path,operation:$operation,newName:$newName,target:$target){status path}}'
export const DELETE_MUTATION = 'mutation deleteFiles($space:String!,$paths:[String]!){deleteFiles(space:$space,paths:$paths){status path}}'
export const TOKEN_QUERY = 'query fileTokenLink($space:String!,$path:String!){fileTokenLink(space:$space,path:$path){token}}'

export const SYSTEMD_SPACE = '/etc/systemd/system'
export const SERVICE_NAME_REGEX = /^[a-zA-Z0-9@._-]+\.service$/
export const AUTOSAVE_DELAY = 1500
export const RECENT_KEY = 'lunucFilesRecent'
export const MAX_RECENT = 12
export const MAX_DELETE_NAMES = 10

export const tr = (key, replacements) => _t('FilesContainer.' + key, replacements)
// action: {label, onClick} -> button in the notification (stays longer)
export const notify = (message, action) => _app_.dispatcher.addNotification({key: 'fileChange', message, action, autoHideDuration: action ? 15000 : undefined})
export const showError = (msg) => _app_.dispatcher.addError({key: 'fileChange', msg})
export const errorMessage = (e) => (e && e.error && e.error.message) || (e && e.message) || String(e)

export const CodeEditor = (props) => <Async {...props} load={() => import(/* webpackChunkName: "codeeditor" */ '../CodeEditor')}/>

// dir: '' or '/a/b' (format of the url parameter)
export const joinPath = (dir, name) => (dir ? dir + '/' : '/') + name
export const splitPath = (p) => {
    const parts = ('/' + p).replace(/\/+/g, '/').split('/')
    const name = parts.pop()
    return {dir: parts.join('/'), name}
}
export const isValidName = (name) => !!name && name !== '.' && name !== '..' && name.length <= 255 && !/[/\\\0]/.test(name)

export const fileExtension = (name) => {
    const pos = name.lastIndexOf('.')
    return pos > 0 ? name.substring(pos + 1).toLowerCase() : ''
}
export const editorType = (name) => {
    const ext = fileExtension(name)
    return ['mjs', 'cjs', 'jsx'].indexOf(ext) >= 0 ? 'js' : (ext || 'text')
}
export const isDir = (entry) => entry.type === 'dir' || entry.targetType === 'dir'

// time only for today, date otherwise
export const formatMtime = (mtime) => {
    if (!mtime) return ''
    const date = new Date(mtime)
    const today = new Date()
    if (date.toDateString() === today.toDateString()) {
        return Util.formatDate(date, {year: undefined, month: undefined, day: undefined, second: undefined, hour: '2-digit', minute: '2-digit'})
    }
    // undefined: the defaults of getDateTimeFormat contain the time
    return Util.formatDate(date, {hour: undefined, minute: undefined, second: undefined, year: '2-digit', month: '2-digit', day: '2-digit'})
}

export const readRecent = () => {
    try {
        return JSON.parse(localStorage.getItem(RECENT_KEY)) || []
    } catch (e) {
        return []
    }
}
export const addRecent = (space, path) => {
    try {
        const recent = readRecent().filter(r => r.space !== space || r.path !== path)
        recent.unshift({space, path})
        localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, MAX_RECENT)))
    } catch (e) {
        // no storage (private mode) -> no recent files
    }
}

export const updateUrl = (history, params) => {
    if (!history) return
    const query = Object.keys(params).filter(k => params[k] !== undefined && params[k] !== null)
        .map(k => k + '=' + encodeURIComponent(params[k])).join('&')
    history.push(`${location.pathname}?${query}`)
}

// temporary link to a file of a space (download, image preview); path like '/client/app.js'
export const tokenUrl = (space, path, name) => client.query({query: TOKEN_QUERY, fetchPolicy: 'no-cache', variables: {space, path}})
    .then(response => `${location.origin}/tokenlink/${response.data.fileTokenLink.token}/-/${encodeURIComponent(name)}`)

export const download = (space, path, name) => {
    tokenUrl(space, path, name).then(url => window.open(url, '_blank')).catch(() => {})
}

/*
 * one letter per changed file (git status --porcelain):
 * U untracked, C conflict, D deleted, R renamed, A added, M modified
 */
export const gitCode = (file) => {
    const {index, worktree} = file
    if (index === '?') return 'U'
    if (index === 'U' || worktree === 'U' || (index === 'A' && worktree === 'A') || (index === 'D' && worktree === 'D')) return 'C'
    if (index === 'D' || worktree === 'D') return 'D'
    if (index === 'R') return 'R'
    if (index === 'A') return 'A'
    return 'M'
}


// ─── tabs, recently edited files, list width (kept in the browser) ─────────

const readJson = (key, fallback) => {
    try {
        const value = JSON.parse(localStorage.getItem(key))
        return value === null || value === undefined ? fallback : value
    } catch (e) {
        return fallback
    }
}
const writeJson = (key, value) => {
    try {
        localStorage.setItem(key, JSON.stringify(value))
    } catch (e) {
        // no storage (private mode) -> only for this page
    }
}

// path of the history tab (no file path: those start with '/')
export const HISTORY_PATH = '::history'

export const MAX_TABS = 12
const TABS_KEY = 'lunucFilesTabs'
export const tabKey = (tab) => tab.space + '|' + tab.path
// open files: [{space, path, diff}]
export const readTabs = () => readJson(TABS_KEY, []).filter(t => t && t.space && t.path)
export const storeTabs = (tabs) => writeJson(TABS_KEY, tabs.map(({space, path, diff}) => ({space, path, diff: !!diff})))

const EDITED_KEY = 'lunucFilesEdited'
const MAX_EDITED = 30
// saved files, newest first: [{space, path, time}]
export const readEdited = () => readJson(EDITED_KEY, [])
export const addEdited = (space, path) => {
    const edited = [{space, path, time: Date.now()}, ...readEdited().filter(e => e.space !== space || e.path !== path)]
    writeJson(EDITED_KEY, edited.slice(0, MAX_EDITED))
    return edited.slice(0, MAX_EDITED)
}

const LIST_WIDTH_KEY = 'lunucFilesListWidth'
export const DEFAULT_LIST_WIDTH = 352
export const MIN_LIST_WIDTH = 220
export const readListWidth = () => {
    const width = readJson(LIST_WIDTH_KEY, DEFAULT_LIST_WIDTH)
    return typeof width === 'number' && width >= MIN_LIST_WIDTH ? width : DEFAULT_LIST_WIDTH
}
export const storeListWidth = (width) => writeJson(LIST_WIDTH_KEY, width)

// last location of the file browser {space, dir, file}: opened again when the url has no space
const LOCATION_KEY = 'lunucFilesLocation'
export const readLocation = () => {
    const value = readJson(LOCATION_KEY, null)
    return value && typeof value.space === 'string' ? value : null
}
export const storeLocation = (location) => writeJson(LOCATION_KEY, location)

// terminal below the editor: {open, height}
const TERMINAL_KEY = 'lunucFilesTerminal'
export const DEFAULT_TERMINAL_HEIGHT = 280
export const MIN_TERMINAL_HEIGHT = 120
export const readTerminal = () => {
    const value = readJson(TERMINAL_KEY, {})
    return {open: !!value.open, height: value.height >= MIN_TERMINAL_HEIGHT ? value.height : DEFAULT_TERMINAL_HEIGHT}
}
export const storeTerminal = (terminal) => writeJson(TERMINAL_KEY, terminal)

// "vor 5 Minuten" in the language of the admin
export const formatAgo = (time) => {
    const seconds = Math.round((Date.now() - time) / 1000)
    let rtf
    try {
        rtf = new Intl.RelativeTimeFormat(_app_.lang || undefined, {numeric: 'auto'})
    } catch (e) {
        return formatMtime(time)
    }
    if (seconds < 60) return rtf.format(-seconds, 'second')
    if (seconds < 3600) return rtf.format(-Math.floor(seconds / 60), 'minute')
    if (seconds < 86400) return rtf.format(-Math.floor(seconds / 3600), 'hour')
    if (seconds < 7 * 86400) return rtf.format(-Math.floor(seconds / 86400), 'day')
    return formatMtime(time)
}

/*
 * status of the editors (saving, unsaved, ...) for the tab bar. A small store instead of state of the
 * container: a status change only renders the tabs, not the whole file browser.
 */
export const createStatusStore = () => {
    const map = new Map(), listeners = new Set()
    const notifyAll = () => listeners.forEach(listener => listener())
    return {
        get: (key) => map.get(key),
        set: (key, status) => {
            if (map.get(key) === status) return
            map.set(key, status)
            notifyAll()
        },
        remove: (key) => {
            if (map.delete(key)) notifyAll()
        },
        subscribe: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
        }
    }
}

export const isImage = (name) => ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'ico', 'bmp'].indexOf(fileExtension(name)) >= 0
export const isMarkdown = (name) => ['md', 'markdown'].indexOf(fileExtension(name)) >= 0

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
// cmd on macOS, ctrl elsewhere
export const isMod = (e) => isMac ? e.metaKey : e.ctrlKey
// label of a shortcut for the current platform, e.g. shortcut('mod+P') -> ⌘P / Ctrl+P
export const shortcut = (keys) => keys.split('+').map(k => ({
    mod: isMac ? '⌘' : 'Ctrl+', shift: isMac ? '⇧' : 'Shift+', alt: isMac ? '⌥' : 'Alt+', ctrl: isMac ? '⌃' : 'Ctrl+',
    enter: '↵', left: '←', right: '→', up: '↑', down: '↓'
}[k] || k)).join('')

/*
 * fuzzy match for the quick open: all characters of the query in order. Higher score = better:
 * match inside the file name, consecutive characters, characters at the start of a word, short paths.
 * -> score or -1
 */
const fuzzyScore = (query, text) => {
    let score = 0, from = 0, prev = -2
    for (const ch of query) {
        const found = text.indexOf(ch, from)
        if (found < 0) return -1
        score += found === prev + 1 ? 5 : 1
        if (found === 0 || '/._- '.indexOf(text[found - 1]) >= 0) score += 3
        prev = found
        from = found + 1
    }
    return score
}
export const fuzzyMatch = (query, filePath) => {
    const q = query.toLowerCase().replace(/\s+/g, '')
    if (!q) return 0
    const p = filePath.toLowerCase()
    const name = p.substring(p.lastIndexOf('/') + 1)
    const inName = fuzzyScore(q, name)
    const score = inName >= 0 ? 20 + inName + (name.indexOf(q) === 0 ? 15 : 0) : fuzzyScore(q, p)
    return score < 0 ? -1 : score - p.length * 0.02
}

/*
 * handlers with a fixed identity that call the function of the latest render (latestRef.current[name]).
 * Memoized children (rows, editors, panels) are not rendered again because of new closures.
 */
export const createStableHandlers = (latestRef, names) => names.reduce((handlers, name) => {
    handlers[name] = (...args) => latestRef.current[name](...args)
    return handlers
}, {})

// index (paths of all files) per space for the quick open and the filter, kept while the page is open
const INDEX_CACHE_MS = 60000
const indexCache = new Map()
export const loadIndex = (space) => {
    const cached = indexCache.get(space)
    if (cached && Date.now() - cached.time < INDEX_CACHE_MS) {
        return cached.promise
    }
    const promise = client.query({query: INDEX_QUERY, fetchPolicy: 'no-cache', variables: {space}})
        .then(response => response.data.fileIndex)
    promise.catch(() => indexCache.delete(space))
    indexCache.set(space, {time: Date.now(), promise})
    return promise
}
// files were created, moved or deleted
export const clearIndex = (space) => indexCache.delete(space)

/*
 * files of the index matching the filter, also those in folders that are not loaded in the tree.
 * text (lower case) is searched in the file name, with a slash in the whole path (e.g. "files/util").
 * dir: only below this folder, shown: Set of paths that are in the list already
 * -> {hits: [entry of the list], count}, names starting with the text first
 */
const MAX_FILTER_HITS = 200
const lowerPaths = new WeakMap()
export const filterIndex = (paths, text, dir, shown) => {
    let lower = lowerPaths.get(paths)
    if (!lower) {
        lower = paths.map(p => p.toLowerCase())
        lowerPaths.set(paths, lower)
    }
    const prefix = dir ? dir.substring(1) + '/' : '', inPath = text.indexOf('/') >= 0
    const first = [], others = []
    for (let i = 0; i < lower.length; i++) {
        const nameStart = lower[i].lastIndexOf('/') + 1
        const found = lower[i].indexOf(text, inPath ? 0 : nameStart)
        if (found < 0 || (prefix && paths[i].indexOf(prefix) !== 0) || shown.has('/' + paths[i])) continue
        (found === nameStart ? first : others).push(paths[i])
    }
    const all = first.concat(others)
    return {
        count: all.length,
        hits: all.slice(0, MAX_FILTER_HITS).map(p => {
            const {dir: parent, name} = splitPath(p)
            return {name, path: '/' + p, parent, type: 'file', depth: 0, hint: parent || '/'}
        })
    }
}

// expanded folders of the tree per space
const EXPANDED_KEY = 'lunucFilesExpanded:'
export const readExpanded = (space) => new Set(readJson(EXPANDED_KEY + space, []))
export const storeExpanded = (space, expanded) => writeJson(EXPANDED_KEY + space, [...expanded].slice(0, 200))
