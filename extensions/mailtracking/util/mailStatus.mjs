/*
 Reads the response of the mail server that is stored with a tracked mail (see track.mjs):
 - sent: result of nodemailer {accepted, rejected, rejectedErrors, response, messageId, …}
 - failed: {error, code}, older entries {code, response, responseCode, command}
 */

// Object fields come as json string from the api, but as object from the edit form
export const parseJson = (value) => {
    if (typeof value !== 'string') {
        return value
    }
    try {
        return JSON.parse(value)
    } catch (e) {
        return null
    }
}

const toAddresses = (list) => (Array.isArray(list) ? list : [])
    .map(entry => typeof entry === 'string' ? entry : entry?.address || entry?.recipient)
    .filter(Boolean)

// state: accepted | partial | failed | unknown. "accepted" is the answer of the mail server, the mail can still bounce later
export const getMailStatus = (response) => {
    const data = parseJson(response)
    if (!data || typeof data !== 'object') {
        return {state: 'unknown', rejected: []}
    }
    const reasons = {}
    if (Array.isArray(data.rejectedErrors)) {
        data.rejectedErrors.forEach(error => {
            if (error?.recipient) {
                reasons[error.recipient] = error.response || error.message
            }
        })
    }
    const accepted = toAddresses(data.accepted)
    const rejected = toAddresses(data.rejected).map(address => ({address, reason: reasons[address]}))
    const message = data.error || data.response
    const code = data.responseCode || data.code
    const result = {rejected, message, code, messageId: data.messageId}

    if (accepted.length) {
        return {...result, state: rejected.length ? 'partial' : 'accepted'}
    }
    if (rejected.length || data.error || code) {
        return {...result, state: 'failed'}
    }
    return {...result, state: /^2\d\d/.test(message) ? 'accepted' : 'unknown'}
}

// attachments whose content is not stored can't be sent again (same check as in resolver/index.mjs)
export const getAttachments = (attachments) => {
    const list = parseJson(attachments)
    return (Array.isArray(list) ? list : []).filter(Boolean).map(attachment => ({
        filename: attachment.filename || attachment.path || attachment.cid || '',
        size: attachment.size,
        missing: !!attachment.contentOmitted ||
            (typeof attachment.content === 'string' && attachment.content.startsWith('@FILE:'))
    }))
}
