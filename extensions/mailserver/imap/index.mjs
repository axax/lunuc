import Wildduck from 'wildduck/imap-core'
import parseMimeTree from 'wildduck/imap-core/lib/indexer/parse-mime-tree'
import imapHandler from 'wildduck/imap-core/lib/handler/imap-handler'
import imapTools from 'wildduck/imap-core/lib/imap-tools'
import {
    getRootCertContext,
    getBestMatchingHostRule
} from '../../../util/hostrules.mjs'
import {
    getMailAccountByEmail,
    getFoldersForMailAccount,
    getSubscribedFoldersForMailAccount,
    getFolderForMailAccount,
    getMessageUidsForFolderId,
    getMessagesForFolder,
    getFolderForMailAccountById,
    deleteMessagesForFolderByUids, getAttachmentContentFromFileAsync,
    incrementFolderCounters,
    storeRawMessage,
    readRawMessage,
    setRawMessageFields,
    minimizeMailData,
    cleanupOrphanedRawMessages
} from '../util/dbhelper.mjs'
import {getCircularReplacer, MAIL_TLS_CIPHERS} from '../util/index.mjs'
import ApiUtil from '../../../api/util/index.mjs'
import MemoryNotifier from './MemoryNotifier.js'
import MailComposer from 'nodemailer/lib/mail-composer'
import MailserverResolver from '../gensrc/resolver.mjs'
import {simpleParser} from 'mailparser'
import {createDefaultLogger} from './logger.mjs'
import {dynamicSettings} from '../../../api/util/settings.mjs'
import GenericResolver from '../../../api/resolver/generic/genericResolver.mjs'
import Hook from '../../../util/hook.cjs'
import Util from '../../../client/util/index.mjs'
import Cache from '../../../util/cache.mjs'
import {hasTooManyInvalidLoginAttempts, addInvalidLoginAttempt, clearInvalidLoginAttempt} from '../../../api/util/loginBlocker.mjs'

// more lenient than the default (5 / 180s): mail clients open several
// connections at once and retry on their own after a password change
const IMAP_LOGIN_LOCKOUT_OPTIONS = {maxAttempts: 10, delayInSec: 180}

// open port 993 on your server
// sudo ufw allow 993


// prefix for cached mime trees, so they can be cleared selectively via Cache.clearStartWith
const MIME_TREE_CACHE_PREFIX = 'imapMimeTree_'

// clients fetch structure and body parts in separate calls, sometimes minutes apart,
// so the composed message has to stay available long enough to cover all of them
const MIME_TREE_CACHE_TTL = 60 * 60 * 1000

// large messages are usually fetched in one go and would bloat the heap
const MIME_TREE_CACHE_MAX_SIZE = 10 * 1024 * 1024

/*
 Small LRU cache for stored originals. Clients fetch structure and body parts in
 separate FETCH commands, so the same file would be read several times in a row.
 Bounded by bytes (the general Cache only limits the number of entries), large
 messages are not cached at all.
 */
const RAW_CACHE_MAX_BYTES = 64 * 1024 * 1024
const RAW_CACHE_MAX_ENTRY_SIZE = 5 * 1024 * 1024
const RAW_CACHE_TTL = 10 * 60 * 1000
const rawCache = new Map()
let rawCacheBytes = 0

const rawCacheDelete = (key) => {
    const entry = rawCache.get(key)
    if (entry) {
        rawCacheBytes -= entry.raw.length
        rawCache.delete(key)
    }
}

const rawCacheGet = (key) => {
    const entry = rawCache.get(key)
    if (!entry) {
        return null
    }
    if (entry.expires < Date.now()) {
        rawCacheDelete(key)
        return null
    }
    // move to the end: most recently used
    rawCache.delete(key)
    rawCache.set(key, entry)
    return entry.raw
}

const rawCacheSet = (key, raw) => {
    if (raw.length > RAW_CACHE_MAX_ENTRY_SIZE) {
        return
    }
    rawCacheDelete(key)
    rawCache.set(key, {raw, expires: Date.now() + RAW_CACHE_TTL})
    rawCacheBytes += raw.length
    while (rawCacheBytes > RAW_CACHE_MAX_BYTES && rawCache.size) {
        rawCacheDelete(rawCache.keys().next().value)
    }
}

const rawCacheClear = () => {
    rawCache.clear()
    rawCacheBytes = 0
}

// size of a stored original as delivered (extraHeaders are prepended), without reading the file
const getDeliveredSize = (message) => {
    if (typeof message.rawSize !== 'number') {
        return null
    }
    let size = message.rawSize
    if (Array.isArray(message.extraHeaders)) {
        for (const header of message.extraHeaders) {
            if (header && header.key) {
                size += Buffer.byteLength(`${header.key}: ${String(header.value ?? '').replace(/[\r\n]+/g, ' ')}\r\n`)
            }
        }
    }
    return size
}


/*
 getAttachmentContentFromFileAsync may return a BSON Binary (mongodb driver), a Buffer,
 a string or a serialized buffer object. MailComposer only accepts strings, Buffers
 or streams, everything else fails with "chunk argument must be of type string or
 an instance of Buffer" as soon as nodemailer writes it to the stream.
 */
function normalizeAttachmentContent(content) {
    if (content === null || content === undefined) {
        return content
    }
    if (typeof content === 'string' || Buffer.isBuffer(content)) {
        return content
    }
    // BSON Binary exposes the raw bytes via value(true)
    if (typeof content.value === 'function') {
        return Buffer.from(content.value(true))
    }
    // BSON Binary of older drivers and similar wrappers keep the bytes in .buffer
    if (content.buffer) {
        return Buffer.from(content.buffer)
    }
    // serialized buffer: {type:'Buffer', data:[...]}
    if (content.type === 'Buffer' && Array.isArray(content.data)) {
        return Buffer.from(content.data)
    }
    if (content instanceof ArrayBuffer || ArrayBuffer.isView(content)) {
        return Buffer.from(content)
    }
    return content
}

// search terms that can be answered from the stored fields alone,
// without composing the message and building a mime tree.
// uid and modseq are deliberately excluded: their values can be imap
// sequence sets (1:*, 100:200, 4,7,9:12) and are left to matchSearchQuery
const LOCAL_SEARCH_KEYS = new Set([
    'all', 'uid',
    'seen', 'unseen', 'answered', 'unanswered', 'flagged', 'unflagged',
    'deleted', 'undeleted', 'draft', 'undraft', 'recent', 'new', 'old',
    'subject', 'from', 'to', 'cc', 'bcc', 'header',
    'since', 'before', 'senton', 'on', 'sentsince', 'sentbefore',
    'larger', 'smaller',
    'or', 'not'
])

// header names that are stored as dedicated fields by simpleParser
const HEADER_FIELD_MAP = {
    'message-id': 'messageId',
    'in-reply-to': 'inReplyTo',
    'references': 'references',
    'subject': 'subject',
    'date': 'date'
}

// headers that are kept in the minimal data of messages with a stored original
const isStoredHeader = name => {
    const lower = (name || '').toLowerCase()
    return !!HEADER_FIELD_MAP[lower] || ['from', 'to', 'cc', 'bcc', 'reply-to', 'sender'].includes(lower)
}

/*
 true if the query searches a header that messages with a stored original
 do not keep in the db (e.g. HEADER X-Uniform-Type-Identifier). Those messages
 are then matched against the original instead of the db fields.
 */
function queryNeedsRawHeaders(query) {
    return (Array.isArray(query) ? query : []).some(term => {
        const key = (term.key || '').toLowerCase()
        if (key === 'header') {
            return !isStoredHeader(term.header)
        }
        if (key === 'or' || key === 'not') {
            const nested = Array.isArray(term.value) ? term.value : []
            return nested.some(sub => queryNeedsRawHeaders(Array.isArray(sub) ? sub : [sub]))
        }
        return false
    })
}

// true if the query compares sizes (LARGER / SMALLER) anywhere, also nested in OR / NOT
function queryUsesSize(query) {
    return (Array.isArray(query) ? query : []).some(term => {
        const key = (term.key || '').toLowerCase()
        if (key === 'larger' || key === 'smaller') {
            return true
        }
        if (key === 'or' || key === 'not') {
            const nested = Array.isArray(term.value) ? term.value : []
            return nested.some(sub => queryUsesSize(Array.isArray(sub) ? sub : [sub]))
        }
        return false
    })
}

function canMatchLocally(query) {
    if (!Array.isArray(query)) {
        return false
    }
    return query.every(term => {
        const key = (term.key || '').toLowerCase()
        if (!LOCAL_SEARCH_KEYS.has(key)) {
            return false
        }
        if (key === 'or' || key === 'not') {
            const nested = Array.isArray(term.value) ? term.value : []
            return nested.every(sub => canMatchLocally(Array.isArray(sub) ? sub : [sub]))
        }
        if (key === 'uid') {
            // imap-core resolves sequence sets into a flat array before they get here.
            // anything else is left to matchSearchQuery
            return Array.isArray(term.value)
        }
        return true
    })
}

// address fields are stored as {text, value:[...]}, plain fields as strings
// Fields read by matchLocally/getHeaderText for 'header' terms. Identical to
// the fixed header projection used before, so header searches see exactly the
// same data as before.
const HEADER_SEARCH_FIELDS = [
    'data.subject', 'data.from', 'data.to', 'data.cc', 'data.bcc',
    'data.messageId', 'data.inReplyTo', 'data.references',
    'data.date', 'data.headers'
]
const DATE_SEARCH_KEYS = new Set(['since', 'sentsince', 'before', 'sentbefore', 'on', 'senton'])

/*
 Projection for local matching, derived from the query: only the fields that
 matchLocally actually reads for these terms. A pure flag / uid search (the
 common periodic client sync, e.g. UNSEEN / UNDELETED / UID x:*) then loads
 just uid, flags and modseq instead of subject, addresses and all headers of
 every message in the folder. _id is always included by MongoDB (needed for
 the date fallback in getIdate). The match result is identical: every field a
 term reads is projected, fields no term reads are never looked at.
 */
function localSearchProjection(query) {
    const project = {uid: 1, flags: 1, modseq: 1}
    const walk = (terms) => {
        for (const term of terms) {
            const key = (term.key || '').toLowerCase()
            if (key === 'subject') {
                project['data.subject'] = 1
            } else if (key === 'from' || key === 'to' || key === 'cc' || key === 'bcc') {
                project['data.' + key] = 1
            } else if (key === 'header') {
                for (const f of HEADER_SEARCH_FIELDS) project[f] = 1
            } else if (DATE_SEARCH_KEYS.has(key)) {
                project['data.date'] = 1
            } else if (key === 'or' || key === 'not') {
                const nested = Array.isArray(term.value) ? term.value : []
                for (const sub of nested) walk(Array.isArray(sub) ? sub : [sub])
            }
        }
    }
    walk(Array.isArray(query) ? query : [])
    return project
}

const FLAG_SEARCH_TERMS = {
    seen: ['\\Seen', true], unseen: ['\\Seen', false],
    answered: ['\\Answered', true], unanswered: ['\\Answered', false],
    flagged: ['\\Flagged', true], unflagged: ['\\Flagged', false],
    deleted: ['\\Deleted', true], undeleted: ['\\Deleted', false],
    draft: ['\\Draft', true], undraft: ['\\Draft', false]
}

/*
 Mongo pre-filter for local matching: conditions that EVERY hit must fulfil,
 taken from the top-level (AND-ed) flag and uid terms. MongoDB then only
 returns candidates instead of the whole folder; matchLocally still checks
 every candidate, so the result is identical. OR/NOT, dates and text terms
 are not translated (they stay local-only). flags is always a string array
 (schema [String]), so {flags: x} / {flags: {$ne: x}} behave exactly like
 flags.includes(x) / !flags.includes(x) in matchLocally (missing -> []).
 */
function localSearchPrefilter(query) {
    const conditions = []
    for (const term of (Array.isArray(query) ? query : [])) {
        const key = (term.key || '').toLowerCase()
        const flag = FLAG_SEARCH_TERMS[key]
        if (flag) {
            conditions.push(flag[1] ? {flags: flag[0]} : {flags: {$ne: flag[0]}})
        } else if (key === 'uid' && Array.isArray(term.value)) {
            conditions.push({uid: {$in: term.value}})
        }
    }
    return conditions
}

function fieldToText(value) {
    if (!value) {
        return ''
    }
    if (typeof value === 'string') {
        return value
    }
    if (value.text) {
        return value.text
    }
    if (Array.isArray(value)) {
        return value.join(' ')
    }
    return ''
}

function getHeaderText(data, name) {
    if (!data) {
        return ''
    }
    const lower = (name || '').toLowerCase()
    const mapped = HEADER_FIELD_MAP[lower]
    if (mapped && data[mapped]) {
        return fieldToText(data[mapped])
    }
    if (['from', 'to', 'cc', 'bcc', 'reply-to', 'sender'].includes(lower)) {
        const key = lower === 'reply-to' ? 'replyTo' : lower
        return fieldToText(data[key])
    }
    if (data.headers) {
        // stored headers may be a plain object or a Map
        if (typeof data.headers.get === 'function') {
            return fieldToText(data.headers.get(lower))
        }
        return fieldToText(data.headers[lower] || data.headers[name])
    }
    return ''
}

function contains(haystack, needle) {
    if (needle === undefined || needle === null || needle === '') {
        return true
    }
    return String(haystack || '').toLowerCase().indexOf(String(needle).toLowerCase()) >= 0
}

/*
 matches a message against a search query using the stored fields only.
 getIdate is a lazy getter: flag and header searches never need the date,
 so it is not built for every message of the folder up front.
 */
function matchLocally(message, query, getIdate) {
    const flags = message.flags || []
    const data = message.data || {}

    return query.every(term => {
        const key = (term.key || '').toLowerCase()
        const value = term.value

        switch (key) {
            case 'all':
                return true
            case 'uid':
                return value.includes(message.uid)

            case 'seen':      return flags.includes('\\Seen')
            case 'unseen':    return !flags.includes('\\Seen')
            case 'answered':  return flags.includes('\\Answered')
            case 'unanswered':return !flags.includes('\\Answered')
            case 'flagged':   return flags.includes('\\Flagged')
            case 'unflagged': return !flags.includes('\\Flagged')
            case 'deleted':   return flags.includes('\\Deleted')
            case 'undeleted': return !flags.includes('\\Deleted')
            case 'draft':     return flags.includes('\\Draft')
            case 'undraft':   return !flags.includes('\\Draft')
            case 'recent':    return false
            case 'new':       return false
            case 'old':       return true

            case 'subject':   return contains(data.subject, value)
            case 'from':      return contains(fieldToText(data.from), value)
            case 'to':        return contains(fieldToText(data.to), value)
            case 'cc':        return contains(fieldToText(data.cc), value)
            case 'bcc':       return contains(fieldToText(data.bcc), value)
            case 'header':    return contains(getHeaderText(data, term.header), value)

            case 'since':
            case 'sentsince':
                return getIdate() >= new Date(value)
            case 'before':
            case 'sentbefore':
                return getIdate() < new Date(value)
            case 'on':
            case 'senton': {
                const d = new Date(value)
                return getIdate().toDateString() === d.toDateString()
            }

            // only reached for messages with a stored original (rawSize), see onSearch
            case 'larger': {
                const size = getDeliveredSize(message)
                return size !== null && size > Number(value)
            }
            case 'smaller': {
                const size = getDeliveredSize(message)
                return size !== null && size < Number(value)
            }

            case 'or': {
                const branches = Array.isArray(value) ? value : []
                return branches.some(sub =>
                    matchLocally(message, Array.isArray(sub) ? sub : [sub], getIdate))
            }
            case 'not': {
                const branches = Array.isArray(value) ? value : []
                return !branches.some(sub =>
                    matchLocally(message, Array.isArray(sub) ? sub : [sub], getIdate))
            }

            default:
                return false
        }
    })
}

/*
 reads the file based attachment contents of a message without blocking the
 event loop (one after the other to keep the memory peak low). The result is
 handed to buildMessageData, which then does not have to read synchronously.
 */
async function loadAttachmentContents(db, message) {
    if (!Array.isArray(message.data?.attachments)) {
        return undefined
    }
    const contents = []
    for (const att of message.data.attachments) {
        contents.push(await getAttachmentContentFromFileAsync(att, {db, message}))
    }
    return contents
}

// loadedContents: result of loadAttachmentContents (same order as
// message.data.attachments) - attachments are never read here
function buildMessageData(db, message, loadedContents) {
    const messageData = {
        from: message.data.from?.text,
        sender: message.data.sender?.text,
        to: message.data.to?.text,
        replyTo: message.data.replyTo?.text,
        inReplyTo: message.data.inReplyTo,
        references: message.data.references,
        messageId: message.data.messageId,
        cc: message.data.cc?.text,
        bcc: message.data.bcc?.text,
        subject: message.data.subject,
        text: message.data.text,
        html: message.data.html,
        date: new Date(message.data.date || Util.dateFromObjectId(message._id.toString(), new Date())).toUTCString(),
        attachments: Array.isArray(message.data.attachments) ? message.data.attachments.map((att, attIndex) => {
            const attachmentContent = normalizeAttachmentContent(loadedContents[attIndex])
            return {
                filename: att.filename,
                content: attachmentContent,
                contentType: att.contentType,
                cid: att.cid,
                // encoding describes how a given content string is encoded,
                // a Buffer already holds the decoded bytes
                encoding: Buffer.isBuffer(attachmentContent)
                    ? undefined
                    : (att.encoding !== 'quoted-printable' ? att.encoding : undefined),
                contentDisposition: att.contentDisposition,
            }
        }) : [],
    }

    if (message.data.headers) {
        ['x-spam-reason', 'x-spam-score'].forEach(headerKey => {
            if (message.data.headers[headerKey]) {
                if (!messageData.headers) {
                    messageData.headers = {}
                }
                messageData.headers[headerKey.toLowerCase()] = message.data.headers[headerKey]
            }
        })
    }

    if (messageData.date === 'Invalid Date') {
        messageData.date = new Date().toUTCString()
    }

    return messageData
}

/*
 composes the raw message and caches it, so fetch and search always operate on the
 identical byte stream and the same mime boundaries.
 the cache key must not contain modseq: the mime boundaries generated by MailComposer
 are random, and a flag change (e.g. \Seen on open) between the BODYSTRUCTURE fetch and
 the following BODY[..] fetch would otherwise hand the client two different messages.
 messageData is only returned when the message was actually composed, on a cache hit
 it is null.
 */
function composeMessage(db, message, logger, sessionId) {
    // messages with a stored original are delivered byte by byte as received
    if (message.rawHash && message.mailAccount) {
        const cacheKey = `${message._id}:${message.rawHash}`
        const cached = rawCacheGet(cacheKey)
        if (cached) {
            return Promise.resolve({raw: cached, messageData: null})
        }
        return readRawMessage(message)
            .then(raw => {
                rawCacheSet(cacheKey, raw)
                return {raw, messageData: null}
            })
            .catch(err => {
                // file missing or unreadable: fall back to the parsed data
                if (logger) {
                    logger.error('[%s] could not read raw message %s (uid %s): %s', sessionId, message.rawHash, message.uid, err.message)
                }
                return composeMessageFromData(db, message, logger, sessionId)
            })
    }
    return composeMessageFromData(db, message, logger, sessionId)
}

// builds the message from the parsed data (messages stored before originals were kept)
function composeMessageFromData(db, message, logger, sessionId) {
    return new Promise((resolve, reject) => {
        const cacheKey = `${MIME_TREE_CACHE_PREFIX}${message._id}`
        const cached = Cache.get(cacheKey)
        if (cached) {
            return resolve({raw: cached, messageData: null})
        }

        // attachment files are read asynchronously first, then the message
        // data is built exactly as before
        loadAttachmentContents(db, message).then(loadedContents => {

        let messageData
        try {
            messageData = buildMessageData(db, message, loadedContents)
        } catch (err) {
            return reject(err)
        }

        const composerInput = {
            ...messageData,
            // shallow clone instead of a JSON roundtrip, so attachment buffers
            // are not serialized into {type:'Buffer',data:[...]} objects
            attachments: messageData.attachments.map(att => ({...att}))
        }

        try {
            new MailComposer(composerInput).compile().build((err, builtMailMessage) => {
                if (err) {
                    return reject(err)
                }
                if (builtMailMessage.length <= MIME_TREE_CACHE_MAX_SIZE) {
                    Cache.set(cacheKey, builtMailMessage, MIME_TREE_CACHE_TTL)
                } else if (logger) {
                    logger.debug('[%s] message with uid "%s" too large to cache (%s bytes)', sessionId, message.uid, builtMailMessage.length)
                }
                resolve({raw: builtMailMessage, messageData})
            })
        } catch (err) {
            reject(err)
        }

        }).catch(reject)
    })
}

const mongoDbMatchProjectFromIMapData = (options) => {
    let match = {}, project
    if (options.changedSince) {
        match.modseq = {$gt: options.changedSince}
    }
    if (options.messages) {
        match.uid = {$in: options.messages}
    }
    if ( options.query ) {
        // [{"query":"FLAGS","item":"flags","original":{"type":"ATOM","value":"FLAGS"}},{"query":"UID","item":"uid","original":{"type":"ATOM","value":"UID"}},{"query":"MODSEQ","item":"modseq","original":{"type":"ATOM","value":"MODSEQ"}}]
        // [{"query":"UID","item":"uid","original":{"type":"ATOM","value":"UID"}},{"query":"RFC822.SIZE","item":"rfc822.size","original":{"type":"ATOM","value":"RFC822.SIZE"}},{"query":"BODYSTRUCTURE","item":"bodystructure","original":{"type":"ATOM","value":"BODYSTRUCTURE"}}]
        project = {_id: 1}
        options.query.forEach(q => {
            project[q.item] = 1
        })
        // every item except uid, flags and modseq is built from the message itself
        // (envelope, internaldate, rfc822.* included - without data they came back empty)
        if(options.query.some(q => !['uid', 'flags', 'modseq'].includes(q.item))){
            project.data = 1
            // needed to read the stored original
            project.mailAccount = 1
            project.rawHash = 1
            project.rawSize = 1
            project.extraHeaders = 1
            // uid and flags are needed for the fetch response and the markAsSeen handling
            project.uid = 1
            project.flags = 1
            project.modseq = 1
        }
    }
    return {match, project}
}
// set in startListening, used by notifyNewMessage (e.g. for mails received via smtp)
let imapNotifier = null
let imapDb = null

/*
 Tells open imap sessions (IDLE) about a message that was added outside of imap,
 e.g. delivered via smtp. Without it clients only see new mail on their next sync.
 */
export const notifyNewMessage = async (mailAccountId, folder, uid) => {
    if (!imapNotifier || !folder || uid === undefined || uid === null) {
        return
    }
    const message = await imapDb.collection('MailAccountMessage').findOne(
        {mailAccountFolder: folder._id, uid},
        {projection: {modseq: 1}}
    )
    imapNotifier.addEntries(null, folder, {command: 'EXISTS', uid, modseq: message?.modseq}, () => {
        imapNotifier.fire(mailAccountId.toString(), null)
    })
}

const startListening = async (db, context) => {

    const settings = {}
    let server

    await dynamicSettings({db, context, settings, key:'IMAPServerSettings'})


    // Setup server
    server = server = new Wildduck.IMAPServer({
        secure:true,
        ciphers: MAIL_TLS_CIPHERS, // ECDSA first, see MAIL_TLS_CIPHERS
        name: 'Lunuc IMAP Server',
        version: '1.0.0',
        vendor: 'lunuc.com',
        host: '0.0.0.0',
        port: 993,
        logger:createDefaultLogger(settings),
        markAsSeen:true,
        ignoreSTARTTLS:true,
        /*secured: false,
        disableSTARTTLS: true,
        ignoreSTARTTLS: true,
        useProxy: false,*/
        ignoredHosts: [],
        maxMessage: 25 * 1024 * 1024,
        enableCompression: !!settings.enableCompression,
        SNICallback: (domain, cb) => {

            const {hostrule, host} = getBestMatchingHostRule(domain)

            if(hostrule && hostrule.certContext){
                console.log(`[imap] server certContext for ${host}`)

                cb(null, hostrule.certContext)
            }else{
                cb(null,getRootCertContext())
            }

        }
    })

    const logger = {
        info: (...args) => {server.logger.info(null,...args)},
        debug: (...args) => {server.logger.debug(null,...args)},
        error: (...args) => {server.logger.error(null,...args)}
    }

    // writes an error to the Log entity, shared by onFetch and onSearch
    const logImapError = (message, meta) => {
        GenericResolver.createEntity(db, {context: context}, 'Log', {
            location: 'mailserver',
            type: 'imapError',
            message: message,
            meta
        })
    }

    /*
     reserves modseq values in the db for notifier entries that do not change a
     message document themselves (EXPUNGE, \\Seen on fetch). The notifier compares
     journal modseqs with the db modifyIndex the session got on SELECT, so both
     have to come from the same counter.
     */
    const assignModseqs = async (folderId, entries) => {
        const pending = entries.filter(entry => typeof entry.modseq !== 'number')
        if (pending.length) {
            const counters = await incrementFolderCounters(db, folderId, {modifyIndex: pending.length})
            let modseq = counters.modifyIndex - pending.length
            pending.forEach(entry => {
                entry.modseq = ++modseq
            })
        }
        return entries
    }

    // modseq the create hook assigned to a message
    const getMessageModseq = async (folderId, uid) => {
        const message = await db.collection('MailAccountMessage').findOne(
            {mailAccountFolder: folderId, uid},
            {projection: {modseq: 1}}
        )
        return message?.modseq
    }

    server.notifier = new MemoryNotifier({
        logger
    })
    imapNotifier = server.notifier
    imapDb = db

    // used when a message is deleted (is its original still referenced?) and by the cleanup
    db.collection('MailAccountMessage').createIndex({mailAccount: 1, rawHash: 1}, {sparse: true})
        .catch(err => console.error('IMAP: could not create rawHash index', err.message))

    // once a day: delete original files that no message references anymore
    // (e.g. a crash between storing the file and creating the message)
    const cleanupTimer = setInterval(() => {
        cleanupOrphanedRawMessages(db)
            .then(deleted => deleted && console.log(`IMAP: deleted ${deleted} orphaned raw messages`))
            .catch(err => console.error('IMAP: raw message cleanup failed', err.message))
    }, 24 * 60 * 60 * 1000)
    cleanupTimer.unref()

    server.on('error', err => {
        console.error('SERVER ERR\n%s', err.stack); // eslint-disable-line no-console
    });

    server.onAuth = async function (login, session, callback) {

        logger.debug('IMAP onAuth %s', login.username)

        // failed logins are limited per ip (same blocker as ftp) - every check
        // of an existing account costs a bcrypt run
        const loginBlockKey = (session?.remoteAddress || '') + ':imap'
        if (hasTooManyInvalidLoginAttempts(loginBlockKey, IMAP_LOGIN_LOCKOUT_OPTIONS)) {
            console.warn(`[AUDIT] imap login blocked (too many failed attempts) - ip=${session?.remoteAddress} username=${login.username} - ${new Date().toISOString()}`)
            return callback(new Error(`Mail account ${login.username} doesen't exist or invalid credentials`))
        }

        const mailAccount = await getMailAccountByEmail(db, login.username)

        if (!mailAccount || !await ApiUtil.compareWithHashedPasswordAsync(login.password, mailAccount.password)) {
            addInvalidLoginAttempt(loginBlockKey)
            return callback(new Error(`Mail account ${login.username} doesen't exist or invalid credentials`))
        }
        clearInvalidLoginAttempt(loginBlockKey)

        callback(null, {
            user: {
                id: mailAccount._id,
                username: login.username
            }
        })
    }

    // LIST "" "*"
    // Returns all folders, query is informational
    // folders is either an Array or a Map
    server.onList = async function (query, session, callback) {
        logger.debug('[%s] LIST for "%s"', session.id, query);

        const mailAccountFolders = await getFoldersForMailAccount(db, session.user.id)

        callback(null, mailAccountFolders)
    };

    // LSUB "" "*"
    // Returns all subscribed folders, query is informational
    // folders is either an Array or a Map
    server.onLsub = async function (query, session, callback) {
        logger.debug('[%s] LSUB for "%s"', session.id, query);

        const subscribedFolders = await getSubscribedFoldersForMailAccount(db, session.user.id)

        callback(null, subscribedFolders);
    };

    // SUBSCRIBE "path/to/mailbox"
    server.onSubscribe = function (mailbox, session, callback) {
        logger.debug('[%s] SUBSCRIBE to "%s"', session.id, mailbox)
        /*  if (!folders.has(mailbox)) {
              return callback(null, 'NONEXISTENT');
          }

          subscriptions.add(folders.get(mailbox));*/
        callback(null, true);
    };

    // UNSUBSCRIBE "path/to/mailbox"
    server.onUnsubscribe = function (mailbox, session, callback) {
        logger.debug('[%s] UNSUBSCRIBE from "%s"', session.id, mailbox);

        /*if (!folders.has(mailbox)) {
            return callback(null, 'NONEXISTENT');
        }

        subscriptions.delete(folders.get(mailbox));*/
        callback(null, true);
    };

    // CREATE "path/to/mailbox"
    server.onCreate = async function (mailbox, session, callback) {
        logger.debug('[%s] CREATE "%s"', session.id, mailbox)

        const existingFolder = await getFolderForMailAccount(db, session.user.id, mailbox)

        if (existingFolder) {
            return callback(null, 'ALREADYEXISTS')
        }

        try {
            await MailserverResolver(db).Mutation.createMailAccountFolder({
                mailAccount: session.user.id,
                path: mailbox,
                symbol: mailbox.split('/').pop(), // letztes Segment als Name
            }, { context }, { skipCheck: true })

            callback(null, true)
        } catch (err) {
            logger.error('CREATE folder failed: %s', err.message)
            callback(new Error('CREATE failed'))
        }
    }

    // RENAME "path/to/mailbox" "new/path"
    // NB! RENAME affects child and hierarchy mailboxes as well, this example does not do this
    server.onRename = async function (mailbox, newname, session, callback) {
        logger.debug('[%s] RENAME "%s" to "%s"', session.id, mailbox, newname)

        const folder = await getFolderForMailAccount(db, session.user.id, mailbox)

        if (!folder) {
            return callback(null, 'NONEXISTENT')
        }

        const existingFolder = await getFolderForMailAccount(db, session.user.id, newname)
        if (existingFolder) {
            return callback(null, 'ALREADYEXISTS')
        }

        try {
            // Unterordner ebenfalls umbenennen (z.B. "Archiv/2023" → "Old/2023")
            const allFolders = await getFoldersForMailAccount(db, session.user.id)

            const childFolders = allFolders.values().filter(f =>
                f.path !== mailbox && f.path.startsWith(mailbox + '/')
            )

            for (const child of childFolders) {
                const newChildPath = newname + child.path.slice(mailbox.length)
                await MailserverResolver(db).Mutation.updateMailAccountFolder(
                    {
                        _id: child._id,
                        path: newChildPath,
                        name: newChildPath.split('/').pop()
                    },
                    { context },
                    { skipCheck: true }
                )
            }

            // Ordner selbst umbenennen
            await MailserverResolver(db).Mutation.updateMailAccountFolder(
                {
                    _id: folder._id,
                    path: newname,
                    name: newname.split('/').pop()
                },
                { context },
                { skipCheck: true }
            )

            callback(null, true)
        } catch (err) {
            logger.error('RENAME folder failed: %s', err.message)
            callback(new Error('RENAME failed'))
        }
    }

    // DELETE "path/to/mailbox"
    server.onDelete = async function (mailbox, session, callback) {
        logger.debug('[%s] DELETE "%s"', session.id, mailbox)

        const folder = await getFolderForMailAccount(db, session.user.id, mailbox)

        if (!folder) {
            return callback(null, 'NONEXISTENT')
        }

        // Optional: SPECIAL-USE Ordner schützen (Inbox, Sent, etc.)
        if (folder.specialUse || folder.path==='INBOX') {
            return callback(null, 'CANNOT')
        }

        try {
            // 1. Alle Nachrichten im Ordner löschen
            await deleteMessagesForFolderByUids(
                db,
                folder
            )

            // 2. Den Ordner selbst löschen
            await MailserverResolver(db).Mutation.deleteMailAccountFolder(
                { _id: folder._id },
                { context },
                { skipCheck: true }
            )

            callback(null, true)
        } catch (err) {
            logger.error('DELETE folder failed: %s', err.message)
            callback(new Error('DELETE failed'))
        }
    }

    // SELECT/EXAMINE
    server.onOpen = async function (mailbox, session, callback) {
        logger.debug('[%s] Opening "%s"', session.id, mailbox);

        const folder = await getFolderForMailAccount(db, session.user.id, mailbox)

        if (!folder) {
            return callback(null, 'NONEXISTENT');
        }

        // sequence numbers are positions in this list, so it has to be ascending.
        // distinct() does not guarantee any order
        folder.uidList = (await getMessageUidsForFolderId(db,folder._id)).sort((a, b) => a - b)

        return callback(null, folder)
    }

    // STATUS (X Y X)
    server.onStatus = async function (folderId, session, callback) {
        logger.debug('[%s] Requested status for "%s"', session.id, folderId)

        const folder = await getFolderForMailAccount(db, session.user.id, folderId)

        if (!folder) {
            return callback(null, 'NONEXISTENT')
        }

        return callback(null, {
            messages: await db.collection('MailAccountMessage').count( {mailAccountFolder: folder._id} ),
            uidNext: folder.uidNext,
            uidValidity: folder.uidValidity,
            highestModseq: folder.modifyIndex,
            unseen: await db.collection('MailAccountMessage').count( {mailAccountFolder: folder._id, flags: {$nin:['\\Seen']}} )
        })
    };

    // APPEND mailbox (flags) date message
    server.onAppend = async function (mailbox, flags, date, raw, session, callback) {
        logger.debug('[%s] Appending message to "%s"', session.id, mailbox);

        const folder = await getFolderForMailAccount(db, session.user.id, mailbox)

        if (!folder) {
            return callback(null, 'TRYCREATE')
        }


        let data
        try {
            data = await simpleParser(raw, {})
        } catch (err) {
            console.error("IMAP parser error:", err)
            return callback(null, 'TRYCREATE')
        }

        // keep the original, so clients get back exactly what they stored (all headers,
        // e.g. the ones mail clients use to recognize their drafts)
        let rawInfo = null
        try {
            rawInfo = await storeRawMessage(session.user.id, raw)
        } catch (err) {
            logger.error('[%s] could not store raw message: %s', session.id, err.message)
        }

        const insertResult = await MailserverResolver(db).Mutation.createMailAccountMessage({
            mailAccount: session.user.id,
            mailAccountFolder: folder._id,
            flags: flags ? flags.filter(f=>!!f): [],
            // with a stored original only the minimum is kept in the db
            data: rawInfo ? minimizeMailData(data) : data
        }, {context}, {skipCheck: true, publish: false})

        if (rawInfo) {
            await setRawMessageFields(db, folder._id, insertResult.uid, rawInfo)
        }

        this.notifier.addEntries(
            session,
            folder,
            {
                command: 'EXISTS',
                uid: insertResult.uid,
                // the modseq the create hook assigned, so the entry is ordered
                // correctly against the modifyIndex the sessions got on SELECT
                modseq: await getMessageModseq(folder._id, insertResult.uid)
            },
            () => {
                this.notifier.fire(session.user.id, null)

                return callback(null, true, {
                    uidValidity: folder.uidValidity,
                    uid: insertResult.uid
                })
            }
        )
    }

    // STORE / UID STORE, updates flags for selected UIDs.
    // All changes go to the db in one bulkWrite with modseqs reserved in one step,
    // instead of one update (with hook and folder lookups) per message
    server.onStore = async function (folderId, update, session, callback) {
        logger.debug('[%s] Updating messages in "%s"', session.id, folderId)

        const folder = await getFolderForMailAccountById(db, session.user.id, folderId)

        if (!folder) {
            return callback(null, 'NONEXISTENT')
        }

        const messages = await getMessagesForFolder(db, folder._id, {uid: {$in: update.messages}}, {uid: 1, flags: 1, modseq: 1, _id: 1})

        const condstoreEnabled = !!session.selected.condstoreEnabled
        const values = (Array.isArray(update.value) ? update.value : []).filter(flag => !!flag)

        const modified = []
        const changed = []

        for (const message of messages) {
            const flags = (message.flags || []).filter(flag => !!flag)

            if (update.unchangedSince && message.modseq > update.unchangedSince) {
                modified.push(message.uid)
                continue
            }

            let newFlags
            switch (update.action) {
                case 'set':
                    newFlags = [...new Set(values)]
                    break
                case 'add':
                    newFlags = flags.concat(values.filter((flag, index) => !flags.includes(flag) && values.indexOf(flag) === index))
                    break
                case 'remove':
                    newFlags = flags.filter(flag => !values.includes(flag))
                    break
                default:
                    newFlags = flags
            }

            // notify only if something changed
            if (newFlags.length !== flags.length || newFlags.some(flag => !flags.includes(flag))) {
                message.flags = newFlags
                changed.push(message)
            }
        }

        if (!changed.length) {
            return callback(null, true, modified)
        }

        try {
            // one atomic step for all modseqs of this command
            const counters = await incrementFolderCounters(db, folder._id, {modifyIndex: changed.length})
            let modseq = counters.modifyIndex - changed.length
            for (const message of changed) {
                message.modseq = ++modseq
            }

            await db.collection('MailAccountMessage').bulkWrite(changed.map(message => ({
                updateOne: {
                    filter: {_id: message._id},
                    update: {$set: {flags: message.flags, modseq: message.modseq}}
                }
            })), {ordered: false})
        } catch (err) {
            console.warn('IMAP onStore', err)
            return callback(null, 'ERROR')
        }

        const entries = []
        for (const message of changed) {
            // only show response if not silent or modseq is required
            if (!update.silent || condstoreEnabled) {
                session.writeStream.write(
                    session.formatResponse('FETCH', message.uid, {
                        uid: update.isUid ? message.uid : false,
                        flags: update.silent ? false : message.flags,
                        modseq: condstoreEnabled ? message.modseq : false
                    })
                )
            }
            entries.push({
                command: 'FETCH',
                ignore: session.id,
                uid: message.uid,
                flags: message.flags,
                modseq: message.modseq
            })
        }

        this.notifier.addEntries(session, folder, entries, () => {
            this.notifier.fire(session.user.id, null)
            return callback(null, true, modified)
        })
    }

    // EXPUNGE deletes all messages in selected mailbox marked with \Delete
    server.onExpunge = async function (folderId, update, session, callback) {
        logger.debug('[%s] Deleting messages from "%s"', session.id, folderId)

        const folder = await getFolderForMailAccountById(db, session.user.id, folderId)

        if (!folder) {
            return callback(null, 'NONEXISTENT')
        }

        let messagesUidsToDelete
        if(update.isUid) {
            // UID EXPUNGE (RFC 4315) only removes messages of the set that are flagged \\Deleted
            messagesUidsToDelete = update.messages && update.messages.length
                ? await getMessageUidsForFolderId(db, folder._id, {uid: {$in: update.messages}, flags: '\\Deleted'})
                : []
        }else{
            messagesUidsToDelete = await getMessageUidsForFolderId(db, folder._id, {flags: {$in:['\\Deleted']}})
        }

        const entries = []
        for (const messageUidToDelete of messagesUidsToDelete) {
            entries.push({
                command: 'EXPUNGE',
                ignore: session.id,
                uid: messageUidToDelete
            })
            if (!update.silent) {
                // formatResponse returns false for uids the session does not know
                const output = session.formatResponse('EXPUNGE', messageUidToDelete)
                if (output) {
                    session.writeStream.write(output)
                }
            }
        }

        await deleteMessagesForFolderByUids(db, folder, messagesUidsToDelete)
        await assignModseqs(folder._id, entries)

        this.notifier.addEntries(session,folder, entries, () => {
            this.notifier.fire(session.user.id, null)
            return callback(null, true)
        })
    }

    // COPY / UID COPY sequence mailbox
    server.onCopy = async function (connection, folderId, update, session, callback) {
        logger.debug('[%s] Copying messages from "%s" to "%s"', session.id, folderId, update.destination);

        const sourceFolder = await getFolderForMailAccountById(db, session.user.id, folderId)

        if (!sourceFolder) {
            return callback(null, 'NONEXISTENT')
        }

        const destinationFolder = await getFolderForMailAccount(db, session.user.id, update.destination)
        if (!destinationFolder) {
            return callback(null, 'TRYCREATE')
        }

        const sourceMessages = await getMessagesForFolder(db,sourceFolder._id,{uid: { $in: update.messages }})

        let sourceUid = sourceMessages.map(f=>f.uid)
        let destinationUid = []
        let entries = []


        for (const sourceMessage of sourceMessages) {


            const destinationMessage = JSON.parse(JSON.stringify(sourceMessage))

            // messages with an original have no attachment content in the db
            if(!sourceMessage.rawHash && destinationMessage?.data?.attachments?.length) {

                for(const attachment of destinationMessage.data.attachments) {
                    attachment.content = await getAttachmentContentFromFileAsync(attachment, {db, message: destinationMessage})
                }
            }


            destinationMessage.mailAccountFolder = destinationFolder._id
            delete destinationMessage.uid
            delete destinationMessage.modseq
            //delete desitnationMessage.flags
            delete destinationMessage._id
            if(destinationMessage.flags){
                destinationMessage.flags = destinationMessage.flags.filter(f=>!!f)
            }


            const insertResult = await MailserverResolver(db).Mutation.createMailAccountMessage(destinationMessage, {context}, {skipCheck:true})

            destinationMessage.uid = insertResult.uid
            destinationUid.push(destinationMessage.uid)

            // the copy references the same original file (same account, same folder on disk)
            if (sourceMessage.rawHash) {
                await setRawMessageFields(db, destinationFolder._id, insertResult.uid, {
                    rawHash: sourceMessage.rawHash,
                    rawSize: sourceMessage.rawSize,
                    extraHeaders: sourceMessage.extraHeaders || []
                })
            }

            // do not write directly to stream, use notifications as the currently selected mailbox might not be the one that receives the message
            entries.push({
                command: 'EXISTS',
                uid: destinationMessage.uid,
                modseq: await getMessageModseq(destinationFolder._id, destinationMessage.uid)
            })
        }

        this.notifier.addEntries(session,destinationFolder, entries, () => {
            this.notifier.fire(session.user.id, null)

            return callback(null, true, {
                uidValidity: destinationFolder.uidValidity,
                sourceUid,
                destinationUid
            })
        })
    }

    // MOVE / UID MOVE (RFC 6851). Advertised by imap-core, so clients use it
    // e.g. for deleting into Trash. Messages keep their document, only folder,
    // uid and modseq change.
    server.onMove = async function (folderId, update, session, callback) {
        logger.debug('[%s] Moving messages from "%s" to "%s"', session.id, folderId, update.destination)

        const sourceFolder = await getFolderForMailAccountById(db, session.user.id, folderId)
        if (!sourceFolder) {
            return callback(null, 'NONEXISTENT')
        }

        const destinationFolder = await getFolderForMailAccount(db, session.user.id, update.destination)
        if (!destinationFolder) {
            return callback(null, 'TRYCREATE')
        }

        const sourceMessages = update.messages && update.messages.length
            ? await getMessagesForFolder(db, sourceFolder._id, {uid: {$in: update.messages}}, {_id: 1, uid: 1})
            : []

        const sourceUid = []
        const destinationUid = []
        const destinationEntries = []

        let moveError = null
        try {
            for (const message of sourceMessages) {
                const counters = await incrementFolderCounters(db, destinationFolder._id, {uidNext: 1, modifyIndex: 1})
                const uid = counters.uidNext - 1
                const modseq = counters.modifyIndex

                await db.collection('MailAccountMessage').updateOne(
                    {_id: message._id},
                    {$set: {mailAccountFolder: destinationFolder._id, uid, modseq}}
                )

                sourceUid.push(message.uid)
                destinationUid.push(uid)
                destinationEntries.push({command: 'EXISTS', uid, modseq})
            }
        } catch (err) {
            // messages moved so far are reported below, so the client stays in sync
            logger.error('MOVE failed: %s', err.message)
            moveError = err
        }

        if (sourceUid.length) {
            // RFC 6851: untagged COPYUID before the EXPUNGE responses
            session.writeStream.write({
                tag: '*',
                command: 'OK',
                attributes: [{
                    type: 'SECTION',
                    section: [{
                        type: 'TEXT',
                        value: 'COPYUID ' + destinationFolder.uidValidity + ' ' +
                            imapTools.packMessageRange(sourceUid) + ' ' + imapTools.packMessageRange(destinationUid)
                    }]
                }]
            })
        }

        const sourceEntries = []
        for (const uid of sourceUid) {
            sourceEntries.push({command: 'EXPUNGE', ignore: session.id, uid})
            const output = session.formatResponse('EXPUNGE', uid)
            if (output) {
                session.writeStream.write(output)
            }
        }
        await assignModseqs(sourceFolder._id, sourceEntries)

        this.notifier.addEntries(session, sourceFolder, sourceEntries, () => {
            this.notifier.addEntries(session, destinationFolder, destinationEntries, () => {
                this.notifier.fire(session.user.id, null)
                if (moveError) {
                    return callback(moveError)
                }
                return callback(null, true, {
                    uidValidity: destinationFolder.uidValidity,
                    sourceUid,
                    destinationUid
                })
            })
        })
    }

    // sends results to socket
    server.onFetch = async function (folderId, options, session, callback) {
        logger.debug('[%s] Requested FETCH for "%s"', session.id, folderId);
        logger.debug('[%s] FETCH: %s', session.id, JSON.stringify(options.query));

        const folder = await getFolderForMailAccountById(db, session.user.id, folderId)

        if (!folder) {
            return callback(null, 'NONEXISTENT')
        }

        let entries = []
        const {match, project} = mongoDbMatchProjectFromIMapData(options)
        const messages = await getMessagesForFolder(db,folder._id,match, project)

        // items that can be answered from the stored fields of a message with an original
        const metaOnly = options.query.every(q => ['uid', 'flags', 'modseq', 'rfc822.size', 'internaldate'].includes(q.item))

        // Set lookup instead of indexOf per message (O(n) instead of O(n²))
        const requestedUids = Array.isArray(options.messages) ? new Set(options.messages) : null
        const isRequestedUid = uid => requestedUids ? requestedUids.has(uid) : options.messages.indexOf(uid) >= 0

        let messageData
        const logError = (message) => {
            logImapError(message, {
                messageData,
                debug: JSON.parse(JSON.stringify({folderId, options, session}, getCircularReplacer()))
            })
        }

        // register the error handler only once per session, otherwise every fetch
        // adds another listener and node starts warning about a memory leak
        if (!session._writeStreamErrorHandlerAttached) {
            session._writeStreamErrorHandlerAttached = true
            session.writeStream.on('error', (err) => {
                logError(err.message)
            })
        }


        if (options.markAsSeen) {
            // mark all matching messages as seen
            messages.forEach(message => {
                if (!isRequestedUid(message.uid)) {
                    return
                }

                if (!message.flags) {
                    message.flags = []
                }

                // if BODY[] is touched, then add \Seen flag and notify other clients
                if (!message.flags.includes('\\Seen')) {
                    message.flags.unshift('\\Seen')
                    entries.push({
                        command: 'FETCH',
                        ignore: session.id,
                        uid: message.uid,
                        flags: message.flags
                    })
                }
            })
        }

        await assignModseqs(folder._id, entries)

        if (entries.length) {
            // persist \\Seen, otherwise the message is unread again on the next SELECT
            const seenByUid = new Map(entries.map(entry => [entry.uid, entry.modseq]))
            const operations = []
            messages.forEach(message => {
                if (seenByUid.has(message.uid)) {
                    message.modseq = seenByUid.get(message.uid)
                    operations.push({
                        updateOne: {
                            filter: {_id: message._id},
                            update: {$addToSet: {flags: '\\Seen'}, $set: {modseq: message.modseq}}
                        }
                    })
                }
            })
            try {
                await db.collection('MailAccountMessage').bulkWrite(operations, {ordered: false})
            } catch (err) {
                logger.error('[%s] could not persist \\Seen: %s', session.id, err.message)
            }
        }

        this.notifier.addEntries(session,folder, entries,() => {
            let pos = 0;

            const finish = () => {
                // once messages are processed show relevant updates
                this.notifier.fire(session.user.id, null)
                return callback(null, true)
            }

            let processMessage = () => {
                if (pos >= messages.length) {
                    return finish()
                }
                let message = messages[pos++]
                logger.debug('[%s] imap process message with uid "%s"', session.id, message.uid)


                if (!isRequestedUid(message.uid)) {
                    logger.debug('[%s] imap skip message with uid "%s"', session.id, message.uid)
                    return setImmediate(processMessage)
                }

                if (options.changedSince && message.modseq <= options.changedSince) {
                    logger.debug('[%s] imap changedSince skip message with uid "%s"', session.id, message.uid)
                    return setImmediate(processMessage)
                }

                if (message.data && metaOnly && typeof message.rawSize === 'number') {
                    // size and date are known without reading the original (common client sync:
                    // UID FLAGS RFC822.SIZE INTERNALDATE for every message of a folder)
                    const stream = imapHandler.compileStream(
                        session.formatResponse('FETCH', message.uid, {
                            query: options.query,
                            values: session.getQueryResponse(options.query, {
                                ...message,
                                idate: new Date(message.data.date || Util.dateFromObjectId(message._id.toString(), new Date())),
                                size: getDeliveredSize(message)
                            })
                        })
                    )
                    if (!stream || !session?.socket?.writable || session?.socket?.destroyed) {
                        logger.debug('[%s] socket is not ready anymore, aborting fetch', session.id)
                        return finish()
                    }
                    stream.on('error', (err) => {
                        logError('stream error: ' + err.message)
                    })
                    session.writeStream.write(stream, () => {
                        setImmediate(processMessage)
                    })
                } else if(message.data) {

                    // writes the composed message to the client stream.
                    // shared by the cached and the freshly composed path
                    const sendMailMessage = (rawMailMessage) => {
                        const queryRequest = {
                            ...message,
                            idate: new Date(message.data.date || Util.dateFromObjectId(message._id.toString(), new Date())),
                            mimeTree: parseMimeTree(rawMailMessage)
                        }

                        Hook.call('imapOnFetchMailComposed', {queryRequest, messageData, folderId, options, session})

                        const stream = imapHandler.compileStream(
                            session.formatResponse('FETCH', message.uid, {
                                query: options.query,
                                values: session.getQueryResponse(
                                    options.query,
                                    queryRequest
                                )
                            })
                        )

                        if (!stream || !session?.socket?.writable || session?.socket?.destroyed) {
                            // abort the whole fetch, otherwise the callback would never be called
                            logger.debug('[%s] socket is not ready anymore, aborting fetch', session.id)
                            return finish()
                        }

                        stream.on('error', (err) => {
                            logError('stream error: ' + err.message)
                        })

                        session.writeStream.write(stream, () => {
                            setImmediate(processMessage)
                        })
                    }

                    composeMessage(db, message, logger, session.id).then(({raw, messageData: composed}) => {
                        // on a cache hit no messageData is built, so it must be reset:
                        // otherwise the logs and the hook would carry the data of the
                        // previously processed message
                        messageData = composed || undefined

                        try {
                            sendMailMessage(raw)
                        } catch (error) {
                            logError(error.message)
                            console.error('error sending email', error)
                            setImmediate(processMessage)
                        }
                    }).catch(error => {
                        logError(error.message)
                        console.error('error building email', error)
                        setImmediate(processMessage)
                    })
                }else{
                    const stream = imapHandler.compileStream(
                        session.formatResponse('FETCH', message.uid, {
                            query: options.query,
                            values: session.getQueryResponse(
                                options.query,
                                {
                                    ...message
                                }
                            )
                        })
                    )

                    if (stream && session?.socket?.writable && !session?.socket?.destroyed) {

                        stream.on('error', (err) => {
                            logError('stream error: ' + err.message)
                        })
                        session.writeStream.write(stream, () => {
                            setImmediate(processMessage)
                        })
                    } else {
                        logger.debug('[%s] socket is not ready anymore, aborting fetch', session.id)
                        return finish()
                    }
                }
            }
            setImmediate(processMessage)
        })
    }

    // returns an array of matching UID values and the highest modseq of matching messages
    server.onSearch = async function (folderId, options, session, callback) {
        logger.debug('[%s] imap search folder %s with query "%s"', session.id, folderId, JSON.stringify(options.query))

        const folder = await getFolderForMailAccountById(db, session.user.id, folderId)

        if (!folder) {
            logger.debug('[%s] folder with id %s NONEXISTENT', session.id, folderId)
            return callback(null, 'NONEXISTENT');
        }

        const logError = (message) => {
            logImapError(message, {
                debug: JSON.parse(JSON.stringify({folderId, options, session}, getCircularReplacer()))
            })
        }

        let {match} = mongoDbMatchProjectFromIMapData(options)

        const useLocalMatching = canMatchLocally(options.query)

        if (useLocalMatching) {
            // let the db drop messages that can never match (see localSearchPrefilter)
            const prefilter = localSearchPrefilter(options.query)
            if (prefilter.length > 0) {
                match = {...match, $and: prefilter}
            }
        }

        // header fields are small, the body and the attachment metadata are not:
        // only pull what the query actually needs
        // (only the fields the query terms actually read - see localSearchProjection)
        // messages with a stored original have only the minimal headers in the db
        const rawHeaderQuery = useLocalMatching && queryNeedsRawHeaders(options.query)
        // sizes are only known locally for messages with a stored original (rawSize)
        const sizeQuery = useLocalMatching && queryUsesSize(options.query)

        const project = useLocalMatching
            ? {
                ...localSearchProjection(options.query),
                ...(rawHeaderQuery || sizeQuery ? {'data.date': 1, mailAccount: 1, rawHash: 1, rawSize: 1, extraHeaders: 1} : {})
            }
            : {data: 1, uid: 1, flags: 1, modseq: 1, mailAccount: 1, rawHash: 1, extraHeaders: 1}

        const messages = await getMessagesForFolder(db, folder._id, match, project)

        logger.debug('[%s] folder %s number of messages found %s (local matching: %s)',
            session.id, folder.path, messages.length, useLocalMatching)

        let highestModseq = 0
        let uidList = []
        let checked = 0

        const collect = (message, isMatch) => {
            if (isMatch) {
                if (highestModseq < message.modseq) {
                    highestModseq = message.modseq
                }
                uidList.push(message.uid)
            }
        }

        // the callback has to be called exactly once, otherwise the client blocks
        // until its own timeout, so every async step is guarded
        const finish = () => callback(null, {uidList, highestModseq})

        const scheduleNext = () => {
            setImmediate(() => {
                checkNext().catch(err => {
                    console.error('IMAP Search checkNext', err)
                    logError('search failed: ' + err.message)
                    finish()
                })
            })
        }

        const checkNext = async () => {
            if (checked >= messages.length) {
                return finish()
            }
            const message = messages[checked++]

            const needsMessage = (rawHeaderQuery && message.rawHash) || (sizeQuery && !message.rawHash)
            if (useLocalMatching && !needsMessage) {
                // the date is only needed for date based terms, so it is built lazily
                let idate
                const getIdate = () => {
                    if (!idate) {
                        idate = new Date(message.data?.date ||
                            Util.dateFromObjectId(message._id.toString(), new Date()))
                    }
                    return idate
                }

                try {
                    collect(message, matchLocally(message, options.query, getIdate))
                } catch (e) {
                    console.error('IMAP Search local match', e)
                    logError('local match failed: ' + e.message)
                }
                return scheduleNext()
            }

            // fallback: body searches need the composed mime tree
            try {
                let source = message
                if (useLocalMatching && !message.rawHash) {
                    // the local projection is partial, an old message needs its full data to be composed
                    const full = await db.collection('MailAccountMessage').findOne(
                        {_id: message._id},
                        {projection: {data: 1, mailAccount: 1, rawHash: 1, extraHeaders: 1}}
                    )
                    source = {...message, ...(full || {})}
                }
                const idate = new Date(source.data?.date ||
                    Util.dateFromObjectId(message._id.toString(), new Date()))
                const {raw} = await composeMessage(db, source, logger, session.id)
                const searchTarget = {...source, idate, mimeTree: parseMimeTree(raw)}

                session.matchSearchQuery(searchTarget, options.query, (err, isMatch) => {
                    if (err) {
                        console.error('IMAP Search', err, folder)
                        logError('match query failed: ' + err.message)
                    }
                    collect(message, isMatch)
                    scheduleNext()
                })
            } catch (e) {
                console.error('IMAP Search compose', e)
                logError('search compose failed: ' + e.message)
                scheduleNext()
            }
        }

        checkNext().catch(err => {
            console.error('IMAP Search checkNext', err)
            logError('search failed: ' + err.message)
            finish()
        })
    }


    server.listen(993,()=>{
        console.log("IMAP Server Listening")
    })
}


const stopListening = () => {
    // free composed mime trees and cached originals, they can take up a lot of memory
    Cache.clearStartWith(MIME_TREE_CACHE_PREFIX)
    rawCacheClear()
}

export default {startListening, stopListening}