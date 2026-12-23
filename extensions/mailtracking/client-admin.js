import {_t, registerTrs} from 'util/i18n.mjs'
import {translations} from './translations/translations'
import Hook from '../../util/hook.cjs'
import React from "react";
import {client} from "../../client/middleware/graphql";
import Async from 'client/components/Async'

registerTrs(translations, 'MailTrackingTranslations')

const MailTrackingView = (props) => <Async {...props} asyncKey="mailtracking" load={() => import(/* webpackChunkName: "mailtracking" */ './components/MailTrackingView')}/>

// name of the pseudo field that renders the preview, it is not part of the type and never saved
const VIEW_FIELD = 'mailView__'

export default () => {

    // first tab: the mail as it was sent. The editable and the technical fields follow in their own tabs
    Hook.on('TypeCreateEditFormFields', function ({type, formFields, dataToEdit}) {
        if (type === 'MailTracking') {
            const {createdBy, ...fields} = formFields
            // the order of the fields is the order of the tabs
            Object.keys(formFields).forEach(key => delete formFields[key])
            if (dataToEdit && dataToEdit._id) {
                formFields[VIEW_FIELD] = {name: VIEW_FIELD, uitype: 'mailTrackingView', tab: 'MailTracking.tab.message', label: ''}
            }
            Object.assign(formFields, fields)
            if (createdBy) {
                formFields.createdBy = {...createdBy, tab: _t('MailTracking.tab.technical')}
            }
        }
    })

    Hook.on('GenericFormField', function ({field, fieldKey, result}) {
        if (field.uitype === 'mailTrackingView') {
            result.component = <MailTrackingView key={fieldKey} mail={this.props.values}/>
        }
    })

    Hook.on('TypeCreateEdit', function ({type, props, dataToEdit, meta}) {
        if (type === 'MailTracking') {
            if (dataToEdit && dataToEdit._id) {
                props.actions.unshift({key: 'sendMailAgain', label: _t('MailTracking.sendAgain')})
            }
        }
    })

    Hook.on('TypeCreateEditAction', function ({type, action, dataToEdit, meta}) {
        if (type === 'MailTracking' && action && dataToEdit) {
            if(action.key === 'sendMailAgain') {

                client.query({
                    fetchPolicy: 'network-only',
                    forceFetch: true,
                    variables: {ids: [dataToEdit._id]},
                    query: 'query resendMail($ids:[ID]){resendMail(ids:$ids){response}}'
                }).then(response => {
                    if (response.data && response.data.resendMail) {
                        if (meta && meta.TypeContainer) {
                            meta.TypeContainer.setState({simpleDialog: {children: response.data.resendMail.response}})
                        }
                    }
                })
            }
        }
    })

}
