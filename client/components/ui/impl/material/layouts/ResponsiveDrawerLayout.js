import PropTypes from 'prop-types'
import Drawer from '@mui/material/Drawer'
import AppBar from '@mui/material/AppBar'
import Toolbar from '@mui/material/Toolbar'
import Typography from '@mui/material/Typography'
import IconButton from '@mui/material/IconButton'
import Divider from '@mui/material/Divider'
import MenuIcon from '@mui/icons-material/Menu'
import MenuOpenIcon from '@mui/icons-material/MenuOpen'
import Tooltip from '@mui/material/Tooltip'
import useMediaQuery from '@mui/material/useMediaQuery'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import ListItemIcon from '@mui/material/ListItemIcon'
import React, {useCallback, useState} from 'react'
import Util from '../../../../../util/index.mjs'
import {getLinkProps} from '../../../../../util/route'
import {getLocalSetting, setLocalSetting} from '../../../../../util/localSettings.mjs'
import ExpandLess from '@mui/icons-material/ExpandLess'
import ExpandMore from '@mui/icons-material/ExpandMore'
import Collapse from '@mui/material/Collapse'
import styled from '@emotion/styled'
import Box from '@mui/material/Box'
import {useTheme} from '@mui/material/styles'

const drawerWidth = 300
// width of the collapsed (icons only) drawer on desktop
const miniDrawerWidth = 64
const LOCAL_SETTING_COLLAPSED = 'drawerCollapsed'


const StyledDrawerRoot = styled.div`
    width: 100%;
    height: 100%;
    z-index: 1;
    overflow: hidden;
    /* clips like hidden, but is no scroll container -> position: sticky keeps working inside */
    overflow: clip;
`

const StyledAppFrame = styled.div`
    position: relative;
    display: flex;
    width: 100%;
    height: 100%;
`

// --drawer-width is set on StyledDrawerRoot: collapsing the drawer only changes that one
// inline variable instead of generating new emotion classes
const StyledAppBar = styled(AppBar)(({ theme }) => ({
    position: 'fixed',
    [theme.breakpoints.up('lg')]: {
        width: 'calc(100% - var(--drawer-width))',
        transition: 'width 0.2s'
    }
}))

const StyledDrawerContent = styled('main')(({ theme }) => ({
    position: 'relative',
    boxSizing: 'border-box',
    backgroundColor: theme.palette.background.default,
    width: '100%',
    padding: theme.spacing(3),
    height: 'calc(100% - 56px)',
    marginTop: '56px',
    marginLeft: 0,
    [theme.breakpoints.up('sm')]: {
        height: 'calc(100% - 64px)',
        marginTop: '64px'
    },
    [theme.breakpoints.up('lg')]: {
        marginLeft: 'var(--drawer-width)',
        width: 'calc(100% - var(--drawer-width))',
        transition: 'margin-left 0.2s, width 0.2s'
    }
}))

const findActiveItem = (props) => {
    let currentLink = Util.removeTrailingSlash(window.location.pathname)
    const contextLang = currentLink.split('/')[1].toLowerCase()
    const params = Util.extractQueryParams(window.location.search.substring(1))

    if (contextLang === _app_.lang) {
        currentLink = currentLink.substring(3)
    }


    let maybeItem = null
    for (let i = 0; i < props.items.length; i++) {
        const item = props.items[i]
        if (item.to) {

            if (item.to.indexOf('?') >= 0) {
                const paramsItem = Util.extractQueryParams(item.to.split('?')[1])
                if ((params.fixType && params.fixType === paramsItem.fixType &&
                        params.meta && params.meta === paramsItem.meta && params.title === paramsItem.title) ||
                    (!params.meta && params.fixType && params.fixType === paramsItem.fixType && params.title === paramsItem.title) ||
                    (!params.meta && !params.title && params.fixType && params.fixType === paramsItem.fixType) ||
                    (params.key && params.key === paramsItem.key)) {

                    return item
                }
            }


            const to = Util.removeTrailingSlash(item.to)
            if (to === currentLink) {
                // exact match
                return item
            } else if (props.depth === 0 && currentLink.startsWith(to)) {
                // take the longest one
                if (!maybeItem || item.to.length > maybeItem.to.length) {
                    maybeItem = item
                }
            }
        }
    }
    return maybeItem
}

// styles of the collapsed drawer - module level, so they are the same objects on every render
const miniItemSx = {px: 1}
const miniButtonSx = {justifyContent: 'center', px: 1}
const miniIconSx = {minWidth: 0, justifyContent: 'center'}
const miniSubListStyle = {backgroundColor: 'rgba(127,127,127,0.08)'}

const MenuList = (props) => {
    const {items, depth, onMenuChange, onNavigate, mini} = props
    const activeItem = findActiveItem(props)

    const [open, setOpen] = React.useState({})

    return <List disablePadding={depth > 0}
                 style={mini ? (depth > 0 ? miniSubListStyle : undefined) : {paddingLeft: (depth * 16) + 'px'}}>
        {items.map((item, i) => {
            if (item.auth && _app_.user.isAuthenticated || !item.auth) {
                if (item.divider) {
                    return <Divider key={i}/>
                }
                if(item.subheader){
                    if (mini) {
                        // no room for the text in the collapsed drawer
                        return <Divider key={i}/>
                    }
                    return <Box key={i} sx={{ pl: 3, mb: 1.5, mt: 1.5}}>
                        <Typography variant="subtitle2" color="textSecondary" align="center">
                            {item.name}
                        </Typography>
                    </Box>
                }
                const isOpen = open[i] || (open[i]==undefined && item.open)
                const isGroupToggle = !!item.items && !item.to
                const handleClick = () => {
                    if (item.onClick) {
                        item.onClick()
                    }
                    if (item.items) {
                        onMenuChange(item, !isOpen)
                        setOpen(Object.assign({}, open, {[i]: !isOpen}))
                    }
                    // close the temporary drawer, but keep it open when the
                    // click only expands or collapses a submenu
                    if (onNavigate && !isGroupToggle) {
                        onNavigate(item)
                    }
                }
                const button = <ListItemButton selected={activeItem === item} sx={mini ? miniButtonSx : undefined}
                                               {...(item.to ? getLinkProps(item.to, handleClick) : {onClick: handleClick})}>
                        {
                            item.icon ? <ListItemIcon sx={mini ? miniIconSx : undefined}>
                                {item.icon.constructor === String ?
                                    <div dangerouslySetInnerHTML={{__html: item.icon}}/> : item.icon}
                            </ListItemIcon> : (mini && <ListItemIcon sx={miniIconSx}>
                                <Typography variant="subtitle1" component="span">{(item.name || '?').charAt(0)}</Typography>
                            </ListItemIcon>)
                        }
                        {!mini && <ListItemText disableTypography
                                      primary={<Typography variant="subtitle1"
                                                           component="h3">{item.name}</Typography>}/>}

                        {!mini && item.actions}
                        {!mini && item.items && (isOpen ? <ExpandLess /> : <ExpandMore />)}

                    </ListItemButton>
                return <React.Fragment key={i}><ListItem sx={mini ? miniItemSx : undefined}>
                    {mini ? <Tooltip title={item.name || ''} placement="right" disableInteractive>{button}</Tooltip> : button}
                    </ListItem>
                    {item.items?<Collapse in={isOpen} timeout="auto" unmountOnExit>
                        <MenuList items={item.items} onMenuChange={onMenuChange}
                                  onNavigate={onNavigate} depth={depth + 1} mini={mini}/>
                    </Collapse>:null}
                </React.Fragment>
            }
        })}
    </List>

}


const temporaryDrawerSx = {
    '& .MuiDrawer-paper': {boxSizing: 'border-box', width: drawerWidth}
}
const permanentDrawerSx = {
    '& .MuiDrawer-paper': {
        boxSizing: 'border-box',
        width: 'var(--drawer-width)',
        overflowX: 'hidden',
        transition: 'width 0.2s'
    }
}

const ResponsiveDrawer = React.memo((props) => {

    const theme = useTheme()
    // noSsr: the real value right away, otherwise the first render would be the mobile variant
    const isDesktop = useMediaQuery(theme.breakpoints.up('lg'), {noSsr: true})

    const [mobileOpen, setMobileOpen] = useState(false)
    // desktop only: drawer reduced to the icons (stored per browser)
    const [collapsed, setCollapsed] = useState(() => getLocalSetting(LOCAL_SETTING_COLLAPSED) === true)

    const handleDrawerToggle = () => {
        setMobileOpen(!mobileOpen)
    }

    const handleMenuButton = () => {
        if (isDesktop) {
            const newCollapsed = !collapsed
            setCollapsed(newCollapsed)
            setLocalSetting(LOCAL_SETTING_COLLAPSED, newCollapsed)
        } else {
            setMobileOpen(!mobileOpen)
        }
    }

    // stable reference so MenuList does not re-render unnecessarily
    const handleNavigate = useCallback(() => {
        setMobileOpen(false)
    }, [])

    const {onMenuChange, menuItems, children, headerLeft, headerRight, title, loading, logo, logoDark, toolbarStyle, headerStyle, extra} = props
    const isDark = theme?.palette?.mode === 'dark'
    const mini = isDesktop && collapsed
    const currentDrawerWidth = mini ? miniDrawerWidth : drawerWidth

    const drawer = (
        <div key="drawer">
            <Toolbar sx={{ padding: '0.5rem !important'}}>
                {!mini && !loading && <img style={{maxHeight:'2.1rem', maxWidth:'calc(100% - 2rem)', height:'auto',
                    ...(isDark && !logoDark && {filter: 'invert(1) hue-rotate(180deg)'})}}
                                  src={(isDark && logoDark) || logo || 'https://www.lunuc.com/lunuc-logo.svg'}/>}
                {!mini && <div style={{marginLeft:'auto'}}>{headerLeft}</div>}
            </Toolbar>
            <Divider/>
            <MenuList key="mainMenu" depth={0} onMenuChange={onMenuChange}
                      onNavigate={handleNavigate} items={menuItems} mini={mini}/>
            <Divider/>
            {!mini && extra}
        </div>
    )
    return (
        <StyledDrawerRoot style={{'--drawer-width': currentDrawerWidth + 'px'}}>
            <StyledAppFrame>
                <StyledAppBar style={headerStyle}>
                    <Toolbar style={toolbarStyle}>

                        <IconButton
                            color="inherit"
                            aria-label={isDesktop ? (collapsed ? 'expand menu' : 'collapse menu') : 'open drawer'}
                            onClick={handleMenuButton}
                        >{isDesktop && !collapsed ? <MenuOpenIcon/> : <MenuIcon/>}
                        </IconButton>
                        <Typography sx={theme => ({display: {flex: 1}, color: theme.lunuc?.headerAccentColor || 'inherit'})} variant="subtitle" noWrap>
                            {title}
                        </Typography>
                        {headerRight}
                    </Toolbar>
                </StyledAppBar>
                {/* one drawer only: before, a temporary (mobile) and a permanent (desktop) drawer were
                    both mounted all the time and the whole menu was rendered twice */}
                {isDesktop ? <Drawer
                    variant="permanent"
                    open
                    sx={permanentDrawerSx}>
                    {drawer}
                </Drawer> : <Drawer
                    variant="temporary"
                    open={mobileOpen}
                    sx={temporaryDrawerSx}
                    onClose={handleDrawerToggle}
                    ModalProps={{
                        keepMounted: true, // Better open performance on mobile.
                    }}
                >
                    {drawer}
                </Drawer>}
                <StyledDrawerContent style={props.contentStyle}>
                    {children}
                </StyledDrawerContent>
            </StyledAppFrame>
        </StyledDrawerRoot>
    )

}, (prev, next) => {
    // menuItems and headerRight are memoized in BaseLayout -> identity is enough (and, unlike
    // comparing the keys, also sees changed names, icons or badges)
    let equal = prev.menuItems === next.menuItems &&
        prev.headerRight === next.headerRight &&
        prev.children[prev.children.length-1] === next.children[next.children.length-1] &&
        prev.logo === next.logo && prev.logoDark === next.logoDark && prev.title === next.title &&
        prev.loading === next.loading &&
        prev.themeName === next.themeName

    return equal
})

ResponsiveDrawer.propTypes = {
    menuItems: PropTypes.array.isRequired,
    headerRight: PropTypes.any,
    title: PropTypes.string,
    headerStyle: PropTypes.object,
    toolbarStyle: PropTypes.object
}

export default ResponsiveDrawer