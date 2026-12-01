import React from 'react'
import {
    SimpleDialog,
    Box,
    Button
} from 'ui/admin'
import CmsElement from '../CmsElement'
import {getIconByKey} from '../../../../client/components/ui/impl/material/icon'
import GenericForm from '../../../../client/components/GenericForm'
import Util from '../../../../client/util/index.mjs'
import {CAPABILITY_MANAGE_CMS_TEMPLATE} from '../../constants/index.mjs'
import {_t} from '../../../../util/i18n.mjs'
import CmsContentImport from '../CmsContentImport'



export default function JsonDomAddElementDialog(props){

    const [currentElement, setCurrentElement] = React.useState(props.currentElement)
    React.useEffect(() => {
        setCurrentElement(props.currentElement)
    }, [props.currentElement])

    const [form, setForm] = React.useState(null)

    return <SimpleDialog fullWidth={true}
                         maxWidth="lg"
                         key="dialogProps"
                         open={true}
                         onClose={(event)=>{
                             if(event.key==='editParent'){
                                 props.onSelectParent(props.payload)
                             }else if(event.key==='Escape'){
                                 // escape: like cancel (also while no element is chosen yet)
                                 props.onClose({key: 'cancel'}, currentElement, form, props.payload)
                             }else if(event.key==='cancel' || currentElement){
                                 props.onClose(event, currentElement, form, props.payload)
                             }
                         }}
                         actions={[
                             !props.showElementSelector && {
                                 key:'editParent',
                                 label:_t('CmsViewEditorContainer.editParentComponent'),
                                 type: 'secondary'
                             },
                             {
                                 divider:true,
                                 key: 'cancel',
                                 label: _t('core.cancel'),
                                 type: 'secondary'
                             },
                             {
                                 key: 'save',
                                 // adding (selection step before) -> "add", editing an existing element -> "save"
                                 label: currentElement && !props.showElementSelector ? _t('core.save') : _t('core.add'),
                                 // nothing chosen yet
                                 disabled: props.showElementSelector && !currentElement,
                                 type: 'primary'
                             }]}
                         title={props.showElementSelector ? _t('JsonDomAddElementDialog.addElement') + (currentElement && currentElement.name ? ' (' + currentElement.name + ')' : '') :
                             _t('JsonDomAddElementDialog.editElement',{name: `${currentElement && currentElement.name? '(' + currentElement.name + ')' : ''}`})}>

        {/* selection: the element palette (search, recently used, groups) - a click selects the element */}
        {/* content from a file, web page, text or the AI: inserted at this place (not when wrapping an element) */}
        {props.showElementSelector && !currentElement && props.onInsertElements && !(props.payload && props.payload.wrap) &&
            <CmsContentImport onApply={(elements) => props.onInsertElements(elements)}/>}

        {props.showElementSelector && !currentElement &&
            <CmsElement onSelect={(item) => {
                setCurrentElement(item)
            }} hideAddCustom advanced={Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE)}/>}

        {/* selected element: name and icon, back to the selection */}
        {props.showElementSelector && currentElement && (() => {
            const Icon = getIconByKey(currentElement.icon)
            return <Box sx={{
                display: 'flex', alignItems: 'center', gap: 1.5, mb: 2, px: 1.5, py: 1,
                borderRadius: 2, border: '1px solid', borderColor: 'divider'
            }}>
                {Icon && <Box sx={{display: 'flex', color: 'primary.main'}}><Icon/></Box>}
                <Box sx={{flex: 1, fontWeight: 600}}>{currentElement.name}</Box>
                <Button size="small" onClick={() => setCurrentElement(null)}>{_t('JsonDomAddElementDialog.changeElement')}</Button>
            </Box>
        })()}


        {currentElement && currentElement.options &&
            <GenericForm primaryButton={false}
                         slug={props.slug}
                         onPosChange={({field, newIndex}) => {
                             const curKey = '!' + field.key + '!'
                             const newCurrentElement = Object.assign({},currentElement)
                             newCurrentElement.options = Object.assign({}, currentElement.options)

                             Object.keys(field.group).forEach(groupKey => {
                                 const from = newCurrentElement.options[curKey + groupKey + '!' + field.index],
                                     to = newCurrentElement.options[curKey + groupKey + '!' + newIndex]
                                 if (to && from) {
                                     newCurrentElement.options[curKey + groupKey + '!' + field.index] = to
                                     newCurrentElement.options[curKey + groupKey + '!' + newIndex] = from
                                 }
                             })
                             setCurrentElement(newCurrentElement)
                         }}
                         onButtonClick={(field) => {
                             const curKey = '!' + field.key + '!'

                             const newCurrentElement = Object.assign({},currentElement)
                             newCurrentElement.options = Object.assign({}, newCurrentElement.options)

                             if (field.action === 'add') {
                                 let curIdx = 0
                                 Object.keys(newCurrentElement.options).forEach(optionKey => {
                                     const formField = form.state.fields[optionKey]
                                     if (formField) {
                                         newCurrentElement.options[optionKey].value = formField
                                     }

                                     if (optionKey.startsWith(curKey)) {
                                         const parts = optionKey.split('!'),
                                             newIdx = parseInt(parts[parts.length - 1])
                                         if (newIdx > curIdx) {
                                             curIdx = newIdx
                                         }
                                     }
                                 })
                                 Object.keys(field.group).forEach(groupKey => {
                                     if (groupKey !== '_addButton') {
                                         const newItem = Object.assign({}, newCurrentElement.groupOptions[field.key][groupKey])
                                         delete newItem.value
                                         if (newItem.expandable === false) {
                                             delete newItem.expandable
                                         }
                                         newCurrentElement.options[curKey + groupKey + '!' + (curIdx + 1)] = newItem
                                     }
                                 })


                                 newCurrentElement.options['!' + field.key + '!delete!' + (curIdx + 1)] = {
                                     uitype: 'button',
                                     label: 'Löschen',
                                     action: 'delete',
                                     key: field.key,
                                     group: newCurrentElement.groupOptions[field.key],
                                     index: (curIdx + 1),
                                     newLine: true,
                                     expandable: false
                                 }

                             } else if (field.action === 'delete') {
                                 Object.keys(field.group).forEach(groupKey => {
                                     delete newCurrentElement.options[curKey + groupKey + '!' + field.index]
                                 })
                                 delete newCurrentElement.options[curKey + 'delete!' + field.index]

                             }
                             setCurrentElement(newCurrentElement)
                         }}
                         onRef={setForm}
                         onFieldsChange={(newFields)=>{

                             const newCurrentElement = Object.assign({},currentElement)
                             newCurrentElement.options = Object.assign({}, currentElement.options, newFields)
                             newCurrentElement.defaults = Object.assign({}, currentElement.defaults)
                             newCurrentElement.defaults.$inlineEditor = Object.assign({}, currentElement.defaults.$inlineEditor)
                             newCurrentElement.defaults.$inlineEditor.options = Object.assign({}, currentElement.defaults.$inlineEditor.options, newFields)
                             Object.keys(form.state.fields).forEach(key=>{
                                 newCurrentElement.options[key].value = form.state.fields[key]
                             })
                             setCurrentElement(newCurrentElement)

                         }}
                         trigger={currentElement.trigger}
                         fields={currentElement.options}/>}

    </SimpleDialog>
}