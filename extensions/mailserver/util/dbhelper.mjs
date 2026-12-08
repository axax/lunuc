import ApiUtil from '../../../api/util/index.mjs'
import config from '../../../gensrc/config.mjs'

import {ObjectId} from 'mongodb'
import path from 'path'
import fsp from 'fs/promises'
import crypto from 'crypto'
import Util from '../../../api/util/index.mjs'
import GenericResolver from '../../../api/resolver/generic/genericResolver.mjs'

const ROOT_DIR = path.resolve()
const BACKUP_DIR_ABS = path.join(ROOT_DIR, config.BACKUP_DIR)
const ATTACHMENT_DIR_ABS = path.join(BACKUP_DIR_ABS, 'attachments')
const MAX_ATTACHMENT_SIZE_FOR_DB = 100000 // 100kb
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
    const mailAccount = await db.collection('MailAccount').findOne({username, host})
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
const MINIMAL_ADDRESS_FIELDS = ['from', 'sender', 'to', 'cc', 'bcc', 'replyTo']
const MINIMAL_ATTACHMENT_FIELDS = ['filename', 'contentType', 'contentDisposition', 'size', 'checksum', 'cid', 'related']

/*
 What is kept in the db for a message whose original is stored as file: only
 what is needed for listing, local imap search (subject, addresses, message-id,
 threading, date) and an overview of the attachments. Text, html, all other
 headers and the attachment contents are read from the original when needed.
 */
export const minimizeMailData = (data) => {
    if (!data) {
        return data
    }
    const minimal = {}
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

/**
 * Returns the content of an attachment. Content stored on disk ("@FILE:<name>")
 * is read without blocking the event loop (fs.promises), otherwise the stored
 * content is returned as is.
 */
const loggedAttachmentErrors = new Set()

export const getAttachmentContentFromFileAsync = async (attachment, {db, message})=>{
    if(attachment.content && attachment.content.startsWith && attachment.content.startsWith('@FILE:')){
        const fileAbs = path.join(ATTACHMENT_DIR_ABS, attachment.content.substring(6))
        console.log('reading attachment from file: ', fileAbs)
        try {
            return await fsp.readFile(fileAbs, {encoding: attachment.encoding || 'base64'})
        }catch (error){
            console.error('Error reading attachment from file: ', error)
            // log each missing file only once per process (the same mail is read again and again)
            if (loggedAttachmentErrors.has(fileAbs)) {
                return attachment.content
            }
            if (loggedAttachmentErrors.size > 5000) {
                loggedAttachmentErrors.clear()
            }
            loggedAttachmentErrors.add(fileAbs)
            GenericResolver.createEntity(db, {context: {lang: 'en'}}, 'Log', {
                type: 'imap',
                message: 'Error reading attachment from file: '+error.message,
                meta: {message:{_id:message._id,attachment,fileAbs}}
            })
        }
    }
    return attachment.content
}

/**
 * Offloads large attachment content to disk and replaces attachment.content
 * with a "@FILE:<name>" marker, mirroring the encoding used by
 * getAttachmentContentFromFileAsync so read/write stay symmetric.
 *
 * Safety properties:
 * - Async / non-blocking (fs.promises instead of sync calls).
 * - Atomic, race-free write via the 'wx' flag: two concurrent writes of the
 *   same checksum+size can never both "win" the exists-check and clobber
 *   each other; the loser simply detects EEXIST and treats the file as
 *   already present.
 * - Write failures OTHER than "already exists" are rethrown instead of
 *   swallowed, so callers don't silently store an oversized attachment in
 *   MongoDB while believing it was offloaded to disk.
 */
export const replaceAttachmentInMailData = async (attachment, identifier, {db}) => {

    if (!(attachment.content &&
        attachment.size > MAX_ATTACHMENT_SIZE_FOR_DB)) {
        return
    }

    if (!Util.ensureDirectoryExistence(ATTACHMENT_DIR_ABS, true)) {
        // Directory couldn't be created/verified - nothing we can safely do,
        // leave attachment.content as-is (caller/DB will get the full payload).
        console.warn(`could not ensure attachment directory for ${attachment.filename}, keeping content inline`)
        return
    }

    console.warn(`attachment ${attachment.filename} is too big (${attachment.size} bytes) for db`)

    // encoding used for on-disk storage must match what getAttachmentContentFromFileAsync
    // will use when reading it back
    const encoding = attachment.encoding || 'base64'

    const fileName = `${identifier}_${attachment.checksum}_${attachment.size}_${attachment.filename ? attachment.filename.replace(/\//g, '\\u2215') : ''}.txt`
    const fileAbs = path.join(ATTACHMENT_DIR_ABS, fileName)

    try {
        // 'wx' = exclusive create, fails with EEXIST if the file is already there.
        // This makes "does it exist / write it" a single atomic filesystem op
        // instead of the previous existsSync() + writeFileSync() race.
        await fsp.writeFile(fileAbs, attachment.content, {encoding, flag: 'wx'})
    } catch (error) {
        if (error.code === 'EEXIST') {
            // Another concurrent write (or a previous message with the same
            // checksum/size) already stored this content - nothing to do.
        } else {
            console.error('Error writing attachment to file: ', error)
            await GenericResolver.createEntity(db, {context: {lang: 'en'}}, 'Log', {
                type: 'imap',
                message: 'Error writing attachment to file: ' + error.message,
                meta: {message: {attachment}, fileAbs}
            })
            // Rethrow: do NOT fall through and leave attachment.content as the
            // full inline payload silently - caller must know this failed so
            // it can decide (retry, reject the message, alert, etc.) rather
            // than an oversized document quietly landing in MongoDB.
            throw error
        }
    }

    attachment.content = `@FILE:${fileName}`
}