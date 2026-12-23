import React from 'react'
import Hook from 'util/hook.cjs'
import Async from 'client/components/Async'
import {
    SimpleSwitch,
    SimpleButton
} from 'ui/admin'
import Util from '../../client/util/index.mjs'
import {client} from 'client/middleware/graphql'
import config from 'gen/config-client'
import {_t, registerTrs} from '../../util/i18n.mjs'
import {performFieldProjection} from '../../util/project.mjs'
import {toCsv} from '../../util/csv.mjs'
import {addFilterField, hasFilterValue} from '../../client/util/filterOperators.mjs'

import {translations} from './translations/admin'
import {propertyByPath, setPropertyByPath} from '../../client/util/json.mjs'

import {openWindow} from '../../client/util/window'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {parseStyles} from '../../client/util/style'

import DomUtil from '../../client/util/dom.mjs'
import {CAPABILITY_ADMIN_OPTIONS} from "../../util/capabilities.mjs";
import {getImageTag} from '../../client/util/media'
import {translateText} from "../../client/util/translate.mjs";

registerTrs(translations, 'GenericData')

const GenericForm = (props) => <Async {...props}
                                      load={() =>import(/* webpackChunkName: "admin" */ '../../client/components/GenericForm')}/>

const Typography = (props) => <Async {...props} expose="Typography"
                                     load={() =>import(/* webpackChunkName: "admin" */ '../../gensrc/ui/admin')}/>

// list of the entries of another definition that reference the edited entry (uitype referencingEntries)
const ReferencingEntries = (props) => <Async {...props}
                                             load={() => import(/* webpackChunkName: "admin" */ './components/ReferencingEntries')}/>


const findField = (definition, key) => {
    if (definition && definition.structure && definition.structure.fields) {
        if (key.startsWith('data.')) {
            key = key.substring(5)
        }
        return definition.structure.fields.find(f => f.name === key)
    }
}

// labels of referenced entries (GenericData fields) shown in the type table, by _id
const refLabels = {}
let refLoading = null

const refLabelOf = (data, field) => {
    if (!data) return ''
    if (typeof data === 'string') {
        try {
            data = JSON.parse(data)
        } catch (e) {
            return ''
        }
    }
    const keys = [].concat(field && field.pickerField ? field.pickerField : ['name', 'title'])
    const parts = keys.map(k => {
        let v = data[k]
        if (v && v.constructor === Object) v = v[_app_.lang] || Object.values(v)[0]
        return v
    }).filter(v => v !== undefined && v !== null && v !== '')
    return parts.join(' | ')
}

/*
 a reference is stored as id, as {_id, data} or as an array of them; ids without data are loaded once
 (one query for all missing ids) and the table is rendered again
 */
const renderReference = (value, field, missing, onUpdate) => {
    const list = (Array.isArray(value) ? value : [value]).filter(Boolean)
    // pickerField with a path into a further reference (e.g. ["name", "parent.name"]): same label as in the picker
    const withPath = hasReferencePath(field)
    return list.map(v => {
        if (typeof v === 'object') {
            const label = v.data ? (withPath ? labelOfRefData(v.data, field, onUpdate) : refLabelOf(v.data, field)) : ''
            if (label) {
                if (v._id && !withPath) refLabels[v._id] = label
                return label
            }
            v = v._id
        }
        if (!v) return ''
        if (withPath && OBJECT_ID.test(String(v))) {
            const id = String(v)
            if (refData[id] === undefined) {
                loadRefData(id, onUpdate)
                return '…'
            }
            return refData[id] ? (labelOfRefData(refData[id], field, onUpdate) || id) : id
        }
        if (refLabels[v] !== undefined) return refLabels[v] || v
        missing.add(String(v))
        return '…'
    }).filter(Boolean).join(', ')
}

const loadReferences = (missing, container) => {
    const ids = Array.from(missing).filter(id => refLabels[id] === undefined && /^[0-9a-f]{24}$/.test(id))
    if (!ids.length || refLoading) return
    refLoading = client.query({
        fetchPolicy: 'cache-first',
        query: 'query genericDatas($filter:String,$limit:Int){genericDatas(filter:$filter,limit:$limit){results{_id data definition{structure}}}}',
        variables: {limit: ids.length, filter: ids.map(id => `_id==${id}`).join(' || ')}
    }).then(({data}) => {
        const results = (data && data.genericDatas && data.genericDatas.results) || []
        results.forEach(r => {
            let structure = r.definition && r.definition.structure
            if (typeof structure === 'string') {
                try {
                    structure = JSON.parse(structure)
                } catch (e) {
                    structure = null
                }
            }
            refLabels[r._id] = refLabelOf(r.data, structure && structure.pickerField ? {pickerField: structure.pickerField} : null)
        })
        // ids that were not found are shown as they are
        ids.forEach(id => {
            if (refLabels[id] === undefined) refLabels[id] = ''
        })
    }).catch(e => {
        console.warn('references could not be loaded', e)
        ids.forEach(id => refLabels[id] = '')
    }).finally(() => {
        refLoading = null
        if (container && container.forceUpdate) container.forceUpdate()
    })
}

/*
 pickerField with a path into a referenced entry, e.g. ["name", "parent.name"] for a Bereich with its parent:
 the label is "Erfolgsrechnung / Feuerwehr RTL". The reference can be an id, {_id, data} or an array of them;
 the data of entries that are only referenced by id are loaded once (batched) and cached by _id.
 Dotted paths into normal objects (e.g. "meta.mobile") keep working as before.
 */
const OBJECT_ID = /^[0-9a-f]{24}$/
const refData = {}
let refDataQueue = null

const parseRefData = data => {
    if (typeof data === 'string') {
        try {
            return JSON.parse(data)
        } catch (e) {
            return {}
        }
    }
    return data || {}
}

const loadRefData = (id, onUpdate) => {
    if (!refDataQueue) {
        refDataQueue = {ids: new Set(), callbacks: new Set()}
        setTimeout(() => {
            const {ids, callbacks} = refDataQueue
            refDataQueue = null
            const list = Array.from(ids)
            client.query({
                fetchPolicy: 'cache-first',
                query: 'query genericDatas($filter:String,$limit:Int){genericDatas(filter:$filter,limit:$limit){results{_id data}}}',
                variables: {limit: list.length, filter: list.map(i => `_id==${i}`).join(' || ')}
            }).then(({data}) => {
                ((data && data.genericDatas && data.genericDatas.results) || []).forEach(r => {
                    refData[r._id] = parseRefData(r.data)
                })
            }).catch(e => {
                console.warn('references for label could not be loaded', e)
            }).finally(() => {
                // not found: no further requests
                list.forEach(i => {
                    if (refData[i] === undefined) refData[i] = null
                })
                callbacks.forEach(cb => cb())
            })
        }, 0)
    }
    if (refData[id] === undefined) {
        refDataQueue.ids.add(id)
    }
    if (onUpdate) {
        refDataQueue.callbacks.add(onUpdate)
    }
}

const labelText = v => {
    if (v && v.constructor === Object) {
        v = v[_app_.lang] || Object.values(v).find(x => typeof x === 'string')
    }
    return v === undefined || v === null ? '' : String(v)
}

// returns {isRef, value}: isRef false if the first part of the path is not a reference
const referencedValue = (data, path, onUpdate) => {
    const dot = path.indexOf('.')
    let ref = data[path.substring(0, dot)]
    const subPath = path.substring(dot + 1)
    if (Array.isArray(ref)) {
        ref = ref[0]
    }
    if (ref && ref.constructor === Object && ref._id) {
        if (ref.data) {
            return {isRef: true, value: propertyByPath(subPath, parseRefData(ref.data))}
        }
        ref = String(ref._id)
    }
    if (typeof ref !== 'string' || !OBJECT_ID.test(ref)) {
        return {isRef: false}
    }
    if (refData[ref] === undefined) {
        loadRefData(ref, onUpdate)
        return {isRef: true, value: ''}
    }
    return {isRef: true, value: refData[ref] ? propertyByPath(subPath, refData[ref]) : ''}
}

const labelWithReferences = (data, pickerField, onUpdate) => {
    const pickers = [].concat(pickerField || [])
    if (!data || !pickers.some(p => typeof p === 'string' && p.indexOf('.') > 0)) {
        return null
    }
    let hasRef = false
    const parts = pickers.map(p => {
        if (typeof p !== 'string') return ''
        if (p.indexOf('.') > 0) {
            const {isRef, value} = referencedValue(data, p, onUpdate)
            if (isRef) {
                hasRef = true
                return labelText(value)
            }
        }
        return labelText(propertyByPath(p, data))
    })
    return hasRef ? parts.filter(Boolean).join(' / ') : null
}

const hasReferencePath = field => !!field && [].concat(field.pickerField || []).some(p => typeof p === 'string' && p.indexOf('.') > 0)

// label of a referenced entry by the pickerField of the field, paths into references resolved ("Bereich / Parent")
const labelOfRefData = (data, field, onUpdate) => {
    const label = labelWithReferences(parseRefData(data), field.pickerField, onUpdate)
    return label !== null && label !== undefined ? label : refLabelOf(data, field)
}

export default () => {


    /*
        TypesContainer: gets called before the table is rendered

        add some extra data to the table
     */
    Hook.on('TypeTable', ({type, dataSource, data, container}) => {
        if (type === 'GenericData' && data.results.length > 0) {
            const missingRefs = new Set()
            // one callback for the whole table: references loaded later trigger a single re-render
            const rerender = () => {
                if (container && container.forceUpdate) container.forceUpdate()
            }
            dataSource.forEach((row, i) => {
                const item = data.results[i],
                    structure = item.definition ? item.definition.structure : {}

                if (structure && item.data) {
                    if(structure.rowStyle){
                        const styleString = Util.replacePlaceholders(structure.rowStyle, {Util, ...item})

                        if(styleString) {
                            row.style = parseStyles(styleString)
                        }
                    }

                    if (structure && structure.columns) {
                        // (no reverse() here: it changed the shared structure and the order of the columns on every render)
                        structure.columns.forEach(col=>{
                            const field = structure.fields && structure.fields.find(f => f.name === col.field)
                            if(col.format==='image'){
                                row['data_' + col.field] = getImageTag(item.data[col.field], {size:'avatar',height: 40})
                            }else if(col.format==='date'){
                                row['data_' + col.field] =  Util.formattedDatetime(item.data[col.field],{hour:undefined, minute:undefined, second:undefined})
                            }else if(field && field.type === 'GenericData' && !col.format){
                                // reference: name of the referenced entry instead of its id
                                row['data_' + col.field] = renderReference(item.data[col.field], field, missingRefs, rerender)
                            }else{
                                const value = propertyByPath(col.field,item.data)
                                // a boolean is not rendered by react
                                row['data_' + col.field] = typeof value === 'boolean' ? (value ? '✓' : '') : value
                            }
                        })

                    }
                    if (structure.titleTemplate) {

                        row.data = Util.replacePlaceholders(structure.titleTemplate, {Util, ...item})

                        if (structure.titleIsHtml) {

                            row.data = <div dangerouslySetInnerHTML={{
                                __html: row.data
                            }}/>
                        }

                    } else {

                        let pickerFields

                        if (structure.pickerField) {
                            // can be a String or an Array
                            pickerFields = structure.pickerField
                        } else if (item.data.title) {
                            // take title attribute if available
                            pickerFields = 'title'

                        } else {

                            // take the fist attribute of the object if none is specified
                            const keys = Object.keys(item.data)

                            if (keys.length > 0) {
                                pickerFields = keys[0]
                            }
                        }
                        if (pickerFields) {
                            if (pickerFields.constructor !== Array) {
                                pickerFields = [pickerFields]
                            }
                            row.data = ''
                            pickerFields.forEach(picker => {
                                if (item.data[picker]) {

                                    let value

                                    if (item.data[picker].constructor === Object) {
                                        //TODO it is not save to assume that it is a localized value
                                        value = item.data[picker][_app_.lang]
                                    } else {
                                        value = item.data[picker]
                                    }

                                    if (value) {
                                        if (row.data) {
                                            row.data += ' | '
                                        }
                                        row.data += value
                                    }
                                }
                            })

                            if (row.data.length > 83) {
                                row.data = row.data.substring(0, 80) + '...'
                            }
                        }
                    }
                }

            })
            if (missingRefs.size) {
                loadReferences(missingRefs, container)
            }
        }
    })

    Hook.on('TypeTableColumns', ({type, columns, data}) => {
        if (type === 'GenericData' && data && data.results.length > 0) {
            const item = data.results[0],
                structure = item.definition ? item.definition.structure : {}

            if (structure && structure.columns) {

                const structureColumns = structure.columns.slice(0)

                const dataFieldIndex = columns.findIndex(f=>f.id==='data')
                if(dataFieldIndex>=0 && !structure.titleTemplate){
                    columns.splice(dataFieldIndex, 1)
                }
                structureColumns.reverse().forEach(col=>{
                    columns.splice(1, 0, {
                        title: col.label || col.field,
                        id: 'data_'+col.field,
                        sortid: 'data.'+col.field,
                        sortable: true
                    })
                })

            }
        }
    })

    Hook.on('TypeCreateEdit', ({type, props, meta, formFields, dataToEdit, askForSaving, parentRef}) => {
        if (type === 'GenericData') {
            if (!dataToEdit) {
                // create empty object
                dataToEdit = {}

                const data = meta.TypeContainer.state.data
                if (data.meta) {
                    dataToEdit.definition = JSON.parse(data.meta)
                }

                const {baseFilter} = Util.extractQueryParams(window.location.search.substring(1))

                // if there is a base filter set try to use its value to set as default when creating a new object
                if (baseFilter) {
                    const query = Util.extractQueryParams(baseFilter.replace(/==/g, '='))
                    Object.keys(query).forEach(key => {
                        let value = query[key]
                        if (value) {

                            const field = findField(dataToEdit.definition, key)

                            if (field) {
                                if (field.type === 'Boolean') {
                                    value = value === 'true' ? true : false
                                }
                            }

                            setPropertyByPath(value, key, dataToEdit)
                        }
                    })
                }
            }


            if (!dataToEdit.definition && meta.TypeContainer.pageParams.meta) {
                dataToEdit.definition = meta.TypeContainer.pageParams.meta
            }

            if (dataToEdit.definition && (dataToEdit.definition.structure || dataToEdit.definition.constructor === String)) {
                if (!dataToEdit.definition.structure) {

                    client.query({
                        query: `query genericDataDefinitions($filter:String){genericDataDefinitions(filter:$filter){results{_id name structure}}}`,
                        variables: {
                            filter: `_id=${dataToEdit.definition} || name==${dataToEdit.definition}`
                        }
                    }).then(response => {
                        if (response.data.genericDataDefinitions.results) {

                            const definition = response.data.genericDataDefinitions.results[0]

                            let newDataToEdit = Object.assign({}, dataToEdit, {
                                definition: Object.assign({}, definition, {structure: JSON.parse(definition.structure)}),
                                createdBy: _app_.user
                            })


                            parentRef.setState({dataToEdit: newDataToEdit})
                        }
                    }).catch(error => {
                        console.error(error.message)
                    })
                    props.children = <React.Fragment>
                        loading structure...
                    </React.Fragment>

                } else {

                    const structure = meta && meta.structure? meta.structure : dataToEdit.definition.structure,
                        dataObject = dataToEdit.data || {}


                    if(structure.fullScreen) {
                        props.fullScreen = true
                        delete props.fullScreenMobile
                    }

                    if(structure.css){
                        DomUtil.createAndAddTag('style', 'head', {
                            textContent: structure.css,
                            id:'cssGenericForm'
                        })
                    }

                    const newFields = Object.assign({}, formFields)
                    const newDataToEdit = Object.assign({}, dataToEdit)
                    delete newFields.data
                    delete newDataToEdit.data
                    newFields.definition.readOnly = true


                    let overrideTranslations = false, translateTimeout = 0
                    const userHasCapa = Util.hasCapability({userData: _app_.user}, CAPABILITY_ADMIN_OPTIONS)

                    const actions = structure.actions
                    if (actions && actions.length) {
                        for(const action of actions) {

                            let condition = action.if
                            if (typeof condition === 'string' && condition.indexOf('${') >= 0) {
                                try {
                                    condition = new Function('const data=this.data,_id=this._id,Util=this.Util;return `' + condition.replace(/`/g, '\\`') + '`').call({
                                        data: dataObject,
                                        _id: dataToEdit._id,
                                        Util
                                    })
                                } catch (e) {
                                    console.log('Error in action.if', action.key, e)
                                    condition = false
                                }
                            }

                            if (condition !== false && condition !== 'false') {
                                props.actions.unshift(action)
                            }
                        }
                    }

                    props.title = <React.Fragment>
                        {structure.title || newDataToEdit.definition.name}{newDataToEdit._id && userHasCapa ? ' (' + newDataToEdit._id + ')' : ''}
                        <div
                            style={{float: 'right', textAlign: 'right', display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', justifyContent: 'flex-end'}}>
                            {/* fields with placement: 'header' are rendered here by GenericForm */}
                            <span data-form-header-slot="" style={{display: 'contents'}}/>
                            {userHasCapa && [<SimpleButton
                            key="showJson" size="small" variant="contained"
                            color="primary"
                            onClick={() => {

                                const a = document.createElement('a'),
                                    blob = new Blob([JSON.stringify(dataObject, null, 2)], {'type': 'text/plain'})
                                a.href = window.URL.createObjectURL(blob)
                                // a.download = 'json.txt'
                                a.target = '_blank'
                                a.click()

                            }}>Show JSON</SimpleButton>,
                            <SimpleButton key="autoTranslate" size="small" variant="contained"
                                          color="primary"
                                          onClick={() => {
                                              structure.fields.forEach(field => {
                                                  if (field.localized) {

                                                      const name = field.name

                                                      if (!dataObject[name]) {
                                                          dataObject[name] = newFields[name]
                                                      }
                                                      if (dataObject[name] && dataObject[name].constructor === String) {
                                                          dataObject[name] = {[config.DEFAULT_LANGUAGE]: dataObject[name]}
                                                      }

                                                      const obj = dataObject[name]
                                                      if (obj) {
                                                          config.LANGUAGES.forEach(lang => {
                                                              if ((overrideTranslations || !obj[lang]) && lang !== config.DEFAULT_LANGUAGE) {
                                                                  translateText({text: obj[config.DEFAULT_LANGUAGE], toIso:lang, fromIso: config.DEFAULT_LANGUAGE}).then(({toIso,text}) => {
                                                                      dataObject[name][toIso] = text
                                                                      clearTimeout(translateTimeout)
                                                                      translateTimeout = setTimeout(() => {
                                                                          parentRef.setState({
                                                                              forceSave: true,
                                                                              dataToEdit: {
                                                                                  ...dataToEdit,
                                                                                  data: dataObject
                                                                              }
                                                                          })
                                                                      }, 1000)
                                                                  })
                                                              }
                                                          })
                                                      }
                                                  }
                                              })
                                          }}>Autotranslate
                            </SimpleButton>,
                            <SimpleSwitch key="overrideTranslations" label="Override Translations"
                                          name="overrideTranslations"
                                          onChange={(e) => {
                                              overrideTranslations = e.target.checked
                                          }}/>
                        ]}
                        </div>
                    </React.Fragment>

                    structure.fields.forEach((field) => {
                        const oriName = field.name, newName = 'data_' + oriName
                        newFields[newName] = Object.assign({}, field, {name: newName})


                        if (field.localized) {
                            newDataToEdit[newName] = dataObject[oriName]
                        }else if(field.uitype==='wrapper' && field.type==='Object') {
                            newDataToEdit[newName] = dataObject[oriName] && dataObject[oriName].constructor === String ? JSON.parse(dataObject[oriName]) : dataObject[oriName]
                        } else {
                            newDataToEdit[newName] = dataObject[oriName] && dataObject[oriName].constructor === Object ? JSON.stringify(dataObject[oriName]) : dataObject[oriName]
                        }
                        // only a missing value gets the default: false (switch off) and 0 are values
                        const currentValue = newDataToEdit[newName]
                        if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== '' &&
                            (currentValue === undefined || currentValue === null || currentValue === '')) {
                            try {
                                newDataToEdit[newName] = eval(field.defaultValue)
                            } catch (e) {
                                console.warn(`default value ${field.defaultValue} cannot be evalved`)
                                newDataToEdit[newName] = field.defaultValue
                            }
                        }
                    })

                    if (structure.extendFields) {
                        deepMergeToFirst(newFields, structure.extendFields)

                    }

                    // CmsEditor fields can take over the content of the same field of another entry
                    // of this type (template picker in the GenericForm). After extendFields, so a
                    // uitype set there counts as well
                    const genericTypeName = newDataToEdit.definition && newDataToEdit.definition.name
                    if (genericTypeName) {
                        Object.keys(newFields).forEach(key => {
                            const formField = newFields[key]
                            if (key.startsWith('data_') && formField && formField.uitype === 'CmsEditor' && formField.showTemplates !== false) {
                                newFields[key] = Object.assign({}, formField, {
                                    templateSource: {
                                        genericType: genericTypeName,
                                        field: key.substring(5),
                                        excludeId: dataToEdit._id
                                    }
                                })
                            }
                        })
                    }

                    // override default
                    props.children = <GenericForm autoFocus
                                        onRef={ref => {
                                             if(ref) {
                                                 parentRef.createEditForm = ref
                                             }
                                         }}
                                        primaryButton={false}
                                        fields={newFields}
                                        trigger={structure.trigger}
                                        values={askForSaving?dataToEdit:newDataToEdit}/>
                }
            } else {

                const newFields = Object.assign({}, formFields)
                newFields.definition.readOnly = false

                delete newFields.data
                delete dataToEdit.definition
                // override default
                props.children = <React.Fragment>
                    <Typography key="GenericDataLabel" variant="subtitle1"
                                              gutterBottom>{_t('GenericData.createNewHint')}</Typography>
                    <GenericForm key="genericForm" autoFocus onRef={ref => {
                        if(ref) {
                            parentRef.createEditForm = ref
                        }
                    }} onBlur={event => {
                        Hook.call('TypeCreateEditBlur', {type, event})
                    }} onChange={field => {
                    }} primaryButton={false} fields={newFields} values={dataToEdit}/>
                </React.Fragment>
            }

        }
    })

    Hook.on('TypeCreateEditBeforeSave', function ({type, editedData, optimisticData}) {
        if (type === 'GenericData' && editedData && editedData.definition) {
            const definition = editedData.definition.constructor === Array ? editedData.definition[0] : editedData.definition,
                dataObject = {},
                optimisticDataObject = {}


            if (definition.structure.constructor === String) {
                definition.structure = JSON.parse(definition.structure)
            }

            // Combine data attributes to the data object
            definition.structure.fields.forEach(field => {
                if (field.uitype === 'referencingEntries') {
                    // display only, nothing to save
                    delete editedData['data_' + field.name]
                    delete optimisticData['data_' + field.name]
                    return
                }
                if(field.uitype==='wrapper' && field.subFields){
                    const fieldData = editedData['data_' + field.name]
                    let newFieldData
                    if(fieldData) {
                        newFieldData = JSON.parse(JSON.stringify(fieldData))
                        const subFields = field.subFields.constructor === Object ? Object.values(field.subFields) : field.subFields
                        subFields.forEach(subField => {
                            if (subField.lookup) {
                                newFieldData.forEach(data => {
                                    if (data[subField.name]) {
                                        data[subField.name] = data[subField.name].map(f => f._id || f)
                                    }
                                })
                            }
                        })
                    }
                    optimisticDataObject[field.name] = fieldData
                    dataObject[field.name] = newFieldData
                }else if (field.genericType || field.lookup) {
                    // only keep reference _id
                    const fieldData = editedData['data_' + field.name]
                    if (fieldData && fieldData.constructor === Array && fieldData.length > 0 && fieldData[0]._id) {
                        if (field.metaFields) {
                            dataObject[field.name] = fieldData.map(e => ({_id: e._id, metaValues: e.metaValues}))
                        } else {
                            dataObject[field.name] = fieldData.map(e => e._id)
                        }
                    } else if (fieldData && fieldData._id) {
                        if (field.metaFields) {
                            dataObject[field.name] = {_id: fieldData._id, metaValues: fieldData.metaValues}
                        } else {
                            dataObject[field.name] = fieldData._id
                        }
                    } else {
                        dataObject[field.name] = editedData['data_' + field.name]
                    }
                    // we keep resolved values for the optimisticDataObject
                    optimisticDataObject[field.name] = editedData['data_' + field.name]
                } else {

                    let currentDataAttr
                    if (field.type === 'Object' && !(editedData['data_' + field.name] instanceof Object)) {
                        try {
                            currentDataAttr = JSON.parse(editedData['data_' + field.name])
                        } catch (e) {
                            console.log(e, field.name + ' -> ' + editedData['data_' + field.name])
                        }
                    } else {
                        currentDataAttr = editedData['data_' + field.name]
                    }
                    dataObject[field.name] = optimisticDataObject[field.name] = currentDataAttr
                }

                // delete data attribute
                delete editedData['data_' + field.name]
                delete optimisticData['data_' + field.name]
            })
            editedData.data = JSON.stringify(dataObject)
            optimisticData.data = optimisticDataObject

        }
    })


    /*
    Send the name of the generic type as meta data
     */
    Hook.on('TypeTableBeforeEdit', function ({type, data, variables, fieldsToLoad}) {
        if (type === 'GenericData' && data.definition) {
            variables.meta = data.definition.name
            if (data.definition.structure && fieldsToLoad.indexOf('data') < 0) {
                if (data.definition.structure.fields.some(f => f.vagueLookup === false)) {
                    fieldsToLoad.push('data')
                }
            }
        }
    })


    // add some extra data to the table
    Hook.on('TypeTableAction', function ({type, actions, pageParams, data}) {
        if (type === 'GenericData') {

            // the import puts columns with the names of the fields of the definition into data (genericdata/server.mjs)
            const importAction = actions.find(f => f.key === 'import')
            const first = data && data.results && data.results[0]
            if (importAction && first && first.definition) {
                let structure = first.definition.structure
                if (typeof structure === 'string') {
                    try {
                        structure = JSON.parse(structure)
                    } catch (e) {
                        structure = null
                    }
                }
                if (structure && structure.fields) {
                    importAction.knownFields = structure.fields.map(f => f.name)
                }
            }

            const exportAction = actions.find(f => f.key === 'export')

            if (exportAction) {
                // the fields are inside data: keep data/definition also for the export of the visible columns
                exportAction.keepFields = ['data', 'definition']

                // csv with one column per field of the definition
                exportAction.toCsv = (entries) => {
                    const parse = v => {
                        if (typeof v === 'string') {
                            try {
                                return JSON.parse(v)
                            } catch (e) {
                                return null
                            }
                        }
                        return v
                    }
                    const fields = {}, header = ['_id', 'date'], seen = new Set(header)
                    const items = entries.map(res => {
                        const definition = parse(res.definition)
                        const structure = definition && parse(definition.structure)
                        if (structure && structure.fields) {
                            structure.fields.forEach(field => {
                                fields[field.name] = field
                                if (!seen.has(field.name)) {
                                    seen.add(field.name)
                                    header.push(field.name)
                                }
                            })
                        }
                        const data = parse(res.data) || {}
                        Object.keys(data).forEach(key => {
                            if (!seen.has(key)) {
                                seen.add(key)
                                header.push(key)
                            }
                        })
                        return {_id: res._id, date: Util.formattedDatetimeFromObjectId(res._id), ...data}
                    })

                    return toCsv(items, {
                        separator: ',', header, quoteAll: true,
                        formatValue: (value, fieldName) => {
                            if (value === null || value === undefined) {
                                return ''
                            }
                            if (value.constructor === Array) {
                                // references as comma separated ids (the import splits them again)
                                return value.map(item => item && item._id ? item._id : item).join(',')
                            }
                            if (fields[fieldName] && fields[fieldName].csvFormat === 'date' && value.constructor !== Object) {
                                return Util.formattedDatetime(value, {hour: undefined, minute: undefined, second: undefined})
                            }
                            return value
                        }
                    })
                }
            }
        }
    })


    /*
        TypePicker: This gets called after the user picks items in a new window
        filter the object with only the attributes that are specified as pickerFields
     */
    Hook.on('TypePickerBeforeHandlePick', function ({type, fieldsToProject, rawValue}) {

        if (type === 'GenericData') {

            let dataFieldsToProject

            if (fieldsToProject.length === 0 && rawValue.definition && rawValue.definition.structure) {
                dataFieldsToProject = rawValue.definition.structure.pickerField
                if (dataFieldsToProject && dataFieldsToProject.constructor !== Array) {
                    dataFieldsToProject = [dataFieldsToProject]
                }
            } else {
                dataFieldsToProject = fieldsToProject.slice(0)
            }
            if (dataFieldsToProject) {
                // "parent.name": keep the reference (id) itself, the label is resolved from it
                dataFieldsToProject = dataFieldsToProject.map(f => {
                    if (typeof f === 'string' && f.indexOf('.') > 0) {
                        const first = f.substring(0, f.indexOf('.'))
                        const v = parseRefData(rawValue.data)[first]
                        if (typeof v === 'string' && OBJECT_ID.test(v)) {
                            return first
                        }
                    }
                    return f
                }).filter((f, i, arr) => arr.indexOf(f) === i)
            }

            if (dataFieldsToProject && dataFieldsToProject.length > 0) {
                // project data
                try {
                    const newData = performFieldProjection(dataFieldsToProject, rawValue.data)

                    rawValue.data = newData
                    delete rawValue.definition
                } catch (e) {
                    console.log('Error in TypePickerBeforeHandlePick', e)
                }

                fieldsToProject.splice(0, fieldsToProject.length)
                fieldsToProject.push('_id')
                fieldsToProject.push('data')

            }
        }
    })


    /*
        TypePicker: This gets called before the query string is built
     */
    Hook.on('TypePickerBeforeQueryString', function ({type, finalFields}) {

        if (type === 'GenericData') {

            finalFields.splice(0, finalFields.length)

            finalFields.push('data')


        }
    })


    /*
      TypePicker: This gets called after the user types in the picker field and before data are loaded
   */
    Hook.on('TypePickerBeforeHandleChange', function ({value, searchFields, type}) {
        if (type === 'GenericData') {

            if (searchFields) {
                for (let i = 0; i < searchFields.length; i++) {
                    if (!searchFields[i].startsWith('data.')) {
                        searchFields[i] = 'data.' + searchFields[i]
                    }
                }
            }
        }
    })


    /*
      TypesContainer: This gets called before the filter dialog is shown
   */
    Hook.on('TypesContainerBeforeFilterDialog', function ({type, filterFields}) {
        if (type === 'GenericData') {
            if (this.state.data.meta) {
                const definition = JSON.parse(this.state.data.meta)
                if (definition.structure) {
                    delete filterFields.definition

                    definition.structure.fields.forEach(field => {
                        if (field.searchable) {
                            const filterField = Object.assign({}, field, {
                                tab: null,
                                required: false,
                                validatePattern: null,
                                fullWidth: true
                            })

                            if (field.uitype !== 'datetime') {
                                addFilterField(filterFields, 'data.' + field.name, filterField)
                            } else {
                                filterFields['data.' + field.name] = filterField

                                filterFields['data.' + field.name].fullWidth = false
                                filterFields['data.' + field.name].twoThirdWidth = true

                                filterFields['__operator.data.' + field.name] = {
                                    label: 'Vergleichsoperator',
                                    enum: [
                                        {
                                            value: '==',
                                            name: 'ist gleich'
                                        },
                                        {
                                            value: '>',
                                            name: 'ist grösser'
                                        },
                                        {
                                            value: '<',
                                            name: 'ist kleiner'
                                        }
                                    ],
                                    tab: null,
                                    required: false,
                                    thirdWidth: true
                                }
                            }
                        }

                    })
                }
            }

        }
    })


    /*
     TypesContainer: This gets called before the filter dialog is shown
  */
    Hook.on('TypesContainerBeforeFilterLabel', function ({type, payload}) {
        if (type === 'GenericData') {
            if (this.state.data && this.state.data.meta) {
                const definition = JSON.parse(this.state.data.meta)
                if (definition.structure) {

                    const newPrettyFilter = {}

                    if(payload.prettyFilter.createdBy){
                        newPrettyFilter['Kunde'] = payload.prettyFilter.createdBy
                    }

                    definition.structure.fields.forEach(field => {

                        let value = payload.prettyFilter['data.'+field.name]
                        if(hasFilterValue(payload.prettyFilter, 'data.' + field.name)){

                            if(field.enum){
                                const tmp = field.enum.find(f=>f.value===value)
                                if(tmp){
                                    value = tmp.name
                                }
                            }else  if (field.uitype === 'datetime') {

                                value = new Date(value)
                            }
                            const key = field.label || field.name

                            newPrettyFilter['__operator.'+key] = payload.prettyFilter['__operator.data.'+field.name]

                            newPrettyFilter[key] = value
                        }

                    })

                    payload.prettyFilter = newPrettyFilter
                }
            }
        }
    })


    /*
      TypesContainer: This gets called before the filter dialog is shown
   */
    Hook.on('typeDataToLabel', function (context) {

        if (context.item.__typename === 'GenericData') {
            const definition = context.item.definition
            try {
                if (typeof context.item.data === 'object') {
                    context.item = context.item.data
                } else {
                    context.item = JSON.parse(context.item.data)
                }
            } catch (e) {
                console.log(e)
            }

            if (!context.pickerField) {
                if (definition) {
                    try {
                        context.pickerField = definition.structure.pickerField
                    } catch (e) {
                        console.log(e)
                    }
                }
            }

            // e.g. ["name", "parent.name"] -> "Erfolgsrechnung / Feuerwehr RTL"
            if (context.item && context.item.constructor === Object) {
                const label = labelWithReferences(context.item, context.pickerField, context.onUpdate)
                if (label !== null) {
                    context.item = label
                }
            }
        }
    })


    // field that lists referencing entries (e.g. Beiträge of a Bereich). It sits in its own tab,
    // tab panels are only rendered when active, so the entries are loaded when the tab is opened
    Hook.on('GenericFormField', function ({field, fieldKey, result}) {
        if (field.uitype === 'referencingEntries') {
            const values = this.state.valuesOri || this.props.values || {}
            result.component = <ReferencingEntries key={fieldKey} field={field} ownerId={values._id}/>
        }
    })


    Hook.on('TypeCreateEditAction', ({type, action, dataToEdit}) => {

        if (type === 'GenericData' && action.url) {
            try {
                const actionStr = new Function('const data=this.data,Util=this.Util;return `' + JSON.stringify(action) + '`').call({
                    data: dataToEdit.data,
                    _id: dataToEdit._id,
                    Util
                })
                const newAction = JSON.parse(actionStr)
                openWindow(newAction)

            } catch (e) {
                console.log('Error in actions', e)
            }
        }
    })


}
