import React from 'react'
import ReactDOM from 'react-dom'
import {
    SimpleDialog,
    SettingsInputComponentIcon,
    EditIcon,
    LaunchIcon,
    DeleteIcon,
    AddIcon,
    BuildIcon,
    ImageIcon,
    FileCopyIcon,
    PlaylistAddIcon,
    FlipToBackIcon,
    ArrowUpwardIcon,
    ArrowDownwardIcon,
    LowPriorityIcon,
    TransformIcon,
    LayersIcon,
    HighlightAltIcon
} from 'ui/admin'
import JsonDomAddElementDialog from './jsondomhelper/JsonDomAddElementDialog'
import AddToBody from './AddToBody'
import Util from 'client/util/index.mjs'
import {
    findObjectsByAttributeValue,
    isString,
    propertyByPath,
    setPropertyByPath
} from '../../../client/util/json.mjs'
import {sortJsonKeysDesc} from '../../../client/util/jsonEditor.mjs'
import {
    getComponentByKey,
    addComponent,
    removeComponent,
    isTargetAbove,
    copyComponent,
    recalculatePixelValue, highlighterHandler, scheduleHighlighterUpdate, getHighlightPosition, getHighlightState, getVisibleRect, checkIfElementOrParentHasDataKey,
    highlighterScrollHandler,
    getParentKey,
    isEditableTarget,
    getCmsComponentSlug
} from '../util/jsonDomUtil'
import {ALLOW_DROP, JsonDomDraggable, onJsonDomDrag, onJsonDomDragEnd} from '../util/jsonDomDragUtil'
import {acquireEditorStyle, releaseEditorStyle} from '../util/editorStyle'
import {getJsonDomElements, MEDIA_PROJECTION, replaceUidPlaceholder, tabRank} from '../util/elements'
import {EXTENDED_TAB} from '../util/elements/optionHelpers.mjs'
import {deepMergeOptional, deepMerge} from '../../../util/deepMerge.mjs'
import {CAPABILITY_MANAGE_CMS_TEMPLATE} from '../constants/index.mjs'
import {registerJsonDomHelper, unregisterJsonDomHelper} from '../util/jsonDomHelperRegistry'
import {getCustomElementCmsSlug, fetchManualFields, syncOptionsFromManual} from '../util/customElements.mjs'
import {isSourceSortable, moveSourceEntry, registerSourceSort} from '../util/sourceSort'
import {client} from '../../../client/middleware/graphql'
import {openWindow} from '../../../client/util/window'
import {convertRawValuesFromPicker} from '../../../client/util/picker'
import {showTooltip} from '../../../client/util/tooltip'
import {CAPABILITY_ADMIN_OPTIONS} from '../../../util/capabilities.mjs'
import {parseStyles} from '../../../client/util/style'

// options like p_style_marginBottom write into the style object of the element. Some elements (e.g. older iframes)
// have the style as css string ('border:0;'): a property can't be set on a string, so it's converted to an object first
const STYLE_OPTION_KEY = /^(.*(?:^|_)style)_[^_]+$/
const styleStringToObject = (key, comp) => {
    const m = key.match(STYLE_OPTION_KEY)
    if (m) {
        const style = propertyByPath(m[1], comp, '_')
        if (isString(style)) {
            setPropertyByPath(parseStyles(style), m[1], comp, '_')
        }
    }
}
// value of a style option if the style is still a css string
const styleOptionFromString = (key, comp) => {
    const m = key.match(STYLE_OPTION_KEY)
    if (m) {
        const style = propertyByPath(m[1], comp, '_')
        if (isString(style)) {
            return parseStyles(style)[key.substring(m[1].length + 1)]
        }
    }
}
import {_t} from '../../../util/i18n.mjs'
import {readStoredIn, writeStoredIn} from '../util/elements/groupFieldStore.mjs'
import {
    StyledInfoBox,
    StyledToolbarMenu,
    StyledToolbarButton,
    StyledHighlighter,
    StyledPicker,
    StyledActionBar,
    StyledHorizontalDivider, StyledRichTextBar, StyledRichTextPlus, StyledDragBar, StyledViewportFrame, getZIndexBasis
} from './jsondomhelper/JsonDomStyledElements'
import CmsViewContainer from '../containers/CmsViewContainer'
import {installColumnResize} from './jsondomhelper/columnResize'
import {SimpleSwitch} from '../../../client/components/ui/impl/material'

// Set by the richtext toolbar (core/wysiwyg) while e.g. a native color picker is open.
// The editable element loses focus/hover then, but the toolbar must stay open.
const isRichTextBarHold = () => typeof window !== 'undefined' && !!window.__lunucRichTextBarHold

// hide the native browser focus ring (blue outline) on inline editable elements,
// the editor highlighter already marks the element being edited
if (typeof document !== 'undefined' && !document.getElementById('lunuc-inline-edit-style')) {
    const styleEl = document.createElement('style')
    styleEl.id = 'lunuc-inline-edit-style'
    styleEl.textContent = '[data-lunuc-editable]:focus,[data-lunuc-editable]:focus-visible{outline:none !important}'
    document.head.appendChild(styleEl)
}

// full toolbar (instead of only the "+") is shown
const isFullRichTextBar = (state) => !!(state.richTextHasSelection || state.richTextBarOpened ||
    state.richTextBarHover || isRichTextBarHold())

/**
 * Bottom edge of fixed / sticky chrome at the top of the viewport (e.g. an admin
 * header). The rich text bar must not be placed underneath it.
 * The editor's own overlays (portaled to body, marked with data-helper-uid) are ignored.
 */
const getViewportTopInset = (x) => {
    if (typeof document === 'undefined' || !document.elementsFromPoint) {
        return 0
    }
    const maxInset = window.innerHeight * 0.4
    let inset = 0
    const px = Math.min(Math.max(x || 0, 1), window.innerWidth - 1)
    for (const el of document.elementsFromPoint(px, 1)) {
        if (el === document.body || el === document.documentElement) {
            break
        }
        if (el.closest('[data-helper-uid],[data-richtext-toolbar]')) {
            continue
        }
        let cur = el
        while (cur && cur !== document.body) {
            const pos = window.getComputedStyle(cur).position
            if (pos === 'fixed' || pos === 'sticky') {
                const r = cur.getBoundingClientRect()
                if (r.top <= 1 && r.bottom > inset && r.bottom < maxInset) {
                    inset = r.bottom
                }
                break
            }
            cur = cur.parentElement
        }
    }
    return inset
}

const CONVERTABLE_ELEMENTS = ['image','layout-1-2','layout-1-3','layout-1-4','layout-1-6','headline','p','richText','link']
// a function: the translations are registered after this module is loaded
const deleteDialogActions = () => [
    {
        key: 'cancel',
        label: _t('core.cancel'),
        type: 'secondary'
    },
    {
        key: 'delete',
        label: _t('core.delete'),
        type: 'primary'
    }]


document.addEventListener('keydown', (e) => {
    if (e.key === 'Alt') {
        JsonDomHelper.altKeyDown = true
        JsonDomHelper.disabledSelect = []
        document.querySelectorAll('select').forEach(el => {
            if (!el.disabled) {
                el.disabled = true
                JsonDomHelper.disabledSelect.push(el)
            }
        })
    } else if (e.key === 'Escape' && !e.defaultPrevented && !JsonDomHelper.disableEvents && !isEditableTarget(e.target) &&
        // an open dialog, menu or popover handles Esc itself
        !document.querySelector('.MuiModal-root:not(.MuiModal-hidden),dialog[open],[aria-modal="true"]')) {
        // Esc deselects everything: the highlighted element and the selection (shift click)
        const hovered = JsonDomHelper.hoveredHelper
        if (hovered) {
            hovered.stopWatchPointerLeave()
            hovered.setState({hovered: false, toolbarHovered: false})
        }
        (hovered || JsonDomHelper.selected[0])?.deselectSelected()
    }
})
const altKeyReleased = () => {
    JsonDomHelper.altKeyDown = false
    if(JsonDomHelper.disabledSelect) {
        JsonDomHelper.disabledSelect.forEach(el => {
            el.disabled = false
        })
    }
}
document.addEventListener('keyup', (e) => {
    if (e.key === 'Alt') {
        altKeyReleased()
    }
})

document.addEventListener('scroll', highlighterScrollHandler, {capture: true, passive: true})


// slug of the component that is referenced by a Cms element ({t:'Cms', p:{component:[{slug}]}} or {p:{slug}})

let helperUidCounter = 0

/*
 * Copies the json of element(s) to the clipboard and tells the user whether it worked.
 * navigator.clipboard only exists in a secure context (https / localhost) and its promise can be rejected
 * (e.g. document not focused) -> fallback with execCommand('copy'), error notification if both fail
 */
const copyElementsToClipboard = async (json, length) => {
    const text = JSON.stringify(json, null, 2)
    const notify = (message, error) => _app_.dispatcher.addNotification({
        horizontal: 'right',
        autoHideDuration: error ? 6000 : 2200,
        closeButton: !!error,
        message
    })
    const fallbackCopy = () => {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        try {
            return document.execCommand('copy')
        } finally {
            document.body.removeChild(textarea)
        }
    }
    let error
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text)
        } else if (!fallbackCopy()) {
            throw new Error('execCommand copy failed')
        }
    } catch (e) {
        try {
            if (!fallbackCopy()) {
                error = e
            }
        } catch (e2) {
            error = e
        }
    }
    if (error) {
        console.warn('copy to clipboard failed', error)
        notify(_t('JsonDomHelper.element.copy.to.clipboard.failed', {message: error.message || String(error)}), true)
    } else {
        notify(_t('JsonDomHelper.element.copied.to.clipboard', {length}))
    }
}

/*
 * Own undo / redo for inline (contentEditable) text.
 * Every input writes the text into the template and re-renders the element, which destroys the
 * native undo history of the browser - so Cmd/Ctrl+Z did nothing while typing.
 * Snapshots are taken per typing burst (pause > INLINE_UNDO_PAUSE ms), caret positions are kept as
 * text offsets, so they survive the re-render.
 */
// translation option of an inline edited field ($inlineEditor.options.<field> with tr and trKey)
const getInlineTrOption = (subJson, field) => {
    const opt = subJson && subJson.$inlineEditor && subJson.$inlineEditor.options && subJson.$inlineEditor.options[field]
    return opt && opt.tr && opt.trKey && !opt.trGlobal ? opt : null
}

// translated text is stored in the data resolver under tr.<lang>.<trKey>, the template only keeps this placeholder
const getTrPlaceholder = ({trKey, trContext}) => `$\{_t('${trKey}'${trContext ? ',' + trContext : ''})\}`

const writeTranslation = (onDataResolverPropertyChange, trKey, value, instantSave) => {
    onDataResolverPropertyChange({
        value: Util.escapeForJson(Util.escapeForJson(value)),
        path: 'tr.' + _app_.lang + '.' + trKey,
        instantSave
    })
}

const INLINE_UNDO_PAUSE = 800
const INLINE_UNDO_LIMIT = 100

const getCaretTextOffset = (el) => {
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.focusNode)) {
        return null
    }
    const range = document.createRange()
    range.selectNodeContents(el)
    range.setEnd(sel.focusNode, sel.focusOffset)
    return range.toString().length
}

const setCaretTextOffset = (el, offset) => {
    const sel = window.getSelection()
    if (!sel) {
        return
    }
    const range = document.createRange()
    if (offset !== null && offset !== undefined) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let remaining = offset, node
        while ((node = walker.nextNode())) {
            if (remaining <= node.length) {
                range.setStart(node, remaining)
                range.collapse(true)
                sel.removeAllRanges()
                sel.addRange(range)
                return
            }
            remaining -= node.length
        }
    }
    // unknown or out of range: caret at the end
    range.selectNodeContents(el)
    range.collapse(false)
    sel.removeAllRanges()
    sel.addRange(range)
}

// "noFooter" -> "No footer", "main-class" -> "Main class"
const humanizeKey = key => {
    if (!key || key.constructor !== String) return key
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim().toLowerCase()
    return words.charAt(0).toUpperCase() + words.slice(1)
}

// technical properties of a Cms element, set by the editor: not shown at the top
const CMS_TECHNICAL_PROPS = ['p_id', 'p_className', 'p_data-element-key', 'p_forceEditMode', 'p_slug']

/**
 * Settings dialog of a Cms element: what is edited most comes first.
 * Tab "CMS-Komponente": the picker, then the settings of the component (props, incl. the options defined in the
 * template), technical properties (id, data-element-key ...) go to "Erweitert".
 * An old element with only p.slug shows its component in the picker (saved as p.component, which wins over slug).
 */
const arrangeCmsOptions = (options, subJson, primaryTab = 'elements.cmsComponent') => {
    const p = subJson.p || {}
    const picker = options.p_component
    if (picker && (!picker.value || picker.value.length === 0) && p.slug && p.slug.constructor === String &&
        p.slug.indexOf('${') < 0) {
        picker.value = [{slug: p.slug}]
    }
    const first = {}, rest = {}
    Object.keys(options).forEach(key => {
        const field = options[key]
        if (!field || field.constructor !== Object) {
            rest[key] = field
            return
        }
        if (!field.tab && !field.invisible) {
            if (key.startsWith('p_props_')) {
                options[key] = {...field, tab: primaryTab}
            } else if (CMS_TECHNICAL_PROPS.indexOf(key) >= 0 || key.startsWith('p_')) {
                options[key] = {...field, tab: EXTENDED_TAB}
            }
        }
        if (key === 'p_slug') {
            // deprecated, replaced by the picker
            options[key] = {...options[key], tab: EXTENDED_TAB}
        }
        if (options[key].tab === primaryTab) {
            first[key] = options[key]
        } else {
            rest[key] = options[key]
        }
    })
    // picker first, then the component settings in the order of the template
    const ordered = {}
    if (first.p_component) {
        ordered.p_component = first.p_component
    }
    Object.keys(first).forEach(key => {
        if (key !== 'p_component') ordered[key] = first[key]
    })
    // the other tabs in the usual order (the dialog creates the tabs in the order of their first field)
    const restKeys = Object.keys(rest)
    restKeys.map((key, i) => ({key, i, rank: rest[key] && rest[key].constructor === Object ? tabRank(rest[key]) : 99}))
        .sort((a, b) => (a.rank - b.rank) || (a.i - b.i))
        .forEach(({key}) => {
            ordered[key] = rest[key]
        })
    return ordered
}

class JsonDomHelper extends React.Component {
    // the editor chrome (highlighter, toolbar) is rendered into a portal on body; _key alone is not unique
    // there (e.g. a CmsEditor field in a dialog has the same keys as the page), so it is linked by this id
    helperUid = 'jdh' + (++helperUidCounter)

    static disableEvents = false
    static altKeyDown = false
    static mutationObserver = false
    static observedLayout = null
    static selected = []
    static instances = {}
    // set by «select parent»: the elements inside it do not take over the highlight until it is left
    static hoverLock = null

    state = {
        hovered: false,
        richTextBarFocused: false,
        // rich text toolbar: shown in full only with selected text or after a click on the "+"
        richTextHasSelection: false,
        richTextBarOpened: false,
        top: 0,
        left: 0,
        height: 0,
        width: 0,
        marginBottom:0,
        toolbarHovered: false,
        dragging: false,
        toolbarMenuOpen: false,
        addChildDialog: null,
        deleteConfirmDialog: false,
        copyOptionsDialog: false,
        deleteSelectionConfirmDialog: false
    }

    constructor(props) {
        super(props)
    }

    componentDidMount() {
        registerJsonDomHelper(this)
        // styles of the inline editor (outlines of rows / cols ...), in the document while a helper is mounted
        acquireEditorStyle()
        installColumnResize(JsonDomHelper)
        // the editor chrome is portaled to body - remember whether this element lives inside a dialog
        // (e.g. the cms editor field of a GenericForm), so the overlay is not hidden by its own dialog
        try {
            const node = ReactDOM.findDOMNode(this)
            this.inDialog = !!(node && node.closest && node.closest('.MuiDialog-root'))
        } catch (e) {
            this.inDialog = false
        }
        JsonDomHelper.instances[this.props._key] = this
        if (!JsonDomHelper.mutationObserver) {
            JsonDomHelper.mutationObserver = new MutationObserver(scheduleHighlighterUpdate)
        }
        // observe only once - every helper used to call observe() again on mount
        const layout = document.querySelector('[data-layout-content]')
        if (layout && JsonDomHelper.observedLayout !== layout) {
            JsonDomHelper.mutationObserver.disconnect()
            JsonDomHelper.mutationObserver.observe(layout, {
                attributes: false,
                childList: true,
                characterData: true,
                subtree: true
            })
            JsonDomHelper.observedLayout = layout
        }
    }

    componentDidUpdate(prevProps, prevState) {
        // only one element is highlighted at a time: a highlight that did not get its mouseout (e.g. the element
        // was re-rendered or moved under the pointer) is switched off when another element is highlighted
        if (this.state.hovered && !(prevState && prevState.hovered)) {
            const previous = JsonDomHelper.hoveredHelper
            JsonDomHelper.hoveredHelper = this
            if (previous && previous !== this && previous.state.hovered &&
                !previous.state.dragging && !previous.state.toolbarMenuOpen && !previous._marginResize) {
                clearTimeout(previous.helperTimeoutOut)
                previous.stopWatchPointerLeave()
                previous.setState({hovered: false, toolbarHovered: false, dividerHovered: false})
            }
        } else if (!this.state.hovered && prevState && prevState.hovered && JsonDomHelper.hoveredHelper === this) {
            JsonDomHelper.hoveredHelper = null
        }
        if (!this.state.hovered && JsonDomHelper.hoverLock === this) {
            JsonDomHelper.hoverLock = null
        }
        // The full rich text bar was just mounted (selection made, "+" clicked, ...).
        // Until now only the "+" existed, so the position was clamped with default
        // dimensions - measure again with the real bar.
        if (this.state.richTextBarFocused && isFullRichTextBar(this.state) &&
            !(prevState && prevState.richTextBarFocused && isFullRichTextBar(prevState))) {
            this.updateRichTextBarPosition(false)
        }
        // directly editable text: the re-render replaced the text node and the browser put the caret at the
        // start - restore it before the next key is handled (a requestAnimationFrame was too late for fast typing)
        if (this._pendingCaret) {
            const {el, offset} = this._pendingCaret
            this._pendingCaret = null
            if (document.activeElement === el && getCaretTextOffset(el) !== offset) {
                setCaretTextOffset(el, offset)
            }
        } else if (this._lastCaret && document.activeElement === this._lastCaret.el) {
            // a later re-render (e.g. the saved translation comes back as resolvedData) replaced the text node:
            // the browser puts the caret to the start - put it back where the user was typing
            const {el, offset} = this._lastCaret
            if (offset > 0 && getCaretTextOffset(el) === 0) {
                setCaretTextOffset(el, offset)
            }
        }
        // keys are index based - on reorder react reuses the instance and
        // only swaps the key, so the registry has to follow
        if (prevProps._key !== this.props._key) {
            if (JsonDomHelper.instances[prevProps._key] === this) {
                delete JsonDomHelper.instances[prevProps._key]
            }
            JsonDomHelper.instances[this.props._key] = this
        }

        // Once the element goes inactive its contentEditable prop is dropped,
        // so a blur may never reach react and richTextBarFocused would stay
        // true forever - clear it here instead of relying on onBlur alone.
        if (this.state.richTextBarFocused && !this.isElementActive() && !this.state.inlineFocused && !isRichTextBarHold()) {
            this.stopWatchSelectionChange()
            this.stopWatchScroll()
            this.setState({richTextBarFocused: false, richTextBarFloating: false})
        }

        // An element without highlight (e.g. the layout) has no mouseover/mouseout of its own.
        // Once its toolbar is shown, nothing would ever hide it again if the pointer leaves
        // the toolbar without a mouseout (window left, page re-rendered underneath).
        if (this.props._options && this.props._options.highlight === false) {
            if (this.isElementActive() && !this.state.toolbarMenuOpen) {
                this.watchToolbarLeave()
            } else {
                this.stopWatchToolbarLeave()
            }
        }
    }

    watchToolbarLeave() {
        if (this._toolbarWatch) {
            return
        }
        const reset = () => {
            this.stopWatchToolbarLeave()
            if (!this.state.toolbarMenuOpen) {
                this.setState({hovered: false, toolbarHovered: false})
            }
        }
        this._toolbarWatch = (e) => {
            const key = this.props._key
            const target = e.target
            if (target && target.closest && key &&
                (target.closest('[data-toolbar="' + key + '"]') || target.closest('[data-picker="' + key + '"]'))) {
                return
            }
            reset()
        }
        // pointer left the window
        this._toolbarWindowLeave = (e) => {
            if (!e.relatedTarget) {
                reset()
            }
        }
        document.addEventListener('mousemove', this._toolbarWatch, {passive: true})
        document.addEventListener('mouseout', this._toolbarWindowLeave)
    }

    stopWatchToolbarLeave() {
        if (this._toolbarWatch) {
            document.removeEventListener('mousemove', this._toolbarWatch)
            document.removeEventListener('mouseout', this._toolbarWindowLeave)
            this._toolbarWatch = null
            this._toolbarWindowLeave = null
        }
    }

    /**
     * Recalculate the highlight after the template changed. The stored rect is
     * stale once the element was re-rendered somewhere else. Since instances are
     * registered by key, the highlight can be handed over to whichever instance
     * now sits at the given position.
     */
    refreshHighlightAt(key) {
        requestAnimationFrame(() => {
            const target = JsonDomHelper.instances[key] || this
            const node = ReactDOM.findDOMNode(target)
            if (!node) {
                return
            }
            if (target !== this) {
                this.setState({hovered: false, toolbarHovered: false})
            }
            target.setState(getHighlightState(node), () => {
                highlighterHandler(node)
            })

            // The hover was set programmatically. The pointer may never have been
            // inside this node, in which case no mouseout will ever fire and the
            // highlight would stay forever - watch for the pointer leaving instead.
            target.watchPointerLeave()
        })
    }

    watchPointerLeave() {
        this.stopWatchPointerLeave()
        this._pointerWatch = (e) => {
            const node = ReactDOM.findDOMNode(this)
            if (node && node.contains(e.target)) {
                return
            }
            // the margin divider below the element lies outside of it (it covers the space below)
            if (this._marginResize || this.state.dividerHovered ||
                checkIfElementOrParentHasDataKey(e.target, ['data-toolbar', 'data-picker', 'data-margin-divider'])) {
                return
            }
            this.stopWatchPointerLeave()
            this.setState({hovered: false, toolbarHovered: false})
        }
        document.addEventListener('mousemove', this._pointerWatch, {passive: true})
    }

    stopWatchPointerLeave() {
        if (this._pointerWatch) {
            document.removeEventListener('mousemove', this._pointerWatch)
            this._pointerWatch = null
        }
    }

    /**
     * Positions the rich text toolbar right above the current caret / selection
     * instead of pinning it to the top edge of the whole element.
     *
     * Both getBoundingClientRect() and this.state.top/left (written by
     * getHighlightPosition, see jsonDomUtil) are viewport-relative, since the
     * StyledHighlighter parent uses position: fixed. So no scroll offset must
     * be added here - richTextBarTop/Left stay in the same coordinate space
     * and are turned into a relative offset only at render time.
     */
    /**
     * Determines the rect of the current caret line.
     *
     * A plain collapsed range is not enough here for two reasons:
     *
     * 1. focusNode is not always a text node. After onInput triggers
     *    _onTemplateChange the subtree is re-rendered and the browser
     *    normalises the selection onto the contentEditable container itself
     *    (focusNode = element, focusOffset = 0). Measuring that yields a rect
     *    at the very TOP of the element instead of at the caret, which is why
     *    the bar jumped to the top of the viewport and moved erratically on
     *    scroll (sometimes caret, sometimes element start).
     * 2. Collapsed ranges frequently report no client rects at all, so the
     *    range is expanded by a single character to get a reliable line box.
     */
    getCaretRect(node, selection) {
        let target = selection.focusNode
        let offset = selection.focusOffset

        if (!target) {
            return null
        }

        // resolve an element+offset position down to the node it points at
        if (target.nodeType === Node.ELEMENT_NODE) {
            const children = target.childNodes
            const child = children[offset] || children[offset - 1] || children[children.length - 1]
            if (child) {
                if (child.nodeType === Node.TEXT_NODE) {
                    offset = children[offset] ? 0 : child.length
                    target = child
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    const elRect = child.getBoundingClientRect()
                    if (elRect && (elRect.width || elRect.height)) {
                        return elRect
                    }
                }
            }
        }

        if (target.nodeType === Node.TEXT_NODE) {
            const len = target.length
            const pos = Math.min(Math.max(offset, 0), len)
            try {
                const range = document.createRange()
                if (len === 0) {
                    range.setStart(target, 0)
                    range.setEnd(target, 0)
                } else if (pos < len) {
                    // expand forward one character
                    range.setStart(target, pos)
                    range.setEnd(target, pos + 1)
                } else {
                    // caret at the very end - expand backwards instead
                    range.setStart(target, pos - 1)
                    range.setEnd(target, pos)
                }
                const rects = range.getClientRects()
                if (rects.length > 0) {
                    return rects[0]
                }
                const rangeRect = range.getBoundingClientRect()
                if (rangeRect && (rangeRect.width || rangeRect.height)) {
                    return rangeRect
                }
            } catch (e) {
                // fall through to the parent element below
            }

            const parentEl = target.parentElement
            if (parentEl && node.contains(parentEl)) {
                const parentRect = parentEl.getBoundingClientRect()
                if (parentRect && (parentRect.width || parentRect.height)) {
                    return parentRect
                }
            }
        }

        return null
    }

    updateRichTextBarPosition = (allowMarker = true) => {
        if (this._richTextBarRaf) {
            return
        }
        this._richTextBarRaf = requestAnimationFrame(() => {
            this._richTextBarRaf = null

            const node = ReactDOM.findDOMNode(this)
            const selection = window.getSelection()
            if (!node || !selection || selection.rangeCount === 0 || !selection.focusNode || !node.contains(selection.focusNode)) {
                return
            }

            let rect = this.getCaretRect(node, selection)

            // Nothing measurable (truly empty line): insert a zero width
            // marker to get a real rect, then restore the caret.
            //
            // Skipped while scrolling: mutating the DOM and re-applying the
            // selection can make the browser scroll to it, which fights the
            // user's own scrolling.
            if (!rect && allowMarker) {
                const range = selection.getRangeAt(0).cloneRange()
                const marker = document.createElement('span')
                marker.textContent = '\u200b'
                range.insertNode(marker)
                rect = marker.getBoundingClientRect()
                const parent = marker.parentNode
                if (parent) {
                    parent.removeChild(marker)
                    parent.normalize()
                }
                selection.removeAllRanges()
                selection.addRange(range)
            }

            const nodeRect = node.getBoundingClientRect()

            // Keep the previous position rather than jumping somewhere wrong
            // when a measurement fails - this is what made the bar hop around
            // while scrolling. The last caret rect is stored RELATIVE to the
            // element: a stored DOMRect holds viewport coordinates, which are
            // stale as soon as the page has scrolled.
            if (!rect && this._lastCaretRect) {
                const last = this._lastCaretRect
                rect = {
                    top: nodeRect.top + last.top,
                    left: nodeRect.left + last.left,
                    height: last.height,
                    bottom: nodeRect.top + last.top + last.height
                }
            } else if (rect) {
                this._lastCaretRect = {
                    top: rect.top - nodeRect.top,
                    left: rect.left - nodeRect.left,
                    height: rect.height || 0
                }
            }
            if (!rect) {
                return
            }

            // the "+" must stay inside the page area: further left it is covered by the editor sidebar
            const layout = node.closest && node.closest('[data-layout-content]')
            const minLeft = (layout ? Math.max(0, layout.getBoundingClientRect().left) : 0) + 4
            this.setState({
                ...this.clampRichTextBarPosition(rect, !allowMarker),
                richTextCaretTop: rect.top + (rect.height || 0) / 2,
                // left of the drag handle (which sits about 8-24px left of the element)
                richTextPlusLeft: Math.max(minLeft, nodeRect.left - 54)
            })
        })
    }

    /**
     * Keeps the bar inside the viewport.
     *
     * top refers to the caret line; the bar is drawn above it via
     * translateY(-100%), so its visible upper edge is top - barHeight.
     * Clamping in BOTH directions matters: once the caret is scrolled past
     * the top edge rect.top goes negative, and without a lower bound the bar
     * simply leaves the screen.
     *
     * Deliberately no flipping to the other side of the line - switching
     * sides makes the bar jump downwards at the threshold while the user is
     * scrolling upwards, which reads as the bar moving the wrong way.
     * Sticking to the edge keeps the movement monotonic.
     */
    clampRichTextBarPosition(rect, scrolling = false) {
        const bar = this._richTextBarNode
        const barHeight = (bar && bar.offsetHeight) || 48
        const barWidth = (bar && bar.offsetWidth) || 320
        const margin = 8
        const gap = 6

        // fixed header etc. - measured only outside of scrolling (it does not
        // move while scrolling and elementsFromPoint is not free)
        if (!scrolling || this._richTextTopInset === undefined) {
            this._richTextTopInset = getViewportTopInset(rect.left)
        }
        const topInset = this._richTextTopInset || 0

        const minTop = topInset + barHeight + margin
        const maxTop = window.innerHeight - margin
        const lineHeight = rect.height || 0
        const lineBottom = rect.bottom !== undefined ? rect.bottom : rect.top + lineHeight

        // Not enough room above the line: put the bar below it instead of
        // covering the selected text. The side is switched only on caret /
        // selection changes, never while scrolling - flipping during scroll
        // made the bar jump against the scroll direction. A hysteresis keeps
        // it from toggling at the threshold.
        if (!scrolling) {
            const roomAbove = rect.top >= minTop
            const roomBelow = lineBottom + gap + barHeight <= maxTop
            if (this._richTextBarBelow) {
                if (rect.top >= minTop + 24 || !roomBelow) {
                    this._richTextBarBelow = false
                }
            } else if (!roomAbove && roomBelow) {
                this._richTextBarBelow = true
            }
        }

        // top is the bar's lower edge (it is drawn with translateY(-100%))
        let top = this._richTextBarBelow ? lineBottom + gap + barHeight : rect.top
        if (top < minTop) {
            top = minTop
        }
        if (top > maxTop) {
            top = maxTop
        }

        let left = rect.left
        if (left + barWidth > window.innerWidth - margin) {
            left = window.innerWidth - barWidth - margin
        }
        if (left < margin) {
            left = margin
        }

        return {
            richTextBarFloating: true,
            richTextBarTop: top,
            richTextBarLeft: left
        }
    }

    /**
     * Ref of the rich text bar. Its content (core/wysiwyg) is rendered
     * asynchronously, so the size changes after mount - re-position whenever
     * it does, otherwise the clamping is based on wrong dimensions until the
     * next scroll.
     */
    setRichTextBarNode = (el) => {
        if (this._richTextBarNode === el) {
            return
        }
        if (this._richTextBarResizeObserver) {
            this._richTextBarResizeObserver.disconnect()
            this._richTextBarResizeObserver = null
        }
        this._richTextBarNode = el
        if (el && typeof ResizeObserver !== 'undefined') {
            // deferred to the next frame (one per frame): changing layout inside the observer callback
            // causes "ResizeObserver loop completed with undelivered notifications"
            let rafId = 0
            this._richTextBarResizeObserver = new ResizeObserver(() => {
                if (rafId) return
                rafId = requestAnimationFrame(() => {
                    rafId = 0
                    if (this.state.richTextBarFocused) {
                        this.updateRichTextBarPosition(false)
                    }
                })
            })
            this._richTextBarResizeObserver.observe(el)
        }
    }

    updateRichTextSelectionState() {
        const node = ReactDOM.findDOMNode(this)
        const sel = window.getSelection()
        const hasSelection = !!(node && sel && sel.rangeCount > 0 && !sel.isCollapsed &&
            node.contains(sel.anchorNode) && node.contains(sel.focusNode))
        if (hasSelection !== this.state.richTextHasSelection) {
            this.setState({richTextHasSelection: hasSelection})
        }
    }

    watchSelectionChange() {
        this.stopWatchSelectionChange()
        this._selectionChangeHandler = () => {
            this.updateRichTextSelectionState()
            this.updateRichTextBarPosition()
        }
        document.addEventListener('selectionchange', this._selectionChangeHandler)
        // the toolbar was kept open by window.__lunucRichTextBarHold - re-evaluate once released
        this._richTextBarReleaseHandler = () => this.forceUpdate()
        window.addEventListener('lunucrichtextbarrelease', this._richTextBarReleaseHandler)
    }

    stopWatchSelectionChange() {
        if (this._selectionChangeHandler) {
            document.removeEventListener('selectionchange', this._selectionChangeHandler)
            this._selectionChangeHandler = null
        }
        if (this._richTextBarReleaseHandler) {
            window.removeEventListener('lunucrichtextbarrelease', this._richTextBarReleaseHandler)
            this._richTextBarReleaseHandler = null
        }
    }

    /**
     * Re-measures the caret while scrolling.
     *
     * getBoundingClientRect() always returns current viewport coordinates,
     * so simply re-reading it is enough to keep the bar glued to the caret -
     * no scroll offset arithmetic needed.
     *
     * Deliberately does NOT touch state.top/left/height/width: those belong
     * to the highlighter, which is kept in sync by the global
     * highlighterScrollHandler. Updating them here as well made the bar move
     * by roughly twice the scroll distance, because the container was
     * shifted by the scroll AND the offset derived from state.top changed
     * on top of it.
     */
    updateHighlightPosition = () => {
        if (this.state.richTextBarFocused) {
            this.updateRichTextBarPosition(false)
        }
    }

    /**
     * Collects the actually scrollable ancestors of the node (plus window).
     * Listening on those directly instead of a global capturing document
     * listener keeps this independent of the shared highlighterScrollHandler
     * and avoids reacting to scrolling that cannot affect this element.
     */
    getScrollParents(node) {
        const parents = []
        let el = node && node.parentElement
        while (el && el !== document.body && el !== document.documentElement) {
            const style = window.getComputedStyle(el)
            if (/(auto|scroll|overlay)/.test(style.overflow + style.overflowY + style.overflowX)) {
                parents.push(el)
            }
            el = el.parentElement
        }
        parents.push(window)
        return parents
    }

    watchScroll() {
        if (this._scrollTargets) {
            return
        }
        const node = ReactDOM.findDOMNode(this)
        if (!node) {
            return
        }
        this._scrollHandler = () => this.updateHighlightPosition()
        this._scrollTargets = this.getScrollParents(node)
        this._scrollTargets.forEach(target => {
            target.addEventListener('scroll', this._scrollHandler, {passive: true})
        })
        window.addEventListener('resize', this._scrollHandler, {passive: true})

        // the text moves without any scroll / selectionchange event when the
        // element (or content above it) changes size, e.g. images loading or a
        // re-render - re-measure then as well
        if (typeof ResizeObserver !== 'undefined') {
            const layout = node.closest && node.closest('[data-layout-content]')
            // deferred to the next frame (one per frame) to avoid ResizeObserver loop errors
            let rafId = 0
            const scrollHandler = this._scrollHandler
            this._elementResizeObserver = new ResizeObserver(() => {
                if (rafId) return
                rafId = requestAnimationFrame(() => {
                    rafId = 0
                    if (this._scrollHandler === scrollHandler) scrollHandler()
                })
            })
            this._elementResizeObserver.observe(node)
            if (layout && layout !== node) {
                this._elementResizeObserver.observe(layout)
            }
        }
    }

    stopWatchScroll() {
        if (this._scrollTargets) {
            this._scrollTargets.forEach(target => {
                target.removeEventListener('scroll', this._scrollHandler)
            })
            window.removeEventListener('resize', this._scrollHandler)
            if (this._elementResizeObserver) {
                this._elementResizeObserver.disconnect()
                this._elementResizeObserver = null
            }
            this._scrollTargets = null
            this._scrollHandler = null
        }
    }

    componentWillUnmount() {
        unregisterJsonDomHelper(this)
        releaseEditorStyle()
        if (JsonDomHelper.hoveredHelper === this) {
            JsonDomHelper.hoveredHelper = null
        }
        if (JsonDomHelper.hoverLock === this) {
            JsonDomHelper.hoverLock = null
        }
        this.stopMarginResize()
        this.stopWatchToolbarLeave()
        clearTimeout(this.helperTimeoutIn)
        clearTimeout(this.helperTimeoutOut)
        clearTimeout(this.toolbarTimeoutOut)
        this.stopWatchPointerLeave()
        this.stopWatchSelectionChange()
        this.stopWatchScroll()
        if (this._richTextBarRaf) {
            cancelAnimationFrame(this._richTextBarRaf)
            this._richTextBarRaf = null
        }
        this.setRichTextBarNode(null)

        // an unmounted instance must not stay in the selection, otherwise
        // deselectSelected() calls forceUpdate() on a dead component
        const selectedIndex = JsonDomHelper.selected.indexOf(this)
        if (selectedIndex >= 0) {
            JsonDomHelper.selected.splice(selectedIndex, 1)
        }

        // on reorder a new instance with the same key can mount before this
        // one unmounts - only remove the entry when it still points to us
        if (JsonDomHelper.instances[this.props._key] === this) {
            delete JsonDomHelper.instances[this.props._key]
        }
    }

    shouldComponentUpdate(props, state) {
        if (JsonDomDraggable.element && JsonDomDraggable.element !== this) {
            return false
        }
        return props.dangerouslySetInnerHTML !== this.props.dangerouslySetInnerHTML ||
            props._json !== this.props._json ||
            props.children !== this.props.children ||
            state.hovered !== this.state.hovered ||
            state.inlineFocused !== this.state.inlineFocused ||
            state.richTextBarHover !== this.state.richTextBarHover ||
            state.richTextBarFocused !== this.state.richTextBarFocused ||
            state.richTextHasSelection !== this.state.richTextHasSelection ||
            state.richTextBarOpened !== this.state.richTextBarOpened ||
            state.richTextCaretTop !== this.state.richTextCaretTop ||
            state.richTextPlusLeft !== this.state.richTextPlusLeft ||
            state.richTextBarFloating !== this.state.richTextBarFloating ||
            state.richTextBarTop !== this.state.richTextBarTop ||
            state.richTextBarLeft !== this.state.richTextBarLeft ||
            state.addChildDialog !== this.state.addChildDialog ||
            state.deleteConfirmDialog !== this.state.deleteConfirmDialog ||
            state.copyOptionsDialog !== this.state.copyOptionsDialog ||
            state.deleteSelectionConfirmDialog !== this.state.deleteSelectionConfirmDialog ||
            state.deleteSourceConfirmDialog !== this.state.deleteSourceConfirmDialog ||
            state.dragging !== this.state.dragging ||
            state.top !== this.state.top ||
            state.left !== this.state.left ||
            state.originTop !== this.state.originTop ||
            state.originLeft !== this.state.originLeft ||
            state.fixedAnchor !== this.state.fixedAnchor ||
            state.height !== this.state.height ||
            state.width !== this.state.width ||
            state.marginBottom !== this.state.marginBottom ||
            state.marginBottomNew !== this.state.marginBottomNew ||
            state.toolbarHovered !== this.state.toolbarHovered ||
            state.mouseX !== this.state.mouseX ||
            props.className !== this.props.className ||
            Util.shallowCompare(props.props, this.props.props, {compareArray:true})
    }

    helperTimeoutOut = null
    helperTimeoutIn = null
    toolbarTimeoutOut = null

    onHelperMouseOver(e) {
        if (JsonDomHelper.disableEvents || JsonDomHelper.altKeyDown)
            return

        const lock = JsonDomHelper.hoverLock
        if (lock && lock !== this && ReactDOM.findDOMNode(lock)?.contains(ReactDOM.findDOMNode(this))) {
            // the event bubbles on to the locked parent, which stays highlighted
            return
        }

        // regular hover handling takes over again
        this.stopWatchPointerLeave()

        e.stopPropagation()
        const {hovered, dragging} = this.state
        // take this node instead of e.target becuase it might be a child of it
        const node = ReactDOM.findDOMNode(this)
        if (dragging) {
            return
        }
        clearTimeout(this.helperTimeoutOut)
        clearTimeout(this.helperTimeoutIn)

        if (!hovered && node) {
            const stat = getHighlightState(node)
            if (this.props._tagName === 'Cms') {
                stat.visibleRect = getVisibleRect(node)
            }
            this.helperTimeoutIn = setTimeout(() => {
                this.setState(stat,()=>{
                    highlighterHandler(node)
                })
            }, 80)
        }

    }

    onHelperMouseOut(e) {
        const {hovered, dragging} = this.state
        if (hovered || dragging) {
            e.stopPropagation()
        }
        if (JsonDomHelper.altKeyDown) {
            setTimeout(() => {
                this.onHelperMouseOut(e)
            }, 80)
            return
        }

        if (dragging) {
            return
        }
        if (hovered) {
            this.helperTimeoutOut = setTimeout(() => {
                if(!this.state.dividerHovered) {
                    this.setState({hovered: false})
                }
            }, 125)
        } else {
            clearTimeout(this.helperTimeoutIn)
        }
    }


    onToolbarMouseOver(e) {
        if (JsonDomHelper.disableEvents)
            return

        // a pending hide from a previous mouseout would fire after this
        // and switch the toolbar off while the pointer is still on it
        clearTimeout(this.toolbarTimeoutOut)

        e.stopPropagation()

        const {toolbarMenuOpen} = this.state

        if (!toolbarMenuOpen) {
            this.setState({toolbarHovered: true})
        }
    }

    onToolbarMouseOut(e) {
        e.stopPropagation()
        if (!this.state.toolbarMenuOpen) {
            if(!checkIfElementOrParentHasDataKey(e.toElement || e.relatedTarget,['data-toolbar', 'data-picker'])) {
                clearTimeout(this.toolbarTimeoutOut)
                this.toolbarTimeoutOut = setTimeout(() => {
                    this.setState({toolbarHovered: false})
                }, 100)
            }else{
                e.preventDefault()
                e.stopPropagation()
            }
        }
    }

    onDragStart(e) {

        e.stopPropagation()

        const domNode = ReactDOM.findDOMNode(this)

        const rect = domNode.getBoundingClientRect();
        const viewW = window.innerWidth;
        const viewH = window.innerHeight;

        // 1. Calculate Dynamic Scale
        // We want the ghost to be no larger than 80% of the screen width/height
        const maxW = viewW * 0.8;
        const maxH = viewH * 0.8;

        // Determine scale factor (but never scale UP, only down)
        const scaleW = Math.min(1, maxW / rect.width);
        const scaleH = Math.min(1, maxH / rect.height);
        const fitScale = Math.min(scaleW, scaleH);

        // 2. Calculate offset (pinned to mouse)
        const offsetX = (e.clientX - rect.left) * fitScale;
        const offsetY = (e.clientY - rect.top) * fitScale;

        // 3. Create and Clean the Ghost
        const ghost = domNode.cloneNode(true);

        // 4. Recursive Style Sync
        const syncStyles = (source, clone) => {
            const sourceStyles = window.getComputedStyle(source);
            for (const prop of sourceStyles) {
                clone.style[prop] = sourceStyles.getPropertyValue(prop);
            }
            for (let i = 0; i < source.children.length; i++) {
                if (clone.children[i]) syncStyles(source.children[i], clone.children[i]);
            }
        };
        syncStyles(domNode, ghost);

        // 5. Apply "Fitting" Styles
        Object.assign(ghost.style, {
            position: "absolute",
            top: "-9999px",
            left: "-9999px",
            margin: "0",
            zoom: `${fitScale}`,
            backgroundColor: "rgba(220, 240, 255, 0.7)", // Light blue tint
            border: "1px dotted #0078d7",               // Blue dotted border
            boxShadow: "0 20px 50px rgba(0, 0, 0, 0.3)", // Heavy drop shadow
            borderRadius: "8px",                        // Clean edges
            filter: "blur(0.5px)",
            boxSizing: "border-box",
            pointerEvents: "none",
            outline: "none",
            width: `${rect.width}px`, // Keep original width so scaling math is easy
            height: `${rect.height}px`
        });

        document.body.appendChild(ghost);

        // 6. Set Drag Image
        e.dataTransfer.setDragImage(ghost, offsetX, offsetY);

        // 7. Cleanup
        setTimeout(() => ghost.remove(), 0);

        if (JsonDomHelper.disableEvents) {
            return
        }
        if (!JsonDomDraggable.element) {
            JsonDomDraggable.element = this
            JsonDomDraggable.props = this.props
            this.setState({toolbarHovered: e.target.dataset.dragbar, hovered: false, dragging: true})
        }
    }

    onDragEnd(e) {
        e.stopPropagation()
        this.resetDragState()
    }

    enableEvents(){
        setTimeout(() => {
            JsonDomHelper.disableEvents = false
        }, 200)
    }

    moveElementFromTo(sourceKey, targetKey, targetIndex, _json, source) {
        const {_onTemplateChange} = this.props

        if (isTargetAbove(sourceKey, targetKey + '.' + targetIndex)) {
            //2. remove it from json
            if (removeComponent(sourceKey, _json)) {

                // 3. add it to new position
                addComponent({key: targetKey, json: _json, index: targetIndex, component: source})
                _onTemplateChange(_json, true)

            }
        } else {
            addComponent({key: targetKey, json: _json, index: targetIndex, component: source})
            removeComponent(sourceKey, _json)
            _onTemplateChange(_json, true)
        }
    }

    resetDragState() {
        onJsonDomDragEnd()
        if (JsonDomHelper.altKeyDown) {
            altKeyReleased()
        }
        this.setState({toolbarHovered: false, hovered: false, dragging: false})
    }


    getDomNode() {
        try {
            return ReactDOM.findDOMNode(this)
        } catch (e) {
            return null
        }
    }

    /*
     * Edit the element from outside of the page (structure tree): same dialog and same conditions as
     * the double click / the menu of the element (element settings, otherwise the json of the element)
     */
    editFromOutside() {
        const {_json, _key, _tagName, _dynamic, _forceInlineEditor, _cmsActions, _scope} = this.props
        const _options = this.props._options || {}
        const menu = _options.menu || {}
        if (!_json || !_key || (_dynamic && !_forceInlineEditor)) {
            return false
        }
        const subJson = getComponentByKey(_key, _json)
        if (!subJson) {
            return false
        }
        const isCms = _tagName === 'Cms'
        if (menu.edit !== false && _options.elementKey) {
            const jsonElement = getJsonDomElements(_options.elementKey)
            if (jsonElement && (isCms || jsonElement.options || jsonElement.groupOptions || (subJson.$inlineEditor && subJson.$inlineEditor.options))) {
                this.handleEditElement({jsonElement, subJson, isCms, json: _json, key: _key})
                return true
            }
        }
        if (menu.editTemplate !== false && _cmsActions && Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE)) {
            _cmsActions.editTemplate(_key, _json, _scope)
            return true
        }
        return false
    }

    /*
     * The items of the context menu for use outside of the page (structure tree).
     * Same values as in render, so the menu has the same items, rules and dialogs
     */
    getContextMenuItems() {
        const {_json, _tagName, _dynamic, _forceInlineEditor, _onDataResolverPropertyChange, onChange} = this.props
        const rest = this.props
        const _options = this.props._options
        if (!rest._key || !_json || !_options) {
            return []
        }
        if (!_options.menu) {
            _options.menu = {}
        }
        if (!_options.menuTitle) {
            _options.menuTitle = {}
        }
        const isCms = _tagName === 'Cms',
            isInLoop = rest._key.indexOf('$loop') >= 0 && !Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE),
            isSelected = JsonDomHelper.selected.indexOf(this) >= 0
        const subJson = getComponentByKey(rest._key, _json)
        const hasJsonToEdit = !!subJson
        const parsedSource = this.parseDataSource(_options.source)
        if (!parsedSource && _dynamic && !_forceInlineEditor) {
            return []
        }
        const hasRichTextBar = !!_options.richText
        const directField = hasJsonToEdit && isString(subJson.$c) ? '$c' : 'c'
        const directValue = hasJsonToEdit ? subJson[directField] : null
        const directTr = getInlineTrOption(subJson, directField)
        const isDirectlyEditable = !hasRichTextBar && !_options.contentEditable && !!rest.contentEditable &&
            hasJsonToEdit && !isInLoop && rest._key.indexOf('$loop') < 0 &&
            (directValue === undefined || directValue === null || !!directTr ||
                (isString(directValue) && directValue.indexOf('${') < 0 && directValue.indexOf('$.') < 0))
        const isContentEditable = hasRichTextBar || _options.contentEditable || isDirectlyEditable
        return this.createContextMenu({
            isCms, subJson, hasJsonToEdit, parsedSource, _onDataResolverPropertyChange, _forceInlineEditor,
            overrideEvents: {}, onChange, _options, _dynamic, rest, _json, isInLoop, isSelected, hasRichTextBar, isContentEditable
        })
    }

    /*
     * Settings of another element of the same page that has no helper of its own because it is not rendered
     * (e.g. condition not met). This helper only hosts the dialog: the dialog works with the json of the
     * element and the page data (scope, data resolver), which are the same for all helpers of the page
     */
    editKeyFromOutside(key) {
        const {_json, _dynamic, _forceInlineEditor} = this.props
        if (!_json || !key || (_dynamic && !_forceInlineEditor)) {
            return false
        }
        const subJson = getComponentByKey(key, _json)
        if (!subJson || subJson.$inlineEditor === false) {
            return false
        }
        const options = subJson.$inlineEditor && subJson.$inlineEditor.constructor === Object ? subJson.$inlineEditor : {}
        const menu = options.menu || {}
        const isCms = typeof subJson.t === 'string' && subJson.t.split('.')[0] === 'Cms'
        // Cms components of older templates have no elementKey
        const elementKey = options.elementKey || (isCms ? 'Cms' : null)
        if (menu.edit !== false && elementKey) {
            const jsonElement = getJsonDomElements(elementKey)
            if (jsonElement && (isCms || jsonElement.options || jsonElement.groupOptions || options.options)) {
                this.handleEditElement({jsonElement, subJson, isCms, json: _json, key})
                return true
            }
        }
        return false
    }

    handleTemplateEditClick(e) {
        e.stopPropagation()
        e.preventDefault()
        const {_cmsActions, _key, _json, _scope} = this.props
        _cmsActions.editTemplate(_key, _json, _scope)
        this.setState({toolbarHovered: false, hovered: false, dragging: false})

    }

    /*
     * Reads the manual of the referenced cms component and merges its "fields" into
     * $inlineEditor.options: of the Cms element (prefix '') or of a custom element created from a cms page
     * (prefix 'c_0_', options of its Cms child). Fields from the manual overwrite existing options with the
     * same key, options that are not in the manual are kept.
     */
    async updateOptionsFromManual(componentSlug, subJson, _json, prefix = '') {
        const notify = (message) => _app_.dispatcher.addNotification({
            horizontal: 'right',
            autoHideDuration: 4000,
            closeButton: false,
            message
        })
        try {
            const {found, fields} = await fetchManualFields(client, componentSlug)
            if (!found) {
                notify(_t('JsonDomHelper.update.options.from.manual.notFound', {slug: componentSlug}))
                return
            }
            if (!fields) {
                notify(_t('JsonDomHelper.update.options.from.manual.noFields', {slug: componentSlug}))
                return
            }
            const before = JSON.stringify(subJson.$inlineEditor && subJson.$inlineEditor.options)
            const {added, updated, kept} = syncOptionsFromManual(subJson, fields, {prefix, elementKey: prefix ? 'customElement' : 'Cms'})
            if (before === JSON.stringify(subJson.$inlineEditor.options)) {
                notify(_t('JsonDomHelper.update.options.from.manual.unchanged'))
                return
            }
            this.props._onTemplateChange(_json, true)
            notify(_t('JsonDomHelper.update.options.from.manual.done', {added, updated, kept: kept.length ? kept.join(', ') : '-'}))
        } catch (e) {
            console.error(e)
            notify(_t('JsonDomHelper.update.options.from.manual.error', {message: e.message}))
        }
    }

    /*
     * resizes the bottom margin of the element by dragging the divider below it. The pointer is followed on the
     * document (it may leave the divider or the element), the new value is written on mouse up.
     */
    startMarginResize(e, {subJson, _json, marginBottomStyle, _onTemplateChange}) {
        this.stopMarginResize()
        const startY = e.pageY
        const start = parseFloat(this.state.marginBottom) || 0
        const onMove = (ev) => {
            ev.preventDefault()
            let value = start + (ev.pageY - startY)
            if (isNaN(value) || value < 0) {
                value = 0
            }
            this.setState({marginBottomNew: Math.round(value) + 'px', dividerHovered: true})
        }
        const onUp = () => {
            this.stopMarginResize()
            const {marginBottomNew, marginBottom} = this.state
            if (marginBottomNew && marginBottomNew !== marginBottom) {
                const finalValue = recalculatePixelValue(marginBottomStyle, marginBottomNew, marginBottom)
                setPropertyByPath(finalValue, 'p.style.marginBottom', subJson)
                _onTemplateChange(_json, true)
            }
            this.setState({
                dividerHovered: false,
                marginBottom: marginBottomNew || marginBottom,
                marginBottomNew: false
            })
        }
        this._marginResize = {onMove, onUp}
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
    }

    stopMarginResize() {
        if (this._marginResize) {
            document.removeEventListener('mousemove', this._marginResize.onMove)
            document.removeEventListener('mouseup', this._marginResize.onUp)
            this._marginResize = null
        }
    }

    handleCopyClick(e) {
        e.stopPropagation()
        e.preventDefault()
        const {_key, _json} = this.props

        const source = getComponentByKey(_key, _json)
        const trs = findObjectsByAttributeValue(source, 'tr', true)
        if(trs.length > 0){
            this.setState({copyOptionsDialog: {}})
        }else {
            this.handleCopyClickFinal()
        }
    }

    handleCopyClickFinal (options = {}){
        const {_onTemplateChange, _key, _json} = this.props
        if (copyComponent(_key, _json, options)) {
            _onTemplateChange(_json, true)
            this.setState({toolbarHovered: false, hovered: false, dragging: false})
        }
    }


    handleDataSource(e, options) {
        e.stopPropagation()
        e.preventDefault()

        const {_cmsActions, _options} = this.props

        const dataSource = this.parseDataSource(_options.source)
        dataSource.options = options
        dataSource._jsonDom = this.props._this

        _cmsActions.editCmsData(dataSource)

    }

    parseDataSource(source) {
        let parsedSource
        if(source) {
            if (source.constructor === String) {

                // source expression: Type:_id
                // or = :tr.de.key
                const pos = source.indexOf(':'), pos2 = source.indexOf(':', pos + 1)

                if (pos > -1) {

                    parsedSource = {
                        type: source.substring(0, pos),
                        _id: source.substring(pos + 1, pos2 > -1 ? pos2 : source.length)
                    }

                    if (pos2 > -1) {
                        parsedSource.props = source.substring(pos2 + 1)
                    }

                }
            } else {
                parsedSource = source
            }

            if (parsedSource && parsedSource.$_id) {
                // resolve _id
                parsedSource._id = propertyByPath(parsedSource.$_id, this.props)

            }
        }

        return parsedSource
    }

    handleAddChildClick(component, {index, dropIndex, newKeys}) {
        if(Array.isArray(component)){
            for(let i = component.length-1; i>=0; i--){
                this.handleAddChildClick(component[i], {index, dropIndex, newKeys})
            }
            return
        }
        const {_key, _json, _onTemplateChange, _onDataResolverPropertyChange} = this.props

        let newkey = _key
        if (index !== undefined) {
            newkey = newkey.substring(0, newkey.lastIndexOf('.'))
        } else {
            index = 0
        }
        if(dropIndex){
            index = dropIndex
        }
        if (component.$inlineEditor && component.$inlineEditor.dataResolver) {
            let dataResolver = component.$inlineEditor.dataResolver

            if (dataResolver.constructor === String) {
                dataResolver = JSON.parse(dataResolver)
            }

            // replace with key only
            component.$inlineEditor.dataResolver = dataResolver.key


            _onDataResolverPropertyChange({value: dataResolver, key: dataResolver.key, instantSave: true})

        }
        addComponent({key: newkey, json: _json, index, component, newKeys})
        _onTemplateChange(_json, true)
    }


    handleDeleteClick(e) {
        const {_key, _json, _onTemplateChange} = this.props
        this.removeByKey(_key)
        _onTemplateChange(_json, true)
    }

    removeByKey(key) {
        const {_json, _onDataResolverPropertyChange} = this.props

        const source = getComponentByKey(key, _json)

        if (source && source.$inlineEditor && source.$inlineEditor.dataResolver) {
            _onDataResolverPropertyChange({value: null, key: source.$inlineEditor.dataResolver})
        }
        removeComponent(key, _json)
    }

    openPicker(options) {
        const picker = options.picker
        const {_onTemplateChange, _key, _json} = this.props

        const newwindow = openWindow({url:`${Util.languagePath(_app_.lang)}/admin/typesblank/?opener=true&fixType=${picker.type}${picker.type==='Media'?'&includeFields=info':''}&baseFilter=${encodeURIComponent(picker.baseFilter || '')}`})


        setTimeout(() => {
            newwindow.addEventListener('beforeunload', (e) => {
                if (newwindow.resultValue) {
                    const source = getComponentByKey(_key, _json)
                    if (source) {
                        if (picker.template) {
                            source.$c = Util.replacePlaceholders(picker.template.replace(/\\\{/g, '{'), newwindow.resultValue)
                        } else {
                            if (!source.p) {
                                source.p = {}
                            }
                            const items = convertRawValuesFromPicker({type: picker.type, fieldsToProject: picker.type==='Media'?MEDIA_PROJECTION:[], rawValue: newwindow.resultValue, multi: picker.multi})
                            source.p.src = items
                        }
                        setTimeout(() => {
                            _onTemplateChange(_json)
                        }, 0)
                    }
                }
                delete e['returnValue']
            })
        }, 500)
    }

    setFormOptionsByProperties(json, options, prefix) {

        Object.keys(json).forEach(key => {
            const newKey = prefix + key, value = propertyByPath(key, json, '_')

            if (!options[newKey]) {
                if (value && value.constructor === Object) {
                    this.setFormOptionsByProperties(value, options, newKey + '_')
                } else if (value && value.constructor === Array) {
                    // lists (e.g. menu entries) in the json editor instead of a text field with [object Object]
                    options[newKey] = {
                        label: humanizeKey(key),
                        value,
                        type: 'Object',
                        uitype: 'jsonEditor',
                        fullWidth: true
                    }
                } else {
                    options[newKey] = {
                        label: humanizeKey(key),
                        value,
                        type: value === true || value === false ? 'Boolean' : 'String'
                    }
                }
            }
        })
    }

    triggerContextMenu(e) {
        if(this.isElementActive() || this.props._tagName === 'Cms') {
            e.stopPropagation()
            e.preventDefault()
            let position = {}
            if (this.props._options && this.props._options.highlight === false && !this.isElementActive()) {
                // without highlight there was no mouseover, so the position for the highlighter is missing
                try {
                    const node = ReactDOM.findDOMNode(this)
                    if (node && node.nodeType === Node.ELEMENT_NODE) {
                        position = getHighlightState(node)
                        position.visibleRect = getVisibleRect(node)
                        // no hover state - nothing would reset it without mouseout
                        delete position.hovered
                    }
                } catch (err) {
                    console.warn(err)
                }
            }
            this.setState({
                ...position,
                toolbarMenuOpen: true,
                toolbarHovered: true,
                mouseX: e.clientX - 2,
                mouseY: e.clientY - 4
            })
        }
    }

    isElementActive(){
        return !JsonDomHelper.disableEvents && (this.state.hovered || this.state.toolbarHovered || this.state.richTextBarHover || this.state.toolbarMenuOpen ||
            (this.state.richTextBarFocused && isRichTextBarHold()))
    }

    render() {
        const {_WrappedComponent, _json, _cmsActions, _onTemplateChange, _onDataResolverPropertyChange, children, _tagName, _inlineEditor, _forceInlineEditor, _dynamic, onChange, onClick,
            _scope, _options, _editmode, _this, /* don't add attrs to dom element */
            ...rest} = this.props

        const {toolbarMenuOpen, addChildDialog, deleteConfirmDialog, copyOptionsDialog, deleteSelectionConfirmDialog, deleteSourceConfirmDialog} = this.state
        if(!rest._key){
            return null
        }

        const isCms = _tagName === 'Cms',
            isInLoop = rest._key.indexOf('$loop') >= 0 && !Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE),
            isElementActive = this.isElementActive(),
            isSelected = JsonDomHelper.selected.indexOf(this)>=0

        let hasJsonToEdit = !!_json, subJson, toolbar, highlighter, richTextBar,
            overrideEvents = {}, parsedSource

        // highlighter and toolbar of an element that scrolls with the page are positioned absolute in
        // document coordinates, so they scroll together with it (see getDocumentOrigin in jsonDomUtil).
        // state.top/left stay viewport coordinates; originTop/Left were measured at the same moment.
        const pageAnchored = !this.state.fixedAnchor && this.state.originTop !== undefined
        const overlayPosition = (top, left) => pageAnchored ? {
            position: 'absolute',
            top: top - this.state.originTop,
            left: left - this.state.originLeft
        } : {top, left}

        const helperEvents = {
            onClick: (e) =>{
                if(e.shiftKey){
                    e.stopPropagation()
                    e.preventDefault()
                    if(isSelected){
                        JsonDomHelper.selected.splice(JsonDomHelper.selected.indexOf(this), 1)
                    }else {
                        JsonDomHelper.selected.push(this)
                    }
                    this.forceUpdate()
                    return false
                }else{
                    this.deselectSelected()
                    if(overrideEvents.onClick){
                        overrideEvents.onClick(e)
                    }else if(onClick){
                        onClick(e)
                    }
                }
            }
        }

        if (_options.highlight !== false) {
            helperEvents.onMouseOver = this.onHelperMouseOver.bind(this)
            helperEvents.onMouseOut = this.onHelperMouseOut.bind(this)
        }
        if (_options.allowDrop === undefined) {
            _options.allowDrop = ALLOW_DROP.indexOf(_tagName) >= 0 && !this.props.dangerouslySetInnerHTML
        }
        if (!_options.menu) {
            _options.menu = {}
        }
        if (!_options.menuTitle) {
            _options.menuTitle = {}
        }

        if (hasJsonToEdit) {
            subJson = getComponentByKey(rest._key, _json)

            if (!subJson) {
                hasJsonToEdit = false
            }
        }
        if (_json && (isElementActive || _options.mode === 'source')) {
            // in source mode source is even editable when element is not active,
            // and when it is not in the template (generated by a script)
            parsedSource = this.parseDataSource(_options.source)
        }

        if(!parsedSource && _dynamic && !_forceInlineEditor){
            return <_WrappedComponent
                onClick={onClick}
                onChange={onChange}
                _this={_this}
                {...rest}>{children}</_WrappedComponent>
        }
        const hasRichTextBar = !!_options.richText // && rest['data-element-key'] === 'richText'
        // "Content directly editable" ($contentEditable in the template): the element itself is editable,
        // but nothing took over the input - typed text was never written to the template or saved
        // not inside a loop and not for placeholders ($.loop{...}, ${...}): the template holds no literal text there
        const directField = hasJsonToEdit && subJson && isString(subJson.$c) ? '$c' : 'c'
        const directValue = hasJsonToEdit && subJson ? subJson[directField] : null
        const directTr = getInlineTrOption(subJson, directField)
        const isDirectlyEditable = !hasRichTextBar && !_options.contentEditable && !!rest.contentEditable &&
            hasJsonToEdit && !isInLoop && rest._key.indexOf('$loop') < 0 &&
            (directValue === undefined || directValue === null || !!directTr ||
                (isString(directValue) && directValue.indexOf('${') < 0 && directValue.indexOf('$.') < 0))
        const isContentEditable = hasRichTextBar || _options.contentEditable || isDirectlyEditable
        const isDraggable = !isInLoop && hasJsonToEdit && _options.allowDrag !== false

        if (isDraggable) {
            helperEvents.draggable = true
            helperEvents.onDragEnd = this.onDragEnd.bind(this)
            helperEvents.onDrag = onJsonDomDrag.bind(this)
            helperEvents.onMouseDown = (e) => {
                if (e.target.tagName === 'SELECT') {
                    const rect = e.target.getBoundingClientRect()
                    showTooltip('Formelement mit gedrückter alt Taste verschieben', {
                        top: rect.top - 60,
                        left: rect.left,
                        closeIn: 2500
                    })
                }
            }
        }

        if (isContentEditable) {
            // one click to edit: the element only becomes editable 80ms after the mouse entered it (hover).
            // A fast click right away, or a tap on a touch device (no hover), only selected it - a second click
            // was needed. Activate it on mouse down instead and put the caret where the user clicked.
            const dragMouseDown = helperEvents.onMouseDown
            helperEvents.onMouseDown = (e) => {
                if (dragMouseDown) {
                    dragMouseDown(e)
                }
                const node = e.currentTarget
                if (e.button !== 0 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey ||
                    node.isContentEditable || JsonDomHelper.disableEvents) {
                    return
                }
                const x = e.clientX, y = e.clientY
                clearTimeout(this.helperTimeoutIn)
                this.setState(getHighlightState(node), () => {
                    highlighterHandler(node)
                    requestAnimationFrame(() => {
                        if (!node.isContentEditable) {
                            return
                        }
                        // the browser may already have focused the now editable element on mouse up -
                        // but with the caret at the end of the line, not where the user clicked
                        const current = window.getSelection()
                        if (current && current.rangeCount > 0 && !current.isCollapsed && node.contains(current.anchorNode)) {
                            // the user dragged a selection, keep it
                            return
                        }
                        if (document.activeElement !== node) {
                            node.focus()
                        }
                        let range = null
                        if (document.caretRangeFromPoint) {
                            range = document.caretRangeFromPoint(x, y)
                        } else if (document.caretPositionFromPoint) {
                            const pos = document.caretPositionFromPoint(x, y)
                            if (pos) {
                                range = document.createRange()
                                range.setStart(pos.offsetNode, pos.offset)
                                range.collapse(true)
                            }
                        }
                        if (range && node.contains(range.startContainer)) {
                            const sel = window.getSelection()
                            sel.removeAllRanges()
                            sel.addRange(range)
                        }
                    })
                })
            }
        }

        helperEvents.onDragStart = e => {
            if (isDraggable && (!this.focusTime || (Date.now() - this.focusTime) < 500)) {
                this.onDragStart(e)
            } else {
                e.preventDefault()
                e.stopPropagation()
            }
        }


        if (parsedSource && parsedSource.newOnClick) {
            overrideEvents.onClick = (e) => {
                this.handleDataSource(e, {create: true})
            }
        }

        // an element with the caret in it stays in edit mode when the mouse leaves - otherwise the input handlers
        // (saving, undo) were dropped while typing continued, and the native focus ring showed up
        if (isElementActive || isSelected || this.state.inlineFocused) {
            if(isElementActive) {
                const menuItems = this.createContextMenu({
                    isCms, subJson, hasJsonToEdit, parsedSource, _onDataResolverPropertyChange,_forceInlineEditor,
                    overrideEvents, onChange, _options, _dynamic, rest, _json, isInLoop, isSelected, hasRichTextBar, isContentEditable
                })

                const flatMenuItems = menuItems.reduce((acc, item) => acc.concat(item, item.items || []), [])
                const quickActions = ['selectParent', 'moveUp', 'moveDown', 'edit', 'clone', 'remove']
                    .map(id => flatMenuItems.find(item => item.id === id))
                    .filter(Boolean)

                if(toolbarMenuOpen && menuItems.length === 0){
                    //close menu again as there are no menu items
                    this.setState({toolbarMenuOpen: false, toolbarHovered: false})
                }


                const elementKey = rest['data-element-key'] || _tagName

                // data entry (mode source, e.g. a GenericData entry generated by a script): the name of the entry type
                // instead of the tag (h1, div). $inlineEditor.label / source.label, otherwise taken from the menu
                // titles («Bereich bearbeiten» / «Beitrag erstellen» -> «Bereich» / «Beitrag»), otherwise the type
                const menuTitle = _options.menuTitle || {}
                const dataLabel = parsedSource && _options.mode === 'source' ? (_options.label || parsedSource.label ||
                    (menuTitle.source || '').replace(/\s+(bearbeiten|editieren|ändern|edit)$/i, '') ||
                    (menuTitle.sourceNew || '').replace(/\s+(erstellen|hinzufügen|create|new|add)$/i, '') ||
                    parsedSource.genericType || parsedSource.type) : ''
                // plain tags (div, span) are told apart by their first class (e.g. «div (nl-progress)»)
                const labelSuffix = rest.id || rest.slug ||
                    (!rest['data-element-key'] && typeof rest.className === 'string' && rest.className.trim().split(/\s+/)[0])
                const label = dataLabel || _t(`elements.key.${elementKey}`, null, elementKey) + (labelSuffix ? ` (${labelSuffix})` : '')
                toolbar = <StyledToolbarButton
                    key={rest._key + '.toolbar'}
                    data-in-dialog={this.inDialog ? '' : undefined}
                    data-toolbar={rest._key}
                    data-helper-uid={this.helperUid}
                    data-page-anchored={pageAnchored ? '' : undefined}
                    onMouseOver={this.onToolbarMouseOver.bind(this)}
                    onMouseOut={this.onToolbarMouseOut.bind(this)}
                    style={{...overlayPosition(this.state.top, this.state.left), height: this.state.height, width: this.state.width}}>


                    {isDraggable && <StyledDragBar onContextMenu={this.triggerContextMenu.bind(this)}
                                                   data-dragbar={true}
                                                   draggable={helperEvents.draggable}
                                                   onDragStart={helperEvents.onDragStart}
                                                   onDrag={helperEvents.onDrag}
                                                   onDragEnd={helperEvents.onDragEnd}/>}

                    {dataLabel ? <StyledInfoBox variant="data">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2C7.6 2 4 3.3 4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5c0-1.7-3.6-3-8-3zm0 2c3.9 0 6 1.1 6 1s-2.1 1-6 1-6-.9-6-1 2.1-1 6-1zM6 7.4C7.5 8.1 9.6 8.5 12 8.5s4.5-.4 6-1.1V11c0 .4-2.1 1.5-6 1.5S6 11.4 6 11V7.4zm0 6c1.5.7 3.6 1.1 6 1.1s4.5-.4 6-1.1V19c0 .4-2.1 1-6 1s-6-.6-6-1v-5.6z"/></svg>
                        {dataLabel}</StyledInfoBox> : label && <StyledInfoBox>{label}</StyledInfoBox>}
                    {quickActions.length > 0 && <StyledActionBar flipped={this.state.top < 40}>
                        {quickActions.map(action => <button
                            key={action.id}
                            type="button"
                            data-action={action.id}
                            title={action.name}
                            onClick={(e) => {
                                e.stopPropagation()
                                e.preventDefault()
                                action.onClick(e)
                            }}>{action.icon}</button>)}
                    </StyledActionBar>}
                    {menuItems.length>0 && <StyledToolbarMenu
                        zIndex={Math.max(getZIndexBasis() + 6, 9999)}
                        anchorReference={this.state.mouseY ? "anchorPosition" : "anchorEl"}
                        anchorPosition={
                            this.state.mouseY && this.state.mouseX
                                ? {top: this.state.mouseY, left: this.state.mouseX}
                                : undefined
                        }
                        open={this.state.mouseY ? toolbarMenuOpen : undefined}
                        onClose={() => {
                            this.setState({
                                hovered: false,
                                toolbarHovered: false,
                                toolbarMenuOpen: false,
                                mouseY: undefined,
                                mouseX: undefined
                            })
                        }}
                        onOpen={()=>{
                            this.setState({toolbarMenuOpen: true})
                        }}
                        avatarIcon={true}
                        mini items={menuItems}/> }
                </StyledToolbarButton>
            }
            // a cms component without highlight (e.g. the layout wrapping the page) is shown while its context menu is open
            if (isSelected || _options.highlight !== false || (isCms && toolbarMenuOpen)) {
                // data entries (mode source) in their own colour: they are edited via their form, not in the template
                const highligherColor = parsedSource && _options.mode === 'source' ? 'teal' :
                    _dynamic && !_forceInlineEditor ? 'red' : isCms || _options.picker ? 'blue' : 'yellow'
                let marginBottomStyle = subJson?.p?.style?.marginBottom?.trim()
                if(isContentEditable){
                    helperEvents.contentEditable = true
                    helperEvents['data-lunuc-editable'] = true
                    helperEvents.onFocus = (e) => {
                        this.focusTime = Date.now()
                        if (!this.state.inlineFocused) {
                            this.setState({inlineFocused: true})
                        }
                        if (!this._inlineHistory || this._inlineHistory.el !== e.currentTarget) {
                            this._inlineHistory = {
                                el: e.currentTarget,
                                undo: [],
                                redo: [],
                                current: {html: e.currentTarget.innerHTML, caret: null},
                                lastInput: 0
                            }
                        }
                        if (hasRichTextBar) {
                            this._lastCaretRect = null
                            this._richTextBarBelow = false
                            this._richTextTopInset = undefined
                            this.setState({richTextBarFocused: true, richTextBarOpened: false, richTextHasSelection: false})
                            this.updateRichTextBarPosition()
                            this.watchSelectionChange()
                            this.watchScroll()
                        }
                    }
                    helperEvents.onBlur = (e) => {
                        delete this.focusTime
                        if (this.state.inlineFocused) {
                            this.setState({inlineFocused: false})
                        }
                        if (hasRichTextBar && !isRichTextBarHold()) {
                            this._lastCaretRect = null
                            this.stopWatchSelectionChange()
                            this.stopWatchScroll()
                            this.setState({richTextBarFocused: false, richTextBarFloating: false,
                                richTextBarOpened: false, richTextHasSelection: false})
                        }
                    }
                    const applyInlineContent = (el) => {
                        const field = isDirectlyEditable && !isString(subJson.$c) ? 'c' : '$c'
                        const value = field === 'c' ? el.innerText : el.innerHTML
                        const caret = getCaretTextOffset(el)
                        if (caret !== null) {
                            // restored in componentDidUpdate, right after a re-render replaced the text node
                            this._pendingCaret = {el, offset: caret}
                            this._lastCaret = {el, offset: caret}
                        }
                        const trOption = getInlineTrOption(subJson, field)
                        if (trOption && _onDataResolverPropertyChange) {
                            // translated text: like the element dialog - the text goes to tr.<lang>.<trKey> in the
                            // data resolver, the template keeps (or gets back) the _t placeholder
                            let trValue = value
                            if (field === 'c' && !subJson.$toHtml) {
                                trValue = trValue.replace(/\n/g, '')
                            }
                            writeTranslation(_onDataResolverPropertyChange, trOption.trKey, trValue, false)
                            // the page takes the text from the data resolved by the server (scope.data.tr), which only
                            // contains the new translation after the save. The re-render caused by the placeholder below
                            // happens before that: _t found nothing and showed the trKey - and text typed meanwhile was
                            // saved as "trKey + text". Same escaping as in the resolved data (inserted into the json template)
                            if (_scope && _scope.data) {
                                if (!_scope.data.tr) {
                                    _scope.data.tr = {}
                                }
                                _scope.data.tr[trOption.trKey] = Util.escapeForJson(trValue)
                            }
                            const placeholder = getTrPlaceholder(trOption)
                            if (subJson[field] !== placeholder) {
                                setPropertyByPath(placeholder, field, subJson)
                                _onTemplateChange(_json, 'typing')
                            }
                        } else {
                            // the template is evaluated as js template literal: a backtick in the text (e.g. 12`000
                            // as thousands separator) is escaped like in the element dialog, otherwise the template
                            // breaks ("SyntaxError: Unexpected number")
                            setPropertyByPath(value.replace(/`/g, (m, o, s) => s[o - 1] === '\\' ? m : '\\`'), field, subJson)
                            _onTemplateChange(_json, 'typing')
                        }
                        // fallback, in case the re-render did not go through this component
                        requestAnimationFrame(() => {
                            if (this._pendingCaret && this._pendingCaret.el === el) {
                                this._pendingCaret = null
                                if (document.activeElement === el && caret !== null && getCaretTextOffset(el) !== caret) {
                                    setCaretTextOffset(el, caret)
                                }
                            }
                        })
                    }
                    helperEvents.onKeyDown = (e) => {
                        const key = e.key ? e.key.toLowerCase() : ''
                        if (!(e.metaKey || e.ctrlKey) || e.altKey || (key !== 'z' && key !== 'y')) {
                            return
                        }
                        const history = this._inlineHistory
                        const el = e.currentTarget
                        if (!history || history.el !== el) {
                            return
                        }
                        e.preventDefault()
                        e.stopPropagation()
                        const redo = key === 'y' || e.shiftKey
                        const from = redo ? history.redo : history.undo,
                            to = redo ? history.undo : history.redo
                        if (from.length === 0) {
                            return
                        }
                        to.push({html: el.innerHTML, caret: getCaretTextOffset(el)})
                        const entry = from.pop()
                        el.innerHTML = entry.html
                        setCaretTextOffset(el, entry.caret)
                        history.current = entry
                        // the next input starts a new undo step
                        history.lastInput = 0
                        applyInlineContent(el)
                        highlighterHandler()
                        if (hasRichTextBar) {
                            this.updateRichTextBarPosition()
                        }
                    }
                    helperEvents.onInput=(e)=>{
                        if (hasRichTextBar && this.state.richTextBarOpened && !this.state.richTextBarHover) {
                            this.setState({richTextBarOpened: false})
                        }
                        const history = this._inlineHistory
                        if (history && history.el === e.currentTarget) {
                            const now = Date.now()
                            // a new typing burst: remember the state before it
                            if (now - history.lastInput > INLINE_UNDO_PAUSE) {
                                history.undo.push(history.current)
                                if (history.undo.length > INLINE_UNDO_LIMIT) {
                                    history.undo.shift()
                                }
                            }
                            history.redo = []
                            history.lastInput = now
                            history.current = {html: e.currentTarget.innerHTML, caret: getCaretTextOffset(e.currentTarget)}
                        }
                        applyInlineContent(e.currentTarget)
                        // the element may have grown (new line): the global MutationObserver only watches
                        // [data-layout-content], not e.g. a CmsEditor field in a dialog, so re-measure here
                        highlighterHandler()
                        if (hasRichTextBar) {
                            this.updateRichTextBarPosition()
                        }
                    }
                    helperEvents.onKeyUp = (e) => {
                        if (hasRichTextBar) {
                            this.updateRichTextBarPosition()
                        }
                    }
                }

                const openCmsComponent = (e) => {
                    e.stopPropagation()
                    if (_options.openOnClick === false) {
                        return
                    }
                    if (subJson.p.component && subJson.p.component.length > 0) {
                        this.props.history.push('/' + subJson.p.component[0].slug)
                    } else {
                        this.props.history.push('/' + subJson.p.slug)
                    }
                }
                const cmsLabel = isCms && subJson && subJson.p ? (subJson.p.id ? subJson.p.id.replace(/\$\.\w+\{[^}]*\}/g, '') : getCmsComponentSlug(subJson)) : null

                // a cms component larger than the viewport (e.g. a layout wrapping the whole page):
                // its box lies mostly off screen, so the frame and the label are shown along the viewport instead
                // only for components without own highlight (layout) - a normal cms component keeps its
                // regular highlighter, which scrolls with the element
                const isOversizedCms = isCms && !isSelected && _options.highlight === false && typeof window !== 'undefined' &&
                    this.state.height > window.innerHeight * 0.9

                highlighter = <StyledHighlighter
                    key={rest._key + '.highlighter'}
                    data-in-dialog={this.inDialog ? '' : undefined}
                    data-highlighter={rest._key}
                    data-helper-uid={this.helperUid}
                    data-page-anchored={pageAnchored ? '' : undefined}
                    ref={el => {
                        if (el) {
                            // used by highlighterHandler to find the element of exactly this helper
                            el.__getHighlightTarget = () => ReactDOM.findDOMNode(this)
                        }
                    }}
                    style={{
                        ...overlayPosition(this.state.top - 1, this.state.left - 1),
                        height: this.state.height + 2,
                        width: this.state.width + 2
                    }}
                    selected={isSelected}
                    color={highligherColor}>{(_options.picker || isCms) && !isOversizedCms ?
                    <StyledPicker
                        data-picker={rest._key}
                        onMouseOver={this.onToolbarMouseOver.bind(this)}
                        onMouseOut={this.onToolbarMouseOut.bind(this)}
                        onContextMenu={this.triggerContextMenu.bind(this)}
                        onClick={(e) => {
                            if (isCms) {
                                openCmsComponent(e)
                            } else {
                                e.stopPropagation()
                                this.openPicker(_options)
                            }
                        }}>{isCms && subJson && subJson.p ? <><LayersIcon/>{_t('JsonDomHelper.componentFrame', {slug: cmsLabel})}</> : <ImageIcon/>}</StyledPicker> : ''}
                    {/* resizing the margin changes the template: not for data entries (mode source)
                        and not for elements of a component that can not be edited here */}
                    {_options.mode !== 'source' && (!_dynamic || _forceInlineEditor) && <StyledHorizontalDivider style={{height:this.state.marginBottomNew || this.state.marginBottom}}
                                             draggable={false}
                                             data-margin-divider={rest._key}
                                             onDragStart={(e)=>{
                                                 // no native drag of the element while the margin is resized
                                                 e.preventDefault()
                                                 e.stopPropagation()
                                             }}
                                             onMouseDown={(e)=>{
                                                 if (e.button !== 0) {
                                                     return
                                                 }
                                                 // preventDefault: otherwise the (draggable) element starts a native
                                                 // drag and no further mousemove events arrive
                                                 e.preventDefault()
                                                 e.stopPropagation()
                                                 this.startMarginResize(e, {subJson, _json, marginBottomStyle, _onTemplateChange})
                                             }}
                                             onMouseOver={()=>{
                                                 this.setState({dividerHovered:true})
                                             }}
                                             onMouseOut={(e)=>{
                                                 // while resizing the pointer may leave the divider, the drag goes on
                                                 if (this._marginResize) {
                                                     return
                                                 }
                                                 this.setState({dividerHovered: false})
                                                 this.onHelperMouseOut(e)
                                             }}>{this.state.marginBottom!='0px'?(Math.round(parseFloat(this.state.marginBottomNew || this.state.marginBottom) * 100) / 100 + 'px')+(marginBottomStyle && this.state.marginBottom!=marginBottomStyle?` = ${marginBottomStyle}`:''):''}</StyledHorizontalDivider>}
                </StyledHighlighter>

                if (isOversizedCms) {
                    const vr = this.state.visibleRect
                    highlighter = [highlighter, <StyledViewportFrame key={rest._key + '.viewportFrame'}
                        data-in-dialog={this.inDialog ? '' : undefined}
                        style={vr ? {top: vr.top, left: vr.left, width: vr.width, height: vr.height} : undefined}>
                        <StyledPicker
                            data-picker={rest._key}
                            title={_t('JsonDomHelper.openComponent', {slug: cmsLabel})}
                            onMouseOver={this.onToolbarMouseOver.bind(this)}
                            onMouseOut={this.onToolbarMouseOut.bind(this)}
                            onContextMenu={this.triggerContextMenu.bind(this)}
                            onClick={openCmsComponent}>
                            <LayersIcon/>{_t('JsonDomHelper.componentFrame', {slug: cmsLabel})}
                        </StyledPicker>
                    </StyledViewportFrame>]
                }

                const showFullRichTextBar = isFullRichTextBar(this.state)
                if (hasRichTextBar && this.state.richTextBarFocused && !showFullRichTextBar) {
                    // only a caret, no selected text: a small "+" next to the line instead of the whole toolbar
                    if (this.state.richTextCaretTop !== undefined) {
                        richTextBar = <StyledRichTextPlus
                            key={rest._key + '.richtextplus'}
                            type="button"
                            title={_t('JsonDomHelper.richTextPlus')}
                            aria-label={_t('JsonDomHelper.richTextPlus')}
                            data-helper-uid={this.helperUid}
                            style={{top: this.state.richTextCaretTop - 12, left: this.state.richTextPlusLeft}}
                            onMouseDown={(e) => {
                                // keep the caret in the text
                                e.preventDefault()
                            }}
                            onClick={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                this.setState({richTextBarOpened: true})
                            }}>+</StyledRichTextPlus>
                    }
                } else if (hasRichTextBar && this.state.richTextBarFocused) {
                    // Rendered as its own fixed-position element (sibling of
                    // the highlighter in the AddToBody portal) rather than
                    // nested inside StyledHighlighter. That highlighter's
                    // top/left may be clamped/adjusted by getHighlightPosition
                    // when the element is partially scrolled out of the
                    // viewport, which broke the relative offset this bar
                    // used to be positioned with. Anchoring directly to
                    // viewport coordinates (richTextBarTop/Left, both taken
                    // straight from getBoundingClientRect) avoids that.
                    const floating = !!this.state.richTextBarFloating
                    richTextBar = <StyledRichTextBar
                        key={rest._key + '.richtextbar'}
                        ref={this.setRichTextBarNode}
                        data-richtext-toolbar={rest._key}
                        data-helper-uid={this.helperUid}
                        floating={floating}
                        style={{
                            top: floating ? this.state.richTextBarTop : this.state.top,
                            left: floating ? this.state.richTextBarLeft : this.state.left
                        }}
                        onMouseOver={()=>{
                            this.setState({richTextBarHover:true})
                        }}
                        onContextMenu={this.triggerContextMenu.bind(this)}
                        onMouseLeave={(e)=>{
                            this.setState({richTextBarHover:false})
                            const parentTargetEl = checkIfElementOrParentHasDataKey(e.toElement || e.relatedTarget,['data-element-key'],'richText')
                            const parentSrcEl = checkIfElementOrParentHasDataKey(ReactDOM.findDOMNode(this),['data-element-key'],'richText')
                            if(parentTargetEl === parentSrcEl) {
                                this.setState({hovered:true})
                            }
                        }}><CmsViewContainer _props={{toolsOnly:true,setBackgroundColor:false}} slug="core/wysiwyg" dynamic={true}/></StyledRichTextBar>
                }
            }
        }

        helperEvents['data-allow-drop'] = (!isCms && !helperEvents.contentEditable && (!children || children.constructor !== String) && hasJsonToEdit && !isInLoop && _options.allowDrop && _options.dropArea !== false)
        helperEvents['data-tag-name'] = _tagName
        if(_options.allowDropSelector){
            helperEvents['data-allow-drop-selector'] = _options.allowDropSelector
        }

        // the element itself always has the key "el": it is the only element of this kind in the output of the
        // helper. With the path as key it was rebuilt whenever the path changed (an element was inserted above)
        let comp
        if (isCms) {
            if(rest.forceInlineEditor){
                helperEvents['data-force-inline-editor'] = true
            }
            comp = <div _key={rest._key} key="el" {...helperEvents} onContextMenu={this.triggerContextMenu.bind(this)}>
                <_WrappedComponent
                    onChange={overrideEvents.onChange || onChange}
                    _this={_this}
                    {...rest}
                    children={children}/>
            </div>
        } else {
            let isEmpty = false
            if (!children && !rest.dangerouslySetInnerHTML) {
                isEmpty = true
            } else if (children && children.constructor === Array && children.length === 0) {
                isEmpty = true
            }
            if (_WrappedComponent === 'iframe') {
                // an iframe swallows all mouse events (no hover / highlight, no click): in the editor it gets a
                // wrapper with a transparent cover, the wrapper takes the editor events (like HtmlEmbed does itself)
                const {_key, ...iframeProps} = rest
                // the margins belong to the wrapper: the highlighter takes the bottom margin (divider to resize it)
                // from the element of the editor, and a margin of the iframe inside would only enlarge the frame
                const wrapperStyle = {position: 'relative', lineHeight: 0}
                if (iframeProps.style) {
                    const iframeStyle = isString(iframeProps.style) ? parseStyles(iframeProps.style) : {...iframeProps.style}
                    for (const prop of Object.keys(iframeStyle)) {
                        if (/^margin/.test(prop)) {
                            wrapperStyle[prop] = iframeStyle[prop]
                            delete iframeStyle[prop]
                        }
                    }
                    iframeProps.style = iframeStyle
                }
                comp = <div key="el"
                            _key={_key}
                            data-element-key={rest['data-element-key']}
                            data-iframe-editor-wrapper=""
                            onDoubleClick={overrideEvents.onDoubleClick}
                            onContextMenu={this.triggerContextMenu.bind(this)}
                            style={wrapperStyle}
                            {...helperEvents}>
                    <iframe {...iframeProps}/>
                    <div style={{position: 'absolute', top: 0, left: 0, right: 0, bottom: 0}}/>
                </div>
            } else {
                comp = <_WrappedComponent
                    onDoubleClick={overrideEvents.onDoubleClick}
                    onChange={overrideEvents.onChange || onChange}
                    onContextMenu={this.triggerContextMenu.bind(this)}
                    _inlineeditor={_inlineEditor ? _inlineEditor.toString() : ''}
                    data-isempty={isEmpty}
                    key="el"
                    {...helperEvents}
                    {...rest}
                    children={children}/>
            }
        }
        // also while the caret is in the element: highlighter and rich text bar / "+" must not vanish when the
        // mouse leaves the element (e.g. on its way to the "+" next to the text)
        if (toolbar || isSelected || richTextBar || this.state.inlineFocused) {
            return [comp, <AddToBody key="hover">{highlighter}{toolbar}{richTextBar}</AddToBody>,(deleteSelectionConfirmDialog &&
                <SimpleDialog fullWidth={true} maxWidth="sm" key="deleteSelectionConfirm" open={true}
                              onClose={(e) => {
                                  if (e.key === 'delete') {
                                      const keys = sortJsonKeysDesc(JsonDomHelper.selected.map(sel=>sel.props._key))
                                      keys.forEach(key=>{
                                          this.removeByKey(key)
                                      })
                                      _onTemplateChange(_json, true)
                                  }

                                  this.setState({deleteSelectionConfirmDialog: null})
                                  this.enableEvents()
                                  this.deselectSelected()
                              }}
                              actions={deleteDialogActions()}
                              title={_t('JsonDomHelper.confirm.deletion')}>
                    {_t('JsonDomHelper.delete.selected.question')}
                </SimpleDialog>
            )]
        } else {
            return <React.Fragment>{comp}
                {(copyOptionsDialog &&
                    <SimpleDialog fullWidth={true} maxWidth="sm" key="copyOptionsDialog" open={true}
                                  onClose={(e) => {
                                      if (e.key === 'yes') {
                                          this.handleCopyClickFinal({keepTrKey:copyOptionsDialog.keepTrKey})
                                      }
                                      this.setState({copyOptionsDialog: null})
                                  }}
                                  actions={[{key: 'cancel',label: _t('core.cancel'),type: 'secondary'},
                                      {key: 'yes',label: _t('core.ok'),type: 'primary'}]}
                                  title={_t('JsonDomHelper.copy.element')}>

                        <SimpleSwitch
                            label={_t('JsonDomHelper.copy.element.new.translation.key')}
                            defaultChecked={true}
                            onChange={(checked)=>{
                                copyOptionsDialog.keepTrKey = checked
                            }}
                        />


                    </SimpleDialog>
                )}
                {(deleteConfirmDialog &&
                    <SimpleDialog fullWidth={true} maxWidth="sm" key="deleteConfirmation" open={true}
                                  onClose={(e) => {
                                      if (e.key === 'delete') {
                                          this.handleDeleteClick()
                                      }
                                      this.setState({deleteConfirmDialog: null})
                                      this.enableEvents()
                                  }}
                                  actions={deleteDialogActions()}
                                  title={_t('JsonDomHelper.confirm.deletion')}>
                        {_t('JsonDomHelper.delete.element.question')}
                    </SimpleDialog>
                )}
                {(deleteSourceConfirmDialog &&
                    <SimpleDialog fullWidth={true} maxWidth="sm" key="deleteSourceConfirmation" open={true}
                                  onClose={(e) => {
                                      if (e.key === 'delete') {
                                          const {type, _id} = deleteSourceConfirmDialog
                                          client.mutate({
                                                  mutation: `mutation delete${type}($_id: ID!) {delete${type}(_id: $_id) {_id status}}`,
                                                  variables: {_id},
                                                  update: (store, {data: {setKeyValue}}) => {
                                                      window.location.href = window.location.href
                                                  }
                                              }
                                          )

                                      }
                                      //JsonDomHelper.disableEvents = false
                                      this.setState({deleteSourceConfirmDialog: null})
                                  }}
                                  actions={deleteDialogActions()}
                                  title={_t('JsonDomHelper.confirm.deletion')}>
                        {_t('JsonDomHelper.delete.element.question')}
                    </SimpleDialog>
                )}
                {(addChildDialog && <JsonDomAddElementDialog {...addChildDialog}
                                                             slug={_scope.page.slug}
                                                             onSelectParent={({key})=>{
                                                                 const parentKey = key.substring(0, key.lastIndexOf('.'))
                                                                 if(parentKey) {
                                                                     const subJsonParent = getComponentByKey(parentKey, _json)
                                                                     this.handleEditElement({
                                                                         jsonElement: subJsonParent?.$inlineEditor?.elementKey && getJsonDomElements(subJsonParent.$inlineEditor.elementKey),
                                                                         subJson: subJsonParent,
                                                                         isCms: subJsonParent?.$inlineEditor?.elementKey == 'cms',
                                                                         json: _json,
                                                                         key: parentKey
                                                                     })
                                                                 }
                                                             }}
                                                             onInsertElements={(elements) => this.onAddChildDialogInsertElements(elements, addChildDialog.payload)}
                                                             onClose={this.onAddChildDialogClose.bind(this)}/>)}</React.Fragment>
        }
    }

    createContextMenu({isCms, subJson, hasJsonToEdit, parsedSource, _onDataResolverPropertyChange, overrideEvents, onChange, _options, _dynamic, _forceInlineEditor, rest, _json, isInLoop, isSelected, hasRichTextBar, isContentEditable}) {
        const menuItems = []
        if(isSelected){
            menuItems.push({
                name: _t('JsonDomHelper.selection.wrap'),
                icon: <LayersIcon/>,
                onClick: () => {

                    const firstElement = JsonDomHelper.selected.shift()
                    const firstChildJson = getComponentByKey(firstElement.props._key, firstElement.props._json)
                    const firstChildJsonClone = Object.assign({},firstChildJson)
                    const customElement = getJsonDomElements('custom')
                    Object.getOwnPropertyNames(firstChildJson).forEach(prop => delete firstChildJson[prop])

                    Object.keys(customElement.defaults).forEach(key=>{
                        firstChildJson[key] = customElement.defaults[key]
                    })
                    firstChildJson.c = [firstChildJsonClone]

                    const allSubJsons = JsonDomHelper.selected.map(element=>{
                        subJson = getComponentByKey(element.props._key, element.props._json)
                        return subJson
                    })

                    firstChildJson.c.push(...allSubJsons)
                    // remove selected items
                    const keys = sortJsonKeysDesc(JsonDomHelper.selected.map(sel=>sel.props._key))
                    keys.forEach(key=>{
                        this.removeByKey(key)
                    })
                    this.deselectSelected()
                    this.props._onTemplateChange(_json, true)
                }
            })
            menuItems.push({
                name: _t('JsonDomHelper.selection.delete'),
                icon: <DeleteIcon/>,
                onClick: () => {
                    JsonDomHelper.disableEvents = true
                    this.setState({deleteSelectionConfirmDialog: true})
                }
            })
            menuItems.push({
                name: _t('JsonDomHelper.element.to.clipboard'),
                icon: <FileCopyIcon/>,
                onClick: () => {
                    const allSubJsons = JsonDomHelper.selected.map(element=>{
                        subJson = getComponentByKey(element.props._key, element.props._json)
                        return subJson
                    })
                    copyElementsToClipboard(allSubJsons, allSubJsons.length)
                    this.deselectSelected()
                }
            })
            return menuItems
        }
        // data source entries (mode source) are editable even when the element is not part of the template,
        // e.g. generated by a script (cards / accordion of the Jahresbericht)
        if (parsedSource) {

            if (_onDataResolverPropertyChange) {
                overrideEvents.onChange = (e, ...args) => {
                    if (e.target === ReactDOM.findDOMNode(this)) {
                        _onDataResolverPropertyChange({
                            value: Util.escapeForJson(e.target.value),
                            path: parsedSource._id
                        })
                    }
                    if (onChange) {
                        onChange(e, ...args)
                    }
                }
            }

            if (parsedSource._id) {
                menuItems.push({
                    name: _options.menuTitle.source || 'Eintrag bearbeiten',
                    icon: <EditIcon/>,
                    onClick: this.handleDataSource.bind(this)
                })
                // double click opens the form of the entry - not inside content that is edited inline
                // (there a double click selects a word) and not if the element has its own double click action
                if (!overrideEvents.onDoubleClick) {
                    overrideEvents.onDoubleClick = (e) => {
                        const target = e.target
                        if (target && target.closest &&
                            target.closest('[contenteditable="true"],[data-generic-data-content],input,textarea,select,a,button')) {
                            return
                        }
                        this.handleDataSource(e)
                    }
                }
            }

            if (parsedSource.allowClone) {
                menuItems.push({
                    name: _options.menuTitle.sourceClone || 'Eintrag kopieren',
                    icon: <FileCopyIcon/>,
                    onClick: (e) => {
                        this.handleDataSource(e, {clone: true})
                    }
                })
            }

            if (parsedSource.allowNew) {
                menuItems.push({
                    name: _options.menuTitle.sourceNew || 'Eintrag erstellen',
                    icon: <AddIcon/>,
                    onClick: (e) => {
                        this.handleDataSource(e, {create: true})
                    }
                })
            }

            // data entries with source.sortable: change the position (util/sourceSort)
            if (parsedSource.sortable && isSourceSortable(this)) {
                menuItems.push({
                    name: _options.menuTitle.sourceUp || _t('JsonDomHelper.sort.up'),
                    icon: <ArrowUpwardIcon/>,
                    onClick: () => moveSourceEntry(this, -1)
                })
                menuItems.push({
                    name: _options.menuTitle.sourceDown || _t('JsonDomHelper.sort.down'),
                    icon: <ArrowDownwardIcon/>,
                    onClick: () => moveSourceEntry(this, 1)
                })
            }

            if (parsedSource.allowRemove) {
                menuItems.push({
                    name: _options.menuTitle.sourceRemove || 'Eintrag löschen',
                    icon: <DeleteIcon/>,
                    onClick: (e) => {
                        this.setState({deleteSourceConfirmDialog: parsedSource})
                    }
                })
            }

            if (_dynamic && _options.menu.edit !== false && this.props._scope.parent) {

                const parent = this.props._scope.parent
                const parentJson = parent.getJsonRaw(parent.props, true)

                const parentSubJson = getComponentByKey(rest._rootKey, parentJson)

                if (parentSubJson) {
                    menuItems.push({
                        name: 'Komponenten Einstellungen (Parent)',
                        icon: <SettingsInputComponentIcon/>,
                        onClick: () => {
                            this.handleEditElement({
                                jsonElement: getJsonDomElements('Cms'),
                                json: parentJson,
                                subJson: parentSubJson,
                                isCms: true,
                                jsonDom: parent
                            })
                        }
                    })
                }
            }

        }

        if (hasJsonToEdit) {
            if (!_dynamic || _forceInlineEditor) {
                if (_options.menu.edit !== false && _options.elementKey) {
                    const jsonElement = getJsonDomElements(_options.elementKey)

                    if (jsonElement && (isCms || jsonElement.options || jsonElement.groupOptions || (subJson && subJson.$inlineEditor && subJson.$inlineEditor.options))) {

                        const doEditElement = ()=>{
                            this.handleEditElement({jsonElement, subJson, isCms, json: _json, key: rest._key})
                        }
                        // editable text: a double click selects a word, the dialog is opened via the toolbar.
                        // a data entry (mode source) keeps its double click: it opens the form of the entry
                        if(!isContentEditable && !overrideEvents.onDoubleClick) {
                            overrideEvents.onDoubleClick = doEditElement
                        }
                        menuItems.push({
                            id: 'edit',
                            name: _options.menuTitle.edit || _t('JsonDomHelper.elementSettings'),
                            icon: <SettingsInputComponentIcon/>,
                            onClick: doEditElement
                        })
                    }
                }

                if (_options.menu.editTemplate !== false && Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE)) {
                    menuItems.push({
                        name: _t('JsonDomHelper.edit.template'),
                        icon: <BuildIcon/>,
                        onClick: this.handleTemplateEditClick.bind(this)
                    })
                }

                if (!isInLoop && _options.menu.updateFromManual !== false && Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE)) {
                    // Cms element, or custom element created from a cms page (fields added to the manual later)
                    const isCustom = !isCms && _options.elementKey === 'customElement'
                    const componentSlug = isCms ? getCmsComponentSlug(subJson) : isCustom ? getCustomElementCmsSlug(subJson) : null
                    if (componentSlug) {
                        menuItems.push({
                            name: _t('JsonDomHelper.update.options.from.manual'),
                            icon: <TransformIcon/>,
                            onClick: () => {
                                this.setState({toolbarHovered: false, hovered: false, toolbarMenuOpen: false})
                                this.updateOptionsFromManual(componentSlug, subJson, _json, isCustom ? 'c_0_' : '')
                            }
                        })
                    }
                }

                if (_options.menu.clone !== false) {
                    menuItems.push({
                        id: 'clone',
                        name: _t('JsonDomHelper.copy.element'),
                        icon: <FileCopyIcon/>,
                        onClick: this.handleCopyClick.bind(this)
                    })
                }
                const canAddElement = (_options.allowDrop && _options.menu.add !== false) || _options.menu.addAbove !== false || _options.menu.addBelow !== false || _options.menu.wrap !== false

                if (!isInLoop) {
                    if(canAddElement) {

                        const subMenu = []
                        menuItems.push({
                            name: _t('JsonDomHelper.create.element'),
                            icon: <AddIcon/>,
                            items: subMenu
                        })

                        if (_options.allowDrop && _options.menu.add !== false) {
                            subMenu.push({
                                name: _t('JsonDomHelper.element.inside'),
                                icon: <AddIcon/>,
                                onClick: () => {
                                    JsonDomHelper.disableEvents = true
                                    this.setState({addChildDialog: {currentElement: null, showElementSelector: true}})
                                }
                            })
                        }

                        if (_options.menu.addAbove !== false) {

                            subMenu.push({
                                name: _t('JsonDomHelper.element.above'),
                                icon: <PlaylistAddIcon/>,
                                onClick: () => {
                                    JsonDomHelper.disableEvents = true
                                    this.setState({
                                        addChildDialog: {
                                            currentElement: null,
                                            payload: {addabove: true},
                                            showElementSelector: true
                                        }
                                    })
                                }
                            })
                        }

                        if (_options.menu.addBelow !== false) {
                            subMenu.push({
                                name: _t('JsonDomHelper.element.below'),
                                icon: <PlaylistAddIcon/>,
                                onClick: () => {
                                    JsonDomHelper.disableEvents = true
                                    this.setState({
                                        addChildDialog: {
                                            currentElement: null,
                                            payload: {addbelow: true},
                                            showElementSelector: true
                                        }
                                    })
                                }
                            })
                        }
                        if (_options.menu.wrap !== false) {
                            subMenu.push({
                                name: _t('JsonDomHelper.element.outside'),
                                icon: <FlipToBackIcon/>,
                                onClick: () => {
                                    JsonDomHelper.disableEvents = true
                                    this.setState({
                                        addChildDialog: {
                                            payload: {json: _json, subJson, wrap: true},
                                            currentElement: null,
                                            showElementSelector: true
                                        }
                                    })
                                }
                            })
                        }
                    }
                }

                const subMenuMove = []
                const parentKey = rest._key.substring(0,rest._key.lastIndexOf('.'))
                const parentJson = getComponentByKey(parentKey, _json)

                // nearest enclosing element with an editor helper (keys without one, e.g. «.$loop», are skipped)
                let parentHelperKey = parentKey
                while (parentHelperKey && !JsonDomHelper.instances[parentHelperKey]) {
                    parentHelperKey = getParentKey(parentHelperKey)
                }
                if (parentHelperKey) {
                    menuItems.push({
                        id: 'selectParent',
                        name: _t('JsonDomHelper.select.parent'),
                        icon: <HighlightAltIcon/>,
                        onClick: () => {
                            JsonDomHelper.hoverLock = JsonDomHelper.instances[parentHelperKey]
                            this.refreshHighlightAt(parentHelperKey)
                        }
                    })
                }
                if(parentJson &&
                    _options.menu.move !== false &&
                    parentJson !==subJson && parentJson.c &&
                    parentJson.c.constructor === Array){
                    const currentIndex = parentJson.c.indexOf(subJson)
                    if(currentIndex>0) {
                        subMenuMove.push({
                            id: 'moveUp',
                            name: _t('JsonDomHelper.move.element.up'),
                            icon: <ArrowUpwardIcon/>,
                            onClick: () => {
                                this.moveElementFromTo(rest._key, parentKey, currentIndex-1, _json, subJson)
                                this.refreshHighlightAt(parentKey + '.' + (currentIndex-1))
                            }
                        })
                    }
                    if(currentIndex+1<parentJson.c.length) {
                        subMenuMove.push({
                            id: 'moveDown',
                            name: _t('JsonDomHelper.move.element.down'),
                            icon: <ArrowDownwardIcon/>,
                            onClick: () => {
                                this.moveElementFromTo(rest._key, parentKey, currentIndex+2, _json, subJson)
                                this.refreshHighlightAt(parentKey + '.' + (currentIndex+1))
                            }
                        })
                    }

                    if(subMenuMove.length>0) {
                        menuItems.push({
                            name: _t('JsonDomHelper.move.element'),
                            icon: <LowPriorityIcon/>,
                            items: subMenuMove
                        })
                    }
                }

                if(_options.menu.addSpace !== false){
                    if(this.state.marginBottom==='0px') {
                        menuItems.push({
                            name: _t('JsonDomHelper.element.addMarginBottom'),
                            icon: 'horizontalSplit',
                            onClick: () => {
                                setPropertyByPath('2rem', 'p.style.marginBottom', subJson)
                                this.props._onTemplateChange(_json, true)
                            }
                        })
                    }else{
                        menuItems.push({
                            name: _t('JsonDomHelper.element.removeMarginBottom'),
                            icon: 'horizontalSplit',
                            onClick: () => {
                                setPropertyByPath('0px', 'p.style.marginBottom', subJson)
                                this.props._onTemplateChange(_json, true)
                            }
                        })
                    }
                }

                if(_options.menu.convert !== false &&
                    (!_options.elementKey || CONVERTABLE_ELEMENTS.indexOf(_options.elementKey) >= 0)){
                    this.addConversionToMenu(subJson, _json, _options, menuItems)
                }

                // container without itself: its children take its place (e.g. the root container of a beitrag, so an
                // element is directly in the root). Not for loops / cms components (their children are generated)
                const unwrapChildren = !isInLoop && !isCms && subJson && Array.isArray(subJson.c) && subJson.c.length > 0 &&
                    subJson.c.every(child => child && child.constructor === Object && !child.$loop && !child.$for) ? subJson.c : null
                if (unwrapChildren && _options.menu.remove !== false && _options.menu.unwrap !== false) {
                    menuItems.push({
                        id: 'unwrap',
                        name: _t('JsonDomHelper.element.unwrap'),
                        icon: <FlipToBackIcon/>,
                        onClick: () => {
                            JsonDomHelper.disableEvents = true
                            this.setState({toolbarHovered: false, hovered: false})
                            if (subJson === _json || parentJson === subJson) {
                                // the root: the template becomes the list of its children
                                this.props._onTemplateChange(unwrapChildren.slice(), true)
                            } else {
                                const siblings = Array.isArray(parentJson) ? parentJson : parentJson && parentJson.c
                                const index = Array.isArray(siblings) ? siblings.indexOf(subJson) : -1
                                if (index >= 0) {
                                    siblings.splice(index, 1, ...unwrapChildren)
                                    this.props._onTemplateChange(_json, true)
                                }
                            }
                            this.enableEvents()
                        }
                    })
                }

                if (_options.menu.remove !== false) {
                    menuItems.push({
                        id: 'remove',
                        name: _t('JsonDomHelper.delete.element'),
                        icon: <DeleteIcon/>,
                        onClick: () => {
                            JsonDomHelper.disableEvents = true
                            this.setState({deleteConfirmDialog: true})
                        }
                    })
                }

                if (_options.menu.clipboard !== false) {
                    menuItems.push({
                        divider: true,
                        name: _t('JsonDomHelper.element.to.clipboard'),
                        icon: <FileCopyIcon/>,
                        onClick: () => {
                            copyElementsToClipboard(subJson, 1)
                        }
                    })

                    if(canAddElement) {

                        const subItems = []

                        if (_options.allowDrop && _options.menu.add !== false) {
                            subItems.push({
                                name: _t('JsonDomHelper.element.inside'),
                                icon: <PlaylistAddIcon/>,
                                onClick: () => {
                                    this.insertFromClipboard(rest,'inside')
                                }
                            })
                        }

                        if (_options.menu.addAbove !== false) {
                            subItems.push({
                                name: _t('JsonDomHelper.element.above'),
                                icon: <PlaylistAddIcon/>,
                                onClick: () => {
                                    this.insertFromClipboard(rest,'above')
                                }
                            })
                        }

                        if (_options.menu.addBelow !== false) {
                            subItems.push({
                                name: _t('JsonDomHelper.element.below'),
                                icon: <PlaylistAddIcon/>,
                                onClick: () => {
                                    this.insertFromClipboard(rest,'below')
                                }
                            })
                        }

                        menuItems.push({
                            name: _t('JsonDomHelper.element.from.clipboard'),
                            icon: <FileCopyIcon/>,
                            items: subItems
                        })

                        if(Util.hasCapability(_app_.user, CAPABILITY_ADMIN_OPTIONS)) {
                            menuItems.push({
                                name: _t('JsonDomHelper.element.new.component'),
                                icon: 'contentCut',
                                onClick: () => {
                                    fetch('/lunucapi/system/create-component',{ method: "POST",
                                        headers: {
                                            'Content-Type': 'application/json'
                                        },
                                        body: JSON.stringify({
                                            template: JSON.stringify(subJson)
                                        })})
                                        .then(response => {
                                            if (!response.ok) {
                                                throw new Error(`Response status: ${response.status}`)
                                            }
                                            return response.json()
                                        })
                                        .then(data => {
                                            _app_.dispatcher.addNotification({horizontal:'right',
                                                autoHideDuration:2200,
                                                closeButton:false,
                                                message: _t('JsonDomHelper.element.new.component')+': '+data.slug})
                                        })
                                        .catch(error => {
                                            console.error(error.message)
                                        })
                                }
                            })
                        }
                    }
                }
            }
        }


        if (isCms && subJson && subJson.p) {

            const slug = subJson.p.component && subJson.p.component.length > 0 ? subJson.p.component[0].slug : subJson.p.slug

            if(slug !== null && slug !== undefined) {
                menuItems.push({
                    name: _t('JsonDomHelper.openComponent', {slug: subJson.p.id?subJson.p.id.replace(/\$\.\w+\{[^}]*\}/g, ''):slug}),
                    icon: <LaunchIcon/>,
                    divider:true,
                    onClick: () => {
                        this.props.history.push('/' + slug)
                    }
                })
            }
        }
        return menuItems
    }

    addConversionToMenu(subJson, _json, _options, menuItems) {
        const changeToType = (type) => {
            const customElement = getJsonDomElements(type)
            subJson.$inlineEditor = replaceUidPlaceholder(customElement.defaults.$inlineEditor)
            subJson.p = Object.assign({}, subJson.p, customElement.defaults.p)
            if (type.startsWith('layout-')) {
                if (subJson.c.length < customElement.defaults.c.length) {
                    for (let i = subJson.c.length; i <= customElement.defaults.c.length; i++) {
                        subJson.c[i] = customElement.defaults.c[i]
                    }
                } else {
                    subJson.c.length = customElement.defaults.c.length
                }
            }
            if (customElement.options) {
                Object.keys(customElement.options).forEach(optKey => {
                    const opt = customElement.options[optKey]
                    if (opt.value !== undefined && opt.value !== '') {
                        const prop = propertyByPath(optKey, subJson, '_')
                        if (prop === undefined || prop === null || opt.forceOverride) {
                            setPropertyByPath(opt.value, optKey, subJson, '_')
                        }
                    }
                })
            }
            this.props._onTemplateChange(_json, true)
        }

        const items = []

        if((subJson.t==='a' || subJson.t==='Link') && (subJson?.c?.t==='SmartImage' || subJson?.c?.[0]?.t==='SmartImage')){

            items.push({
                name: _t('elements.key.imageLink'),
                icon: 'datasetLink',
                onClick: () => {
                    if(!Array.isArray(subJson.c)){
                        subJson.c = [subJson.c]
                    }
                    changeToType('imageLink')
                }
            })
        }else if (['button','input','select'].indexOf(subJson.t)>=0) {
            items.push({
                name: _t('elements.key.formElement'),
                icon: 'subject',
                onClick: () => {
                    delete subJson.p['data-element-key']
                    changeToType('formElement')
                }
            })
        }else if (['richText','p','headline','link'].indexOf(_options.elementKey)>=0) {

            if (['richText', 'headline', 'link'].indexOf(_options.elementKey) >= 0) {
                items.push({
                    name: _t('elements.key.p'),
                    icon: 'subject',
                    onClick: () => {
                        subJson.t = 'p'
                        delete subJson.p['data-element-key']
                        changeToType('p')
                    }
                })
            }
            if (['p', 'headline', 'link'].indexOf(_options.elementKey) >= 0) {
                items.push({
                    name: _t('elements.key.richText'),
                    icon: 'wysiwyg',
                    onClick: () => {
                        subJson.$c = subJson.$c ? `<p>${subJson.$c}</p>` : `<${subJson.t}>${subJson.c}</${subJson.t}>`
                        subJson.t = 'div'
                        delete subJson.c
                        changeToType('richText')
                    }
                })
            }

            if (['richText', 'p', 'link'].indexOf(_options.elementKey) >= 0) {
                items.push({
                    name: _t('elements.key.headline'),
                    icon: 'format',
                    onClick: () => {
                        subJson.c = subJson.c || (subJson.$c? Util.removeHtmlTags(subJson.$c):'')
                        subJson.t = 'h1'
                        delete subJson.$c
                        changeToType('headline')
                    }
                })
            }

            if (['richText', 'p', 'headline'].indexOf(_options.elementKey) >= 0) {
                items.push({
                    name: _t('elements.key.link'),
                    icon: 'link',
                    onClick: () => {
                        subJson.c = subJson.c || (subJson.$c ? Util.removeHtmlTags(subJson.$c) : '')
                        subJson.t = 'Link'
                        delete subJson.$c
                        changeToType('link')
                    }
                })
            }

        }else if (_options?.elementKey?.startsWith('layout-')) {
            const layouts = ['layout-1-2', 'layout-1-3', 'layout-1-4', 'layout-1-6']
            layouts.forEach(layout => {
                if (layout === _options.elementKey) {
                    return
                }
                items.push({
                    name: _t(`elements.key.${layout}`),
                    icon: 'viewColum',
                    onClick: () => {
                        // subJson.c = [{...subJson,$inlineEditor:false}]
                        //subJson.t = 'Link'
                        // delete subJson.p
                        changeToType(layout)
                    }
                })

            })

        } else if (_options.elementKey == 'image') {
            items.push({
                name: _t('elements.key.imageLink'),
                icon: 'datasetLink',
                onClick: () => {
                    subJson.c = [{...subJson, $inlineEditor: false}]
                    subJson.t = 'Link'
                    delete subJson.p
                    changeToType('imageLink')
                }
            })
        } else {
            items.push({
                name: _t('elements.key.custom'),
                onClick: () => {
                    changeToType('custom')
                },
                icon: 'widgets'
            })
            items.push({
                name: _t('elements.key.headline'),
                icon: 'format',
                onClick: () => {
                    changeToType('headline')
                }
            })
            items.push({
                name: _t('elements.key.p'),
                icon: 'subject',
                onClick: () => {
                    changeToType('p')
                }
            })
            if((subJson.t==='img' || subJson.t==='SmartImage') && _options.elementKey !== 'image'){

                items.push({
                    name: _t('elements.key.image'),
                    icon: 'image',
                    onClick: () => {
                        changeToType('image')
                    }
                })
            }
            items.push({
                name: _t('elements.key.formElement'),
                onClick: () => {
                    changeToType('formElement')
                },
                icon:'input'
            })
        }

        menuItems.push({
            name: _t('JsonDomHelper.convert.element'),
            icon: <TransformIcon/>,
            items
        })
    }

    insertFromClipboard(rest,place) {
        navigator.clipboard.readText().then(text => {
            if (text) {
                try {
                    const json = JSON.parse(text)
                    const addData = {newKeys:true}
                    if(place==='above'){
                        addData.index = parseInt(rest._key.substring(rest._key.lastIndexOf('.') + 1))
                    }else if(place==='below'){
                        addData.index = parseInt(rest._key.substring(rest._key.lastIndexOf('.') + 1)) + 1
                    }
                    this.handleAddChildClick(json, addData)
                } catch (e) {
                }
            }
        }).catch(err => {
            console.log('Something went wrong', err)
        })
    }

    deselectSelected(){
        if(JsonDomHelper.selected.length===0){
            return
        }
        const selected = JsonDomHelper.selected
        JsonDomHelper.selected = []
        selected.forEach(select=>{
            select.forceUpdate()
        })
    }

    handleEditElement({jsonElement, subJson, isCms, json, jsonDom, key}) {
        JsonDomHelper.disableEvents = true
        this.deselectSelected()
        //clone
        const newJsonElement = JSON.parse(JSON.stringify(jsonElement))
        delete newJsonElement.defaults

        // a single child can be stored as object instead of array (c: {...}), e.g. galleries of older versions.
        // The options address children by index (c_0_$loop_d), so the child is wrapped into an array -
        // otherwise the values are not found and saving would overwrite the child
        if (subJson.c && subJson.c.constructor === Object && jsonElement.options &&
            Object.keys(jsonElement.options).some(k => /^c_\d/.test(k))) {
            subJson.c = [subJson.c]
        }

        if (subJson.$inlineEditor && subJson.$inlineEditor.elementKey === 'customElement') {
            // custom element: its own options (tabs of the component) first, the general ones (margin) at the end
            newJsonElement.options = deepMerge({}, subJson.$inlineEditor.options, newJsonElement.options)
        } else {
            newJsonElement.options = deepMerge({}, newJsonElement.options, subJson.$inlineEditor && subJson.$inlineEditor.options)
        }
        newJsonElement.groupOptions = deepMerge({}, newJsonElement.groupOptions, subJson.$inlineEditor && subJson.$inlineEditor.groupOptions)

        if(subJson.$inlineEditor && subJson.$inlineEditor.groupOptions){
            // sort by position attribute
            Object.entries(newJsonElement.groupOptions).forEach(([groupKey,groupValue])=>{
                newJsonElement.groupOptions[groupKey] = Object.entries(groupValue).map(([key,value],index) =>{
                    if(value.position===undefined){
                        value.position = index+1
                    }
                    return [key,value]
                }).sort(([,valueA],[,valueB]) => {
                    return valueA.position - valueB.position
                }).reduce((r, [k, v]) => ({ ...r, [k]: v }), {})
            })
        }

        Object.keys(newJsonElement.options).forEach(key => {

            if(!newJsonElement.options[key]){
                return
            }

            let val = propertyByPath('$original_' + key, subJson, '_')
            if (!val) {
                val = propertyByPath(key, subJson, '_')
            }
            if (val === undefined) {
                val = styleOptionFromString(key, subJson)
            }
            if(key==='$inlineEditor_dataResolver'){
                val = this.props._findSegmentInDataResolverByKeyOrPath({key:val}).segment
            }

            if (newJsonElement.options[key].tr && newJsonElement.options[key].trKey) {
                const trData = this.props._scope && this.props._scope.data && this.props._scope.data.tr
                const trEl = trData ? trData[newJsonElement.options[key].trKey] : null
                const opt = newJsonElement.options[key]
                // global translation: the text is not stored with the page (saving does not write it),
                // so the field is read-only while the switch "global translation" (tab translations) is on,
                // it follows the switch right away
                const globalSwitch = '$inlineEditor_options_' + key + '_trGlobal'
                if (newJsonElement.options[globalSwitch]) {
                    opt.readOnlyWhen = {
                        field: globalSwitch,
                        props: {
                            label: _t('elements.tr.globalLabel', {label: _t(opt.label || key), key: opt.trKey}),
                            helperText: _t('elements.tr.globalHint')
                        }
                    }
                }
                if (opt.trGlobal) {
                    // shows the global text (after switching off it is the start value of the page translation)
                    const globalText = trEl || (_app_.tr && _app_.tr[opt.trKey]) || ''
                    opt.value = isString(globalText) ? globalText.replace(/\\"/g, '"').replace(/\\n/g, '\n') : ''
                } else if (trEl) {
                    newJsonElement.options[key].value = trEl.replace(/\\"/g, '"').replace(/\\n/g, '\n')
                } else {
                    // no translation yet (e.g. translation was just switched on): show the text of the template,
                    // unless it is already the _t placeholder - saving moves it into the translation.
                    // A placeholder without page translation shows the global text (like _t in the page)
                    newJsonElement.options[key].value = isString(val) && val.indexOf('_t(') < 0 ? val :
                        (_app_.tr && isString(_app_.tr[opt.trKey]) ? _app_.tr[opt.trKey] : '')
                }
            } else {
                newJsonElement.options[key].value = val
            }
        })

        Object.keys(newJsonElement.groupOptions).forEach(key => {
            let val = propertyByPath(key, subJson, '_')

            if (val && val.constructor === Array) {

                const firtstField = newJsonElement.groupOptions[key] ? Object.values(newJsonElement.groupOptions[key])[0] ?? {}: {};

                newJsonElement.options['!' + key + '!add'] = {
                    uitype: 'button',
                    key,
                    group: newJsonElement.groupOptions[key],
                    label: _t('core.add'),
                    action: 'add',
                    newLine: true,
                    tab: firtstField.tab || 'elements.slidesTab',
                    tabPosition: 0,
                    style: {marginBottom: '2rem'},
                    ...newJsonElement.groupOptions[key]._addButton
                }

                val.forEach((groupValue, idx) => {
                    Object.keys(newJsonElement.groupOptions[key]).forEach(fieldKey => {
                        if (fieldKey !== '_addButton') {
                            const groupFieldOption = newJsonElement.groupOptions[key][fieldKey]
                            let groupFieldValue
                            if (groupFieldOption.tr && groupFieldOption.trKey) {
                                if (this.props._scope.data.tr) {
                                    const trKey = groupValue.trKey || (groupFieldOption.trKey + '-' + idx)
                                    groupFieldValue = this.props._scope.data.tr[trKey]
                                }
                            } else if (groupFieldOption.storeIn) {
                                groupFieldValue = readStoredIn(groupValue, groupFieldOption, fieldKey)
                            } else {
                                groupFieldValue = groupValue[fieldKey]
                            }
                            const optKey = '!' + key + '!' + fieldKey + '!' + idx,
                                optData = {
                                    ...newJsonElement.groupOptions[key][fieldKey],
                                    value: groupFieldValue
                                }
                            if (optData.expandable && optData.expandable.constructor === String) {
                                optData.expandable += ' ' + (idx + 1)

                                if(groupFieldValue){
                                    if(groupFieldValue.constructor === String){
                                        optData.expandable += ' (' + groupFieldValue.substring(0, 20) + ')'
                                    }else if(groupFieldValue.constructor === Object && groupFieldOption.localized && groupFieldValue[_app_.lang]){
                                        optData.expandable += ' (' + groupFieldValue[_app_.lang].substring(0, 20) + ')'
                                    }
                                }
                            }

                            newJsonElement.options[optKey] = optData

                            if (optData.expandable === false) {
                                delete optData.expandable
                                newJsonElement.options['!' + key + '!delete!' + idx] = {
                                    uitype: 'button',
                                    label: _t('core.delete'),
                                    action: 'delete',
                                    color: 'error',
                                    key,
                                    group: newJsonElement.groupOptions[key],
                                    index: idx,
                                    newLine: true,
                                    expandable: false
                                }
                            }
                        }
                    })
                })
            }
        })


        if (isCms) {
            this.setFormOptionsByProperties(subJson.p, newJsonElement.options, 'p_')
            newJsonElement.options = arrangeCmsOptions(newJsonElement.options, subJson, newJsonElement.primaryTab)
        }
        this.setState({
            toolbarHovered: false,
            hovered: false,
            dragging: false,
            addChildDialog: {currentElement: newJsonElement, payload: {json, subJson, jsonDom, key, edit: true}}
        })
    }

    /*
     * content from "add content" (file, web page, text, AI) in the dialog "add element": the elements are inserted
     * at the place the dialog was opened for (inside / above / below), one after the other
     */
    onAddChildDialogInsertElements(elements, payload = {}) {
        try {
            if (elements && elements.length) {
                let pos
                if (payload.addbelow) {
                    pos = parseInt(this.props._key.substring(this.props._key.lastIndexOf('.') + 1)) + 1
                } else if (payload.addabove) {
                    pos = parseInt(this.props._key.substring(this.props._key.lastIndexOf('.') + 1))
                }
                this.handleAddChildClick(elements, {index: pos, dropIndex: payload.dropIndex})
            }
        } catch (e) {
            console.error(e)
            _app_.dispatcher.addNotification({
                horizontal: 'right',
                autoHideDuration: 6000,
                closeButton: true,
                message: _t('JsonDomHelper.element.saveError', {message: e.message})
            })
        } finally {
            JsonDomHelper.disableEvents = false
            this.setState({addChildDialog: null})
        }
    }

    onAddChildDialogClose(event, currentElement, form, payload = {}){
        // the events (hover, highlight) are disabled while the dialog is open: they must be enabled again
        // even if applying the values fails, otherwise the editor has no highlight until the page is reloaded
        try {
            this.applyAddChildDialog(event, currentElement, form, payload)
        } catch (e) {
            console.error(e)
            _app_.dispatcher.addNotification({
                horizontal: 'right',
                autoHideDuration: 6000,
                closeButton: true,
                message: _t('JsonDomHelper.element.saveError', {message: e.message})
            })
        } finally {
            JsonDomHelper.disableEvents = false
            this.setState({addChildDialog: null})
        }
    }

    applyAddChildDialog(event, currentElement, form, payload){
        const {_onTemplateChange, _onDataResolverPropertyChange, _key} = this.props


        if (event.key === 'save' && currentElement) {

            let comp = currentElement.tagName ? {'t': currentElement.tagName, ...currentElement.defaults} : currentElement
            if (payload.edit) {
                // merge existing component
                comp = deepMergeOptional({
                    mergeArray: true,
                    arrayCutToLast: true
                }, comp, payload.subJson)
            }


            if (form) {
                const fields = form.state.fields
                let groupKeyMap = {}
                // fields with a template (e.g. the <video> markup of the video element) read other values of the
                // component (_comp.$set...) -> they have to be evaluated after the plain fields, otherwise they
                // use the old values (the field order of the form is the display order, not the dependency order).
                // Among each other they are ordered by templateOrder (default 0)
                const templateRank = key => {
                    const opt = !key.startsWith('!') && currentElement.options && currentElement.options[key]
                    return opt && opt.template ? 1 + (opt.templateOrder || 0) : 0
                }
                const fieldKeys = Object.keys(fields)
                fieldKeys.sort((a, b) => (templateRank(a) - templateRank(b)) || (fieldKeys.indexOf(a) - fieldKeys.indexOf(b)))
                fieldKeys.forEach(key => {
                    let val = fields[key]
                    if(isString(val)){
                        val = val.replace(/`/g, function(m,o,s){ var p=s[o-1]; return (p==='$'||p==='\\') ? m : '\\`' })

                        if(currentElement.options[key] && currentElement.options[key].escapeTemplateVars){
                            val = val.replace(/\$\{/g, '$.__ignore__{');
                        }
                    }

                    if (key.startsWith('!')) {
                        // group Options
                        const parts = key.split('!'),
                            groupKey = parts[1], groupProp = parts[2],
                            groupIdx = parseInt(parts[3])

                        if (!isNaN(groupIdx) && currentElement.groupOptions[groupKey]) {

                            if (currentElement.groupOptions[groupKey][groupProp]) {

                                const groupFieldOption = Object.assign({},
                                    currentElement.groupOptions[groupKey][groupProp],
                                    comp.$inlineEditor && comp.$inlineEditor.groupOptions && comp.$inlineEditor.groupOptions[groupKey] && comp.$inlineEditor.groupOptions[groupKey][groupProp])

                                let groupArray = groupKeyMap[groupKey]

                                if(!groupArray){
                                    groupKeyMap[groupKey] = groupArray = []
                                }

                                let groupData
                                if(!groupArray[groupIdx]){
                                    const prevGroupArray = propertyByPath(groupKey, comp, '_')
                                    if(prevGroupArray && prevGroupArray[groupIdx]){
                                        groupData = Object.assign({},prevGroupArray[groupIdx])
                                    }else{
                                        groupData = {}
                                    }
                                    groupArray[groupIdx] = groupData
                                }else{
                                    groupData = groupArray[groupIdx]
                                }

                                if (groupFieldOption.tr && groupFieldOption.trKey) {

                                    if(!groupData.trKey){
                                        groupData.trKey = `${groupFieldOption.trKey}-${groupIdx}-${Math.random().toString(36).substr(2, 9)}`
                                    }

                                    groupData[groupProp] = `$\{Util.escapeForJson(_t('${groupData.trKey}'))\}`
                                    if(isString(val)){
                                        // update translation
                                        _onDataResolverPropertyChange({
                                            value: Util.escapeForJson(val.replace(/\n/g, '')),
                                            path: 'tr.' + _app_.lang + '.' + groupData.trKey,
                                            instantSave: true
                                        })
                                    }
                                } else {
                                    groupData[groupProp] = val
                                }
                            }
                        }
                    } else {

                        const currentOpt = Object.assign({},
                            currentElement.options && currentElement.options[key],
                            comp.$inlineEditor && comp.$inlineEditor.options && comp.$inlineEditor.options[key])

                        // the switches "translation" / "global translation" of the field as they are now in the form
                        // (the values above are the ones from opening the dialog, or not yet applied - order of the fields)
                        const trSwitchPrefix = '$inlineEditor_options_' + key + '_'
                        ;['tr', 'trGlobal'].forEach(prop => {
                            if (Object.prototype.hasOwnProperty.call(fields, trSwitchPrefix + prop) && fields[trSwitchPrefix + prop] !== null) {
                                currentOpt[prop] = !!fields[trSwitchPrefix + prop]
                            }
                        })

                        const hasValue = (val !== undefined && val !== null)

                        if (currentOpt.template && (currentOpt.invisible || hasValue)) {
                            if(hasValue) {
                                setPropertyByPath(val, '$original_' + key, comp, '_')
                                val = Util.replacePlaceholders(currentOpt.template, {_comp: comp, ...(val.constructor === String ? {data: val} : val[0])})
                            }else{
                                val = Util.replacePlaceholders(currentOpt.template, {_comp: comp})
                            }
                        }

                        if (currentOpt.tr && currentOpt.trKey) {
                            if (val !== null) {

                                if(!fields.$toHtml){
                                    val = val.replace(/\n/g, '')
                                }

                                if(currentOpt.trGlobal) {
                                    // global translation: a translation of the page with the same key would hide it
                                    // (_t reads the translations of the page first) -> removed in all languages
                                    if (_onDataResolverPropertyChange) {
                                        _onDataResolverPropertyChange({path: 'tr.*.' + currentOpt.trKey, remove: true, instantSave: true})
                                    }
                                }else{
                                    writeTranslation(_onDataResolverPropertyChange, currentOpt.trKey, val, true)
                                }
                            }
                            setPropertyByPath(getTrPlaceholder(currentOpt), key, comp, '_')

                        } else if(val!==null && val!==undefined){
                            styleStringToObject(key, comp)
                            setPropertyByPath(val, key, comp, '_')
                        }
                    }
                })

                Object.keys(groupKeyMap).forEach(groupKey=>{
                    groupKeyMap[groupKey].forEach(groupData => writeStoredIn(groupData, currentElement.groupOptions[groupKey]))
                    setPropertyByPath(groupKeyMap[groupKey], groupKey, comp, '_')
                })
            }


            if (payload.edit) {

                Object.keys(comp).forEach((key) => {
                    if(comp[key]!==undefined && comp[key]!==null) {
                        const dataResolver = comp[key].dataResolver
                        if (dataResolver) {
                            if (dataResolver.constructor === Object) {
                                _onDataResolverPropertyChange({
                                    value: dataResolver,
                                    key: dataResolver.key,
                                    instantSave: true
                                })
                                comp[key].dataResolver = dataResolver.key
                            }
                        }
                        payload.subJson[key] = comp[key]
                    }
                })

                Util.removeNullValues(payload.subJson, {
                    recursiv: true,
                    emptyObject: true,
                    emptyArray: true,
                    nullArrayItems: true
                })

                if (payload.subJson.$inlineEditor && payload.subJson.$inlineEditor.options) {
                    Object.keys(payload.subJson.$inlineEditor.options).forEach(optKey => {
                        delete payload.subJson.$inlineEditor.options[optKey].value
                    })
                }

                if(payload.jsonDom){
                    payload.jsonDom.props.onTemplateChange(payload.json, true)
                }else {
                    _onTemplateChange(payload.json, true)
                }

            } else {

                Util.removeNullValues(comp, {
                    recursiv: true,
                    emptyObject: true,
                    emptyArray: true,
                    nullArrayItems: true
                })

                if (payload.wrap) {
                    const wrapped = Object.assign({}, payload.subJson)

                    Object.keys(payload.subJson).forEach((key) => {
                        delete payload.subJson[key]
                    })


                    Object.keys(comp).forEach((key) => {
                        payload.subJson[key] = comp[key]
                    })
                    payload.subJson.c = [wrapped]

                    _onTemplateChange(payload.json, true)
                } else {

                    // add new
                    let pos
                    // determine position to insert in parent node
                    if (payload.addbelow) {
                        pos = parseInt(_key.substring(_key.lastIndexOf('.') + 1)) + 1
                    } else if (payload.addabove) {
                        pos = parseInt(_key.substring(_key.lastIndexOf('.') + 1))
                    }

                    this.handleAddChildClick(comp, {index:pos, dropIndex: payload.dropIndex})
                }
            }
        }
    }
}

/*

JsonDomHelper.propTypes = {
    _cmsActions: PropTypes.object.isRequired,
    _WrappedComponent: PropTypes.any.isRequired,
    _key: PropTypes.string.isRequired,
    _scope: PropTypes.object.isRequired,
    _json: PropTypes.any,
    _onTemplateChange: PropTypes.func,
    _onDataResolverPropertyChange: PropTypes.func,
    _inlineEditor: PropTypes.bool
}
*/


registerSourceSort(JsonDomHelper)

export default JsonDomHelper