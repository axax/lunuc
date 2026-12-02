/*
 <link> tags for the head of the initial html of a page (parseAndSendFile in file.mjs).

 The page is rendered by the client: without a hint the browser finds the main image of the page
 (LCP) and the web font css only after the main bundle has loaded and the page has been rendered.
 With the tags in the html it requests them in parallel to the main bundle.

 - SmartImage of the page template with fetchpriority="high" -> preload of the url the client
   requests for it (Util.getImageObject), with high priority
 - slider (element slider) with data-fetchpriority="high" -> the same for its first image, if the
   order of the slides is fixed (not randomized)
 - <link rel="preload"> / <link rel="preconnect"> of the page template -> the same tag in the head.
   For an image the template only knows at runtime
 - Google Fonts imported in a style (@import url(https://fonts.googleapis.com/...)) -> preload of the
   css and preconnect to the host of the font files. The style is only added by the client and is
   applied only once its @import has loaded - without the preload the chain html -> css -> font file
   only starts then

 Only elements that are always rendered with fixed values are used: nothing below
 $for / $loop / $if / $is / $ifexist, no placeholders (${...}, $.x{...}, ###) in the values.
 */
import Util, {RESPONSIVE_BREAKPOINTS, RESPONSIVE_MAX_WIDTH} from '../../client/util/index.mjs'
import {isDynamicValue} from '../../extensions/cms/util/cmsIncludes.mjs'

// a preload with high priority competes with the main bundle - only worth it for the few elements
// above the fold
const MAX_TEMPLATE_LINKS = 3
const MAX_FONT_CSS = 2

// keys that make the rendering of an element (and its children) depend on the scope
const CONDITIONAL_KEYS = ['$for', '$loop', '$if', '$is', '$ifexist']

// rel of a <link> of the template that is taken into the head (hints only, nothing that changes the page)
const LINK_RELS = ['preload', 'preconnect']
// attributes of such a <link> (prop -> html attribute)
const LINK_ATTRIBUTES = {
    href: 'href', as: 'as', type: 'type', media: 'media',
    crossorigin: 'crossorigin', crossOrigin: 'crossorigin',
    fetchpriority: 'fetchpriority', fetchPriority: 'fetchpriority',
    imagesrcset: 'imagesrcset', imageSrcSet: 'imagesrcset',
    imagesizes: 'imagesizes', imageSizes: 'imagesizes'
}

// for a style and for the json text of a cmsPage response (quotes escaped as \").
// No indexOf('fonts.googleapis.com') before it: the regex alone is faster on long texts
const RE_GOOGLE_FONTS_IMPORT = /@import\s*(?:url\(\s*)?\\?["']?(https:\/\/fonts\.googleapis\.com\/css2?\?[^"'\\\s)]+)/g

const escapeAttribute = value => Util.safeTags(String(value)).replace(/"/g, '&quot;')

// start of the style in the json text of a cmsPage response
const JSON_STYLE_START = '"style":"'

// Is the @import at index a statement of the css itself? Not if it is commented out or part of a
// javascript expression of the style (e.g. ${isLighthouse ? '' : "@import url(...)"}).
// text: a style or the json text of a cmsPage response (line breaks and tabs escaped)
const isCssStatement = (text, index) => {
    if (text.lastIndexOf('/*', index) > text.lastIndexOf('*/', index)) {
        return false
    }
    let i = index - 1
    while (i >= 0 && (text[i] === ' ' || text[i] === '\t' || (text[i] === 't' && text[i - 1] === '\\'))) {
        i -= text[i] === 't' ? 2 : 1
    }
    if (i < 0) {
        return true
    }
    const c = text[i]
    return c === '\n' || c === '\r' || c === ';' || c === '}' ||
        ((c === 'n' || c === 'r') && text[i - 1] === '\\') ||
        (c === '/' && text[i - 1] === '*') ||
        text.startsWith(JSON_STYLE_START, i - JSON_STYLE_START.length + 1)
}

/* quick check before a template is parsed: can it contain anything for findTemplatePreloadLinks? */
export const mayContainPreloadLinks = template =>
    template.indexOf('fetchpriority') >= 0 || template.indexOf('fetchPriority') >= 0 ||
    template.indexOf('"preload"') >= 0 || template.indexOf('"preconnect"') >= 0

// image value of a SmartImage reduced to what its url is built of, null if the url is not fixed
const smartImageSource = (src, options) => {
    if (!src || isDynamicValue(typeof src === 'string' ? src : JSON.stringify(src)) ||
        (options && isDynamicValue(JSON.stringify(options)))) {
        return null
    }
    let image = src
    if (typeof image === 'string' && (image.startsWith('{') || image.startsWith('['))) {
        try {
            image = JSON.parse(image)
        } catch (e) {
            return null
        }
    }
    if (Array.isArray(image)) {
        image = image[0]
    }
    if (image && typeof image === 'object') {
        if (image._localized || (!image._id && !image.src) ||
            (typeof image.mimeType === 'string' && !image.mimeType.startsWith('image/'))) {
            // the url depends on the language / no media / a video is no image
            return null
        }
        // only what the url is built of (the alt text would need the translations of the client)
        image = {_id: image._id, name: image.name, src: image.src}
    } else if (typeof image !== 'string') {
        return null
    }
    return image
}

const imageUrl = (image, options) => {
    try {
        const url = Util.getImageObject(image, options).src
        return url && !url.startsWith('data:') ? url : null
    } catch (e) {
        return null
    }
}

const preloadImageTag = (url, media) =>
    `<link rel="preload" as="image" href="${escapeAttribute(url)}" fetchpriority="high"${media ? ` media="${media}"` : ''}>`

// Responsive image (resize.responsive / 'auto'): the client picks the width from window.innerWidth
// (Util.getImageObject) - one preload per breakpoint with a media query for the same window widths
const responsivePreloadTags = (image, options) => {
    const resize = options.resize
    const ranges = []
    let min = 0
    for (const bp of RESPONSIVE_BREAKPOINTS.concat(Infinity)) {
        // same calculation as in Util.getImageObject
        let w = bp === Infinity ? RESPONSIVE_MAX_WIDTH : bp, h
        if (resize.width < w) {
            w = resize.width
        }
        if (resize.minWidth > w) {
            w = resize.minWidth
        }
        if (resize.width && resize.height) {
            h = Math.ceil((w / resize.width) * resize.height)
        }
        const url = imageUrl(image, {...options, resize: {width: w, height: h}})
        if (!url) {
            return null
        }
        const last = ranges[ranges.length - 1]
        if (last && last.url === url) {
            last.max = bp
        } else {
            ranges.push({url, min, max: bp})
        }
        min = bp + 1
    }
    return ranges.map(({url, min, max}) => preloadImageTag(url, ranges.length === 1 ? '' :
        [min > 0 ? `(min-width: ${min}px)` : '', max !== Infinity ? `(max-width: ${max}px)` : ''].filter(Boolean).join(' and '))).join('')
}

// the <link> of a template element with rel preload / preconnect, null if a value is not fixed
const templateLinkTag = (p) => {
    if (LINK_RELS.indexOf(p.rel) < 0 || !(p.href || p.imagesrcset || p.imageSrcSet) ||
        (p.rel === 'preload' && !p.as)) {
        // a preload without "as" is ignored by the browser
        return null
    }
    let tag = `<link rel="${p.rel}"`
    const added = {}
    for (const key in p) {
        const name = LINK_ATTRIBUTES[key], value = p[key]
        if (!name || added[name] || value === undefined || value === null || value === false) {
            continue
        }
        if ((typeof value !== 'string' && typeof value !== 'number' && value !== true) || isDynamicValue(value)) {
            return null
        }
        added[name] = true
        tag += value === true || value === '' ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`
    }
    return tag + '>'
}

// preload tag(s) of a SmartImage with the image value src and the props p
const smartImagePreloadTags = (src, p) => {
    if (p.inlineSvg) {
        return null
    }
    const image = smartImageSource(src, p.options)
    if (!image) {
        return null
    }
    const resize = p.options && p.options.resize
    if (resize && (resize === 'auto' || resize.responsive)) {
        return resize === 'auto' ? null : responsivePreloadTags(image, p.options)
    }
    const url = imageUrl(image, p.options)
    return url ? preloadImageTag(url) : null
}

// first SmartImage below node (its template in the loop of a slider)
const findSmartImage = (node) => {
    if (!node || typeof node !== 'object') {
        return null
    }
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
            const found = findSmartImage(node[i])
            if (found) {
                return found
            }
        }
        return null
    }
    if (node.t === 'SmartImage') {
        return node.p && typeof node.p === 'object' ? node : null
    }
    return findSmartImage(node.$for ? node.$for.c : node.c)
}

const SLIDER_DATA_KEY = '__sliderData'

// Element slider (baseElements.mjs): the slides are in $set __sliderData, the first slide is shown
// first - unless the order is random (chunkOptions.randomize, Util.chunkArray)
const sliderPreloadTags = (node) => {
    const sliderData = Array.isArray(node.$set) && node.$set.find(e => e && e.key === SLIDER_DATA_KEY)
    if (!sliderData || !Array.isArray(sliderData.value) || !sliderData.value[0] ||
        (sliderData.chunkOptions && sliderData.chunkOptions.randomize)) {
        return null
    }
    const image = findSmartImage(node.c)
    return image ? smartImagePreloadTags(sliderData.value[0].image, image.p) : null
}

const elementPreloadLink = (node) => {
    const {t, p} = node
    if (typeof t !== 'string' || !p || typeof p !== 'object') {
        return null
    }
    const tagName = t.split('.')[0]
    if (tagName === 'SmartImage') {
        // only images that are marked as important - the same images ElementWatch renders right away
        return (p.fetchpriority || p.fetchPriority) === 'high' ? smartImagePreloadTags(p.src, p) : null
    }
    if (p['data-element-key'] === 'slider') {
        return p['data-fetchpriority'] === 'high' ? sliderPreloadTags(node) : null
    }
    return tagName === 'link' ? templateLinkTag(p) : null
}

/**
 * <link> tags for the head from a page template
 * @param json parsed template
 * @returns {Array<String>} at most MAX_TEMPLATE_LINKS tags
 */
export const findTemplatePreloadLinks = (json) => {
    const links = []
    const walk = (node) => {
        if (links.length >= MAX_TEMPLATE_LINKS || !node || typeof node !== 'object') {
            return
        }
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) {
                walk(node[i])
            }
            return
        }
        for (let i = 0; i < CONDITIONAL_KEYS.length; i++) {
            if (node[CONDITIONAL_KEYS[i]] !== undefined) {
                return
            }
        }
        if (typeof node.t === 'string' && isDynamicValue(node.t)) {
            return
        }
        const link = elementPreloadLink(node)
        if (link && links.indexOf(link) < 0) {
            links.push(link)
        }
        walk(node.c)
    }
    walk(json)
    return links
}

/**
 * Urls of the Google Fonts css imported in a text
 * @param text a style or the json text of a cmsPage response (other values: none)
 * @returns {Array<String>} at most MAX_FONT_CSS
 */
export const findFontCssUrls = (text) => {
    const urls = []
    if (typeof text === 'string') {
        for (const match of text.matchAll(RE_GOOGLE_FONTS_IMPORT)) {
            if (isCssStatement(text, match.index) && urls.indexOf(match[1]) < 0) {
                urls.push(match[1])
                if (urls.length >= MAX_FONT_CSS) {
                    break
                }
            }
        }
    }
    return urls
}

// The json text of a preloaded component (usually the layout) is new on every request and long
// (~130 KB for the layout of a site, one scan ~20-40 µs), but its style rarely changes. So it is
// scanned at most every COMPONENT_FONTS_TTL_MS per component - a changed import is in the head
// after that time at the latest (it is only a hint). key: host + slug of the component
const COMPONENT_FONTS_TTL_MS = 60000
const COMPONENT_FONTS_MAX_ENTRIES = 2000
const componentFontCache = new Map()

// content: json text or its bytes (decoded only when it is scanned)
export const componentFontCssUrls = (key, content) => {
    const now = Date.now()
    let entry = componentFontCache.get(key)
    if (!entry || entry.expires < now) {
        if (!entry && componentFontCache.size >= COMPONENT_FONTS_MAX_ENTRIES) {
            // bounded, the oldest entry is removed first
            componentFontCache.delete(componentFontCache.keys().next().value)
        }
        const text = Buffer.isBuffer(content) ? content.toString('utf8') : content
        entry = {urls: findFontCssUrls(text), expires: now + COMPONENT_FONTS_TTL_MS}
        componentFontCache.set(key, entry)
    }
    return entry.urls
}

/**
 * Preload of the Google Fonts css and preconnect to the host of the font files
 * @param {Array<String>} urls css urls (findFontCssUrls), duplicates are left out
 * @returns {String} html, empty without urls
 */
export const fontPreloadLinks = (urls) => {
    const added = []
    let html = ''
    for (let i = 0; i < urls.length && added.length < MAX_FONT_CSS; i++) {
        if (added.indexOf(urls[i]) < 0) {
            added.push(urls[i])
            html += `<link rel="preload" as="style" href="${escapeAttribute(urls[i])}">`
        }
    }
    // the font files are loaded with cors -> crossorigin, otherwise the connection is not reused
    return html && '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' + html
}
