import ApiUtil from '../../../api/util/index.mjs'
import config from '../../../gensrc/config.mjs'

import {ObjectId} from 'mongodb'
import path from 'path'
import fsp from 'fs/promises'
import Util from '../../../api/util/index.mjs'
import GenericResolver from '../../../api/resolver/generic/genericResolver.mjs'

const ROOT_DIR = path.resolve()
const BACKUP_DIR_ABS = path.join(ROOT_DIR, config.BACKUP_DIR)
const ATTACHMENT_DIR_ABS = path.join(BACKUP_DIR_ABS, 'attachments')
const MAX_ATTACHMENT_SIZE_FOR_DB = 100000 // 100kb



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


export const getFoldersForMailAccount  = async (db, mailAccountId) =>  {
    const collectionResult = await db.collection('MailAccountFolder').find({mailAccount:mailAccountId}).toArray()

    const mailAccountFoldersMap = new Map()
    if(collectionResult.length === 0){
        // create inbox
        const anonymousUser = await ApiUtil.userByName(db, 'anonymous')

        const defaultMailboxes = [
            {path:'INBOX',symbol:'INBOX'},
            {path:'Sent Messages',symbol:'Sent Messages',special_use:'\\Sent'},
            {path:'Drafts',symbol:'Drafts',special_use:'\\Drafts'},
            {path:'Junk',symbol:'Junk',special_use:'\\Junk'},
            {path:'Trash',symbol:'Deleted Messages',special_use:'\\Trash'},
            {path:'Archive',symbol:'Archive',special_use:'\\Archive'},
            {path:'Notes',symbol:'Notes'}
        ]

        for(let i = 0; i<defaultMailboxes.length;i++) {
            const mailbox = defaultMailboxes[i]
            const inbox = {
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

            const insertedData = await db.collection('MailAccountFolder').insertOne(inbox)
            inbox._id = insertedData.insertedId
            collectionResult.push(inbox)
        }
    }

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
    if(folder.uidList) {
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
    return await db.collection('MailAccountMessage').deleteMany( deleteMatch )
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