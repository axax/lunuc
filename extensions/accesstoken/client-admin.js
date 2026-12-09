import React from 'react'
import Hook from '../../util/hook.cjs'
import {registerTrs} from '../../util/i18n.mjs'
import {translations} from './translations/admin'
import {lazy} from 'client/components/Async'

const AccessTokenSettings = lazy(() => import(/* webpackChunkName: "admin" */ './components/AccessTokenSettings'))

registerTrs(translations, 'AccessToken')

export default () => {
    // personal access tokens in the user profile (hidden for users without the capability access_tokens)
    Hook.on('UserProfileSections', ({sections, Section}) => {
        sections.push(<AccessTokenSettings key="accesstoken" Wrapper={Section}/>)
    })
}
