import Util from '../../api/util/index.mjs'
import {getTrustedSources} from './attachments.mjs'

// content of bigger attachments is not stored in the tracking entry (keeps the collection small,
// a mongo document can't be bigger than 16 MB). Attachments with path/href or small content are
// kept as they are, so "send again" still works for them.
const MAX_ATTACHMENT_CONTENT_SIZE = 100000 // 100kb

const contentSize = (content) => {
    if (content === undefined || content === null) {
        return 0
    }
    if (typeof content === 'string') {
        return content.length
    }
    return content.length || content.byteLength || 0
}

const attachmentForTracking = (attachment) => {
    if (!attachment || typeof attachment !== 'object') {
        return attachment
    }
    const size = contentSize(attachment.content)
    if (size <= MAX_ATTACHMENT_CONTENT_SIZE) {
        return attachment
    }
    const {content, ...rest} = attachment
    return {...rest, size, contentOmitted: true}
}

export const trackMail = async ({db, context, slug, mailResponse, req, message}) => {

    const createdBy = await Util.userOrAnonymousId(db, context)

    const insertData = {
        from: message.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        attachments: Array.isArray(message.attachments) ? message.attachments.map(attachmentForTracking) : message.attachments,
        // paths / urls that may be read again by "send again" (attachments.mjs)
        trustedSources: getTrustedSources(message.attachments),
        slug,
        // an Error would be stored as {} in mongo -> keep the message so failed mails are visible
        response: mailResponse instanceof Error ? {error: mailResponse.message, code: mailResponse.code} : mailResponse,
        createdBy
    }

    await db.collection('MailTracking').insertOne(insertData)
}
