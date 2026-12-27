import React from 'react'
import {Badge, Box, Button, Typography} from 'ui/admin'
import {getIconByKey} from '../ui/impl/material/icon'
import config from 'gen/config-client'
import {_t} from 'util/i18n.mjs'
import Util from '../../util/index.mjs'
import {getDataVersionState, subscribeDataVersion, switchDataVersion} from '../../util/dataVersion.mjs'
import {getOpenChanges, getOpenChangesCount, subscribeOpenChanges} from '../../util/openChanges.mjs'
import {CAPABILITY_PUBLISH_STAGING, CAPABILITY_VIEW_STAGING} from '../../../util/capabilities.mjs'

const STAGING_URL = config.ADMIN_BASE_URL + '/staging'

const useOpenChangesCount = () => React.useSyncExternalStore(subscribeOpenChanges, getOpenChangesCount, getOpenChangesCount)

/** icon of the menu entry with the number of changes that are not live yet */
export const StagingMenuIcon = () => {
    const count = useOpenChangesCount()
    const Icon = getIconByKey('approval')
    return <Badge badgeContent={count} color="warning"><Icon/></Badge>
}

/*
 * Above the content of every admin page:
 * - in a version of the data (staging): that visitors don't see the changes and how they get live
 * - live is read only: where to edit instead
 * - live, with changes on staging that are not live yet: that there are some
 * Nothing on a site without staging. The data comes from the headers of the api (client/util/dataVersion.mjs) and
 * from client/util/openChanges.mjs, no request of its own.
 */
const StagingBanner = () => {
    const {version, protectedFor} = React.useSyncExternalStore(subscribeDataVersion, getDataVersionState, getDataVersionState)
    const count = useOpenChangesCount()
    // the staging overview explains itself, and in an iframe (LunucOS) the page around it shows the version
    if ((!version && !protectedFor && !count) || window.top !== window || window.location.pathname === STAGING_URL) {
        return null
    }
    const tr = key => _t('StagingBanner.' + key, {count})
    const mode = version ? 'staging' : protectedFor ? 'protected' : 'live'
    const textKey = mode !== 'staging' ? mode + 'Text' :
        Util.hasCapability(_app_.user, CAPABILITY_PUBLISH_STAGING) ? 'textPublish' : 'text'
    // the version to work in: the one of the host, otherwise the one with the changes
    const workIn = protectedFor || (getOpenChanges()[0] || {}).name

    return <Box role="status" sx={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 3, px: 2, py: 1.5,
        borderRadius: 2, border: '1px solid', borderLeftWidth: 6,
        borderColor: version ? '#f59e0b' : '#7dd3fc',
        bgcolor: version ? 'rgba(245,158,11,0.12)' : 'rgba(125,211,252,0.15)'
    }}>
        <Box sx={{flex: '1 1 20rem', minWidth: 0}}>
            <Typography sx={{fontWeight: 700}}>{tr(mode === 'staging' ? 'title' : mode + 'Title')}</Typography>
            <Typography variant="body2">{tr(textKey)}</Typography>
        </Box>
        {(version || count > 0) &&
            <Button variant={version ? 'contained' : 'outlined'} onClick={() => _app_.history.push(STAGING_URL)}>
                {tr(count ? 'reviewCount' : 'review')}</Button>}
        {/* without view_staging the server would keep showing live */}
        {(mode === 'protected' || (mode === 'live' && Util.hasCapability(_app_.user, CAPABILITY_VIEW_STAGING))) && <Button variant="contained" onClick={() => switchDataVersion(workIn)}>{tr('workOnStaging')}</Button>}
    </Box>
}

export default StagingBanner
