import React from 'react'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import {Box, Chip, Typography} from 'ui/admin'
import {_t} from 'util/i18n.mjs'
import config from 'gen/config-client'
import Util from '../../../client/util/index.mjs'
import {getAttachments, getMailStatus} from '../util/mailStatus.mjs'
import {buildMailDocument} from '../util/mailDocument.mjs'

/*
 First tab in the edit dialog of a MailTracking entry: the sent mail with its status, read only.
 Shows the saved entry (this is what "send again" uses), not the unsaved values of the form.
 */

const STATUS_COLORS = {accepted: 'success', partial: 'warning', failed: 'error', unknown: 'default'}

// fills the dialog without a second scrollbar
const PREVIEW_HEIGHT = 'max(20rem, calc(100vh - 32rem))'

const formatSize = bytes => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB'

// the themes only color "success" chips, problems have to stand out as well
const statusChipSx = state => state === 'failed' || state === 'partial' ? {
    m: 0,
    '&, &:hover': {bgcolor: STATUS_COLORS[state] + '.main', color: STATUS_COLORS[state] + '.contrastText', borderColor: 'transparent'}
} : {m: 0}

const Row = ({label, children}) => children ? <>
    <Box component="dt" sx={{color: 'text.secondary'}}>{label}</Box>
    <Box component="dd" sx={{m: 0, minWidth: 0, overflowWrap: 'anywhere'}}>{children}</Box>
</> : null

const StatusDetails = ({status}) => {
    const {state, message, code, rejected} = status
    if (state !== 'failed' && state !== 'partial') {
        return null
    }
    return <Box sx={{borderLeft: 3, borderColor: STATUS_COLORS[state] + '.main', bgcolor: 'action.hover', px: 2, py: 1, mb: 2,
        fontSize: '0.875rem', overflowWrap: 'anywhere'}}>
        {rejected.map(({address, reason}) => <div key={address}>
            {_t('MailTracking.view.rejected', {address})}{reason ? ': ' + reason : ''}
        </div>)}
        {state === 'failed' && message && <div>{message}{code && !String(message).includes(code) ? ` (${code})` : ''}</div>}
    </Box>
}

const MailTrackingView = ({mail}) => {
    const [showText, setShowText] = React.useState(!mail.html)
    const status = React.useMemo(() => getMailStatus(mail.response), [mail.response])
    const attachments = React.useMemo(() => getAttachments(mail.attachments), [mail.attachments])
    const srcDoc = React.useMemo(() => showText || !mail.html ? null :
        buildMailDocument(mail.html, `${location.origin}${config.UPLOAD_URL}/`), [mail.html, showText])

    return <Box sx={{px: 1}}>
        <Box sx={{display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap', mb: 1.5}}>
            <Typography variant="h6" component="h2" sx={{minWidth: 0, overflowWrap: 'anywhere'}}>
                {mail.subject || _t('MailTracking.view.noSubject')}
            </Typography>
            <Chip size="small" color={STATUS_COLORS[status.state]} sx={statusChipSx(status.state)} label={_t('MailTracking.status.' + status.state)}
                  title={_t('MailTracking.statusHint.' + status.state)}/>
        </Box>

        <StatusDetails status={status}/>

        <Box component="dl" sx={{display: 'grid', columnGap: 2, rowGap: 0.5,
            gridTemplateColumns: {xs: 'max-content minmax(0, 1fr)', md: 'max-content minmax(0, 1fr) max-content minmax(0, 1fr)'}, m: 0, mb: 2, fontSize: '0.875rem'}}>
            <Row label={_t('MailTracking.field.from')}>{mail.from}</Row>
            <Row label={_t('MailTracking.field.to')}>{mail.to}</Row>
            <Row label={_t('MailTracking.view.date')}>{Util.formattedDatetimeFromObjectId(mail._id)}</Row>
            <Row label={_t('MailTracking.field.slug')}>{mail.slug}</Row>
            <Row label={_t('MailTracking.field.attachments')}>{attachments.length > 0 &&
                <Box sx={{display: 'flex', flexWrap: 'wrap', gap: 0.75}}>
                    {attachments.map(({filename, size, missing}, i) =>
                        <Chip key={i} size="small" variant="outlined" sx={{m: 0}}
                              title={missing ? _t('MailTracking.view.attachmentMissingHint') : undefined}
                              label={[filename || '#' + (i + 1), size && formatSize(size),
                                  missing && _t('MailTracking.view.attachmentMissing')].filter(Boolean).join(' · ')}/>)}
                </Box>}</Row>
        </Box>

        {mail.html && <Box sx={{display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 1}}>
            {mail.text && <ToggleButtonGroup exclusive size="small" color="primary" value={showText ? 'text' : 'html'}
                                             onChange={(e, value) => value && setShowText(value === 'text')}>
                <ToggleButton value="html">{_t('MailTracking.view.html')}</ToggleButton>
                <ToggleButton value="text">{_t('MailTracking.view.text')}</ToggleButton>
            </ToggleButtonGroup>}
            {!showText && <Typography variant="caption" color="text.secondary">{_t('MailTracking.view.previewHint')}</Typography>}
        </Box>}

        <Box sx={{border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden'}}>
            {srcDoc ?
                <Box component="iframe" title={_t('MailTracking.tab.message')} sandbox="" referrerPolicy="no-referrer" srcDoc={srcDoc}
                     sx={{display: 'block', width: '100%', height: PREVIEW_HEIGHT, border: 0, bgcolor: '#fff', colorScheme: 'light'}}/> :
                // same height, so the dialog doesn't jump when switching
                <Box sx={{p: 2, minHeight: mail.html ? PREVIEW_HEIGHT : 0, fontSize: '0.875rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere'}}>
                    {mail.text || _t('MailTracking.view.noContent')}
                </Box>}
        </Box>
    </Box>
}

export default MailTrackingView
