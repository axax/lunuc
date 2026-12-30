import dns from 'dns'
import net from 'net'
import {SMTPServer} from 'smtp-server'
import {getBestMatchingHostRule, getHostRules} from '../../../util/hostrules.mjs'
import {simpleParser} from 'mailparser'
import mailserverResolver from '../gensrc/resolver.mjs'
import config from '../../../gensrc/config.mjs'
import {getFolderForMailAccount, getMailAccountByEmail, getMailAccountsFromMailData, getMailAccountsForRecipients, storeRawMessage, setRawMessageFields, minimizeMailData} from '../util/dbhelper.mjs'
import {notifyNewMessage} from '../imap/index.mjs'
import nodemailerDirectTransport from 'nodemailer-direct-transport'
import nodemailer from 'nodemailer'
import {isTemporarilyBlocked, resetCounterForKey} from '../../../server/util/requestBlocker.mjs'
import Util from '../../../api/util/index.mjs'
import {detectSpam, toHeaderText} from './spam.mjs'
import {dynamicSettings} from '../../../api/util/settings.mjs'
import GenericResolver from '../../../api/resolver/generic/genericResolver.mjs'
import {decodeHtmlEntities, removeStyleAndScriptTags, MAIL_TLS_CIPHERS} from '../util/index.mjs'

// network errors caused by the remote side - not written to the Log collection
const NOISE_ERROR_CODES = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNABORTED'])

// On port 25 (MTA-to-MTA, opportunistic STARTTLS) a failed handshake is almost
// always a scanner/prober offering only obsolete ciphers; real MTAs fall back to
// plaintext. On submission ports (587/465) these errors point to a real client
// problem, so they are still logged there.
const MX_PORT = 25
const MX_NOISE_ERROR_CODES = new Set(['ERR_SSL_NO_SHARED_CIPHER'])


/*
// open port 25 and 587 on your server
sudo ufw allow 25
sudo ufw allow 587

// add dns records

mail.domain.xx	IN	A	144.91.119.30
domain.xx	IN	MX	10  mail.domain.xx
domain.xx	IN	TXT	"v=spf1 ip4:144.91.119.30 -all"
(ip4 is enough: mails are sent over IPv4, see getIpv4Socket)

// reverse dns
add Reverse-DNS (PTR-Record) -> service provider

 */

let serverPorts = {}
const MAX_EMAIL_SIZE = 500000000 // 500 MB

/*
 Removes header fields (incl. folded continuation lines) from a raw message.
 Used to drop a Bcc header before an original is sent on: Bcc recipients are
 in the envelope, the header would reveal them to everyone.
 */
const removeHeaders = (raw, names) => {
    const remove = names.map(name => name.toLowerCase())
    let end = raw.indexOf('\r\n\r\n')
    if (end < 0) {
        end = raw.indexOf('\n\n')
    }
    if (end < 0) {
        return raw
    }
    // latin1 maps every byte to one char and back, the header bytes stay unchanged
    const lines = raw.subarray(0, end).toString('latin1').split(/\r?\n/)
    const kept = []
    let skip = false
    for (const line of lines) {
        if (/^[ \t]/.test(line)) {
            // continuation of the previous header field
            if (!skip) kept.push(line)
            continue
        }
        skip = remove.includes(line.split(':')[0].trim().toLowerCase())
        if (!skip) kept.push(line)
    }
    if (kept.length === lines.length) {
        return raw
    }
    return Buffer.concat([Buffer.from(kept.join('\r\n'), 'latin1'), raw.subarray(end)])
}

const normalizeIp = (ip) => String(ip || '').replace(/^::ffff:/i, '')
const isOwnServerConnection = (session) => {
    const remote = normalizeIp(session?.remoteAddress)
    return !!remote && (remote === normalizeIp(session.localAddress) || remote === '127.0.0.1' || remote === '::1')
}

// Who may name another client address with XCLIENT / XFORWARD: only a proxy on this server. If everybody may,
// a client can invent its address and get around the login limit per ip (onAuth) and the spam checks
const TRUSTED_PROXIES = ['127.0.0.1', '::1']

// how long to wait for a connection to the mail server of the recipient (default of smtp-connection)
const CONNECTION_TIMEOUT_MS = 2 * 60 * 1000

const lookupIpv4 = (hostname, options, callback) => dns.lookup(hostname, {...options, family: 4}, callback)

/*
 getSocket of the direct transport: outgoing mails are sent over IPv4.
 As soon as this server has IPv6, node prefers it for every recipient with an AAAA record. The SPF records of the
 sender domains only list the IPv4 address, so SPF and DMARC fail and the mail is rejected ("554 5.7.1 DMARC failed").
 A host without an IPv4 address is still reached over IPv6: without a socket the transport connects on its own.
 After an error the transport tries the next mx, same as when it connects on its own.
 */
const getIpv4Socket = ({host, port, connectionTimeout}, callback) => {
    const connection = net.connect({host, port, lookup: lookupIpv4})
    const timeout = setTimeout(() => {
        connection.destroy(Object.assign(new Error('Connection timeout'), {code: 'ETIMEDOUT'}))
    }, connectionTimeout || CONNECTION_TIMEOUT_MS)
    const onError = (error) => {
        clearTimeout(timeout)
        if (error.code === 'ENOTFOUND') {
            callback(null, false)
        } else {
            callback(error)
        }
    }
    connection.once('error', onError)
    connection.once('connect', () => {
        clearTimeout(timeout)
        connection.removeListener('error', onError)
        callback(null, {connection})
    })
}

/*
 The direct transport only throws if the mail was refused for good (5xx) by the servers of all recipients.
 Everything else counts as sent and would go unnoticed:
 - pending: temporary answer (4xx, e.g. "421 4.7.28" of Gmail) or no connection. Retried up to 5 times,
   but only in memory: a restart or the last failed try loses the mail without any further message
 - errors: refused by the server of one domain, while another domain accepted the mail
 Not awaited and never throws: a failed log entry must not make the client send the mail again
 */
const logUndelivered = (db, context, info, meta) => {
    const pending = info?.pending || []
    const errors = info?.errors || []
    if (!pending.length && !errors.length) {
        return
    }
    const first = pending[0] || errors[0]
    GenericResolver.createEntity(db, {context}, 'Log', {
        location: 'mailserver',
        type: errors.length ? 'smtpError' : 'smtpPending',
        message: String(first.response || first.message || 'no connection to the mail server of the recipient'),
        meta: {pending, errors, ...meta}
    }).catch(e => {
        console.error('failed to log undelivered mail', e)
    })
}

const startListening = async (db, context) => {
    const settings = {}
    await dynamicSettings({db, context, settings, key:'SMTPServerSettings'})

    for(const port of config.SMTP_PORTS) {
        console.log(`Start SMTP Server listening on port ${port}`, context)

        serverPorts[port] = new SMTPServer({
            logger: !!settings.logger,
            secure: false,
            ciphers: MAIL_TLS_CIPHERS, // ECDSA first, see MAIL_TLS_CIPHERS
            banner: 'Welcome to Lunuc SMTP Server',
            authMethods: ['PLAIN', 'LOGIN', /*'CRAM-MD5','XOAUTH2'*/ ],
            useXClient: TRUSTED_PROXIES,
            hidePIPELINING: true,
            useXForward: TRUSTED_PROXIES,
            size: MAX_EMAIL_SIZE,
            authOptional: true,
            /*needsUpgrade:true,*/
            SNICallback: (domain, cb) => {

                const {hostrule, host} = getBestMatchingHostRule(domain)

                if(hostrule && hostrule.certContext){
                    console.log(`smtp server certContext for ${host}`)
                    cb(null, hostrule.certContext)
                }else{
                    cb()
                }
            },
            onAuth: async (auth, session, callback) => {

                if(settings.debug) {
                    console.debug('SMTP onAuth', {...auth, password: '*****'}, session)
                }
                const mailAccount = await getMailAccountByEmail(db, auth.username)
                const generalInvalidLoginMessage = 'Invalid username or password'

                // inactive accounts can't log in, but still receive mails
                if (!mailAccount || mailAccount.active === false) {
                    return callback(new Error(generalInvalidLoginMessage))
                    /*return callback(null, {
                        data: {
                            status: "401",
                            schemes: "bearer mac",
                            scope: "my_smtp_access_scope_name",
                        },
                    })*/
                }


                if(isTemporarilyBlocked({requestTimeInMs: 60000, requestPerTime: 10,requestBlockForInMs:60000, key:'smtpAuth-'+session.remoteAddress})){
                    return callback(new Error("Too many failed login attempts"))
                }


                if (auth.method === 'LOGIN' || auth.method === 'PLAIN') {
                    if (!await Util.compareWithHashedPasswordAsync(auth.password, mailAccount.password)) {
                        return callback(new Error(generalInvalidLoginMessage))
                    }
                }else if (auth.method === 'CRAM-MD5'){
                    // it is not really working as we don't want to store the password unencrypted
                    if (!auth.password || !auth.validatePassword(auth.password)) {
                        return callback(new Error(generalInvalidLoginMessage));
                    }
                }else{
                    return callback(new Error(`Authentication needed or auth method ${auth.method} - ${auth.accessToken} invalid`))
                }

                resetCounterForKey('smtpAuth-'+session.remoteAddress)

                /*   if (auth.method !== "XOAUTH2") {
                       // should never occur in this case as only XOAUTH2 is allowed
                       return callback(new Error("Expecting XOAUTH2"));
                   }
                   if (auth.username !== "abc" || auth.accessToken !== "def") {
                       return callback(null, {
                           data: {
                               status: "401",
                               schemes: "bearer mac",
                               scope: "my_smtp_access_scope_name",
                           },
                       });
                   }*/

                callback(null, {user: auth.username}); // where 123 is the user id or similar property
            },
            onConnect(session, callback) {

                if(settings.debug) {
                    console.debug('SMTP onConnect', session)
                }

                // not for this server itself: it uses up to 5 connections per mail account (api/util/mail.mjs). If several
                // accounts send at once, everything after the 8th would be refused and lost
                if(!isOwnServerConnection(session) &&
                    isTemporarilyBlocked({requestTimeInMs: 3000, requestPerTime: 8,requestBlockForInMs:60000, key:'smtpConnection-'+session.remoteAddress})){
                    return callback(new Error("No connections allowed"))
                }

                if (session.remoteAddress === "127.0.0.1") {
                    //    return callback(new Error("No connections from localhost allowed"));
                }
                return callback() // Accept the connection
            },
            onSecure(socket, session, callback) {
                if(settings.debug) {
                    console.debug('SMTP onSecure', session)
                }

                const mailserverList = Object.keys(getHostRules(false)).map(h=>`mail.${h}`)

                if(settings.serverList){
                    mailserverList.push(...settings.serverList)
                }

                if (session.localAddress !== session.remoteAddress &&
                    session.servername && mailserverList.indexOf(session.servername)<0) {

                    const err = new Error(`Only connections for ${session.localAddress} are allowed`)
                    err.skipLog = true
                    return callback(err)
                }
                return callback(); // Accept the connection
            },
            onMailFrom: async (address, session, callback) => {

                if(settings.debug) {
                    console.debug('SMTP onMailFrom', address, session)
                }
                /* const mailAccount = await getMailAccountByEmail(db, session.user)

                 if (!mailAccount) {
                     return callback(new Error(`Mail account ${session.user} doesen't exist`))
                 }*/

             /*   { address: 'simon@simra.ch', args: false } {
                      id: 'gcvbczrb6unqhl7j',
                       secure: true,
                       localAddress: '144.91.119.30',
                       localPort: 587,
                       remoteAddress: '93.33.15.128',
                       remotePort: 50451,
                       clientHostname: '93-33-15-128.ip42.fastwebnet.it',
                       openingCommand: 'EHLO',
                       hostNameAppearsAs: 'smtpclient.apple',
                       xClient: Map(0) {},
                      xForward: Map(0) {},
                      transmissionType: 'ESMTPSA',
                      tlsOptions: {
                        name: 'ECDHE-RSA-AES128-GCM-SHA256',
                    3]:     standardName: 'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
                    3]:     version: 'TLSv1.2'
                      },
                      envelope: { mailFrom: false, rcptTo: [] },
                      transaction: 1,
                    3]:   servername: 'mail.simra.ch',
                    3]:   user: 'simon@simra.ch'
                    }
*/

                return callback(); // Accept the address
            },
            onRcptTo: async (address, session, callback) => {

                if(settings.debug) {
                    console.debug('SMTP onRcptTo', address, session)
                }
                let mailAccount
                if (session.user) {
                    mailAccount = await getMailAccountByEmail(db, session.user)
                } else {
                    mailAccount = await getMailAccountByEmail(db, address.address)
                }

                if (!mailAccount) {
                    return callback(new Error(`Mail account ${session.user} doesen't exist`))
                }

                // do not accept messages larger than 1000 bytes to specific recipients
                let expectedSize = Number(session.envelope.mailFrom.args.SIZE) || 0
                if (expectedSize > MAX_EMAIL_SIZE) {
                    const err = new Error("Insufficient channel storage: " + address.address)
                    err.responseCode = 452
                    return callback(err)
                }
                callback()
            },
            onData: (stream, session, callback) => {
                const fromMail = session?.envelope?.mailFrom?.address
                if(settings.debug) {
                    console.debug('SMTP onData', fromMail, session)
                }
                const endWithError = (error)=>{
                    let err
                    if(error.errors){
                        err = error
                        // the combined error of the direct transport has no responseCode itself,
                        // without it smtp-server answers with a temporary 450 instead of the real (e.g. 550) code
                        const inner = error.errors[0]?.rejectedErrors?.[0] || error.errors[0]
                        if(inner && !err.responseCode) {
                            const code = parseInt(inner.responseCode)
                            if(code >= 400 && code < 600) {
                                err.responseCode = code
                            }
                            if(inner.response) {
                                // strip the leading code, smtp-server prepends err.responseCode itself
                                err.message = String(inner.response).replace(/^\d{3}[\s-]+/, '')
                            }
                        }
                    }else {
                        err = new Error(error.message)
                        err.responseCode = error.code
                    }
                    return callback(err)
                }
                //stream.pipe(process.stdout); // print message to console
               /*stream.on("end", () => {
                    if (stream.sizeExceeded) {
                        err = new Error("Message exceeds fixed maximum message size")
                        err.responseCode = 552
                        return callback(err)
                    }
                })*/

                // read the whole message first: the original is stored unchanged,
                // the parsed data is only used for spam checks, search and the admin ui
                const rawChunks = []
                let rawLength = 0
                let streamFailed = false
                stream.on('data', chunk => {
                    rawLength += chunk.length
                    // stop buffering once too large, smtp-server keeps reading until the end
                    if (rawLength <= MAX_EMAIL_SIZE) {
                        rawChunks.push(chunk)
                    }
                })
                stream.on('error', error => {
                    streamFailed = true
                    endWithError({message: error.message, code: 451})
                })
                stream.on('end', () => {
                if (streamFailed) {
                    return
                }
                const raw = Buffer.concat(rawChunks)

                simpleParser(raw, {keepCidLinks:true}, async (err, data) => {
                    if (stream.sizeExceeded || rawLength > MAX_EMAIL_SIZE) {
                        return endWithError({message:'Message exceeds fixed maximum message size',code:552})
                    }else if (err) {
                        console.log("Error:", err)
                        return endWithError({message:err.message,code:451})
                    } else if (session.user) {
                        // send email
                        const transporter = nodemailerDirectTransport({
                            name: session.servername,
                            getSocket: getIpv4Socket
                        })
                        //console.log('onData send', data, settings.dkim)

                        const transporterResult = nodemailer.createTransport(transporter)

                        // the recipients of the smtp session (envelope) - they include Bcc
                        // recipients, which are usually not in the message headers at all
                        const recipients = (session.envelope?.rcptTo || []).map(rcpt => rcpt.address).filter(Boolean)
                        try {
                            // send the message exactly as the client composed it (Message-ID,
                            // In-Reply-To, References and all other headers stay intact)
                            const info = await transporterResult.sendMail({
                                envelope: {
                                    from: fromMail || data?.from?.value?.[0]?.address,
                                    to: recipients
                                },
                                raw: removeHeaders(raw, ['bcc']),
                                dkim: settings.dkim
                            })
                            // no message content in the log
                            logUndelivered(db, context, info, {fromMail, recipients, subject: data?.subject, messageId: data?.messageId})
                        }catch (error){
                            console.log(`error sending email to ${recipients.join(', ')} from ${fromMail}`, error)
                            await GenericResolver.createEntity(db, {context:context}, 'Log', {
                                location: 'mailserver',
                                type: 'smtpError',
                                message: error.message,
                                // no message content in the log
                                meta: {error, fromMail, recipients, subject: data?.subject, messageId: data?.messageId}
                            })
                            return endWithError(error)
                        }

                    } else {

                        if(data && data.attachments){
                            data.attachments.forEach(attachment=>{
                                // otherwise message ends up empty in the inbox
                                if(!attachment.encoding && attachment.headers &&
                                    attachment.headers.constructor === Map &&
                                    attachment.headers.has('content-transfer-encoding')){
                                    attachment.encoding = attachment.headers.get('content-transfer-encoding')
                                }
                            })
                        }

                        // email received: the local recipients are the ones of the smtp session
                        // (envelope). The headers miss Bcc recipients and can name other
                        // addresses (mailing lists, forwards). Headers only as fallback.
                        let mailAccounts = await getMailAccountsForRecipients(db, session.envelope?.rcptTo)
                        if (!mailAccounts.length) {
                            mailAccounts = await getMailAccountsFromMailData(db, data)
                        }
                        if(mailAccounts.length>0){
                            for(const mailAccount of mailAccounts) {
                                const sender = data.headers.get('sender') || data.headers.get('from') || {}

                                const {isSpam, spamScore, reason, threshold: spamThreshold} = await detectSpam(db, context, {
                                    threshold: mailAccount.spamThreshold,
                                    sender: sender.text,
                                    // separated by line breaks, otherwise the end of the subject merges with the first word of the body
                                    text: [data.subject, data.html && decodeHtmlEntities(removeStyleAndScriptTags(data.html)), data.text].filter(Boolean).join('\n'),
                                    html: data.html || '',
                                    attachments: data.attachments,
                                    messageId: data.messageId,
                                    subject: data.subject,
                                    inReplyTo: data.inReplyTo,
                                    references: data.references,
                                    plainText: data.text,
                                    date: data.date,
                                    rawMime: raw.subarray(0, 300000).toString('latin1'),
                                    recipients: [data.to, data.cc].flatMap(x => x?.value || []).map(v => v.address),
                                    envelopeTo: (session.envelope?.rcptTo || []).map(rcpt => rcpt.address),
                                    // authenticated sends to a local recipient come back via direct transport from this server
                                    ownServer: isOwnServerConnection(session)
                                })

                                const inbox = await getFolderForMailAccount(db, mailAccount._id, isSpam ? 'Junk' : 'INBOX')


                                // stored per account (own folder on disk), before the message is created.
                                // Without it the message is not accepted: 451 = temporary, the sender retries
                                let rawInfo
                                try {
                                    rawInfo = await storeRawMessage(mailAccount._id, raw)
                                } catch (error) {
                                    console.error('could not store raw message', error.message)
                                    return endWithError({message: 'Temporary storage error, please try again later', code: 451})
                                }

                                const insertResult = await mailserverResolver(db).Mutation.createMailAccountMessage({
                                    mailAccount: mailAccount._id,
                                    mailAccountFolder: inbox._id,
                                    rawHash: rawInfo.rawHash,
                                    rawSize: rawInfo.rawSize,
                                    // only the minimum is kept in the db (a new object: data is still
                                    // needed for the next account and the redirect)
                                    data: minimizeMailData(data),
                                    spamScore
                                }, {context}, {skipCheck: true, publish: false})

                                // spam headers are prepended on delivery, the original file stays untouched.
                                // An array: written directly, createEntity would treat it as a json string
                                await setRawMessageFields(db, inbox._id, insertResult.uid, {
                                    extraHeaders: [
                                        {key: 'X-Spam-Status', value: `${isSpam ? 'Yes' : 'No'}, score=${spamScore} required=${spamThreshold}`},
                                        {key: 'X-Spam-Score', value: String(spamScore)},
                                        {key: 'X-Spam-Reason', value: toHeaderText(reason) || '-'}
                                    ]
                                })

                                // push the new message to idling imap clients
                                notifyNewMessage(mailAccount._id, inbox, insertResult?.uid).catch(err => {
                                    console.warn('IMAP notify for new message failed', err.message)
                                })

                                const contentType = data.headers.get('content-type') || {}

                                // spam stays in Junk: forwarded, it would come from this server and harm its reputation (Gmail)
                                if (mailAccount.redirect && !isSpam && contentType?.params?.[`report-type`] !== 'delivery-status') {

                                    // send email
                                    const transporter = nodemailerDirectTransport({
                                        name: `mail.${mailAccount.host}`,
                                        getSocket: getIpv4Socket
                                    })

                                    const transporterResult = nodemailer.createTransport(transporter)

                                    const recipients = mailAccount.redirect.split(',')


                                    let replyTo = data?.from?.value && data.from.value.length > 0 ? data.from.value[0] : {}

                                    for (const rcpt of recipients) {
                                        console.log('onData send forward', rcpt, replyTo)

                                        const message = {
                                            /* cc: data.cc,
                                             bcc: data.bcc,*/
                                            /*envelope: {
                                                from: `<${replyTo.address}>`,
                                                to: rcpt
                                            },*/
                                            inReplyTo: data.messageId,
                                            replyTo: replyTo.address,
                                            from: `${mailAccount.username}@${mailAccount.host}`,
                                            to: rcpt,
                                            subject: `${data.subject}`,
                                            text: data.text, //'Plaintext version of the message'
                                            html: data.html,
                                            attachments: data.attachments,
                                            dkim: settings.dkim
                                        }

                                        try {
                                            const info = await transporterResult.sendMail(message)
                                            logUndelivered(db, context, info, {forward: true, fromMail, recipients: [rcpt], subject: data.subject, messageId: data.messageId})
                                        } catch (error) {
                                            console.log(`error forward email to ${rcpt.address} from ${mailAccount.username}@${mailAccount.host}`)
                                            console.log(error)
                                            await GenericResolver.createEntity(db, {context: context}, 'Log', {
                                                location: 'mailserver',
                                                type: 'smtpErrorForward',
                                                message: error.message,
                                                // no message content in the log
                                                meta: {error, fromMail, recipients: [rcpt], subject: data.subject, messageId: data.messageId}
                                            })
                                            return endWithError(error)
                                        }
                                    }

                                }
                            }
                        } else {
                            console.warn(`no mail account for`, data?.to?.text)
                            return endWithError({message:`no mail account for ${data?.to?.text}`,code:551})
                        }
                    }
                    callback(null, "Message queued")
                })
                })

            }
        })
        serverPorts[port].on("error", async (err) => {
            console.log("SMTP Error", err)
            if (err?.skipLog || err?.message?.startsWith('Only connections for ')) {
                return
            }
            // A client that drops or times out the TCP connection (scanners,
            // aborted handshakes) is noise, not a server problem.
            if (NOISE_ERROR_CODES.has(err?.code)) {
                return
            }
            if (Number(port) === MX_PORT && MX_NOISE_ERROR_CODES.has(err?.code)) {
                return
            }
            try {
                await GenericResolver.createEntity(db, {context}, 'Log', {
                    location: 'mailserver',
                    type: 'smtpConnectionError',
                    message: err.message,
                    meta: {
                        code: err.code,
                        remoteAddress: err.remoteAddress,
                        stage: err.meta?.stage,
                        tlsProtocol: err.meta?.tlsProtocol,
                        port
                    }
                })
            } catch (e) {
                console.error('failed to log smtp connection error', e)
            }
        })
        serverPorts[port].listen(port)
    }
}


const stopListening = () => {

}

export default {startListening, stopListening}
