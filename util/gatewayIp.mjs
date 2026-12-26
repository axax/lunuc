// util/gatewayIp.mjs
//
// Resolves and caches the server's public ip.
//
// Fixes over the previous version:
//   - errors are no longer cached forever: a lookup failure at startup
//     used to pin GATEWAY_IP to '127.0.0.1' until the next restart,
//     silently disabling the gateway exemption in the request pipeline.
//     Failures now return the fallback WITHOUT caching it and retry on
//     the next call (with a short backoff so a dead ip service cannot
//     be hammered on every request).
//   - concurrent first calls share one in-flight lookup instead of each
//     starting their own external request.
//   - successful values refresh softly after a ttl (public ip changes
//     are rare on a vps with a static ip, but the refresh is free).

import network from 'network'

const SUCCESS_TTL_MS = 3600000  // re-check once per hour
const FAILURE_BACKOFF_MS = 30000 // retry failed lookups after 30s at most
// more than all services need to fail (4 x 10s to connect). Without it, a service that accepts the
// connection but never answers would block every further lookup until the next restart
const LOOKUP_TIMEOUT_MS = 60000

let cachedIp = null
let cacheExpires = 0
let failedUntil = 0
let inFlight = null

const getPublicIpAsPromise = () => {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({error: new Error('timeout')}), LOOKUP_TIMEOUT_MS)
        network.get_public_ip(function (error, ip) {
            clearTimeout(timer)
            resolve({error, ip})
        })
    })
}

// failure backoff: do not hit the external service on every request
// while it is down - keep serving the last known ip (or the fallback)
const isLookupDue = () => {
    const now = Date.now()
    return (!cachedIp || now >= cacheExpires) && now >= failedUntil
}

const lookup = () => {
    // deduplicate concurrent lookups (e.g. request burst at startup)
    if (!inFlight) {
        inFlight = (async () => {
            try {
                const response = await getPublicIpAsPromise()
                if (!response.error && response.ip) {
                    cachedIp = response.ip
                    cacheExpires = Date.now() + SUCCESS_TTL_MS
                    failedUntil = 0
                } else {
                    // do NOT cache the failure as a value - keep the previous
                    // ip if we ever had one, retry after the backoff
                    console.warn('gatewayIp: public ip lookup failed', response.error?.message || response.error)
                    failedUntil = Date.now() + FAILURE_BACKOFF_MS
                }
            } catch (e) {
                console.warn('gatewayIp: public ip lookup threw', e.message)
                failedUntil = Date.now() + FAILURE_BACKOFF_MS
            } finally {
                inFlight = null
            }
        })()
    }
    return inFlight
}

// waits for the lookup if the ip is unknown or older than the ttl
export const getGatewayIp = async (forced) => {
    if (forced || isLookupDue()) {
        await lookup()
    }
    return cachedIp || '127.0.0.1'
}

// never waits, for every page request: the external service needs about half a second, or much longer
// if it has a problem. An unknown or old ip is looked up in the background, until then the last known
// one (or the fallback) is returned
export const getKnownGatewayIp = () => {
    if (isLookupDue()) {
        lookup()
    }
    return cachedIp || '127.0.0.1'
}
