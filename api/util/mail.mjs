import Util from './index.mjs'
import Hook from '../../util/hook.cjs'
import nodemailer from 'nodemailer'
import {replacePlaceholders} from '../../util/placeholders.mjs'
import nodemailerDirectTransport from 'nodemailer-direct-transport'
import {isString} from '../../client/util/json.mjs'
import {CAPABILITY_ADMIN_OPTIONS} from '../../util/capabilities.mjs'
import {isPageMailBlocked} from './pageMailLimit.mjs'

// nodemailer reads `path` (local file or url) and `href` of attachments itself. Public forms pass
// attachments that come from the browser -> without a check anybody could get server files
// (e.g. /etc/...) or internal urls mailed to them. Allowed for everybody: content and data: uris.
const isDataUri = (value) => isString(value) && /^data:/i.test(value.trim())
// content and raw can be objects with path / href as well: {content: {path: '/etc/…'}}
const isSet = (value) => value !== undefined && value !== null
const hasSource = (value) => !!value && typeof value === 'object' && (isSet(value.path) || isSet(value.href))
export const isUnsafeSource = (part) => !!part && typeof part === 'object' &&
    ((isSet(part.path) && !isDataUri(part.path)) || isSet(part.href) || hasSource(part.content) || hasSource(part.raw))

/**
 * removes attachments with a file path / url, unless the caller is trusted (server code that built
 * the paths itself: trustedAttachments=true) or the user has admin_options
 */
export const sanitizeAttachments = async (db, context, attachments, trusted) => {
    if (!attachments) {
        return attachments
    }
    const list = Array.isArray(attachments) ? attachments : [attachments]
    // performance: capability only checked if there is something to check
    if (trusted || !list.some(isUnsafeSource)) {
        return list
    }
    if (context && context.id && await Util.userHasCapability(db, context, CAPABILITY_ADMIN_OPTIONS)) {
        return list
    }
    return list.filter(attachment => {
        if (isUnsafeSource(attachment)) {
            console.warn('sendMail: attachment with path/href removed (not allowed for this user)', attachment && attachment.filename)
            return false
        }
        return true
    })
}

// which renderer produced the html of a mail template: "chrome" (isolated) or "node"
const RENDERER_HEADER = 'X-Lunuc-Renderer'

// headers of nodemailer: object or array of {key, value}. An existing header with this name is replaced
const setHeader = (headers, name, value) => {
    const isOther = key => String(key).toLowerCase() !== name.toLowerCase()
    if (Array.isArray(headers)) {
        return [...headers.filter(header => isOther(header?.key)), {key: name, value}]
    }
    return {...Object.fromEntries(Object.entries(headers || {}).filter(([key]) => isOther(key))), [name]: value}
}

// Mails with the same smtp settings share up to 5 connections. One connection + login per mail ran into the limits
// of the mail server when many mails were sent at once (e.g. job mails), most of them were refused and lost.
// Further mails wait for a free connection. An unused connection is closed after 5s
const SMTP_POOL_OPTIONS = {pool: true, maxConnections: 5, idleTimeout: 5000}
const smtpPools = new Map()

const getSmtpPool = (options) => {
    // all options incl. the changes of beforeMailSend hooks -> other settings never share a connection
    const key = JSON.stringify(options)
    let pool = smtpPools.get(key)
    if (!pool) {
        pool = nodemailer.createTransport({...options, ...SMTP_POOL_OPTIONS})
        // no connection left -> don't keep pools of settings that may not be used anymore
        pool.once('clear', () => smtpPools.delete(key))
        smtpPools.set(key, pool)
    }
    return pool
}

// text part of a mail without an own text. Blocks end with a line break and table cells with a space, otherwise
// the words next to a tag are glued together ("info@example.chDieses Mail")
const HTML_TAGS = /<(script|style)\b[^<]*(?:(?!<\/\1>)<[^<]*)*<\/\1>|<(\/?br|hr|\/(?:p|div|tr|table|li|ul|ol|h[1-6]|title|section|article|header|footer|blockquote|pre))\b[^>]*>|<(\/t[dh])\b[^>]*>|<[^>]+>/gi
const htmlToText = (html) => html
    .replace(HTML_TAGS, (tag, raw, block, cell) => block ? '\n' : cell ? ' ' : '')
    .split('\n').map(line => line.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()

/*
 A very basic implementation for sending emails
 it uses the mail settings from the global key value store
 */

export const sendMail = async (db, context, {settings, recipient, cc, from, fromName, replyTo, subject, body, html, text, slug, headerList, headers, attachments, trustedAttachments, req}) => {

    // recipient (and cc) can be a single address or a list separated by comma / semicolon
    const toAddressList = (value) => (Array.isArray(value) ? value : String(value || '').split(/[,;]/))
        .map(address => String(address).trim()).filter(Boolean)

    const recipients = toAddressList(recipient)
    if (recipients.length === 0 || !recipients.every(address => Util.validateEmail(address))) {
        return {error: `Recipient ${recipient} is not valid`}
    }

    attachments = await sanitizeAttachments(db, context, attachments, trustedAttachments)
    // html/text can also be {path}/{href} objects in nodemailer -> only strings from here on
    if (html && !isString(html)) html = undefined
    if (text && !isString(text)) text = undefined

    const ccRecipients = toAddressList(cc)
    if (!ccRecipients.every(address => Util.validateEmail(address))) {
        return {error: `Cc ${cc} is not valid`}
    }

    if (await isPageMailBlocked(db, [...recipients, ...ccRecipients])) {
        return {error: 'Too many requests. Please try again later.'}
    }

    let mailSettings
    if (settings) {
        if(settings.extendDefault){
            const values = await Util.keyValueGlobalMap(db, context, ['MailSettings'])
            mailSettings = Object.assign({},values.MailSettings,settings)
        }else {
            mailSettings = settings
        }
    } else {
        const values = await Util.keyValueGlobalMap(db, context, ['MailSettings'])

        mailSettings = values.MailSettings
        if (!mailSettings) {
            throw new Error('Mail settings are missing. Please add MailSettings as a global value')
        }
    }

    let finalHtml
    if (slug && 'undefined' != typeof (Hook.hooks['cmsTemplateRenderer']) && Hook.hooks['cmsTemplateRenderer'].length) {

        if(html && !context.html){
            // pass it as context to the template
            context.html = html
        }

        // filled by the renderer: {renderer: 'chrome' | 'node'}
        const renderInfo = {}
        try {
            finalHtml = await Hook.hooks['cmsTemplateRenderer'][0].callback({
                context,
                db,
                recipient,
                subject,
                body,
                slug,
                req,
                renderInfo
            })
        }catch (e){
            console.error(`sendMail: rendering template "${slug}" failed: ${e.message}`)
            // the mail is not sent -> Log entry (extensions/log). meta without the body: it can contain passwords / tokens
            Hook.call('OnMailError', {
                db, context, error: e, location: 'sendMail',
                meta: {slug, to: recipients.join(', '), subject, renderError: true}
            })
            // renderError: not the fault of the recipient (newsletter: no bounce)
            return {error: e.message, renderError: true}
        }
        if (renderInfo.renderer) {
            headers = setHeader(headers, RENDERER_HEADER, renderInfo.renderer)
        }

        finalHtml = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
    <meta name="x-apple-disable-message-reformatting" />
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="color-scheme" content="light dark">
    <meta name="supported-color-schemes" content="light dark">
    <title>${subject}</title>
</head>
<body>
${finalHtml}
  </body>
</html>    
`


    } else if (html) {
        finalHtml = html
    } else if (body && body.html) {
        finalHtml = replacePlaceholders(body.html, body)
    } else if (body) {
        finalHtml = body
    }

    let fromFinal = from || mailSettings.from

    // fromName replaces the name of the sender, also when it already has one ("Name <address>",
    // e.g. MailSettings.from) - before, fromName was ignored then
    const fromNameClean = fromName ? String(fromName).replace(/[\r\n"\\<>]/g, ' ').trim() : ''
    if (fromNameClean && fromFinal) {
        const bracket = fromFinal.match(/<([^<>]+)>\s*$/)
        fromFinal = `"${fromNameClean}" <${bracket ? bracket[1].trim() : fromFinal.trim()}>`
    }

    let replyToFinal = replyTo

    if(!replyToFinal && settings && settings.replyTo){
        replyToFinal = replacePlaceholders(settings.replyTo, body)
    }
    if(!replyToFinal && mailSettings && mailSettings.replyTo){
        replyToFinal = mailSettings.replyTo
    }

    // body/template may result in an object ({path} would be read by nodemailer) -> strings only
    if (finalHtml && !isString(finalHtml)) {
        finalHtml = ''
    }
    let finalText = isString(text)?text.trim():''
    if(!finalText){
        finalText = htmlToText(finalHtml)
    }else{
        finalText = replacePlaceholders(finalText, body)
    }

    const message = {
        replyTo: replyToFinal,
        from: fromFinal,
        to: recipients.join(', '),
        cc: ccRecipients.length ? ccRecipients.join(', ') : undefined,
        subject: subject,
        text: finalText, //'Plaintext version of the message'
        html: finalHtml,
        attachments,
        headers,
        list: headerList
    }

    let mailResponse

    let currentMailSettings = mailSettings
    while (true) {
        if (currentMailSettings.useSecond && currentMailSettings.second) {
            currentMailSettings = currentMailSettings.second
        }
        try {
            let transporter
            if(currentMailSettings.directTransport){
                transporter = nodemailerDirectTransport(currentMailSettings)
                if(currentMailSettings.dkim) {
                    message.dkim = currentMailSettings.dkim
                }
            }else {
                transporter = {
                    service: currentMailSettings.service,
                    debug: currentMailSettings.debug || false,
                    logger: currentMailSettings.logger || false,
                    host: currentMailSettings.host,
                    port: currentMailSettings.port,
                    secure: !!currentMailSettings.secure,
                    auth: {
                        user: currentMailSettings.user,
                        pass: currentMailSettings.password
                    },
                    dkim: currentMailSettings.dkim,
                    tls: {
                        // do not fail on invalid certs
                        rejectUnauthorized: false,
                        // tls options from MailSettings (e.g. minVersion, ciphers) override the defaults
                        ...currentMailSettings.tls
                    },
                    requireTLS: !!currentMailSettings.requireTLS,
                    connectionTimeout: currentMailSettings.connectionTimeout || 120000,
                    socketTimeout: currentMailSettings.socketTimeout || 1220000
                }
            }


            if (currentMailSettings.returnPath) {
                message.envelope = {
                    from: currentMailSettings.returnPath,
                    to: recipients.concat(ccRecipients)
                }
            }else{
                delete message.envelope
            }

            Hook.call('beforeMailSend', {db, context, slug, message, transporter, req})

            const transporterResult = currentMailSettings.directTransport ?
                nodemailer.createTransport(transporter) : getSmtpPool(transporter)
            mailResponse = await transporterResult.sendMail(message)

            break
        } catch (e) {
            // recipient/subject/slug so the error can be assigned to a mail (e.g. attachment url failed)
            console.error(`sendMail Error (to: ${message.to}, subject: ${subject}, slug: ${slug})`, e)
            mailResponse = e
            if (currentMailSettings.second && currentMailSettings.useSecond!==false) {
                currentMailSettings = currentMailSettings.second
            } else {
                break
            }
        }
    }

    if (mailResponse instanceof Error) {
        // only after the final attempt (incl. fallback settings) -> extensions/log writes a Log entry
        Hook.call('OnMailError', {
            db, context, error: mailResponse, location: 'sendMail',
            meta: {
                slug, to: message.to, cc: message.cc, subject: message.subject,
                // only name/url of attachments (content can be big)
                attachments: message.attachments && message.attachments.map(a => ({
                    filename: a.filename,
                    path: isString(a.path) && !isDataUri(a.path) ? a.path : undefined
                }))
            }
        })
    }
    Hook.call('mailSent', {db, context, slug, mailResponse, req, message})
    return mailResponse
}

