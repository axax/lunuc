import React, { useRef, useEffect, useState } from 'react'
import { EditorView, ViewPlugin } from '@codemirror/view'
import { oneDark } from '@codemirror/theme-one-dark'
import { useTheme } from '@mui/material/styles'
import { EditorState, Annotation, Compartment, Transaction } from "@codemirror/state"
import {basicSetup} from './basicSetup'
import {scrollToLine} from './utils'
import {createLanguageCompartment, applyLanguageWhenLoaded} from './languages'
import './style.css'
import {MergeView, unifiedMergeView} from '@codemirror/merge'
import {lineDiffConfig} from './lineDiff'
import {linter, lintGutter} from '@codemirror/lint'


// marks transactions that were dispatched programmatically, so the update
// listener can tell them apart from real user input
const externalUpdate = Annotation.define()

// Bottom panels (search) are position: sticky; bottom: 0. Inside a scroll container with
// padding (e.g. MUI DialogContent) the browser sticks them at its content box, so the code
// shows through the bottom padding below the panel. A negative bottom of the padding size
// lets them stick at the visible edge. Measured once per panel container, not per update.
const stickyPanelOffset = ViewPlugin.fromClass(class {
    constructor(view) {
        this.panel = null
        this.update({view})
    }

    update({view}) {
        const panel = view.dom.querySelector(':scope > .cm-panels-bottom')
        if (!panel || panel === this.panel) {
            return
        }
        this.panel = panel
        for (let el = view.dom.parentElement; el && el !== document.body; el = el.parentElement) {
            const style = getComputedStyle(el)
            if (/auto|scroll|overlay|hidden/.test(style.overflowY)) {
                const padding = parseFloat(style.paddingBottom) || 0
                if (padding > 0) {
                    panel.style.bottom = `-${padding}px`
                }
                return
            }
        }
    }
})


const CodeMirrorWrapper = (props) => {
    const {controlled, mergeView, mergeUnified, mergeRevert, mergeRevertLabel, lineWrapping, darkMode, onFirstVisibleLineChange, onEditorView, onContextMenu, style, onChange, onBlur, type, lineNumbers, identifier, value, mergeValue, mergeLabels, readOnly, onToggleAiAssistent, lint} = props
    const editor = useRef()
    const editorViewRef = useRef()
    // line wrapping can be switched without recreating the editor
    const lineWrappingCompartment = useRef(null)
    if (!lineWrappingCompartment.current) {
        lineWrappingCompartment.current = new Compartment()
    }
    const lineWrappingRef = useRef(lineWrapping)
    lineWrappingRef.current = lineWrapping
    const muiTheme = useTheme()
    // dark mode follows the active admin theme unless it is set explicitly
    const muiDark = muiTheme?.palette?.mode === 'dark'
    const isDark = darkMode !== undefined ? !!darkMode : muiDark
    // outside a dark admin theme (e.g. darkMode set by a public page) the mui default theme is light -> one dark colors
    const editorBackground = isDark ? (muiDark && muiTheme.palette.background?.paper || '#282c34') : '#ffffff'

    // only called when the editor is (re)created - not on every render (every keystroke re-renders this component)
    const createThemeOption = () => EditorView.theme({

        '&': {
            height: '30rem',
            backgroundColor: editorBackground,
            ...style
        },
        '& .cm-scroller': {
            height: '100% !important',
        },
        ...(isDark && {
            '& .cm-gutters': {
                backgroundColor: editorBackground,
                borderRight: '1px solid ' + (muiDark && muiTheme.palette.divider || '#3b4048')
            }
        })
    }, {dark: isDark})

    useEffect(() => {
        // the merge view has no top level state, so it is not supported here
        if (!controlled || mergeView) {
            return
        }
        const view = editorViewRef.current
        if (!view || view.state.doc.toString() === value) {
            return
        }

        if (controlled === 'whenBlurred') {
            // only changes from outside (e.g. inline editing in the page) are taken over. While the user types
            // in the editor the value coming back can be older than the document - it must not overwrite it
            if (view.hasFocus) {
                return
            }
            // only the changed part, so the editor does not have to re-parse / re-draw the whole document,
            // and not into the undo history of the editor (the page has its own undo)
            const oldText = view.state.doc.toString(), newText = value || ''
            let start = 0
            const minLength = Math.min(oldText.length, newText.length)
            while (start < minLength && oldText.charCodeAt(start) === newText.charCodeAt(start)) {
                start++
            }
            let endOld = oldText.length, endNew = newText.length
            while (endOld > start && endNew > start && oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)) {
                endOld--
                endNew--
            }
            view.dispatch({
                changes: {from: start, to: endOld, insert: newText.substring(start, endNew)},
                annotations: [externalUpdate.of(true), Transaction.addToHistory.of(false)]
            })
            return
        }

        // keep the cursor where it was, but never outside the new document
        const oldPos = Math.min(view.state.selection.main.head, (value || '').length)
        const scrollTop = view.scrollDOM.scrollTop

        view.dispatch({
            changes: {from: 0, to: view.state.doc.length, insert: value},
            selection: {anchor: oldPos, head: oldPos},
            annotations: externalUpdate.of(true)
        })

        requestAnimationFrame(() => {
            view.scrollDOM.scrollTop = scrollTop
        })
    }, [value, controlled])

    useEffect(() => {
        const view = editorViewRef.current
        if (!view) {
            return
        }
        const effects = lineWrappingCompartment.current.reconfigure(lineWrapping ? EditorView.lineWrapping : [])
        // a MergeView consists of two editors (a and b)
        const views = view.a && view.b ? [view.a, view.b] : [view]
        views.forEach(v => v.dispatch({effects}))
    }, [lineWrapping])

    useEffect(() => {
        // the scroll handler reads the layout - at most once per frame
        let scrollFrame = 0
        // the language is loaded on demand and put into this compartment
        const languageCompartment = createLanguageCompartment()
        const extensions = [createThemeOption(),
            ...basicSetup({type,lineNumbers,readOnly,onToggleAiAssistent,languageCompartment}),
            isDark && oneDark,
            stickyPanelOffset,
            lineWrappingCompartment.current.of(lineWrappingRef.current ? EditorView.lineWrapping : []),
            onFirstVisibleLineChange && EditorView.domEventHandlers({
                scroll: (scollEvent, view) => {
                    if (scrollFrame) {
                        return
                    }
                    scrollFrame = requestAnimationFrame(() => {
                        scrollFrame = 0
                        const newFistVisibleLine = view.state.doc.lineAt(view.elementAtHeight(view.dom.getBoundingClientRect().top - view.documentTop).from).number
                        if(props.firstVisibleLine !== newFistVisibleLine){
                            props.firstVisibleLine=newFistVisibleLine
                            onFirstVisibleLineChange(props.firstVisibleLine)
                        }
                    })
                },
                contextmenu:(clickEvent, view)=>{
                    if(onContextMenu){
                        onContextMenu(clickEvent, view)
                    }
                },
                blur: (event)=>{
                    if(onBlur){
                        onBlur(event, view)
                    }
                }
            }),
            onChange && EditorView.updateListener.of((update) => {
                // ignore changes that this component dispatched itself
                if(update.docChanged && !update.transactions.some(tr => tr.annotation(externalUpdate))) {
                    const codeAsString = update.state.doc.toString()
                    onChange(codeAsString)
                }
            }),
            // optional warnings: lint(text) returns [{from, to, severity, message}]
            // the linter runs debounced after the user stopped typing, never on the initial render path
            lint && linter(view => lint(view.state.doc.toString()), {delay: 750}),
            lint && lintGutter()].filter(ex => !!ex)

        let view
        if(mergeView && mergeUnified){
            // one column: removed lines (red) above the added ones (green), easier to read for long lines.
            // Not read only: the document (mergeValue) stays editable and every changed chunk gets a button
            // that reverts it to the original (value); the change goes through onChange like any other edit
            view = new EditorView({
                state: EditorState.create({
                    doc: mergeValue,
                    extensions: [...extensions,
                        unifiedMergeView({
                            diffConfig: lineDiffConfig,
                            original: value,
                            highlightChanges: true,
                            mergeControls: readOnly ? false : (type, action) => {
                                // "accept" would only move the original, which means nothing here
                                if (type === 'accept') {
                                    return document.createElement('span')
                                }
                                const button = document.createElement('button')
                                button.name = 'reject'
                                button.textContent = mergeRevertLabel || 'Revert'
                                button.title = mergeRevertLabel || 'Revert'
                                button.onmousedown = action
                                return button
                            },
                            syntaxHighlightDeletions: true,
                            collapseUnchanged: {margin: 3, minSize: 3}
                        }),
                        readOnly && EditorView.editable.of(false),
                        readOnly && EditorState.readOnly.of(true)].filter(ex => !!ex)
                }),
                parent: editor.current
            })
        }else if(mergeView && mergeRevert){
            // two columns: original (value, read only) left, editable document (mergeValue) right,
            // an arrow per changed chunk copies the original back into the document (revert)
            view = new MergeView({
                diffConfig: lineDiffConfig,
                a: {doc: value, extensions: [...extensions, EditorView.editable.of(false), EditorState.readOnly.of(true)]},
                b: {doc: mergeValue, extensions: readOnly ? [...extensions, EditorView.editable.of(false), EditorState.readOnly.of(true)] : extensions},
                parent: editor.current,
                collapseUnchanged: {margin: 3, minSize: 3},
                highlightChanges: true,
                mergeScroll: true,
                revertControls: readOnly ? undefined : 'a-to-b',
                renderRevertControl: () => {
                    const button = document.createElement('button')
                    button.textContent = '»'
                    button.title = mergeRevertLabel || 'Revert'
                    return button
                }
            })
        }else if(mergeView){
            view = new MergeView({
                diffConfig: lineDiffConfig,
                a: {doc: value,extensions},
                b: {doc: mergeValue, extensions: [...extensions,EditorView.editable.of(false),EditorState.readOnly.of(true)]},
                parent: editor.current,
                collapseUnchanged: { margin: 3, minSize: 3 },
                highlightChanges:true,
                mergeScroll: true,
                // a read only diff has nothing to revert
                revertControls: readOnly ? undefined : 'a-to-b'
            })
        }else {
            view = new EditorView({state: EditorState.create({doc:value,extensions}), parent: editor.current})
        }
        editorViewRef.current = view
        if (onEditorView) {
            onEditorView(view)
        }

        scrollToLine(view, props.firstVisibleLine)
        // a MergeView consists of two editors (a and b)
        const cancelLanguage = applyLanguageWhenLoaded(type, languageCompartment, view.a && view.b ? [view.a, view.b] : [view])
        return () => {
            cancelLanguage()
            if (scrollFrame) {
                cancelAnimationFrame(scrollFrame)
            }
            view.destroy()
        }
    }, [identifier, isDark])

    if(mergeView && !mergeUnified){
        return <><div style={{display:'flex',width:'100%'}} data-merge-labels>
            <div style={{flex:1,minWidth:0}}>{mergeLabels ? mergeLabels[0] : 'Old Version'}</div>
            <div style={{flex:1,minWidth:0}}>{mergeLabels ? mergeLabels[1] : 'Your Version'}</div>
        </div>
            <div ref={editor}></div></>
    }else{
        return <div ref={editor}></div>
    }


}

export default CodeMirrorWrapper