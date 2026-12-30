import React from 'react'
import './editableCell.css'

const stopPropagation = e => e.stopPropagation()
const preventDefault = e => e.preventDefault()
// a constant function: only called when the element is mounted, not on every render
const focusOnMount = el => el && el.focus()

// text field of an opened cell. onClose(newText, byKeyboard), newText is undefined if nothing was changed
const CellEditor = ({text, label, onClose}) => {
    const inputRef = React.useRef(null)
    // text when the editor was opened, null: closed (removing the focused textarea can fire another blur)
    const initialRef = React.useRef(text)

    // layout effect: focused right away, the first key already belongs to the field
    React.useLayoutEffect(() => {
        const input = inputRef.current
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
    }, [])

    const close = (save, byKeyboard) => {
        const before = initialRef.current, input = inputRef.current
        // no input: the row was removed from the list
        if (before === null || !input) return
        initialRef.current = null
        // the textarea converts line breaks, that is no change
        const changed = save && input.value !== before.replace(/\r\n?/g, '\n')
        onClose(changed ? input.value : undefined, byKeyboard)
    }

    // clicks must not reach the row, a double click there opens the edit dialog
    return <textarea className="editable-cell-input" ref={inputRef} defaultValue={text} aria-label={label}
                     rows={Math.min(10, text.split('\n').length)}
                     onClick={stopPropagation}
                     onBlur={() => close(true, false)}
                     onKeyDown={e => {
                         if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
                             e.preventDefault()
                             e.stopPropagation()
                             close(e.key === 'Enter', true)
                         }
                     }}/>
}

// ACTIVE: under the mouse or focused, FOCUS: like ACTIVE, takes the focus (after editing with the keyboard)
const IDLE = 0, ACTIVE = 1, FOCUS = 2, EDIT = 3

/*
 Text cell of the types list. The value is shown as text (never as html: it can come from a visitor)
 and only gets editable with the pencil, or with Enter / F2 when the cell has the focus. Saved is only
 what was really changed: Enter / leaving the field saves, Shift+Enter is a line break, Escape cancels.
 There is one cell per text field and row, so the pencil only exists while the cell is active.
 Use the _id of the item as key, otherwise an open editor would stay in the row when the list changes.
 onSave(text, item, field, lang) may return a promise: the new text is shown until it is done
 */
const EditableCell = React.memo(({value, item, field, lang, label, onSave}) => {
    const text = value === null || value === undefined ? '' : String(value)
    const [mode, setMode] = React.useState(IDLE)
    const [saving, setSaving] = React.useState(null)

    if (mode === EDIT) {
        return <CellEditor text={text} label={label} onClose={(newText, byKeyboard) => {
            setMode(byKeyboard ? FOCUS : IDLE)
            const promise = newText === undefined ? null : onSave(newText, item, field, lang)
            if (promise && promise.then) {
                setSaving(newText)
                const done = () => setSaving(null)
                // errors are shown by the graphql client, the cell shows the stored value again
                promise.then(done, done)
            }
        }}/>
    }

    const open = e => {
        e.preventDefault()
        e.stopPropagation()
        if (saving === null) setMode(EDIT)
    }
    const activate = () => setMode(m => m || ACTIVE)

    return <div className={'editable-cell' + (lang ? ' editable-cell-localized' : '') + (saving === null ? '' : ' editable-cell-saving')}
                tabIndex={0}
                ref={mode === FOCUS ? focusOnMount : undefined}
                onPointerEnter={activate}
                onFocus={activate}
                {...(mode === IDLE ? null : {
                    // touch: the pointer leaves with the finger, the pencil stays until the cell loses the focus
                    onPointerLeave: e => e.pointerType === 'mouse' && document.activeElement !== e.currentTarget && setMode(IDLE),
                    onBlur: e => !e.currentTarget.matches(':hover') && setMode(IDLE),
                    onKeyDown: e => (e.key === 'Enter' || e.key === 'F2') && open(e)
                })}>
        {lang && <small>{lang}: </small>}
        {saving === null ? text : saving}
        {mode !== IDLE && saving === null &&
            // preventDefault: the cell keeps the focus, otherwise the blur would remove the button before the click
            <button type="button" tabIndex={-1} title={label} aria-label={label} onMouseDown={preventDefault} onClick={open}/>}
    </div>
})

export default EditableCell
