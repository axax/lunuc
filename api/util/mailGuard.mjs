import Util from './index.mjs'
import {getHostFromHeaders} from '../../util/host.mjs'
import {getHostRules, getBestMatchingHostRule} from '../../util/hostrules.mjs'

/*
 Mails sent from the browser (graphql sendMail, e.g. core/contact_form) by users without admin_options.
 Without login too, so the rules keep the api from being misused - without changing what the forms of a
 site send:
   - only from the own website: a browser request of another site (Origin / Referer of another host) is
     refused - a request without these headers (server, script) is let through
   - from: only an address of the own domain or of the sender of the MailSettings, otherwise the sender of
     the MailSettings is used (a form on kunde.ch may send as info@kunde.ch, not as ceo@bank.ch)
   - fromName: name of the visitor (e.g. contact form) - no line breaks, quotes, <, > or @, max. 60 chars
   - slug: no template of another site (a page under the slugContext of another hostrule); shared
     templates (e.g. core/...) and those of the own site stay possible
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

const ruleOf = entry => entry && (entry.hostrule || entry)
const inContext = (slug, context) => typeof context === 'string' && context !== '' && (slug === context || slug.startsWith(context + '/'))

const slugOfOtherSite = (slug, host) => {
    const own = ruleOf(getBestMatchingHostRule(host, false, true)) || {}
    const fallback = own.slugFallback && own.slugFallback.constructor === Object ? own.slugFallback : {}
    const ownContexts = [own.slugContext, ...(Array.isArray(fallback.slugContexts) ? fallback.slugContexts : [])]
    if (ownContexts.some(context => inContext(slug, context))) return false
    return Object.values(getHostRules(false) || {}).some(entry => inContext(slug, (ruleOf(entry) || {}).slugContext))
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

    const result = {...data}

    if (result.slug) {
        const slug = String(result.slug).replace(/^\/+/, '')
        if (slugOfOtherSite(slug, host)) {
            console.warn(`sendMail refused: template ${slug} belongs to another site (host ${host})`)
            return {error: `Template ${slug} doesn't exist`}
        }
    }

    if (result.from) {
        let allowed = sameSite(addressDomain(result.from), host)
        if (!allowed) {
            const settings = (await Util.keyValueGlobalMap(db, context, ['MailSettings'])).MailSettings
            allowed = !!settings && sameSite(addressDomain(result.from), addressDomain(settings.from))
        }
        if (!allowed) {
            console.warn(`sendMail: from ${result.from} is not an address of ${host} - the sender of the MailSettings is used`)
            delete result.from
        }
    }

    if (result.fromName !== undefined) {
        result.fromName = cleanFromName(result.fromName) || undefined
    }
    return {data: result}
}
