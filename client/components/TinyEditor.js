import React from 'react'
import DomUtil from 'client/util/dom.mjs'
import Util from '../util/index.mjs'
import config from 'gen/config-client'
import {addLoremipsumPlugin} from './tinymce/loremipsum'
import {addCleanHtmlPlugin} from './tinymce/cleanHtml'
import {addAiAssistantPlugin} from './tinymce/aiAssistant'
import {openWindow} from '../util/window'
import {getThemeName} from './ui/impl/material/themeState'
import {getThemeCssVars, isDarkTheme} from './ui/impl/material/themes'

const {DEFAULT_LANGUAGE} = config

// TinyMCE 7+ is licensed under GPLv2+ (the open source build needs
// license_key: 'gpl'). It is loaded from the CDN at runtime and not bundled
// into lunuc. Plugins, skin and icons are resolved relative to this URL.
const TINYMCE_VERSION = '8.9.3'
const TINYMCE_URL = `https://cdn.jsdelivr.net/npm/tinymce@${TINYMCE_VERSION}/tinymce.min.js`
const TINYMCE_I18N_URL = 'https://cdn.jsdelivr.net/npm/tinymce-i18n@26.9.28/langs/'

// lunuc language → tinymce-i18n file name (english is built in)
const TINYMCE_LANGUAGES = {
    de: 'de',
    fr: 'fr_FR',
    it: 'it'
}

const DEFAULT_HEIGHT = 500

const DEFAULT_TOOLBAR = 'undo redo | blocks | bold italic underline forecolor backcolor removeformat | ' +
    'alignleft aligncenter alignright alignjustify | bullist numlist outdent indent | ' +
    'link image media table | charmap emoticons | searchreplace code fullscreen'

const AI_TOOLBAR = ' | aiactions aichat'

// Single shared promise for loading the TinyMCE script. Prevents duplicate
// <script> tags and lets every instance know exactly when tinymce is ready.
let tinymceLoadPromise = null
let pluginsRegistered = false

function loadTinyMCE() {
    if (!tinymceLoadPromise) {
        tinymceLoadPromise = new Promise((resolve, reject) => {
            if (window.tinymce && window.tinymce.majorVersion >= 8) {
                resolve()
                return
            }
            const script = document.createElement('script')
            script.src = TINYMCE_URL
            script.async = true
            script.crossOrigin = 'anonymous'
            script.referrerPolicy = 'origin'
            script.onload = () => resolve()
            script.onerror = () => {
                script.remove()
                reject(new Error('TinyMCE could not be loaded from ' + TINYMCE_URL))
            }
            document.head.appendChild(script)
        }).then(() => {
            // register custom plugins exactly once, not per instance
            if (!pluginsRegistered && window.tinymce) {
                pluginsRegistered = true
                addLoremipsumPlugin()
                addCleanHtmlPlugin()
                addAiAssistantPlugin()
            }
        }).catch(error => {
            // allow a later instance to try again
            tinymceLoadPromise = null
            throw error
        })
    }
    return tinymceLoadPromise
}

function getUiLanguage() {
    const lang = (_app_.user && _app_.user.language) || _app_.lang || DEFAULT_LANGUAGE
    const file = TINYMCE_LANGUAGES[lang]
    return file ? {language: file, language_url: `${TINYMCE_I18N_URL}${file}.js`} : {}
}

const LINK_CLASS_LIST = [
    {title: 'None', value: ''},
    {title: 'Schwarz', value: 'black'},
    {
        title: 'Button', menu: [
            {title: 'Button 1', value: 'button'},
            {title: 'Button 2', value: 'button1'},
            {title: 'Button 3', value: 'button2'},
            {title: 'Button 4', value: 'button3'},
            {title: 'Button 5', value: 'button5'}
        ]
    },
    {
        title: 'Icon farbig',
        menu: [
            {title: 'Telefon', value: 'icon-phone black'},
            {title: 'PDF', value: 'icon-pdf black'},
            {title: 'Fax', value: 'icon-fax black'},
            {title: 'Email', value: 'icon-email black'},
            {title: 'Maps', value: 'icon-maps black'},
            {title: 'Website', value: 'icon-website black'},
            {title: 'Pfeil nach rechts', value: 'icon-right black'},
            {title: 'Popup', value: 'icon-popup black'},
            {title: 'Telefon klein', value: 'icon-phone small-icon black'},
            {title: 'Fax klein', value: 'icon-fax small-icon black'},
            {title: 'Email klein', value: 'icon-email small-icon black'}
        ]
    },
    {
        title: 'Icon schwarz',
        menu: [
            {title: 'Telefon', value: 'icon-phone black-icon black'},
            {title: 'PDF', value: 'icon-pdf black-icon black'},
            {title: 'Fax', value: 'icon-fax black-icon black'},
            {title: 'Email', value: 'icon-email black-icon black'},
            {title: 'Maps', value: 'icon-maps black-icon black'},
            {title: 'Website', value: 'icon-website black-icon black'},
            {title: 'Pfeil nach rechts', value: 'icon-right black-icon black'},
            {title: 'Popup', value: 'icon-popup black-icon black'},
            {title: 'Popup (rechts)', value: 'icon-popup push-icon-left black-icon black'}
        ]
    }
]

const ALIGN_SELECTOR = 'p,h1,h2,h3,h4,h5,h6,div,ul,ol,li,table,img'
// table cells get text-align: the classes left / right are floats in the site css and break the table
const CELL_ALIGN_SELECTOR = 'td,th'
const alignFormat = (cls, textAlign) => [
    {selector: CELL_ALIGN_SELECTOR, styles: {textAlign}},
    {selector: ALIGN_SELECTOR, classes: cls}
]

// class table-fit (see table_class_list): shown in the editor like on the page
const CONTENT_STYLE = 'table.table-fit,table.table-fit col,table.table-fit td,table.table-fit th{width:auto !important;height:auto !important}'

// writing area in the colors of a dark admin theme. Only in the editor, it is not saved with the content.
// Text with a fixed black color (e.g. pasted from Word) would not be readable
const BLACK_TEXT_SELECTOR = ['#000', '#000000', 'black', 'rgb(0, 0, 0)']
    .map(c => `[style^="color: ${c};"],[style*="; color: ${c};"]`).join(',')
const getDarkContentStyle = vars =>
    `html{color-scheme:dark;background:${vars['--lunuc-bg']}}` +
    `body{background:${vars['--lunuc-bg']};color:${vars['--lunuc-text']}}` +
    `a{color:#8ab4f8}` +
    `${BLACK_TEXT_SELECTOR},a.black{color:inherit !important}`

class TinyEditor extends React.Component {

    // only used to build a unique DOM id - no timing depends on it anymore
    static instanceCounter = 0

    // true once tinymce.init() has been called for this instance
    isInitStarted = false
    // true once init_instance_callback actually fired (editor is usable)
    isEditorReady = false
    isEditorFocused = false
    // most recent content that arrived before the editor was ready
    pendingValue = undefined
    // guards a late-resolving loadTinyMCE() promise against acting on an
    // already unmounted component
    isUnmounted = false

    constructor(props) {
        super(props)
        TinyEditor.instanceCounter++
        this.instanceId = TinyEditor.instanceCounter
    }

    getEditorId() {
        return 'TinyEditor' + this.instanceId
    }

    getEditorSelector() {
        return '#' + this.getEditorId()
    }

    isReadOnly(props = this.props) {
        return props.readOnly !== undefined && (props.readOnly === true || props.readOnly === 'true')
    }

    isAiEnabled(props = this.props) {
        return props.ai !== false && props.ai !== 'false'
    }

    getHeight() {
        const height = parseInt(this.props.height)
        return isNaN(height) ? DEFAULT_HEIGHT : height
    }

    shouldComponentUpdate(nextProps) {
        const wasReadOnly = this.isReadOnly(this.props)
        const willBeReadOnly = this.isReadOnly(nextProps)
        const readOnlyChanged = wasReadOnly !== willBeReadOnly
        const childrenChanged = this.props.children !== nextProps.children
        const errorChanged = nextProps.error !== this.props.error

        if (readOnlyChanged) {
            // a read-only switch requires a full teardown: the DOM id gets
            // reused, so a leftover instance would collide on switching back
            this.destroyEditor()
        } else if (childrenChanged && !willBeReadOnly) {
            this.applyContentUpdate(nextProps.children)
        }

        // re-render when read-only content changes, otherwise the read-only
        // markup would keep showing stale html
        return readOnlyChanged || errorChanged || (childrenChanged && willBeReadOnly)
    }

    componentDidMount() {
        this.initEditor()
    }

    componentDidUpdate() {
        // relevant when switching back from read-only to editable
        this.initEditor()
    }

    componentWillUnmount() {
        this.isUnmounted = true
        this.destroyEditor()
    }

    destroyEditor() {
        this.isInitStarted = false
        this.isEditorReady = false
        this.isEditorFocused = false
        this.pendingValue = undefined
        if (window.tinymce && tinymce.get(this.getEditorId())) {
            tinymce.remove(this.getEditorSelector())
        }
    }

    // Central place to push new content into the editor from the outside.
    // If the editor is not ready yet, the value is remembered and applied in
    // init_instance_callback instead of being silently dropped.
    applyContentUpdate(value) {
        if (!this.isEditorReady) {
            this.pendingValue = value
            return
        }

        // While the editor has focus it is the source of truth. TinyMCE only
        // fires 'Change' on undo-level boundaries, so an incoming value can
        // already be behind what the user typed - overwriting here would
        // discard those keystrokes.
        if (this.isEditorFocused) {
            return
        }

        const editor = tinymce.get(this.getEditorId())
        if (!editor) {
            this.pendingValue = value
            return
        }

        const newContent = value == null ? '' : value
        if (editor.getContent() !== newContent) {
            editor.setContent(newContent)
        }
        this.pendingValue = undefined
    }

    // The target element can be missing at init time: the field may be inside
    // an inactive tab, a collapsed Expandable, or the parent re-rendered while
    // the script was still loading.
    async resolveTargetElement() {
        const direct = document.getElementById(this.getEditorId())
        if (direct) {
            return direct
        }
        if (DomUtil.waitForElement) {
            try {
                return await DomUtil.waitForElement(this.getEditorSelector())
            } catch (e) {
                return null
            }
        }
        return null
    }

    emitChange(editor) {
        const {onChange, name} = this.props
        if (onChange) {
            const html = editor.getContent()
            if (html === this.lastEmitted) {
                return
            }
            this.lastEmitted = html
            if (name) {
                onChange({target: {name, value: html}})
            } else {
                onChange(html)
            }
        }
    }

    filePicker(callback, value, meta) {
        let baseFilter
        if (meta.filetype === 'image') {
            baseFilter = 'mimeType=image'
        } else if (meta.filetype === 'media') {
            baseFilter = 'mimeType=video'
        }

        const newwindow = openWindow({url: `${Util.languagePath(_app_.lang)}/admin/typesblank/?opener=true&fixType=Media&baseFilter=${encodeURIComponent(baseFilter || '')}`})

        setTimeout(() => {
            newwindow.addEventListener('beforeunload', () => {
                if (newwindow.resultValue) {
                    const mediaObj = Util.getImageObject(newwindow.resultValue)
                    if (meta.filetype === 'image') {
                        callback(mediaObj.src, {alt: mediaObj.alt})
                    } else if (meta.filetype === 'media') {
                        callback(mediaObj.src, {source2: '', poster: ''})
                    } else {
                        callback(mediaObj.src, {text: mediaObj.alt})
                    }
                }
            })
        }, 0)
    }

    buildConfig() {
        const themeName = getThemeName(), dark = isDarkTheme(themeName)
        const ai = this.isAiEnabled()
        const toolbar = this.props.toolbar || (DEFAULT_TOOLBAR + (ai ? AI_TOOLBAR : ''))

        const plugins = [
            'accordion', 'advlist', 'anchor', 'autolink', 'charmap', 'code', 'codesample', 'emoticons',
            'fullscreen', 'help', 'image', 'insertdatetime', 'link', 'lists', 'media', 'nonbreaking',
            'pagebreak', 'preview', 'quickbars', 'searchreplace', 'table', 'visualblocks', 'visualchars',
            'wordcount', 'loremipsum', 'cleanhtml'
        ]
        if (ai) {
            plugins.push('lunucai')
        }

        const menu = {
            favs: {
                title: 'Extras',
                items: 'code visualaid visualblocks visualchars | searchreplace | emoticons charmap | loremipsum | cleanhtml'
            }
        }
        if (ai) {
            menu.ai = {
                title: 'KI',
                items: 'lunucai_chat | lunucai_improve lunucai_rewrite lunucai_shorten lunucai_expand lunucai_simplify | ' +
                    'lunucai_tone lunucai_translate | lunucai_summarize lunucai_continue lunucai_headings'
            }
        }

        return {
            selector: this.getEditorSelector(),
            license_key: 'gpl',
            promotion: false,
            branding: false,
            ...getUiLanguage(),

            skin: dark ? 'oxide-dark' : 'oxide',
            height: this.getHeight(),
            min_height: 300,
            resize: true,
            toolbar_mode: 'sliding',
            toolbar_sticky: !!this.props.stickyToolbar,
            menubar: 'favs file edit view insert format table' + (ai ? ' ai' : '') + ' help',
            menu,
            toolbar,
            plugins,
            contextmenu: (ai ? 'lunucai ' : '') + 'link image table',

            // inline toolbar when text is selected
            quickbars_selection_toolbar: 'bold italic underline | blocks | quicklink blockquote' + (ai ? ' | aiactions' : ''),
            quickbars_insert_toolbar: false,
            quickbars_image_toolbar: 'alignleft aligncenter alignright | imageoptions',

            sidebar_width: 380,
            sidebar_min_width: 300,
            sidebar_max_width: 700,

            lunucai_instructions: this.props.aiInstructions || '',

            browser_spellcheck: true,
            paste_data_images: false,
            relative_urls: false,
            remove_script_host: false,
            convert_urls: false,
            link_default_protocol: 'https',
            link_class_list: LINK_CLASS_LIST,
            image_advtab: true,
            image_caption: true,
            image_title: true,
            table_toolbar: 'tableprops tabledelete | tableinsertrowbefore tableinsertrowafter tabledeleterow | tableinsertcolbefore tableinsertcolafter tabledeletecol | tablemergecells tablesplitcells | tablerowheader | tablecellprops',
            // tables: no fixed pixel widths from the editor, the site css decides
            table_sizing_mode: 'relative',
            table_default_attributes: {},
            // class of a table (dialog table properties): table-fit = only as wide as its content (css of the page).
            // table-full instead of an empty value: tinymce ignores an empty class, the old class would stay
            table_class_list: [
                {title: 'Ganze Breite', value: 'table-full'},
                {title: 'So breit wie der Inhalt', value: 'table-fit'}
            ],
            table_default_styles: {width: '100%'},
            formats: {
                // the alignment buttons add a class instead of an inline style
                alignleft: alignFormat('left', 'left'),
                aligncenter: alignFormat('center', 'center'),
                alignright: alignFormat('right', 'right'),
                alignjustify: alignFormat('full', 'justify')
            },
            file_picker_types: 'file image media',
            file_picker_callback: (callback, value, meta) => this.filePicker(callback, value, meta),
            content_css: '/css/tinymce.css',
            content_style: CONTENT_STYLE + (dark ? getDarkContentStyle(getThemeCssVars(themeName)) : ''),

            init_instance_callback: (editor) => {

                if (this.isUnmounted) {
                    tinymce.remove(this.getEditorSelector())
                    return
                }

                this.isEditorReady = true

                if (dark && editor.getContainer()) {
                    // colors of the AI sidebar (see tinymce/aiAssistant.js)
                    editor.getContainer().classList.add('lai-dark')
                }

                // Apply whatever arrived while the script was loading or while
                // we were waiting for the DOM element.
                const initialContent = this.pendingValue !== undefined
                    ? this.pendingValue
                    : this.props.children

                if (initialContent != null && editor.getContent() !== initialContent) {
                    editor.setContent(initialContent)
                }
                this.pendingValue = undefined
                this.lastEmitted = editor.getContent()

                // 'LunucAiApply' is fired by the AI plugin after it wrote into
                // the document, Undo/Redo do not always create a 'Change'
                editor.on('Change Undo Redo LunucAiApply', () => this.emitChange(editor))

                // class of the table changed (dialog table properties): the inline width of the editor must not
                // override it. table-fit -> no width / height, back to full width -> 100%
                const tableFit = new WeakMap()
                const isFit = table => table.classList.contains('table-fit')
                editor.on('NodeChange', (e) => {
                    const table = e.element && e.element.closest && e.element.closest('table')
                    if (table && !tableFit.has(table)) {
                        tableFit.set(table, isFit(table))
                    }
                })
                editor.on('TableModified', (e) => {
                    const table = e.table
                    if (!table) {
                        return
                    }
                    const fit = isFit(table), before = tableFit.get(table)
                    tableFit.set(table, fit)
                    if (fit) {
                        // also the widths of columns and cells (in %): they would stretch the table again
                        const sized = [table].concat(Array.from(table.querySelectorAll('colgroup,col,tr,td,th')).filter(n => n.closest('table') === table))
                        sized.forEach(n => {
                            editor.dom.setStyles(n, {width: null, height: null})
                            n.removeAttribute('width')
                            n.removeAttribute('height')
                        })
                    } else if (before === true) {
                        editor.dom.setStyles(table, {width: '100%', height: null})
                    } else {
                        return
                    }
                    this.emitChange(editor)
                })

                editor.on('focus', () => {
                    this.isEditorFocused = true
                })

                editor.on('blur', () => {
                    this.isEditorFocused = false
                    // the editor content is newer than any value that arrived
                    // while the user was typing
                    this.pendingValue = undefined
                    this.emitChange(editor)
                })
            }
        }
    }

    async initEditor() {
        if (this.isReadOnly() || this.isInitStarted) {
            return
        }
        this.isInitStarted = true

        try {
            await loadTinyMCE()
        } catch (e) {
            console.error(e)
            this.isInitStarted = false
            return
        }

        if (this.isUnmounted || this.isReadOnly() || !window.tinymce) {
            this.isInitStarted = false
            return
        }

        const target = await this.resolveTargetElement()

        if (this.isUnmounted || this.isReadOnly()) {
            this.isInitStarted = false
            return
        }

        if (!target) {
            // give a later mount/update another chance
            this.isInitStarted = false
            return
        }

        // defensive: drop a leftover instance bound to the same id
        if (tinymce.get(this.getEditorId())) {
            tinymce.remove(this.getEditorSelector())
        }

        tinymce.init(this.buildConfig())
    }

    render() {
        const {children, readOnly, toolbar, required, theme, name, placeholder, value, error,
            ai, aiInstructions, height, stickyToolbar, ...rest} = this.props

        if (this.isReadOnly()) {
            // render from props instead of state so late-arriving content
            // is not shown stale
            return <div className="richtext-content"
                        dangerouslySetInnerHTML={{__html: children || ''}} {...rest}></div>
        }

        if (error) {
            rest.style = {...rest.style, border: 'solid 1px red'}
        }

        return <div {...rest}>
            <textarea id={this.getEditorId()}
                      style={{visibility: 'hidden', height: (this.getHeight() - 4) + 'px'}}
                      defaultValue={children || ''}/>
        </div>
    }

}

export default TinyEditor
