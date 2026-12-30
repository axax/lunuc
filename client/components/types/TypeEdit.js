import React from 'react'
import PropTypes from 'prop-types'
import GenericForm from '../GenericForm'
import Hook from '../../../util/hook.cjs'
import {getFormFieldsByType, addAlwaysUpdateData, referencesToIds} from '../../../util/typesAdmin.mjs'
import {SimpleDialog, TextField} from 'ui/admin'
import {_t} from 'util/i18n.mjs'
import Util from '../../util/index.mjs'


const compareDataReferences = (prev, current, fieldDefinition) => {

    if (!prev || !current) {
        // an empty array is same as null
        if (prev && prev.length == 0) {
            prev = null
        }

        return prev !== current
    }
    if(fieldDefinition && fieldDefinition.reference && fieldDefinition.localized){
        const langs = Object.keys(prev)
        for(const lang of langs){
            if(compareDataReferences(prev[lang],current[lang])){
                return true
            }
        }

        return false

    }

    const prevStr = prev.constructor === String ? prev : (prev.constructor === Array ? prev.map(f => f._id ? f._id : f).join('') : prev._id)
    const currentStr = current.constructor === String ? current : (current.constructor === Array ? current.map(f => f._id ? f._id : f).join('') : current._id)
    return prevStr !== currentStr

}

/*
confirmation shown when the edit popup is closed with unsaved changes.
It keeps its own state on purpose: a re-render of TypeEdit re-initializes
the GenericForm (new fields object) and the changes would no longer be dirty.
 */
class SaveConfirmDialog extends React.Component {
    state = {open: false}

    show() {
        if (!this.state.open) {
            this.setState({open: true})
        }
    }

    render() {
        return <SimpleDialog open={this.state.open}
                             maxWidth="xs"
                             fullWidth
                             onClose={(action) => {
                                 this.setState({open: false})
                                 // escape and backdrop click (no action key) keep editing
                                 this.props.onAction(action && action.key ? action.key : 'continue')
                             }}
                             actions={[
                                 {key: 'continue', label: _t('TypeEdit.continueEditing')},
                                 {key: 'discard', label: _t('TypeEdit.discard'), type: 'error', divider: true},
                                 {key: 'save', label: _t('core.save'), type: 'primary', variant: 'contained', autoFocus: true}
                             ]}
                             title={_t('TypeEdit.closeConfirmTitle')}>
            {_t('TypeEdit.closeConfirmText')}
        </SimpleDialog>
    }
}

/*
edit popup with form to edit an object of a type
 */
class TypeEdit extends React.Component {

    createEditForm = null

    constructor(props) {
        super(props)
        this.state = TypeEdit.propsToState(props)
    }

    componentDidMount() {
        // in app navigation (links, history.push, browser back)
        this.blocker = _app_.history.block((newPath) => {
            if (this._allowNavigation || !this.hasUnsavedChanges()) {
                return true
            }
            if (typeof location !== 'undefined' && newPath === location.pathname + location.search + location.hash) {
                // browser back/forward: the url has already changed, restore it while the user decides
                const currentUrl = _app_.history._urlStack && _app_.history._urlStack[0]
                if (currentUrl) {
                    window.history.pushState({}, '', Util.addUrlContext(currentUrl))
                }
            }
            this.askForSaving({pendingPath: newPath})
            return false
        })

        // reload, closing the tab / window, external links.
        // Browsers only show their own generic message here, a custom text is not possible.
        this._beforeUnload = (e) => {
            if (this.hasUnsavedChanges()) {
                e.preventDefault()
                e.returnValue = ''
                return ''
            }
        }
        window.addEventListener('beforeunload', this._beforeUnload)
    }

    componentDidUpdate(prevProps) {
        // opened again (same instance): unsaved changes count again
        if (this.props.open && !prevProps.open) {
            this._closed = false
        }
    }

    componentWillUnmount() {
        this.blocker()
        window.removeEventListener('beforeunload', this._beforeUnload)
    }

    static getDerivedStateFromProps(nextProps, prevState) {
        if (nextProps.open !== prevState.open || nextProps.dataToEdit !== prevState.dataToEditOri) {
            return TypeEdit.propsToState(nextProps)
        }
        return null
    }

    static propsToState(props) {
        return {
            forceSave: false,
            dataToEditOri: props.dataToEdit,
            dataToEdit: props.dataToEdit,
            open: props.open
        }
    }

    shouldComponentUpdate(nextProps, nextState) {
        return this.state.open !== nextState.open ||
            this.state.dataToEdit !== nextState.dataToEdit ||
            Util.shallowCompare(this.props.meta, nextProps.meta)
    }

    render() {
        const {title, type, meta, disableEscapeKeyDown} = this.props
        let {dataToEdit, open} = this.state


        if(!open){
            return null
        }

        console.info(`render ${this.constructor.name}`)

        const formFields = Object.assign({}, getFormFieldsByType(type))
        Hook.call('TypeCreateEditFormFields', {type, formFields, dataToEdit})

        if (!dataToEdit) {
            dataToEdit = this.props.initialData
        }

        if (!dataToEdit) {
            // delete createdBy if new data is created
            delete formFields.createdBy
        }
        const props = {
            title,
            fullWidth: true,
            fullScreenMobile: true,
            disableEscapeKeyDown,
            maxWidth: 'xl',
            open,
            onClose: this.handleSaveData.bind(this),
            // no second save (e.g. a second new entry by a double click) while the first one is running
            lockActions: true,
            actions: [
                {
                    key: 'cancel',
                    label: _t('core.cancel')
                },
                {
                    key: 'save',
                    label: _t('core.save'),
                    type: 'primary'
                },
                {
                    key: 'save_close',
                    label: _t('core.saveandclose'),
                    type: 'primary'
                }
            ],
            children: <GenericForm key="genericForm" autoFocus onRef={ref => {
                if (ref) {
                    this.createEditForm = ref
                }
            }} onBlur={event => {
                Hook.call('TypeCreateEditBlur', {type, event})
            }} onChange={field => {
                Hook.call('TypeCreateEditChange', {field, type, props, dataToEdit})
            }} primaryButton={false} fields={formFields} values={dataToEdit}/>
        }

        // askForSaving is kept for hooks that still read it, the confirmation has its own state now
        Hook.call('TypeCreateEdit', {type, props, dataToEdit, formFields, meta, askForSaving: false, parentRef: this})

        // previous / next entry of the list (only if the caller supports it, e.g. TypesContainer)
        const {navigation} = this.props
        if (navigation && dataToEdit && dataToEdit._id) {
            // bottom left: first in the list, the spacer (divider) of the next action pushes the others to the right
            if (props.actions.length > 0 && props.actions[0]) {
                props.actions[0] = Object.assign({}, props.actions[0], {divider: true})
            }
            props.actions.unshift(
                {key: 'navigate_prev', label: '‹ ' + _t('TypeEdit.prev'), disabled: !navigation.hasPrev, hideOnMobile: true},
                {key: 'navigate_next', label: _t('TypeEdit.next') + ' ›', disabled: !navigation.hasNext, hideOnMobile: true})
            // another entry: new form (the GenericForm only takes its values on mount)
            props.children = <React.Fragment key={'entry-' + dataToEdit._id}>{props.children}</React.Fragment>
        }
        return <><SimpleDialog {...props}/>
            <SaveConfirmDialog ref={ref => {
                this.saveConfirmDialog = ref
            }} onAction={this.handleConfirmAction.bind(this)}/>
        </>
    }

    closeModal = (action, optimisticData) => {
        const {onClose, type} = this.props
        const {dataToEdit} = this.state
        // saved or discarded: the caller may reload the page now (e.g. after creating / copying an entry in the cms),
        // the form is still mounted with its changes, but they must not trigger the browser's «leave site?» prompt
        this._closed = true
        // a running save must not close or change what is opened next
        this._saving = null
        // data saved with "save" (the dialog stays open) is passed on when the dialog is closed later,
        // also with cancel / escape, so the caller can update its view (e.g. the cms page of the entry)
        if (this._savedData) {
            optimisticData = Object.assign({}, this._savedData, optimisticData)
            this._savedData = null
        }
        onClose(action, {optimisticData, dataToEdit, type})

        // continue a navigation that was held back because of unsaved changes
        if (this._pendingPath) {
            const path = this._pendingPath
            this._pendingPath = null
            this._allowNavigation = true
            try {
                _app_.history.push(path)
            } finally {
                this._allowNavigation = false
            }
        }
    }

    hasUnsavedChanges = () => {
        return !!(this.props.open && !this._closed && this.createEditForm &&
            this.createEditForm.state.fieldsDirty &&
            Object.keys(this.createEditForm.state.fieldsDirty).length > 0)
    }

    askForSaving = ({pendingPath} = {}) => {
        this._pendingPath = pendingPath || null
        if (this.saveConfirmDialog) {
            this.saveConfirmDialog.show()
        }
    }

    // kept for compatibility, returns true if the confirmation is shown
    needsAskForSaving = () => {
        if (this.hasUnsavedChanges()) {
            this.askForSaving()
            return true
        }
        return false
    }

    navigate(direction) {
        if (!this.props.onNavigate) {
            return
        }
        if (this.hasUnsavedChanges()) {
            this._pendingNavigate = direction
            this.askForSaving()
            return
        }
        this.doNavigate(direction)
    }

    doNavigate(direction) {
        this._pendingNavigate = null
        // saved data belongs to the current entry, not to the next one
        this._savedData = null
        this._saving = null
        this.props.onNavigate(direction)
    }

    handleConfirmAction(key) {
        if (this._pendingNavigate) {
            const direction = this._pendingNavigate
            if (key === 'save') {
                const formValidation = this.createEditForm.validate(this.createEditForm.state, true, {changeTab: true})
                if (!formValidation.isValid) {
                    this.notifyValidationError(formValidation)
                    this._pendingNavigate = null
                    return
                }
                this.saveDataIfNeeded({key: 'save', navigate: direction}, Object.assign({}, this.createEditForm.state.fields))
            } else if (key === 'discard') {
                this.doNavigate(direction)
            } else {
                this._pendingNavigate = null
            }
            return
        }
        if (key === 'save') {
            this.handleSaveData({key: 'save_close'})
        } else if (key === 'discard') {
            this.closeModal({key: 'cancel'})
        } else {
            // keep editing
            this._pendingPath = null
        }
    }

    notifyValidationError(formValidation) {
        const fields = (this.createEditForm && this.createEditForm.props.fields) || {}
        const labels = Object.keys(formValidation.fieldErrors || {}).map(key => {
            const label = fields[key] && fields[key].label
            return label ? (label.constructor === Object ? _t(label) : label) : key
        })
        const message = labels.length
            ? _t('TypeEdit.validationErrorFields', {fields: labels.join(', ')})
            : _t('TypeEdit.validationError')
        // notifications are queued: repeated clicks on save should not stack the same hint
        const last = this._lastValidationNotify
        if (last && last.message === message && Date.now() - last.time < 7000) return
        this._lastValidationNotify = {message, time: Date.now()}
        _app_.dispatcher.addNotification({key: 'validationError', message})
    }

    handleSaveData = (action, extraDataToSave) => {
        const {type,meta} = this.props
        const {dataToEdit} = this.state
        if (action && (action.key === undefined || action.key === 'Escape' || action.key === 'cancel') && this.hasUnsavedChanges()) {
            // backdrop click, escape or cancel button with unsaved changes
            this.askForSaving()
            return
        }
        if (action && ['save', 'save_close'].indexOf(action.key) >= 0) {
            const formValidation = this.createEditForm.validate(this.createEditForm.state, true, {changeTab: true})
            if (!formValidation.isValid) {
                console.warn('validation error',formValidation)
                this.notifyValidationError(formValidation)
                // stay in the form, a held back navigation is dropped
                this._pendingPath = null
                return
            }

            if(Object.keys(this.createEditForm.state.fieldsDirty).length===0 &&
                (dataToEdit || Object.values(this.createEditForm.state.fields).filter(f=>f!==null).length===0)){
                console.warn('nothing to save')
                if (action.key === 'save_close') {
                    this.closeModal(action)
                }
                return
            }
            return this.saveDataIfNeeded(action,Object.assign({}, this.createEditForm.state.fields,extraDataToSave))

        } else if (action && (action.key === 'cancel' || action.key === 'Escape')) {
            this.closeModal(action)
        } else if (action && (action.key === 'navigate_prev' || action.key === 'navigate_next')) {
            this.navigate(action.key === 'navigate_prev' ? -1 : 1)
        } else {
            Hook.call('TypeCreateEditAction', {
                type,
                action,
                dataToEdit,
                meta,
                createEditForm: this.createEditForm,
                typeEdit: this
            })
        }
    }

    // runs callback(result, outdated) when the request is done, outdated: closed or another entry in the meantime.
    // _saving is an own field and no state: a re-render would re-initialize the form (see SaveConfirmDialog)
    trackSaving(request, callback) {
        const saving = this._saving = {}
        const done = result => {
            const outdated = this._saving !== saving
            if (!outdated) {
                this._saving = null
            }
            callback(result || {}, outdated)
        }
        return request.then(done, done)
    }

    // returns the promise of the request, undefined if nothing is sent
    saveDataIfNeeded(action, editedData) {
        if (this._saving) {
            // still saving: a held back navigation is dropped, the user stays in the form
            this._pendingPath = null
            this._pendingNavigate = null
            return
        }
        const {dataToEdit} = this.state
        const {type, updateData, createData} = this.props
        const formFields = getFormFieldsByType(type, true)

        // convert array to single value for not multivalue references
        Object.keys(formFields).forEach(key => {
            const field = formFields[key]
            if (field.reference && !field.multi && editedData[key] && editedData[key].length) {
                editedData[key] = editedData[key][0]
            } else if (field.type === "Object" && editedData[key] && editedData[key].constructor === Object) {
                editedData[key] = JSON.stringify(editedData[key])
            }
            if(editedData[key]===undefined && field.defaultValue!==undefined){
                editedData[key] = field.defaultValue
            }
        })

        // we need another object with the already resolved references for the ui
        const optimisticData = Object.assign({}, editedData)

        Hook.call('TypeCreateEditBeforeSave', {type, dataToEdit, editedData, optimisticData, formFields, typeEdit: this, action})

        const callback = ({errors, error, data}, outdated) => {
            if (outdated) {
                // the result belongs to a form that is not shown anymore
            } else if (error || (errors && errors.length)) {
                // server side validation, or only error: network error, nothing was saved
                const fieldErrors = {}
                ;(errors || []).forEach(e => {
                    if (e.state) {
                        Object.keys(e.state).forEach(k => {
                            fieldErrors[k.substring(0, k.length - 5)] = e.state[k]
                        })
                    }
                })
                if (Object.keys(fieldErrors).length) {
                    this.createEditForm.setState({fieldErrors})
                }
                // saving failed, stay in the form
                this._pendingPath = null
            } else {

                // set use for newly created objects
                if (!optimisticData._id && data && data['create' + type]) {
                    optimisticData._id = data['create' + type]._id

                    if (!optimisticData.createdBy) {
                        optimisticData.createdBy = data['create' + type].createdBy
                    }
                }


                if (action.key === 'save_close') {
                    this.closeModal(action, optimisticData)
                } else if (action.navigate) {
                    this.doNavigate(action.navigate)
                } else {
                    this._savedData = Object.assign({}, this._savedData, optimisticData)
                    this.setState({dataToEdit: {...dataToEdit, ...optimisticData}})
                }
            }
            if(this.props.callback){
                this.props.callback({errors, data, editedData})
            }
        }

        const editedDataWithRefs = referencesToIds(editedData, type)

        // remove localized attribute
        Object.keys(formFields).forEach(key => {
            if (formFields[key].localized) {
                if (editedDataWithRefs[key]) {
                    delete editedDataWithRefs[key]._localized
                }
            }
        })

        // if dataToEdit is set we are in edit mode
        if (dataToEdit && dataToEdit._id) {

            // Attributes are filtered out that have changed
            const editedDataToUpdate = {}
            Object.keys(editedDataWithRefs).forEach(k => {

                if (this.state.forceSave) {
                    editedDataToUpdate[k] = editedDataWithRefs[k]
                } else {
                    const before = dataToEdit[k]
                    const fieldDefinition = formFields[k]
                    if (fieldDefinition.reference) {
                        if (compareDataReferences(before, editedDataWithRefs[k], fieldDefinition)) {
                            console.log(editedDataWithRefs[k])
                            editedDataToUpdate[k] = editedDataWithRefs[k]
                        }
                    } else if (fieldDefinition.type === 'Object') {
                        // stringify Object and compare
                        const s1 = before ? before.constructor !== String ? JSON.stringify(before) : before : ''
                        const s2 = editedDataWithRefs[k] ? editedDataWithRefs[k].constructor !== String ? JSON.stringify(editedDataWithRefs[k]) : editedDataWithRefs[k] : ''
                        if (s1 !== s2) {
                            editedDataToUpdate[k] = s2
                        }
                    } else if (fieldDefinition.localized) {

                        if (Util.shallowCompare(editedDataWithRefs[k], before)) {
                            editedDataToUpdate[k] = editedDataWithRefs[k]
                        }
                    } else if (editedDataWithRefs[k] !== before) {

                        editedDataToUpdate[k] = editedDataWithRefs[k]
                    }
                }
            })

            if (Object.keys(editedDataToUpdate).length > 0) {
                // only send data if they have really changed
                addAlwaysUpdateData(editedData, editedDataToUpdate, type)
                return this.trackSaving(updateData({_id: dataToEdit._id, ...editedDataToUpdate}, optimisticData), callback)
            } else {
                if (action.key === 'save_close') {
                    this.closeModal(action)
                } else if (action.navigate) {
                    this.doNavigate(action.navigate)
                }
            }

        } else {
            // create a new entry
            return this.trackSaving(createData(editedDataWithRefs, optimisticData), callback)
        }
    }
}


TypeEdit.propTypes = {
    type: PropTypes.string.isRequired,
    onClose: PropTypes.func.isRequired,
    createData: PropTypes.func.isRequired,
    updateData: PropTypes.func.isRequired,
    title: PropTypes.string,
    open: PropTypes.bool,
    dataToEdit: PropTypes.object,
    meta: PropTypes.object,
    // {hasPrev, hasNext}: shows the buttons for the previous / next entry
    navigation: PropTypes.object,
    // called with -1 / 1
    onNavigate: PropTypes.func
}


export default TypeEdit
