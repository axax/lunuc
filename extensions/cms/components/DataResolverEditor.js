import React from 'react'
import {AutoFixHighIcon, CleaningServicesIcon,  SimpleDialog} from 'ui/admin'
import {jsonPropertyTemplates, jsonTemplates} from './templates/dataResolver'
import Async from '../../../client/components/Async'
import {_t} from '../../../util/i18n.mjs'
import GenericForm from '../../../client/components/GenericForm'
import {getType} from '../../../util/types.mjs'
import {lintDataResolver} from '../util/dataResolverLint.mjs'

// editor warnings: params/props that are inserted into ${...} without escaping and
// escaped quotes (\") that break the JSON of the segment when it is resolved
const lintUnescapedValues = (text) => lintDataResolver(text).map(({from, to, name, kind}) => ({
    from,
    to,
    severity: 'warning',
    source: 'lunuc',
    message: kind === 'quote' ? _t('DataResolverEditor.escapedQuote') : _t('DataResolverEditor.unescapedValue', {name})
}))

const CodeEditor = (props) => <Async {...props} load={() =>import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor')}/>

class DataResolverEditor extends React.Component {

    getJsonData() {
        let json
        try {
            json = JSON.parse(this.props.children)
        }catch (e){
            json = []
        }
        return json
    }
    onWizardClose(action) {
        if(action.key==='save') {
            const json = this.getJsonData()
            if(this.wizardForm.state.fields.resolverType==='track') {
                json.push(
                    {
                        track: {
                            event: 'visit'
                        }
                    })
            }else if(this.wizardForm.state.fields.resolverType==='system') {
                json.push(
                    {
                        system: {
                            properties: true,
                            ls:[{
                                key:'dir',
                                path:'/'
                            }],
                            cache:{
                                data:false,
                                count:true,
                                size:true,
                                sizePerKey:true
                            },
                            client:true,
                            hostrules:{
                                restriction:{
                                    type: 'user'
                                }
                            }
                        }
                    })
            }else if(this.wizardForm.state.fields.resolverType==='request') {
                json.push(
                    {
                        request: {
                            url: 'http://127.0.0.1:8080/lunucapi/getamovie',
                            headers:{cookie:'FROM_CURRENT_REQUEST'}
                        }
                    })
            }else if(this.wizardForm.state.fields.resolverType==='user') {
                json.push(
                    {
                        user: {
                            email: this.wizardForm.state.fields.user.email,
                            group: this.wizardForm.state.fields.user.group,
                            roles: this.wizardForm.state.fields.user.roles,
                            meta: this.wizardForm.state.fields.user.meta,
                            hostrule: this.wizardForm.state.fields.user.hostrule,
                        }
                    })
            }else if(this.wizardForm.state.fields.resolverType==='keyvalue') {
                const keyvalue = this.wizardForm.state.fields.keyvalue

                json.push({
                        key:'keyValues',
                        keyValueGlobals:[keyvalue.keyValuesGlobal],
                        keyValues:[keyvalue.keyValues],
                        subscribe:keyvalue.subscribe
                    })
            }else if(this.wizardForm.state.fields.resolverType==='tr') {
                json.push(
                    {
                        defaultLanguage: 'de',
                        forceLanguage: '',
                        tr: {
                            de: {
                                key: 'value'
                            },
                            en: {
                                key: 'value'
                            }
                        }
                    })
            }else if(this.wizardForm.state.fields.resolverType==='type'){
                const type = this.wizardForm.state.fields.type
                const typeDefinition = getType(type.name)
                json.push(
                    {
                        $if: 'true',
                        t: `${type.subscribe ? '$' : ''}${type.name}`,
                        restriction: {
                            type: 'role',
                            role: 'view_app'
                        },
                        d: typeDefinition.fields.map(f => f.name),
                        includeCount: false,
                        l: type.limit || 10,
                        f: type.filter || '',
                        s: '_id desc',
                        _before: {
                            $sample: {
                                size: 20
                            }
                        }
                    })
            }else if(this.wizardForm.state.fields.resolverType==='genericType'){
                const genericType = this.wizardForm.state.fields.genericType
                const structure = JSON.parse(genericType.name[0].structure)
                json.push(
                    {
                        key: genericType.name[0].name,
                        genericType: genericType.name[0].name,
                        cache: {
                            key: genericType.name[0].name,
                            policy: "${this.editmode?'cache-only':''}",
                            expires: 86400000
                        },
                        t: 'GenericData',
                        d: [
                            {
                                data:structure.fields.map(f=>f.name)
                            },
                            '_id',
                            {
                                definition: [
                                    'name'
                                ]
                            }
                        ],
                        l: genericType.limit || 10,
                        s: '_id desc'
                    })
            }

            this.props.onChange(JSON.stringify(json,null,2), true)
        }
    }

    render() {
        const [showWizard, setShowWizard] = React.useState(false)
        return <>
            <SimpleDialog fullWidth={true} maxWidth="sm" open={showWizard}
                onClose={(action)=>{
                    this.onWizardClose(action)
                    setShowWizard(false)
                }}
                actions={[{key: 'cancel', label: _t('core.cancel')}, {
                  key: 'save',
                  label: _t('core.save'),
                  variant: 'contained'
                }]}
                title={_t('DataResolverEditor.newDataResolverType')}>

                <GenericForm primaryButton={false} onRef={(e) => { this.wizardForm =e}} fields={
                    {
                        resolverType:{
                            name: 'resolverType',
                            label: 'Resolver Type',
                            enum: [{value:'type', name:'Type'},{value:'keyvalue', name:'KeyValue'},
                                {value:'genericType', name:'Generic Type'},
                                {value:'track', name:'Tracking'},
                                {value:'user', name:'User'},
                                {value:'request', name:'Request'},{value:'system', name:'System'},{value:'tr', name:'Translations'}],
                            fullWidth: true,
                            value:'type'
                        },
                        user:{
                            uistate: {
                                visible: 'resolverType==user'
                            },
                            uitype:'wrapper',
                            name:'user',
                            multi:false,
                            subFields:[
                                {
                                    name:'email',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Include email'
                                },
                                {
                                    name:'roles',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Include roles'
                                },
                                {
                                    name:'group',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Include groups'
                                },
                                {
                                    name:'meta',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Include meta data'
                                },
                                {
                                    name:'hostrule',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Include hostrule'
                                }
                            ]
                        },
                        keyvalue:{
                            uistate: {
                                visible: 'resolverType==keyvalue'
                            },
                            uitype:'wrapper',
                            name:'keyvalue',
                            multi:false,
                            subFields:[
                                {
                                    name: 'keyValuesGlobal',
                                    label: 'KeyValuesGlobal',
                                    fullWidth: true
                                },
                                {
                                    name: 'keyValues',
                                    label: 'KeyValues',
                                    fullWidth: true
                                },
                                {
                                    name:'subscribe',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Subscribe'
                                },
                                {
                                    name:'public',
                                    type:'Boolean',
                                    fullWidth: true,
                                    label: 'Public'
                                }
                            ]
                        },
                        genericType:{
                            uistate: {
                                visible: 'resolverType==genericType'
                            },
                            uitype:'wrapper',
                            label:'Add type',
                            name:'genericType',
                            multi:false,
                            titleTemplate: 'Generic Type ${this.context ? this.context.type || "": ""}',
                            subFields:[
                                {
                                    name: 'name',
                                    label: 'Name',
                                    uitype: 'type_picker',
                                    type: 'GenericDataDefinition',
                                    fullWidth: true
                                },
                                {
                                    name: 'limit',
                                    label: 'Limit',
                                    type: 'Float',
                                    defaultValue:10,
                                    uitype:'number',
                                    fullWidth: true
                                }
                            ]
                        },
                        type:{
                            uistate: {
                                visible: 'resolverType==type'
                            },
                            uitype:'wrapper',
                            label:'Add type',
                            name:'genericType',
                            multi:false,
                            titleTemplate: 'Generic Type ${this.context ? this.context.type || "": ""}',
                            subFields:[
                                {
                                    name: 'name',
                                    label: 'Name',
                                    enum: '$TYPES',
                                    fullWidth: true
                                },
                                {
                                    name: 'filter',
                                    label: 'Filter',
                                    fullWidth: true
                                },
                                {
                                    name: 'limit',
                                    label: 'Limit',
                                    type: 'Float',
                                    defaultValue:10,
                                    uitype:'number',
                                    fullWidth: true
                                },
                                {
                                    name: 'subscribe',
                                    label: 'Subscribe',
                                    type: 'Boolean',
                                    fullWidth: true
                                }
                            ]
                        },
                    }
                } onClick={()=>{}}/>
            </SimpleDialog>
            <CodeEditor showFab
                       lineWrapping
                       lineWrappingKey="dataResolver"
                       templates={jsonTemplates}
                       propertyTemplates={jsonPropertyTemplates}
                       actions={[
                           {
                               divider:true,
                               name: _t('DataResolverEditor.wizard'),
                               icon: <AutoFixHighIcon/>,
                               onClick: ()=>{
                                   setShowWizard(true)
                               }
                           },
                           {
                               divider:true,
                               name: _t('DataResolverEditor.cleanUpTranslations'),
                               icon: <CleaningServicesIcon/>,
                               onClick: this.props.onCleanUpTranslations
                           }
                       ]} lineNumbers type="json" lint={lintUnescapedValues} {...this.props}/>
        </>
    }
}


export default DataResolverEditor

