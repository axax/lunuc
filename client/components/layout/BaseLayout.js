import React,{useRef} from 'react'
import {
    Box,
    Badge,
    Button,
    ResponsiveDrawerLayout,
    IconButton,
    HomeIcon,
    BuildIcon,
    SettingsIcon,
    SimpleDialog,
    SimpleMenu,
    EditIcon,
    InsertDriveFileIcon,
    DoneIcon,
    Tooltip
} from 'ui/admin'
import {getIconByKey} from '../ui/impl/material/icon'
import ErrorHandler from './ErrorHandler'
import NotificationHandler from './NotificationHandler'
import NetworkStatusHandler from './NetworkStatusHandler'
import Hook from 'util/hook.cjs'
import config from 'gen/config-client'
import {UIProvider, THEME_KEY, setThemeName, useThemeName} from 'ui/admin'
import 'gen/extensions-client-admin'
import {Link} from '../../util/route'
import {useKeyValues, setKeyValue} from '../../util/keyvalue'
import {getBaseLayoutVariables} from '../../util/keyvalueBase'
import {
    CAPABILITY_MANAGE_TYPES,
    CAPABILITY_MANAGE_BACKUPS,
    CAPABILITY_RUN_COMMAND, CAPABILITY_EXTRA_OPTIONS, CAPABILITY_EXPORT_IMPORT_DATA, CAPABILITY_PUBLISH_STAGING,
    CAPABILITY_VIEW_STAGING, CAPABILITY_ACCESS_ADMIN_PAGE
} from '../../../util/capabilities.mjs'

const {ADMIN_BASE_URL, APP_NAME} = config

import {_t, registerTrs} from 'util/i18n.mjs'
import {translations} from '../../translations/admin'
import {propertyByPath} from '../../util/json.mjs'
import {resolveSortedMenu} from '../../util/adminMenu.mjs'
import Async from 'client/components/Async'
import {deepMergeOptional} from '../../../util/deepMerge.mjs'
import GlobalSearch from './GlobalSearch'
import CommandPalette, {openCommandPalette} from './CommandPalette'
import UserMenu from './UserMenu'
import NotificationBell from './NotificationBell'
import StagingBanner, {StagingMenuIcon} from './StagingBanner'
import {getOpenChanges, loadOpenChanges, subscribeOpenChanges} from '../../util/openChanges.mjs'
import {getDataVersionState, subscribeDataVersion} from '../../util/dataVersion.mjs'
import Util from "../../util/index.mjs";
import GenericSettings from '../GenericSettings'
import Drawer from '@mui/material/Drawer'
import {replacePlaceholders} from '../../../util/placeholders.mjs'

const MenuEditor = (props) => <Async {...props} load={() =>import(/* webpackChunkName: "menueditor" */ './MenuEditor')}/>


registerTrs(translations, 'AdminTranslations')


const genMenuEntry = (item, path, options) => {
    if (!item) {
        return
    }

    if (item.constructor === Array) {
        return item.map((singleItem, index) => genMenuEntry(singleItem, path + '.' + index, options))
    }

    if (item.divider || item.subheader) {
        return item
    }
    const Icon = getIconByKey(item.icon, SettingsIcon)

    let to, onClick

    if(item.type==='form'){
        onClick = ()=>{
            if(options.setGenericSettings){
                options.setGenericSettings({open:true,
                    keyDefinition:replacePlaceholders(item.keyDefinition,{}),
                    keyValues:replacePlaceholders(item.keyValues,{})
                })
            }
        }
    }else if (item.to) {
        to = item.to
    } else if (item.name) {
        to = `${ADMIN_BASE_URL}/types/GenericData?fixType=GenericData&title=${encodeURIComponent(item.label || item.name)}${item.sort?'&s='+item.sort:''}&meta=${item.name}${item.baseFilter ? '&baseFilter=' + encodeURIComponent(item.baseFilter) : ''}`
    } else if (item.type) {
        to = `${ADMIN_BASE_URL}/types/${item.type}?fixType=${item.type}${item.sort?'&s='+item.sort:''}&title=${encodeURIComponent(item.label || item.type)}${item.baseFilter ? '&baseFilter=' + encodeURIComponent(item.baseFilter) : ''}`
    }

    return {
        name: item.label || item.type,
        to,
        onClick,
        auth: true,
        icon: item.badge?<Badge badgeContent={item.badge.count} color="error">
            <Icon/>
        </Badge>:<Icon />,
        items: genMenuEntry(item.items, path + '.items', options),
        path,
        open: item.open
    }
}

function getSettingsFromKeys(userKeys) {
    if (!userKeys.loading && userKeys.data) {
        const userSettings = userKeys.data.BaseLayoutSettings || {}

        let inheritedSettings = {}

        Object.keys(userKeys.data).forEach(k => {
            if (k !== 'BaseLayoutSettings') {
                inheritedSettings = deepMergeOptional({concatArrays: true}, inheritedSettings, userKeys.data[k])
            }
        })
        const settings = deepMergeOptional({concatArrays: false}, inheritedSettings, userSettings)
        if (userSettings.menu && userSettings.menu.items && !userSettings.menu.sorted && settings.menu.sorted) {
            // the flag belongs to the items, it must not be inherited to the own (older) items
            settings.menu.sorted = false
        }
        return settings
    }
    return {}
}

// loads the theme stored in the user profile (key value) and applies it
// needed when the user logs in on another device / browser
const UserThemeSync = () => {
    const {data, loading} = useKeyValues([THEME_KEY])
    const themeName = data ? data[THEME_KEY] : undefined
    React.useEffect(() => {
        if (!loading && themeName) {
            setThemeName(themeName)
        }
    }, [loading, themeName])
    return null
}

// the site works with staging: in a version, live is read only, or there are changes that are not live yet
// (boolean: no re-render for more)
const usesStaging = () => {
    const {version, protectedFor} = getDataVersionState()
    return !!(version || protectedFor || getOpenChanges().length)
}
const subscribeStaging = fn => {
    const unsubscribe = [subscribeDataVersion(fn), subscribeOpenChanges(fn)]
    return () => unsubscribe.forEach(f => f())
}

const BaseLayout = props => {
    const {children} = props
    // re-render the user menu when the theme changes (check mark)
    const themeName = useThemeName()

    const user = _app_.user
    const staging = React.useSyncExternalStore(subscribeStaging, usesStaging, usesStaging)
    const canAccessAdmin = Util.hasCapability(user, CAPABILITY_ACCESS_ADMIN_PAGE)
    // on every navigation in the admin, limited by loadOpenChanges
    const pathname = window.location.pathname
    React.useEffect(() => {
        // the server only needs access_admin_page for it
        if (canAccessAdmin) loadOpenChanges()
    }, [canAccessAdmin, pathname])

    const {keys, ...useKeySettings} = getBaseLayoutVariables(user)

    const userKeys = useKeyValues(keys, useKeySettings)

    const [openMenuEditor, setOpenMenuEditor] = React.useState(undefined)
    const [genericSettings, setGenericSettings] = React.useState({})

    const handleOpenMenuEditor = () => {
        setOpenMenuEditor(true)
    }

    const menuEditorRef = useRef()
    const [menuSaving, setMenuSaving] = React.useState(false)
    const [menuSaveError, setMenuSaveError] = React.useState(null)

    const handleCloseMenuEditor = (action) => {
        if (action && action.key === 'save') {
            if (menuEditorRef.current) {
                if (menuSaving || menuEditorRef.current.getStateError()) {
                    return
                }
                // the dialog stays open until the value is stored: if saving fails, the changes are
                // still in the editor and the error is shown, instead of closing with the old state
                setMenuSaving(true)
                setMenuSaveError(null)
                setKeyValue({key: 'BaseLayoutSettings', value: menuEditorRef.current.getValue(), clearCache: true}).then(res => {
                    if (res && res.errors && res.errors.length) {
                        throw new Error(res.errors[0].message)
                    }
                    // reload() also works when the url has a hash (location.href = location.href does not reload then)
                    window.location.reload()
                }).catch(e => {
                    setMenuSaving(false)
                    setMenuSaveError(e && e.message ? e.message : String(e))
                })
                return
            }
        }
        if (menuSaving) {
            return
        }
        setMenuSaveError(null)
        setOpenMenuEditor(false)
    }
    // BaseLayout re-renders on every navigation (same layout for all admin routes) - settings,
    // menu and header only change with the key values, the user or the theme, so they are memoized
    const settings = React.useMemo(() => getSettingsFromKeys(userKeys), [userKeys.loading, userKeys.data])

    const {menuItems, defaultMenuItems} = React.useMemo(() => {
    const menuItems = [
        {
            name: 'Home',
            key: 'home',
            to: ADMIN_BASE_URL + '/',
            icon: <HomeIcon/>
        },
        /*{name: 'Profile', to: ADMIN_BASE_URL + '/profile', auth: true, icon: <AccountCircleIcon/>}*/
    ]


    const capabilities = (user.role && user.role.capabilities) || []

    if (capabilities.indexOf(CAPABILITY_MANAGE_TYPES) >= 0) {

        menuItems.push(
            {name: 'System', to: ADMIN_BASE_URL + '/system', auth: true, icon: <SettingsIcon/>},
            {name: 'Types', to: ADMIN_BASE_URL + '/types', auth: true, icon: <BuildIcon/>})
    } else if (capabilities.indexOf(CAPABILITY_EXPORT_IMPORT_DATA) >= 0 || capabilities.indexOf(CAPABILITY_MANAGE_BACKUPS) >= 0) {
        // author and up: only the export / import of the own data (and the backups with the capability)
        // is available on the system page
        menuItems.push({name: 'System', to: ADMIN_BASE_URL + '/system', auth: true, icon: <SettingsIcon/>})
    }


    if (capabilities.indexOf(CAPABILITY_RUN_COMMAND) >= 0) {
        menuItems.push({name: 'Files', to: ADMIN_BASE_URL + '/files', auth: true, icon: <InsertDriveFileIcon/>})
    }

    if (staging || capabilities.indexOf(CAPABILITY_PUBLISH_STAGING) >= 0 || capabilities.indexOf(CAPABILITY_VIEW_STAGING) >= 0) {
        // changes of staging to review and apply (also without the right to apply, e.g. author). Own roles may
        // not have view_staging: they get it where staging is used, the overview itself only needs admin access
        menuItems.push({name: 'Staging', to: ADMIN_BASE_URL + '/staging', auth: true, icon: <StagingMenuIcon/>})
    }

    Hook.call('MenuMenu', {menuItems})

    // the built-in entries, also shown in the menu editor
    const defaultMenuItems = menuItems.slice()

    if (settings.menu && settings.menu.sorted) {
        return {
            defaultMenuItems,
            menuItems: resolveSortedMenu(settings.menu, defaultMenuItems, {
                createEntry: item => genMenuEntry(item, undefined, {setGenericSettings}),
                createIcon: key => {
                    const Icon = getIconByKey(key, SettingsIcon)
                    return <Icon/>
                }
            })
        }
    }

    // older settings: built-in entries first, then the own ones
    if (settings.menu) {

        if (settings.menu.items) {

            settings.menu.items.forEach((item, i) => {
                let existingItem
                if (item.key) {
                    const existingItems = menuItems.filter(m => m.key === item.key)
                    if (existingItems.length > 0) {
                        if(item.remove){
                            existingItems.forEach(existingItem=>{
                                menuItems.splice(menuItems.indexOf(existingItem), 1)
                            })
                            return
                        }
                        existingItem = existingItems[0]
                        existingItem.path = 'items.' + i
                        existingItem.open = item.open
                    }
                }

                if (existingItem) {
                    // extend menu item
                    if (item.items) {
                        if (!existingItem.items) {
                            existingItem.items = []
                        }
                        existingItem.items.push(...genMenuEntry(item.items, 'items.' + i,{setGenericSettings}))
                    }

                } else {
                    // add new menu item
                    menuItems.push(genMenuEntry(item, 'items.' + i,{setGenericSettings}))
                }

            })
        }

        if (settings.menu.genericTypes && settings.menu.genericTypes.length>0) {
            menuItems.push({divider: true, auth: true})

            settings.menu.genericTypes.forEach((item, i) => {
                menuItems.push(genMenuEntry(item, 'genericTypes.' + i,{setGenericSettings}))
            })
        }

        // deprecated. will probably be removed in the future
        if (settings.menu.hide) {
            for (let i = menuItems.length - 1; i >= 0; i--) {
                if (settings.menu.hide.indexOf(menuItems[i].name) >= 0) {
                    menuItems.splice(i, 1)
                }
            }
        }
    }

        return {menuItems, defaultMenuItems}
    }, [settings, user, staging])

    const headerRight = React.useMemo(() => {
    const username = user.username || ''

    const headerRight = []

    if(Util.hasCapability(_app_.user, CAPABILITY_EXTRA_OPTIONS)) {

        headerRight.push(<GlobalSearch key="globalSearch"/>)
    } else if (user.isAuthenticated) {
        // without the quick search: the command palette (Cmd+K) is opened with an icon
        const SearchIcon = getIconByKey('search')
        headerRight.push(<Tooltip key="commandPalette" title={_t('CommandPalette.open')}>
            <IconButton color="inherit" aria-label={_t('CommandPalette.open')} onClick={openCommandPalette}><SearchIcon/></IconButton>
        </Tooltip>)
    }

    if (!settings.headerActions) {
        settings.headerActions = [{
            to: '/',
            icon: 'home'
        }]
    }

    // "KI fragen" (system/ask) and the other apps are in the app flyout (extension cms, hook HeaderRight)
    settings.headerActions.forEach((item, index) => {
        const Icon = getIconByKey(item.icon, SettingsIcon)
        // the name of the action (header actions of the menu editor have one) or the target as tooltip
        const title = item.name ? _t(item.name, null, item.name) : (item.to === '/' ? _t('BaseLayout.website') : item.to)
        headerRight.push(
            <Tooltip key={'headerAction' + index} title={title}>
                <IconButton aria-label={title}
                            onClick={() => {
                                _app_.history.push(item.to)
                            }}
                            color="inherit"><Icon/></IconButton>
            </Tooltip>
        )
    })

    if (user.isAuthenticated) {

        // extensions can add elements to the header (e.g. the app flyout of the cms)
        Hook.call('HeaderRight', {headerRight})

        // unread messages, available update ... (sources: hook NotificationSources)
        headerRight.push(<NotificationBell key="notificationBell"/>)

        // profile, theme, logout and the entries of the extensions (same menu as in the cms editor)
        headerRight.push(<Box key="userMenu" sx={{ flexGrow: 0 }}><UserMenu/></Box>)
        /*headerRight.push(<Button key="logout" color="inherit" size="small"
                                 onClick={() => {
                                     _app_.history.push(ADMIN_BASE_URL + '/logout')
                                 }}>Logout {username}</Button>)*/
    } else {
        headerRight.push(<Button key="login" color="inherit" size="small"
                                 onClick={() => {
                                     _app_.history.push(ADMIN_BASE_URL + '/login')
                                 }}>Login</Button>)
    }

        return headerRight
    }, [settings, user, themeName])

    const onMenuChange = React.useCallback((item, open) => {
        if (item.settingsItem || item.path) {
            const oriItem = item.settingsItem || propertyByPath(item.path, settings.menu)
            if (oriItem) {
                oriItem.open = open
                // update only the cached query of this layout - clearCache would make
                // every keyValues query of the page load again (and the menu re-render)
                setKeyValue({
                    key: 'BaseLayoutSettings',
                    value: settings,
                    cacheVariables: [{keys, ...useKeySettings}]
                })
            }
        }
    }, [settings])

    const headerLeft = React.useMemo(() => <SimpleMenu key="menu" mini items={[
        {
            name: _t('BaseLayout.editMenu'),
            onClick: handleOpenMenuEditor,
            icon: <EditIcon/>
        },
        {
            name: _t('BaseLayout.resetMenu'),
            onClick: () => {
                setKeyValue({key: 'BaseLayoutSettings', value: '', clearCache: true}).then(() => {
                    location.href = location.href
                })
            },
            icon: <DoneIcon/>
        }
    ]}/>, [])

    return <UIProvider>
        <ResponsiveDrawerLayout title={settings.title || ''}
                                logo={settings.logo}
                                logoDark={settings.logoDark}
                                themeName={themeName}
                                loading={userKeys.loading}
                                contentStyle={props.contentStyle}
                                menuItems={menuItems}
                                onMenuChange={onMenuChange}
                                extra={!userKeys.loading && settings.history === true && _app_.history._urlStack && _app_.history._urlStack.length > 0 &&
                                <div style={{
                                    padding: '1rem',
                                    border: '1px solid #f1f1f1',
                                    margin: '1rem',
                                    fontSize: '0.8rem'
                                }}>{_app_.history._urlStack.map((u, i) => {
                                    return <Link key={'urlstack' + i} style={{
                                        display: 'block', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                        overflow: 'hidden'
                                    }} to={u}>{u}</Link>
                                })}</div>}

                                headerLeft={headerLeft}
                                headerRight={headerRight}>

            {user && <UserThemeSync/>}
            {<ErrorHandler/>}
            {!userKeys.loading && <NotificationHandler/>}
            {!userKeys.loading && <NetworkStatusHandler/>}
            <StagingBanner/>
            {children}
        </ResponsiveDrawerLayout>
        {user.isAuthenticated && <CommandPalette menuItems={menuItems}/>}
        <Drawer anchor="right"
                sx={{
                    zIndex: 1300,
                    '& .MuiDrawer-paper': {
                        maxWidth: '100vw',
                        minWidth: '50vw'
                    },
                }}
                disableEnforceFocus={true}
                open={genericSettings.open}
                onClose={() => {
                    setGenericSettings({})
                }}> {genericSettings.open && <GenericSettings keyValues={genericSettings.keyValues}
                                                          keyDefinition={genericSettings.keyDefinition}
                                                          onSaveValues={()=>{
                                                              location.href = location.href.split('#')[0]
                                                          }}/>}
        </Drawer>
        {openMenuEditor !== undefined && <SimpleDialog
            fullWidth={true}
            fullScreenMobile={true}
            maxWidth="lg"
            open={openMenuEditor}
            onClose={handleCloseMenuEditor}
            actions={[{
                key: 'cancel',
                label: _t('core.cancel'),
                type: 'secondary'
            },
                {
                    key: 'save',
                    label: _t('core.save'),
                    type: 'primary',
                    disabled: menuSaving
                }]}
        >

            {openMenuEditor && <MenuEditor settings={settings} defaultItems={defaultMenuItems} saveError={menuSaveError} asyncRef={menuEditorRef}/>}
        </SimpleDialog>}
    </UIProvider>

}


export default BaseLayout
