import React from 'react'
import Popover from '@mui/material/Popover'

/*
 Flyout below an icon of the admin header - the same look for all of them (notification bell,
 app flyout of the cms ...): right aligned, 12px corners, thin border, scrolls when too high.
 anchor: element of the icon (null = closed), onEntered: after the opening animation (e.g. focus),
 paperRef: ref of the flyout element, keepMounted: content stays mounted while closed
 */
const HeaderPopover = ({anchor, onClose, width = 360, keepMounted, onEntered, paperRef, children}) =>
    <Popover open={!!anchor} anchorEl={anchor} onClose={onClose} keepMounted={keepMounted}
             anchorOrigin={{vertical: 'bottom', horizontal: 'right'}}
             transformOrigin={{vertical: 'top', horizontal: 'right'}}
             slotProps={{
                 transition: onEntered ? {onEntered} : undefined,
                 paper: {
                     ref: paperRef,
                     sx: {
                         width, maxWidth: 'calc(100vw - 16px)', maxHeight: 'min(600px, calc(100vh - 80px))',
                         overflowY: 'auto', borderRadius: '12px', mt: 1, border: '1px solid', borderColor: 'divider'
                     }
                 }
             }}>
        {children}
    </Popover>

export default HeaderPopover
