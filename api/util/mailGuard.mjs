import Util from './index.mjs'
import {getHostFromHeaders} from '../../util/host.mjs'

/*
 Mails sent from the browser (graphql sendMail, e.g. core/contact_form) by users without admin_options.
 Without login too, so the rules keep the api from being misused - without changing what the forms of a
 site send:
   - only from the own website: a browser request of another site (Origin / Referer of another host) is
     refused - a request without these headers (server, script) is let through
   - from: only an address of the own domain or of the sender of the MailSettings, otherwise the sender of
     the MailSettings is used (a form on kunde.ch may send as info@kunde.ch, not as ceo@bank.ch)
   - fromName: name of the visitor (e.g. contact form) - no line breaks, quotes, <, > or @, max. 60 chars
   - slug: no template. It is rendered on the server with the values of the browser and may read data
     (e.g. of the id in the body) - templates are for server code, signUp ... and users with admin_options
 */

const siteName = host => String(host || '').toLowerCase().replace(/^www\./, '')
const sameSite = (a, b) => {
    a = siteName(a)
    b = siteName(b)
    return !!a && !!b && (a === b || a.endsWith('.' + b) || b.endsWith('.' + a))
}
// domain of "info@kunde.ch" or "Name <info@kunde.ch>"
const addressDomain = address => {
    const match = String(address || '').match(/@([^\s>]+)\s*>?\s*$/)
    return match ? match[1].toLowerCase() : ''
}
export const cleanFromName = name => String(name || '').replace(/[\r\n<>"@\\]/g, ' ').replace(/\s+/g, ' ').trim().substring(0, 60)

/**
 * from / fromName of a mail whose sender comes from the browser (rules see above).
 * @returns {from, fromName}
 */
export const guardMailSender = async (db, context, host, {from, fromName}) => {
    if (from) {
        let allowed = sameSite(addressDomain(from), host)
        if (!allowed) {
            const settings = (await Util.keyValueGlobalMap(db, context, ['MailSettings'])).MailSettings
            allowed = !!settings && sameSite(addressDomain(from), addressDomain(settings.from))
        }
        if (!allowed) {
            console.warn(`sendMail: from ${from} is not an address of ${host} - the sender of the MailSettings is used`)
            from = undefined
        }
    }
    return {from, fromName: cleanFromName(fromName) || undefined}
}

/** @returns {data} the values to send, or {error} */
export const guardBrowserMail = async (db, context, req, data) => {
    const host = getHostFromHeaders(req && req.headers)
    const headers = (req && req.headers) || {}

    const source = headers.origin || headers.referer
    if (source && host) {
        let sourceHost
        try {
            sourceHost = new URL(source).hostname
        } catch (e) {
        }
        if (!sameSite(sourceHost, host)) {
            console.warn(`sendMail refused: request from ${source} for host ${host}`)
            return {error: 'Mails can only be sent from the own website.'}
        }
    }

    if (data.slug) {
        console.warn(`sendMail refused: template ${data.slug} from the browser (host ${host})`)
        return {error: 'Mails with a template can only be sent by an administrator.'}
    }

    return {data: {...data, ...await guardMailSender(db, context, host, data)}}
}
