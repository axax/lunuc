import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {readParsedMessage, readRawMessage} from '../util/dbhelper.mjs'

// inline images (cid:) are embedded as data urls up to this total size
const MAX_INLINE_IMAGES_BYTES = 8 * 1024 * 1024

const PROJECTION = {mailAccount: 1, rawHash: 1, rawSize: 1, extraHeaders: 1, data: 1}

// messages are only readable for users who may manage other users (same as the types in the admin ui)
const loadMessage = async (db, context, _id) => {
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
    if (!ObjectId.isValid(_id)) {
        throw new Error('Invalid id')
    }
    const message = await db.collection('MailAccountMessage').findOne({_id: new ObjectId(_id)}, {projection: PROJECTION})
    if (!message) {
        throw new Error('Message not found')
    }
    return message
}

const addressText = value => value?.text || ''

const inlineImages = (html, attachments) => {
    if (!html || html.indexOf('cid:') < 0 || !Array.isArray(attachments)) {
        return html
    }
    let budget = MAX_INLINE_IMAGES_BYTES
    for (const attachment of attachments) {
        const cid = attachment?.cid
        if (!cid || !attachment.content || html.indexOf('cid:' + cid) < 0 || attachment.content.length > budget) {
            continue
        }
        budget -= attachment.content.length
        html = html.split('cid:' + cid).join(
            'data:' + (attachment.contentType || 'application/octet-stream') + ';base64,' + attachment.content.toString('base64'))
    }
    return html
}

const fileName = (name, fallback) => String(name || fallback).replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || fallback

export default db => ({
    Query: {
        mailAccountMessageView: async ({_id}, {context}) => {
            const message = await loadMessage(db, context, _id)
            let parsed
            try {
                parsed = await readParsedMessage(message)
            } catch (error) {
                // original missing: at least the stored headers
                const data = message.data || {}
                return {
                    subject: data.subject, from: addressText(data.from), to: addressText(data.to), cc: addressText(data.cc),
                    date: data.date ? new Date(data.date).toISOString() : '', messageId: data.messageId,
                    rawSize: message.rawSize, attachments: [],
                    error: 'Das Original dieser Nachricht ist nicht lesbar: ' + error.message
                }
            }
            const extraHeaders = (Array.isArray(message.extraHeaders) ? message.extraHeaders : [])
                .filter(header => header?.key)
                .map(header => `${header.key}: ${header.value}`)
            return {
                subject: parsed.subject,
                from: addressText(parsed.from),
                to: addressText(parsed.to),
                cc: addressText(parsed.cc),
                bcc: addressText(parsed.bcc),
                replyTo: addressText(parsed.replyTo),
                date: parsed.date ? new Date(parsed.date).toISOString() : '',
                messageId: parsed.messageId,
                html: parsed.html ? inlineImages(parsed.html, parsed.attachments) : null,
                text: parsed.text,
                headers: extraHeaders.concat((parsed.headerLines || []).map(header => header.line)).join('\n'),
                rawSize: message.rawSize,
                attachments: (parsed.attachments || []).map((attachment, index) => ({
                    index,
                    filename: attachment.filename,
                    contentType: attachment.contentType,
                    size: attachment.size || attachment.content?.length || 0,
                    related: !!attachment.related
                }))
            }
        },

        mailAccountMessageAttachment: async ({_id, index}, {context}) => {
            const message = await loadMessage(db, context, _id)
            const parsed = await readParsedMessage(message)
            const attachment = (parsed.attachments || [])[index]
            if (!attachment) {
                throw new Error('Attachment not found')
            }
            return {
                filename: fileName(attachment.filename, 'anhang-' + (index + 1)),
                contentType: attachment.contentType || 'application/octet-stream',
                base64: attachment.content.toString('base64')
            }
        },

        mailAccountMessageRaw: async ({_id}, {context}) => {
            const message = await loadMessage(db, context, _id)
            if (!message.rawHash) {
                throw new Error('Message has no stored original')
            }
            const raw = await readRawMessage(message)
            return {
                filename: fileName(message.data?.subject, 'nachricht').substring(0, 100).replace(/[.\s]+$/, '') + '.eml',
                contentType: 'message/rfc822',
                base64: raw.toString('base64')
            }
        }
    }
})
