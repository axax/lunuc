import {PubSub} from 'graphql-subscriptions'
import Hook from '../util/hook.cjs'
import {SubscriptionServer} from 'subscriptions-transport-ws'
import {execute, subscribe} from 'graphql'
import {USE_COOKIES} from './constants/index.mjs'
import {parseCookies} from './util/parseCookies.mjs'
import {decodeToken} from './util/jwt.mjs'
import {validateContextUser, removeLogin} from './util/userSession.mjs'
import {isScopedContext} from './util/accessScope.mjs'
import {getCurrentVersion, isVersionedCollection, runRequestContext} from './util/versionOverlay.mjs'
import {requestVersionContext, chosenVersion} from './util/requestVersion.mjs'

// the default PubSub is based on EventEmitters. It can easily
// be replaced with one different one, e.g. Redis
const pubsub = new PubSub()

/*
 Versions of the data (staging): a websocket has the version of its page (cookie / host / variable _version,
 like a request - api/util/requestVersion.mjs). Data events (subscribe<Type> of a versioned type and the
 triggers added with addVersionedTrigger) only reach the subscribers of the version they were published in:
 an event published in a version carries its version (symbol on a copy of the payload), an event without it is
 live. Other events (notifications, chat, output of a run, ...) are not data of a version and reach everybody.
 Live is unchanged: its payloads are not copied and its subscribers only skip the events of a version
 */
const VERSION_OF_EVENT = Symbol('lunucVersion')
const versionedTriggers = new Set()
export const addVersionedTrigger = triggerName => versionedTriggers.add(triggerName)
const isVersionedTrigger = triggerName => versionedTriggers.has(triggerName) ||
    (triggerName.startsWith('subscribe') && isVersionedCollection(triggerName.substring(9)))

// the payload of an event published in a version of the data carries the version
const payloadOfVersion = (triggerName, payload) => {
    const version = getCurrentVersion()
    if (!version || !payload || typeof payload !== 'object' || payload[VERSION_OF_EVENT] ||
        !isVersionedTrigger(String(triggerName))) {
        return payload
    }
    const copy = {...payload}
    Object.defineProperty(copy, VERSION_OF_EVENT, {value: version})
    return copy
}

const publishUnversioned = pubsub.publish.bind(pubsub)
pubsub.publish = (triggerName, payload) => publishUnversioned(triggerName, payloadOfVersion(triggerName, payload))

// the iterator of a subscription to data events only gets the events of the version of the subscriber
const filterIterator = (iterator, accept) => ({
    async next() {
        while (true) {
            const result = await iterator.next()
            if (result.done || accept(result.value)) return result
        }
    },
    return: value => iterator.return ? iterator.return(value) : Promise.resolve({value, done: true}),
    throw: error => iterator.throw ? iterator.throw(error) : Promise.reject(error),
    [Symbol.asyncIterator]() {
        return this
    }
})
const asyncIterableIteratorUnversioned = pubsub.asyncIterableIterator.bind(pubsub)
pubsub.asyncIterableIterator = triggers => {
    const iterator = asyncIterableIteratorUnversioned(triggers)
    const names = Array.isArray(triggers) ? triggers : [triggers]
    if (!names.some(name => isVersionedTrigger(String(name)))) {
        return iterator
    }
    const version = getCurrentVersion()
    return filterIterator(iterator, payload => {
        const eventVersion = payload && payload[VERSION_OF_EVENT]
        // events of other (not versioned) triggers of the same subscription are live
        return version ? eventVersion === version : !eventVersion
    })
}

// version of the data of a websocket operation: variable _version, else cookie / host (only with view_staging)
const versionOfOperation = async (db, webSocket, context, variables) => {
    if (variables && variables._version) {
        const version = await chosenVersion(db, context, variables._version)
        if (version !== undefined) return version || undefined
    }
    const req = webSocket.upgradeReq
    if (!req) return undefined
    return (await requestVersionContext(db, {headers: req.headers, context})).version
}

// subscribe in the version of the operation: the resolvers create their iterator in it
const subscribeInVersion = (...args) => {
    const contextValue = args.length === 1 ? args[0] && args[0].contextValue : args[3]
    const version = contextValue && contextValue.dataVersion
    return runRequestContext(version ? {version} : {}, () => subscribe(...args))
}

//const connectedClients = new Set()
const delayedPubsubs = []

// Expired entries used to be dropped only on the next 'subscription_success'.
// Without websocket traffic (e.g. SSR or bot requests) the array kept growing.
// Dropping them periodically does not change what gets published: sendMessage
// below discards an entry older than one minute before it is ever matched.
const DELAYED_PUBSUB_MAX_AGE = 60 * 1000
setInterval(() => {
    const now = new Date()
    let kept = 0
    for (let i = 0; i < delayedPubsubs.length; i++) {
        const pub = delayedPubsubs[i]
        if (!(now - pub.time > DELAYED_PUBSUB_MAX_AGE)) {
            delayedPubsubs[kept++] = pub
        }
    }
    delayedPubsubs.length = kept
}, DELAYED_PUBSUB_MAX_AGE).unref()

const createSubscriptionServer = ({server, schema, rootValue}) => {
    const subscriptionServer = SubscriptionServer.create(
        {
            schema,
            execute,
            subscribe: subscribeInVersion,
            rootValue,
            onConnect: (connectionParams, webSocket, context) => {
                //connectedClients.add(webSocket)
            },
            onDisconnect: (webSocket, context) => {
                // Remove the WebSocket from the set
                //connectedClients.delete(webSocket)
            },
            onOperation: async ({payload}, params, webSocket) => {
                let context
                if (USE_COOKIES) {
                    const cookies = parseCookies(webSocket.upgradeReq)
                    context = decodeToken(cookies.auth)
                    context.session = cookies.session
                } else {
                    context = decodeToken(payload.auth)
                    context.session = payload.session
                }
                // blocked / deleted user or password changed since the token was issued
                context = await validateContextUser(server._db, context)
                // logins limited to lunuc: scopes only work for POST /graphql (api/util/accessScope.mjs)
                if (isScopedContext(context)) {
                    removeLogin(context)
                }

                context.lang = payload.lang

                // now if auth is needed we can check if the context is available
                context.variables = payload.variables

                // clientId is unique per client. it is also unique if more than one tab is used in the same browser

                context.clientId = payload.clientId

                context.dataVersion = await versionOfOperation(server._db, webSocket, context, context.variables)

                // [2.] keep last context on socket
                webSocket._context = context

                return {context, schema}
            }
        },
        {
            server
        }
    )
    const _sendMessage = subscriptionServer.sendMessage
    subscriptionServer.sendMessage = (socketRequest,opId,type,params)=>{
        _sendMessage(socketRequest,opId,type,params)
        if(type === 'subscription_success' && delayedPubsubs.length > 0){
            const context = socketRequest.socket._context
            for (let i = delayedPubsubs.length - 1; i >= 0; i--) {
                const pub = delayedPubsubs[i]
                if (new Date() - pub.time > 60 * 1000) {
                    // remove if older than 1 minute
                    delayedPubsubs.splice(i, 1)
                }else if(pub.payload.clientId===context.clientId){
                    // [3.] publish once subscription connection is successfully established
                    pubsub.publish(pub.triggerName, pub.payload)
                    delayedPubsubs.splice(i, 1)
                }

            }
        }
    }
    return subscriptionServer
}

// if pubsubDelayed is used it will be published after the current request has completed
const pubsubDelayed = {
    publish: async (triggerName, payload, context) => {
        // the version of the data is kept for the later publish (outside of the request)
        payload = payloadOfVersion(triggerName, payload)

        // publish to current connections
        pubsub.publish(triggerName, payload)

        // [1.] publish to future connections (that are not established now)
        delayedPubsubs.push({triggerName, payload, time: new Date()})
    }
}

const pubsubHooked = {
    publish: async (triggerName, payload, db, context) => {

        if (Hook.hooks['beforePubSub'] && Hook.hooks['beforePubSub'].length) {
            for (let i = 0; i < Hook.hooks['beforePubSub'].length; ++i) {
                await Hook.hooks['beforePubSub'][i].callback({triggerName, payload, db, context})
            }
        }
        pubsub.publish(triggerName, payload)
    }
}

// send test notifications
/*var counter=0
setInterval(()=>{
	counter++
	pubsub.publish('newNotification', {userId: '590effdab75b10094f8543b8',newNotification: {key: 'test.notification', message: `Notification Nr. ${counter}`}} )
},5000)
*/
export {pubsub, pubsubDelayed, pubsubHooked, createSubscriptionServer}
