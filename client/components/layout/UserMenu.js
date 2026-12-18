import React from 'react'
import {Avatar, SimpleMenu, THEMES, useThemeName} from 'ui/admin'
import Hook from 'util/hook.cjs'
import config from 'gen/config-client'
import {_t} from 'util/i18n.mjs'
import {saveUserTheme} from '../../util/theme'
import {getImageSrc} from '../../util/media'

const {ADMIN_BASE_URL} = config

/*
 Avatar with the menu of the logged in user - the same in the admin header (BaseLayout) and in the
 toolbar of the cms editor (CmsViewEditorContainer): profile, theme, logout and the entries of the
 extensions (hook "UserMenu": menuItems.splice(2, 0, item) -> right after the profile).
 before: entries shown right after the name, added after the hook (e.g. "To the admin" in the editor)
 logoutTo: target of logout (default: the logout page of the admin)
 size: size of the avatar in px (default of mui: 40)
 */
const UserMenu = ({before, logoutTo, size}) => {
    // check mark of the theme
    const themeName = useThemeName()
    const user = _app_.user
    const username = user.username

    const items = [{
        name: username,
        disabled: true
    }, {
        name: _t('UserMenu.profile'),
        icon: 'account',
        divider: true,
        onClick: () => _app_.history.push(ADMIN_BASE_URL + '/profile')
    }, {
        name: _t('Profile.theme'),
        icon: 'palette',
        items: THEMES.map(({value, name}) => ({
            name,
            icon: value === themeName ? 'done' : <span style={{width: 24, display: 'inline-block'}}/>,
            onClick: () => saveUserTheme(value)
        }))
    }, {
        name: _t('UserMenu.logout', {username}),
        icon: 'logout',
        divider: true,
        onClick: () => _app_.history.push(logoutTo || ADMIN_BASE_URL + '/logout')
    }]

    Hook.call('UserMenu', {menuItems: items})

    if (before && before.length) {
        // after the hook: the extensions keep inserting right after the profile
        items.splice(1, 0, ...before)
    }

    return <SimpleMenu
        icon={<Avatar alt={username} sx={size ? {width: size, height: size} : undefined} src={user.picture ? getImageSrc(user.picture, 'avatar') : ''}/>}
        items={items}/>
}

export default UserMenu
