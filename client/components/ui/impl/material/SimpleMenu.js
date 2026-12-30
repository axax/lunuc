import React from 'react'
import {createPaperObserver} from './paperObserver.js'
import PropTypes from 'prop-types'
import Button from '@mui/material/Button'
import Divider from '@mui/material/Divider'
import Fab from '@mui/material/Fab'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import ListItemIcon from '@mui/material/ListItemIcon'
import ListItemText from '@mui/material/ListItemText'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import IconButton from '@mui/material/IconButton'
import Collapse from '@mui/material/Collapse'
import List from '@mui/material/List'
import ExpandLess from '@mui/icons-material/ExpandLess'
import ExpandMore from '@mui/icons-material/ExpandMore'
import ListItemAvatar from '@mui/material/ListItemAvatar'
import Avatar from '@mui/material/Avatar'
import {getIconByKey} from './icon'

class SimpleMenu extends React.Component {
    state = {
        anchorEl: null,
        collapse: {}
    }

    menuAction = React.createRef()

    // keeps the menu inside the viewport when its size changes (see paperObserver.js)
    paperObserver = createPaperObserver(() => this.menuAction.current)
    observePaper = (element) => this.paperObserver.observe(element)
    disconnectObserver = () => this.paperObserver.disconnect()

    // element that had the focus before the menu was opened
    focusBefore = null

    // The focus goes back as soon as the menu closes and before the action of an item is called. MUI only does it after
    // the closing: if the action opened a dialog, the focus went from the dialog to the button behind it and
    // the dialog could not be closed with escape.
    restoreFocus = () => {
        const element = this.focusBefore
        this.focusBefore = null
        if (element && element.focus) {
            element.focus({preventScroll: true})
        }
    }

    componentDidUpdate() {
        // closed by the parent (prop open)
        if (!this.isOpen) {
            this.restoreFocus()
        }
    }

    componentWillUnmount() {
        this.restoreFocus()
        this.disconnectObserver()
    }

    handleClick = e => {
        e.stopPropagation()
        this.focusBefore = e.currentTarget
        this.setState({anchorEl: e.currentTarget})
        if (this.props.onOpen) {
            this.props.onOpen()
        }
        return false
    }

    handleClose = e => {
        e.stopPropagation()
        this.restoreFocus()
        this.setState({anchorEl: null})
        if (this.props.onClose) {
            this.props.onClose()
        }
        return false
    }

    render() {
        const {anchorEl} = this.state
        const {style, items, label, mini, color, fab, icon, onClick, className, open, onOpen, noButton, zIndex, ...rest} = this.props
        const isOpen = this.isOpen = open !== undefined ? !!open : Boolean(anchorEl)
        // the Menu (popover, modal ...) is only mounted once it is opened: lists have a menu in every row.
        // Then it stays, otherwise there would be no exit transition
        this.menuUsed = this.menuUsed || isOpen || !!rest.keepMounted
        return (
            <div className={className} style={style}>
                {
                    noButton ? null :
                    label !== undefined || fab !== undefined ?
                        fab ?
                            <Fab aria-label="Simple menu"
                                 size={mini ? 'small' : 'medium'}
                                 color={color}
                                 aria-owns={anchorEl ? 'simple-menu' : null}
                                 aria-haspopup="true"
                                 onClick={this.handleClick}>
                                {label ? label : (icon || <MoreVertIcon/>)}
                            </Fab>
                            :
                            <Button
                                aria-label="Simple menu"
                                variant='flat'
                                size={mini ? 'small' : 'medium'}
                                color={color}
                                aria-owns={anchorEl ? 'simple-menu' : null}
                                aria-haspopup="true"
                                onClick={this.handleClick}
                            >
                                {label ? label : (icon || <MoreVertIcon/>)}

                            </Button>
                        :
                        <IconButton
                            aria-label="Simple menu"
                            color={color}
                            aria-owns={anchorEl ? 'simple-menu' : null}
                            aria-haspopup="true"
                            onClick={this.handleClick}
                        >
                            {(icon || <MoreVertIcon/>)}

                        </IconButton>
                }
                {this.menuUsed && <Menu
                    id="simple-menu"
                    anchorEl={anchorEl}
                    open={isOpen}
                    onClose={this.handleClose}
                    action={this.menuAction}
                    // see restoreFocus
                    disableRestoreFocus
                    disableEnforceFocus
                    {...rest}
                    slotProps={{
                        ...rest.slotProps,
                        root: {
                            // z-index must be on the modal root, the paper is inside its stacking context
                            style: {zIndex: zIndex ? zIndex: 9999},
                            ...rest.slotProps?.root,
                            onFocus: (e) => {
                                // opened without the button (e.g. context menu)
                                if (isOpen && !this.focusBefore && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) {
                                    this.focusBefore = e.relatedTarget
                                }
                                rest.slotProps?.root?.onFocus?.(e)
                            }
                        },
                        transition: {
                            ...rest.slotProps?.transition,
                            onEntering: (element, isAppearing) => {
                                this.observePaper(element)
                                rest.slotProps?.transition?.onEntering?.(element, isAppearing)
                            },
                            onExited: (element) => {
                                this.disconnectObserver()
                                rest.slotProps?.transition?.onExited?.(element)
                            }
                        }
                    }}
                >
                    {this.renderMenu(typeof items === 'function' ? items() : items)}

                </Menu>}
            </div>
        )
    }

    renderMenu(items, intent=0){
        const {collapse} = this.state
        const {avatarIcon, onClick} = this.props

        const style = {}

        if(intent>0){
            style.paddingLeft = (intent*2.5)+'rem'
        }
        return items.map((item, i) => {
            if(!item || item.hide) return
            let icon = getIconByKey(item.icon)
            if(item.icon) {
                if (typeof item.icon === 'string') {
                    const Icon = getIconByKey(item.icon)
                    if(Icon) {
                        icon = <Icon></Icon>
                    }
                }else{
                    icon = item.icon
                }
            }
            return [item.divider && <Divider key={'divider' + i} light/>,
                <MenuItem disabled={item.disabled} style={style}
                  sx={item.danger ? { color: 'error.main' } : {}}
                  onClick={(e) => {
                    if (item.items) {
                        // repositioning of the menu is handled by the ResizeObserver (see observePaper)
                        this.setState({collapse: { ...collapse, [i]: {open: !(collapse[i] && collapse[i].open) }}})
                    } else if (item.onClick) {
                        this.restoreFocus()
                        item.onClick(e, this.props.payload, item)
                        this.handleClose(e)
                    }else if(onClick) {
                        this.restoreFocus()
                        onClick(e, this.props.payload, item)
                        this.handleClose(e)
                    }
                }} key={'menuitem' + i}>
                    {icon && (
                        avatarIcon ?
                            <ListItemAvatar>
                                <Avatar
                                    sx={{ width: 32, height: 32, bgcolor: '#000' }}>
                                    {icon}
                                </Avatar>
                            </ListItemAvatar>
                            :
                    <ListItemIcon>
                        {icon}
                    </ListItemIcon>
                        )
                    }
                    {item.component}
                    {item.name &&
                    <ListItemText>
                        {item.name}
                    </ListItemText>
                    }
                    {item.items ? collapse[i] && collapse[i].open ? <ExpandLess/> : <ExpandMore/> : null}
                </MenuItem>, item.items &&
                <Collapse in={collapse[i] && collapse[i].open} timeout="auto" unmountOnExit>
                    <List component="div" disablePadding>
                        {this.renderMenu(item.items, intent+1)}
                    </List>
                </Collapse>]
        })
    }
}


SimpleMenu.propTypes = {
    /* function: called when the menu is open, e.g. for menus in the rows of a list */
    items: PropTypes.oneOfType([PropTypes.array, PropTypes.func]).isRequired,
    style: PropTypes.object,
    label: PropTypes.string,
    mini: PropTypes.bool,
    fab: PropTypes.bool,
    open: PropTypes.any,
    color: PropTypes.string,
    onOpen: PropTypes.func,
    onClose: PropTypes.func
}

export default SimpleMenu