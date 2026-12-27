import React, {useState, useLayoutEffect} from 'react'
import Util from '../util/index.mjs'
import Hook from '../../util/hook.cjs'
import {deepMerge} from "../../util/deepMerge.mjs";


const NetworkStatus = {
    ready: 7,
    error: 8
}
const RequestType = {
    query: 1,
    mutate: 2
}
const RETRYABLE_STATUS = [502, 503, 504, 512]

const CACHE_FIRST = 'cache-first'

// window.performance is missing in old browsers (e.g. Safari 5.1) - an unguarded performance.now()
// throws there and every request fails (-> redirect to the 404 page)
const now = () => typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()

let GRAPHQL_URL, GRAPHQL_WS_URL

export let SSR_FETCH_CHAIN = {}

export const getGraphQlUrl = () => {
    if (!GRAPHQL_URL) {
        if (_app_.graphqlOptions) {
            GRAPHQL_URL = _app_.graphqlOptions.url
        } else {
            // host: with the port, but only if it is not the default port (80 / 443)
            GRAPHQL_URL = `${window.location.protocol}//${window.location.host}/graphql`
        }
    }
    return GRAPHQL_URL
}

export const getGraphQlWsUrl = () => {
    if (!GRAPHQL_WS_URL) {
        if (_app_.graphqlOptions) {
            GRAPHQL_WS_URL = _app_.graphqlOptions.wsUrl
        } else {
            GRAPHQL_WS_URL = (window.location.protocol === 'https:' ? 'wss' : 'ws') + `://${window.location.host}/lunucws`
        }
    }
    return GRAPHQL_WS_URL
}

export const setGraphQlOptions = ({url}) => {
    GRAPHQL_URL = url
}

// Loading counter middleware
let loadingCounter = 0

// loading: true = a request starts, false = it is finished. Only the first start and the last end are dispatched
function countLoader(loading) {
    loadingCounter += loading ? 1 : -1
    if (loadingCounter === (loading ? 1 : 0) && _app_.dispatcher) {
        _app_.dispatcher.dispatch({type: 'NETWORK_STATUS', payload: {loading}})
    }
}


/* Websocket */
let wsCurrentConnection, subscribeCount = 0, openWsSubscription = [], sharedKeyIdMap = {}

const isConnected = ws => ws && ws.readyState === 1

const findWsSubscription = id => openWsSubscription.find(f => f.id === id)

const startWsSubscription = ({id, payload}) =>
    wsCurrentConnection.send(JSON.stringify({type: 'start', clientId: _app_.clientId, id, payload}))

const createWsSubscription = (id, subId, payload, next) => {
    const withSameId = findWsSubscription(id)

    if (withSameId) {
        withSameId.nexts[subId] = next
    } else {
        openWsSubscription.push({
            id,
            payload,
            nexts: {[subId]: next}
        })

        if (isConnected(wsCurrentConnection)) {
            startWsSubscription({id, payload})
        }
    }
}

const removeWsSubscription = (id, subId) => {
    const sub = findWsSubscription(id)
    if (sub) {
        delete sub.nexts[subId]

        if (Object.keys(sub.nexts).length > 0) {
            return false
        }
        openWsSubscription.splice(openWsSubscription.indexOf(sub), 1)
    }

    if (isConnected(wsCurrentConnection)) {
        wsCurrentConnection.send(`{"type":"stop","id":${id}}`)
    } else {
        console.log('ws connection not ready')
    }

    return true
}

let setUpWsWasCalled = false
// reconnect after a closed connection (e.g. api restart during a system update): first after 1s,
// then with growing delay up to 30s. wsWasOpen: the next open is a reconnect (-> hook below)
const WS_RECONNECT_MIN_MS = 1000, WS_RECONNECT_MAX_MS = 30000
let wsReconnectDelay = WS_RECONNECT_MIN_MS, wsWasOpen = false, wsManualReconnect = false
const setUpWs = () => {
    if (!setUpWsWasCalled && !_app_.ssr && !window._disableWsConnection) {
        setUpWsWasCalled = true
        try {
            wsCurrentConnection = new WebSocket(getGraphQlWsUrl(), ['graphql-ws'])

            wsCurrentConnection.onopen = () => {
                wsCurrentConnection.send('{"type":"connection_init","payload":{}}')

                openWsSubscription.forEach(startWsSubscription)

                wsReconnectDelay = WS_RECONNECT_MIN_MS
                // events sent while the connection was down are lost - apps load what they show again.
                // Not for reconnectWs(): the caller loads again itself
                if (wsWasOpen && !wsManualReconnect) {
                    Hook.call('ApiClientWsReconnected', {})
                }
                wsWasOpen = true
                wsManualReconnect = false

                return false
            }
            wsCurrentConnection.onerror = error => {
                console.log(`WebSocket error: ${error}`)
            }

            wsCurrentConnection.onclose = () => {
                console.log(`WebSocket closed. Try to reconnect in ${wsReconnectDelay / 1000} seconds`)
                setUpWsWasCalled = false
                // a failed manual reconnect: the next (automatic) one has to report the gap again
                wsManualReconnect = false
                setTimeout(setUpWs, wsReconnectDelay)
                wsReconnectDelay = Math.min(wsReconnectDelay * 2, WS_RECONNECT_MAX_MS)
            }

            wsCurrentConnection.addEventListener('message', (e) => {
                const msg = JSON.parse(e.data)
                if (msg.payload) {
                    Hook.call('ApiClientWsResponse', {payload: msg.payload})

                    const sub = findWsSubscription(msg.id)
                    if (sub) {
                        Object.keys(sub.nexts).forEach(subId => sub.nexts[subId](msg.payload))
                    }
                }
            }, false)

        } catch (e) {
            console.warn('WS might not work', e)
        }
    }
}

const setUpWsIfNeeded = (data) => {
    if (data && data.cmsPage && data.cmsPage.subscriptions) {
        setUpWs()
    }
}

const getHeaders = (lang, headersExtra = {}) => {
    const headers = {
        'Content-Language': lang || _app_.lang,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'x-client-id': _app_.clientId,
        ...headersExtra
    }

    const token = Util.getAuthToken()
    if (token) {
        headers['Authorization'] = token
    }
    if (_app_.session) {
        // x-session is only set when USE_COOKIES is false
        headers['x-session'] = _app_.session
    }

    return headers
}

export const getCacheKey = ({query, variables = {}, lang = _app_.lang, userId = _app_.user?._id}) => {
    const {slug, ...rest} = variables
    return (slug !== undefined ? slug + '|' : query) + lang + (userId ? '-' + userId + '-' : '') + Object.keys(rest).filter(key => rest[key]).sort().map(key => key + '-' + rest[key]).join('|')
}

const getFetchMore = ({prevData, type, query, variables, fetchPolicy}) => {
    return (opt) => {
        finalFetch({type, query, variables: {...variables, ...opt.variables}, fetchPolicy}).then((fetchMoreResult) => {
            opt.updateQuery(prevData, {fetchMoreResult: fetchMoreResult.data})
        }).catch((e) => {
            console.log(e)
            opt.updateQuery(e)
        })
    }
}

const FETCH_BY_ID = {}

export const clearFetchById = (id) => {
    if (FETCH_BY_ID[id]) {
        console.log(`abort fetch with id ${id}`)
        FETCH_BY_ID[id].abort("clearFetchById")
        delete FETCH_BY_ID[id]
    }
}

const FETCHING_BY_CACHEKEY = {}
// data loaded with client.preload that no component has used yet, see useQuery
const PRELOADED = {}

// silent: errors are only passed to the caller (rejected), no global error message (e.g. polling while the api restarts)
export const finalFetch = ({type = RequestType.query, cacheKey, id, timeout, query, variables, hiddenVariables, fetchPolicy = CACHE_FIRST, lang, headersExtra, retries = 1, silent = false}) => {

    if (!query) {
        console.error('query is missing in finalFetch')
        return
    }

    if (!cacheKey && type === RequestType.query) {
        cacheKey = getCacheKey({query, variables, lang})
    }

    // Prevent duplicate in-flight requests for the same cache key.
    // The returned promise is SHARED between all callers, so it must not be
    // aborted by whoever happens to go away first (see _release below).
    if (cacheKey && FETCHING_BY_CACHEKEY[cacheKey]) {
        const shared = FETCHING_BY_CACHEKEY[cacheKey]
        shared._refCount++
        return shared
    }

    const controller = new AbortController()

    if (id) {
        clearFetchById(id)
        FETCH_BY_ID[id] = controller
    }

    // Default-Timeout je nach Request-Typ ableiten:
    // - explizit gesetzter timeout (auch 0 = disabled) hat immer Vorrang
    // - Queries ohne expliziten timeout -> 60s (idempotent, werden notfalls retried)
    // - Mutations ohne expliziten timeout -> disabled. Mutations sind nicht
    //   idempotent und werden NIE retried; ein harter 60s-Abbruch riskiert hier
    //   nur Datenverlust (z.B. grosse CMS-Templates, die >60s zum Upload brauchen).
    const effectiveTimeout = timeout !== undefined
        ? timeout
        : (type === RequestType.mutate ? 0 : 60000)

    // timeout=0 -> disabled. Gilt über alle Versuche hinweg.
    const timeoutId = effectiveTimeout > 0
        ? setTimeout(() => {
            controller._timeout = true
            controller.abort('timeout')
        }, effectiveTimeout)
        : null

    // Diagnose über ALLE Versuche: der Timeout läuft ab Request-Start, nicht pro Versuch.
    // Ohne diese Werte sah ein Timeout nach Retry wie ein 476ms-Timeout aus.
    const requestStart = now()
    let attempts = 0
    let firstError = null

    // War die Seite während des Requests im Hintergrund (oder das Gerät im Ruhezustand)?
    // Dann hängen Requests und Timer "verschlafen" - ein Timeout/Netzwerkfehler ist dann
    // kein Backend-Problem.
    // Auf dem Server (SSR) gibt es nur einen Dummy (global.document in api/index.mjs) ohne Event-API
    const hasDocumentEvents = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    let wasHidden = hasDocumentEvents && document.visibilityState === 'hidden'
    const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden') wasHidden = true
    }
    if (hasDocumentEvents) {
        document.addEventListener('visibilitychange', onVisibilityChange)
    }

    const finalizeRequest = () => {
        if (timeoutId !== null) clearTimeout(timeoutId)
        if (cacheKey) delete FETCHING_BY_CACHEKEY[cacheKey]
        if (hasDocumentEvents) {
            document.removeEventListener('visibilitychange', onVisibilityChange)
        }
    }

    // RETRY: kurzer Backoff (mit etwas Jitter, damit nicht alle Clients gleichzeitig retrien)
    const RETRY_BACKOFF = 400 + Math.floor(Math.random() * 200)

    const promise = new Promise((resolve, reject) => {

        const fetchMoreOf = prevData => getFetchMore({prevData, fetchPolicy, variables, type, query})
        const rejectWith = (error, aborted) => reject({error, loading: false, networkStatus: NetworkStatus.error, aborted})
        const addError = (key, msg, meta) => {
            if (!silent) _app_.dispatcher.addError({key, msg, meta})
        }

        // Cache-Check läuft nur einmal, nicht pro Versuch.
        if (type === RequestType.query && fetchPolicy === CACHE_FIRST) {
            const fromCache = client.readQuery({cacheKey})
            if (fromCache) {
                finalizeRequest()
                resolve({
                    data: fromCache,
                    loading: false,
                    networkStatus: NetworkStatus.ready,
                    fetchMore: fetchMoreOf(fromCache)
                })
                setUpWsIfNeeded(fromCache)
                return
            }
        }

        const body = JSON.stringify({query, variables: hiddenVariables ? {...variables, ...hiddenVariables} : variables})

        const graphQlUrl = getGraphQlUrl()

        // RETRY: ein einzelner Netzwerk-Versuch. `attemptsLeft` = verbleibende
        // Wiederholungen NACH diesem Versuch. Nur Queries bekommen attemptsLeft > 0.
        const attempt = (attemptsLeft) => {

            countLoader(true)
            attempts++

            const startTime = now()   // NEU
            const headers = getHeaders(lang, headersExtra)
            const retry = (reason) => {
                if (!firstError) firstError = reason
                console.log(`finalFetch: transient error (${reason}), retry in ${RETRY_BACKOFF}ms (${cacheKey})`)
                setTimeout(() => attempt(attemptsLeft - 1), RETRY_BACKOFF)
            }

            // plain promises instead of async/await: avoids the regenerator runtime in the main bundle (IE11 build)
            if (typeof CompressionStream !== 'undefined' && body.length > 10000) {
                console.log('gzip compression enabled')
                Promise.resolve().then(() => {
                    const stream = new Blob([body]).stream()
                        .pipeThrough(new CompressionStream('gzip'))
                    return new Response(stream).arrayBuffer()
                }).then(compressed => {
                    headers['Content-Encoding'] = 'gzip'
                    return compressed
                }, e => {
                    // Fallback: unkomprimiert
                    console.warn('gzip compression failed, sending uncompressed', e)
                    return body
                }).then(send)
            } else {
                send(body)
            }

            function send(sendBody) {
                fetch(graphQlUrl, {
                    method: 'POST',
                    signal: controller.signal,
                    credentials: 'include',
                    headers,
                    body: sendBody
                }).then(r => {
                    countLoader(false)

                    if (r.ok) {
                        _app_.session = r.headers.get('x-session')
                        // the response comes from a version of the data (staging) or live is protected: shown on the page.
                        // util/dataVersion.mjs is not part of the main bundle - loaded only then (or to confirm a
                        // ?lunucVersion= link, see applyVersionFromUrl), a normal visitor never loads it
                        const dataVersion = r.headers.get('x-lunuc-version'),
                            liveProtected = r.headers.get('x-lunuc-live-protected')
                        if (dataVersion || liveProtected || _app_.confirmDataVersion) {
                            const hostVersion = r.headers.get('x-lunuc-host-version')
                            import(/* webpackChunkName: "dataversion" */ '../util/dataVersion.mjs')
                                .then(m => m.noteDataVersion(dataVersion, liveProtected, hostVersion))
                                .catch(e => console.warn('data version not loaded', e))
                        }

                        r.json().then(response => {
                            finalizeRequest()

                            if (!response.isAuth && _app_.user && _app_.user._id) {
                                _app_.dispatcher.setUser(null)
                            }

                            const result = {...response, loading: false, networkStatus: NetworkStatus.ready}
                            if (response.errors) {
                                const error = result.error = response.errors[0]
                                // handled by the caller itself with a dialog: a conflict while saving a cms page,
                                // a used media that an admin can delete anyway
                                if (error.key !== 'cms_page_conflict' && error.key !== 'media_in_use_confirm') {
                                    addError('graphql_error', error.message)
                                }
                                reject(result)
                            } else {
                                setUpWsIfNeeded(response.data)

                                if (type === RequestType.query) {
                                    result.fetchMore = fetchMoreOf(response.data)
                                    Hook.call('ApiClientQueryResponse', {response})
                                    resolve(result)
                                    if (fetchPolicy !== 'no-cache') {
                                        client.writeQuery({cacheKey, query, variables, data: response.data})
                                    }
                                } else {
                                    resolve(result)
                                }
                            }

                        }).catch(error => {
                            // JSON-Parse-Fehler: keine sinnvolle Retry-Situation -> terminal
                            finalizeRequest()
                            const intentionalAbort = controller.signal.aborted && !controller._timeout
                            rejectWith(error, intentionalAbort)

                            // Intentional abort (e.g. useQuery cleanup) while the body was still being read:
                            // r.json() then rejects with the abort reason (e.g. 'useQuery') -> fail silently.
                            if (intentionalAbort) {
                                return
                            }

                            console.error('graphql post-processing error', error, {query, variables})
                            addError('graphql_error', (error?.message || String(error)) + (error?.path ? ' (in operation ' + error.path.join('/') + ')' : ''))
                        })

                    } else {
                        const status = r.status + ' - ' + r.statusText
                        // RETRY: transiente Gateway-Fehler (502/503/504/512) -> ein Query-Retry.
                        // Diese kommen typischerweise vom Proxy, wenn der Upstream einen
                        // Keep-Alive-Socket abgerissen hat.
                        if (attemptsLeft > 0 && RETRYABLE_STATUS.indexOf(r.status) > -1) {
                            return retry(status)
                        }

                        finalizeRequest()
                        rejectWith({message: r.statusText})
                        addError('api_error', status, {query, variables})
                    }

                }).catch(error => {
                    countLoader(false)

                    const isTimeout = controller._timeout
                    const isAborted = !isTimeout && (error.name === 'AbortError' || controller.signal.aborted)
                    // Node >= 21 hat ein globales navigator ohne onLine -> nur echtes boolean auswerten
                    const nav = typeof navigator !== 'undefined' && navigator
                    const isOffline = nav && nav.onLine === false

                    // Bewusste Aborts (z.B. Unmount): nie retrien, still scheitern.
                    if (isAborted) {
                        finalizeRequest()
                        rejectWith(error, true)
                        return
                    }

                    // RETRY: transienter Netzwerkfehler ("Failed to fetch", Reset) -> ein Query-Retry.
                    // NICHT bei Timeout (Backend ist eh zu langsam) und NICHT offline (zwecklos).
                    if (attemptsLeft > 0 && !isTimeout && !isOffline) {
                        return retry((error.name ? error.name + ': ' : '') + error.message)
                    }

                    finalizeRequest()

                    const msg = isTimeout
                        ? 'Request timeout reached'
                        : isOffline
                            ? 'No network connection'
                            : `Network Error: ${error.message}`

                    rejectWith(error)

                    // Seite war im Hintergrund / Gerät schlief: kein Backend-Problem, nicht melden.
                    if (wasHidden) {
                        console.warn(`finalFetch: ${msg} while page was hidden - not reported (${cacheKey})`)
                        return
                    }

                    // Timeout-Timer feuerte deutlich vor Ablauf der echten Zeit: die Uhr wurde
                    // manipuliert (z.B. Render-Bot mit "virtual time"). Kein Backend-Problem.
                    if (isTimeout && effectiveTimeout > 0) {
                        const elapsedMs = now() - requestStart
                        if (elapsedMs < effectiveTimeout * 0.9) {
                            console.warn(`finalFetch: timeout after ${Math.round(elapsedMs)}ms of ${effectiveTimeout}ms - clock manipulated, not reported (${cacheKey})`)
                            return
                        }
                    }

                    addError('api_error', msg, {
                        query,
                        variables,
                        hiddenVariables,
                        headers,
                        name: error.name,
                        stack: error.stack,
                        graphQlUrl,
                        cacheKey,
                        // --- Zusatz-Diagnose ---
                        isTimeout,
                        isOffline,
                        requestType: type === RequestType.mutate ? 'mutation' : 'query',
                        effectiveTimeout,                              // welcher Timeout galt (0 = disabled)
                        durationMs: Math.round(now() - startTime),   // nur der letzte Versuch
                        totalDurationMs: Math.round(now() - requestStart), // seit dem ersten Versuch
                        attempts,
                        firstError,                                    // woran der erste Versuch scheiterte (bei Retry)
                        wasHidden,
                        bodySize: body.length,                         // Payload-Grösse in Bytes
                        attemptsLeft,                                  // verbleibende Retries zum Fehlerzeitpunkt
                        online: nav ? nav.onLine : null,
                        connection: nav && nav.connection
                            ? {
                                effectiveType: nav.connection.effectiveType,   // '4g', '3g', ...
                                downlink: nav.connection.downlink,             // Mbit/s
                                rtt: nav.connection.rtt                        // ms
                            }
                            : null
                    })
                })
            }
        }

        // RETRY: Mutations sind nicht idempotent -> niemals wiederholen (Doppelausführung!).
        const allowedRetries = type === RequestType.query ? retries : 0
        attempt(allowedRetries)
    })

    promise._controller = controller

    // Reference counting for shared (deduplicated) requests.
    // Every caller that returned from FETCHING_BY_CACHEKEY increments the count.
    // A caller that goes away (e.g. an unmounting component) must call _release()
    // instead of aborting the controller directly - otherwise it would cancel the
    // request other consumers are still waiting for, leaving them stuck in loading.
    // Callers that never release (client.query, fetchMore, ...) simply keep the
    // count above zero, which makes the abort conservatively not happen.
    promise._refCount = 1
    promise._release = (reason) => {
        promise._refCount--
        if (promise._refCount <= 0) {
            controller.abort(reason)
        }
    }

    if (cacheKey) {
        FETCHING_BY_CACHEKEY[cacheKey] = promise
    }

    return promise
}

export const CACHE_QUERIES = {}
// Aliases are routing information, not data: they map a cacheKey that was built
// while urlSensitiv was still unknown (and therefore still contained the url
// query params) onto the canonical, query-less cacheKey. They must survive
// clearCacheWith/clearCacheStartsWith - otherwise a component that mounted
// before urlSensitiv was known loses its connection to the canonical entry and
// never receives another update.
const CACHE_ALIASES = {}
// One cacheKey can have MULTIPLE watchers (several components rendering the same
// query/variables). Storing a single function here would silently drop all but
// the last one, and removing on unmount would kill the others as well.
const QUERY_WATCHER = {}

_app_.CACHE_QUERIES = CACHE_QUERIES
_app_.CACHE_ALIASES = CACHE_ALIASES

// key under which the data of a query is stored. Never an alias key
const getStoreKey = ({query, variables, cacheKey}) => {
    const key = cacheKey || getCacheKey({query, variables})
    return CACHE_ALIASES[key] || key
}

export const client = {
    query: ({query, variables, fetchPolicy, timeout, id, silent}) => {
        return finalFetch({id, timeout, query, variables, fetchPolicy, silent})
    },
    // load a query into the cache before the component that needs it is mounted (e.g. while its chunk is loading).
    // The variables must be the same as in the component, otherwise the cache key does not match
    preload: ({query, variables}) => {
        const cacheKey = getCacheKey({query, variables})
        if (FETCHING_BY_CACHEKEY[cacheKey] || client.readQuery({cacheKey})) {
            return
        }
        const promise = finalFetch({cacheKey, query, variables})
        promise.then(res => {
            // if a component already shares the request, there is nothing left to hand over
            if (promise._refCount === 1) {
                PRELOADED[cacheKey] = res.data
            }
        }).catch(() => {
            // already reported by finalFetch, the component requests the data itself
        })
    },
    clearCacheWith: ({start}) => {
        const clearedKeys = []
        Object.keys(CACHE_QUERIES).forEach(key => {
            if (key.startsWith(start)) {
                clearedKeys.push(key)
                delete CACHE_QUERIES[key]
            }
        })
        // NOTE: CACHE_ALIASES is intentionally left untouched here.
        return clearedKeys
    },
    writeQuery: ({query, variables, data, cacheKey}) => {
        if (data &&
            query &&
            variables &&
            data.cmsPage &&
            ['full', true].indexOf(data.cmsPage.urlSensitiv) < 0 &&
            variables.query) {

            const aliasKey = cacheKey || getCacheKey({query, variables})

            const newVariables = Object.assign({}, variables)
            delete newVariables.query
            cacheKey = getCacheKey({query, variables: newVariables})

            if (CACHE_ALIASES[aliasKey] !== cacheKey) {
                CACHE_ALIASES[aliasKey] = cacheKey
                console.log('new cacheKey with alias')
            }
        }

        cacheKey = getStoreKey({query, variables, cacheKey})

        CACHE_QUERIES[cacheKey] = data

        // Notify every watcher on the canonical key AND on every key aliasing to it.
        const payload = data.__optimistic || data
        const notified = {}
        const notify = (key) => {
            if (!key || notified[key]) return
            notified[key] = true
            const watchers = QUERY_WATCHER[key]
            if (watchers) {
                // iterate over a copy: a watcher may unsubscribe while being called
                watchers.slice().forEach(update => update(payload))
            }
        }

        notify(cacheKey)
        Object.keys(CACHE_ALIASES).forEach(aliasKey => {
            if (CACHE_ALIASES[aliasKey] === cacheKey) {
                notify(aliasKey)
            }
        })
    },
    readQuery: (options) => {
        const res = CACHE_QUERIES[getStoreKey(options)]
        return (res && res.__optimistic) || res
    },
    clearCache: (options) => {
        delete CACHE_QUERIES[getStoreKey(options)]
    },
    clearCacheStartsWith: (key) => {
        client.clearCacheWith({start: key})
    },
    addQueryWatcher: ({cacheKey, update}) => {
        if (!cacheKey || !update) {
            return
        }
        if (!QUERY_WATCHER[cacheKey]) {
            QUERY_WATCHER[cacheKey] = []
        }
        if (QUERY_WATCHER[cacheKey].indexOf(update) < 0) {
            QUERY_WATCHER[cacheKey].push(update)
        }
    },
    /**
     * removes a watcher.
     * @param {String} cacheKey
     * @param {Function} [update] the exact callback that was registered. If omitted
     *        ALL watchers for this key are removed (legacy behaviour, avoid it).
     */
    removeQueryWatcher: (cacheKey, update) => {
        const watchers = QUERY_WATCHER[cacheKey]
        if (!watchers) {
            return
        }
        if (update) {
            const idx = watchers.indexOf(update)
            if (idx >= 0) {
                watchers.splice(idx, 1)
            }
        }
        if (!update || watchers.length === 0) {
            delete QUERY_WATCHER[cacheKey]
        }
    },
    resetStore: () => {
        // a full reset (logout, language switch) also drops the routing info
        ;[CACHE_QUERIES, CACHE_ALIASES].forEach(cache => Object.keys(cache).forEach(key => delete cache[key]))
    },
    mutate: ({mutation, variables, update, optimisticResponse, silent}) => {
        const res = finalFetch({type: RequestType.mutate, query: mutation, variables, silent})

        if (update) {
            let proxy = client

            if (optimisticResponse) {
                proxy = {
                    ...client,
                    readQuery: ({query, variables, cacheKey}) => {
                        const res = CACHE_QUERIES[cacheKey || getCacheKey({query, variables})]
                        if (res) {
                            delete res.__optimistic
                        }
                        return res
                    },
                    writeQuery: ({query, variables, data, cacheKey}) => {
                        // __optimistic of the last write is already removed by proxy.readQuery
                        data = {...proxy.readQuery({query, variables, cacheKey}), __optimistic: data}
                        client.writeQuery({cacheKey, query, variables, data})
                    }
                }
                update(proxy, {data: optimisticResponse})
            }

            const done = (r) => {
                proxy.writeQuery = client.writeQuery
                update(proxy, r)
            }
            res.then((r) => {
                if (optimisticResponse) {
                    Object.keys(r.data).forEach(key => {
                        r.data[key] = {...optimisticResponse[key], ...r.data[key]}
                    })
                }
                done(r)
            }).catch((e) => {
                console.log(e)
                done(e)
            })
        }
        return res
    },
    /*
     * Opens a fresh websocket and starts all subscriptions again. For clients that know the
     * connection may be dead without a close event - e.g. a (home screen) app on iOS that was
     * suspended in the background: the socket still reports "open" but nothing arrives anymore.
     */
    reconnectWs: () => {
        if (_app_.ssr || openWsSubscription.length === 0) {
            return false
        }
        const old = wsCurrentConnection
        if (old) {
            // no automatic reconnect of the old socket (see onclose in setUpWs)
            old.onclose = null
            old.onerror = null
            try {
                old.close()
            } catch (e) {
            }
        }
        setUpWsWasCalled = false
        wsManualReconnect = true
        setUpWs()
        return true
    },
    subscribe: ({query, variables, extensions}) => {
        setUpWs()
        subscribeCount++

        const shareKey = query + (variables ? JSON.stringify(variables) : '') + (extensions ? JSON.stringify(extensions) : '')

        let id, subId
        if (sharedKeyIdMap[shareKey]) {
            id = sharedKeyIdMap[shareKey]
            subId = subscribeCount
        } else {
            subId = id = subscribeCount
            sharedKeyIdMap[shareKey] = id
        }

        return {
            subscribe: ({next}) => {
                const payload = {
                    variables,
                    query,
                    extensions,
                    lang: _app_.lang,
                    auth: Util.getAuthToken(), // auth is only set when USE_COOKIES is false
                    session: _app_.session, // session is only set when USE_COOKIES is false
                    clientId: _app_.clientId
                }
                createWsSubscription(id, subId, payload, next)
                return {
                    unsubscribe: () => {
                        if (removeWsSubscription(id, subId)) {
                            delete sharedKeyIdMap[shareKey]
                        }
                    }
                }
            }
        }
    }
}

export const graphql = (query, operationOptions = {}) => {


    return (WrappedComponent) => {

        class Wrapper extends React.Component {

            prevRespone = {}

            render() {
                const finalQuery = query.constructor === Function
                    ? query(this.props, this.state)
                    : (query.constructor === String ? query.trim() : null)


                if (finalQuery.startsWith('mutation')) {
                    const props = operationOptions.props({
                        mutate: (props) => client.mutate({mutation: finalQuery, ...props}),
                        ownProps: this.props
                    })

                    return <WrappedComponent {...props} {...this.props} />
                }

                let finalProps

                const {refetchProps, refetchOptions} = this.state || {}

                if (refetchProps) {
                    finalProps = Object.assign({isRefetch: true, refetchOptions}, this.props, refetchProps)
                } else {
                    finalProps = this.props
                }
                const prevData = this.prevRespone.data

                const options = operationOptions.options ? (typeof operationOptions.options === 'function' ? operationOptions.options(finalProps) : operationOptions.options) : {},
                    variables = options.variables,
                    skip = operationOptions.skip ? (typeof operationOptions.skip === 'function' ? operationOptions.skip(finalProps, prevData, this.prevRespone.lang) : operationOptions.skip) : false

                // optional smaller query when data is already there (operationOptions.partial, see withCms.js): the
                // result is merged with the previous data; merge returns null if it does not fit -> full query
                const partial = operationOptions.partial
                const partialQuery = partial && prevData && !skip && !(refetchOptions && refetchOptions.extendData) &&
                    partial.query(finalProps, this.prevRespone, variables, this.noPartial)

                return <Query skip={skip} query={partialQuery || finalQuery} variables={variables}
                              hiddenVariables={options.hiddenVariables}
                              fetchPolicy={options.fetchPolicy}>{(res) => {

                    if (partialQuery && res.data) {
                        // merged once per result (res.data stays the same object as long as nothing changed)
                        if (this.mergedSrc !== res.data) {
                            this.mergedSrc = res.data
                            this.merged = partial.merge(this.prevRespone.data, res.data)
                        }
                        if (!this.merged) {
                            // does not fit (e.g. the page was changed): the previous data stays while the full query
                            // for these variables runs
                            this.noPartial = JSON.stringify(variables)
                            Promise.resolve().then(() => this.forceUpdate())
                        }
                        res = {...res, data: this.merged, loading: !this.merged}
                    }

                    let data = res.data
                    if (!data && (res.loading || skip)) {
                        data = prevData
                    }
                    if (refetchOptions && refetchOptions.extendData) {
                        data = deepMerge({}, prevData, res.data)
                    } else {
                        res.lang = _app_.lang
                        // Keep last good data as fallback while loading, otherwise a second rapid
                        // request (overlapping refetches, or fast url param changes e.g. typing in a
                        // search field on a urlSensitiv page) loses the data and the JsonDom remounts.
                        // - always during a refetch
                        // - otherwise only if operationOptions.keepPrevData allows it (e.g. same cms slug).
                        //   For organic slug changes we must NOT retain stale data, so the
                        //   "page no longer exists" case can still resolve to the ErrorPage.
                        const keepPrevData = !res.data && res.loading && prevData && (
                            refetchProps ||
                            (operationOptions.keepPrevData && operationOptions.keepPrevData(finalProps, prevData))
                        )
                        // keep the lang of the retained data as well: otherwise skip() would see
                        // the NEW lang together with the OLD data and could skip the reload
                        this.prevRespone = keepPrevData
                            ? {...res, data: prevData, lang: this.prevRespone.lang, variables: this.prevRespone.variables}
                            : (partial ? {...res, variables} : res)
                    }
                    const props = operationOptions.props({
                        data: {
                            variables, ...data,
                            ...(partialQuery && {partialQuery}),
                            loading: res.loading,
                            networkStatus: res.networkStatus,
                            fetchMore: res.fetchMore,
                            refetch: (refetchProps, refetchOptions = {}) => {
                                this.setState({refetchProps, refetchOptions})
                            }
                        },
                        ownProps: finalProps
                    })

                    return <WrappedComponent {...props} {...finalProps} />
                }}</Query>
            }
        }

        return Wrapper
    }
}


export const Query = props => {
    const {children, query, ...options} = props,
        result = useQuery(query, options)
    return children && result ? children(result) : null
}

export const useQuery = (query, {variables, hiddenVariables, fetchPolicy = CACHE_FIRST, skip}) => {
    const cacheKey = getCacheKey({query, variables})
    let currentData = null
    const checkCache = _app_.ssr || skip || fetchPolicy === CACHE_FIRST || fetchPolicy === 'cache-and-network'
    if (checkCache) {
        currentData = client.readQuery({cacheKey})
        setUpWsIfNeeded(currentData)
    }
    // just preloaded and unchanged since then: cache-and-network does not need to request it again
    const isPreloaded = currentData && PRELOADED[cacheKey] === currentData
    const initialLoading = !(_app_.ssr || skip || isPreloaded || (fetchPolicy === CACHE_FIRST && currentData))
    const initialData = {
        cacheKey,
        data: currentData,
        networkStatus: 0,
        loading: initialLoading,
        fetchMore: getFetchMore({
            fetchPolicy,
            variables,
            type: RequestType.query,
            query
        })
    }

    if (_app_.ssr) {
        if (!currentData) {
            SSR_FETCH_CHAIN[cacheKey] = {query, variables}
        }
        return initialData
    }

    // no array destructuring: it pulls the babel helpers for iterables (~1kb) into the main bundle
    const responseState = useState(initialData), response = responseState[0], setResponse = responseState[1]

    // FIX 4 & 5: Offizielles React-Pattern für State-Updates direkt im Render-Durchlauf.
    // Falls sich der Cache-Key ändert (z.B. neue Variablen), triggern wir sofort
    // ein State-Reset auf die neuen `initialData` und brechen den veralteten Render-Zweig ab.
    // Das spart den unschönen DOM-Paint und eliminiert jegliche State-Mutationen.
    if (response.cacheKey !== cacheKey) {
        setResponse(initialData)
        return initialData
    }

    const cacheDeletedAt = checkCache && response.data && !response.errors && !currentData ? Date.now() : response.cacheDeletedAt

    // layout effect: the request starts right after the render. With useEffect it waited until the browser had
    // painted (~30ms), on every level of embedded cms components again
    useLayoutEffect(() => {
        // the shared in-flight promise, released (not aborted) on cleanup
        let pending

        // only the first component uses the preloaded data without a request
        delete PRELOADED[cacheKey]

        // FIX: Funktionales Update verhindert das Einfrieren von veralteten State-Closures (Stale Closures) im Watcher
        // The callback is kept in a variable so exactly THIS watcher can be removed
        // on cleanup without touching the watchers of other components on the same key.
        const watcherUpdate = data => {
            setResponse(prev => data !== prev.data ? {...prev, loading: false, data} : prev)
        }

        client.addQueryWatcher({cacheKey, update: watcherUpdate})

        if (initialLoading && response.networkStatus !== NetworkStatus.error) {
            const promise = finalFetch({
                cacheKey,
                query,
                variables,
                hiddenVariables,
                fetchPolicy
            })

            // NOTE: no early return here - the cleanup below must always be registered,
            // otherwise the watcher added above would leak.
            if (promise) {
                pending = promise
                promise.then(res => {
                    setResponse({...res, cacheDeletedAt, cacheKey})
                }).catch(error => {
                    const ctrl = promise._controller
                    if (!ctrl.signal.aborted || ctrl._timeout) {
                        setResponse({...error, cacheKey})
                    }
                })
            }
        }

        return () => {
            if (pending) {
                // only aborts once the last consumer of a shared request is gone
                pending._release('useQuery')
            }
            client.removeQueryWatcher(cacheKey, watcherUpdate)
        }
    }, [cacheKey, cacheDeletedAt])

    return response
}