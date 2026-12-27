import React from 'react'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import Tooltip from '@mui/material/Tooltip'
import {_t} from 'util/i18n.mjs'
import {subscribePageStagingState, getPageStagingState, notePageModified, LOADING} from '../util/pageStagingState'

const STATE_COLORS = {new: 'success', changed: 'info', conflict: 'warning'}

const usePageStagingState = id => {
    const get = () => getPageStagingState(id)
    return React.useSyncExternalStore(subscribePageStagingState, get, get)
}

/** marks a page of the list that is not live like this yet (only in a version of the data) */
export const CmsPageStagingChip = ({id, modifiedAt, sx}) => {
    const state = usePageStagingState(id)
    React.useEffect(() => notePageModified(modifiedAt), [modifiedAt])
    if (!STATE_COLORS[state]) return null
    return <Tooltip title={_t(`CmsPageList.staging.${state}Hint`)}>
        <Chip size="small" color={STATE_COLORS[state]} label={_t('CmsPageList.staging.' + state)}
              sx={{m: 0, ml: 1, height: 20, fontSize: '0.6875rem', fontWeight: 600, flexShrink: 0, ...sx}}/>
    </Tooltip>
}

/**
 * Preview image of a page. The images are rendered without login, so they show live: a page that only exists
 * in the version would be a "not found" page - a note is shown instead (and nothing is rendered for it)
 */
export const CmsPageStagingPreview = ({id, sx, children}) => {
    const state = usePageStagingState(id)
    if (state !== 'new' && state !== LOADING) return children
    return <Box sx={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', p: 1, boxSizing: 'border-box',
        textAlign: 'center', fontSize: '0.75rem', lineHeight: 1.3, color: 'text.secondary', bgcolor: 'action.hover', ...sx
    }}>{state === 'new' && _t('CmsPageList.staging.noPreview')}</Box>
}
