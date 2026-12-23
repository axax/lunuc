import {isUnsafeSource} from '../../api/util/mail.mjs'

/*
 Attachments of a tracked mail with a file path / url: nodemailer reads them on the server. Entries can be edited,
 so when a mail is sent again only the paths / urls it was really sent with are trusted. They are kept in the field
 trustedSources, which is not part of the type and therefore can't be written through the api.
 */
const toList = (attachments) => Array.isArray(attachments) ? attachments.filter(a => a && typeof a === 'object') : []

const pathAndHref = ({path, href}) => [path, href].filter(source => source !== undefined && source !== null)

export const getTrustedSources = (attachments) => {
    const sources = toList(attachments).filter(isUnsafeSource).flatMap(pathAndHref)
    return sources.length ? sources : undefined
}

const isTrusted = (attachment, trustedSources) => !isUnsafeSource(attachment) || (
    // a path / url inside of content or raw is never trusted
    !isUnsafeSource({content: attachment.content, raw: attachment.raw}) &&
    pathAndHref(attachment).every(source => trustedSources.includes(source)))

// content of big attachments is not stored (track.mjs), old entries may still reference the removed @FILE offloading
const isContentMissing = ({content, contentOmitted}) => contentOmitted ||
    (typeof content === 'string' && content.startsWith('@FILE:'))

// a Buffer comes back from mongo as Binary, which nodemailer can't read
const restoreContent = (attachment) => attachment.content?._bsontype === 'Binary' ?
    {...attachment, content: Buffer.from(attachment.content.value())} : attachment

export const attachmentsForResend = ({attachments, trustedSources}) => {
    const trusted = Array.isArray(trustedSources) ? trustedSources : []
    const result = {attachments: [], missing: []}
    toList(attachments).forEach(attachment => {
        if (isContentMissing(attachment) || !isTrusted(attachment, trusted)) {
            result.missing.push(attachment)
        } else {
            result.attachments.push(restoreContent(attachment))
        }
    })
    return result
}
