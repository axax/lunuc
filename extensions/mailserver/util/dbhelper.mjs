import ApiUtil from '../../../api/util/index.mjs'
import config from '../../../gensrc/config.mjs'

import {ObjectId} from 'mongodb'
import path from 'path'
import fsp from 'fs/promises'
import crypto from 'crypto'
import {simpleParser} from 'mailparser'
import MailComposer from 'nodemailer/lib/mail-composer'

const ROOT_DIR = path.resolve()
const BACKUP_DIR_ABS = path.join(ROOT_DIR, config.BACKUP_DIR)
// original messages, one sub folder per mail account: mailraw/<mailAccountId>/<sha256>.eml
const RAW_MESSAGE_DIR_ABS = path.join(BACKUP_DIR_ABS, 'mailraw')
// orphaned files younger than this are kept by the cleanup (a store may still be in progress)
const RAW_MESSAGE_ORPHAN_MIN_AGE = 24 * 60 * 60 * 1000



export const getMailAccountByEmail = async (db, address)=> {
    // normalize case: RFC 5321 treats the domain part as case-insensitive, and in
    // practice virtually every mail system also treats the local part that way -
    // without this, e.g. RCPT TO with an uppercase address (seen from some senders)
    // would silently fail to match an account stored in lowercase
    const addressParts = (address || '').toLowerCase().split('@'),
        username = addressParts[0],
        host = addressParts[1]
    // the unique index allows an inactive account next to an active one with the same address: prefer the active one
    const mailAccount = await db.collection('MailAccount').findOne({username, host}, {sort: {active: -1}})
    return mailAccount
}


const DEFAULT_MAILBOXES = [
    {path:'INBOX',symbol:'INBOX'},
    {path:'Sent Messages',symbol:'Sent Messages',special_use:'\\Sent'},
    {path:'Drafts',symbol:'Drafts',special_use:'\\Drafts'},
    {path:'Junk',symbol:'Junk',special_use:'\\Junk'},
    {path:'Trash',symbol:'Deleted Messages',special_use:'\\Trash'},
    {path:'Archive',symbol:'Archive',special_use:'\\Archive'},
    {path:'Notes',symbol:'Notes'}
]

// running default folder creations per mail account
const defaultFolderCreations = new Map()

/*
 Creates the default folders of a new account. Mail clients open several
 connections right after the first login, so this runs at most once at a time
 per account (in process lock), and every folder is upserted by path, so a
 folder is never created twice.
 */
const createDefaultFolders = async (db, mailAccountId) => {
    const anonymousUser = await ApiUtil.userByName(db, 'anonymous')

    for (let i = 0; i < DEFAULT_MAILBOXES.length; i++) {
        const mailbox = DEFAULT_MAILBOXES[i]
        await db.collection('MailAccountFolder').updateOne(
            {mailAccount: mailAccountId, path: mailbox.path},
            {
                $setOnInsert: {
                    createdBy: anonymousUser._id,
                    subscribed: true,
                    path: mailbox.path,
                    specialUse: mailbox.special_use,
                    uidValidity: i + 1,
                    uidNext: 1,
                    modifyIndex: 1,
                    symbol: mailbox.symbol,
                    mailAccount: mailAccountId
                }
            },
            {upsert: true}
        )
    }
}

export const getFoldersForMailAccount  = async (db, mailAccountId) =>  {
    let collectionResult = await db.collection('MailAccountFolder').find({mailAccount:mailAccountId}).toArray()

    if(collectionResult.length === 0){
        const key = mailAccountId.toString()
        if (!defaultFolderCreations.has(key)) {
            defaultFolderCreations.set(key,
                createDefaultFolders(db, mailAccountId).finally(() => defaultFolderCreations.delete(key)))
        }
        await defaultFolderCreations.get(key)
        collectionResult = await db.collection('MailAccountFolder').find({mailAccount:mailAccountId}).toArray()
    }

    const mailAccountFoldersMap = new Map()
    for(const folder of collectionResult){
        if(folder.symbol) {
            folder.symbol = Symbol(folder.symbol)
        }
        mailAccountFoldersMap.set(folder.path,folder)
    }
    return mailAccountFoldersMap
}

export const getFolderForMailAccount = async (db, mailAccountId, path) => {
    const mailAccountFolders = await getFoldersForMailAccount(db,mailAccountId)
    return mailAccountFolders.get(path)
}

export const getFolderForMailAccountById = async (db, mailAccountId, id) => {
    const mailAccountFolders = await getFoldersForMailAccount(db,mailAccountId)
    for (const [key, value] of mailAccountFolders) {
        if (value._id.equals(id)) {
            return value
        }
    }
    return null
}

export const getSubscribedFoldersForMailAccount  = async (db, mailAccountId) =>  {
    const mailAccountFolders = await getFoldersForMailAccount(db,mailAccountId)

    let subscribed = [];
    mailAccountFolders.forEach(folder => {
        if (folder.subscribed) {
            subscribed.push(folder)
        }
    })
    return subscribed
}

/*
 Atomically increments counters of a folder (uidNext, modifyIndex) and returns the
 updated folder document. Read-modify-write on these fields is not safe: mail clients
 use several connections in parallel, and duplicate or decreasing modseqs make the
 imap notifier drop updates (e.g. the EXISTS of a freshly appended draft).
 */
export const incrementFolderCounters = async (db, folderId, inc) => {
    const result = await db.collection('MailAccountFolder').findOneAndUpdate(
        {_id: folderId.constructor === String ? new ObjectId(folderId) : folderId},
        {$inc: inc},
        {returnDocument: 'after'}
    )
    // driver >= 6 returns the document itself, older drivers {ok, value}
    if (result && 'ok' in result && 'value' in result) {
        return result.value
    }
    return result
}

export const getMessageUidsForFolderId = async (db, mailAccountFolderId, query = {}) => {
    return await db.collection('MailAccountMessage').distinct('uid',{mailAccountFolder: mailAccountFolderId, ...query})
}

export const getMessagesForFolder = async (db, mailAccountFolderId, match = {}, project) => {
    const aggr = [
        {
            $match: {
                // Make sure we always match with an ObjectId. If a string is passed the match
                // silently returns no results (documents store mailAccountFolder as ObjectId).
                mailAccountFolder: mailAccountFolderId.constructor === String
                    ? new ObjectId(mailAccountFolderId)
                    : mailAccountFolderId,
                ...match
            }
        }
    ]
    if(project){
        aggr.push({ $project: project})
    }
    return await db.collection('MailAccountMessage').aggregate(aggr, {
        // Force the compound index. Without the hint the planner may cache a plan
        // based on the standalone modseq_1 index, which degenerates into a near
        // collection scan for low CONDSTORE changedSince values (3.8s / 1.1GB read
        // observed in the profiler instead of a few ms).
        hint: 'mailAccountFolder_1_uid_1_modseq_1'
    }).toArray()
}


export const deleteMessagesForFolderByUids = async (db, folder, uids) => {
    if(folder.uidList && uids) {
        for (const uid of uids) {
            const index = folder.uidList.indexOf(uid)
            if (index !== -1) {
                folder.uidList.splice(index, 1)
            }
        }
    }
    const deleteMatch = {
        mailAccountFolder: folder._id
    }
    if(uids !== undefined){
        deleteMatch.uid =  { $in: uids }
    }
    // remember the original files before the documents are gone
    const rawReferences = await db.collection('MailAccountMessage').find(
        {...deleteMatch, rawHash: {$exists: true}},
        {projection: {mailAccount: 1, rawHash: 1}}
    ).toArray()

    const result = await db.collection('MailAccountMessage').deleteMany( deleteMatch )

    await releaseRawMessages(db, rawReferences)

    return result
}


/* ---------------- original (raw) messages ---------------- */

const MINIMAL_DATA_FIELDS = ['subject', 'date', 'messageId', 'inReplyTo', 'references', 'priority']
// enough for the own text of practically every mail, quoted text is left out anyway
const SEARCH_TEXT_LENGTH = 10000

/*
 Plain text of a message for the webmail search and list preview: without quoted
 lines ("> ..."), whitespace collapsed, at most SEARCH_TEXT_LENGTH characters.
 html is only used if there is no text part.
 */
export const createMailSearchText = (data) => {
    let text = data && typeof data.text === 'string' ? data.text : ''
    if (!text && data && typeof data.html === 'string') {
        text = data.html
            .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<blockquote\b[\s\S]*?<\/blockquote>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    }
    return text
        .split(/\r?\n/)
        .filter(line => !line.trim().startsWith('>'))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .substring(0, SEARCH_TEXT_LENGTH)
}
const MINIMAL_ADDRESS_FIELDS = ['from', 'sender', 'to', 'cc', 'bcc', 'replyTo']
const MINIMAL_ATTACHMENT_FIELDS = ['filename', 'contentType', 'contentDisposition', 'size', 'checksum', 'cid', 'related']

/*
 What is kept in the db for a message whose original is stored as file: only
 what is needed for listing, local imap search (subject, addresses, message-id,
 threading, date), the plain text for search and preview and an overview of the attachments. Text, html, all other
 headers and the attachment contents are read from the original when needed.
 */
export const minimizeMailData = (data) => {
    if (!data) {
        return data
    }
    const minimal = {}
    const searchText = typeof data.searchText === 'string' ? data.searchText : createMailSearchText(data)
    if (searchText) {
        minimal.searchText = searchText
    }
    for (const key of MINIMAL_DATA_FIELDS) {
        if (data[key] !== undefined && data[key] !== null) {
            minimal[key] = data[key]
        }
    }
    for (const key of MINIMAL_ADDRESS_FIELDS) {
        if (data[key]) {
            // mailparser address object without the generated html variant
            minimal[key] = {text: data[key].text, value: data[key].value}
        }
    }
    if (Array.isArray(data.attachments) && data.attachments.length) {
        minimal.attachments = data.attachments.map(attachment => {
            const meta = {}
            for (const key of MINIMAL_ATTACHMENT_FIELDS) {
                if (attachment[key] !== undefined && attachment[key] !== null) {
                    meta[key] = attachment[key]
                }
            }
            return meta
        })
    }
    return minimal
}

const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/
const RAW_HASH_PATTERN = /^[a-f0-9]{64}$/

// both parts are validated, so nothing from outside can end up in the path
const getRawMessagePath = (mailAccountId, rawHash) => {
    const accountDir = String(mailAccountId)
    if (!OBJECT_ID_PATTERN.test(accountDir) || !RAW_HASH_PATTERN.test(String(rawHash))) {
        throw new Error(`invalid raw message reference ${accountDir}/${rawHash}`)
    }
    return path.join(RAW_MESSAGE_DIR_ABS, accountDir, rawHash + '.eml')
}

/*
 Stores the original message unchanged in the folder of the mail account. The
 file name is the sha256 of the content, so the same message (e.g. a copy) is
 stored only once per account. Written to a temp file and renamed, so a reader
 never sees a half written file.
 */
export const storeRawMessage = async (mailAccountId, raw) => {
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || '', 'binary')
    const rawHash = crypto.createHash('sha256').update(buffer).digest('hex')
    const filePath = getRawMessagePath(mailAccountId, rawHash)

    // mails are private: only the server user may read them
    await fsp.mkdir(path.dirname(filePath), {recursive: true, mode: 0o700})

    try {
        // reused: refresh the time, so the cleanup does not take it for an old orphan
        // while the new message referencing it is being created
        const now = new Date()
        await fsp.utimes(filePath, now, now)
    } catch (e) {
        const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
        await fsp.writeFile(tmpPath, buffer, {mode: 0o600})
        // replacing an existing file is harmless, the content is identical
        await fsp.rename(tmpPath, filePath)
    }

    return {rawHash, rawSize: buffer.length}
}

/*
 The original message as delivered over imap: the headers this server added
 (extraHeaders, e.g. x-spam-*) followed by the unchanged original.
 */
export const readRawMessage = async (message) => {
    const buffer = await fsp.readFile(getRawMessagePath(message.mailAccount, message.rawHash))
    if (!Array.isArray(message.extraHeaders) || !message.extraHeaders.length) {
        return buffer
    }
    const prefix = message.extraHeaders
        .filter(header => header && header.key)
        // a header value must never contain a line break
        .map(header => `${header.key}: ${String(header.value ?? '').replace(/[\r\n]+/g, ' ')}\r\n`)
        .join('')
    return Buffer.concat([Buffer.from(prefix, 'utf8'), buffer])
}

/*
 Builds a message from parsed data (text, html, attachments with content, addresses).
 Used for messages that are created without an original, e.g. the "Sent Messages"
 copy of the webmail: the create hook turns them into a stored original.
 */
export const composeRawFromData = (data) => {
    const address = value => value?.text || (Array.isArray(value?.value)
        ? value.value.map(a => a.name ? `"${a.name}" <${a.address}>` : a.address).join(', ')
        : value)
    let date = new Date(data.date || Date.now())
    if (isNaN(date.getTime())) {
        date = new Date()
    }
    const mail = {
        from: address(data.from),
        sender: address(data.sender),
        to: address(data.to),
        cc: address(data.cc),
        bcc: address(data.bcc),
        replyTo: address(data.replyTo),
        inReplyTo: data.inReplyTo,
        references: data.references,
        messageId: data.messageId || undefined,
        subject: data.subject,
        text: data.text,
        html: data.html,
        date: date.toUTCString(),
        // the message stores Bcc for the sender's copy
        keepBcc: true,
        attachments: (Array.isArray(data.attachments) ? data.attachments : [])
            .filter(attachment => attachment && attachment.content !== undefined && attachment.content !== null)
            .map(attachment => ({
                filename: attachment.filename,
                content: Buffer.isBuffer(attachment.content) || typeof attachment.content === 'string'
                    ? attachment.content
                    : Buffer.from(attachment.content.buffer || attachment.content),
                contentType: attachment.contentType,
                cid: attachment.cid,
                encoding: typeof attachment.content === 'string' ? attachment.encoding : undefined,
                contentDisposition: attachment.contentDisposition
            }))
    }
    return new Promise((resolve, reject) => {
        new MailComposer(mail).compile().build((err, raw) => err ? reject(err) : resolve(raw))
    })
}

/*
 Parsed message (text, html, attachments with content) for webmail and similar
 pages. Small LRU cache bounded by bytes: opening a mail, its inline images and an
 attachment download parse the same message right after each other.
 */
const PARSED_CACHE_MAX_BYTES = 32 * 1024 * 1024
const PARSED_CACHE_MAX_ENTRY_SIZE = 4 * 1024 * 1024
const PARSED_CACHE_TTL = 5 * 60 * 1000
const parsedCache = new Map()
let parsedCacheBytes = 0

const parsedCacheDelete = (key) => {
    const entry = parsedCache.get(key)
    if (entry) {
        parsedCacheBytes -= entry.size
        parsedCache.delete(key)
    }
}

export const readParsedMessage = async (message) => {
    if (!message?.rawHash || !message.mailAccount) {
        // no original: whatever is stored
        return message?.data || {}
    }
    const key = `${message.mailAccount}/${message.rawHash}`
    const entry = parsedCache.get(key)
    if (entry && entry.expires > Date.now()) {
        parsedCache.delete(key)
        parsedCache.set(key, entry)
        return entry.parsed
    }
    parsedCacheDelete(key)

    const raw = await readRawMessage({mailAccount: message.mailAccount, rawHash: message.rawHash})
    const parsed = await simpleParser(raw, {keepCidLinks: true})

    if (raw.length <= PARSED_CACHE_MAX_ENTRY_SIZE) {
        parsedCache.set(key, {parsed, size: raw.length, expires: Date.now() + PARSED_CACHE_TTL})
        parsedCacheBytes += raw.length
        while (parsedCacheBytes > PARSED_CACHE_MAX_BYTES && parsedCache.size) {
            parsedCacheDelete(parsedCache.keys().next().value)
        }
    }
    return parsed
}

// links an already created message document to its original
export const setRawMessageFields = async (db, mailAccountFolderId, uid, fields) => {
    return await db.collection('MailAccountMessage').updateOne(
        {mailAccountFolder: mailAccountFolderId, uid},
        {$set: fields}
    )
}

/*
 Deletes the files of the given (already deleted) messages, as long as no other
 message of the same account still references them. Errors are only logged,
 the cleanup job catches what is left over.
 */
export const releaseRawMessages = async (db, messages) => {
    const seen = new Set()
    for (const message of messages || []) {
        if (!message?.rawHash || !message.mailAccount) {
            continue
        }
        const key = `${message.mailAccount}/${message.rawHash}`
        if (seen.has(key)) {
            continue
        }
        seen.add(key)
        try {
            const stillUsed = await db.collection('MailAccountMessage').countDocuments(
                {mailAccount: message.mailAccount, rawHash: message.rawHash},
                {limit: 1}
            )
            if (!stillUsed) {
                await fsp.unlink(getRawMessagePath(message.mailAccount, message.rawHash))
            }
        } catch (error) {
            if (error.code !== 'ENOENT') {
                console.error('could not release raw message', key, error.message)
            }
        }
    }
}

/*
 Deletes everything that belongs to the given (already deleted) mail accounts:
 their messages, their folders and the folder with the original files
 (mailraw/<mailAccountId>). Returns counts for logging.
 */
export const deleteMailAccountData = async (db, mailAccountIds) => {
    const ids = (mailAccountIds || [])
        .map(id => String(id))
        .filter(id => OBJECT_ID_PATTERN.test(id))
    const result = {messages: 0, folders: 0, rawDirs: 0}
    if (!ids.length) {
        return result
    }
    const objectIds = ids.map(id => new ObjectId(id))

    const messages = await db.collection('MailAccountMessage').deleteMany({mailAccount: {$in: objectIds}})
    result.messages = messages.deletedCount || 0

    const folders = await db.collection('MailAccountFolder').deleteMany({mailAccount: {$in: objectIds}})
    result.folders = folders.deletedCount || 0

    // the whole account folder can go, no other account references its files
    for (const id of ids) {
        try {
            const accountDirAbs = path.join(RAW_MESSAGE_DIR_ABS, id)
            await fsp.access(accountDirAbs)
            await fsp.rm(accountDirAbs, {recursive: true, force: true})
            result.rawDirs++
        } catch (error) {
            if (error.code !== 'ENOENT') {
                console.error('could not delete raw messages of mail account', id, error.message)
            }
        }
    }
    return result
}

/*
 Deletes original files that no message references anymore (e.g. after a crash
 between deleting a message and its file). Meant to be called from a CronJob.
 Returns the number of deleted files.
 */
export const cleanupOrphanedRawMessages = async (db) => {
    let deleted = 0
    let accountDirs
    try {
        accountDirs = await fsp.readdir(RAW_MESSAGE_DIR_ABS)
    } catch (e) {
        return deleted
    }
    for (const accountDir of accountDirs) {
        if (!OBJECT_ID_PATTERN.test(accountDir)) {
            continue
        }
        const mailAccount = new ObjectId(accountDir)
        const accountDirAbs = path.join(RAW_MESSAGE_DIR_ABS, accountDir)

        // one query per account instead of one per file
        const referenced = new Set()
        const cursor = db.collection('MailAccountMessage').find(
            {mailAccount, rawHash: {$exists: true}},
            {projection: {_id: 0, rawHash: 1}}
        )
        for await (const doc of cursor) {
            referenced.add(doc.rawHash)
        }

        for (const file of await fsp.readdir(accountDirAbs)) {
            const fileAbs = path.join(accountDirAbs, file)
            try {
                const rawHash = file.replace(/\.eml$/, '')
                if (!file.endsWith('.tmp') && (!RAW_HASH_PATTERN.test(rawHash) || referenced.has(rawHash))) {
                    continue
                }
                const stat = await fsp.stat(fileAbs)
                // young files may belong to a message that is just being created
                if (Date.now() - stat.mtimeMs < RAW_MESSAGE_ORPHAN_MIN_AGE) {
                    continue
                }
                // check again, the message may have been created while scanning
                if (!file.endsWith('.tmp') &&
                    await db.collection('MailAccountMessage').countDocuments({mailAccount, rawHash}, {limit: 1})) {
                    continue
                }
                await fsp.unlink(fileAbs)
                deleted++
            } catch (error) {
                console.error('raw message cleanup', fileAbs, error.message)
            }
        }
    }
    return deleted
}


function addEmailAddresses(mailValues, allEmailAdrs) {
    if (mailValues?.value?.length > 0) {
        for (const mailValue of mailValues.value) {
            if (mailValue?.address && allEmailAdrs.indexOf(mailValue.address) < 0) {
                allEmailAdrs.push(mailValue.address)
            }
        }
    }
}

// mail accounts of the envelope recipients (RCPT TO) of an smtp session, each account once
export const getMailAccountsForRecipients = async (db, rcptTo) => {
    const mailAccounts = []
    const seen = new Set()
    for (const rcpt of (Array.isArray(rcptTo) ? rcptTo : [])) {
        if (!rcpt?.address) {
            continue
        }
        const mailAccount = await getMailAccountByEmail(db, rcpt.address)
        if (mailAccount && !seen.has(String(mailAccount._id))) {
            seen.add(String(mailAccount._id))
            mailAccounts.push(mailAccount)
        }
    }
    return mailAccounts
}

export const getMailAccountsFromMailData = async (db, data) => {
    const mailAccounts = []
    const allEmailAdrs = []
    addEmailAddresses(data?.to, allEmailAdrs)
    addEmailAddresses(data?.cc, allEmailAdrs)
    addEmailAddresses(data?.bcc, allEmailAdrs)

    for (const mailAdr of allEmailAdrs) {
        const mailAccount = await getMailAccountByEmail(db, mailAdr)
        if(mailAccount){
            mailAccounts.push(mailAccount)
        }
    }
    return mailAccounts
}
