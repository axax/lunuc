import React from 'react'
import Hook from '../../util/hook.cjs'
import {registerTrs, _t} from '../../util/i18n.mjs'
import {translations} from './translations/admin'
import {lazy} from 'client/components/Async'
import Util from 'client/util/index.mjs'
import config from 'gen/config-client'
import {CAPABILITY_ACCESS_TOKENS, MCP_SYSTEM_TAB} from './constants.mjs'

const AccessTokenSettings = lazy(() => import(/* webpackChunkName: "admin" */ './components/AccessTokenSettings'))
const McpConnectPanel = lazy(() => import(/* webpackChunkName: "admin" */ './components/McpConnectPanel'))

registerTrs(translations, 'AccessToken')

// plug (material "power"), inline: no extra icon in the icon map / main bundle
const McpIcon = () => <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
    <path d="M16.01 7 16 3h-2v4h-4V3H8v4h-.01C7 6.99 6 7.99 6 8.99v5.49L9.5 18v3h5v-3l3.5-3.51v-5.5c0-1-1-2-1.99-1.99z"/>
</svg>

// connecting an AI app issues a token (OAuth), so the same capability as the own access tokens
const canConnectMcp = user => Util.hasCapability(user, CAPABILITY_ACCESS_TOKENS)

export default () => {
    // personal access tokens in the user profile (hidden for users without the capability access_tokens)
    Hook.on('UserProfileSections', ({sections, Section}) => {
        sections.push(<AccessTokenSettings key="accesstoken" Wrapper={Section}/>)
    })

    // tab /admin/system/mcp: "add to Claude" with one click
    Hook.on('SystemTabs', ({tabs, user}) => {
        if (canConnectMcp(user)) {
            tabs.push({key: MCP_SYSTEM_TAB, label: _t('McpConnect.tab'), component: McpConnectPanel})
        }
    })

    // command palette (Cmd+K): "MCP" / "Claude"
    Hook.on('CommandPaletteItems', ({items, user}) => {
        if (canConnectMcp(user)) {
            items.push({key: 'sys:mcp', name: _t('McpConnect.title'), hint: 'System · Claude', to: config.ADMIN_BASE_URL + '/system/' + MCP_SYSTEM_TAB})
        }
    })

    // in the user menu (not in the header: it is only needed once to connect an app)
    Hook.on('UserMenu', ({menuItems}) => {
        if (canConnectMcp(_app_.user)) {
            // after "Profile" (the name of the user and the profile come first)
            menuItems.splice(2, 0, {name: _t('McpConnect.headerTooltip'), icon: <McpIcon/>, onClick: () => {
                _app_.history.push(config.ADMIN_BASE_URL + '/system/' + MCP_SYSTEM_TAB)
            }})
        }
    })
}
