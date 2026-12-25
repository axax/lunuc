import {AsyncLocalStorage} from 'async_hooks'
import Util from './index.mjs'
import {ipBlockKey} from './loginBlocker.mjs'
import {clientAddress} from '../../util/host.mjs'
import {isTemporarilyBlocked} from '../../server/util/requestBlocker.mjs'
import {CAPABILITY_MANAGE_SAME_GROUP} from '../../util/capabilities.mjs'

/*
 The forms of a page send their mails in a method of the serverScript (cmsServerMethod): usually one to the site
 and a copy to the address the visitor has entered. Mails to entered addresses are limited per visitor, so a form
 can't be used to send mails to everybody. Never limited: mails to any other address (the site gets every
 message) and users with manage_same_group (staff of a site, not everybody who has signed up).
 */
const LIMIT = {requestTimeInMs: 600000, requestPerTime: 30, requestBlockForInMs: 600000}
const MAX_ADDRESS_LENGTH = 1000

const pageMethodContext = new AsyncLocalStorage()

/** runs fn (and everything it awaits) as method of a page: args are the values from the browser */
export const runPageMethod = ({req, args}, fn) => pageMethodContext.run({req, args}, fn)

/** true in a method of a page and everything it awaits */
export const isPageMethod = () => !!pageMethodContext.getStore()

const isEntered = (value, address) => {
    if (typeof value === 'string') {
        return value.length <= MAX_ADDRESS_LENGTH && value.toLowerCase().includes(address)
    }
    return !!value && typeof value === 'object' && Object.values(value).some(v => isEntered(v, address))
}

export const isPageMailBlocked = async (db, recipients) => {
    const method = pageMethodContext.getStore()
    if (!method) {
        return false
    }
    const {req, args} = method
    const ip = clientAddress(req)
    const entered = ip ? recipients.filter(address => isEntered(args, address.toLowerCase())) : []
    if (entered.length === 0 || await Util.userHasCapability(db, req.context, CAPABILITY_MANAGE_SAME_GROUP)) {
        return false
    }
    // every address counts, also the ones after the limit was reached
    return entered.map(() => isTemporarilyBlocked({...LIMIT, key: 'pageMail-' + ipBlockKey(ip)})).includes(true)
}
