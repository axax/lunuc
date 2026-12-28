import React, {useEffect, useRef, useState} from 'react'
import {_t} from '../../util/i18n.mjs'
import {SettingsIcon} from '../../gensrc/ui/admin/icons'
import GenericForm from './GenericForm'
import Util from "../util/index.mjs";
import {CAPABILITY_MANAGE_CMS_TEMPLATE} from '../../extensions/cms/constants/index.mjs'
import {
    Typography,
    Checkbox
} from 'ui/admin'
import Async from './Async'
import { useKeyValuesGlobal, setKeyValue} from '../util/keyvalue'

const CodeEditor = (props) => <Async {...props}
                                     load={() =>import(/* webpackChunkName: "codeeditor" */ './CodeEditor')}/>


const SAVE_DELAY_MS = 1000

/*
 Edits a definition (json) in KeyValueGlobal.
 keys: candidates, the first one that exists is used (same order as on the server), otherwise the first is created
 */
function DefinitionEditor({keys, emptyValue, hint}) {
    const saveTimeout = useRef()
    const pendingSave = useRef()
    const {loading, data} = useKeyValuesGlobal(keys, {})

    // closed before the delay is over: save now
    useEffect(() => () => {
        clearTimeout(saveTimeout.current)
        if (pendingSave.current) {
            pendingSave.current()
        }
    }, [])

    if (loading) {
        return <div>loading...</div>
    }
    const key = keys.find(k => data[k]) || keys[0]

    return <div style={{marginBottom: '1.5rem'}}>
        <Typography variant="body2" sx={{fontFamily: 'monospace'}}>{key}</Typography>
        {hint && <Typography mb={1} variant="caption" component="div">{hint}</Typography>}
        <CodeEditor lineNumbers
                    identifier={`definition-${key}`}
                    type="json"
                    onChange={(json) => {
                        clearTimeout(saveTimeout.current)
                        pendingSave.current = null
                        if (!json) {
                            // not valid (yet): never overwrite the stored definition with it
                            return
                        }
                        pendingSave.current = () => {
                            pendingSave.current = null
                            setKeyValue({key, value: json, global: true, cacheVariables: [{keys}]}).catch(e => {
                                console.warn(`${key} not saved`, e)
                            })
                        }
                        saveTimeout.current = setTimeout(() => pendingSave.current && pendingSave.current(), SAVE_DELAY_MS)
                    }}>{data[key] || emptyValue}</CodeEditor>
    </div>
}

/*
 extraDefinitions: [{keys, hint}] further definitions (objects) shown below the one of the settings
 */
function GenericSettings({keyValues, keyDefinition, extraDefinitions, onSaveValues}) {
    const canMangeCmsTemplate = Util.hasCapability(_app_.user, CAPABILITY_MANAGE_CMS_TEMPLATE)
    const [showDefinition, setShowDefinition] = useState(false)

    const useKeyValues = useKeyValuesGlobal([keyValues], {})
    const useKeyDefinition = useKeyValuesGlobal([keyDefinition], {})

    if(useKeyValues.loading || useKeyDefinition.loading){
        return <div>loading...</div>
    }
    const settingValues = useKeyValues.data[keyValues] || {}
    const settingDefinition = useKeyDefinition.data[keyDefinition] || []

    return <div style={{padding: '1rem'}}>
        <Typography mb={2} variant="subtitle1">{_t('CmsViewEditorContainer.pagesettings')}</Typography>
        {canMangeCmsTemplate && <Checkbox
            sx={{position:'absolute', right: 0, top:0}}
            onChange={(e)=>{
                setShowDefinition(!showDefinition)
            }}
            checked={showDefinition}
            icon={<SettingsIcon />}
            checkedIcon={<SettingsIcon />}
        />}

        {showDefinition?
            <>
                <DefinitionEditor keys={[keyDefinition]} emptyValue={[]}/>
                {extraDefinitions && extraDefinitions.map(({keys, hint}) =>
                    <DefinitionEditor key={keys[0]} keys={keys} emptyValue={{}} hint={hint}/>)}
            </>
            :
            settingDefinition ?
                <GenericForm key="pageOptionForm" primaryButton={true}
                             caption={_t('CmsViewEditorContainer.save')} onClick={(formData) => {
                    //this.setState({PageOptions: formData})


                    setKeyValue({
                        key: keyValues,
                        value: formData,
                        global: true
                    }).then(()=>{
                        if(onSaveValues){
                            onSaveValues(formData)
                        }
                    }).catch(()=>{
                        if(onSaveValues){
                            onSaveValues(formData)
                        }
                    })

                }} fields={settingDefinition.reduce((obj, item) => {
                    return {...obj, [item.name]: item}
                }, {})} values={settingValues}/> : _t('CmsViewEditorContainer.noOptions')}</div>
}

export default GenericSettings
