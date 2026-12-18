import React from 'react'
import {IconButton, Tooltip} from 'ui/admin'
import {_t} from 'util/i18n.mjs'
import CmsViewContainer from '../containers/CmsViewContainer'
import HeaderPopover from 'client/components/layout/HeaderPopover'

/*
 App flyout in the admin header (like the app grid of Google): the cms page system/apps (App Store) embedded
 in compact form (props.embedded) - search, favorites of the user, all apps.
 The page is only loaded when the flyout is opened the first time and stays mounted after that
 (opening it again is instant). It closes when an app is opened (url change) or with Esc / click outside.
 */

const APPS_SLUG = 'system/apps'
const EMBEDDED_PROPS = {embedded: true}

const GridIcon = () => <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
    <path d="M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z"/>
</svg>

const AppLauncher = () => {
    const [anchor, setAnchor] = React.useState(null)
    // mounted from the first opening on
    const [loaded, setLoaded] = React.useState(false)
    const paperRef = React.useRef()

    // an app was opened: close
    React.useEffect(() => {
        if (!anchor || !_app_.history.listen) return
        return _app_.history.listen(() => setAnchor(null))
    }, [anchor])

    const open = e => {
        setLoaded(true)
        setAnchor(e.currentTarget)
    }

    const title = _t('AppLauncher.title')

    return <>
        <Tooltip title={title}>
            <IconButton color="inherit" aria-label={title} aria-haspopup="dialog" onClick={open}><GridIcon/></IconButton>
        </Tooltip>
        {loaded && <HeaderPopover anchor={anchor} onClose={() => setAnchor(null)} keepMounted paperRef={paperRef}
                                  onEntered={() => {
                                      // the search field of the page gets the focus
                                      const input = paperRef.current && paperRef.current.querySelector('.app-store-search')
                                      if (input) input.focus()
                                  }}>
            <CmsViewContainer key="appLauncher" slug={APPS_SLUG} dynamic={true} user={_app_.user} _props={EMBEDDED_PROPS}
                              history={_app_.history} location={window.location}/>
        </HeaderPopover>}
    </>
}

export default AppLauncher
