import {EDITOR_STYLE} from '../constants/editorStyle.mjs'
import {preprocessCss} from './cssPreprocessor.mjs'

const STYLE_ID = 'lunuc-editor-style'
// time before the style is removed after the last helper is gone: a re-render (e.g. new template, inline
// editor switched) unmounts and mounts the helpers again, the style must not flicker
const REMOVE_DELAY = 1000

let users = 0
let removeTimer = null
let css = null
let styleEl = null

/**
 * The styles of the inline editor (constants/editorStyle.mjs) are in the document while at least one
 * JsonDomHelper is mounted (also on pages with publicEdit). Afterwards they are removed again, so they
 * do not stay in the admin after an editor was open (e.g. main[data-layout-content] in the dark theme).
 * The tag is the first one in <head>: the style of a page comes later and overwrites a rule with the
 * same specificity.
 */
export const acquireEditorStyle = () => {
    if (typeof document === 'undefined' || _app_.ssr) {
        return
    }
    users++
    if (removeTimer) {
        clearTimeout(removeTimer)
        removeTimer = null
    }
    // a reference instead of a lookup in the document on every mount (one per editable element)
    if (!styleEl || !styleEl.isConnected) {
        styleEl = document.getElementById(STYLE_ID) || document.createElement('style')
        styleEl.id = STYLE_ID
        // preprocessed only once per page load
        styleEl.textContent = css || (css = preprocessCss(EDITOR_STYLE))
        if (!styleEl.isConnected) {
            document.head.prepend(styleEl)
        }
    }
}

export const releaseEditorStyle = () => {
    if (typeof document === 'undefined' || users === 0) {
        return
    }
    users--
    if (users === 0 && !removeTimer) {
        removeTimer = setTimeout(() => {
            removeTimer = null
            if (users === 0 && styleEl) {
                styleEl.remove()
            }
        }, REMOVE_DELAY)
    }
}
