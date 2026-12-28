import React, {useMemo, useState} from 'react'
import {SimpleDialog} from 'ui/admin'
import GenericForm from '../../../client/components/GenericForm'
import {_t} from '../../../util/i18n.mjs'
import {MEDIA_PROJECTION} from '../util/elements/optionHelpers.mjs'
import {getAllCapabilites} from '../../../util/capabilities.mjs'

// only filled values are stored
const cleanPageApp = (values) => {
    const pwa = {}
    for (const key of ['name', 'short_name', 'color', 'capability']) {
        const value = values[key] && String(values[key]).trim()
        if (value) {
            pwa[key] = value
        }
    }
    // default: the app opens inside the admin (app flyout); only "off" is stored
    if (values.openInAdmin === false) {
        pwa.openStandalone = true
    }
    const icon = values.icon && values.icon.constructor === Array ? values.icon[0] : values.icon
    if (icon) {
        // only what is needed for the url (util/pageApp.mjs)
        pwa.icon = icon.constructor === String ? icon : {_id: icon._id, name: icon.name, mimeType: icon.mimeType, src: icon.src}
    }
    return pwa
}

// capabilities for the app store (system/apps): core ones, the ones of the current user (e.g. of extensions)
// and the stored one. Empty: every user sees the app
const capabilityItems = (current) => {
    const user = _app_.user && (_app_.user.userData || _app_.user)
    const own = (user && user.role && user.role.capabilities) || []
    const all = [...new Set([...getAllCapabilites(), ...own, ...(current ? [current] : [])])].sort()
    return [{name: _t('CmsPageApp.capabilityAll'), value: ''}, ...all.map(c => ({name: c, value: c}))]
}

// how to install in the current browser (translation key suffix)
const installHintKey = () => {
    const ua = navigator.userAgent
    if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
        return 'ios'
    }
    if (/Firefox\//.test(ua)) {
        return 'firefox'
    }
    if (/Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg\//.test(ua)) {
        return 'safari'
    }
    return 'chrome'
}

/**
 * "Als App installieren" in the editor menu: name, icon and color of the page as app (field pageExtensions.pwa).
 * The server puts them into the html of the page (util/pageApp.mjs) -> the page is reloaded after saving
 * and can be installed right away (the installed app opens without editor, see isPreview).
 * onSave(pwa) stores them (null removes them) and returns a promise
 */
export default function CmsPageAppDialog({pwa, defaultName, onSave, onClose}) {

    const [values, setValues] = useState(() => ({name: defaultName || '', capability: '', ...pwa, openInAdmin: !(pwa && pwa.openStandalone)}))
    const [message, setMessage] = useState(null)
    const [saving, setSaving] = useState(false)

    const fields = useMemo(() => ({
        name: {label: _t('CmsPageApp.name'), fullWidth: true, required: true},
        short_name: {label: _t('CmsPageApp.shortName'), fullWidth: true},
        icon: {
            label: _t('CmsPageApp.icon'),
            uitype: 'type_picker',
            type: 'Media',
            filter: 'mimeType=image',
            projection: MEDIA_PROJECTION,
            showAlwaysAsImage: true,
            keepTextValue: true,
            fullWidth: true
        },
        color: {label: _t('CmsPageApp.color'), uitype: 'color_picker'},
        // only users with this capability see the app in the app store (system/apps) and in the app flyout
        capability: {label: _t('CmsPageApp.capability'), enum: capabilityItems(pwa && pwa.capability), fullWidth: true},
        // app flyout of the admin: inside the admin layout, or on its own (full screen apps)
        openInAdmin: {label: _t('CmsPageApp.openInAdmin'), type: 'Boolean', fullWidth: true}
    }), [])

    const handleAction = (action) => {
        const key = action && action.key
        if (key === 'save') {
            const pageApp = cleanPageApp(values)
            if (!pageApp.name) {
                setMessage(_t('CmsPageApp.nameRequired'))
                return true
            }
            setSaving(true)
            setMessage(_t('CmsPageApp.saving'))
            // the html of the page has the app only after a reload
            onSave(pageApp).then(() => window.location.reload()).catch(error => {
                setSaving(false)
                setMessage(error.message)
            })
            return true
        }
        if (key === 'remove') {
            onSave(null).then(() => window.location.reload())
        }
        onClose()
        return true
    }

    return <SimpleDialog open={true}
                         fullWidth={true}
                         maxWidth="sm"
                         title={_t('CmsPageApp.title')}
                         onClose={handleAction}
                         actions={[
                             pwa && {key: 'remove', label: _t('CmsPageApp.remove')},
                             {key: 'cancel', label: _t('CmsPageApp.cancel'), divider: true},
                             {key: 'save', label: _t('CmsPageApp.save'), type: 'primary', variant: 'contained', disabled: saving}
                         ]}>
        <p style={{marginTop: 0}}>{_t('CmsPageApp.info')}</p>
        <GenericForm primaryButton={false}
                     fields={fields}
                     values={values}
                     onChange={(e) => {
                         setMessage(null)
                         setValues(current => ({...current, [e.name]: e.value}))
                     }}/>
        <p style={{marginBottom: 0, fontWeight: 500}}>{message || _t('CmsPageApp.hint.' + installHintKey())}</p>
    </SimpleDialog>
}
