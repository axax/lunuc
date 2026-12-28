import React, {useRef} from 'react'
import {
    TextField,
} from 'ui/admin'
import {_t} from '../../../util/i18n.mjs'
import GenericForm from '../../../client/components/GenericForm'
import {setPropertyByPath} from '../../../client/util/json.mjs'

export default function CmsPageSeo(props){

    const {onChange, cmsPage, values, extension, onExtensionsSave} = props

    // ref: a render between two changes must not lose the timer
    const saveTimeout = useRef()
    return <>
        <TextField key="pageTitle"
                   name="pageTitle"
                   label={_t('CmsViewEditorContainer.pageTitle')}
                   slotProps={{inputLabel:{
                       shrink: true,
                   }}}
                   onChange={(e) => {
                       let value = {...cmsPage.name, [_app_.lang]: e.target.value}
                       onChange('name', null, value)
                   }}
                   sx={{ mt: 0, mb: 2 }}
                   value={values.name ? values.name[_app_.lang] : ''}
                   fullWidth={true}/>

        <TextField key="pageKeywords"
                   name="pageKeywords"
                   label={_t('CmsViewEditorContainer.pageKeywords')}
                   slotProps={{inputLabel:{
                       shrink: true,
                   }}}
                   onChange={(e) => {
                       let value = {...cmsPage.keyword, [_app_.lang]: e.target.value}
                       onChange('keyword', null, value)
                   }}
                   sx={{ mt: 0, mb: 2 }}
                   value={values.keyword ? values.keyword[_app_.lang] : ''}
                   fullWidth={true}/>

        <TextField key="pageDescription"
                   name="pageDescription"
                   label={_t('CmsViewEditorContainer.pageDescription')}
                   slotProps={{inputLabel:{
                       shrink: true,
                   }}}
                   multiline={true}
                   onChange={(e) => {
                       let value = {...cmsPage.description, [_app_.lang]: e.target.value}
                       onChange('description', null, value)
                   }}
                   sx={{ mt: 0, mb: 2 }}
                   value={values.description ? values.description[_app_.lang] : ''}
                   fullWidth={true}/>
        {extension.definition && <GenericForm onChange={(e,p) => {
            if(!extension.values){
                extension.values = {}
            }
            setPropertyByPath(e.value,e.name,extension.values)
            if(extension.all){
                extension.all.seo = extension.values
            }
            clearTimeout(saveTimeout.current)
            saveTimeout.current = setTimeout(()=>{
                const notSaved = (e) => {
                    console.warn('PageExtensions not saved', e)
                    if (_app_.dispatcher && _app_.dispatcher.addNotification) {
                        _app_.dispatcher.addNotification({
                            key: 'cmsPageSeoNotSaved',
                            message: 'SEO-Einstellungen nicht gespeichert' + (e && e.message ? ': ' + e.message : '')
                        })
                    }
                }
                // only seo, the other page extensions (e.g. pwa) are kept by the server
                onExtensionsSave({seo: extension.values}).catch(notSaved)
                // the values can be large and every save is an entry in the history -> not after every short pause
            },1000)

        }} primaryButton={false} fields={extension.definition} values={extension.values}></GenericForm>}


    </>

}
