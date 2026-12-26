import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import {sendMail} from '../../../api/util/mail.mjs'
import crypto from 'crypto'
import {clientAddress, getHostFromHeaders} from '../../../util/host.mjs'
import {isTemporarilyBlocked} from '../../../server/util/requestBlocker.mjs'
import {guardMailSender} from '../../../api/util/mailGuard.mjs'
import {cleanMailContext} from '../../../util/mailContext.mjs'
import {ApiError} from '../../../api/error.mjs'
import config from '../../../gensrc/config.mjs'
import Hook from '../../../util/hook.cjs'
import {CAPABILITY_SEND_NEWSLETTER} from '../constants/index.mjs'
import path from 'path'
import {mediaFilePath} from '../../../util/mediaFile.mjs'
import genResolver from '../gensrc/resolver.mjs'
import {replaceRelativeUrls} from '../../../api/util/toAbsoluteUrls.mjs'
import {analyzeSubscriberFile, importSubscribers, removeSubscribersFromLists} from '../util/subscriberImport.mjs'
import {checkListAccess, checkMailingAccess} from '../util/listAccess.mjs'
import {recordMailResult} from '../util/bounce.mjs'

/*
 Sign up with an address that already has an entry. It keeps its token (links in mails already sent stay valid) and
 the values that are not sent. Who is subscribed stays subscribed, otherwise anybody could stop the newsletter of
 somebody else: only new lists wait for the confirmation (pendingList, added by confirmNewsletter).
 */
const keepSubscription = (data, {token, state, list}) => {
    const {$set, $addToSet} = data
    if (token) {
        $set.token = token
    }
    Object.keys($set).forEach(key => $set[key] === undefined && delete $set[key])
    if (state === 'subscribed' && $set.state === 'optin') {
        delete $set.state
        if ($addToSet?.list) {
            const current = [].concat(list || []).map(String)
            const pending = $addToSet.list.$each.filter(id => !current.includes(String(id)))
            delete $addToSet.list
            if (pending.length > 0) {
                $addToSet.pendingList = {$each: pending}
            }
            if (Object.keys($addToSet).length === 0) {
                delete data.$addToSet
            }
        }
    }
}

export default db => ({
    Query: {
        sendNewsletter: async ({testReceiver, mailing, subject, template, text, html, batchSize, host, list, exclude, unsubscribeHeader, users}, req) => {
            await Util.checkIfUserHasCapability(db, req.context, CAPABILITY_SEND_NEWSLETTER)

            if(host){
                // override
                req.headers[':authority'] = host
                req.headers.host = host
            }

            console.log(`sendNewsletter: starting (mailing=${mailing}, testReceiver=${testReceiver || 'none'}, batchSize=${batchSize})`)

            const mailingId = new ObjectId(mailing)

            if(!batchSize){
                batchSize = 10
                console.log('sendNewsletter: no batchSize given, using default of 10')
            }

            const mailingData = await db.collection('NewsletterMailing').findOne(
                {
                    _id: mailingId
                }
            )

            let settings
            if(mailingData){
                await checkMailingAccess({db, context: req.context, mailing: mailingId})
                await checkListAccess({db, context: req.context, lists: list, known: mailingData.list})

                if( template === undefined && ObjectId.isValid(mailingData.template)){
                    const cmsPage = await db.collection('CmsPage').findOne(
                        {
                            _id: new ObjectId(mailingData.template)
                        },
                        {
                            slug:1
                        }
                    )
                    if(cmsPage){
                        template = cmsPage.slug
                    }
                }

                settings = mailingData.mailSettings

                if( users === undefined){
                    users = mailingData.users
                }

                if(unsubscribeHeader === undefined){
                    unsubscribeHeader = mailingData.unsubscribeHeader
                }
            }else{
                console.warn(`sendNewsletter: mailing ${mailing} not found`)
            }

            const languageToSend = mailingData.language ? mailingData.language.split(',') : []

            let subscribers = []
            if(testReceiver){
                subscribers = testReceiver.split(',').map(email => {
                    const emailLang = email.split('|')
                    return {email:emailLang[0], language: emailLang.length>1?emailLang[1]:config.DEFAULT_LANGUAGE, testOnly:true}
                })
            }else {

                if(Array.isArray(list)) {

                    subscribers = await db.collection('NewsletterSubscriber').find(
                        {
                            state: 'subscribed',
                            /* exclude and list array can be like:
                            ["id1","id2"]
                            [ObjectId, ObjectId]
                            [{_id:ObjectId},{_id:ObjectId}]
                             */
                            list: {$in:  list.map(l => l?.constructor === String ? new ObjectId(l) : l?._id || l)},
                            _id: {$nin: Array.isArray(exclude) ? exclude.map(l => l?.constructor === String ? new ObjectId(l) : l?._id || l) : []}
                        }
                    ).toArray()

                }
                if (users) {
                    users.forEach(user => {
                        subscribers.push({account: user, userAccountOnly: true})
                    })
                }
            }

            console.log(`sendNewsletter: ${subscribers.length} subscriber(s) selected for mailing ${mailing}`)

            // page that GET requests of the List-Unsubscribe link are redirected to (relative path,
            // e.g. "/lixs/newsletter/abmelden"); from the mailing settings or the global MailSettings
            let unsubscribePage = settings && settings.unsubscribePage
            if (!unsubscribePage) {
                const values = await Util.keyValueGlobalMap(db, req.context, ['MailSettings'])
                unsubscribePage = values.MailSettings && values.MailSettings.unsubscribePage
            }

            const sentToEmailAddresses = []
            const failedEmailAddresses = []

            for (let i = 0; i < subscribers.length; i++) {
                if (sentToEmailAddresses.length >= batchSize) {
                    break
                }
                const sub = subscribers[i]

                let userAccountId
                if(sub.account){
                    if(sub.account.constructor === String) {
                        userAccountId = new ObjectId(sub.account)
                    }else if(sub.account.constructor === Object){
                        userAccountId = sub.account._id
                    }else{
                        userAccountId = sub.account
                    }
                }

                const sent = sub.testOnly ? false : await db.collection('NewsletterSent').findOne(
                    {
                        $or: [{$and:[{subscriber: {$ne: null}}, {subscriber: sub._id}]}, {$and:[{userAccount: {$ne: null}},{userAccount: userAccountId}]}],
                        mailing: mailingId
                    }
                )
                if (sent) {
                    console.log(`sendNewsletter: skipping subscriber ${sub.email || userAccountId || sub._id} - mailing already sent`)
                    continue
                }
                if (!sent) {


                    if(userAccountId && (!sub.account || sub.account.constructor !== Object)) {
                        sub.account = await db.collection('User').findOne(
                            {_id: userAccountId}
                        )
                    }

                    if(sub.userAccountOnly){
                        if(sub.account) {
                            sub.email = sub.account.email
                        }else{
                            console.warn(`sendNewsletter: user account ${userAccountId} not found, skipping`)
                            continue
                        }
                    }

                    if (!sub.token && !sub.userAccountOnly) {
                        sub.token = crypto.randomBytes(32).toString("hex")

                        if(sub._id) {
                            await db.collection('NewsletterSubscriber').updateOne({_id: new ObjectId(sub._id)}, {$set: {token: sub.token}})
                        }
                    }
                    sub.mailing = mailing

                    const listHeader = {}
                    let extraHeaders

                    // on by default (gmail/yahoo require one-click unsubscribe for bulk mail),
                    // only off if the mailing sets unsubscribeHeader to false explicitly
                    if(unsubscribeHeader !== false && sub.token){
                        // List-Unsubscribe: <https://host/graphql/newsletter/unsubscribe?...> (RFC 8058 one-click)
                        // POST -> unsubscribes directly, GET -> redirect to the unsubscribe page
                        listHeader.unsubscribe = {
                            url: `${(req.isHttps ? 'https://' : 'http://')}${getHostFromHeaders(req.headers)}/graphql/newsletter/unsubscribe?email=${encodeURIComponent(sub.email)}&token=${encodeURIComponent(sub.token)}&mailing=${encodeURIComponent(sub.mailing)}${unsubscribePage ? '&page=' + encodeURIComponent(unsubscribePage) : ''}`,
                            comment: 'Unsubscribe'
                        }
                        // nodemailer >= 10.6.1 includes List-Unsubscribe-Post in the dkim signature by default
                        extraHeaders = {'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'}
                    }


                    let finalSubject = subject,
                        finalText = text,
                        finalHtml = html,
                        finalAttachments,
                        subLang = sub.language || config.DEFAULT_LANGUAGE

                    if(languageToSend.length>0 && languageToSend.indexOf(subLang)<0){
                        // don't send
                        console.log(`sendNewsletter: skipping subscriber ${sub.email} - language '${subLang}' not in mailing languages [${languageToSend.join(',')}]`)
                        continue
                    }


                    const sentResult =  sub.testOnly ? false : await db.collection('NewsletterSent').insertOne(
                        {
                            subscriber: sub._id,
                            userAccount: userAccountId,
                            mailing: new ObjectId(mailing)
                        }
                    )

                    if(mailingData){
                        if(mailingData.subject && subject === undefined){
                            finalSubject = mailingData.subject
                        }
                        if(mailingData.text && text === undefined){
                            finalText = mailingData.text
                        }
                        if(mailingData.html && html === undefined){
                            finalHtml = mailingData.html
                        }
                        if(mailingData.attachment && mailingData.attachment[subLang]){
                            finalAttachments = []
                            const upload_dir = path.join(path.resolve(), config.UPLOAD_DIR)
                            console.log(`sendNewsletter: attaching ${mailingData.attachment[subLang].length} attachment(s) for language ${subLang}`)
                            for(const id of mailingData.attachment[subLang]){
                                const media = await db.collection('Media').findOne({_id: id})
                                // "<id>" or "private<id>" (private media)
                                const filePath = media && await mediaFilePath(upload_dir, media)
                                if(filePath){
                                    finalAttachments.push({
                                        path: filePath,
                                        filename: media.name
                                    })
                                } else if (media) {
                                    console.warn(`sendNewsletter: file of attachment ${media._id} not found`)
                                }
                            }
                        }
                    }

                    if(finalSubject && typeof finalSubject === 'object'){
                        if(finalSubject[subLang]){
                            finalSubject = finalSubject[subLang]
                        }else{
                            finalSubject = finalSubject[config.DEFAULT_LANGUAGE]
                        }
                    }
                    if(finalText && typeof finalText === 'object'){
                        if(finalText[subLang]){
                            finalText = finalText[subLang]
                        }else{
                            finalText = finalText[config.DEFAULT_LANGUAGE]
                        }
                    }
                    if(finalHtml && typeof finalHtml === 'object'){
                        if(finalHtml[subLang]){
                            finalHtml = finalHtml[subLang]
                        }else{
                            finalHtml = finalHtml[config.DEFAULT_LANGUAGE]
                        }
                    }

                    //replace relative urls with absolute urls
                    if(finalHtml && finalHtml.constructor === String && req?.headers){
                        const host = getHostFromHeaders(req.headers)
                        finalHtml = replaceRelativeUrls(finalHtml, (req.isHttps ? 'https://' : 'http://') + (host === 'localhost' ? host + ':8080' : host))
                    }

                    console.log(`sendNewsletter: preparing body for ${sub.email} (lang=${subLang}, test=${!!sub.testOnly})`)
                    // meta and account: entered by the visitor
                    const body = Object.assign({html: finalHtml}, cleanMailContext(sub))

                    if(mailingData && mailingData.contextProps){
                        try {
                            body.props = JSON.parse(mailingData.contextProps)
                        }catch (e) {
                            console.log(e)
                        }
                    }
                    if(mailingData && mailingData.genericData){
                       body.genericData = []
                        for(const id of mailingData.genericData){
                            const data = await db.collection('GenericData').findOne({_id: id})
                            if(data){
                                body.genericData.push(data)
                            }
                        }
                    }

                    console.log(`sendNewsletter: sending mail to ${sub.email} (lang=${subLang}, template=${template || 'none'}, subject=${finalSubject})`)

                    const result = await sendMail(db, Object.assign(req.context, {lang: subLang}), {
                        slug: template,
                        recipient: sub.email,
                        subject: finalSubject,
                        attachments: finalAttachments,
                        // paths are built here from Media files
                        trustedAttachments: true,
                        body,
                        text: finalText,
                        headerList: listHeader,
                        headers: extraHeaders,
                        req,
                        settings
                    })
                    // counts as processed for the batch, even if delivery failed (NewsletterSent entry exists, no retry)
                    sentToEmailAddresses.push(sub.email)

                    let mailResult
                    try {
                        mailResult = await recordMailResult(db, {
                            sentId: sentResult?.insertedId,
                            subscriberId: sub.testOnly || sub.userAccountOnly ? null : sub._id,
                            mailingId: sub.testOnly ? null : mailingId,
                            result,
                            email: sub.email
                        })
                    }catch (e) {
                        console.error(`sendNewsletter: could not record mail result for ${sub.email}`, e)
                    }

                    if(mailResult?.failed){
                        failedEmailAddresses.push(sub.email)
                        console.warn(`sendNewsletter: FAILED ${sub.email} (${mailResult.bounceType || 'error'}${mailResult.invalidated ? ', set to invalid' : ''}): ${mailResult.responseCode} ${mailResult.error}`)
                    }else {
                        console.log(`sendNewsletter: sent to ${sub.email} (${sentToEmailAddresses.length}/${batchSize} in this batch)`, result?.messageId || result)
                    }
                }

            }

            console.log(`sendNewsletter: finished, processed ${sentToEmailAddresses.length} recipient(s), ${failedEmailAddresses.length} failed: ${sentToEmailAddresses.join(', ')}`)

            if(!testReceiver && mailingId && sentToEmailAddresses.length===0){
                console.log(`sendNewsletter: no recipients left, marking mailing ${mailing} as finished`)
                await genResolver(db).Mutation.updateNewsletterMailing({
                    createdBy: mailingData.createdBy._id,
                    _id:mailingId,
                    state: 'finished',
                    active:false},req,{forceAdminContext:true})

                /*await db.collection('NewsletterMailing').updateOne({
                    _id: mailingId
                }, {$set: {state: 'finished', active:false}})*/
            }
            return {
                status: 'Newsletter sent to: ' + sentToEmailAddresses.filter(e => failedEmailAddresses.indexOf(e) < 0).join(',') +
                    (failedEmailAddresses.length > 0 ? ' / failed: ' + failedEmailAddresses.join(',') : '')
            }
        },
        subscribeNewsletter: async ({email, replyTo, fromEmail, fromName, confirmSlug, location, url, meta, list}, req) => {

            const {context}  = req

            // every sign up sends a mail to any address, also without login: limit per ip and per recipient.
            // Not for server side callers (no connection)
            const ip = clientAddress(req)
            if (ip && (isTemporarilyBlocked({requestTimeInMs: 600000, requestPerTime: 30, requestBlockForInMs: 600000, key: 'newsletter-' + ip}) ||
                isTemporarilyBlocked({requestTimeInMs: 900000, requestPerTime: 5, requestBlockForInMs: 900000, key: 'newsletterEmail-' + String(email).trim().toLowerCase()}))) {
                throw new ApiError('Too many requests. Please try again later.', 'general.error')
            }

            const collection = db.collection('NewsletterSubscriber')

            // check if there is a user with same email
            const user = (await db.collection('User').findOne({email}))

            const token = crypto.randomBytes(32).toString("hex")
            // insert or update
            const data = {
                $set: {
                    language: context.lang || '',
                    token,
                    email,
                    location,
                    state: 'optin',
                    meta: meta ? JSON.parse(meta) : undefined
                }
            }

            if (user && user._id) {
                data.$set.account = user._id
            }

            if (list) {
                data.$addToSet = {
                    list: {
                        $each: (list ? list.reduce((o, id) => {
                            o.push(new ObjectId(id));
                            return o
                        }, []) : list)
                    }

                }
            }

            const selector = {email}
            if(location){
                selector.location = location
            }

            if (Hook.hooks['beforeNewsletterSubscribe'] && Hook.hooks['beforeNewsletterSubscribe'].length) {
                for (let i = 0; i < Hook.hooks['beforeNewsletterSubscribe'].length; ++i) {
                    await Hook.hooks['beforeNewsletterSubscribe'][i].callback({
                        context,
                        db,
                        selector,
                        data
                    })
                }
            }

            const existing = await collection.findOne(selector, {projection: {token: 1, state: 1, list: 1}})
            if (existing) {
                keepSubscription(data, existing)
            }

            const insertResult = await collection.updateOne(
                existing ? {_id: existing._id} : selector, data, {upsert: true}
            )

            if (insertResult.modifiedCount || insertResult.matchedCount || insertResult.upsertedCount) {

                let finalUrl
                if(url){
                    finalUrl = url
                }else{
                    // only a path: the link must not lead to another host
                    finalUrl = (req.isHttps ? 'https://' : 'http://') + getHostFromHeaders(req.headers) + '/' +
                        (confirmSlug || 'core/newsletter/optin/confirm').replace(/^[\/\\]+/, '')
                }

                await sendMail(db, context, {
                    ...await guardMailSender(db, context, getHostFromHeaders(req.headers), {from: fromEmail, fromName}),
                    replyTo,
                    slug: 'core/newsletter/optin/mail',
                    recipient: email,
                    subject: 'Anmeldung Newsletter',
                    body: JSON.stringify({url: `${finalUrl}?token=${data.$set.token}&location=${location || ''}`}),
                    req
                })

                return {status: 'ok'}
            }
        },
        confirmNewsletter: async ({email, token, location}, {context}) => {

            // without token (or email, only server side) the first entry of the collection would match
            if (!token && !email) {
                return {status: 'invalid'}
            }

            const selector = {}
            if(email){
                selector.email = email
            }
            if(token){
                selector.token = token
            }
            if(location){
                selector.location = location
            }
            const $set = {
                confirmed: true,
                state: 'subscribed'
            }

            let result = await db.collection('NewsletterSubscriber').findOneAndUpdate(selector, {
                $set
            }, {returnOriginal: false, includeResultMetadata: true})

            // lists of a sign up while already subscribed, see keepSubscription
            const {_id, pendingList} = result.value || {}
            if (pendingList?.length > 0) {
                await db.collection('NewsletterSubscriber').updateOne({_id}, {
                    $addToSet: {list: {$each: pendingList}}, $unset: {pendingList: ''}
                })
            }

            if (result.ok) {
                return {status: 'ok'}
            }
        },
        unsubscribeNewsletter: async ({email, token, mailing}, {context}) => {

            const collection = db.collection('NewsletterSubscriber')

            const $set = {
                state: 'unsubscribed'
            }
            if(mailing !== undefined){
                $set.unsubscribeMailing = mailing?new ObjectId(mailing):null
            }

            // mergedTokens: tokens of merged duplicate entries (old unsubscribe links)
            let result = await collection.findOneAndUpdate({email, $or: [{token}, {mergedTokens: token}]}, {
                $set, $unset: {pendingList: ''}
            }, {returnOriginal: false, includeResultMetadata: true })

            if (result.ok) {
                return {status: 'ok'}
            }
        }
    },
    Mutation: {
        analyzeSubscriberFile: async ({data, sheet, headerRow}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_SEND_NEWSLETTER)
            return analyzeSubscriberFile({data, sheet, headerRow})
        },
        removeSubscribersFromLists: async (args, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_SEND_NEWSLETTER)
            await checkListAccess({db, context, lists: args.lists})
            return removeSubscribersFromLists({db, ...args})
        },
        importSubscribers: async ({metaMapping, ...rest}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_SEND_NEWSLETTER)
            await checkListAccess({db, context, lists: rest.lists})
            return importSubscribers({
                db,
                ...rest,
                metaMapping: metaMapping ? JSON.parse(metaMapping) : []
            })
        }
    }
})
