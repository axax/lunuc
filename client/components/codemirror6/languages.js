import {Compartment} from '@codemirror/state'
import {jsSnippets, cssSnippets} from './snippets'

/*
 * Language support of the code editor, loaded on demand per editor type.
 * Each language is its own chunk, so the codeeditor chunk does not contain all of them
 * (lang-html alone pulls in html, css and javascript).
 *
 * The editor is created with the language compartment empty (or filled right away if the
 * language was loaded before) and reconfigured as soon as the chunk is there.
 */

// type of the editor -> key of the language to load (everything unknown is javascript, as before)
export const languageKey = (type) => {
    if (type === 'css' || type === 'json' || type === 'html') {
        return type
    }
    // no own xml language installed: the html parser highlights xml / svg well enough
    if (type === 'xml' || type === 'svg') {
        return 'html'
    }
    if (type === 'markdown' || type === 'text') {
        return type
    }
    return 'js'
}

const loaders = {
    js: () => import(/* webpackChunkName: "cm-lang-js" */ '@codemirror/lang-javascript')
        .then(lang => [lang.javascript(), jsSnippets(lang.javascriptLanguage)]),
    css: () => import(/* webpackChunkName: "cm-lang-css" */ '@codemirror/lang-css')
        .then(lang => [lang.css(), cssSnippets(lang.cssLanguage)]),
    json: () => import(/* webpackChunkName: "cm-lang-json" */ '@codemirror/lang-json')
        .then(lang => [lang.json()]),
    html: () => import(/* webpackChunkName: "cm-lang-html" */ '@codemirror/lang-html')
        .then(lang => [lang.html()]),
    markdown: () => import(/* webpackChunkName: "cm-lang-markdown" */ '@codemirror/lang-markdown')
        .then(lang => [lang.markdown()]),
    // plain text, no language
    text: () => Promise.resolve([])
}

// key -> extensions (once loaded)
const loaded = {}
// key -> promise (while loading, and afterwards)
const loading = {}

/* extensions of the language if it is already loaded, otherwise null */
export const getLoadedLanguage = (type) => loaded[languageKey(type)] || null

/* loads the language of the type, resolves with its extensions (empty if it fails) */
export const loadLanguage = (type) => {
    const key = languageKey(type)
    if (!loading[key]) {
        loading[key] = loaders[key]().then(extensions => {
            loaded[key] = extensions
            return extensions
        }).catch(error => {
            console.warn(`code editor: language ${key} could not be loaded`, error)
            // allow a new attempt with the next editor
            delete loading[key]
            return []
        })
    }
    return loading[key]
}

/* compartment that holds the language of one editor (or of both sides of a merge view) */
export const createLanguageCompartment = () => new Compartment()

/*
 * fills the compartment of the given views as soon as the language is loaded.
 * returns a function that cancels it (e.g. when the editor is destroyed before)
 */
export const applyLanguageWhenLoaded = (type, compartment, views) => {
    if (getLoadedLanguage(type)) {
        // already part of the initial state
        return () => {}
    }
    let cancelled = false
    loadLanguage(type).then(extensions => {
        if (cancelled || !extensions.length) {
            return
        }
        views.forEach(view => {
            if (view) {
                view.dispatch({effects: compartment.reconfigure(extensions)})
            }
        })
    })
    return () => {
        cancelled = true
    }
}
