import {EDITOR_STYLE, PREVIEW_STYLE} from '../constants/editorStyle.mjs'
import {preprocessCss} from './cssPreprocessor.mjs'

// time before a style is removed after the last user is gone: a re-render (e.g. new template, inline
// editor switched) unmounts and mounts the users again, the style must not flicker
const REMOVE_DELAY = 1000

/**
 * A style tag that is in the document while at least one user has acquired it. Afterwards it is removed
 * again, so it does not stay in the admin after an editor was open (e.g. main[data-layout-content] in the
 * dark theme). The tag is prepended to <head>: the style of a page comes later and overwrites a rule with
 * the same specificity.
 */
const createSharedStyle = (id, source) => {
    let users = 0
    let removeTimer = null
    let css = null
    let styleEl = null

    const acquire = () => {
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
            styleEl = document.getElementById(id) || document.createElement('style')
            styleEl.id = id
            // preprocessed only once per page load
            styleEl.textContent = css || (css = preprocessCss(source))
            if (!styleEl.isConnected) {
                document.head.prepend(styleEl)
            }
        }
    }

    const release = () => {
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
    return {acquire, release}
}

/* styles of the inline editor (constants/editorStyle.mjs), while at least one JsonDomHelper is mounted
   (also on pages with publicEdit) */
const editorStyle = createSharedStyle('lunuc-editor-style', EDITOR_STYLE)
export const acquireEditorStyle = editorStyle.acquire
export const releaseEditorStyle = editorStyle.release

/* background / text color of the preview area, while the admin layout of a page is mounted
   (CmsViewEditorContainer), with and without inline editor */
const previewStyle = createSharedStyle('lunuc-preview-style', PREVIEW_STYLE)
export const acquirePreviewStyle = previewStyle.acquire
export const releasePreviewStyle = previewStyle.release
