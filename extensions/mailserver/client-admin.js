import React from 'react'
import Hook from 'util/hook.cjs'
import {_t, registerTrs} from 'util/i18n.mjs'
import {translations} from './translations/translations'
import MailMessagePreview from './components/MailMessagePreview'

registerTrs(translations, 'MailserverTranslations')

export default () => {
    // edit dialog of a message: show it (from its stored original) and download it as .eml
    Hook.on('TypeCreateEdit', ({type, props, dataToEdit}) => {
        if (type === 'MailAccountMessage' && dataToEdit && dataToEdit._id) {
            props.children = <React.Fragment key={'mailMessage-' + dataToEdit._id}>
                <MailMessagePreview message={dataToEdit}/>
                {props.children}
            </React.Fragment>
        }
    })
}
