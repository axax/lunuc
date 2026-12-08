import React from 'react'
import {
    TextField,
} from 'ui/admin'
import {_t} from '../../../util/i18n.mjs'
import GenericForm from '../../../client/components/GenericForm'
import {setKeyValue} from '../../../client/util/keyvalue'
import {setPropertyByPath} from '../../../client/util/json.mjs'

export default function CmsPageSeo(props){

    const {onChange, cmsPage, values, extension} = props

    let saveTimeout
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

        <TextField key="pageAuthor"
                   name="pageAuthor"
                   label={_t('CmsViewEditorContainer.pageAuthor')}
                   slotProps={{inputLabel:{
                       shrink: true,
                   }}}
                   onChange={(e) => {
                       onChange('author', null, e.target.value)
                   }}
                   sx={{ mt: 0, mb: 2 }}
                   value={values.author}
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
            clearTimeout(saveTimeout)
            saveTimeout = setTimeout(()=>{
                // other page extensions (e.g. pwa) are kept
                const notSaved = (e) => {
                    console.warn('PageExtensions not saved', e)
                    if (_app_.dispatcher && _app_.dispatcher.addNotification) {
                        _app_.dispatcher.addNotification({
                            key: 'cmsPageSeoNotSaved',
                            message: 'SEO-Einstellungen nicht gespeichert' + (e && e.message ? ': ' + e.message : '')
                        })
                    }
                }
                setKeyValue({key: 'PageExtensions-' + cmsPage.realSlug,value:{...extension.all, seo:extension.values},clearCache:true, global:true}).then((res)=>{
                    if (res && res.errors && res.errors.length) {
                        notSaved(res.errors[0])
                    }
                }).catch(notSaved)
            },250)

        }} primaryButton={false} fields={extension.definition} values={extension.values}></GenericForm>}


    </>

}
