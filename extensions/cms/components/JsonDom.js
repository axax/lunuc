import React, {useContext} from 'react'
import ReactDOM from 'react-dom'
import Hook from 'util/hook.cjs'
import {_t} from 'util/i18n.mjs'
import Util from 'client/util/index.mjs'
import {propertyByPath, matchExpr, parseOrElse, isFalse, isString, isTrue} from '../../../client/util/json.mjs'
import {scrollByHash} from '../util/urlUtil'
import {getComponentByKey} from '../util/jsonDomUtilClient'
import DomUtil from 'client/util/dom.mjs'
import {lazy} from 'client/components/Async'
import CmsViewContainer from '../containers/CmsViewContainer'
//import {Link, Redirect} from 'react-router-dom'
import {render} from 'react-dom'
import {Redirect, Link} from 'client/util/route'
import JsonDomInput from './JsonDomInput'
import {deepMerge, deepMergeOptional} from 'util/deepMerge.mjs'
import {preprocessCss} from '../util/cssPreprocessor.mjs'
import {parseStyles} from 'client/util/style'
import ElementWatch from './ElementWatch'
import {CAPABILITY_MANAGE_CMS_PAGES} from '../constants/index.mjs'
import {getKeyValuesFromLS} from '../../../client/util/keyvalueBase'
import {redirectTo404} from '../util/redirect404.mjs'
import {toTypedValues, TYPED_JSON_FN_CODE} from '../util/typedTemplate.mjs'
import {withTemplateValues, toFieldValue, cleanContextParam} from '../util/addressValues.mjs'
import SmartVideo from './SmartVideo'
import {AppContext} from '../../../client/components/AppContext'

// Steuerzeichen (U+0000-U+001F) sind in JSON-Strings nicht erlaubt. Neben \t \n \r
// kommen z.B. \v oder \f aus kopiertem Word-/PDF-Text in die Daten und liessen JSON.parse scheitern.
const CONTROL_CHARS_RE = /[\u0000-\u001f]/g
const CONTROL_CHAR_SHORT = {'\t': '\\t', '\n': '\\n', '\r': '\\r', '\b': '\\b', '\f': '\\f'}
const escapeControlChar = c => CONTROL_CHAR_SHORT[c] || '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4)

// Names eval'd code (new Function) so stack traces and window error logs point to a
// recognizable virtual file (e.g. jsondom-<slug>-<loc>.js) instead of <anonymous>
// deterministic name (no counter): keeps V8's eval cache effective and lets the log
// extension group identical errors by filename
// The code is also kept in window._jsonDomSources (bounded) so the log extension can
// attach the failing source lines to an error report.
const JSONDOM_SOURCES_MAX = 300
const withSourceURL = (code, loc) => {
    const name = 'jsondom-' + String(loc || 'code').replace(/[^a-zA-Z0-9_-]+/g, '-') + '.js'
    if (typeof window !== 'undefined') {
        const sources = window._jsonDomSources || (window._jsonDomSources = new Map())
        sources.delete(name) // re-insert -> newest at the end
        sources.set(name, code)
        if (sources.size > JSONDOM_SOURCES_MAX) {
            sources.delete(sources.keys().next().value)
        }
    }
    return code + '\n//# sourceURL=' + name
}

// Cache for compiled template/expression functions. The code strings contain the
// ${} placeholders (not the rendered values) - data is passed in via `this` at call time,
// so identical code can safely reuse the same compiled function.
// Bounded, because some code (e.g. nested loops) can contain values and never repeat.
const FN_CACHE_MAX = 1000
const fnCache = new Map()

// Bounded caches evict the least recently used entry. (The function cache used to be
// cleared completely when full, so the hot functions - page template, script - had to
// be compiled again as well.) A Map keeps insertion order: re-inserting on a hit moves
// the entry to the end, so the first key is always the least recently used one.
const lruGet = (cache, key) => {
    const value = cache.get(key)
    if (value !== undefined) {
        cache.delete(key)
        cache.set(key, value)
    }
    return value
}
const lruSet = (cache, key, value, max) => {
    if (cache.size >= max) {
        cache.delete(cache.keys().next().value)
    }
    cache.set(key, value)
}

// throws on syntax errors
const createFn = (code, loc, es5) => new Function(withSourceURL(es5 ? DomUtil.toES5(code) : code, loc))

const compile = (code, loc, es5 = true, cache = fnCache, max = FN_CACHE_MAX) => {
    const cacheKey = loc + '\n' + code
    let fn = lruGet(cache, cacheKey)
    if (!fn) {
        // throws on syntax errors -> nothing gets cached
        fn = createFn(code, loc, es5)
        lruSet(cache, cacheKey, fn, max)
    }
    return fn
}

// Data with placeholders for the browser ("${location.origin}") is executed as a template. The entries of lists are left
// out: users can write them, a "${...}" in their texts would be executed as well
const parsePlaceholders = (resolvedData, scope, loc) => {
    const lists = []
    const text = JSON.stringify(JSON.parse(resolvedData), (key, value) =>
        key === 'results' && Array.isArray(value) ? '#list' + (lists.push(value) - 1) : value)
    const result = new Function(withSourceURL(DomUtil.toES5(`const Util=this.Util;const {${Object.keys(scope).join(',')}}=this.scope;return \`${text.replace(/\\/g, '\\\\')}\``), loc)).call({scope, Util})
    return JSON.parse(result, (key, value) => key === 'results' && /^#list\d+$/.test(value) ? lists[value.substring(5)] : value)
}

// Loop templates get their own cache: the template of an inner loop already contains the
// values of the outer loop, so there is a new function for every row of the outer loop.
// In the shared cache these one-off functions would evict the hot ones (page template,
// script, style), which then had to be compiled again on the next render.
const LOOP_FN_CACHE_MAX = 1000
const loopFnCache = new Map()
const compileLoop = (code, loc) => compile(code, loc, true, loopFnCache, LOOP_FN_CACHE_MAX)

// "\nconst a=this.scope.a\nconst b=this.scope.b..." - makes all scope keys accessible by name
const scopeConsts = (scope) => Object.keys(scope).reduce((str, key) => str + '\nconst ' + key + '=this.scope.' + key, '')

// The function of a $if condition only depends on the condition and the names of the
// scope keys - cache it by exactly that, so the scopeConsts code (one line per scope
// key) is not rebuilt for every evaluation. On a miss the function is created from the
// identical code as before. (Not additionally stored in the shared function cache - $if
// conditions inside loops can contain values and would evict the hot functions there.)
const IF_FN_CACHE_MAX = 1000
const ifFnCache = new Map()
const compileIf = ($if, loc, scope) => {
    const cacheKey = loc + '\n' + $if + '\n' + JSON.stringify(Object.keys(scope))
    let fn = lruGet(ifFnCache, cacheKey)
    if (!fn) {
        fn = createFn(`${scopeConsts(scope)};return  ${$if}`, loc, false)
        lruSet(ifFnCache, cacheKey, fn, IF_FN_CACHE_MAX)
    }
    return fn
}


const JsonDomHelper = lazy(() => import(/* webpackChunkName: "jsondom" */ './JsonDomHelper'))
// Own chunk names (not "admin"): these components are also used on pages for visitors. With the
// shared name "admin" each of them loaded the whole admin package (~480 KB brotli: MUI, editor, admin
// containers ...), now only what it needs itself.
const PrettyErrorMessage = lazy(() => import(/* webpackChunkName: "prettyerror" */ './PrettyErrorMessage'))
const ContentEditable = lazy(() => import(/* webpackChunkName: "contenteditable" */ '../../../client/components/ContentEditable'))
const FileDrop = lazy(() => import(/* webpackChunkName: "filedrop" */ '../../../client/components/FileDrop'))
const Print = lazy(() => import(/* webpackChunkName: "print" */ '../../../client/components/Print'))
const QuillEditor = lazy(() => import(/* webpackChunkName: "quilleditor" */ '../../../client/components/QuillEditor'))
const CodeEditor = lazy(() => import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor'))
const MarkDown = lazy(() => import(/* webpackChunkName: "markdown" */ '../../../client/components/MarkDown'))
const ShadowRoot = lazy(() => import(/* webpackChunkName: "shadowroot" */ '../../../client/components/ShadowRoot'))
const AddToBody = lazy(() => import(/* webpackChunkName: "addtobody" */ './AddToBody'))
// small wrapper (placeholder + load when visible) in its own chunk, Remotion itself in the "remotion" chunk
const RemotionPlayer = lazy(() => import(/* webpackChunkName: "remotionplayer" */ '../../../client/components/remotion/RemotionPlayer'), {asyncKey: 'RemotionPlayer'})

const hasNativeLazyLoadSupport = !_app_.ssr && window.HTMLImageElement && 'loading' in HTMLImageElement.prototype

// _j: value as json text for typed template values "${= expr}" (see util/typedTemplate.mjs)
const SCRIPT_UTIL_PART = ',Util=this.Util,_e=Util.escapeForJson,_i=Util.tryCatch.bind(this),_j=' + TYPED_JSON_FN_CODE + ',_t=this._t.bind('

const PRE_TEMPLATE_REPLACEMENTS = {
    '\\\\`': '\\`',
    '\\': '\\\\',
    '"###': '',
    '###"': '',
    '#BACKSLASH#': '\\'
}

const POST_TEMPLATE_REPLACEMENTS = {
    '\t': '\\t',
    '$.__ignore__{': '${'
}

// Build a single combined regex using alternation for all keys
const PRE_TEMPLATE_REPLACE_REGEX = new RegExp(
    Object.keys(PRE_TEMPLATE_REPLACEMENTS)
        .map(Util.escapeRegex)
        .join('|'),
    'g'
)
const POST_TEMPLATE_REPLACE_REGEX = new RegExp(
    Object.keys(POST_TEMPLATE_REPLACEMENTS)
        .map(Util.escapeRegex)
        .join('|'),
    'g'
)


/**
 * Code of the template function (see JsonDom.renderTemplate). Pure function of the template
 * string and the comma separated scope keys.
 */
const buildTemplateCode = (template, keyList) => {
    let str = template.trim()
    // Simple content type detection
    if (str.indexOf('<') == 0) {
        //It is html
        str = JSON.stringify({
            t: 'div.JsonDom-html',
            $c: Util.escapeForJson(str)
        })
    } else if (str.indexOf('{') == 0 || str.indexOf('[') == 0) {
        //It is json
        // replace control character
        str = toTypedValues(str).replace(PRE_TEMPLATE_REPLACE_REGEX, m => PRE_TEMPLATE_REPLACEMENTS[m])
    } else {
        //Is other
        str = JSON.stringify({
            t: 'MarkDown.JsonDom-markdown',
            c: Util.escapeForJson(str)
        }).replace(/`/g, '\\`')
    }
    return `const {${keyList}}=this.scope${SCRIPT_UTIL_PART}data),_r=this.addToPostRender;return \`${str}\``
}

// text of $c that is the same as text node and as innerHTML: no tag, no entity
// Empty values are dropped (an empty disabled, checked, href or src would change the meaning).
// Exceptions where an empty string is the value: <option value=""> (e.g. "no selection" in a select),
// alt="" (decorative image) and <meta content="">. Or prefix the key with $ ("$value": "") to keep it.
const keepEmptyProp = (tagName, key) =>
    key === 'alt' || (key === 'value' && tagName === 'option') || (key === 'content' && tagName === 'meta')

const isPlainTextContent = $c => typeof $c === 'string' && $c !== '' && $c.indexOf('<') < 0 && $c.indexOf('&') < 0

/**
 * Image value of SmartImage (media object, JSON string of it, array of it, url or path) -> single value.
 * A string that is no valid JSON is returned as it is.
 */
const parseImageValue = (src) => {
    let image = src
    if (isString(image) && (image.startsWith('{') || image.startsWith('['))) {
        try {
            image = JSON.parse(image)
        } catch (e) {
        }
    }
    return Array.isArray(image) ? image[0] : image
}

/**
 * File name of an image (media object, JSON string of it, url or path) without the file extension,
 * e.g. {name: 'sunset_2024.jpg'} -> 'sunset_2024'
 */
const imageNameWithoutExtension = (src) => {
    const image = parseImageValue(src)
    if (!image) {
        return ''
    }
    let name = isString(image) ? image : (image.name || image.src || '')
    if (!isString(name) || !name) {
        return ''
    }
    // last path segment without query/hash
    name = name.split(/[?#]/)[0].split('/').pop()
    try {
        name = decodeURIComponent(name)
    } catch (e) {
    }
    const dot = name.lastIndexOf('.')
    return dot > 0 ? name.substring(0, dot) : name
}

/**
 * Caption entered for an image in a media picker with metaFields (e.g. the gallery element):
 * {_id, name, metaValues: {caption}} (or JSON string of it) -> caption
 */
const imageMetaCaption = (src) => {
    const image = parseImageValue(src)
    const caption = image && image.constructor === Object && image.metaValues && image.metaValues.caption
    return isString(caption) ? caption.trim() : ''
}

const isEventProp = (key) => key.length > 2 &&
    key.charCodeAt(0) === 111 &&    // 'o'
    key.charCodeAt(1) === 110 &&    // 'n'
    key.charCodeAt(2) >= 65 && key.charCodeAt(2) <= 90   // uppercase

// props of SmartImage that are moved to the <figure> (prop of the image -> prop of the figure)
// TODO remove figureStyle, figureClassName - use figureProps instead
const SMART_IMAGE_FIGURE_PROPS = {
    figureStyle: 'style',
    figureClassName: 'className',
    _key: '_key',
    'data-allow-drop': 'data-allow-drop',
    'data-element-key': 'data-element-key',
    'data-tag-name': 'data-tag-name',
    // "Element ausblenden": with a caption the whole figure is hidden, not only the image
    'data-is-invisible': 'data-is-invisible'
}

/*
 * React key of an element in edit mode. The path (_key, e.g. "0.1.3") stays the address of the element for the
 * editor, but it is no longer the React key: with path keys every insert / move / delete shifted the keys of all
 * following siblings and React rebuilt their whole subtree (included Cms components were unmounted, loaded and
 * rendered again, their editable elements mounted again).
 * The key is the tag (without classes, so editing a class does not rebuild the element) plus id / k, and for
 * included components their slug, numbered among siblings with the same signature. counts is per sibling list.
 */
const editModeReactKey = (item, counts) => {
    const {t, k, p} = item
    let sig = 'k:' + (isString(t) ? (t.split('.')[0] || 'div') : 'div')
    if (k) {
        sig += '|' + k
    }
    if (p && p.constructor === Object) {
        if (p.id && isString(p.id)) {
            sig += '#' + p.id
        }
        if (t === 'Cms' && isString(p.slug)) {
            sig += '@' + p.slug
        }
    }
    const n = counts[sig] || 0
    counts[sig] = n + 1
    return sig + ':' + n
}

class JsonDom extends React.Component {

    /*
     * Default components
     * new components can be added with the JsonDom hook
     * */
    static components = {
        /* Default UI Implementation Components */
        Col: ({className, ...rest}) => {
            return <div className={'col' + (className ? ' ' + className : '')} {...rest} />
        },
        Row: ({className, ...rest}) => {
            return <div className={'row' + (className ? ' ' + className : '')} {...rest} />
        },

        /* Other components */
        // inline editing of a CmsEditor field of a GenericData entry (only used in edit mode, admin chunk)
        GenericDataContent: lazy(() => import(/* webpackChunkName: "admin" */ './GenericDataContent')),
        FileDrop,
        MarkDown,
        ShadowRoot,
        AddToBody,
        // Remotion compositions from the page script (lazy)
        RemotionPlayer,
        SmartImage: ({src, options, caption, captionFromName, captionSrc, wrapper, inlineSvg, svgData, tagName, figureCaptionClassName, figureProps, ...props}) => {
            // caption entered in the picker (metaValues.caption), otherwise with captionFromName the
            // file name without extension (both as text, no html). The value is parsed only once
            let textCaption = ''
            if (!caption) {
                const image = parseImageValue(captionSrc || src)
                textCaption = imageMetaCaption(image) ||
                    (captionFromName && !isFalse(captionFromName) ? imageNameWithoutExtension(image) : '')
            }

            let figure
            if (caption || textCaption || wrapper) {
                // these props belong to the <figure> and not to the image
                figure = {}
                for (const key in SMART_IMAGE_FIGURE_PROPS) {
                    figure[SMART_IMAGE_FIGURE_PROPS[key]] = props[key]
                    delete props[key]
                }
                Object.assign(figure, figureProps)
            }

            let media
            if (svgData) {
                media = <span data-inline-svg={true} {...props} dangerouslySetInnerHTML={{__html: svgData}}/>
            } else {
                const imageData = Util.getImageObject(src, options)
                if (imageData?.mimeType?.startsWith('video/')) {
                    // new element for another video (no download of the old source continues)
                    media = <SmartVideo key={'video-' + props._key + imageData.src}
                                        src={imageData.src}
                                        width={imageData.width} height={imageData.height}
                                        poster={location.origin + imageData.posterSrc}/>
                } else {
                    const Tag = tagName || 'img'
                    // decoding async: the image is decoded off the main thread. Before props, so a
                    // single image can still set decoding="auto" / "sync" (e.g. when src is swapped)
                    media = <Tag {...imageData} decoding={Tag === 'img' ? 'async' : undefined}
                                 data-smartimage={true} {...props}/>
                }
            }

            if (!figure) return media
            return <figure {...figure}>
                {media}
                {caption && <figcaption className={figureCaptionClassName} dangerouslySetInnerHTML={{__html: _t(caption)}}/>}
                {textCaption && <figcaption className={figureCaptionClassName}>{textCaption}</figcaption>}
            </figure>
        },
        Print,
        input: props => {
            const {binding, ...rest} = props
            if (!props.name || binding === false) {
                return <input {...rest} />
            }
            return <JsonDomInput {...rest} />
        },
        textarea: (props) => <JsonDomInput textarea={true} {...props}/>,
        QuillEditor,
        CodeEditor,
        select: (props) => <JsonDomInput select={true} {...props}/>,
        Redirect: ({to, push, _this,...props}) => {
            if (_this && Util.hasCapability(_this.props.user, CAPABILITY_MANAGE_CMS_PAGES)) {
                _this.emitJsonError({message: 'Redirect prevented for user'}, {loc: 'Redirect'})
                return <div {...props}>Redirect: {to}</div>
            } else {
                return <Redirect to={Util.removeSlugContext(to)} push={push}/>
            }
        },
        Link: ({to, href, target, gotop, native, onClick, tracking, scrollOffset, scrollStep, scrollTimeout, ...rest}) => {
            let url = to || href || ''
            if(!isString(url)){
                return null
            }
            const newTarget = target && target !== 'undefined' ? target : '_self',
                rel = target === '_blank' ? 'noopener' : ''

            let isAbs = url.startsWith('https://') || url.startsWith('http://')

            if (_app_.ssr && !isAbs) {
                isAbs = true
                try {
                    url = new URL(url, location.origin).href
                } catch (e) {
                    console.error(e, url)
                }
            }
            if (tracking) {
                url = location.origin + '/lunucapi/tracking?url=' + encodeURIComponent(url) + tracking
            }

            if (isAbs || native || url.startsWith('tel:') || url.startsWith('mailto:') || url.startsWith('/uploads/')) {
                return <a href={url} target={newTarget} rel={rel} onClick={(e) => {

                    if (onClick) {
                        onClick(e)
                    }
                }
                } {...rest}/>
            } else {
                url = Util.removeSlugContext(url)

                return <Link target={newTarget} rel={rel} onClick={(e) => {

                    if (!url) {
                        e.preventDefault()
                        return false
                    }

                    if (typeof onClick === 'function') {
                        onClick(e)
                    }
                    if(!e.defaultPrevented){
                        setTimeout(() => {
                            if (gotop) {
                                window.scrollTo(0, 0)
                            } else {
                                scrollByHash(url, {scrollOffset, scrollStep, scrollTimeout})
                            }
                        }, 100)
                    }

                }} to={Util.addUrlContext(url)} {...rest}/>
            }
        },
        // include: the server returns the component together with the page (see util/cmsIncludes.mjs)
        Cms: ({props, _this, style, className, component, slug, include, ...rest}) => {

            if(component && component.length > 0){
                slug = component[0].slug
            }

            if (!slug) {
                return <div>No Slug</div>
            }

            if (!rest.id) {
                rest.id = slug.replace(/\W/g, '')
                console.warn(`There is no id set for included Cms Component ${slug} -> ${rest.id}`)
            }

            let _props = props
            if (isString(_props)) {
                _props = parseOrElse(_props)
            }
            // forceInlineEditor / forceEditMode need another query (full cmsPage with editor fields) and
            // another container (CmsViewEditorContainer). The cached response would be reused (skip in withCms)
            // and shouldComponentUpdate ignores these props -> remount when they change, so no reload is needed
            const cvc = <CmsViewContainer key={rest.id + (isTrue(rest.forceInlineEditor) ? '_fie' : '') + (isTrue(rest.forceEditMode) ? '_fem' : '')}
                                          slug={slug}
                                          _props={_props}
                                          _parentRef={_this}
                                          // follow the inline editor switch of the including page, but only if that page is
                                          // in edit mode itself - otherwise (public page) the component decides on its own
                                          _parentInlineEditor={_this.props.editMode ? !!_this.props.inlineEditor : undefined}
                                          fetchPolicy='cache-first'
                                          dynamic={true} {...rest}/>

            if(style || className || rest['data-is-invisible']){
                return <div style={style}
                            _inlineEditor={_this.props.inlineEditor}
                            data-is-invisible={rest['data-is-invisible']||''}
                            data-element-watch-key={rest['data-element-watch-key']||''}
                            className={className}>{cvc}</div>
            }

            return cvc
        },
        ContentEditable: ({onContentEditableChange, onChange, ...props}) => {
            return <ContentEditable key={props._key} onChange={(v) => onContentEditableChange(props._key, v)} {...props} />
        }
    }

    // Makes sure that the hook is only called once on the first instantiation of this class
    static callHook = true

    // This is a counter each instance of JsonDom get a unique number
    static instanceCounter = 0

    // Is the parsed version of the resolved data
    resolvedDataJson = undefined

    // Data bindings on form input, textarea, and select elements
    bindings = {}

    extendedComponents = {}
    json = null
    jsonRaw = null
    postRender = []
    scope = {}
    updateScope = true
    error = null
    runScript = true
    scriptResult = null
    componentRefs = {} // this is the object with references to elements with identifier
    jsOnStack = {}
    styles = {}
    stopRendering = false

    constructor(props) {
        super(props)
        JsonDom.instanceCounter++
        this.instanceId = JsonDom.instanceCounter
        if (props.subscriptionCallback) {
            props.subscriptionCallback(this.onSubscription.bind(this))
        }
        /* HOOK */
        if (JsonDom.callHook) {
            // Call only once on the first instantiation of JsonDom
            JsonDom.callHook = false

            // In this hook extensions can add custom components
            Hook.call('JsonDom', JsonDom)
        }

        this.addParentRef(props)
    }

    shouldComponentUpdate(props, state) {
        const resolvedDataChanged = this.props.resolvedData !== props.resolvedData
        const searchChanged = this.props.location && props.location && (
            this.props.location.search !== props.location.search ||
            this.props.location.hash !== props.location.hash ||
            this.props.location.pathname !== props.location.pathname
        )

        const scriptChanged = (this.props.script !== props.script)
        const resourcesChanged = (this.props.resources !== props.resources)
        const templateChanged = !props.template || (this.props.template !== props.template)

        const propsChanged = this.props.inlineEditor !== props.inlineEditor || Util.shallowCompare(props._props, this.props._props, {compareArray:true}),
            slugChanged = this.props.slug !== props.slug,
            userChanged = this.props.user !== props.user,
            childrenChanged = this.props.children !== props.children

        const updateIsNeeded = resolvedDataChanged ||
            searchChanged ||
            scriptChanged ||
            templateChanged ||
            resourcesChanged ||
            propsChanged ||
            slugChanged ||
            userChanged ||
            childrenChanged ||
            this.props.loading !== props.loading

        if (updateIsNeeded) {

            //console.log('xxxxxx', this.props.children, props.children)
            // reset parsing error
            this.error = null

            if (resolvedDataChanged) {
                // renew resolved data json
                this.resolvedDataJson = undefined
                this.json = null
                if(props.inlineEditor) {
                    this.jsonRaw = null
                }
            }

            if (slugChanged) {
                this.removeAddedDomElements(props.loading)
                this.bindings = {}
                // componentWillUnmount is not triggered for the root JsonDom when it is reused be another component
                // So if the slug has changed and the component is still mounted we have to call unmount
                this.triggerUnmountEvent()
            }
            if(!props.loading) {
                this.removeAddedDomElements(false,true)
            }
            if (slugChanged || searchChanged || templateChanged || propsChanged || scriptChanged || childrenChanged) {
                this.json = this.jsonRaw = null
                this.updateScope = {renewProps: propsChanged || slugChanged}
            } else if (userChanged) {
                // set new user to scope
                this.scope.user = props.user
            }


            if (this.props.loading !== props.loading) {
                this.json = null
            }
            if (slugChanged || scriptChanged || this.runScript) {
                this.scriptResult = null
                this.runScript = true
                this.jsOnStack = {}
            } else if (propsChanged) {
                this.runJsEvent('propschanged', true, {props: props._props})
            }
            if (resourcesChanged) {
                this.checkResources()
            }


            this.addParentRef(props)

            return true
        } else if (props.editMode && this.props.style !== props.style) {
            this.addStyle(props, true)
        }
        return false
    }

    componentDidCatch(e, info) {
        console.log(e.message, e.stack)
        if(this.props.inEditor) {
            this.error = {type: 'unknown', e}
        }
        this.forceUpdate()
    }

    componentDidMount() {
        this._inRender = false
        this.addStyle(this.props)
        this.triggerMountEvent(true)

        let pr = this.props._parentRef
        while (pr) {
            pr.runJsEvent('childmount', false, {id: this.props.id})
            this.checkMetaTags(pr.props)
            if (pr.props._parentRef) {
                pr = pr.props._parentRef
            } else {
                break
            }
        }

        this.checkResources()
        if(this.props.history) {
            this._historyUnlisten = this.props.history.listen((e) => {
                const before = {pathname: this.scope.pathname, params: this.scope.params, hashParams: this.scope.params}
                this.addLocationToScope()
                this.runJsEvent('urlchange', false, before)
            })
        }

        this.renderPostRender()
        this.checkMetaTags(this.props)
    }

    componentWillUnmount() {
        console.log(`unmount ${this.props.slug}`)
        if (this._historyUnlisten) {
            this._historyUnlisten()
        }
        this.triggerUnmountEvent()
        this.removeParentRef(this.props)
        this.removeAddedDomElements()
        this.json = this.jsonRaw = this.componentRefs = null
        if (this.node && this.node.oriParent) {
            this.node.oriParent.appendChild(this.node)
        }
    }

    // is called after render
    componentDidUpdate(prevProps, prevState) {
        this._inRender = false
        if (this.props.slug !== prevProps.slug || this.props.style !== prevProps.style) {
            this.addStyle(this.props)
        }

        this.triggerMountEvent()
        this.runJsEvent('update', true)
        this.renderPostRender()
    }

    triggerMountEvent(firstMount) {
        if (!this._ismounted && !this.props.loading) {
            this._ismounted = true
            setTimeout(() => {
                this.node = ReactDOM.findDOMNode(this)
                this.runJsEvent('mount')

                if(!this.props.dynamic && !firstMount) {
                    // window load event
                    // can be used in puppeteer waitForNavigation with load
                    let loadEvent
                    try {
                        loadEvent = new Event('load')
                    } catch (e) {
                        // no Event constructor (IE11, Safari 5.1)
                        loadEvent = document.createEvent('Event')
                        loadEvent.initEvent('load', false, false)
                    }
                    dispatchEvent(loadEvent)
                }
            }, 0)
        }else{
            this.node = ReactDOM.findDOMNode(this)
        }
    }

    triggerUnmountEvent() {
        if (this._ismounted) {
            this._ismounted = false
            this.runJsEvent('unmount')
        }
    }

    checkMetaTags(props) {
        if(props.editMode){
            return
        }
        // the author meta tag comes from the hostrule (server/util/file.mjs applyAuthorMeta)
        const keys = ['keywords']
        if(!props.dynamic){
            keys.push('description')
        }
        for(let i = 0;i < keys.length;i++){
            const key = keys[i],
                value = props[key] || ''

            if((value || key==='description') && !document.head.querySelector(`meta[name=${key}]`)){
                let content = ''
                if(value.constructor === Object && value[_app_.lang]){
                    content = value[_app_.lang]
                }else if(key==='description') {
                    const textLoop = (nodes) => {
                        for (let i = 0; i < nodes.length; i++) {
                            const node = nodes[i]
                            if (node.nodeType === 3) {
                                const text = node.textContent.trim()
                                if(text){
                                    if(content){
                                        content += ' '
                                    }
                                    content += text + '.'
                                    if (content.length > 150) {
                                        if( content.length > 160){
                                            content = content.substring(0,152)+'...'
                                        }
                                        break
                                    }
                                }
                            } else {
                                textLoop(node.childNodes)
                            }
                        }
                    }
                    textLoop(document.body.querySelectorAll('h1,h2,h3,h4'))
                }else if(isString(value)){
                    content = value
                }
                if (content) {
                    this.addMetaTag(key, content)
                }
            }
        }
    }

    render() {
        const {template, script, resolvedData, parseResolvedData, _props, _key, loading} = this.props

        // numbering of the setStyle calls without id of this render (see setStyle), until the commit
        this._setStyleCount = 0
        this._inRender = true
        const scope = this.getScope(this.props)

        if (!template) {
            // normal while an included component is loading. Only the slug: the props (with _parentRef,
            // scope, theme ...) were megabytes per log line in the console tab
            if (!loading) {
                console.warn(`Template is missing for ${this.props.slug || '?'}`)
            }
            return this.parseRec([{}], 0, scope)
        }
        let content
        if (!this.error) {
            let isNew = false
            if (this.resolvedDataJson === undefined && resolvedData) {
                isNew = true
                try {
                    if (parseResolvedData) {
                        // if there are placeholders ${} in the resolvedData String that needs to be parsed with the client scope
                        // the flag parseResolvedData needs to be set to true
                        this.resolvedDataJson = withTemplateValues(scope, () => parsePlaceholders(resolvedData, scope, 'resolver-' + (this.props.slug || '')))
                    } else {
                        this.resolvedDataJson = JSON.parse(resolvedData)
                    }
                    if (this.resolvedDataJson.error) {
                        this.error = {type: 'dataResolver', msg: this.resolvedDataJson.error}
                    }else{
                        const meta = this.resolvedDataJson._meta
                        if(meta && meta.keyValueExtend){
                            const lsk = getKeyValuesFromLS()
                            if(lsk){
                                this.resolvedDataJson[meta.keyValueKey] = Object.assign({},lsk, this.resolvedDataJson[meta.keyValueKey])
                            }
                        }
                    }
                } catch (e) {
                    console.log(e, resolvedData)
                    this.error = {type: 'dataResolver', e, code: resolvedData}
                }
            }
            if (!this.error) {
                scope.data = this.resolvedDataJson
                if(_props) {
                    scope.props = Object.assign({},_props)
                }
                scope.dataState = {loading, isNew}


                // find root parent
                const root = this.getRootComponent(),
                    parent = this.props._parentRef
                scope.root = root
                scope.parent = parent

                if (script) {
                    if (this.runScript) {
                        this.runScript = false
                        this.runJsEvent('beforerunscript', false, scope)
                        // names declared here can't be declared again in a page script - keep in sync with test/checkCmsScripts.mjs
                        const code = '\'use strict\';const __this=this._this;' +
                            'const {serverMethod,on,setLocal,getLocal,refresh,getComponent,addMetaTag,setStyle,fetchMore}=__this;' +
                            'const {history,clientQuery,setKeyValue,getKeyValue,updateResolvedData}=__this.props;' +
                            'const {scope,parent,root,Util,DomUtil}=this;' +
                            'this.serverMethod = serverMethod;' +
                            'const _t=this._t.bind(scope.data),forceUpdate=refresh;' + script

                        try {
                            this.jsOnStack = {}
                            this.scriptResult = compile(code, 'script-' + (this.props.slug || '')).call({
                                _this: this,
                                scope,
                                Util,
                                DomUtil,
                                Hook,
                                _t,
                                getComponentByKey,
                                root,
                                parent
                            })
                        } catch (e) {
                            this.error = {type: 'script', e, code: script, offset: 3, meta: {elementKey: this.props._key || this.props['data-element-key'], codeSnippet: String(script).slice(0, 500)}}
                            console.error(e)
                        }
                        scope.script = this.scriptResult || {}
                    }
                    this.runJsEvent('beforerender', false, scope)
                    if(this.stopRendering){
                        console.log(`stop rendering ${scope.page.slug}`)
                        return
                    }
                } else {
                    this.jsOnStack = {}
                }
                if(!this.error) {
                    // _keyPrefix: unique element keys for a json that is edited on its own while other editors are
                    // on the same page (e.g. GenericDataContent), unlike _key it does not mark the elements as
                    // part of an included component (_rootKey)
                    const keyRoot = _key || this.props._keyPrefix
                    content = this.renderPart(this.getJson(this.props), keyRoot ? keyRoot + '-0' : 0, scope)
                }
            }
        }

        if (this.error) {
            Hook.call('JsonDomError', {error: this.error, slug: scope.page.slug, editMode: this.props.editMode})

            // data-jsondom-error: mail templates find the block by it, see util/templateError.mjs
            return <div data-jsondom-error={scope.page.slug || ''}>Error in <strong>{this.error.type}</strong>: {this.error.e?this.error.e.message:''}
                <PrettyErrorMessage {...this.error}/></div>
        } else {

            if(scope.GlobalContext) {
                scope.GlobalContext = useContext(AppContext)
            }
            return content
        }
    }

    getMainStyleId({uniqueStyle, slug, style}){
        let id = 'jsondomstyle', isUniqueStyle = false, needParsing = isString(style) && style.indexOf('${')>=0

        if(uniqueStyle || !needParsing){
            isUniqueStyle = true
            id+=slug
        }else{
            id+=this.instanceId
        }
        return {id, isUniqueStyle, needParsing}
    }

    parseStyle(props) {
        const {style} = props
        if (!isString(style) || style.indexOf('${') < 0) {
            return style
        }
        try {
            return compile(`const {scope,Util}=this;return \`${style}\``, 'style-' + (props.slug || '')).call({
                scope: this.getScope(props),
                Util,
                set: (key, value) => {
                    this.styles[key] = value
                    return ''
                },
                get: (key) => {
                    return this.styles[key]
                }
            })
        } catch (error) {
            this.emitJsonError(error, {loc: 'Style', styleSnippet: String(style).slice(0, 500)})
            Hook.call('JsonDomStyleError', {error, style, slug: props.slug, editMode: props.editMode})
            console.log(error)
            return style
        }
    }

    addStyle(props, styleEdited) {
        let {id, isUniqueStyle, needParsing} = this.getMainStyleId(props)
        if(isUniqueStyle && !styleEdited){
            let styleDom = document.getElementById(id)
            if(styleDom) {

                // add instanceId to data attribute
                const dset = styleDom.dataset
                const ids = dset.jsonDomId.split(' ')
                if (ids.indexOf(this.instanceId+'') < 0) {
                    dset.jsonDomId += ` ${this.instanceId}`
                }
                // style already added
                return
            }
        }
        const {style} = props
        if (style) {
            this.setStyle(this.parseStyle(props), this.props.editMode || !this.props.ssrStyle, id)
        } else {
            const el = document.getElementById(id)
            if (el) {
                el.parentNode.removeChild(el)
            }
        }
    }

    checkResources() {
        // check if all scripts are loaded
        let allloaded = true, counter = 0
        const resources = document.head.querySelectorAll(`script[data-cms-view="true"]`)
        if (resources) {
            const check = () => {
                counter--
                if (counter === 0) {
                    this.runJsEvent('resourcesready')
                }
            }
            for (let i = 0; i < resources.length; ++i) {
                const resource = resources[i]
                if (!resource.getAttribute('loaded')) {
                    allloaded = false
                    counter++
                    resource.addEventListener('load', check)
                }
            }
        }
        if (allloaded) {
            this.runJsEvent('resourcesready', true)
        }
    }

    addParentRef(props) {
        const {id, _parentRef} = props
        if (_parentRef && id) {
            _parentRef.componentRefs[id] = {comp: this, id: this.instanceId}
        }
    }

    removeParentRef(props) {
        const {id, _parentRef} = props
        if (_parentRef && _parentRef.componentRefs && id && _parentRef.componentRefs[id]) {
            if (_parentRef.componentRefs[id].id === this.instanceId) {
                delete _parentRef.componentRefs[id]
            }
        }
    }

    removeAddedDomElements(isLoading, removeMarked) {
       /* let butIds
        if (notMainStyle) {
            butIds = [this.getMainStyleId(this.props).id]
        }*/
        if(removeMarked && isLoading){
            return
        }
        // Elements are only marked for deletion by this method (data-json-dom-id-delete=instanceId).
        // If this instance hasn't marked any since the last sweep, there is nothing to search
        // for - saves a querySelectorAll over the whole document on every update.
        if(removeMarked){
            if(!this._hasMarkedElements){
                return
            }
            this._hasMarkedElements = false
        }
        //DomUtil.removeElements(`[data-json-dom-id="${this.instanceId}"]`)

        // remove instanceId from data attribute
        const els = document.querySelectorAll(`[data-json-dom-id${removeMarked?'-delete':'~'}="${this.instanceId}"]`)
        console.log(`remove ${els.length} dom elements for ${this.props.slug} ${this.instanceId}`, removeMarked, isLoading)
        els.forEach(el=>{
            if(isLoading){
                // mark only for deletion
                this._hasMarkedElements = true
                el.dataset.jsonDomIdDelete=this.instanceId
            }else {
                const ids = el.dataset.jsonDomId.split(' ')
                const index = ids.indexOf(this.instanceId + '')
                if (index !== -1) {
                    ids.splice(index, 1)
                }
                el.dataset.jsonDomId = ids.join(' ')
                if (ids.length === 0) {
                    el.parentNode.removeChild(el)
                }
            }
        })

    }

    handleBindingChange(cb, event, value) {
        const target = event.target
        this.bindings[target.name] = (target.type === 'checkbox' ? target.checked : value || target.value)
        if (cb) {
            cb.bind(this)(event)
        }

        if (target.type === 'radio') {
            // we need to refresh all radio elements
            this.refresh()
        }
    }

    onSubscription(data) {
        this.runJsEvent('subscription', false, data)
    }

    onContentEditableChange(key, value) {
        const jsonClone = this.getJsonRaw(this.props)
        const o = getComponentByKey(key, jsonClone)
        if (o) {
            if (isString(o.c)) {
                o.c = value
            } else if (isString(o.$c)) {
                o.$c = value
            }
            this.onTemplateChange(jsonClone)
        }
    }


    onTemplateChange(json, instantSave) {
        const status = {}
        this.runJsEvent('templatechange', false, {json, status})
        if (!status.abort) {
            const {onTemplateChange} = this.props
            if (onTemplateChange) {
                onTemplateChange(json, instantSave)
            }
        }
    }


    emitJsonError(e, data) {
        const slug = this.props.slug
        // keep the last rendered slug/element globally available so window-level
        // error handlers can attribute errors from eval'd code to a page
        _app_.currentSlug = slug
        // enrich error meta with element context so the log extension can attribute
        // errors thrown inside eval'd (new Function) code to a page/element
        const elementKey = this.props._key || this.props._keyPrefix || this.props['data-element-key']
        const meta = {...data.meta, ...(elementKey ? {elementKey} : {}), ...(data.codeSnippet ? {codeSnippet: data.codeSnippet} : {}), ...(data.styleSnippet ? {styleSnippet: data.styleSnippet} : {})}
        Hook.call('JsonDomError', {error: {type: data.loc, meta, e}, slug, editMode: this.props.editMode})

        const {onError} = this.props

        if (!onError)
            return

        onError(e, {slug: this.props.slug, ...data})
    }

    // entry point to render the json or a part of it (later, e.g. when it gets visible): loops in it are templates as well
    renderPart(a, rootKey, scope) {
        return withTemplateValues(scope, () => this.parseRec(a, rootKey, scope))
    }

    parseRec(a, rootKey, scope) {
        if (!a) return null
        if (isString(a)) return a
        if (a.constructor === Object){
            if(a._localized){
                return this.parseRec(_t(a), rootKey, scope)
            }else{
                return this.parseRec([a], rootKey, scope)
            }
        }
        if (a.constructor !== Array) return ''
        let h = []
        // edit mode: signatures of the siblings for stable react keys (not inside loops: their content is data)
        const reactKeyCounts = this.props.editMode && String(rootKey).indexOf('$loop') < 0 ? {} : null
        a.forEach((item, aIdx) => {

                if (!item) return

                const {t, k, p, c, x, $c, $toHtml, $contentEditable, $if, $is, $ifexist, $observe, $for, $loop, $inlineEditor, $set} = item
                /*
                 t = type
                 k = key
                 c = children
                 $c = children as html
                 $if = condition (only parse if condition is fullfilled)
                 p = prop
                 */
                if ($ifexist) {
                    try {
                        const value = propertyByPath($ifexist, scope)
                        if (value === null || value === undefined) {
                            return
                        }
                    } catch (e) {
                        return
                    }
                }
                if (matchExpr($is, scope)) {
                    return
                }

                if ($if) {
                    // check condition --> slower than to check with $ifexist or $is
                    try {
                        const tpl = compileIf($if, 'if-' + (this.props.slug || ''), scope)
                        if (!tpl.call({scope})) {
                            return
                        }
                    } catch (e) {
                        console.log(e, scope)
                        return
                    }
                }

                if (isString(t) && t.charAt(0) === '#') {
                    // "#" alone is always hidden. "#<tag>" renders as <tag> in the editor
                    // (needed as a drop target for the top level) but is skipped in production.
                    // Also rendered in the preview of an editor that is not started yet (inlineEditorPreview,
                    // e.g. GenericDataContent before the first hover): otherwise the elements move when it starts
                    if (t.length === 1 || !(this.props.editMode || (this.props.inlineEditorPreview && !this.props.inlineEditor))) {
                        if (c || $c) {
                            h.push(this.parseRec(c ? c : [{$c}], rootKey + '.' + aIdx, scope))
                        }
                        return
                    }
                }

                //set
                if ($set) {
                    if ($set.constructor === Array) {
                        for (let i = 0; i < $set.length; i++) {
                            const keyvalue = $set[i]
                            if (keyvalue.chunk) {
                                if(!scope[keyvalue.key] || !keyvalue.chunkOnce) {
                                    scope[keyvalue.key] = Util.chunkArray(keyvalue.value, keyvalue.chunk, keyvalue.chunkOptions)
                                }
                            } else {
                                scope[keyvalue.key] = keyvalue.value
                            }
                        }
                    } else {
                        scope.$set = $set
                    }
                }

                // extend type
                if (x && x.n) {
                    const extComp = this.extendedComponents[x.t]
                    if (!extComp) {
                        let comp = JsonDom.components[x.t]
                        if (comp) {
                            if (comp.constructor === Object) {
                                comp = comp.component
                            }
                            this.extendedComponents[x.n] = (props) => {
                                return comp({...x.p, ...props})
                            }
                        }
                    }
                }

                // loop is deprecated. Use "for" instead, as it is better performance-wise
                const loopOrFor = $for || $loop

                if (loopOrFor) {
                    const {$d, $sort, d, c} = loopOrFor
                    let data
                    if ($d) {
                        try {
                            // get data from scope by path (foo.bar)
                            data = propertyByPath($d, scope)
                            if (isString(data)) {
                                data = parseOrElse(data)
                            }
                            if ($sort) {
                                data.sort()
                            }
                        } catch (e) {
                            //this.parseError = e
                            this.emitJsonError(e, {loc: 'Loop Datasrouce'})
                        }
                    } else {
                        if (isString(d)) {
                            try {
                                data = compile(`${scopeConsts(scope)};const Util = this.Util;return ${d}`, 'loopdata-' + (this.props.slug || ''), false, loopFnCache, LOOP_FN_CACHE_MAX).call({
                                    scope,
                                    Util,
                                    serverMethod: (name, args) => {
                                        const cacheKey = loopOrFor.cacheKey || d
                                        if (!this.serverMethodMap) {
                                            this.serverMethodMap = {}
                                        }
                                        if (this.serverMethodMap[cacheKey]) {
                                            return this.serverMethodMap[cacheKey]
                                        }
                                        this.props.serverMethod(name, args).then((response) => {
                                            this.serverMethodMap[cacheKey] = JSON.parse(response.data.cmsServerMethod.result)
                                            this.serverMethodMap[d] = this.serverMethodMap[cacheKey]
                                            this.forceUpdate()
                                        }).catch((e) => {
                                            this.serverMethodMap[cacheKey] = e.message
                                            this.serverMethodMap[d] = this.serverMethodMap[cacheKey]
                                            this.forceUpdate()
                                        })
                                        return this.serverMethodMap[d]
                                    }
                                })
                            } catch (e) {
                                if (!loopOrFor.ignore) {
                                    console.log(e, d)
                                    this.emitJsonError(e, {loc: 'Loop Datasource'})
                                }
                            }
                        } else {
                            data = d
                        }
                    }
                    if (!data) return
                    if (c === undefined || c === null) {
                        // a loop without template (e.g. a broken gallery element with only its images in d):
                        // nothing to render, instead of an error for the whole page
                        if (this.props.editMode) {
                            console.warn('JsonDom: loop without template (c) ignored', {slug: this.props.slug, key: rootKey})
                        }
                        return
                    }
                    if (data.constructor === Object) {
                        data = Object.keys(data).map((k) => {
                            return {key: k, value: data[k]}
                        })
                    }

                    if (data.constructor !== Array) return
                    let {s} = loopOrFor
                    if (!s) s = 'loop'
                    /*
                     d = data in loop
                     $d = data (json as string) in loop
                     c = children in loop
                     s = scope in loop to access data
                     */
                    let cStr, jsonString
                    try {
                        /* $.loop{ --> ${ */
                        /* "$.loop" --> ${JSON.stringify(this.loop)} the whole loop item */

                        const re = new RegExp('\\$\\.' + s + '{', 'g'),
                            re2 = new RegExp('"' + s + '###|###' + s + '"', 'g')

                        cStr = toTypedValues(JSON.stringify(c).replace(re, '${')
                                .replace('"$.' + s + '"', '${JSON.stringify(this.' + s + ')}')
                                .replace(re2, ''))

                        const loopLoc = 'loop-' + (this.props.slug || '')
                        let tpl
                        if ($for) {
                            tpl = compileLoop(`const ${s}=this.${s}${SCRIPT_UTIL_PART}this.scope.data);${loopOrFor.eval ? loopOrFor.eval : ''};return \`${cStr}\``, loopLoc)
                        }
                        data.forEach((loopChild, childIdx) => {
                            if (loopOrFor.convert === 'String') {
                                loopChild = Util.escapeForJson(loopChild)
                            }
                            if (!loopChild || loopChild.constructor !== Object) {
                                loopChild = {data: loopChild}
                            }
                            // back to json
                            // NOTE: on purpose the original item (no copy) and the loop item is also set on the
                            // parent scope - page scripts rely on it (e.g. core/table: this.scope.result in
                            // script functions, system/notepad: loop===this.scope.resizingElement)
                            loopChild._index = childIdx

                            if ($loop) {
                                tpl = compileLoop(`const {${Object.keys(loopChild).join(',')}}=this.${s}${SCRIPT_UTIL_PART}this.scope.data);return \`${cStr}\``, loopLoc)
                            }

                            // remove tabs and parse
                            jsonString = tpl.call({
                                [s]: loopChild,
                                scope,
                                Util: Util,
                                _t
                            }).replace(CONTROL_CHARS_RE, escapeControlChar)

                            const json = JSON.parse(jsonString)

                            const key = `${rootKey}.${aIdx}.$loop.${childIdx}`
                            scope[s] = loopChild
                            const com = this.parseRec(json, key, Object.assign({},scope))

                            // remove _index
                            delete loopChild._index

                            h.push(com && com.length === 1 ? com[0] : com)
                        })
                    } catch (ex) {
                        this.emitJsonError(ex, {loc: 'Loop',
                            code: jsonString || cStr,
                            meta:{slug: this.props.slug, text:`Source: ${$d || d} / Key: ${rootKey}`}})
                        console.log('------------- ERROR in ' + this.props.slug)
                        console.log(ex, c, cStr)
                        return
                    }


                } else {

                    const {editMode, location, history, children} = this.props
                    const key = !editMode && k ? k : rootKey + '.' + aIdx, eleProps = {}
                    // path (key) = address for the editor, reactKey = identity for react (see editModeReactKey)
                    const reactKey = reactKeyCounts ? editModeReactKey(item, reactKeyCounts) : key
                    let tagName, className
                    if (!t || !isString(t) || t.indexOf('.')===0) {
                        tagName = 'div'
                    } else if (t.charAt(0) === '#') {
                        // "#div" -> "div"; only reached in editMode, see the block above
                        tagName = t.substring(1)
                        // marker for the css of a page: the element only exists in the editor, rules for direct
                        // children (".content > :first-child") can look through it (data-editor-only)
                        eleProps['data-editor-only'] = 'true'
                    } else if (t === '$children') {
                        if (children) {
                            h.push(children)
                        }
                        return
                    } else if (t.slice(-1) === '$') {
                        // editable
                        tagName = t.slice(0, -1) // remove last char
                        if (editMode && this.props.inlineEditor) {
                            eleProps.tag = tagName
                            eleProps.onContentEditableChange = this.onContentEditableChange.bind(this)
                            tagName = 'ContentEditable'
                        }
                    } else {
                        tagName = t
                    }
                    if (tagName.indexOf('$') >= 0) {
                        tagName = 'div'
                    } else if (tagName.indexOf('.') >= 0) {
                        const arr = tagName.split('.')
                        tagName = arr[0]
                        arr.shift()
                        className = arr.join(' ')
                    }


                    if (p) {
                        // remove properties with empty values unless they start with $ (or keepEmptyProp)
                        // translate localized properties
                        Object.keys(p).forEach(elKey => {
                            let pValue = p[elKey]
                            if (pValue?._localized) {
                                // resolve for this render only - writing it back would bake the
                                // current language into the template
                                pValue = _t(pValue)
                            }
                            if (elKey === '#') {
                                // ignore
                            } else if (elKey.startsWith('$')) {
                                eleProps[elKey.substring(1)] = pValue
                            } else if (pValue != null && (pValue !== '' || keepEmptyProp(tagName, elKey))) {
                                if (isEventProp(elKey) && pValue.constructor === Object) {
                                    const payload = pValue

                                    eleProps[elKey] = (...args) => {
                                        const eLower = elKey.substring(2).toLowerCase()
                                        Hook.call('JsonDomUserEvent', {event: eLower, payload, container: this})
                                        this.runJsEvent(eLower, false, payload, ...args, {key})
                                    }
                                } else {

                                    const pos = elKey.indexOf('@')
                                    let curKey
                                    if (pos >= 0) {
                                        //elKey
                                        curKey = elKey.substring(0, pos)
                                    } else {
                                        curKey = elKey
                                    }

                                    let cur = eleProps[curKey]
                                    if (cur) {
                                        if(curKey==='style'){
                                            // new object: cur can be the style object of the template itself
                                            // (parseStyles returns objects unchanged) - don't modify this.json
                                            eleProps[curKey] = Object.assign({}, parseStyles(cur), parseStyles(pValue))
                                        }else if (isString(cur)) {
                                            eleProps[curKey] = cur + ' ' + pValue
                                        } else if (cur.constructor === Object) {
                                            // cur may still be the very object from the template (assigned by
                                            // reference in an earlier iteration) - merge into a new one
                                            eleProps[curKey] = Object.assign({}, cur, pValue)
                                        } else {
                                            eleProps[curKey] = pValue
                                        }
                                    } else {
                                        eleProps[curKey] = pValue
                                    }
                                }
                            }
                        })

                        if (isString(eleProps.style)) {
                            //Parses a string of inline styles into a javascript object with casing for react
                            eleProps.style = parseStyles(eleProps.style)
                        }
                        if (eleProps.name && eleProps.binding !== false) {

                            if (eleProps.value === undefined) {

                                if (eleProps.type === 'checkbox') {
                                    eleProps.value = !!eleProps.defaultChecked || !!eleProps.checked
                                } else {
                                    eleProps.value = eleProps.defaultValue || ''
                                }
                            }
                            if (eleProps.type === 'radio') {

                                if (eleProps.value === undefined) {
                                    eleProps.value = eleProps.defaultValue || ''
                                }

                                if (eleProps.defaultChecked || eleProps.checked) {
                                    if (this.bindings[eleProps.name] === undefined) {
                                        this.bindings[eleProps.name] = eleProps.value
                                    }
                                }
                                eleProps.checked = this.bindings[eleProps.name] === eleProps.value

                            } else if (this.bindings[eleProps.name] === undefined) {
                                if (eleProps.value) {
                                    this.bindings[eleProps.name] = eleProps.value
                                }
                            } else {
                                eleProps.value = this.bindings[eleProps.name]
                            }
                            eleProps.time = new Date()
                            if(tagName==='input' || tagName==='textarea'){
                                eleProps.onInput = this.handleBindingChange.bind(this, eleProps.onInput)

                            }else {
                                eleProps.onChange = this.handleBindingChange.bind(this, eleProps.onChange)
                            }
                        }

                        if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') {
                            ['value', 'defaultValue'].forEach(key => {
                                if (eleProps[key]) {
                                    eleProps[key] = toFieldValue(eleProps[key])
                                }
                            })
                        }

                        if (eleProps.props && eleProps.props.$data) {
                            eleProps.props.data = Object.assign(propertyByPath(eleProps.props.$data, scope), eleProps.props.data)
                        }
                    }

                    /*if(/[¶|{]/.test(tagName)){
                        this.emitJsonError({message:`Invalid character in tag name ${tagName}`}, {loc: "tagname"})
                        tagName='div'
                    }*/

                    let eleType = JsonDom.components[tagName] || this.extendedComponents[tagName] || tagName

                    //eleProps.key = this.props.slug+key
                    eleProps.key = reactKey

                    if (t === 'Cms') {
                        // if we have a cms component in another cms component the location props gets not refreshed
                        // that's way we pass it directly to the reactElement as a prop
                        eleProps.user = this.props.user
                        eleProps.location = location
                        eleProps.history = history
                        eleProps._this = this
                        eleProps.inEditor = this.props.inEditor
                    }
                    if (key.startsWith('inHtmlComponent')) {
                        eleProps._key = key
                    }

                    if (editMode) {
                        eleProps._rootKey = this.props._key
                        eleProps._key = key
                        eleProps._this = this
                        eleProps._editmode = 'true'
                    }
                    if (className) {
                        eleProps.className = className + (eleProps.className ? ' ' + eleProps.className : '')
                    }
                    if (this.props.inlineEditorPreview && !this.props.inlineEditor && $inlineEditor !== false) {
                        // preview of an editor that is not started yet (e.g. GenericDataContent before the first
                        // hover): only the attribute the JsonDomHelper sets, so the editor styles look the same
                        // and nothing moves when the editor starts. No helper is mounted
                        eleProps._inlineeditor = 'true'
                    }
                    if (editMode &&
                        (($inlineEditor !== false && (!$inlineEditor || !isFalse($inlineEditor.if))) || _app_.JsonDom.inlineEditor === true) &&
                        _app_.JsonDom.inlineEditor !== false) {

                        if (this.props.inlineEditor || ($inlineEditor && $inlineEditor.mode === 'source')) {
                            eleProps._json = this.getJsonRaw(this.props, true)
                        }
                        if (eleProps._json) {
                            eleProps._dynamic = !this.props.publicEdit && this.props.dynamic
                            eleProps._tagName = tagName
                            eleProps._forceInlineEditor = isTrue(this.props.forceInlineEditor)
                            eleProps._inlineEditor = this.props.inlineEditor
                            eleProps._options = $inlineEditor && $inlineEditor.constructor === Object ? $inlineEditor : {}
                            eleProps._WrappedComponent = eleType
                            eleProps._scope = scope
                            eleProps._cmsActions = this.props.cmsEditorActions
                            eleProps._onTemplateChange = this.onTemplateChange.bind(this)
                            eleProps._onDataResolverPropertyChange = this.props.onDataResolverPropertyChange
                            eleProps._findSegmentInDataResolverByKeyOrPath = this.props.findSegmentInDataResolverByKeyOrPath
                            eleType = JsonDomHelper
                        }

                        if ($contentEditable) {
                            eleProps.contentEditable = true
                        }
                    }


                    // display only: a placeholder element (e.g. data-jb-slot="themenfelder") shows generated content,
                    // the template keeps the placeholder (prop slots = {attribute, values: {name: json}})
                    let slotContent = null
                    const slots = this.props.slots
                    if (slots && slots.values) {
                        const slotName = eleProps[slots.attribute || 'data-slot']
                        if (slotName !== undefined && slots.values[slotName]) {
                            slotContent = slots.values[slotName]
                        }
                    }

                    // $c without markup and entities (e.g. the cells of a big table): a plain text child instead of
                    // innerHTML - the same result, but the browser does not parse every cell as html fragment.
                    // Only for plain html tags outside the editor (contentEditable, ElementWatch keep innerHTML)
                    // never for style / script: their content is raw text, an escaped text child would change it
                    const plainTextContent = !slotContent && isPlainTextContent($c) && typeof eleType === 'string' &&
                        eleType !== 'style' && eleType !== 'script' &&
                        !$contentEditable && !$observe && !eleProps.inlineSvg && !this.props.editMode
                    if (($c || $toHtml) && !slotContent && !plainTextContent) {
                        eleProps.dangerouslySetInnerHTML = {__html: $c || (isString(c)?c.replace(/(?:\r\n|\r|\n)/g, '<br>'):'')}
                    }
                    if (_app_.JsonDom.elementWatch != false &&
                        (
                            (
                                ( eleType.name === 'SmartImage' || eleProps.inlineSvg) &&
                                eleProps.src &&
                                (!$observe || !isFalse($observe.if))
                            ) ||
                            ($observe && !isFalse($observe.if) && ($observe.waitVisible || $observe.initialClass))
                        ) &&
                        !(eleProps.loading==='lazy' && hasNativeLazyLoadSupport) &&
                        (!!window.IntersectionObserver || eleProps.inlineSvg)) {


                        h.push(React.createElement(
                            ElementWatch,
                            {
                                jsonDom: this,
                                key: reactKey,
                                _key: key,
                                scope,
                                tagName,
                                eleType,
                                eleProps,
                                c,
                                $c,
                                $observe: $observe || {}
                            }
                        ))
                    } else {

                        if(eleProps.id && t === 'img'){
                            // Add the id to the key to force React to re-render when the ID changes.
                            eleProps.key = eleProps.id + eleProps.key
                        }

                        h.push(React.createElement(
                            eleType,
                            eleProps,
                            slotContent ? this.parseRec(slotContent, key + '.slot', scope) :
                                (plainTextContent ? $c : $c || $toHtml ? null : this.parseRec(c, key, scope))
                        ))
                    }
                }
            }
        )
        return h
    }

    getScope(props) {
        const scope = this.scope
        if (this.updateScope) {
            if(this.updateScope.renewProps){
                delete scope.props
            }
            this.updateScope = false
            scope.page = {slug: props.slug, lang: _app_.lang, title: props.title ? props.title[_app_.lang] : ''}
            scope.user = props.user
            scope.editMode = props.editMode
            scope.inEditor = props.inEditor
            scope.inlineEditor = props.inlineEditor
            scope.dynamic = props.dynamic

            if (props.meta) {
                if (isString(props.meta)) {
                    const metaJson = JSON.parse(props.meta)
                    scope.PageOptions = metaJson.PageOptions
                    scope.PageExtensions = metaJson.PageExtensions
                } else {
                    scope.PageOptions = props.meta.PageOptions
                    scope.PageExtensions = props.meta.PageExtensions
                }
            }
            if (!scope.PageOptions) {
                scope.PageOptions = {}
            }

            scope.fetchingMore = false

            // add a refrence to the global app object
            //this.scope._app_ = _app_

            // add a reference of the bindings object
            scope.bindings = this.bindings

            this.addLocationToScope()
        }
        if(!scope.dynamic && scope.inEditor){
            // expose current scope for debugging purposes
            _app_.JsonDom.scope = {data:scope.data}
        }
        return scope
    }

    addLocationToScope() {
        const loc = window.location
        this.scope.pathname = loc.pathname
        this.scope.params = cleanContextParam(Util.extractQueryParams())
        this.scope.hashParams = (loc.hash ? cleanContextParam(Util.extractQueryParams(loc.hash.substring(1), {decodeURI: false})) : {})
    }

    getJson(props) {
        if (this.json) return this.json
        const {template} = props
        const scope = this.getScope(props)
        this.postRender = []
        const renderedTemplate = this.renderTemplate(template, scope)
        if(renderedTemplate) {
            try {
                /*
                 This is the modified version of the json (placeholder are replaced)
                 */
                this.json = JSON.parse(renderedTemplate)

                // an array root has no element of its own, which leaves the editor
                // without a drop target for the top level - wrap it in a container
                // that is only rendered in edit mode
                if (this.json && this.json.constructor === Array) {
                    this.json = {t: '#div', c: this.json}
                }
            } catch (e) {
                console.warn('getJson', template, e)
                this.error = {type: 'template parse', e, code: renderedTemplate}
            }
            if (_app_.ssr && props.style && this.json) {
                // add style
                if (this.json.constructor !== Array) this.json = [this.json]
                // $c (innerHTML), not c: preact-render-to-string (isolated mail rendering) escapes text children,
                // inside <style> that breaks the css (&amp; in urls, &quot; in attribute selectors)
                this.json.unshift({t: 'style', $c: preprocessCss(this.parseStyle(props))})
            }
        }
        return this.json
    }

    getJsonRaw(props, ignoreError) {
        if (this.jsonRaw) return this.jsonRaw
        const {template} = props
        if(!template){
            this.jsonRaw = {}
        }else {

            if (template.trim().startsWith('<')) {
                console.warn("Not supported for html content")
                return null
            }
            try {
                /*
                 jsonRaw is the unmodified json for editing
                 */
                this.jsonRaw = JSON.parse(template)

                // keep the same shape as getJson, otherwise the keys used for
                // rendering no longer match the json the editor works on
                if (this.jsonRaw && this.jsonRaw.constructor === Array) {
                    this.jsonRaw = {t: '#div', c: this.jsonRaw}
                }
            } catch (e) {
                console.log(e, template)
                if (!ignoreError) {
                    this.error = {type: 'template parse raw', e, code: template}
                } else {
                    this.jsonRaw = {}
                }
            }
        }
        return this.jsonRaw
    }


    renderPostRender() {
        // move elements to right place
        for (let i = 0; i < this.postRender.length; i++) {
            const item = this.postRender[i]
            const domElement = document.getElementById(item.id)
            if(domElement){
                render(
                    this.renderPart(item.component, item.id, this.scope),
                    domElement
                )
            }
        }
    }

    renderTemplate(str, scope) {
        // The code only depends on the template, the names of the scope keys and the slug (loc).
        // Keep it (and the compiled function) for the next render, so the preprocessing of the whole
        // template and the cache lookup with the full code as key are not repeated every time.
        const keyList = Object.keys(scope).join(','),
            loc = 'template-' + (this.props.slug || '')
        let memo = this._templateMemo
        if (!memo || memo.src !== str || memo.keys !== keyList || memo.loc !== loc) {
            memo = this._templateMemo = {src: str, keys: keyList, loc, code: buildTemplateCode(str, keyList), fn: undefined}
        }
        const code = memo.code
        try {
            if (!memo.fn) {
                // throws on syntax errors -> stays undefined
                memo.fn = compile(code, loc)
            }
            // Scope properties get destructed so they can be accessed directly by property name
            return withTemplateValues(scope, () => memo.fn.call({
                scope,
                parent: this.props._parentRef,
                Util,
                _t,
                // expose some attributes
                addToPostRender: this.addToPostRender,
                serverMethod: this.serverMethodTemplate,
                props: this.props
            })).replace(POST_TEMPLATE_REPLACE_REGEX, m => POST_TEMPLATE_REPLACEMENTS[m])

        } catch (e) {
            // es5 version as before, so line numbers in the error view still match
            const es5Code = DomUtil.toES5(code)
            this.error = {type: 'template render', e, code: es5Code, offset:3}
            this.emitJsonError(e, {loc: 'Template', codeSnippet: String(es5Code).slice(0, 500)})
            console.error('Error in renderTemplate', e)
        }
    }

    runJsEvent(name, async, ...args) {
        let finalArgs
        if (args.length) {
            finalArgs = args[0]
        } else {
            finalArgs = {}
        }
        let t = this.jsOnStack[name]
        if (!t && finalArgs._forceUpdate) {
            // create dummy event
            t = [() => {
            }]
        }
        const results = []
        if (t && t.length && !this.error) {
            for (let i = 0; i < t.length; i++) {
                const cb = t[i]
                if (cb) {
                    const callCb = () => {
                        if (finalArgs._forceUpdate) {
                            // call with little delay because onClick is triggered before onChange
                            setTimeout(() => {
                                this.refresh()
                            }, 0)
                        } else {
                            try {
                                results.push(cb(...args))
                            } catch (e) {
                                console.log(e, cb)
                                this.error = {type: `script event ${name}`, e, code: this.props.script, offset: 3}
                                if (async || this.props.inEditor) {
                                    this.forceUpdate()
                                }
                            }
                        }
                    }

                    if (async) {
                        setTimeout(callCb, 0)
                    } else {
                        callCb()
                    }

                }
            }
        }
        // pass event to components
        if (finalArgs._passEvent) {
            const parentRef = this.props._parentRef
            // apply / concat instead of spread: spread pulls the babel helpers for iterables into the main bundle
            const passEvent = (comp, eventArgs) => {
                results.push.apply(results, comp.runJsEvent.apply(comp, [name, async].concat(eventArgs)))
            }
            if (finalArgs._passEvent == 'all') {
                // to all components
                const comps = this.getAllComponents()
                const keys = Object.keys(comps)
                const newArgs = args.slice(0)
                newArgs[0] = Object.assign({}, newArgs[0], {_passEvent: false})
                for (let i = 0; i < keys.length; i++) {
                    const o = comps[keys[i]]
                    if (o.comp !== this) {
                        passEvent(o.comp, newArgs)
                    }
                }
            } else if (parentRef) {
                // to parents only
                passEvent(parentRef, args)
            }
        }
        return results
    }


    fetchMore = (callback, options={}) => {
        const scope = this.getScope(this.props)
        if (scope.fetchingMore || !this._ismounted) {
            return
        }
        if (!scope.params.page) {
            scope.params.page = !isNaN(scope.data.page)?scope.data.page:1
        }

        scope.params.page = parseInt(scope.params.page) + 1

        scope.fetchingMore = true
        if(options.parseTemplate) {
            this.json = null
        }
        this.forceUpdate()

        let query = ''
        const keys = Object.keys(scope.params)
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            if (query) query += '&'
            query += `${key}=${scope.params[key]}`
        }

        const meta = options.meta && options.meta!=='fetchMore'?options.meta:'{"isFetchMore":true}'

        this.props.onFetchMore({query, meta}, (res) => {
            let newData
            if (res.cmsPage && res.cmsPage.resolvedData) {
                newData = JSON.parse(res.cmsPage.resolvedData)
                scope.fetchingMore = false

                if(options.merge !== false) {

                    if(options.ignoreKeys){
                        options.ignoreKeys.forEach(key=>{
                            delete newData[key]
                        })
                    }

                    this.resolvedDataJson = deepMergeOptional({concatArrays: true}, this.resolvedDataJson, newData)

                    if (this._ismounted) {
                        if (options.parseTemplate) {
                            this.json = null
                        }
                        this.props.updateResolvedData({json: this.resolvedDataJson})
                        this.forceUpdate()
                    }
                }
            }
            if (callback && callback.constructor === Function) {
                callback(newData)
            }
        })
    }

    serverMethod = (name, args, cb) => {
        const promise = this.props.serverMethod(name, args)
        if (cb) {
            promise.then(cb).catch(cb)
            return
        }
        return promise
    }

    serverMethodTemplate = (name, args) => {
        const key = 'serverMethod' + JsonDom.instanceCounter
        let msg
        if (this.props) {
            JsonDom.instanceCounter++
            this.props.serverMethod(name, args)
                .then((response) => {
                    Util.$('#' + key).innerHTML = response.data.cmsServerMethod.result
                }).catch((error) => {
                    Util.$('#' + key).innerHTML = JSON.stringify(error)
                })
            msg = '...'
        }else{
            msg = 'not mounted'
        }
        return `<div id='${key}'>${msg}</div>`
    }


    addToPostRender = (component) => {
        const id = 'inHtmlComponent' + this.postRender.length
        this.postRender.push({component, id})
        return `<div id='${id}'></div>`
    }

    on = (keys, cb) => {
        if (keys.constructor !== Array) {
            keys = [keys]
        }
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i]
            const keyLower = key.toLowerCase()
            if (!this.jsOnStack[keyLower]) this.jsOnStack[keyLower] = []
            this.jsOnStack[keyLower].push(cb)
        }
    }

    getLocal = (key, def) => {
        if (_app_.noStorage) return def
        const value = localStorage.getItem(key)
        if (value) {
            return  parseOrElse(value)
        }
        return def
    }
    setLocal = (key, value) => {
        if (!_app_.noStorage) {
            localStorage.setItem(key, JSON.stringify(value))
        }
    }
    getRootComponent = () => {
        let p = this, root
        while (p) {
            root = p
            p = p.props._parentRef
        }
        return root
    }
    getAllComponents = () => {
        const jsGetComponentRec = (comp, data) => {
            if (comp && comp.componentRefs) {
                Object.assign(data, comp.componentRefs)
                const keys = Object.keys(comp.componentRefs)
                for (let i = 0; i < keys.length; i++) {
                    jsGetComponentRec(comp.componentRefs[keys[i]].comp, data)
                }

            }
            return data
        }
        const root = this.getRootComponent()
        const data = {root:{comp:root,id:root.instanceId}}
        jsGetComponentRec(root, data)
        return data
    }
    getComponent = (id) => {
        if (id) {
            const comps = this.getAllComponents()

            if (comps[id]) {
                return comps[id].comp
            }
        }
        return null
    }

    setStyle = (style, preprocess, id) => {
        if (!id && this._inRender) {
            // setStyle from a page script during the render without id (e.g. core/hamburger_menu in beforerender):
            // before, every render added another <style> tag (preprocessed again, never removed while the
            // component lives). The n-th call of a render now always writes the same tag.
            // Calls outside of the render (mount, update, click, ...) keep adding a tag as before
            id = 'jsondom-style-' + this.instanceId + '-' + (this._setStyleCount = (this._setStyleCount || 0) + 1)
        }
        const existing = id && !_app_.ssr && document.getElementById(id)
        if (existing && existing._lunucStyleSrc === style && existing._lunucStylePreprocess === !!preprocess &&
            existing.dataset.jsonDomId && existing.dataset.jsonDomId.split(' ').indexOf(this.instanceId + '') >= 0) {
            // same style as already in the tag: no preprocessing and no change of the stylesheet (style recalculation)
            delete existing.dataset.jsonDomIdDelete
            return
        }
        DomUtil.createAndAddTag('style', 'head', {
            textContent: preprocess ? preprocessCss(style) : style,
            data: {jsonDomId: this.instanceId, jsonDomIdDelete: undefined},
            id
        })
        const tag = id && !_app_.ssr && document.getElementById(id)
        if (tag) {
            tag._lunucStyleSrc = style
            tag._lunucStylePreprocess = !!preprocess
        }
    }

    addMetaTag = (name, content) => {

        let attr
        if (name.constructor !== Object) {
            attr = {name, content}
        } else {
            attr = name
        }
        attr.data = {jsonDomId: this.instanceId}
        if(!attr.id) {
            attr.id = `metaTag${name}`
        }
        DomUtil.createAndAddTag('meta', 'head', attr)
    }

    refresh = (id, runScript) => {
        if (id === true) {
            runScript = true
            id = null
        }

        let nodeToRefresh
        if (id) {
            nodeToRefresh = this.getComponent(id)
        } else {
            // if no id is defined select the current dom
            nodeToRefresh = this
        }

        if (nodeToRefresh) {
            nodeToRefresh.json = null
            if (runScript) {
                nodeToRefresh.runScript = true
            }
            if (!nodeToRefresh._ismounted) {
                console.warn(`Component ${id} is not mounted`, nodeToRefresh)
                return false
            }
            nodeToRefresh.forceUpdate()
        } else {
            console.warn(`Component ${id} does not exist`, nodeToRefresh)
        }
    }

    reloadData = (props) => {
        this.reload(props,{extendData:true})
    }

    reload = (props, refetchOptions) => {
        setTimeout(()=> {

            this.props.refetch({_props:deepMerge({$: {}}, this.scope.props, props)}, refetchOptions)

        },0)
    }

    show404 = () =>{
        DomUtil.noIndexNoFollow()
        this.stopRendering = true
        redirectTo404()
    }

}


export default JsonDom
