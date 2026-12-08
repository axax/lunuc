import SMTPServer from './smtp/index.mjs'
import IMAPServer from './imap/index.mjs'
import Hook from '../../util/hook.cjs'
import schemaGen from './gensrc/schema.mjs'
import resolverGen from './gensrc/resolver.mjs'
import schema from './schema/index.mjs'
import resolver from './resolver/index.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {ObjectId} from 'mongodb'
import {
    getFolderForMailAccount,
    getFolderForMailAccountById, getMailAccountsFromMailData,
    incrementFolderCounters, releaseRawMessages,
    composeRawFromData, storeRawMessage, minimizeMailData, deleteMailAccountData
} from './util/dbhelper.mjs'
import {isExtensionEnabled} from '../../gensrc/extensions-private.mjs'
import {simpleParser} from 'mailparser'


// Hook to add mongodb resolver
Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolverGen(db))
    // view / download of a message in the admin ui
    deepMergeToFirst(resolvers, resolver(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schemaGen)
    schemas.push(schema)
})


// Hook when db is ready
if(isExtensionEnabled('dns')){
    Hook.on('dnsready', async ({db, context}) => {
        await SMTPServer.startListening(db, context)
        await IMAPServer.startListening(db, context)
    })
}else {
    // Hook when db is ready
    Hook.on('appready', async ({db, context}) => {
        await SMTPServer.startListening(db, context)
        await IMAPServer.startListening(db, context)
    })
}

// messages deleted in the admin ui: delete their original files as well
Hook.on('typeDeleted_MailAccountMessage', ({db, deletedDocuments}) => {
    releaseRawMessages(db, deletedDocuments).catch(err => {
        console.error('could not release raw messages', err.message)
    })
})

// mail account deleted (single or bulk): delete its messages, folders and .eml files as well
Hook.on('typeDeleted_MailAccount', ({db, deletedDocuments}) => {
    const ids = (deletedDocuments || []).map(doc => doc?._id).filter(Boolean)
    deleteMailAccountData(db, ids).then(result => {
        console.log(`mail account(s) ${ids.join(', ')} deleted: ${result.messages} messages, ${result.folders} folders, ${result.rawDirs} raw message folders removed`)
    }).catch(err => {
        console.error('could not delete data of mail account', err.message)
    })
})

Hook.on(['typeBeforeUpdate'], async ({db, type,data}) => {
    if(type==='MailAccountFolder'){

    }else if(type==='MailAccountMessage'){
        const fullMessage = await db.collection('MailAccountMessage').findOne({_id: new ObjectId(data._id)}, { projection: { _id: 1,uid:1,mailAccount:1,mailAccountFolder:1 } })
        if(fullMessage.mailAccount){
            let inbox
            const folderId = data.mailAccountFolder || fullMessage.mailAccountFolder
            if(folderId){
                inbox = await getFolderForMailAccountById(db, fullMessage.mailAccount, folderId)
            }else{
                inbox = await getFolderForMailAccount(db, fullMessage.mailAccount, 'INBOX')
            }
            if(inbox) {
                if(data.mailAccountFolder === undefined) {
                    data.mailAccountFolder = inbox._id
                }

                // a message moved to another folder needs a new uid in the target folder,
                // otherwise it can collide with the uid of an existing message there
                const movedToOtherFolder = fullMessage.mailAccountFolder &&
                    String(inbox._id) !== String(fullMessage.mailAccountFolder)
                const needsNewUid = !fullMessage.uid || movedToOtherFolder

                // atomic increment: parallel imap connections must never get the same modseq/uid,
                // and the imap notifier relies on db modseqs being strictly increasing
                const counters = await incrementFolderCounters(db, inbox._id,
                    needsNewUid ? {modifyIndex: 1, uidNext: 1} : {modifyIndex: 1})

                data.modseq = counters.modifyIndex
                if(needsNewUid){
                    data.uid = counters.uidNext - 1
                }
            }
        }
    }
})
Hook.on(['typeBeforeCreate'], async ({db, type, data}) => {
    if(type==='MailAccountFolder'){

        const mailAccount = await db.collection('MailAccount').findOne({_id: data.mailAccount})

        if(mailAccount){
            data.subscribed = true
            data.mailAccount = mailAccount._id

            let uidValidity = 1
            const highestUidValidity = await db.collection('MailAccountFolder')
                .find({ mailAccount: mailAccount._id }) // or { mailAccount: ObjectId(mailAccountId) }
                .sort({ uidValidity: -1 })           // -1 = descending
                .limit(1)
                .toArray();
            if(highestUidValidity.length>0){
                uidValidity = highestUidValidity[0].uidValidity+1
            }
            data.uidValidity = uidValidity
            data.uidNext = 1
            data.modifyIndex = 1
        }

    }else if(type==='MailAccountMessage'){
        let mailAccount
        if(data.mailAccount){
            mailAccount = await db.collection('MailAccount').findOne({_id: data.mailAccount})
        } else {
            const mailAccounts = await getMailAccountsFromMailData(db, data.data)
            mailAccount = mailAccounts.length>0?mailAccounts[0]:null
        }

        if(mailAccount) {
            data.mailAccount = mailAccount._id

            // every message has a stored original. imap and smtp store the original they
            // received (rawHash is set), everything else (e.g. the "Sent Messages" copy of
            // the webmail, the admin ui) only passes data: the original is built from it
            if (!data.rawHash && data.data) {
                const mailData = typeof data.data === 'string' ? JSON.parse(data.data) : data.data
                const raw = await composeRawFromData(mailData)
                const rawInfo = await storeRawMessage(mailAccount._id, raw)
                data.rawHash = rawInfo.rawHash
                data.rawSize = rawInfo.rawSize
                // read back like any received message: sizes, inline images (related) etc.
                data.data = minimizeMailData(await simpleParser(raw, {keepCidLinks: true}))
            }

            let mailAccountFolder
            if (data.mailAccountFolder) {
                mailAccountFolder = await getFolderForMailAccountById(db, mailAccount._id, data.mailAccountFolder)
            } else {
                mailAccountFolder = await getFolderForMailAccount(db, mailAccount._id, 'INBOX')
            }

            if (mailAccountFolder) {
                data.mailAccountFolder = mailAccountFolder._id

                // atomic increment, see typeBeforeUpdate
                const counters = await incrementFolderCounters(db, mailAccountFolder._id, {modifyIndex: 1, uidNext: 1})
                data.modseq = counters.modifyIndex
                data.uid = counters.uidNext - 1
            }
        }
    }
})