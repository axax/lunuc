import React from 'react'
import Hook from './hook.cjs'
import {
    CAPABILITY_ADMIN_OPTIONS,
    CAPABILITY_MANAGE_OTHER_USERS,
    CAPABILITY_MANAGE_SAME_GROUP,
    CAPABILITY_MANAGE_USER_GROUP,
    CAPABILITY_MANAGE_USER_ROLE,
    getAllCapabilites
} from './capabilities.mjs'
import {getTypes, resetTypes} from './types.mjs'
import {getBulkEditSubPathConfig} from './bulkEditSubPath.mjs'
import {_t} from './i18n.mjs'
import extensionsPrivate from '../gensrc/extensions-private.mjs'
import extensions from '../gensrc/extensions.mjs'
import {propertyByPath} from '../client/util/json.mjs'
import Util from '../client/util/index.mjs'
import {client, Query} from '../client/middleware/graphql.js'
import {userSettingCreateEdit, userSettingBeforeSave} from '../client/components/types/userSettingKeyValues.js'

console.log(`replace / merge extension definition with extended version ${new Date() - _app_.start}ms`)
Object.keys(extensionsPrivate).forEach(key => {
    extensions[key] = extensionsPrivate[key]
})
// types that were already built from the reduced public definition (e.g. by a page that was
// shown before the admin got loaded) are built again from the full definition on the next use
resetTypes()

const typeFormFields = {}

/*
 onUpdate (optional): called when a hook loads missing data for the label asynchronously
 (e.g. GenericData pickerField "parent.name"), the caller renders the label again
 */
export const typeDataToLabel = (item, pickerField, onUpdate) => {
    let label = []

    if (!item) {
        return 'null'
    }

    const context = {item, pickerField, onUpdate}

    Hook.call('typeDataToLabel', context)

    if(context.item.constructor === String){
        return context.item
    }

    let pickers = []
    if (context.pickerField) {
        if (context.pickerField.constructor === Array) {
            pickers.push(...context.pickerField)
        } else {
            pickers.push(context.pickerField)
        }
    } else if(context.item.name){
        pickers.push('name')
    }else {

        for (const key of Object.keys(context.item)) {
            if (['_id', 'createdBy', '__typename', 'status'].indexOf(key) < 0) {
                pickers.push(key)
                break
            }
        }
    }

    pickers.forEach(key => {
        const value = propertyByPath(key,context.item)
        if (value) {
            if (value[_app_.lang]) {
                label.push(value[_app_.lang])
            } else if(value.constructor === Object) {
                label.push(JSON.stringify(value))
            }else{
                label.push(value)
            }
        }
    })
    return label.join(' ')
}

const getCreatedByField = (options= {})=>{
    return {
        label: _t('Types.createdBy'),
        uitype: 'type_picker',
        pickerField: 'username',
        type: 'User',
        required: true,
        reference: true,
        name: 'createdBy',
        ...options
    }
}

/**
 * returns a map with informations about the form field of a type
 *
 * @param {String} type
 *
 * @param includeHidden
 * @returns {Object} an object
 */
export const getFormFieldsByType = (type, includeHidden = false) => {
    const key = `${type}${includeHidden?'_hidden':''}`
    if (typeFormFields[key]) return typeFormFields[key]

    const types = getTypes()
    if (!types[type]) {
        return null
        //throw new Error('Cannot find type "'+type+'" in getFormFieldsByType')
    }
    typeFormFields[key] = {}
    if (!types[type].noUserRelation /*&& Util.hasCapability({userData: _app_.user}, 'manage_other_users')*/) {
        // add field so the createdBy User can be changed
        typeFormFields[key].createdBy = getCreatedByField()
    }
    types[type].fields.map(field => {
        if (field.name !== 'modifiedAt' && (includeHidden || !field.hidden)) {
            typeFormFields[key][field.name] = enhanceField(field, type)
        }
    })
    return typeFormFields[key]
}

const enhanceField = (field, type) => {
    let uitype = field.uitype, placeholder = '', label = ''
    // if uitype is not defined and if it is a reference to another type use type_picker
    if (!uitype && field.reference) {
        uitype = 'type_picker'
        placeholder = _t('Types.selectType', field)
        label = _t(`${type}.field.${field.name}`, null, `${field.name} -> ${field.type}`)
    } else {
        label = _t(`${type}.field.${field.name}`, null, field.label || field.name)
        placeholder = _t('Types.enterField', field)
    }
    const newField = {label, placeholder, uitype}
    if(field.tab){
        newField.tab = _t(`${type}.tab.${field.tab}`,null, field.tab)
    }

    if(field.defaultValue) {
        if(field.defaultValue ==='$HOST' && window.location.hostname) {
            let host = window.location.hostname
            if(host.startsWith('www.')){
                host = host.substring(4)
            }
            newField.defaultValue = host
        }else if(field.defaultValue ==='$TOKEN'){
            field.defaultValue = crypto.randomUUID()
        }
    }

    return Object.assign({}, field, newField)
}

export const hasFieldsForBulkEdit = (type) => {
    const types = getTypes()
    if (!types[type]) {
        return false
    }

    if(!types[type].noUserRelation && Util.hasCapability({userData: _app_.user}, CAPABILITY_MANAGE_OTHER_USERS)){
        return true
    }

    for(const field of types[type].fields){
        if(field.bulkEditable){
            return true
        }
    }
    return false
}

export const getFieldsForBulkEdit = (type) => {
    const types = getTypes()
    const fields = {}
    if (types[type]) {
        for (const field of types[type].fields) {
            if (field.bulkEditable) {
                fields[field.name] = enhanceField(field, type)
                delete fields[field.name].tab
                const subPathConfig = getBulkEditSubPathConfig(field)
                if (subPathConfig) {
                    fields[field.name].bulkEditSubPath = subPathConfig
                }
            }
        }
    }
    if(Util.hasCapability({userData: _app_.user}, CAPABILITY_MANAGE_OTHER_USERS)) {
        fields.createdBy = getCreatedByField({required: true})
    }
    return fields
}

export const getFormFieldsByFieldList = (fieldList) => {

    const fields = {}
    for (let i = 0; i < fieldList.length; ++i) {
        fields[fieldList[i].name] = fieldList[i]
    }
    return fields
}

/* if the flag alwaysUpdate is set to true on a field that means the server expect the data on an update even if the data has not changed */
export const addAlwaysUpdateData = (data, changedData, type) => {
    const typeDef = getFormFieldsByType(type)
    Object.keys(typeDef).forEach((key) => {
        if (typeDef[key].alwaysUpdate) {
            if (typeDef[key].reference && data[key] && data[key]._id) {
                changedData[key] = data[key]._id
            } else {
                changedData[key] = data[key]
            }
        }
    })
}


/**
 * Clean up references. If the field is a reference remove all attribute but the _id
 *
 * @param {Object} data object
 * @param {String} type of the data
 *
 * @returns {Object} an new object with only ids for references
 */
export const referencesToIds = (data, type) => {
    const formFields = getFormFieldsByType(type, true)
    const newData = {}

    Object.keys(data).map(key => {
        const item = data[key]
        const fieldDefinition = formFields[key]
        if (item !== undefined && fieldDefinition) {

            if (fieldDefinition.localized) {
                if(fieldDefinition.reference && item){
                    newData[key] = Object.keys(item).reduce((acc,key)=>{
                        if(Array.isArray(item[key])) {
                            acc[key] = item[key].map(it => it._id)
                        }
                        return acc
                    },{})
                }else {
                    newData[key] = item
                    if (item) {
                        delete newData[key].__typename //= 'LocalizedStringInput'
                    }
                }
            } else if (item && !fieldDefinition.enum && item.constructor === Array) {

                if (item.length > 0) {
                    if (fieldDefinition.multi) {
                        newData[key] = item.map(i => i._id)
                    } else {
                        newData[key] = item[0]._id
                    }
                } else {
                    newData[key] = null
                }
            } else if (item && item.constructor === Object && fieldDefinition.reference) {
                newData[key] = item._id
            } else if (item && item.constructor === Object && fieldDefinition.type==='Object') {
                newData[key] = JSON.stringify(item)
            } else {
                newData[key] = item
            }
        }
    })
    return newData
}

export const checkFieldType = (value, field) => {
    if (field.type === 'Float'){
        if( field.uitype === 'datetime' || field.uitype === 'date') {
            // save date as unix timestamp number
            if(value) {
                value = Date.parse(value)
            }else{
                value = 0
            }
        } else {
            value = parseFloat(value)
        }
        if (isNaN(value)) {
            value = null
        }
    } else if (field.type === 'Int' || field.type === 'Integer') {
        value = parseInt(value)
        if (isNaN(value)) {
            value = null
        }
    } else if (field.type === 'Double') {
        value = parseFloat(value)
        if (isNaN(value)) {
            value = null
        }
    } else if (field.replaceBreaks) {
        value = value.replace(/(?:\r\n|\r|\n)/g, '<br>')
    }

    return value
}


/* Register manually created types */

Hook.on('Types', ({types}) => {

    const ownerGroup ={
                name: 'ownerGroup',
                hideColumnInTypesByDefault: false,
                bulkEditable: true,
                access: {
                    ui: {
                        role: 'manage_user_group'
                    }
                },
                type: 'UserGroup',
                multi: true,
                fields: [
                    'name'
                ],
                index: 1,
                reference: true
            }


    types.KeyValue = {
        name: 'KeyValue',
        usedBy: ['core'],
        entryClonable: true,
        wildcardTextIndex: true,
        fields: [
            {
                clone: "${key}_copy",
                name: 'key',
                required: true
            },
            {
                type:'String',
                name: 'value',
                uitype: 'editor',
                alwaysLoad: false
            }
        ],
        selectParams: [{
            name: 'all',
            type: 'Boolean',
            defaultValue: true
        }]
    }

    types.KeyValueGlobal = {
        name: 'KeyValueGlobal',
        entryClonable: true,
        description: 'If public is true on a KeyValue the value of it can be seen from everyone.',
        usedBy: ['core'],
        fields: [
            {
                clone: "${key}_copy",
                name: 'key',
                required: true
            },
            {
                name: 'value',
                uitype: 'editor',
                alwaysLoad: false
            },
            {
                name: 'ispublic',
                type: 'Boolean'
            },
            ownerGroup
        ]
    }


    types.UserRole = {
        access:{read:CAPABILITY_MANAGE_USER_ROLE,create: CAPABILITY_MANAGE_USER_ROLE, update:CAPABILITY_MANAGE_USER_ROLE},
        name: 'UserRole',
        noUserRelation: true,
        usedBy: ['core'],
        fields: [
            {
                name: 'name',
                required: true,
                unique:true,

            },
            {
                name: 'prettyName',
                required: false,
                localized:true
            },
            {
                name: 'capabilities',
                required: true,
                multi: true,
                enum: getAllCapabilites()
            },
            ownerGroup,
            {
                name: 'setting',
                type: 'UserSetting',
                reference: true,
                fields: ['name'],
                multi:true,
                fullWidth:true,
                hideColumnInTypesByDefault: true,
                vagueSearchable:false
            }
        ]
    }


    types.UserGroup = {
        name: 'UserGroup',
        usedBy: ['core'],
        fields: [
            {
                name: 'name',
                tab: 'elements.generalTab',
                required: true
            },
            {
                name: 'meta',
                type: 'Object',
                uitype: 'json',
                tab: 'Meta',
                alwaysLoad: false,
                vagueSearchable: true,
                hideColumnInTypes: true,
                dynamicSubFields:'${user.setting?JSON.stringify(user.setting.map(s=>"DynamicUserGroupFields-"+s._id)):"[]"}'
            }
        ]
    }

    types.UserSetting = {
        name: 'UserSetting',
        usedBy: ['core'],
        fields: [
            {
                name: 'name',
                required: true
            }
        ]
    }

    types.User = {
        name: 'User',
        noUserRelation: true,
        onlyRequestedFields: true,
        usedBy: ['core'],
        fields: [
            {
                name: 'username',
                fullWidth: true,
                required: true,
                tab: 'elements.generalTab'
            },
            {
                name: 'email',
                fullWidth: true,
                required: true,
                tab: 'elements.generalTab'
            },
            {
                name: 'password',
                fullWidth: false,
                uitype: 'password',
                tab: 'elements.generalTab',
                hideColumnInTypes: true,
                alwaysLoad:false,
                vagueSearchable:false,
                searchable:false
            },
            {
                name: 'requestNewPassword',
                fullWidth: false,
                type: 'Boolean',
                tab: 'elements.generalTab',
                hideColumnInTypesByDefault: true,
                vagueSearchable:false
            },
            {
                fullWidth: true,
                name: 'picture',
                type: 'Media',
                index:1,
                reference: true,
                fields: ['name','mimeType'],
                filter: 'mimeType=image',
                vagueSearchable:false
            },
            {
                name: 'emailConfirmed',
                type: 'Boolean',
                hideColumnInTypesByDefault: true,
                vagueSearchable:false
            },
            {
                name: 'blocked',
                type: 'Boolean',
                vagueSearchable:false
            },
            {
                name: 'language',
                vagueSearchable:false
            },
            {
                name: 'meta',
                type: 'Object',
                uitype: 'json',
                tab: 'Meta',
                alwaysLoad: false,
                vagueSearchable: true,
                hideColumnInTypes: true,
                dynamicSubFields:'${user.setting?JSON.stringify(user.setting.map(s=>"DynamicUserFields-"+s._id)):"[]"}'
            },
            {
                name: 'lastLogin',
                uitype: 'datetime',
                readOnly: true,
                vagueSearchable:false
            },
            {
                name: 'lastActive',
                uitype: 'datetime',
                readOnly: true,
                vagueSearchable:false,
                hideColumnInTypesByDefault: true
            },
            {
                name: 'role',
                type: 'UserRole',
                reference: true,
                pickerField:['prettyName.de'],
                tab: _t('Types.accessControl'),
                access: {
                    ui: {
                        role: CAPABILITY_MANAGE_SAME_GROUP
                    }
                },
                vagueSearchable:false
            },
            {
                name: 'junior',
                type: 'User',
                reference: true,
                multi: true,
                fields: ['username'],
                tab: _t('Types.accessControl'),
                hideColumnInTypesByDefault: true,
                access: {
                    ui: {
                        role: CAPABILITY_MANAGE_USER_GROUP
                    }
                },
                vagueSearchable:false
            },
            {
                name: 'group',
                type: 'UserGroup',
                reference: true,
                multi: true,
                fields: ['name'],
                tab: _t('Types.accessControl'),
                hideColumnInTypesByDefault: true,
                access: {
                    ui: {
                        role: CAPABILITY_MANAGE_USER_GROUP
                    }
                },
                vagueSearchable:false
            },
            {
                name: 'setting',
                type: 'UserSetting',
                reference: true,
                fields: ['name'],
                tab: _t('Types.accessControl'),
                multi:true,
                fullWidth:false,
                hideColumnInTypes: true,
                vagueSearchable:false
            },
            {
                name: 'domain',
                fullWidth: false,
                required: false,
                alwaysUpdate: true,
                // not part of the free text search (e.g. "digithal" in the user picker would match all users of that domain),
                // an explicit filter domain=... still works
                vagueSearchable: false,
                hideColumnInTypesByDefault: true,
                tab: _t('Types.accessControl'),
                access: {
                    ui: {
                        role: CAPABILITY_MANAGE_USER_GROUP
                    }
                }
            },
            {
                name: 'hostrule',
                // several sites of the user (e.g. statistics): one chip per domain, stored comma separated
                uitype: 'autosuggest',
                multipleSeparator: ',',
                placeholder: 'Domain eingeben + Enter',
                fullWidth: false,
                required: false,
                alwaysUpdate: false,
                hideColumnInTypesByDefault: true,
                tab: _t('Types.accessControl'),
                access: {
                    ui: {
                        role: CAPABILITY_MANAGE_USER_GROUP
                    }
                }
            },
            {
                name:'objects',
                uitype: 'htmlParser',
                replacePlaceholders:true,
                // valuesOri is undefined when a new user is created (no _id yet) -> show a hint instead of the iframe
                html:'${valuesOri && valuesOri._id ? \'<iframe src="/system/user-objects?id=\' + valuesOri._id + \'" frameborder="0" width="100%" height="300px" />\' : _t(\'User.objects.notSaved\')}',
                tab: _t('User.tab.objects'),
                access: {
                    ui: {
                        role: CAPABILITY_MANAGE_OTHER_USERS
                    }
                }
            }
        ]
    }
})

Hook.on('TypeCreateEdit', function ({type, props, dataToEdit, parentRef}) {
    if(type === 'UserSetting'){
        userSettingCreateEdit({props, dataToEdit, parentRef})
    }else if (type === 'User' && dataToEdit && dataToEdit._id) {
        props.actions.unshift({key: 'setNewPassword', label: _t('user.send.new.password')})
    } else if(type==='KeyValueGlobal' && dataToEdit && dataToEdit.value){
        // override default
        if(dataToEdit.value.startsWith('@FILE:')){
            const fileName = dataToEdit.value.substring(6)
            props.children = [props.children, <>
                <hr/>
                <Query query="query getTokenLink($filePath:String){getTokenLink(filePath:$filePath){token}}"
                       fetchPolicy="no-cache"
                       variables={{filePath:`%BACKUP_DIR%/keyvalues/${fileName}`}}>
                    {({loading, error, data}) => {
                        if (loading) return 'Loading...'
                        if (error) return `Error! ${error.message}`

                        return  <a href={`${location.origin}/tokenlink/${data.getTokenLink.token}/-/${fileName}`}>Download {fileName}</a>
                    }}
                </Query>
            </>]
        }
    }
})
Hook.on('TypeCreateEditBeforeSave', function (args) {
    if (args.type === 'UserSetting') {
        userSettingBeforeSave(args)
    }
})
Hook.on('TypeCreateEditAction', function ({type, action, dataToEdit, meta}) {
    if (type === 'User' && action.key === 'setNewPassword') {
        meta.TypeContainer.setState({simpleDialog:{title: _t('user.send.new.password'),
                actions: [{key: 'cancel', label: _t('core.cancel')},{key: 'yes', label: _t('core.yes')}],
                onClose: (action) => {
                    if(action.key==='yes'){
                        client.query({
                            fetchPolicy: 'network-only',
                            forceFetch: true,
                            variables: {ids: [dataToEdit._id],
                                fromName:_app_.user.domain || _app_.config.APP_NAME || '',
                                url:`${location.origin}/${_app_.user.domain || ''}`},
                            query: 'query setInitalPassword($ids:[ID],$url:String,$fromName:String){setInitalPassword(ids:$ids,url:$url,fromName:$fromName){status}}'
                        }).then(response => {
                            if (response.data && response.data.setInitalPassword) {
                                if (meta && meta.TypeContainer) {
                                    meta.TypeContainer.setState({simpleDialog: {children: response.data.setInitalPassword.status}})
                                }
                            }
                        }).catch((error)=>{
                        })
                    }
                    meta.TypeContainer.setState({simpleDialog: false})
                },
                children: _t('user.send.new.password.question')}})
    }
})

Hook.on('ApiClientQueryResponse', ({response}) => {

    const data = response && response.data && response.data.users

    if (data && data.results) {
        data.results.forEach(item=>{
            if(item.meta) {
                item.meta = JSON.parse(item.meta)
            }
        })
    }
})