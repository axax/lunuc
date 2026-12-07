/**
 * Object with helper methods for jsonDom handling
 */
import DomUtilAdmin from '../../../client/util/domAdmin.mjs'
import {getComponentByKey} from './jsonDomUtilClient'
export {getComponentByKey}

const newGenId = () => 'genid_' + Math.random().toString(36).slice(2, 11)

const escapeRegExp = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ids of an element that must be unique on the page (they link parts of the element, e.g. the images of a gallery
// with its lightbox: data-gallery-id, props.galleryId and the id galleryLightbox<id> of the lightbox component)
const UNIQUE_ID_PROPS = ['data-gallery-id']

const collectUniqueIds = (json, ids = new Set()) => {
    if (json && typeof json === 'object') {
        if (Array.isArray(json)) {
            json.forEach(item => collectUniqueIds(item, ids))
        } else {
            if (json.p && typeof json.p === 'object') {
                UNIQUE_ID_PROPS.forEach(prop => {
                    const id = json.p[prop]
                    if (id && typeof id === 'string' && id !== '__uid__') {
                        ids.add(id)
                    }
                })
            }
            for (const k in json) {
                collectUniqueIds(json[k], ids)
            }
        }
    }
    return ids
}

/*
 * Copy of a component that is inserted a second time (copy, paste): returns a deep clone with new
 * translation keys (unless keepTrKey) and new unique ids (always: two elements with the same id would
 * share e.g. the lightbox)
 */
export const cloneComponentWithNewKeys = (component, {keepTrKey} = {}) => {
    let sourceStr = JSON.stringify(component)
    const keys = []
    if (!keepTrKey) {
        // Search for translation key and replace with newly generated one
        DomUtilAdmin.findProperties(component, 'trKey').forEach(({element}) => {
            keys.push(element.trKey)
        })
    }
    collectUniqueIds(component).forEach(id => keys.push(id))
    new Set(keys).forEach(oldKey => {
        if (oldKey && typeof oldKey === 'string') {
            sourceStr = sourceStr.replace(new RegExp(escapeRegExp(oldKey), 'g'), newGenId())
        }
    })
    return JSON.parse(sourceStr)
}

/*
 * newKeys: the component is a copy (copy, paste) -> it is cloned with new translation keys and new unique ids
 * keepTrKey: with newKeys, the translation keys are kept (the unique ids are still renewed)
 * without newKeys the component is inserted as it is (e.g. moving an element: the same object is removed afterwards)
 */
export const addComponent = ({key, json, index, component, newKeys, keepTrKey}) => {
    const subJson = getComponentByKey(key, json)
    if (subJson) {
        let c
        if (subJson.constructor === Array) {
            c = subJson
        } else {
            c = subJson['c']
            if (!c) {
                c = []
            } else if (c.constructor === Object) {
                c = [c]
            } else if (c.constructor === String) {
                c = [{c}]
            }
        }
        if (!component) {
            component = {'c': 'new component'}
        } else if (newKeys) {
            component = cloneComponentWithNewKeys(component, {keepTrKey})
        }
        if (isNaN(index) || index < 0) {
            index = c.length
        }
        c.splice(index, 0, component)

        if (subJson.constructor !== Array) {
            subJson.c = c
        }
    }
    return subJson
}

export const getParentKey = (key) => {
    return key.substring(0, key.lastIndexOf('.'))
}

export const removeComponent = (key, json) => {
    const parentKey = getParentKey(key)
    const parent = getComponentByKey(parentKey, json),
        child = getComponentByKey(key, json)
    if (parent && child) {
        let c = parent.constructor === Array ? parent : parent['c']
        if (c.constructor !== Array) {
            c = ''
        } else {
            c.splice(c.indexOf(child), 1)
        }

        if (c.constructor === Array && c.length === 0) {
            c = ''
        }

        parent.c = c
        return true
    } else {
        console.warn(`Can't remove component ${key}`)
    }

    return false
}


export const copyComponent = (key, json, options = {}) => {

    const source = getComponentByKey(key, json)

    if (source) {
        const parentKey = getParentKey(key)
        let index = parseInt(key.substring(key.lastIndexOf('.') + 1))
        if (isNaN(index)) {
            index = -1
        } else {
            index++
        }
        // always a copy with new unique ids, the translation keys are only kept with the option keepTrKey
        addComponent({key: parentKey, json, index, component: source, newKeys: true, keepTrKey: !!options.keepTrKey})
        return true
    }
    return false
}


export const isTargetAbove = (sourceKey, targetKey) => {
    let isTargetAbove = true
    const sourceKeyParts = sourceKey.split('.')
    const targetKeyParts = targetKey.split('.')
    for (let i = 0; i < sourceKeyParts.length; i++) {
        if (i > targetKeyParts.length) {
            break
        }
        if (sourceKeyParts[i] === targetKeyParts[i]) {
            continue
        }
        const posSource = parseInt(sourceKeyParts[i]),
            posTarget = parseInt(targetKeyParts[i])

        if (posTarget > posSource) {
            isTargetAbove = false
            break
        }
    }
    return isTargetAbove
}

export const recalculatePixelValue = (currentValue='', newValue, currentValuePx) => {
    if (currentValue.endsWith('vh')) {
        newValue = `${(parseFloat(newValue) / window.innerHeight * 100).toFixed(2)}vh`
    } else if (currentValue.endsWith('rem')) {
        newValue = `${(parseFloat(newValue) / 16).toFixed(2)}rem`
    } else if (currentValue.startsWith('calc(') && currentValue.endsWith(')')) {
        // Remove whitespace and validate calc string
        const valueWithoutWhitespace = currentValue.replace(/\s/g, '')

        // Extract the expression inside calc()
        let expression = valueWithoutWhitespace.slice(5, -1)

        // Find and sum existing pixel values
        let totalPixels = parseFloat(newValue) - parseFloat(currentValuePx)
        const pixelRegex = /([+-]?\d*\.?\d+px)/g
        const pixelMatches = expression.match(pixelRegex) || []

        pixelMatches.forEach(px => {
            totalPixels += parseFloat(px)
            expression = expression.replace(px, '')
        })

        // Clean up expression (remove empty + or - signs)
        expression = expression.replace(/[+-]$/, '').replace(/\+-/, '-').replace(/--/, '+').replace(/\+\+/, '+')

        // Build new expression
        let newExpression = expression
        if (newExpression && totalPixels !== 0) {
            newExpression += totalPixels >= 0 ? '+' : ''
            newExpression += Math.round(parseFloat(totalPixels) * 100) / 100 + 'px'
        } else if (totalPixels !== 0) {
            newExpression = Math.round(parseFloat(totalPixels) * 100) / 100 + 'px'
        }

        // Add spaces around + and - signs
        if (newExpression) {
            newExpression = newExpression.replace(/([+-])/g, ' $1 ')
            newExpression = newExpression.replace(/\s+/g, ' ').trim()
            return `calc(${newExpression})`
        }
        return '0px'

    } else {
        newValue = Math.round(parseFloat(newValue) * 100) / 100 + 'px'
    }
    return newValue
}

/**
 * Part of a node that is really visible: its rect clipped to the viewport and
 * shrunk by fixed overlays that do not belong to the node (e.g. the app bar and
 * the console bar of the cms editor). Found by probing with elementFromPoint,
 * so it works without knowing the overlays. Used for components larger than the
 * viewport (layout), whose own box lies mostly off screen.
 */
export const getVisibleRect = (node) => {
    const rect = node.getBoundingClientRect()
    let top = Math.max(rect.top, 0),
        left = Math.max(rect.left, 0),
        bottom = Math.min(rect.bottom, window.innerHeight),
        right = Math.min(rect.right, window.innerWidth)

    if (bottom <= top || right <= left) {
        return {top, left, width: 0, height: 0}
    }

    const STEP = 4, MAX = 400
    const inside = (x, y) => {
        const el = document.elementFromPoint(x, y)
        return !!el && (el === node || node.contains(el))
    }
    const midX = (left + right) / 2
    let t = top
    while (t < bottom && t - top < MAX && !inside(midX, t + 1)) t += STEP
    let b = bottom
    while (b > t && bottom - b < MAX && !inside(midX, b - 1)) b -= STEP
    const midY = (t + b) / 2
    let l = left
    while (l < right && l - left < MAX && !inside(l + 1, midY)) l += STEP
    let r = right
    while (r > l && right - r < MAX && !inside(r - 1, midY)) r -= STEP

    return {top: t, left: l, width: Math.max(0, r - l), height: Math.max(0, b - t)}
}

export const getHighlightPosition = (node)=>  {
    let childMaxTop = 0,
        childMaxLeft = 0,
        childMinTop = Infinity,
        childMinLeft = Infinity,
        allAbs = node.childNodes.length>0
    // children without their margins: used when the node has a box of its own (not only absolute children).
    // A margin of a child (e.g. margin-bottom of the root element of a component) can collapse through the
    // node and lie outside of it - with that space in the highlight the pointer leaves the element (mouseout)
    // while it is still inside the frame, and the highlight disappears before the bottom is reached
    let rectMaxTop = 0,
        rectMaxLeft = 0,
        rectMinTop = Infinity,
        rectMinLeft = Infinity

    if(node.tagName==='SELECT') {
        allAbs=false
    }else{
        for (const childNode of node.childNodes) {

            if (childNode.nodeType === Node.ELEMENT_NODE) {
                const style = window.getComputedStyle(childNode)
                if (style.position === 'fixed') {
                    // not part of the layout of this node: e.g. the editor chrome of a child
                    // (highlighter, toolbar, viewport frame) which is rendered inside the element
                    // with viewport coordinates and would stretch the box over the whole screen
                    allAbs = false
                    continue
                }
                if (style.display !== 'none' && style.opacity > 0) {
                    const rect = childNode.getBoundingClientRect()
                    const marginLeft = parseFloat(style.marginLeft);
                    const marginRight = parseFloat(style.marginRight);
                    const marginTop = parseFloat(style.marginTop);
                    const marginBottom = parseFloat(style.marginBottom);

                    const rectMargin = {
                        left: rect.left - marginLeft,
                        top: rect.top - marginTop,
                        right: rect.right + marginRight,
                        bottom: rect.bottom + marginBottom,
                        width: rect.width + marginLeft + marginRight,
                        height: rect.height + marginTop + marginBottom
                    };

                    childMinLeft = Math.min(rectMargin.left, childMinLeft)
                    childMaxLeft = Math.max(rectMargin.left + (rectMargin.width ?? 0), childMaxLeft)
                    childMinTop = Math.min(rectMargin.top, childMinTop)
                    childMaxTop = Math.max(rectMargin.top + (rectMargin.height ?? 0), childMaxTop)
                    rectMinLeft = Math.min(rect.left, rectMinLeft)
                    rectMaxLeft = Math.max(rect.right, rectMaxLeft)
                    rectMinTop = Math.min(rect.top, rectMinTop)
                    rectMaxTop = Math.max(rect.bottom, rectMaxTop)
                } else {
                    allAbs = false
                }
                if (style.position !== 'absolute') {
                    allAbs = false
                }
            } else {
                allAbs = false
            }
        }
    }

    if(!allAbs) {
        const rect = node.getBoundingClientRect()
        childMinLeft = Math.min(rect.left, rectMinLeft)
        childMaxLeft = Math.max(rect.left + (rect.width ?? 0), rectMaxLeft)
        childMinTop = Math.min(rect.top, rectMinTop)
        childMaxTop = Math.max(rect.top + (rect.height ?? 0), rectMaxTop)
    }

    const computedStyle = window.getComputedStyle(node)
    return {
        hovered: true,
        height: childMaxTop - childMinTop,
        width: childMaxLeft - childMinLeft,
        top: childMinTop,
        left: childMinLeft,
        marginBottom: computedStyle.marginBottom
    }
}


/*
 * Overlays (highlighter, toolbar) of elements that scroll with the page are positioned ABSOLUTE in
 * document coordinates instead of FIXED in viewport coordinates. The browser then scrolls them together
 * with the content (on the compositor) - a fixed overlay was moved by JS one or more frames after the
 * content had already scrolled, so it lagged behind and "swam" while scrolling fast.
 * Elements inside a fixed / sticky container (dialogs, sticky headers) keep the fixed overlay: they do
 * not move with the document.
 */
let originProbe = null
// viewport position of the origin of an absolutely positioned child of body (its containing block)
export const getDocumentOrigin = () => {
    if (!originProbe || !originProbe.isConnected) {
        originProbe = document.createElement('div')
        originProbe.setAttribute('aria-hidden', 'true')
        originProbe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;margin:0;padding:0;border:0;visibility:hidden;pointer-events:none'
        document.body.appendChild(originProbe)
    }
    const r = originProbe.getBoundingClientRect()
    return {top: r.top, left: r.left}
}

export const hasFixedAncestor = (node) => {
    let el = node
    while (el && el.nodeType === Node.ELEMENT_NODE && el !== document.body && el !== document.documentElement) {
        const pos = window.getComputedStyle(el).position
        if (pos === 'fixed' || pos === 'sticky') {
            return true
        }
        el = el.parentElement
    }
    return false
}

/*
 * getHighlightPosition plus what the overlay needs to be positioned in document coordinates.
 * The origin is measured at the same moment as the position, so state.top - state.originTop is
 * the document position no matter when react renders it.
 */
export const getHighlightState = (node) => {
    const pos = getHighlightPosition(node)
    const fixedAnchor = hasFixedAncestor(node)
    const origin = fixedAnchor ? {top: 0, left: 0} : getDocumentOrigin()
    pos.fixedAnchor = fixedAnchor
    pos.originTop = origin.top
    pos.originLeft = origin.left
    return pos
}

const roundPx = v => Math.round(v * 100) / 100

let rafPending = false
let scrollEndTimeout = null

/**
 * Scroll needs a cheap path: rAF throttled and without the aftershock,
 * otherwise every scroll event schedules 26 additional reflows.
 * Registered with capture:true so scrolling containers are covered too.
 */
export const highlighterScrollHandler = (e) => {
    // window scroll: overlays anchored to the document move by themselves, only the fixed ones
    // (dialog, sticky container) have to follow. Once scrolling has stopped everything is
    // re-measured once (e.g. content that moved by a scroll effect).
    // (scrolling of the viewport is dispatched on document; a body or element that scrolls by itself is not covered)
    const windowScroll = !!e && e.target === document
    clearTimeout(scrollEndTimeout)
    scrollEndTimeout = setTimeout(() => highlighterHandler(null, null, true), 120)
    if (rafPending) {
        return
    }
    rafPending = true
    requestAnimationFrame(() => {
        rafPending = false
        highlighterHandler(e, null, true, windowScroll)
    })
}

/**
 * first element matching the selector in the nearest ancestor of `el` that contains one
 */
const findClosestBySelector = (el, selector) => {
    let parent = el.parentElement
    while (parent) {
        const found = parent.querySelector(selector)
        if (found) {
            return found
        }
        parent = parent.parentElement
    }
    return null
}

/*
 * Elements that currently have a highlighter are watched for size changes, so the frame grows and shrinks
 * with them (new line in a contentEditable, image loaded, ...). The MutationObserver of JsonDomHelper only
 * covers [data-layout-content], not e.g. a CmsEditor field in a dialog, and does not see plain text edits.
 */
let resizeObserver = null
const observedNodes = new Set()
const syncResizeObserver = (nodes) => {
    if (typeof ResizeObserver === 'undefined') {
        return
    }
    if (!resizeObserver) {
        // deferred to the next frame (one per frame) to avoid ResizeObserver loop errors
        let rafId = 0
        resizeObserver = new ResizeObserver(() => {
            if (rafId) return
            rafId = requestAnimationFrame(() => {
                rafId = 0
                highlighterHandler(null, null, true)
            })
        })
    }
    observedNodes.forEach(node => {
        if (!nodes.has(node)) {
            resizeObserver.unobserve(node)
            observedNodes.delete(node)
        }
    })
    nodes.forEach(node => {
        if (!observedNodes.has(node)) {
            resizeObserver.observe(node)
            observedNodes.add(node)
        }
    })
}

/*
 * Visible area of a node inside its scrolling ancestors (e.g. the content of a dialog), in viewport coordinates.
 * The editor chrome (highlighter, toolbar) is position: fixed and would otherwise be drawn over the
 * dialog title or outside the dialog while the content is scrolled.
 */
const getScrollClipRect = node => {
    let el = node.parentElement, clip = null
    while (el && el !== document.body && el !== document.documentElement) {
        const style = window.getComputedStyle(el)
        if (/(auto|scroll|overlay)/.test(style.overflowY + ' ' + style.overflowX)) {
            const r = el.getBoundingClientRect()
            clip = clip ? {
                top: Math.max(clip.top, r.top), left: Math.max(clip.left, r.left),
                bottom: Math.min(clip.bottom, r.bottom), right: Math.min(clip.right, r.right)
            } : {top: r.top, left: r.left, bottom: r.bottom, right: r.right}
        }
        el = el.parentElement
    }
    return clip
}

// clips a fixed element (incl. its overflowing children like labels) to the given viewport rect
const applyScrollClip = (el, clip, top, left) => {
    if (!clip) {
        if (el.style.clipPath) {
            el.style.clipPath = ''
        }
        return
    }
    const t = clip.top - top, l = clip.left - left, b = clip.bottom - top, r = clip.right - left
    el.style.clipPath = `polygon(${l}px ${t}px, ${r}px ${t}px, ${r}px ${b}px, ${l}px ${b}px)`
}

export const highlighterHandler = (e, observer, after, skipPageAnchored) => {
    const hightlighters = document.querySelectorAll('[data-highlighter]')

    // nothing to reposition - never schedule the aftershock in that case
    if (hightlighters.length === 0) {
        syncResizeObserver(new Set())
        return
    }
    const highlightedNodes = new Set()
    let origin = null

    hightlighters.forEach(hightlighter => {
        const pageAnchored = hightlighter.hasAttribute('data-page-anchored')
        if (pageAnchored && skipPageAnchored) {
            return
        }
        const key = hightlighter.getAttribute('data-highlighter')
        // keys are only unique within one JsonDom: a CmsEditor field in a dialog has the same keys
        // as the page behind it. The highlighter is rendered next to its element, so search from there.
        const uid = hightlighter.getAttribute('data-helper-uid')
        let node = null
        try {
            node = hightlighter.__getHighlightTarget ? hightlighter.__getHighlightTarget() : null
        } catch (e) {
            node = null
        }
        if (!node) {
            node = findClosestBySelector(hightlighter, '[_key="' + key + '"]')
        }
        const byUid = (attr) => uid ? document.querySelector('[' + attr + '="' + key + '"][data-helper-uid="' + uid + '"]') :
            findClosestBySelector(hightlighter, '[' + attr + '="' + key + '"]')

        if (node) {
            highlightedNodes.add(node)
            const pos = getHighlightPosition(node)
            // document coordinates for overlays that scroll with the page (see getDocumentOrigin)
            const o = pageAnchored ? (origin || (origin = getDocumentOrigin())) : {top: 0, left: 0}
            hightlighter.style.top = roundPx(pos.top - 1 - o.top) + 'px'
            hightlighter.style.left = roundPx(pos.left - 1 - o.left) + 'px'
            hightlighter.style.width = pos.width+2 + 'px'
            hightlighter.style.height = pos.height+2 + 'px'

            // only in dialogs (CmsEditor field): on a page the window scrolls and nothing has to be clipped
            const clip = hightlighter.hasAttribute('data-in-dialog') ? getScrollClipRect(node) : null
            applyScrollClip(hightlighter, clip, pos.top - 1, pos.left - 1)

            const toolbar = byUid('data-toolbar')
            if (toolbar) {
                const to = toolbar.hasAttribute('data-page-anchored') ? (origin || (origin = getDocumentOrigin())) : {top: 0, left: 0}
                toolbar.style.top = roundPx(pos.top - to.top) + 'px'
                toolbar.style.left = roundPx(pos.left - to.left) + 'px'
                toolbar.style.height = pos.height + 'px'
                applyScrollClip(toolbar, clip, pos.top, pos.left)
            }

            // The rich text toolbar ([data-richtext-toolbar]) is positioned by
            // JsonDomHelper (caret based, viewport clamped). It must not be
            // touched here: this handler runs on every hover of ANY element and
            // overwriting style.top pushed the bar out of the viewport until the
            // next scroll made react write its own value again.

        }
    })

    syncResizeObserver(highlightedNodes)

    if (!after) {
        scheduleHighlighterFollowUps()
    }
}

/*
 * Follow-ups replace the former aftershock (26 calls within ~550ms). Layout changes after a click/drop
 * (react re-render, css transitions, images) are caught by one frame-aligned update plus two delayed ones.
 * Continuous size changes are handled by the ResizeObserver anyway.
 */
let frameScheduled = false
const runInFrame = () => {
    if (frameScheduled) {
        return
    }
    frameScheduled = true
    requestAnimationFrame(() => {
        frameScheduled = false
        highlighterHandler(null, null, true)
    })
}
const FOLLOW_UP_DELAYS = [120, 450]
let followUpTimeouts = []
const scheduleHighlighterFollowUps = () => {
    runInFrame()
    followUpTimeouts.forEach(clearTimeout)
    followUpTimeouts = FOLLOW_UP_DELAYS.map(delay => setTimeout(runInFrame, delay))
}

/**
 * Coalesced variant for high frequency sources (MutationObserver): at most one update per frame
 */
export const scheduleHighlighterUpdate = () => {
    if (document.querySelector('[data-highlighter]')) {
        scheduleHighlighterFollowUps()
    }
}

// focus in a field with its own key handling (undo, Esc): input, textarea, contenteditable, code editor
export const isEditableTarget = (target) => !!target && (target.isContentEditable ||
    !!(target.closest && target.closest('input,textarea,select,.cm-editor,[contenteditable]')))

export const checkIfElementOrParentHasDataKey = (el, attrKeys = [], value) => {
    while (el && el.parentNode && el.parentNode !== window) {
        for (const key of attrKeys) {
            const attrValue = el.getAttribute(key)
            if (value && attrValue === value || !value && attrValue !== null && attrValue !== undefined) {
                return el
            }
        }
        el = el.parentNode
    }
    return false
}
/*
 * Slug of the component of a Cms element: p.component (json string, object or array with slug)
 * or p.slug (not if it is a placeholder)
 */
export const getCmsComponentSlug = (json) => {
    if (!json || !json.p) {
        return null
    }
    let component = json.p.component
    if (typeof component === 'string') {
        try {
            component = JSON.parse(component)
        } catch (e) {
            return component.trim() || null
        }
    }
    if (Array.isArray(component)) {
        component = component[0]
    }
    if (component && component.slug) {
        return component.slug
    }
    return typeof json.p.slug === 'string' && json.p.slug.indexOf('${') < 0 ? json.p.slug : null
}
