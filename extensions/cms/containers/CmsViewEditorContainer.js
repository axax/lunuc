import React from 'react'
import 'gen/extensions-client-admin'
import {
    getSlugVersion,
    getGqlVariables,
    settingKeyPrefix,
    getCmsPageQuery
} from '../util/cmsView.mjs'
import PropTypes from 'prop-types'
import compose from 'util/compose'
import {contentVersion} from '../util/contentVersion.mjs'
import {isRetryableSaveError, getSaveRetryDelay, isOffline, SAVE_RETRY_MAX} from '../util/saveRetry.mjs'
import {draftKey, createDraft, readDraft, writeDraft, removeDraft, pruneDrafts, evaluateDraft} from '../util/cmsDraft.mjs'
import Expandable from 'client/components/Expandable'
import ErrorHandler from 'client/components/layout/ErrorHandler'
import {isEditableTarget} from '../util/jsonDomUtil'
import {removeDropAreas} from '../util/jsonDomDragUtil'
import NotificationHandler from 'client/components/layout/NotificationHandler'
import DataResolverEditor from '../components/DataResolverEditor'
import TemplateEditor from '../components/TemplateEditor'
import ScriptEditor from '../components/ScriptEditor'
import ResourceEditor from '../components/ResourceEditor'
import {
    DrawerLayout,
    MenuList,
    MenuListItem,
    Button,
    IconButton,
    SimpleSwitch,
    SimpleDialog,
    SimpleMenu,
    Divider,
    UIProvider,
    ReplayIcon
} from 'ui/admin'
import {
    LogoutIcon
} from 'gensrc/ui/admin/icons'
import Drawer from '@mui/material/Drawer'
import DisplaySettingsIcon from '@mui/icons-material/DisplaySettings'
import AppsIcon from '@mui/icons-material/Apps'
import CodeIcon from '@mui/icons-material/Code'
import AccountTreeIcon from '@mui/icons-material/AccountTree'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import BottomNavigation from '@mui/material/BottomNavigation'
import BottomNavigationAction from '@mui/material/BottomNavigationAction'
import Paper from '@mui/material/Paper'
import Box from '@mui/material/Box'
import Tooltip from '@mui/material/Tooltip'
import NetworkStatusHandler from 'client/components/layout/NetworkStatusHandler'
import Util from '../../../client/util/index.mjs'
import {translateText} from '../../../client/util/translate.mjs'
import {
    CAPABILITY_MANAGE_CMS_CONTENT,
    CAPABILITY_MANAGE_CMS_TEMPLATE,
    CAPABILITY_MANAGE_CMS_SERVER_CODE,
    CAPABILITY_CMS_PAGE_FILES,
    CAPABILITY_VIEW_CMS_EDITOR
} from '../constants/index.mjs'
import {
    setPropertyByPath,
    findSegmentByKeyOrPath,
    findObjectsByAttributeValue, isTrue, isString
} from '../../../client/util/json.mjs'
import {_t} from '../../../util/i18n.mjs'
import config from 'gen/config-client'
import {getFormFieldsByType} from '../../../util/typesAdmin.mjs'
import Hook from '../../../util/hook.cjs'
import {CACHE_QUERIES, client, getCacheKey, graphql} from '../../../client/middleware/graphql'
import Async from '../../../client/components/Async'
import CmsRevision from '../components/CmsRevision'
import {CmsAddNewSite} from '../components/CmsAddNewSite'
import CmsElement from '../components/CmsElement'
import JsonDomHelper from '../components/JsonDomHelper'
import CmsRelatedPages from '../components/CmsRelatedPages'
import CmsPageOptions from '../components/CmsPageOptions'
import CmsPageSeo from '../components/CmsPageSeo'
import CmsPageAppDialog from '../components/CmsPageAppDialog'
import {pageAppKey} from '../util/pageApp.mjs'
import InstallDesktopIcon from '@mui/icons-material/InstallDesktop'
import CmsTranslationsDialog from '../components/CmsTranslationsDialog'
import CmsStructureTree from '../components/CmsStructureTree'
import CmsDevPanel from '../components/CmsDevPanel'
import styled from '@emotion/styled'
import PrettyErrorMessage from '../components/PrettyErrorMessage'
import {setKeyValue} from '../../../client/util/keyvalue'
import {exportCmsPagesAsZip, pickZipFile, importCmsPagesFromZip, formatImportResult} from '../util/cmsPageFilesClient'
import TypeFilesResult from '../../../client/components/TypeFilesResult'
import GenericSettings from '../../../client/components/GenericSettings'
import {DEFAULT_STYLE} from '../constants/cmsDefaults.mjs'
import CmsPageTools from '../components/CmsPageTools'
import CmsDataEditDialog from '../components/CmsDataEditDialog'
import RemoteEditorMarkers from '../components/RemoteEditorMarkers'
import {createEditorStatusStore, EditorStatus} from '../components/CmsEditorStatus'
import CmsVersionSwitcher from '../components/CmsVersionSwitcher'
import {parseCollectionVersion} from '../../../client/util/collectionVersions.mjs'
import {CAPABILITY_MANAGE_COLLECTION} from '../../../util/capabilities.mjs'
import CmsContentImport, {addElementsToTemplate} from '../components/CmsContentImport'
import {
    setEditorZIndexActive
} from '../components/jsondomhelper/JsonDomStyledElements'
import {deepMergeOptional} from '../../../util/deepMerge.mjs'
import {onExternalHistory} from '../util/editHistory.mjs'
import {openTab} from '../../../client/util/window'
import {acquirePreviewStyle, releasePreviewStyle} from '../util/editorStyle'

const StyledBox = styled(Box)(({theme})=>({
    display: 'flex',
    overflow: 'auto',
    flexDirection: 'column',
    marginBottom: 'auto'
}))

const CodeEditor = (props) => <Async {...props}
                                     load={() =>import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor')}/>

const DEFAULT_EDITOR_SETTINGS = {inlineEditor: true, fixedLayout: true, drawerOpen: false, drawerWidth: 500}

/**
 * keys that are tracked by the undo / redo history.
 * every key needs a corresponding `${key}ChangeCount` in the state, otherwise the
 * editor component will not reload the value when it is restored from the history
 */
const HISTORY_KEYS = ['template', 'style', 'script', 'serverScript', 'dataResolver']
const HISTORY_LIMIT = 20

const HISTORY_KEY_LABELS = {
    template: 'Template',
    style: 'Style',
    script: 'Script',
    serverScript: 'Server Script',
    dataResolver: 'Data Resolver'
}

// what an entry changes, for the menu: label of an external change or the changed keys
// position of undo / redo in the more menu, replaced by the current entries when the menu renders
const UNDO_REDO_MENU_PLACEHOLDER = {undoRedoPlaceholder: true}

const historyEntryLabel = entry => entry.external ? (entry.external.label || '') :
    Object.keys(entry.values).map(k => HISTORY_KEY_LABELS[k] || k).join(', ')

const countLines = (value) => value ? value.split('\n').length : 0

/**
 * short summary of what changes when the entry gets applied.
 * intentionally cheap (length based), a real diff is done in the revision view
 */
const describeHistoryEntry = (entry, currentValues) => {
    if (entry.external) {
        // change saved outside of the page (e.g. inline edited content of a data entry)
        return [{key: 'external', label: entry.external.label || '', lineDiff: 0, charDiff: 0, external: true}]
    }
    return Object.keys(entry.values).map(key => {
        const to = entry.values[key] || '',
            from = currentValues[key] || ''
        return {
            key,
            label: HISTORY_KEY_LABELS[key] || key,
            lineDiff: countLines(to) - countLines(from),
            charDiff: to.length - from.length
        }
    })
}

const formatDiff = (diff, unit) => {
    if (diff === 0) {
        return `~ ${unit}`
    }
    return `${diff > 0 ? '+' : ''}${diff} ${unit}`
}


const translatePageTitle = async ({title,overrideTranslations, onChange}) =>{
    if(!title || !title[config.DEFAULT_LANGUAGE]){
        return
    }
    for(const lang of config.LANGUAGES){
        if ((overrideTranslations || !title[lang]) && lang !== config.DEFAULT_LANGUAGE) {
            const res = await translateText({text: title[config.DEFAULT_LANGUAGE], toIso:lang, fromIso: config.DEFAULT_LANGUAGE})
            if(res.text){
                title[lang] = res.text
                if(onChange){
                    onChange('name', null, title)
                }
            }
        }
    }
}

const translateInDataResolver = async ({source, base, path='', overrideTranslations=false, onChange}) => {
    if (!source || source.constructor !== Object) {
        return
    }
    const trKeys = Object.keys(source)
    for(const trKey of trKeys){
        const fromText = source[trKey]
        if (fromText?.constructor === String) {
            for(const lang of config.LANGUAGES){
                if ((overrideTranslations || !base[lang] || !base[lang][trKey]) && lang !== config.DEFAULT_LANGUAGE) {
                    const res = await translateText({text: fromText, toIso:lang, fromIso: config.DEFAULT_LANGUAGE})

                    if(res.text){
                        setPropertyByPath(res.text, lang + path + '.' + trKey.replace(/\./g, '\\\.'), base)
                        if(onChange){
                            onChange(res)
                        }
                    }
                }
            }
        }
    }
}

const translateInTemplate = async ({template, onChange, overrideTranslations})=> {
    const results = findObjectsByAttributeValue(template, '_localized', true)
    if (results.length > 0) {
        for (const result of results) {
            const text = result[config.DEFAULT_LANGUAGE]
            if (text && text.constructor === String) {
                for (const lang of config.LANGUAGES) {
                    if ((overrideTranslations || !result[lang]) && lang !== config.DEFAULT_LANGUAGE) {

                        const res = await translateText({
                            text,
                            toIso: lang,
                            fromIso: config.DEFAULT_LANGUAGE
                        })
                        if (res.text) {
                            result[lang] = res.text
                            onChange(template)
                        }
                    }
                }
            }
        }
    }
}

/**
 * Translations are written to tr.<current language>. A tr segment with forceLanguage is resolved in that
 * language only (dataResolver.mjs resolveTranslations), whatever language the page is shown in - a text
 * edited in another language was saved under tr.<lang> but never displayed. It goes to the forced language,
 * the one that is shown
 */
const forcedLanguagePath = (path, segment) => {
    if (path && segment && segment.forceLanguage && path.indexOf('tr.') === 0) {
        const rest = path.substring(3)
        const dot = rest.indexOf('.')
        if (dot > 0) {
            return 'tr.' + segment.forceLanguage + rest.substring(dot)
        }
    }
    return path
}

// title of the editor: name of the page and its url, e.g. Seite bearbeiten "Startseite" (/)
// (the start page has the slug "" - only the slug was shown before, so the title looked empty)
const editorPageLabel = (cmsPage, slug) => {
    const url = '/' + (slug || '')
    const name = cmsPage && cmsPage.name ? _t(cmsPage.name) : ''
    return name && typeof name === 'string' ? `"${name}" (${url})` : `"${url}"`
}

class CmsViewEditorContainer extends React.Component {

    /* stack of previous values. every entry contains all keys that were changed
       within one updateCmsPage call, mapped to their value before the change */
    undoHistory = []
    redoHistory = []
    /* mirror of the current values. needed because this.state can lag behind
       (setCmsPageValue supports a delayed setState via timeoutSetState) */
    _historyValues = {}
    /* entry that is currently collecting changes. it is already on the undoHistory stack
       so the button shows up instantly, and gets closed by saveCmsPage */
    _openUndoEntry = null
    _isApplyingHistory = false
    /* once true, the corresponding toolbar button stays visible (just disabled)
       instead of disappearing, so the toolbar layout doesn't jump around */
    _hasHadUndo = false
    _hasHadRedo = false

    /* values that change often while editing. Not in this.state: a change only renders the parts that
       show them (EditorStatus), not the whole editor (see components/CmsEditorStatus.js) */
    editorStatus = createEditorStatusStore({saveStatus: null, cmsEditors: null, undoCount: 0, redoCount: 0})

    constructor(props) {
        super(props)
        this.state = CmsViewEditorContainer.propsToState(props, null)
    }

    /**
     * local mode: the cmsPage is not persisted, every change is returned as json
     */
    get isLocal() {
        return !!this.props.cmsLocal
    }

    static getDerivedStateFromProps(nextProps, prevState) {
        if (nextProps.cmsPage && !nextProps.loading) {

            if (prevState.slug == undefined || nextProps.cmsPage.slug !== prevState.slug) {
                console.log('update state')
                return CmsViewEditorContainer.propsToState(nextProps, prevState)
            }
        }
        return null
    }

    static propsToState(props, state) {
        const {
            template,
            script,
            style,
            uniqueStyle,
            serverScript,
            manual,
            resources,
            dataResolver,
            ssr,
            slug,
            urlSensitiv,
            name,
            keyword,
            description,
            parseResolvedData,
            alwaysLoadAssets,
            loadPageOptions,
            ssrStyle,
            publicEdit,
            compress,
            meta
        } = props.cmsPage || {}

        const result = {
            public: props.cmsPage && props.cmsPage.public,
            slug,
            name,
            keyword,
            description,
            template,
            templateChangeCount:0,
            styleChangeCount:0,
            scriptChangeCount:0,
            serverScriptChangeCount:0,
            dataResolverChangeCount:0,
            resources,
            script,
            style,
            uniqueStyle,
            serverScript,
            manual,
            dataResolver,
            ssr,
            urlSensitiv,
            parseResolvedData,
            alwaysLoadAssets,
            loadPageOptions,
            ssrStyle,
            publicEdit,
            compress,
            addNewSite: null,
            translatePageTitle:true
        }

        if (meta) {
            const metaJson = isString(meta) ? JSON.parse(meta) : meta

            result.EditorOptions = metaJson.EditorOptions
            result.EditorPageOptions = metaJson.EditorPageOptions
            result.PageOptions = metaJson.PageOptions
            result.PageExtensionsDefinition = metaJson.PageExtensionsDefinition
            result.PageExtensions = metaJson.PageExtensions

        }
        if (!result.EditorOptions) {
            result.EditorOptions = DEFAULT_EDITOR_SETTINGS
        }
        result.liveDevToolsBoxHeight = result.EditorOptions.devToolsBoxHeight

        if (!result.EditorPageOptions) {
            result.EditorPageOptions = {}
        }
        if (!result.PageExtensionsDefinition) {
            result.PageExtensionsDefinition = {}
        }
        if (!result.PageExtensions) {
            result.PageExtensions = {}
        }


        if (state && state.addNewSite && props.cmsPage && props.cmsPage.slug === state.slug) {
            result.addNewSite = state.addNewSite
        } else if (props.cmsPage && !props.cmsPage._id && !props.cmsLocal) {
            const {_version, slug: plainSlug} = getSlugVersion(props.slug || '')
            if (_version && Util.hasCapability(props.user, CAPABILITY_MANAGE_COLLECTION)) {
                // missing in a version (/@<version>/<slug>): only ask whether to create it as a copy of the
                // online page (copyCmsPageToVersion) - not the empty new page dialog
                result.copyToVersion = {slug: plainSlug, _version}
            } else {
                result.addNewSite = {slugNoExist: props.slug, slug: props.slug}
            }
        }

        return result
    }

    componentDidMount() {
        const {history, dynamic} = this.props
        // the overlay has to be above a dialog only for an editor inside a dialog (e.g. a CmsEditor field).
        // a local editor embedded in the page (cmsData) must stay below the editor header and sidebar
        if (this.props.cmsLocal && document.querySelector('.MuiDialog-root')) {
            this._raisedZIndex = true
            setEditorZIndexActive(true)
        }

        if (!dynamic && !this.isLocal) {
            // background / text color of the preview area also without inline editor: otherwise a page without
            // own text color inherits the light text of the dark admin theme (util/editorStyle.js)
            this._previewStyle = true
            acquirePreviewStyle()
        }

        if (!dynamic && history) {
            this._handleSaveEvent = () => {
                this.saveCmsPage()
            }
            window.addEventListener('beforeunload', this._handleSaveEvent)
            window.addEventListener('blur', this._handleSaveEvent)
            window.addEventListener('keydown', this.handleEditorKeyDown)
            window.addEventListener('keydown', this.handleDevKeyDown, true)
            if (!this.isLocal) {
                // changes saved outside of the page (GenericDataContent) can be undone with the page history
                this._offExternalHistory = onExternalHistory(this.pushExternalHistoryEntry)
            }
            if (!this.isLocal) {
                // page is closed while a save is pending or failed: the values are kept as local draft
                // (registered after _handleSaveEvent, so the save is already on its way)
                this._handlePageHide = () => this.writeDraftIfUnsaved()
                window.addEventListener('beforeunload', this._handlePageHide)
                window.addEventListener('pagehide', this._handlePageHide)
                // back online: save what failed right away instead of waiting for the next retry
                this._handleOnline = () => {
                    this._saveRetryAttempt = 0
                    this.retryFailedSave()
                }
                window.addEventListener('online', this._handleOnline)
                this._draftEnabled = true
                this.checkDraft()
            }
            document.addEventListener('focusin', this.reportActivity)
            document.addEventListener('focusout', this.reportActivity)
            this._unblockHistory = history.block(() => {
                this.saveCmsPage()
                return true
            })
        }
    }

    componentWillUnmount() {
        this._isUnmounted = true
        // dragend is not fired when the drag source is unmounted during the drag
        removeDropAreas()
        if (this._handleSaveEvent) {
            window.removeEventListener('beforeunload', this._handleSaveEvent)
            window.removeEventListener('blur', this._handleSaveEvent)
            window.removeEventListener('keydown', this.handleEditorKeyDown)
            window.removeEventListener('keydown', this.handleDevKeyDown, true)
            this._handleSaveEvent = null
        }
        if (this._handlePageHide) {
            window.removeEventListener('beforeunload', this._handlePageHide)
            window.removeEventListener('pagehide', this._handlePageHide)
            window.removeEventListener('online', this._handleOnline)
            this._handlePageHide = this._handleOnline = null
        }
        if (this._previewStyle) {
            this._previewStyle = false
            releasePreviewStyle()
        }
        clearTimeout(this._saveRetryTimeout)
        if (this._unblockHistory) {
            this._unblockHistory()
            this._unblockHistory = null
        }
        if (this._offExternalHistory) {
            this._offExternalHistory()
            this._offExternalHistory = null
        }
        if (this._raisedZIndex) {
            this._raisedZIndex = false
            setEditorZIndexActive(false)
        }
        clearTimeout(this._watchCmsPageStatus)
        // ending the subscription removes this editor from the list of the others
        this.removeLiveSubscriptions()
        clearTimeout(this._activityTimeout)
        clearTimeout(this._remoteReloadTimeout)
        document.removeEventListener('focusin', this.reportActivity)
        document.removeEventListener('focusout', this.reportActivity)
        this.saveCmsPage()
    }

    /**
     * Shortcuts of the development tab (capture phase, before the code editor sees them):
     * Alt+1…9 opens the n-th file, Ctrl/Cmd+Shift+F the search in all files, Esc (outside of a field) ends the wide mode
     */
    handleDevKeyDown = (e) => {
        const {EditorOptions} = this.state
        if (!EditorOptions || !Util.hasCapability(this.props.user, CAPABILITY_MANAGE_CMS_TEMPLATE)) {
            return
        }
        const devTab = EditorOptions.bottomNavigation === 2
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.shiftKey && e.key && e.key.toLowerCase() === 'f') {
            e.preventDefault()
            e.stopPropagation()
            if (!devTab) {
                this.handleSettingChange('bottomNavigation', false, 2)
            }
            if (!EditorOptions.drawerOpen) {
                this.drawerOpenClose(true)
            }
            this.openDevQuickOpen()
            return
        }
        if (!devTab || !EditorOptions.drawerOpen) {
            return
        }
        if (e.altKey && !e.metaKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code || '')) {
            const keys = this.getDevFileKeys(), key = keys[parseInt(e.code.substring(5)) - 1]
            if (key) {
                e.preventDefault()
                e.stopPropagation()
                this.selectDevFile(key)
            }
            return
        }
        if (e.key === 'Escape' && EditorOptions.devWide && !this.state.devQuickOpen &&
            !isEditableTarget(e.target) && !document.querySelector('.MuiDialog-root')) {
            this.toggleDevWide()
        }
    }

    /**
     * Ctrl/Cmd+S saves pending changes immediately.
     * Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes the last page change - but only when the focus
     * is not in a field with its own undo (input, textarea, contenteditable, code editor)
     */
    handleEditorKeyDown = (e) => {
        if (!(e.metaKey || e.ctrlKey) || e.altKey) {
            return
        }
        const key = e.key.toLowerCase()
        if (key === 's') {
            e.preventDefault()
            clearTimeout(this._saveCmsPageTimeout)
            this.saveCmsPage().catch(() => {})
            return
        }
        if (key !== 'z' && key !== 'y') {
            return
        }
        if (isEditableTarget(e.target)) {
            return
        }
        if (!Util.hasCapability(this.props.user, CAPABILITY_MANAGE_CMS_CONTENT)) {
            return
        }
        const redo = key === 'y' || e.shiftKey
        e.preventDefault()
        if (redo) {
            if (this.redoHistory.length > 0) {
                this.redoLastChange()
            }
        } else if (this.undoHistory.length > 0) {
            this.undoLastChange()
        }
    }

    setSaveStatus(saveStatus) {
        if (this._conflict && saveStatus !== 'conflict') {
            // nothing is saved until the conflict is resolved, the header keeps showing it
            saveStatus = 'conflict'
        }
        if (!this._isUnmounted && !this.isLocal && this.editorStatus.get().saveStatus !== saveStatus) {
            this.editorStatus.set({saveStatus})
            this.reportActivity()
        }
    }

    renderSaveStatus(saveStatus) {
        if (!saveStatus || this.isLocal) {
            return null
        }
        // pending and saving are shown the same way, otherwise the label flickers through three states
        const label = _t('CmsViewEditorContainer.saveStatus.' + (saveStatus === 'pending' ? 'saving' : saveStatus))
        if (saveStatus === 'conflict') {
            return <span key="saveStatus" role="status" aria-live="polite"
                         onClick={() => this.setState({cmsConflict: this._conflict || {}})}
                         style={{fontSize: '0.8125rem', marginRight: '0.75rem', whiteSpace: 'nowrap', cursor: 'pointer',
                             fontWeight: 'bold', color: '#ffe08a'}}>{_t('CmsViewEditorContainer.saveStatus.conflict')}</span>
        }
        const hint = saveStatus === 'error' ?
            _t('CmsViewEditorContainer.saveStatus.retry') :
            _t('CmsViewEditorContainer.saveStatus.shortcut')
        return <Tooltip key="saveStatus" arrow placement="bottom" title={hint}>
            <span role="status" aria-live="polite"
                  onClick={saveStatus === 'error' || saveStatus === 'pending' ? () => {
                      clearTimeout(this._saveCmsPageTimeout)
                      this.saveCmsPage().catch(() => {})
                  } : undefined}
                  style={{
                      fontSize: '0.8125rem',
                      marginRight: '0.75rem',
                      whiteSpace: 'nowrap',
                      cursor: saveStatus === 'error' || saveStatus === 'pending' ? 'pointer' : 'default',
                      opacity: saveStatus === 'saved' ? 0.8 : 1,
                      fontWeight: saveStatus === 'error' ? 'bold' : 'normal',
                      color: saveStatus === 'error' ? '#ffd5d5' : 'inherit'
                  }}>{label}</span>
        </Tooltip>
    }

    /**
     * Presence and changes of others arrive live via subscriptions (setupLiveSubscriptions): the server registers
     * this editor while its subscription is running, so there is no heartbeat/polling any more.
     * cmsPageStatus is only asked once per page, for the current editor list and the data of the
     * cmsPageStatus hook (e.g. the page views box of the usertracking extension).
     */
    watchCmsPageStatus() {
        clearTimeout(this._watchCmsPageStatus)
        // deferred: it is called from shouldComponentUpdate, this.props are the new props only after the update
        this._watchCmsPageStatus = setTimeout(() => {
            if (!this.isLocal && !this.props.dynamic && this.props.cmsPage && this.props.cmsPage.realSlug !== undefined) {
                const slug = this.props.cmsPage.realSlug
                this.setupLiveSubscriptions(slug)
                this._lastActivity = null
                client.query({
                    fetchPolicy: 'no-cache',
                    query: `query cmsPageStatus($slug: String!){cmsPageStatus(slug: $slug){data editors}}`,
                    variables: {slug},
                }).then((res) => {
                    if (this._isUnmounted) return
                    const status = res.data && res.data.cmsPageStatus
                    if (!status) return
                    if (status.editors) {
                        this.setEditors(status.editors)
                    }
                    if (status.data && status.data !== JSON.stringify(this.state.cmsStatusData)) {
                        this.setState({cmsStatusData: JSON.parse(status.data)})
                    }
                }).catch((e) => {
                    console.warn('cmsPageStatus failed', e)
                })
            }
        }, 0)
    }

    /**
     * Tells the others what this editor is doing: typing (unsaved changes) and the element with the caret.
     * Only sent when something changed.
     */
    reportActivity = () => {
        clearTimeout(this._activityTimeout)
        this._activityTimeout = setTimeout(() => {
            if (this._isUnmounted || !this._liveSlug) return
            const active = document.activeElement
            let elementKey = null, elementLabel = null
            if (active && active.isContentEditable) {
                const el = active.closest('[_key]')
                if (el) {
                    elementKey = el.getAttribute('_key')
                    const type = el.getAttribute('data-element-key')
                    elementLabel = type ? _t('elements.key.' + type, null, type) : null
                }
            }
            const {saveStatus} = this.editorStatus.get()
            const typing = saveStatus === 'pending' || saveStatus === 'saving'
            const key = JSON.stringify([typing, elementKey])
            if (key === this._lastActivity) return
            this._lastActivity = key
            client.query({
                fetchPolicy: 'no-cache',
                query: 'query cmsPageActivity($slug: String!, $typing: Boolean, $elementKey: String, $elementLabel: String){cmsPageActivity(slug: $slug, typing: $typing, elementKey: $elementKey, elementLabel: $elementLabel){editors}}',
                variables: {slug: this._liveSlug, typing, elementKey, elementLabel}
            }).catch(() => {
                this._lastActivity = null
            })
        }, 300)
    }

    setEditors(editorsJson) {
        let editors = []
        try {
            editors = JSON.parse(editorsJson) || []
        } catch (e) {
        }
        // other tabs only (the own tab is identified by the clientId)
        const others = editors.filter(e => e.clientId !== _app_.clientId)
        const key = JSON.stringify(others.map(e => [e.clientId, e.typing, e.elementKey]))
        if (key !== this._editorsKey) {
            this._editorsKey = key
            this.editorStatus.set({cmsEditors: others})
        }
    }

    setupLiveSubscriptions(slug) {
        if (this._liveSlug === slug && this._liveSubscriptions) {
            return
        }
        this.removeLiveSubscriptions()
        this._liveSlug = slug
        const _this = this
        this._liveSubscriptions = [
            client.subscribe({
                query: 'subscription cmsPageEditors($slug: String){cmsPageEditors(slug: $slug){slug editors}}',
                variables: {slug}
            }).subscribe({
                next(res) {
                    const data = res && res.data && res.data.cmsPageEditors
                    if (data && !_this._isUnmounted) {
                        _this.setEditors(data.editors)
                    }
                }
            }),
            client.subscribe({
                query: 'subscription cmsPageChanged($slug: String){cmsPageChanged(slug: $slug){slug userId username modifiedAt fields}}',
                variables: {slug}
            }).subscribe({
                next(res) {
                    const data = res && res.data && res.data.cmsPageChanged
                    if (data && !_this._isUnmounted) {
                        _this.handleRemoteChange(data)
                    }
                }
            })
        ]
    }

    removeLiveSubscriptions() {
        if (this._liveSubscriptions) {
            this._liveSubscriptions.forEach(sub => {
                try {
                    sub.unsubscribe()
                } catch (e) {
                }
            })
            this._liveSubscriptions = null
        }
        this._liveSlug = null
    }

    hasLocalChanges() {
        const {saveStatus} = this.editorStatus.get()
        const active = document.activeElement
        return Object.keys(this._keyValueMap).length > 0 ||
            saveStatus === 'pending' || saveStatus === 'saving' || saveStatus === 'error' ||
            !!(active && active.isContentEditable)
    }

    /**
     * Another user (or tab) saved this page. Without own open changes the page is reloaded quietly (bundled:
     * 1s after the last change, the other one may still be typing), otherwise one notice offers to reload -
     * nothing is overwritten silently on this side.
     */
    handleRemoteChange(change) {
        this._remoteChangeBy = change.username || '?'
        clearTimeout(this._remoteReloadTimeout)
        this._remoteReloadTimeout = setTimeout(() => {
            if (this._isUnmounted) return
            if (!this.hasLocalChanges()) {
                this.reloadFromServer()
            } else {
                this.showRemoteChangeNotice()
            }
        }, 1000)
    }

    showRemoteChangeNotice() {
        if (this._remoteNoticeShown) return
        this._remoteNoticeShown = true
        _app_.dispatcher.addNotification({
            key: 'cmsRemoteChange',
            autoHideDuration: null,
            message: <span>{_t('CmsViewEditorContainer.remoteChange.conflict', {name: this._remoteChangeBy})}{' '}
                <Button size="small" color="secondary" variant="contained" onClick={() => {
                    this._keyValueMap = {}
                    clearTimeout(this._saveCmsPageTimeout)
                    this.clearDraft(this.getDraftKey())
                    this.reloadFromServer(true)
                }}>{_t('CmsViewEditorContainer.remoteChange.reload')}</Button></span>
        })
    }

    /**
     * Loads the page from the server and takes it over into the editor state.
     * (refetch() of the query HOC does not request again when the variables are unchanged)
     */
    reloadFromServer(discardLocal) {
        if (this._reloading) {
            this._reloadAgain = true
            return
        }
        this._reloading = true
        const query = getCmsPageQuery(this.props),
            variables = getGqlVariables(this.props)
        client.query({fetchPolicy: 'network-only', query, variables}).then(res => {
            const cmsPage = res && res.data && res.data.cmsPage
            if (!cmsPage || this._isUnmounted) return
            if (!discardLocal && this.hasLocalChanges()) {
                // started typing meanwhile: do not replace the text under the caret
                this.showRemoteChangeNotice()
                return
            }
            client.writeQuery({query, variables, data: res.data})
            const fresh = CmsViewEditorContainer.propsToState({...this.props, cmsPage}, this.state)
            const counts = {}
            Object.keys(this.state).forEach(key => {
                if (key.endsWith('ChangeCount')) {
                    // the code editors only reload their value when the count changes
                    counts[key] = (this.state[key] || 0) + 1
                }
            })
            this._keyValueMap = {}
            // base of the next save: the values just loaded (the props can still be the old page for a moment)
            this._lastSavedValues = {}
            HISTORY_KEYS.forEach(key => {
                if (typeof cmsPage[key] === 'string') {
                    this._lastSavedValues[key] = cmsPage[key]
                }
            })
            this._remoteNoticeShown = false
            this.resetHistory()
            this.setState({...fresh, ...counts})
            this.editorStatus.set({saveStatus: null})
        }).catch(e => {
            console.warn('reload of the cms page failed', e)
        }).finally(() => {
            this._reloading = false
            if (this._reloadAgain) {
                this._reloadAgain = false
                this.reloadFromServer()
            }
        })
    }

    /**
     * someone else saved a field that was changed here too (the server refused the save).
     * the own changes are kept until the user decides
     */
    renderConflictDialog() {
        const conflict = this.state.cmsConflict || {}
        const fields = (conflict.fields || []).map(field => HISTORY_KEY_LABELS[field] || field).join(', ')
        return <SimpleDialog key="cmsConflict"
                             open={true}
                             maxWidth="sm"
                             title={_t('CmsViewEditorContainer.conflict.title')}
                             onClose={(action) => {
                                 const key = action && action.key
                                 if (key === 'overwrite') {
                                     this.resolveConflict(true)
                                 } else if (key === 'reload') {
                                     this.resolveConflict(false)
                                 } else {
                                     // closed without a decision: nothing is saved, the status in the header reopens it
                                     this.setState({cmsConflict: null})
                                 }
                             }}
                             actions={[
                                 {key: 'reload', label: _t('CmsViewEditorContainer.conflict.reload'), type: 'secondary'},
                                 {key: 'overwrite', label: _t('CmsViewEditorContainer.conflict.overwrite'), type: 'primary', variant: 'contained'}
                             ]}>
            {_t('CmsViewEditorContainer.conflict.text', {
                name: conflict.username || _t('CmsViewEditorContainer.conflict.someone'),
                fields
            })}
        </SimpleDialog>
    }

    resolveConflict(overwrite) {
        this._conflict = null
        this.setState({cmsConflict: null})
        if (overwrite) {
            // the own values are saved without version check
            this._forceSave = true
            clearTimeout(this._saveCmsPageTimeout)
            this.saveCmsPage().catch(() => {
            }).finally(() => {
                this._forceSave = false
            })
        } else {
            // the changes of the other user are loaded, the own ones are discarded (the revision view still has them
            // only if they were saved before)
            this._keyValueMap = {}
            this.setSaveStatus(null)
            this.clearDraft(this.getDraftKey())
            this.reloadFromServer(true)
        }
    }

    /**
     * unsaved changes of an earlier session were found in this browser (see checkDraft)
     */
    renderDraftDialog() {
        const draft = this.state.cmsDraft
        const fields = draft.fields.map(field => HISTORY_KEY_LABELS[field] || field).join(', ')
        return <SimpleDialog key="cmsDraft"
                             open={true}
                             maxWidth="sm"
                             title={_t('CmsViewEditorContainer.draft.title')}
                             onClose={(action) => {
                                 const key = action && action.key
                                 if (key === 'restore') {
                                     this.restoreDraft(draft)
                                 } else if (key === 'discard') {
                                     this.discardDraft(draft)
                                 } else {
                                     // closed without a decision: the draft stays and is offered again next time
                                     this.setState({cmsDraft: null})
                                 }
                             }}
                             actions={[
                                 {key: 'discard', label: _t('CmsViewEditorContainer.draft.discard'), type: 'secondary'},
                                 {key: 'restore', label: _t('CmsViewEditorContainer.draft.restore'), type: 'primary', variant: 'contained'}
                             ]}>
            {_t('CmsViewEditorContainer.draft.text', {
                time: new Date(draft.time).toLocaleString(),
                fields
            })}
            {draft.status === 'stale' && <><br/><br/><strong>{_t('CmsViewEditorContainer.draft.stale')}</strong></>}
        </SimpleDialog>
    }

    /**
     * the page does not exist in the version that is opened: create it as a copy of the online page
     */
    renderCopyToVersionDialog() {
        const {slug, _version, copying} = this.state.copyToVersion
        const versionName = _version === 'default' ? 'Default' :
            (parseCollectionVersion('CmsPage', 'CmsPage_' + _version).name || _version)
        return <SimpleDialog key="copyToVersion"
                             open={true}
                             maxWidth="sm"
                             title={_t('CmsViewEditorContainer.copyToVersion.title')}
                             onClose={(action) => {
                                 if (action && action.key === 'create') {
                                     if (!copying) {
                                         this.copyPageToVersion(slug, _version)
                                     }
                                 } else {
                                     // the online page of the same url
                                     this.setState({copyToVersion: null})
                                     this.props.history.push('/' + slug)
                                 }
                             }}
                             actions={[
                                 {key: 'cancel', label: _t('core.cancel'), type: 'secondary'},
                                 {key: 'create', label: _t('CmsViewEditorContainer.copyToVersion.create'), type: 'primary', variant: 'contained'}
                             ]}>
            {_t('CmsViewEditorContainer.copyToVersion.text', {slug, version: versionName})}
        </SimpleDialog>
    }

    copyPageToVersion(slug, _version) {
        this.setState({copyToVersion: {...this.state.copyToVersion, copying: true}})
        client.mutate({
            mutation: 'mutation copyCmsPageToVersion($slug:String!,$_version:String!){copyCmsPageToVersion(slug:$slug,_version:$_version){status _id}}',
            variables: {slug, _version}
        }).then(res => {
            const status = res && res.data && res.data.copyCmsPageToVersion && res.data.copyCmsPageToVersion.status
            if (status === 'created' || status === 'exists') {
                // load the page of the version (the client cache still has "not found")
                location.reload()
            } else {
                // not online either: a new page as before
                this.setState({copyToVersion: null, addNewSite: {slugNoExist: this.props.slug, slug: this.props.slug}})
            }
        }).catch(() => {
            // the error message is shown by the graphql client
            this.setState({copyToVersion: {...this.state.copyToVersion, copying: false}})
        })
    }

    restoreDraft(draft) {
        this.setState({cmsDraft: null})
        // saved like any other change (undo with Cmd+Z), the draft is removed once the values are on the server
        this._writtenDrafts[draft.key] = true
        this.restoreRevision(draft.values)
    }

    discardDraft(draft) {
        this.setState({cmsDraft: null})
        removeDraft(this.getDraftStorage(), draft.key)
        delete this._writtenDrafts[draft.key]
    }

    renderEditors(editors) {
        if (!editors || editors.length === 0) {
            return null
        }
        const names = Array.from(new Set(editors.map(e => e.username + (e.typing ? ' (' + _t('CmsViewEditorContainer.editors.typing') + ')' : ''))))
        const details = editors.map(e => e.username + (e.elementLabel ? ': ' + e.elementLabel : '') + (e.typing ? ', ' + _t('CmsViewEditorContainer.editors.typing') : ''))
        return <Tooltip key="cmsEditors" arrow placement="bottom"
                        title={<span>{_t('CmsViewEditorContainer.editors.hint')}{details.map(d => <span key={d}><br/>{d}</span>)}</span>}>
            <span style={{
                fontSize: '0.8125rem',
                marginRight: '0.75rem',
                whiteSpace: 'nowrap',
                padding: '0.125rem 0.5rem',
                borderRadius: '1rem',
                background: 'rgba(255,255,255,0.18)'
            }}>{_t('CmsViewEditorContainer.editors.alsoOpen', {names: names.join(', ')})}</span>
        </Tooltip>
    }

    /**
     * other editors, save status, redo and undo in the toolbar (keys as before, in this order)
     */
    renderToolbarStatus({saveStatus, cmsEditors}) {
        const elements = []
        const editorsElement = this.renderEditors(cmsEditors)
        if (editorsElement) {
            elements.push(editorsElement)
        }
        const saveStatusElement = this.renderSaveStatus(saveStatus)
        if (saveStatusElement) {
            elements.push(saveStatusElement)
        }

        const showUndoButton = this.undoHistory.length > 0 || this._hasHadUndo
        const showRedoButton = this.redoHistory.length > 0 || this._hasHadRedo

        if (showRedoButton) {
            const redoDisabled = this.redoHistory.length === 0
            elements.push(
                <Tooltip key="redoButton" arrow placement="bottom"
                         title={redoDisabled ? '' : this.renderHistoryTooltip(this.redoHistory[0], _t('CmsViewEditorContainer.redochange'))}>
                    <span>
                        <Button startIcon={<ReplayIcon style={{transform: 'scaleX(-1)'}}/>}
                                size="small"
                                color="inherit"
                                disabled={redoDisabled}
                                onClick={() => {
                                    this.redoLastChange()
                                }}>{_t('CmsViewEditorContainer.redochange')}{!redoDisabled ? ` (${this.redoHistory.length})` : ''}</Button>
                    </span>
                </Tooltip>)
        }

        if (showUndoButton) {
            const undoDisabled = this.undoHistory.length === 0
            elements.push(
                <Tooltip key="undoButton" arrow placement="bottom"
                         title={undoDisabled ? '' : this.renderHistoryTooltip(this.undoHistory[0], _t('CmsViewEditorContainer.undochange'))}>
                    {/* the span is needed so the tooltip can attach its ref and mouse handlers */}
                    <span>
                        <Button startIcon={<ReplayIcon/>}
                                size="small"
                                color="inherit"
                                disabled={undoDisabled}
                                onClick={() => {
                                    this.undoLastChange()
                                }}>{_t('CmsViewEditorContainer.undochange')}{!undoDisabled ? ` (${this.undoHistory.length})` : ''}</Button>
                    </span>
                </Tooltip>)
        }
        return elements.length ? <>{elements}</> : null
    }

    /**
     * items of the more menu with the current undo / redo entries at the position of the placeholder
     */
    withUndoRedoMenuItems(moreMenu) {
        const items = []
        moreMenu.forEach(item => {
            if (item !== UNDO_REDO_MENU_PLACEHOLDER) {
                items.push(item)
                return
            }
            if (this.undoHistory.length > 0) {
                items.push({
                    divider: true,
                    icon: 'replay',
                    name: `${_t('CmsViewEditorContainer.undochange')} (${this.undoHistory.length}) - ${historyEntryLabel(this.undoHistory[0])}`,
                    onClick: () => {
                        this.undoLastChange()
                    }
                })
            }
            if (this.redoHistory.length > 0) {
                items.push({
                    divider: this.undoHistory.length === 0,
                    icon: <ReplayIcon style={{transform: 'scaleX(-1)'}}/>,
                    name: `${_t('CmsViewEditorContainer.redochange')} (${this.redoHistory.length}) - ${historyEntryLabel(this.redoHistory[0])}`,
                    onClick: () => {
                        this.redoLastChange()
                    }
                })
            }
        })
        return items
    }

    shouldComponentUpdate(props, state) {
        const noCmsPage = !props.cmsPage || !this.props.cmsPage,
            slugChanged = noCmsPage || props.cmsPage.slug !== this.props.cmsPage.slug

        if (slugChanged) {
            if (this._draftEnabled) {
                // values that were not sent yet belong to the previous page: keep them as its draft.
                // a pending retry is for the previous page as well
                if (this.props.cmsPage && Object.keys(this._keyValueMap).length > 0) {
                    this.writeDraftNow(false)
                    // a different page is loaded now: the values must not be sent with its _id (the base
                    // versions are reset below, so the server would accept them and overwrite that page).
                    // They are kept in the draft of their own page. Only when the page really changed - while
                    // the same page is reloading (cmsPage temporarily missing) the values stay
                    if (props.cmsPage && props.cmsPage._id !== this.props.cmsPage._id) {
                        this._keyValueMap = {}
                        clearTimeout(this._saveCmsPageTimeout)
                        // not during shouldComponentUpdate (setState), and only if nothing new is waiting
                        setTimeout(() => {
                            if (Object.keys(this._keyValueMap).length === 0 && !this._inflightSave) {
                                this.setSaveStatus(null)
                            }
                        }, 0)
                    }
                }
                clearTimeout(this._saveRetryTimeout)
                this._saveRetryAttempt = 0
                this._failedSavePageId = null
                this._inflightSave = null
                setTimeout(() => this.checkDraft(), 0)
            }
            this._lastSavedValues = {}
            JsonDomHelper.disableEvents = false
            this.watchCmsPageStatus()
            this.resetHistory()
        }

        if (props.aboutToChange) {
            return false
        }
        /* console.log('user changed', props.user != this.props.user)
         console.log('user changed', props.user != this.props.user)
         console.log('children changed', props.children != this.props.children)
         console.log('_props changed', props._props !== this.props._props)
         console.log('slug changed', slugChanged)
         console.log('loading changed', props.loading !== this.props.loading)
         console.log('cmsStatusData changed', state.cmsStatusData !== this.state.cmsStatusData)
         console.log('EditorOptions changed', state.EditorOptions !== this.state.EditorOptions)
         console.log('EditorPageOptions changed', state.EditorPageOptions !== this.state.EditorPageOptions)*/
        //console.log('props.cmsPage.urlSensitiv', props.cmsPage.urlSensitiv)
        // only update if it is needed
        return noCmsPage ||
            props.loading !== this.props.loading ||
            slugChanged ||
            /*props.cmsPage.modifiedAt !== this.props.cmsPage.modifiedAt ||*/
            state.cmsTemplateEditData !== this.state.cmsTemplateEditData ||
            state.cmsEditData !== this.state.cmsEditData ||
            props.cmsPage.resolvedData !== this.props.cmsPage.resolvedData ||
            props.user !== this.props.user ||
            (props.children != this.props.children && !state.cmsEditData) ||
            props._props !== this.props._props ||
            // edit mode switch of the page this component is included in
            props._parentInlineEditor !== this.props._parentInlineEditor ||
            state.template !== this.state.template ||
            state.showPageSettings !== this.state.showPageSettings ||
            state.devQuickOpen !== this.state.devQuickOpen ||
            state.script !== this.state.script ||
            state.dataResolver !== this.state.dataResolver ||
            state.style !== this.state.style ||
            state.uniqueStyle !== this.state.uniqueStyle ||
            state.parseResolvedData !== this.state.parseResolvedData ||
            state.alwaysLoadAssets !== this.state.alwaysLoadAssets ||
            state.loadPageOptions !== this.state.loadPageOptions ||
            state.ssrStyle !== this.state.ssrStyle ||
            state.publicEdit !== this.state.publicEdit ||
            state.public !== this.state.public ||
            state.ssr !== this.state.ssr ||
            state.urlSensitiv !== this.state.urlSensitiv ||
            state.name !== this.state.name ||
            state.keyword !== this.state.keyword ||
            state.description !== this.state.description ||
            state.compress !== this.state.compress ||
            state.simpleDialog !== this.state.simpleDialog ||
            state.pageAppDialog !== this.state.pageAppDialog ||
            state.addNewSite !== this.state.addNewSite ||
            state.serverScript !== this.state.serverScript ||
            state.styleChangeCount !== this.state.styleChangeCount ||
            state.scriptChangeCount !== this.state.scriptChangeCount ||
            state.serverScriptChangeCount !== this.state.serverScriptChangeCount ||
            state.cmsConflict !== this.state.cmsConflict ||
            state.cmsDraft !== this.state.cmsDraft ||
            state.copyToVersion !== this.state.copyToVersion ||
            state.translationsDialog !== this.state.translationsDialog ||
            state.manual !== this.state.manual ||
            state.EditorOptions !== this.state.EditorOptions ||
            state.liveDevToolsBoxHeight !== this.state.liveDevToolsBoxHeight ||
            Util.shallowCompare(state.EditorPageOptions, this.state.EditorPageOptions,
                {ignoreKeys:['styleScroll','dataResolverScroll','serverScriptScroll','templateScroll','scriptScroll','manualScroll']}) ||
            state.cmsStatusData !== this.state.cmsStatusData ||
            (
                // same as in CmsViewContainer: pretty url parts (/-/indoor -> /-/outdoor) change the pathname only
                ['full','client',true].indexOf(props.cmsPage.urlSensitiv)>=0 && this.props.location && (
                    props.location.search !== this.props.location.search ||
                    props.location.pathname !== this.props.location.pathname ||
                    props.location.hash !== this.props.location.hash)
            )

    }

    render() {
        const {WrappedComponent, cmsPage, ...props} = this.props
        const {cmsEditData, cmsTemplateEditData} = this.state

        const {
            template,
            resources,
            script,
            style,
            EditorOptions,
            EditorPageOptions,
            PageOptions,
            PageExtensionsDefinition,
            PageExtensions,
            dataResolver,
            serverScript,
            manual,
            simpleDialog,
            showPageSettings
        } = this.state

        if (!cmsPage) {
            // show a loader here
            if (!props.dynamic) {
                return <NetworkStatusHandler/>
            }
        }
        const loadingState = this.props.loading

        const isSmallScreen = window.innerWidth < 1000

        // extend with value from state because they are more update to date
        const cmsPageWithState = Object.assign({}, cmsPage, {script, style, template, meta: {PageOptions, PageExtensions}})

        // no console.log here: with the console tab open (ConsoleCapture) every log is a state update
        // of another component during this render (react warning, additional render per render)

        const canViewCmsEditor = Util.hasCapability(props.user, CAPABILITY_VIEW_CMS_EDITOR),
            canMangeCmsContent = Util.hasCapability(props.user, CAPABILITY_MANAGE_CMS_CONTENT),
            canMangeCmsTemplate = Util.hasCapability(props.user, CAPABILITY_MANAGE_CMS_TEMPLATE),
            // serverScript / dataResolver (checked on the server as well, see util/serverCodeAccess.mjs)
            canManageCmsServerCode = Util.hasCapability(props.user, CAPABILITY_MANAGE_CMS_SERVER_CODE)


        const inner = [
            <WrappedComponent key="cmsView"
                              cmsEditData={cmsEditData}
                              onTemplateChange={this.handleInlineTemplateChange}
                              findSegmentInDataResolverByKeyOrPath={this.findSegmentInDataResolverByKeyOrPath.bind(this)}
                              inEditor={canViewCmsEditor}
                              onError={this.handleCmsError.bind(this)}
                              onDataResolverPropertyChange={this.handleDataResolverPropertySave.bind(this)}
                              settings={EditorOptions}
                              cmsPage={cmsPageWithState}
                              cmsEditorActions={{
                                  editTemplate: this.editTemplate.bind(this),
                                  editCmsData: this.editCmsData.bind(this)
                              }}
                              {...props} />,
            EditorOptions.devTools && <CmsPageTools
                style={{left:EditorOptions.drawerOpen?this.getDrawerWidth():0}}
                boxHeight={EditorOptions.devToolsBoxHeight}
                tab={EditorOptions.devToolsTab}
                editorOptions={EditorOptions}
                data={{slug:cmsPage.realSlug, template, style, script, serverScript, dataResolver}}
                setCmsPageValue={this.setCmsPageValue.bind(this)}
                onTemplateChange={this.handleTemplateChange.bind(this)}
                onTab={(tab)=>{
                    this.handleSettingChange( 'devToolsTab', false, tab)
                }}
                onBoxHeightChange={(height)=>{
                    this.setState({liveDevToolsBoxHeight: height})
                    clearTimeout(this.boxHeightTimeout)
                    this.boxHeightTimeout = setTimeout(()=>{
                        this.handleSettingChange('devToolsBoxHeight', false, height)
                    },1000)
                }} />,
            !props.dynamic && <ErrorHandler key="errorHandler" snackbar/>,
            !props.dynamic && <NotificationHandler />,
            <NetworkStatusHandler key="networkStatus"/>,
            // frames around the elements other users are editing right now
            <EditorStatus key="remoteEditorMarkers" store={this.editorStatus}
                          render={({cmsEditors}) => cmsEditors && cmsEditors.length > 0 ?
                              <RemoteEditorMarkers editors={cmsEditors}
                                                   typingLabel={_t('CmsViewEditorContainer.editors.typing')}/> : null}/>,
            this.state.cmsConflict && this.renderConflictDialog(),
            this.state.cmsDraft && !this.state.cmsConflict && this.renderDraftDialog(),
            this.state.copyToVersion && this.renderCopyToVersionDialog(),
            this.state.translationsDialog && cmsPage && <CmsTranslationsDialog key="translationsDialog"
                                                                    tab={this.state.translationsDialog}
                                                                    slug={cmsPage.slug}
                                                                    dataResolver={dataResolver}
                                                                    onDataResolverChange={(str, instantSave) => this.handleDataResolverChange(str, instantSave)}
                                                                    onTabChange={tab => this.setState({translationsDialog: tab})}
                                                                    onClose={() => this.setState({translationsDialog: null})}/>,
            this.state.pageAppDialog && cmsPage && <CmsPageAppDialog key="pageAppDialog"
                                                                     pwa={this.state.PageExtensions.pwa}
                                                                     defaultName={this.state.name && this.state.name[_app_.lang]}
                                                                     onSave={this.savePageApp}
                                                                     onClose={() => this.setState({pageAppDialog: false})}/>,
            simpleDialog && <SimpleDialog open={true}
                                          fullWidth={true}
                                          maxWidth={simpleDialog.maxWidth || 'md'}
                                          onClose={(action) => {
                                              let preventClose = false
                                              if (simpleDialog.onClose) {
                                                  preventClose = simpleDialog.onClose(action)
                                              }
                                              if(!preventClose) {
                                                  this.setState({simpleDialog: null})
                                              }
                                          }}
                                          actions={simpleDialog.actions || [
                                              {
                                                  key: 'ok',
                                                  label: 'Ok',
                                                  type: 'primary'
                                              }]}
                                          title={simpleDialog.title}>
                {simpleDialog.text}
            </SimpleDialog>,
            cmsTemplateEditData && cmsTemplateEditData.key &&
            <SimpleDialog fullWidth={true}
                          maxWidth="lg"
                          open={true}
                          onClose={this.handleComponentEditClose.bind(this)}
                          actions={[{
                              key: 'ok',
                              label: 'Ok',
                              type: 'primary'
                          }]}
                          title={_t('CmsViewEditorContainer.editComponent')}>
                <TemplateEditor
                    fabButtonStyle={{bottom: '3rem', right: '1rem'}}
                    component={cmsTemplateEditData}
                    tab={EditorPageOptions.templateTab}
                    identifier={'templatePart-'+cmsTemplateEditData.key}
                    onTabChange={this.handleSettingChange.bind(this, 'templateTab', true)}
                    onChange={this.handleTemplateChange.bind(this)}/>
                <Button key="editParent" size="small" variant="contained" color="primary" onClick={e => {
                    this.editTemplate(cmsTemplateEditData.key.substring(0, cmsTemplateEditData.key.lastIndexOf('.')), cmsTemplateEditData.json, cmsTemplateEditData.scope)
                }}>{_t('CmsViewEditorContainer.editParentComponent')}</Button>
            </SimpleDialog>,
            <CmsDataEditDialog
                editor={this}
                cmsEditData={cmsEditData}
                key="dataEditDialog"/>]

        if (!canViewCmsEditor || props.dynamic) {
            if ((cmsPage && cmsPage.publicEdit) || isTrue(props.forceEditMode) || isTrue(props.forceInlineEditor)) {
                // public edit for visitors without editor rights: not the admin context
                return <UIProvider adminContext={false}>{inner}</UIProvider>
            }
            return inner
        } else {
            const {slug, _version} = getSlugVersion(props.slug)
            const sideMenu = []
            if (EditorOptions.sideMenu) {
                sideMenu.push(...EditorOptions.sideMenu)
            }

            const sidebar = cmsPage._id && <>
                {sideMenu.length > 0 && <MenuList>
                    {
                        sideMenu.map(menu => {
                            return <MenuListItem onClick={e => {
                                openTab(menu.link)
                            }} button primary={menu.label}/>
                        })
                    }
                </MenuList>}
                {sideMenu.length > 0 && <Divider/>}

                {!(EditorOptions.bottomNavigation>0) && <StyledBox>


                    {canMangeCmsContent && <Expandable title={_t('CmsViewEditorContainer.seo')}
                                                       disableGutters
                                                       icon="google"
                                                       className="accordion-flat"
                                                       onChange={this.handleSettingChange.bind(this, 'seoExpanded', false)}
                                                       expanded={this.isSectionExpanded('seoExpanded')}>

                        <CmsPageSeo cmsPage={cmsPage}
                                    values={this.state}
                                    extension={{
                                        definition: PageExtensionsDefinition.seo,
                                        values: PageExtensions.seo,
                                        all: PageExtensions}}
                                    onChange={this.handleFlagChange}/>
                    </Expandable>}

                    {canMangeCmsContent && <Expandable title={_t('CmsViewEditorContainer.settings')}
                                                       disableGutters
                                                       icon="displaySetting" className="accordion-flat"
                                                       onChange={this.handleSettingChange.bind(this, 'settingsExpanded', false)}
                                                       expanded={this.isSectionExpanded('settingsExpanded')}>

                        <CmsPageOptions cmsPage={cmsPage}
                                        values={this.state}
                                        onChange={this.handleFlagChange}
                                        canMangeCmsTemplate={canMangeCmsTemplate} />
                    </Expandable>}



                    {canMangeCmsContent && !loadingState && !this.isLocal && <Expandable title={_t('CmsViewEditorContainer.revisions')}
                                                                                         disableGutters
                                                                                         icon="history" className="accordion-flat"
                                                                                         onChange={this.handleSettingChange.bind(this, 'revisionsExpanded', false)}
                                                                                         expanded={this.isSectionExpanded('revisionsExpanded')}>

                        <CmsRevision historyLimit={10}
                                     cmsPage={cmsPage}
                                     canMangeCmsTemplate={canMangeCmsTemplate}
                                     slug={slug}
                                     user={props.user}
                                     getCurrentValues={this.getCurrentHistoryValues.bind(this)}
                                     onRestore={this.restoreRevision.bind(this)}/>

                    </Expandable>}


                    <Expandable title={_t('CmsViewEditorContainer.pages')}
                                disableGutters
                                icon="web" className="accordion-flat"
                                onChange={this.handleSettingChange.bind(this, 'relatedPagesExpanded', false)}
                                expanded={this.isSectionExpanded('relatedPagesExpanded')}>
                        <CmsRelatedPages _version={_version} slug={slug} history={props.history} cmsPage={cmsPage}/>
                    </Expandable>
                </StyledBox>}
                {EditorOptions.bottomNavigation===1 && <StyledBox style={{padding: '10px'}}>
                    {/* documents, web pages, text -> elements of the template (Api system/content2json) */}
                    <CmsContentImport pageTitle={cmsPage && cmsPage.name ? _t(cmsPage.name) : ''}
                                      hasContent={!!this.state.template && this.state.template.replace(/\s/g, '').length > 2}
                                      onApply={(elements, mode) => {
                                          this.handleTemplateChange(addElementsToTemplate(this.state.template, elements, mode), true)
                                      }}/>
                    <CmsElement disabled={!EditorOptions.inlineEditor}
                                advanced={canMangeCmsTemplate}/>
                </StyledBox>}
                {/* own tab: only mounted while selected, so it costs nothing otherwise */}
                {EditorOptions.bottomNavigation===3 && <StyledBox style={{padding: '10px'}}>
                    <CmsStructureTree key={cmsPage && cmsPage._id} storageKey={cmsPage && cmsPage._id}
                                      onEditJson={canMangeCmsTemplate ? this.handleStructureEditJson : null}
                                      template={template} onTemplateChange={this.handleInlineTemplateChange}/>
                </StyledBox>}
                {EditorOptions.bottomNavigation===2 && canMangeCmsTemplate &&
                    <CmsDevPanel files={this.getDevFiles({canManageCmsServerCode, slug, cmsPage, EditorPageOptions,
                        dataResolver, serverScript, template, script, style, resources, manual})}
                                 activeFile={EditorOptions.devFile}
                                 onSelect={this.selectDevFile}
                                 wide={!!EditorOptions.devWide}
                                 onToggleWide={this.toggleDevWide}
                                 quickOpen={!!this.state.devQuickOpen}
                                 onQuickOpen={this.openDevQuickOpen}
                                 onQuickOpenClose={this.closeDevQuickOpen}/>}

                {canMangeCmsContent && <Box sx={{width: '100%'}}>
                    <Paper elevation={3}>
                        <BottomNavigation
                            showLabels
                            value={EditorOptions.bottomNavigation || 0}
                            onChange={(event, newValue) => {
                                this.handleSettingChange('bottomNavigation', false, newValue)
                            }}>
                            <BottomNavigationAction value={0} label={_t('CmsViewEditorContainer.pageOptions')} icon={<DisplaySettingsIcon />} />
                            <BottomNavigationAction value={1} label={_t('CmsViewEditorContainer.pageElements')} icon={<AppsIcon />} />
                            <BottomNavigationAction value={3} label={_t('CmsStructureTree.title')} icon={<AccountTreeIcon />} />
                            {canMangeCmsTemplate && <BottomNavigationAction value={2} label={_t('CmsViewEditorContainer.pageDevelopment')} icon={<CodeIcon />} />}
                        </BottomNavigation>
                    </Paper>
                </Box>}
            </>

            const moreMenu = []
            if(canMangeCmsContent && !this.isLocal){
                moreMenu.push({
                        divider: true,
                        icon: 'add',
                        name: _t('CmsViewEditorContainer.addnewpage'), onClick: () => {
                            this.setState({addNewSite: {}})

                        }
                    },
                    {
                        icon:'displaySetting',
                        name: _t('CmsViewEditorContainer.pagesettings'), onClick: () => {
                            this.setState({showPageSettings: true})
                        }
                    })

                if (Util.hasCapability(props.user, CAPABILITY_CMS_PAGE_FILES) && cmsPage._id) {
                    const {_version: pageVersion} = getSlugVersion(props.slug)
                    moreMenu.push({
                            icon: 'download',
                            name: _t('CmsPageFiles.exportPage'), onClick: () => {
                                // save pending changes first, the export reads the page from the db
                                this.saveCmsPage().then(() =>
                                    exportCmsPagesAsZip({ids: [cmsPage._id], _version: pageVersion})
                                ).catch(e => {
                                    _app_.dispatcher.addError({key: 'cmsExport', msg: e.message})
                                })
                            }
                        },
                        {
                            icon: 'upload',
                            name: _t('CmsPageFiles.importPages'), onClick: () => {
                                pickZipFile().then(file => {
                                    if (!file) {
                                        return
                                    }
                                    return importCmsPagesFromZip(file, {_version: pageVersion}).then(result => {
                                        const changed = result.created > 0 || result.updated > 0
                                        this.setState({
                                            simpleDialog: {
                                                title: _t('CmsPageFiles.importPages'),
                                                text: <TypeFilesResult result={result}/>,
                                                onClose: () => {
                                                    if (changed) {
                                                        // the current page might have been changed
                                                        location.href = location.href.split('#')[0]
                                                    }
                                                }
                                            }
                                        })
                                    })
                                }).catch(e => {
                                    _app_.dispatcher.addError({key: 'cmsImport', msg: e.message})
                                })
                            }
                        })
                }
            }

            if (config.LANGUAGES.length > 1) {

                const langItems = []
                config.LANGUAGES.forEach(lang => {
                    if (lang !== _app_.lang) {
                        langItems.push({
                            name: lang, onClick: () => {
                                window.location.href = Util.translateUrl(lang)

                            }
                        })
                    }
                })

                moreMenu.push(
                    {
                        icon:'translate',
                        name: _t('CmsViewEditorContainer.languages'),
                        items: langItems,
                        divider: canMangeCmsContent
                    })


                moreMenu.push({
                    icon:'language',
                    name: _t('CmsViewEditorContainer.translations'),
                    onClick: () => {
                        // page and global translations in one dialog (CmsTranslationsDialog)
                        this.setState({translationsDialog: 'page'})
                    }
                })
                if(canMangeCmsContent) {
                    moreMenu.push({
                            divider: true,
                            icon: 'magic',
                            name: _t('CmsViewEditorContainer.autotranslate'), onClick: async () => {
                                this.setState({
                                    simpleDialog: {
                                        title: _t('CmsViewEditorContainer.autotranslate'),
                                        text: <><SimpleSwitch key="translatePageTitleSwitch" color="primary"
                                                              defaultChecked={this.state.translatePageTitle}
                                                              onChange={(e)=>{
                                                                  this.setState({translatePageTitle:!this.state.translatePageTitle})
                                                              }}
                                                              label={_t('CmsViewEditorContainer.translatePageTitle')}/>
                                            <SimpleSwitch key="overrideTranslationsSwitch" color="primary"
                                                          defaultChecked={this.state.overrideTranslations}
                                                          onChange={(e)=>{
                                                              this.setState({overrideTranslations:!this.state.overrideTranslations})
                                                          }}
                                                          label={_t('CmsViewEditorContainer.overrideTranslations')}/>
                                        </>,
                                        maxWidth:'sm',
                                        actions: [
                                            {
                                                key: 'translate',
                                                label: _t('CmsViewEditorContainer.translate'),
                                                type: 'primary'
                                            }
                                        ],
                                        onClose: async (event) => {
                                            if(event.key==='translate'){
                                                const {segment, dataResolver} = this.findSegmentInDataResolverByKeyOrPath({path: 'tr'})
                                                if (segment.tr && segment.tr[config.DEFAULT_LANGUAGE]) {

                                                    await translateInDataResolver({
                                                        overrideTranslations: this.state.overrideTranslations,
                                                        source:segment.tr[config.DEFAULT_LANGUAGE],
                                                        base: segment.tr,
                                                        onChange:()=>{
                                                            this.handleDataResolverChange(JSON.stringify(dataResolver, null, 2))
                                                        }})
                                                }

                                                if(this.state.translatePageTitle){
                                                    await translatePageTitle({
                                                        title:cmsPage.name,
                                                        overrideTranslations: this.state.overrideTranslations,
                                                        onChange:this.handleFlagChange.bind(this)})
                                                }

                                                await translateInTemplate({
                                                    overrideTranslations: this.state.overrideTranslations,
                                                    template:JSON.parse(this.state.template),
                                                    onChange:(template)=>{
                                                        this.handleTemplateChange(template,false,true)
                                                    }})
                                                this.setState({simpleDialog: null})
                                            }else {
                                                this.setState({simpleDialog: null})
                                            }
                                        }
                                    }
                                })
                            }
                        }
                    )
                }
            }


            // undo / redo: filled in when the menu renders (EditorStatus), they change with every edit
            moreMenu.push(UNDO_REDO_MENU_PLACEHOLDER)


            const toolbarRight = []

            if(canMangeCmsContent) {

                // other editors, save status, redo and undo: rendered on their own when they change
                toolbarRight.push(<EditorStatus key="editorStatus" store={this.editorStatus}
                                                render={(status) => this.renderToolbarStatus(status)}/>)

                if (isSmallScreen) {
                    moreMenu.unshift({
                        component: <SimpleSwitch key="inlineEditorSwitch" color="default"
                                                 checked={!!EditorOptions.inlineEditor}
                                                 onChange={this.handleSettingChange.bind(this, 'inlineEditor', false)}
                                                 label={_t('CmsViewEditorContainer.inlineEditor')}/>
                    })
                } else {
                    toolbarRight.push(
                        <SimpleSwitch key="inlineEditorSwitch" dark={true}
                                      checked={!!EditorOptions.inlineEditor}
                                      onChange={this.handleSettingChange.bind(this, 'inlineEditor', false)}
                                      label={_t('CmsViewEditorContainer.inlineEditor')}/>)
                }
            }
            moreMenu.push(
                {
                    divider: true,
                    name: _t('CmsViewEditorContainer.previewResponsive'),
                    icon: 'devices',
                    onClick: () => {
                        openTab(`/system/responsive-viewer?url=${encodeURIComponent(Util.baseUrl('', {...Util.extractQueryParams(), preview: true}))}&preview=true`)
                    }
                },
                {
                    name: _t('CmsViewEditorContainer.genQrCode'),
                    icon: 'qrcode',
                    onClick: () => {
                        fetch(`/${Array.isArray(config.API_PREFIX)?config.API_PREFIX[0]:config.API_PREFIX}/s?url=${encodeURIComponent(location.href)}&name=${encodeURIComponent(_t(cmsPage.name))}`).then(response => response.json().then(
                            json=>{
                                if(json.shortUrl){
                                    openTab(`/core/qrcode?content=${location.origin}${encodeURIComponent(json.shortUrl)}&preview=true`)
                                }else{
                                    alert(json.message)
                                }
                            }))
                    }
                },
                {
                    hide: !canMangeCmsContent || this.isLocal,
                    name: _t('CmsViewEditorContainer.installApp'),
                    icon: <InstallDesktopIcon/>,
                    onClick: () => {
                        this.setState({pageAppDialog: true})
                    }
                },
                {
                    name: _t('CmsViewEditorContainer.clearPageCache'),
                    icon: 'refresh',
                    onClick: () => {
                        this.clearPageCache().then(
                            json=>{
                                this.setState({
                                    simpleDialog: {
                                        title: _t('CmsViewEditorContainer.pageCache'),
                                        text: _t('CmsViewEditorContainer.pageCacheCleared'),
                                        actions: [
                                            {
                                                key: 'ok',
                                                label: _t('core.ok'),
                                                type: 'primary'
                                            }
                                        ],
                                        onClose: () => {
                                            this.setState({simpleDialog: null})
                                        }
                                    }
                                })
                            })
                    }
                },
                {
                    divider: true,
                    icon: <LogoutIcon />,
                    name: _t('CmsViewEditorContainer.logout'),
                    onClick: () => {
                        this.props.history.push(`${config.ADMIN_BASE_URL}/logout?forward=${encodeURIComponent('/' + props.slug + '?logout=true')}`)
                    }
                },
                {
                    divider:true,
                    component:  <SimpleSwitch key="fixedLayoutSwitch" color="default"
                                              checked={!!EditorOptions.fixedLayout}
                                              onChange={this.handleSettingChange.bind(this, 'fixedLayout', false)}
                                              label={_t('CmsViewEditorContainer.fixed')}/>
                },
                {
                    divider:true,
                    component:  <SimpleSwitch key="devToolsLayoutSwitch" color="default"
                                              checked={!!EditorOptions.devTools}
                                              onChange={this.handleSettingChange.bind(this, 'devTools', false)}
                                              label={_t('CmsViewEditorContainer.devTools')}/>
                })

            toolbarRight.push(
                <Button key="buttonBack" size="small" color="inherit" onClick={() => {
                    this.props.history.push(config.ADMIN_BASE_URL)
                }}>Admin</Button>,
                <EditorStatus key="moreMenu" store={this.editorStatus}
                              render={() => <SimpleMenu color="inherit" items={this.withUndoRedoMenuItems(moreMenu)}/>}/>)

            const pageName = cmsPage.realSlug?cmsPage.realSlug.split('/')[0]:''

            Hook.call('CmsViewEditorContainerRender', {
                moreMenu,
                isSmallScreen,
                toolbarRight,
                EditorOptions,
                EditorPageOptions,
                inner
            }, this)

            return <UIProvider>
                <Drawer anchor="right"
                        sx={{
                            zIndex: 1300,
                            '& .MuiDrawer-paper': {
                                maxWidth: '100vw',
                                minWidth: '50vw'
                            },
                        }}
                        disableEnforceFocus={true} open={showPageSettings}
                        onClose={() => {
                            this.setState({showPageSettings: false})
                        }}> {showPageSettings && <GenericSettings keyValues={'PageOptions-' + pageName}
                                                                  keyDefinition={'PageOptionsDefinition-' + pageName}
                                                                  onSaveValues={()=>{
                                                                      location.href = location.href.split('#')[0]
                                                                  }}/>}
                </Drawer>
                <DrawerLayout sidebar={!loadingState && sidebar}
                              open={EditorOptions.drawerOpen}
                              fixedLayout={EditorOptions.fixedLayout}
                              drawerWidth={this.getDrawerWidth()}
                              onDrawerOpenClose={this.drawerOpenClose}
                              onDrawerWidthChange={this.drawerWidthChange}
                              contentStyle={{marginBottom: EditorOptions.devTools ? (EditorOptions.devToolsTab ? (this.state.liveDevToolsBoxHeight || 0)+40 : 40): 0}}
                              toolbarLeft={<IconButton
                                  sx={theme => ({mr: 1, color: theme.lunuc?.headerAccentColor || 'inherit'})}
                                  onClick={()=>{
                                      this.props.history.push(config.ADMIN_BASE_URL + '/cms' + (_app_._cmsLastSearch ? _app_._cmsLastSearch : ''))
                                  }}><ArrowBackIcon/></IconButton>}
                              toolbarRight={toolbarRight}
                              title={Util.hasCapability(props.user, CAPABILITY_MANAGE_COLLECTION) ?
                                  // version of the page (live or not) with a switch to the other versions
                                  <>{`${_t('CmsViewEditorContainer.editPage')} ${editorPageLabel(cmsPage, getSlugVersion(props.slug).slug)}`}
                                      <CmsVersionSwitcher slug={props.slug} history={props.history} user={props.user}
                                                          notPublic={!!cmsPage._id && !this.state.public}/></> :
                                  `${_t('CmsViewEditorContainer.editPage')} ${editorPageLabel(cmsPage, props.slug)}${cmsPage.online ? ' - Online' : ''}`}>
                    {inner}
                    {!loadingState && this.state.addNewSite && <CmsAddNewSite onClose={() => {
                        this.setState({addNewSite: false})
                    }} addNewSite={this.state.addNewSite} cmsPage={cmsPage}/>}
                </DrawerLayout>

            </UIProvider>
        }

    }


    /**
     * remembers the value before the change. the entry is pushed to the stack immediately,
     * so the undo button is visible without waiting for the debounced saveCmsPage.
     * all changes until the next saveCmsPage are collected in the same entry
     */
    trackHistoryValue(key, value) {
        if (HISTORY_KEYS.indexOf(key) < 0) {
            return
        }
        const oldValue = this._historyValues.hasOwnProperty(key) ? this._historyValues[key] : this.state[key]
        this._historyValues[key] = value

        if (this._isApplyingHistory || oldValue === value) {
            return
        }

        if (!this._openUndoEntry) {
            this._openUndoEntry = {time: Date.now(), values: {}, open: true}
            this.undoHistory.unshift(this._openUndoEntry)
            if (this.undoHistory.length > HISTORY_LIMIT) {
                this.undoHistory.length = HISTORY_LIMIT
            }
            // a new change invalidates the redo stack.
            // set length to 0 instead of a new array to keep references valid
            this.redoHistory.length = 0
        }
        // only keep the very first value of this batch
        if (!this._openUndoEntry.values.hasOwnProperty(key)) {
            this._openUndoEntry.values[key] = oldValue
        }
        // separate setState on purpose: _keyValueMapState may be flushed with a delay
        this.syncHistoryState()
    }

    /**
     * finalizes the open entry. called right before the mutation is sent,
     * so one history entry always matches one updateCmsPage call
     */
    closeUndoEntry() {
        const entry = this._openUndoEntry
        this._openUndoEntry = null
        if (!entry) {
            return
        }
        entry.open = false
        // drop keys that ended up with their original value again
        Object.keys(entry.values).forEach(key => {
            if (entry.values[key] === this._historyValues[key]) {
                delete entry.values[key]
            }
        })
        if (Object.keys(entry.values).length === 0) {
            const idx = this.undoHistory.indexOf(entry)
            if (idx >= 0) {
                this.undoHistory.splice(idx, 1)
            }
        }
        this.syncHistoryState()
    }

    /**
     * change saved outside of the page: {label, undo(), redo()} (util/editHistory.mjs)
     */
    pushExternalHistoryEntry = (external) => {
        if (this._isUnmounted) {
            return
        }
        this.undoHistory.unshift({time: Date.now(), values: {}, external})
        if (this.undoHistory.length > HISTORY_LIMIT) {
            this.undoHistory.length = HISTORY_LIMIT
        }
        this.redoHistory.length = 0
        this.syncHistoryState()
    }

    undoLastChange() {
        this.applyHistory(this.undoHistory, this.redoHistory)
    }

    redoLastChange() {
        this.applyHistory(this.redoHistory, this.undoHistory)
    }

    /**
     * restores the newest entry of fromStack and pushes the current values to toStack
     */
    applyHistory(fromStack, toStack) {
        // close the open entry first, so it can be undone right away
        if (this._openUndoEntry) {
            clearTimeout(this._saveCmsPageTimeout)
            this.saveCmsPage()
        }
        if (fromStack.length === 0) {
            this.syncHistoryState()
            return
        }

        const entry = fromStack.shift()
        if (entry.external) {
            // the owner of the change restores it (and saves it), the same entry moves to the other stack
            try {
                if (fromStack === this.undoHistory) {
                    entry.external.undo()
                } else {
                    entry.external.redo()
                }
            } catch (e) {
                console.error('history: external change could not be applied', e)
            }
            toStack.unshift({...entry, time: Date.now()})
            if (toStack.length > HISTORY_LIMIT) {
                toStack.length = HISTORY_LIMIT
            }
            this.syncHistoryState()
            return
        }
        const currentValues = this.getCurrentHistoryValues()

        // the current values become the counterpart entry on the other stack
        const inverse = {}
        Object.keys(entry.values).forEach(key => {
            inverse[key] = currentValues[key]
        })
        toStack.unshift({time: Date.now(), values: inverse})
        if (toStack.length > HISTORY_LIMIT) {
            toStack.length = HISTORY_LIMIT
        }

        this.applyValues(entry.values)
        this.syncHistoryState()
    }

    /**
     * sets the values of several keys and saves them with one mutation, without tracking them in the history
     */
    applyValues(values) {
        this._isApplyingHistory = true
        const keys = Object.keys(values)
        keys.forEach((key, idx) => {
            this.setCmsPageValue({
                key,
                timeoutSetState: 0,
                // only the last key triggers the mutation, all values are sent together
                timeoutUpdate: idx === keys.length - 1 ? 0 : 5000,
                forceUpdateEditor: true,
                setStateCallback: () => {
                    if (key === 'dataResolver') {
                        this._tmpDataResolver = null
                    }
                }
            }, values[key])
        })
        this._isApplyingHistory = false
    }

    /**
     * restores an older version from the revision view (several keys at once).
     * the current values go to the undo stack, so Cmd+Z brings them back
     */
    restoreRevision(values) {
        if (this._openUndoEntry) {
            clearTimeout(this._saveCmsPageTimeout)
            this.saveCmsPage()
        }
        const currentValues = this.getCurrentHistoryValues()
        const changed = {}, previous = {}
        Object.keys(values).forEach(key => {
            if (HISTORY_KEYS.indexOf(key) >= 0 && values[key] !== undefined && values[key] !== currentValues[key]) {
                changed[key] = values[key]
                previous[key] = currentValues[key]
            }
        })
        if (Object.keys(changed).length === 0) {
            return
        }
        this.undoHistory.unshift({time: Date.now(), values: previous})
        if (this.undoHistory.length > HISTORY_LIMIT) {
            this.undoHistory.length = HISTORY_LIMIT
        }
        this.redoHistory.length = 0
        this.applyValues(changed)
        this.syncHistoryState()
    }

    /**
     * current value of every tracked key. `this._historyValues` wins over the state,
     * because setState can be delayed via timeoutSetState
     */
    getCurrentHistoryValues() {
        const values = {}
        HISTORY_KEYS.forEach(key => {
            values[key] = this._historyValues.hasOwnProperty(key) ? this._historyValues[key] : this.state[key]
        })
        return values
    }

    /**
     * preview of the entry that would be applied next, shown on hover
     */
    renderHistoryTooltip(entry, title) {
        const rows = describeHistoryEntry(entry, this.getCurrentHistoryValues())
        return <Box sx={{minWidth: '14rem'}}>
            <Box sx={{fontWeight: 'bold', mb: 0.5}}>{title}</Box>
            {rows.map(row => <Box key={row.key}
                                  sx={{display: 'flex', justifyContent: 'space-between', gap: 2, lineHeight: 1.6}}>
                <span>{row.label}</span>
                {!row.external && <span style={{
                    color: row.charDiff > 0 ? '#81c784' : (row.charDiff < 0 ? '#e57373' : 'inherit'),
                    whiteSpace: 'nowrap'
                }}>
                    {formatDiff(row.lineDiff, 'Z.')} / {formatDiff(row.charDiff, 'Zeichen')}
                </span>}
            </Box>)}
            <Box sx={{mt: 0.5, opacity: 0.7, fontSize: '0.75rem'}}>
                {new Date(entry.time).toLocaleTimeString()}{entry.open ? ' - ' + _t('CmsViewEditorContainer.notSavedYet') : ''}
            </Box>
        </Box>
    }

    syncHistoryState() {
        if (this._isUnmounted) {
            return
        }
        if (this.undoHistory.length > 0) {
            this._hasHadUndo = true
        }
        if (this.redoHistory.length > 0) {
            this._hasHadRedo = true
        }
        this.editorStatus.set({undoCount: this.undoHistory.length, redoCount: this.redoHistory.length})
    }

    resetHistory() {
        this.undoHistory.length = 0
        this.redoHistory.length = 0
        this._historyValues = {}
        this._openUndoEntry = null
        this._hasHadUndo = false
        this._hasHadRedo = false
        this.editorStatus.set({undoCount: 0, redoCount: 0})
    }

    handleCleanUpTranslations() {
        const {
            template,
            script,
            dataResolver,
        } = this.state

        const json = JSON.parse(dataResolver)
        json.forEach(entry=>{
            if(entry.tr){
                const langs = Object.keys(entry.tr)
                langs.forEach(lang=>{
                    Object.keys(entry.tr[lang]).forEach(key=>{
                        if(![template,script].some(data =>
                            data.indexOf(`_t('${key}'`)>=0 ||
                            data.indexOf(`_t("${key}"`)>=0 ||
                            data.indexOf(`"trKey": "${key}"'`)>=0)){
                            delete entry.tr[lang][key]
                        }
                    })
                })
            }
        })
        this.handleDataResolverChange(JSON.stringify(json,null,4),true)
    }


    handleDataResolverPropertySave({value, path, key, instantSave, remove}) {
        if (remove && path) {
            this.removeDataResolverPath(path, instantSave)
            return
        }
        const {segment, index, dataResolver} = this.findSegmentInDataResolverByKeyOrPath({path, key})

        if (segment) {
            if (key) {
                if (value === null) {
                    //remove
                    dataResolver.splice(index, 1)
                } else {
                    Object.keys(value).forEach(objKey => {
                        segment[objKey] = value[objKey]
                    })
                }
            } else {
                setPropertyByPath(value, forcedLanguagePath(path, segment), segment)
            }
            this.handleDataResolverChange(JSON.stringify(dataResolver, null, 2), instantSave)
        }
    }

    /*
     * Removes a property from all segments of the data resolver, '*' matches every key of a level
     * (e.g. 'tr.*.myKey': the translation in all languages). Nothing is created, saved only if something was removed
     */
    removeDataResolverPath(path, instantSave) {
        if (!this._tmpDataResolver) {
            try {
                this._tmpDataResolver = this.state.dataResolver ? JSON.parse(this.state.dataResolver) : []
            } catch (e) {
                console.log(e)
                return
            }
        }
        const dataResolver = this._tmpDataResolver
        if (!Array.isArray(dataResolver)) {
            return
        }
        const parts = path.split('.')
        let removed = false
        const removeRec = (obj, i) => {
            if (!obj || typeof obj !== 'object') return
            const part = parts[i]
            const keys = part === '*' ? Object.keys(obj) : [part]
            keys.forEach(k => {
                if (i === parts.length - 1) {
                    if (Object.prototype.hasOwnProperty.call(obj, k)) {
                        delete obj[k]
                        removed = true
                    }
                } else {
                    removeRec(obj[k], i + 1)
                }
            })
        }
        dataResolver.forEach(segment => removeRec(segment, 0))
        if (removed) {
            this.handleDataResolverChange(JSON.stringify(dataResolver, null, 2), instantSave)
        }
    }

    findSegmentInDataResolverByKeyOrPath({path, key}) {
        if (!this._tmpDataResolver) {
            if (this.state.dataResolver) {
                try {
                    this._tmpDataResolver = JSON.parse(this.state.dataResolver)
                } catch (e) {
                    console.log(e)
                    return {}
                }
            } else {
                this._tmpDataResolver = []
            }
        }

        let {segment, index} = findSegmentByKeyOrPath({json:this._tmpDataResolver, key, path})

        if (!segment) {
            if (key) {
                segment = {key}
            }else if(path){
                segment = {}
                setPropertyByPath({},path,segment)
            }
            this._tmpDataResolver.push(segment)
        }

        return {dataResolver: this._tmpDataResolver, segment, index}
    }

    handleCmsError(e, data) {
        _app_.dispatcher.addError({key: 'cmsError', duration: 15000, msg: data.code?<div>Error in <strong>{data.loc}</strong>: {data.slug}
                {data.meta.text?<p><small>{data.meta.text}</small></p>:''}
                <PrettyErrorMessage  e={e} code={data.code} offset={data.offset} maxLength={100}/></div>:`${data.loc}: ${e.message} -> ${data.slug}`})
    }

    _keyValueMap = {}
    _saveCmsPageTimeout = 0
    _keyValueMapState = {}
    _setCmsPageStateTimeout = 0

    setCmsPageValue = ({key, timeoutSetState, timeoutUpdate, setStateCallback, forceUpdateEditor}, value) => {
        if (this._saveSettings)
            this._saveSettings()
        if(key==='dataResolver' && value && !isString(value)) {
            value = JSON.stringify(value,null,4)
        }
        this.trackHistoryValue(key, value)
        this._keyValueMap[key] = value
        this.setSaveStatus('pending')
        this._keyValueMapState[key] = value
        clearTimeout(this._setCmsPageStateTimeout)
        clearTimeout(this._saveCmsPageTimeout)
        // one timer for all values: the earliest pending deadline wins. Before, the timeout of the last change
        // replaced it - a flag (500ms) waited 5s if style was typed right after (a deadline that is already
        // over belongs to a timer that was cleared elsewhere and is ignored)
        const now = Date.now()
        let deadline = now + (timeoutUpdate || 50)
        if (this._saveDeadline && this._saveDeadline > now && this._saveDeadline < deadline) {
            deadline = this._saveDeadline
        }
        this._saveDeadline = deadline

        const finalSetState =()=>{
            this.setState(this._keyValueMapState, setStateCallback)
            this._keyValueMapState = {}
            if(forceUpdateEditor){
                this.setState({[`${key}ChangeCount`]:this.state[`${key}ChangeCount`]+1})
            }
        }
        if(timeoutSetState){
            this._setCmsPageStateTimeout = setTimeout(()=>{
                finalSetState()
            },timeoutSetState)
        }else{
            finalSetState()
        }

        this._saveCmsPageTimeout = setTimeout(()=>{
            this.saveCmsPage()
        }, deadline - now)
    }

    /* automatic retry of a save that failed without an answer of the server (see util/saveRetry.mjs) */
    _saveRetryAttempt = 0
    _saveRetryTimeout = 0
    _failedSavePageId = null
    /* the save that is on its way: {id, key, values, baseValues} */
    _inflightSave = null
    /* draft keys written by this editor, only those are removed after a successful save */
    _writtenDrafts = {}

    scheduleSaveRetry() {
        clearTimeout(this._saveRetryTimeout)
        if (this._isUnmounted || this.isLocal || this._saveRetryAttempt >= SAVE_RETRY_MAX) {
            return
        }
        if (isOffline()) {
            // the online event starts the next attempt
            return
        }
        const delay = getSaveRetryDelay(this._saveRetryAttempt)
        this._saveRetryAttempt++
        this._saveRetryTimeout = setTimeout(() => this.retryFailedSave(), delay)
    }

    retryFailedSave() {
        const {cmsPage} = this.props
        if (this._isUnmounted || this._conflict || !this._failedSavePageId || !cmsPage ||
            cmsPage._id !== this._failedSavePageId || Object.keys(this._keyValueMap).length === 0) {
            return
        }
        clearTimeout(this._saveRetryTimeout)
        clearTimeout(this._saveCmsPageTimeout)
        this.saveCmsPage().catch(() => {})
    }

    onSaveSucceeded() {
        this._saveRetryAttempt = 0
        this._failedSavePageId = null
        clearTimeout(this._saveRetryTimeout)
        this.clearDraft(this.getDraftKey())
    }

    /**
     * the value on the server this editor knows of: the last one sent, else the one the page was loaded with
     */
    getLastSavedValue(key) {
        const {cmsPage} = this.props
        if (this._lastSavedValues && this._lastSavedValues.hasOwnProperty(key)) {
            return this._lastSavedValues[key]
        }
        return cmsPage ? cmsPage[key] : undefined
    }

    getDraftStorage() {
        try {
            return !_app_.noStorage && typeof localStorage !== 'undefined' ? localStorage : null
        } catch (e) {
            // access to localStorage can throw (blocked site data)
            return null
        }
    }

    getDraftKey() {
        const {cmsPage, slug} = this.props
        if (!this._draftEnabled || !cmsPage || !cmsPage._id) {
            return null
        }
        return draftKey(cmsPage._id, getSlugVersion(slug || cmsPage.slug || '')._version)
    }

    /**
     * stores the unsaved values locally. Only called at critical moments (save failed, conflict, page closed),
     * not on every change
     * @param includeInflight also the values of the save that is still on its way (page is being closed)
     */
    writeDraftNow(includeInflight) {
        const key = this.getDraftKey()
        if (!key) {
            return
        }
        const values = {}, baseValues = {}
        const inflight = includeInflight && this._inflightSave && this._inflightSave.key === key ? this._inflightSave : null
        if (inflight) {
            Object.keys(inflight.values).forEach(field => {
                values[field] = inflight.values[field]
                baseValues[field] = [inflight.baseValues[field]]
            })
        }
        Object.keys(this._keyValueMap).forEach(field => {
            values[field] = this._keyValueMap[field]
            // the server has either the value before the running save or the one of the running save
            baseValues[field] = inflight && inflight.values.hasOwnProperty(field) ?
                [inflight.baseValues[field], inflight.values[field]] : [this.getLastSavedValue(field)]
        })
        const {cmsPage} = this.props, now = Date.now()
        const draft = createDraft({pageId: cmsPage._id, slug: cmsPage.slug, values, baseValues, now})
        if (draft && writeDraft(this.getDraftStorage(), key, draft, now)) {
            this._writtenDrafts[key] = true
        }
    }

    writeDraftIfUnsaved() {
        if (Object.keys(this._keyValueMap).length > 0 || this._inflightSave) {
            this.writeDraftNow(true)
        }
    }

    clearDraft(key) {
        if (key && this._writtenDrafts[key]) {
            removeDraft(this.getDraftStorage(), key)
            delete this._writtenDrafts[key]
        }
    }

    /**
     * offers a local draft of this page, if there is one that differs from the server
     */
    checkDraft() {
        const {cmsPage, loading, user} = this.props
        if (this._isUnmounted || !this._draftEnabled || loading || !cmsPage || !cmsPage._id) {
            return
        }
        const key = this.getDraftKey()
        if (!key || this._draftCheckedKey === key) {
            return
        }
        this._draftCheckedKey = key
        const storage = this.getDraftStorage()
        if (!storage) {
            return
        }
        const now = Date.now()
        if (!CmsViewEditorContainer._draftsPruned) {
            // expired drafts of other pages, once per session
            CmsViewEditorContainer._draftsPruned = true
            pruneDrafts(storage, now, key)
        }
        const draft = readDraft(storage, key)
        if (!draft) {
            return
        }
        const result = evaluateDraft(draft, cmsPage, now)
        if (result.status === 'none' || result.status === 'saved') {
            removeDraft(storage, key)
            return
        }
        if (!Util.hasCapability(user, CAPABILITY_MANAGE_CMS_CONTENT)) {
            return
        }
        this.setState({cmsDraft: {key, ...result}})
    }

    saveCmsPage(){
        this._saveDeadline = null
        if (this._saveSettings)
            this._saveSettings()
        const keys = Object.keys(this._keyValueMap)
        if (this._conflict) {
            // waiting for the decision in the conflict dialog, the changes stay in _keyValueMap
            return Promise.resolve()
        }
        if(keys.length>0) {
            this.closeUndoEntry()
            const {updateCmsPage, cmsPage} = this.props
            if (!this.isLocal && (!cmsPage || !cmsPage._id)) {
                // e.g. a sub component that was not loaded with its _id: nothing can be saved here
                // (local mode, e.g. a CmsEditor field in a form, has no _id and is saved by updateCmsPage itself)
                console.warn('cms page has no _id, changes not saved', keys, cmsPage && cmsPage.slug)
                this._keyValueMap = {}
                this.setSaveStatus(null)
                if (_app_.dispatcher && _app_.dispatcher.addNotification) {
                    _app_.dispatcher.addNotification({
                        key: 'cmsPageNotSaved',
                        message: 'Änderung nicht gespeichert: die Komponente ' + ((cmsPage && cmsPage.slug) || '') + ' kann hier nicht bearbeitet werden'
                    })
                }
                return Promise.resolve()
            }
            // values that are the same as the last saved ones (e.g. a blur after typing and undoing) are not
            // sent again: no request and no history entry without a change
            if (!this._lastSavedValues) {
                this._lastSavedValues = {}
            }
            // the value on the server this editor knows of: the last one sent, else the one the page was loaded with
            const lastSaved = key => this._lastSavedValues.hasOwnProperty(key) ? this._lastSavedValues[key] : cmsPage[key]
            const sentValues = {}
            keys.forEach(key => {
                const value = this._keyValueMap[key]
                if (HISTORY_KEYS.indexOf(key) < 0 || typeof value !== 'string' || value !== lastSaved(key)) {
                    sentValues[key] = value
                }
            })
            if (Object.keys(sentValues).length === 0) {
                this._keyValueMap = {}
                this.setSaveStatus('saved')
                return Promise.resolve()
            }
            console.log('save cms values for', Object.keys(sentValues))
            // version of the value each change is based on: the server refuses the save if someone else
            // changed the same field meanwhile (not when "save my version" was chosen in the conflict dialog)
            let baseVersions
            if (!this.isLocal && !this._forceSave) {
                const base = {}
                HISTORY_KEYS.forEach(key => {
                    if (sentValues.hasOwnProperty(key) && typeof lastSaved(key) === 'string') {
                        base[key] = contentVersion(lastSaved(key))
                    }
                })
                if (Object.keys(base).length > 0) {
                    baseVersions = JSON.stringify(base)
                }
            }
            // base of each sent value, for a draft written while this save is on its way
            const inflightBaseValues = {}
            Object.keys(sentValues).forEach(key => {
                inflightBaseValues[key] = lastSaved(key)
            })
            const result = updateCmsPage({
                _id: cmsPage._id,
                slug: cmsPage.slug,
                realSlug: cmsPage.realSlug, ...sentValues,
                ...(baseVersions ? {baseVersions} : {})
            }, () => {})
            this._keyValueMap = {}
            // the sent values are the base of the next save right away: a second save while this one is still
            // running would otherwise be based on the old value and be refused as conflict with the own save
            const previousSaved = {}
            HISTORY_KEYS.forEach(key => {
                if (sentValues.hasOwnProperty(key)) {
                    previousSaved[key] = this._lastSavedValues.hasOwnProperty(key) ? this._lastSavedValues[key] : undefined
                    this._lastSavedValues[key] = sentValues[key]
                }
            })
            const saveId = this._saveId = (this._saveId || 0) + 1
            this._inflightSave = {id: saveId, key: this.getDraftKey(), values: sentValues, baseValues: inflightBaseValues}
            this.setSaveStatus('saving')
            // returns the mutation promise, so callers can wait until the page is saved (e.g. export)
            return Promise.resolve(result).then(res => {
                if (this._inflightSave && this._inflightSave.id === saveId) {
                    this._inflightSave = null
                }
                // only the newest save decides the status, and only if nothing new is waiting
                if (saveId === this._saveId && Object.keys(this._keyValueMap).length === 0) {
                    this.setSaveStatus('saved')
                    // no result: nothing was sent (e.g. slug mismatch), the draft is kept
                    if (res) {
                        this.onSaveSucceeded()
                    }
                }
                return res
            }, error => {
                if (this._inflightSave && this._inflightSave.id === saveId) {
                    this._inflightSave = null
                }
                // keep the values that were not saved (unless they changed meanwhile), so the next save retries them
                this._keyValueMap = {...sentValues, ...this._keyValueMap}
                // not saved: the server still has the previous value (unless a newer save changed the base meanwhile)
                Object.keys(previousSaved).forEach(key => {
                    if (this._lastSavedValues[key] === sentValues[key]) {
                        if (previousSaved[key] === undefined) {
                            delete this._lastSavedValues[key]
                        } else {
                            this._lastSavedValues[key] = previousSaved[key]
                        }
                    }
                })
                const gqlError = error && error.error
                if (gqlError && gqlError.key === 'cms_page_conflict') {
                    this._conflict = gqlError.data || {}
                    this.setSaveStatus('conflict')
                    this.setState({cmsConflict: this._conflict})
                    // kept until the decision, also if the page is closed meanwhile
                    this.writeDraftNow(false)
                    return
                }
                this.setSaveStatus('error')
                this.writeDraftNow(false)
                if (isRetryableSaveError(error)) {
                    this._failedSavePageId = cmsPage._id
                    this.scheduleSaveRetry()
                }
                throw error
            })
        }
        return Promise.resolve()
    }

    handleFlagChange = (key, event, value) => {
        this.setCmsPageValue({key,timeoutUpdate:500}, value)
    }

    // app settings of the page (CmsPageAppDialog), stored with the other page extensions (seo).
    // pwa null removes them
    savePageApp = (pwa) => {
        const {cmsPage} = this.props
        const PageExtensions = {...this.state.PageExtensions}
        if (pwa) {
            PageExtensions.pwa = pwa
        } else {
            delete PageExtensions.pwa
        }
        this.setState({PageExtensions})
        // the server writes the app into the html of the page -> cached html is outdated
        return setKeyValue({key: pageAppKey(cmsPage.realSlug), value: PageExtensions, clearCache: true, global: true})
            .then(() => this.clearPageCache())
    }

    clearPageCache() {
        return fetch(`/lunucapi/system/clear/cache?url=${encodeURIComponent(location.href)}`).then(response => response.json())
    }

    handleDataResolverChange = (str, instantSave, skipChangeCount) => {
        if(!skipChangeCount) {
            this._keyValueMapState.dataResolverChangeCount = this.state.dataResolverChangeCount + 1
        }
        this.setCmsPageValue({key: 'dataResolver',
            timeoutSetState:0,
            timeoutUpdate: instantSave?0:900,
            setStateCallback:()=>{
                this._tmpDataResolver = null
            }}, str)
    }


    handleTemplateChange = (str, instantSave, skipHistory, skipChangeCount) => {
        if (str !== this.state.template) {

            if (str.constructor !== String) {
                str = JSON.stringify(str, null, 2)
            }

            if(!skipChangeCount) {
                this._keyValueMapState.templateChangeCount = this.state.templateChangeCount + 1
            }

            const wasApplyingHistory = this._isApplyingHistory
            if (skipHistory) {
                // the caller does not want an undo entry for this change (e.g. auto translation)
                this._isApplyingHistory = true
            }
            // instantSave === 'typing': inline text input. Saved shortly after the last key instead of on every
            // key stroke (one request per character before), and re-rendered only after a short pause
            const isTyping = instantSave === 'typing',
                saveNow = instantSave === true
            this.setCmsPageValue({
                key: 'template',
                timeoutSetState: saveNow ? 0 : 300,
                // local mode (CmsEditor field, GenericDataContent): nothing is written here, the json is only
                // passed on, so it can be done quickly - the owner decides when to persist it
                timeoutUpdate: saveNow ? 0 : (this.isLocal ? 400 : (isTyping ? 1500 : 5000))
            }, str)
            this._isApplyingHistory = wasApplyingHistory
        }
    }

    /*
     * the manual of a page is either JSON ({description, fields}) or markdown (see parseManualFields).
     * Detected once per page from the loaded value: switching while typing would rebuild the editor
     * (cursor lost). A manual changed from one to the other gets its new type on the next load
     */
    getManualType(pageId, manual) {
        if (!this._manualType || this._manualType.pageId !== pageId) {
            const value = (manual || '').trim()
            let type = 'markdown'
            if (value.startsWith('{') || value.startsWith('[')) {
                try {
                    JSON.parse(value)
                    type = 'json'
                } catch (e) {
                    // not valid json: markdown (no json errors in the editor)
                }
            }
            this._manualType = {pageId, type}
        }
        return this._manualType.type
    }

    /*
     * changes made in the page itself (inline editing, drag & drop, element settings). The template editor of
     * the sidebar takes them over as it is (controlled="whenBlurred") - before it was rebuilt for every change
     * (new identifier: the whole template in a new CodeMirror instance). Only when the editor has the focus it is
     * still rebuilt, it does not take over values then
     */
    // structure tree: json editor of an element that is not in the page (same dialog as "edit template")
    handleStructureEditJson = (key, json) => {
        this.editTemplate(key, json, {})
    }

    handleInlineTemplateChange = (json, instantSave) => {
        const active = document.activeElement,
            editorFocused = !!(active && active.closest && active.closest('#templateExpandable'))
        this.handleTemplateChange(json, instantSave, false, !editorFocused)
    }

    /*
     * Files of the development tab (CmsDevPanel), named like the files in dbscripts/cmspages/<slug>/.
     * The ids (`<key>Expandable`) are still used by fullSizeMode and handleInlineTemplateChange.
     */
    getDevFiles({canManageCmsServerCode, slug, cmsPage, EditorPageOptions,
                    dataResolver, serverScript, template, script, style, resources, manual}) {
        const files = []
        if (canManageCmsServerCode) {
            files.push({
                key: 'dataResolver', id: 'dataResolverExpandable', label: 'dataResolver.json', title: 'Data resolver', icon: 'storage',
                getText: () => this.state.dataResolver,
                render: () => <DataResolverEditor onScroll={this.handleSettingChange.bind(this, 'dataResolverScroll', true)}
                                                  scrollPosition={EditorPageOptions.dataResolverScroll}
                                                  identifier={`dataResolver${cmsPage._id}-${this.state.dataResolverChangeCount}`}
                                                  onCleanUpTranslations={this.handleCleanUpTranslations.bind(this)}
                                                  onFullSize={this.fullSizeMode.bind(this, 'dataResolver')}
                                                  onChange={(str, reload) => {
                                                      this.handleDataResolverChange(str, false, !reload)
                                                  }}>{dataResolver}</DataResolverEditor>
            }, {
                key: 'serverScript', id: 'serverScriptExpandable', label: 'serverScript.js', title: 'Server Script', icon: 'code',
                splits: true, getText: () => this.state.serverScript,
                render: () => <ScriptEditor
                    key={'script' + slug}
                    identifier={`serverScript-${cmsPage._id}-${this.state.serverScriptChangeCount}`}
                    onScroll={this.handleSettingChange.bind(this, 'serverScriptScroll', true)}
                    scrollPosition={EditorPageOptions.serverScriptScroll}
                    onFullSize={this.fullSizeMode.bind(this, 'serverScript')}
                    onChange={this.setCmsPageValue.bind(this, {key: 'serverScript', timeoutSetState: 0, timeoutUpdate: 5000})}>{serverScript}</ScriptEditor>
            })
        }
        files.push({
            key: 'template', id: 'templateExpandable', label: 'template.json', title: 'Template', icon: 'html',
            getText: () => this.state.template,
            render: () => <TemplateEditor
                onScroll={this.handleSettingChange.bind(this, 'templateScroll', true)}
                scrollPosition={EditorPageOptions.templateScroll}
                tab={EditorPageOptions.templateTab}
                identifier={`template-${cmsPage._id}-${this.state.templateChangeCount}`}
                controlled="whenBlurred"
                onTabChange={(tab) => {
                    this.saveCmsPage()
                    this.handleSettingChange('templateTab', true, tab)
                }}
                onFullSize={this.fullSizeMode.bind(this, 'template')}
                onChange={(str) => {
                    this.handleTemplateChange(str, false, false, true)
                }}>{template}</TemplateEditor>
        }, {
            key: 'script', id: 'scriptExpandable', label: 'script.js', title: 'Script', icon: 'js',
            splits: true, getText: () => this.state.script,
            render: () => <ScriptEditor
                identifier={`script-${cmsPage._id}-${this.state.scriptChangeCount}`}
                onScroll={this.handleSettingChange.bind(this, 'scriptScroll', true)}
                fileIndex={EditorPageOptions.scriptFileIndex}
                onFileChange={this.handleSettingChange.bind(this, 'scriptFileIndex', true)}
                scrollPosition={EditorPageOptions.scriptScroll}
                onFullSize={this.fullSizeMode.bind(this, 'script')}
                onChange={this.setCmsPageValue.bind(this, {key: 'script', timeoutSetState: 500, timeoutUpdate: 5000})}>{script}</ScriptEditor>
        }, {
            key: 'style', id: 'styleExpandable', label: 'style.css', title: 'Style', icon: 'css',
            splits: true, getText: () => this.state.style,
            render: () => <>
                <CodeEditor showFab
                            lineNumbers
                            fileSplit
                            identifier={`style-${slug}-${this.state.styleChangeCount}`}
                            fileIndex={EditorPageOptions.styleFileIndex}
                            onFileChange={this.handleSettingChange.bind(this, 'styleFileIndex', true)}
                            type="css"
                            actions={[
                                {
                                    divider: true,
                                    icon: 'assignment',
                                    name: 'From template',
                                    items: [
                                        {
                                            name: 'Layout style',
                                            onClick: () => {
                                                this.setCmsPageValue({
                                                    key: 'style', timeoutSetState: 0, timeoutUpdate: 0, setStateCallback: () => {
                                                        this.setState({styleChangeCount: this.state.styleChangeCount + 1})
                                                    }
                                                }, DEFAULT_STYLE)
                                            }
                                        }
                                    ]
                                }
                            ]}
                            onScroll={this.handleSettingChange.bind(this, 'styleScroll', true)}
                            scrollPosition={EditorPageOptions.styleScroll}
                            onFullSize={this.fullSizeMode.bind(this, 'style')}
                            onChange={this.setCmsPageValue.bind(this, {key: 'style', timeoutSetState: 1000, timeoutUpdate: 5000})}>{style}</CodeEditor>
                <div style={{padding: '0 12px'}}>
                    <SimpleSwitch
                        label="Unique Style"
                        checked={!!this.state.uniqueStyle}
                        onChange={this.handleFlagChange.bind(this, 'uniqueStyle')}
                    />
                </div>
            </>
        }, {
            key: 'resources', id: 'resourcesExpandable', label: 'resources.json', title: _t('CmsViewEditorContainer.staticAssets'), icon: 'link',
            getText: () => this.state.resources,
            render: () => <div style={{padding: '12px'}}>
                <ResourceEditor resources={resources}
                                onChange={this.setCmsPageValue.bind(this, {key: 'resources', timeoutSetState: 0, timeoutUpdate: 50})}/>
            </div>
        }, {
            key: 'manual', id: 'manualExpandable', label: 'manual.md', title: 'Manual Page', icon: 'support',
            getText: () => this.state.manual,
            render: () => <CodeEditor showFab
                                      lineNumbers
                                      identifier={`manual-${slug}-${this.getManualType(cmsPage._id, manual)}`}
                                      type={this.getManualType(cmsPage._id, manual)}
                                      onScroll={this.handleSettingChange.bind(this, 'manualScroll', true)}
                                      scrollPosition={EditorPageOptions.manualScroll}
                                      onChange={this.setCmsPageValue.bind(this, {key: 'manual', timeoutSetState: 500, timeoutUpdate: 5000})}>{manual}</CodeEditor>
        })
        return files
    }

    // same order as getDevFiles (Alt+1…9)
    getDevFileKeys() {
        const keys = ['template', 'script', 'style', 'resources', 'manual']
        if (Util.hasCapability(this.props.user, CAPABILITY_MANAGE_CMS_SERVER_CODE)) {
            keys.unshift('dataResolver', 'serverScript')
        }
        return keys
    }

    selectDevFile = (key) => {
        this.handleSettingChange('devFile', false, key)
    }

    toggleDevWide = () => {
        this.handleSettingChange('devWide', false, !this.state.EditorOptions.devWide)
    }

    openDevQuickOpen = () => {
        this.setState({devQuickOpen: true})
    }

    closeDevQuickOpen = () => {
        this.setState({devQuickOpen: false})
    }

    // the development tab in the wide mode has its own sidebar width (default: half of the window)
    isDevWide() {
        const {EditorOptions} = this.state
        return !!(EditorOptions && EditorOptions.bottomNavigation === 2 && EditorOptions.devWide &&
            Util.hasCapability(this.props.user, CAPABILITY_MANAGE_CMS_TEMPLATE))
    }

    getDrawerWidth() {
        const {EditorOptions} = this.state
        if (this.isDevWide()) {
            const maxWidth = Math.max(300, window.innerWidth - 200)
            return Math.min(maxWidth, EditorOptions.devDrawerWidth || Math.max(EditorOptions.drawerWidth || 0, Math.round(window.innerWidth / 2)))
        }
        return EditorOptions.drawerWidth
    }

    drawerWidthChange = (newWidth) => {
        this.handleSettingChange(this.isDevWide() ? 'devDrawerWidth' : 'drawerWidth', false, newWidth)
    }

    drawerOpenClose = (open) => {
        this.handleSettingChange('drawerOpen', false, open)
    }

    handleComponentEditClose() {
        const {cmsTemplateEditData} = this.state
        this.setCmsPageValue( {key:'template'}, this.state.template)
        this.editTemplate(null, cmsTemplateEditData.component, cmsTemplateEditData.scope)
    }

    findAndUpdateResolvedData(jsonDom, resolverKey, type, optimisticData, dataToEdit) {
        const resolvedDataJson = JSON.parse(jsonDom.props.resolvedData),
            resolver = resolvedDataJson[resolverKey]
        if (resolver) {
            const results = resolver.results
            let idx = results.findIndex(x => x._id === dataToEdit._id)

            if (idx < 0) {
                idx = 0
                results.unshift({_id: dataToEdit._id})
            }

            results[idx] = deepMergeOptional({mergeArray: true, arrayCutToLast: true, arrayIdProperty: '_id'}, results[idx], optimisticData)

            const formFields = getFormFieldsByType(type)
            // convert type=Object to Object
            Object.keys(formFields).forEach(key => {
                const field = formFields[key]
                if (field.type === 'Object' && results[idx][key].constructor !== Object) {
                    results[idx][key] = JSON.parse(optimisticData[key])
                }
            })
            jsonDom.props.updateResolvedData({json: resolvedDataJson})
        }
        Object.keys(jsonDom.componentRefs).forEach(key => {
            this.findAndUpdateResolvedData(jsonDom.componentRefs[key].comp, resolverKey, type, optimisticData, dataToEdit)
        })
    }

    fullSizeMode(key, editorView) {
        const el = document.getElementById(`${key}Expandable`)
        const elHeader = document.getElementById(`drawerLayoutHeader`)
        if(el && elHeader) {
            const rectEl = el.getBoundingClientRect()
            const rectElHeader = elHeader.getBoundingClientRect()
            const rect = editorView.dom.getBoundingClientRect()
            const offsetTop = rect.top - rectEl.top
            const offsetBottom = rectEl.bottom - rect.bottom
            const maxHeight = document.documentElement.clientHeight - offsetTop - offsetBottom - rectElHeader.height*2 // 2x header and footer have same height
            console.log(offsetTop, offsetBottom)
            editorView.dom.style.height = `${maxHeight}px`
            el.scrollIntoView({behavior: 'smooth'})
            //this.handleSettingChange(`${key}Height`)
        }
    }

    /*
     * Which sections (Expandable) are open is a setting of the user (EditorOptions), the same for all pages.
     * Until the user opens/closes a section, the old value of the page is used (stored per page before)
     */
    isSectionExpanded(key) {
        const {EditorOptions, EditorPageOptions} = this.state
        if (EditorOptions && EditorOptions[key] !== undefined) {
            return !!EditorOptions[key]
        }
        return !!(EditorPageOptions && EditorPageOptions[key])
    }

    handleSettingChange(key, pageSetting = false, any, callback) {
        let value
        if (any.target) {
            if (any.target.type === 'checkbox') {
                value = any.target.checked
            } else {
                value = any.target.value
            }
        } else {
            value = any
        }

        const settingKey = pageSetting ? 'EditorPageOptions' : 'EditorOptions'
        const stateSettings = this.state[settingKey]
        if(!stateSettings || !stateSettings[key] || Util.shallowCompare(stateSettings[key], value)) {
            this.setState({
                [settingKey]: Object.assign({}, stateSettings, {
                    [key]: value,
                    __isDirty: true
                })
            }, () => {
                this.saveSettings()
                if (callback && typeof callback === 'function') {
                    callback()
                }
            })
        }
    }

    saveSettings() {

        if (this.isLocal) {
            // editor settings are not persisted in local mode, they only live in the component state
            return
        }

        this._saveSettings = (callback) => {

            const {EditorOptions, EditorPageOptions} = this.state
            if (EditorOptions.__isDirty) {
                delete EditorOptions.__isDirty
                this.props.setKeyValue({
                    key: settingKeyPrefix,
                    value: EditorOptions,
                    internal: true,
                    callback
                })
            }
            if (EditorPageOptions.__isDirty) {
                delete EditorPageOptions.__isDirty
                this.props.setKeyValue({
                    key: settingKeyPrefix + '-' + this.props.cmsPage.realSlug,
                    value: EditorPageOptions,
                    internal: true,
                    callback
                })
            }


            // update cache
            const data = client.readQuery({
                query: getCmsPageQuery(this.props),
                variables: getGqlVariables(this.props)
            })
            if (data && data.cmsPage) {
                const metaJson = JSON.parse(data.cmsPage.meta)
                metaJson.EditorOptions = EditorOptions
                metaJson.EditorPageOptions = EditorPageOptions

                data.cmsPage.meta = JSON.stringify(metaJson)
                client.writeQuery({
                    query: getCmsPageQuery(this.props),
                    variables: getGqlVariables(this.props),
                    data
                })
            }


            clearTimeout(this.saveSettingsTimeout)
            this.saveSettingsTimeout = 0
            delete this._saveSettings
        }

        clearTimeout(this.saveSettingsTimeout)
        this.saveSettingsTimeout = setTimeout(this._saveSettings, 5000)
    }

    editTemplate(key, json, scope) {
        this.setState({cmsTemplateEditData: {key, json, scope}})
    }

    editCmsData(editData) {
        this.setState({cmsEditData: editData})
    }


}

// TODO show only in development
CmsViewEditorContainer.propTypes = {
    loading: PropTypes.bool,
    children: PropTypes.any,
    cmsPageVariables: PropTypes.object,
    cmsPage: PropTypes.object,
    setKeyValue: PropTypes.func.isRequired,
    getKeyValue: PropTypes.func.isRequired,
    slug: PropTypes.string.isRequired,
    user: PropTypes.object.isRequired,
    /* with Router */
    history: PropTypes.object.isRequired,
    location: PropTypes.object.isRequired,
    /* Object is passed to JsonDom */
    _props: PropTypes.object,
    /* if dynamic is set to true that means it is a child of another CmsViewContainer */
    dynamic: PropTypes.bool,
    /* if true data gets refetched with query on url change*/
    urlSensitiv: PropTypes.any,
    /* read and write the cmsPage. Injected by withCms */
    cmsLocal: PropTypes.bool,
    readCmsPage: PropTypes.func,
    writeCmsPage: PropTypes.func,
    /* udate data */
    updateCmsPage: PropTypes.func.isRequired,
    updateResolvedData: PropTypes.func.isRequired
}


const CmsViewEditorContainerWithGql = compose(
    // the result only contains what the update callback below reads (modifiedAt, status, resolvedData,
    // subscriptions). template, script, style ... are taken from the client values, requesting them
    // again would send the whole page back on every save (e.g. 340 KB for a large page)
    graphql(`mutation updateCmsPage($_id:ID!,$_version:String,$template:String,$slug:String,$realSlug:String,$name:LocalizedStringInput,$keyword:LocalizedStringInput,$description:LocalizedStringInput,$script:String,$serverScript:String,$resources:String,$style:String,$dataResolver:String,$manual:String,$ssr:Boolean,$public:Boolean,$urlSensitiv:String,$parseResolvedData:Boolean,$fetchPolicy:String,$alwaysLoadAssets:Boolean,$loadPageOptions:Boolean,$ssrStyle:Boolean,$uniqueStyle:Boolean,$publicEdit:Boolean,$disableRendering:Boolean,$compress:Boolean,$query:String,$props:String,$baseVersions:String){updateCmsPage(_id:$_id,_version:$_version,template:$template,slug:$slug,realSlug:$realSlug,name:$name,keyword:$keyword,description:$description,script:$script,style:$style,serverScript:$serverScript,manual:$manual,resources:$resources,dataResolver:$dataResolver,ssr:$ssr,public:$public,urlSensitiv:$urlSensitiv,alwaysLoadAssets:$alwaysLoadAssets,loadPageOptions:$loadPageOptions,compress:$compress,ssrStyle:$ssrStyle,uniqueStyle:$uniqueStyle,publicEdit:$publicEdit,disableRendering:$disableRendering,parseResolvedData:$parseResolvedData,fetchPolicy:$fetchPolicy,query:$query,props:$props,baseVersions:$baseVersions){_id modifiedAt status resolvedData subscriptions}}`, {
        props: ({ownProps, mutate}) => ({
            updateCmsPage: ({_id, realSlug, ...rest}, cb) => {

                if (ownProps.cmsLocal) {
                    // local mode: only the json is updated, no mutation is sent
                    const data = ownProps.readCmsPage()
                    if (data && data.cmsPage) {
                        const newData = {
                            ...data.cmsPage,
                            _id,
                            ...rest,
                            modifiedAt: new Date().getTime() + ''
                        }
                        if (realSlug) {
                            newData.realSlug = realSlug
                        }
                        ownProps.writeCmsPage({...data, cmsPage: newData})
                    }
                    if (cb) {
                        cb()
                    }
                    return Promise.resolve()
                }

                const variables = getGqlVariables(ownProps)

                if (variables.slug !== rest.slug) {
                    console.warn(`slug changed from ${rest.slug} to ${variables.slug}`)
                    return
                }
                const variablesWithNewValue = {...variables, _id, ...rest}

                Object.values(variablesWithNewValue).forEach(value=>{
                    if (value && value.constructor === Object) {
                        delete value.__typename
                    }
                })

                if (realSlug) {
                    variablesWithNewValue.realSlug = realSlug
                }

                return mutate({
                    variables: variablesWithNewValue,
                    update: (store, respons) => {

                        const data = client.readQuery({
                            query: getCmsPageQuery(ownProps),
                            variables
                        })
                        if (data && data.cmsPage && respons.data && respons.data.updateCmsPage) {

                            const updateCmsPage = respons.data.updateCmsPage

                            // update cmsPage
                            const newData = {
                                _id,
                                realSlug,
                                ...data.cmsPage,
                                /*[key]: updateCmsPage[key],*/
                                ...rest,
                                modifiedAt: updateCmsPage.modifiedAt,
                                status: updateCmsPage.status
                            }

                            // update resolvedData
                            if (updateCmsPage.resolvedData) {
                                newData.resolvedData = updateCmsPage.resolvedData
                                newData.subscriptions = updateCmsPage.subscriptions
                            }

                            client.writeQuery({query: getCmsPageQuery(ownProps), variables, data: {...data, cmsPage: newData}})

                            if(!ownProps.dynamic || variables.editmode){
                                const keepKey = getCacheKey({query: getCmsPageQuery(ownProps), variables})
                                Object.keys(CACHE_QUERIES).forEach(key => {
                                    if (key.startsWith(ownProps.slug + '|') && key !== keepKey) {
                                        delete CACHE_QUERIES[key]
                                    }
                                })
                            }

                        }
                        if (cb) {
                            cb()
                        }
                    }
                })
            }
        }),
    })
)(CmsViewEditorContainer)


export default CmsViewEditorContainerWithGql