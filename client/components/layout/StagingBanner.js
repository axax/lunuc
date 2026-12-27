import React from 'react'
import {Box, Button, Typography} from 'ui/admin'
import config from 'gen/config-client'
import {_t} from 'util/i18n.mjs'
import Util from '../../util/index.mjs'
import {getDataVersionState, subscribeDataVersion, switchDataVersion} from '../../util/dataVersion.mjs'
import {CAPABILITY_PUBLISH_STAGING} from '../../../util/capabilities.mjs'

const STAGING_URL = config.ADMIN_BASE_URL + '/staging'

/*
 * Above the content of every admin page: tells that the user works in a version of the data (staging) and how
 * the changes get live, or that live is read only and where to edit instead. Nothing on a normal live site.
 * Only what the headers of the api already told (client/util/dataVersion.mjs), no request of its own.
 */
const StagingBanner = () => {
    const {version, protectedFor} = React.useSyncExternalStore(subscribeDataVersion, getDataVersionState, getDataVersionState)
    // the staging overview explains itself, and in an iframe (LunucOS) the page around it shows the version
    if ((!version && !protectedFor) || window.top !== window || window.location.pathname === STAGING_URL) {
        return null
    }
    const tr = key => _t('StagingBanner.' + key, {name: version || protectedFor})
    const textKey = !version ? 'protectedText' :
        Util.hasCapability(_app_.user, CAPABILITY_PUBLISH_STAGING) ? 'textPublish' : 'text'

    return <Box role="status" sx={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 3, px: 2, py: 1.5,
        borderRadius: 2, border: '1px solid', borderLeftWidth: 6,
        borderColor: version ? '#f59e0b' : '#7dd3fc',
        bgcolor: version ? 'rgba(245,158,11,0.12)' : 'rgba(125,211,252,0.15)'
    }}>
        <Box sx={{flex: '1 1 20rem', minWidth: 0}}>
            <Typography sx={{fontWeight: 700}}>{tr(version ? 'title' : 'protectedTitle')}</Typography>
            <Typography variant="body2">{tr(textKey)}</Typography>
        </Box>
        {version ?
            <Button variant="contained" onClick={() => _app_.history.push(STAGING_URL)}>{tr('review')}</Button> :
            <Button variant="contained" onClick={() => switchDataVersion(protectedFor)}>{tr('workOnStaging')}</Button>}
    </Box>
}

export default StagingBanner
