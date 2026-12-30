import '../gensrc/extensions-server.mjs'
import express from 'express'
import {buildASTSchema} from 'graphql'
import bodyParser from 'body-parser'
import {createServer} from 'http'
import {schemaString} from './schema/index.mjs'
import {resolver} from './resolver/index.mjs'
import {dbConnection, dbPreparation, MONGO_URL, BACKUP_MONGO_URL} from './database.mjs'
import {auth} from './auth.mjs'
import {hasLoginToken} from './util/sessionContext.mjs'
import {formatAndLogError, redactSensitive} from './error.mjs'
import {handleUpload, handleMediaDumpUpload, handleDbDumpUpload, handleHostruleDumpUpload} from './upload.mjs'
import {handlePrintPdf} from './util/printPdf.mjs'
import Hook from '../util/hook.cjs'
import compression from 'compression'
import {createSubscriptionServer} from './subscription.mjs'
import {createUsers} from './data/initialData.mjs'
import {getDynamicConfig} from '../util/config.mjs'
import Cache from '../util/cache.mjs'
import {gunzipJsonBody} from './util/unzip.mjs'
import {appendServerTiming, timingEntry, eventLoopEntry, SERVER_TIMING_ENABLED} from '../util/serverTiming.mjs'
import {startEventLoopWatchdog, trackRequestForWatchdog} from '../util/eventLoopWatchdog.mjs'
import {startBrowserHost} from '../util/browserHost.mjs'
import {executeGraphqlRequest} from './util/graphqlExecute.mjs'
import {graphqlResponseJson} from './util/graphqlResponse.mjs'

const dynamicConfig = getDynamicConfig()

// Save original console.debug function
const originalDebug = console.debug

// Override console.debug
console.debug = (...args) => {
    if (dynamicConfig.DEBUG) {
        originalDebug(...args);
    }
}
// the cache only builds its debug messages when they are printed (same switch as above)
// (a value set explicitly, e.g. Cache.debug = true in a script, wins - without a setter that assignment would throw)
let cacheDebugOverride
Object.defineProperty(Cache, 'debug', {
    get: () => cacheDebugOverride !== undefined ? cacheDebugOverride : !!dynamicConfig.DEBUG,
    set: (value) => {
        cacheDebugOverride = value === undefined ? undefined : !!value
    },
    configurable: true
})

const PORT = (process.env.PORT || process.env.API_PORT || 3000)

// Which interface this API server binds to. Defaults to loopback-only:
// this server is the internal backend behind server/index.mjs (port 8080),
// which is the only thing that should ever talk to it - all rate limiting,
// ASN/country blocking, and bot challenges live there. Binding to 0.0.0.0
// (the previous default when no host is passed to listen()) would let
// anyone reach this API directly from the network, bypassing every one of
// those protections. Override only if you have a specific topology reason
// to (e.g. API server on a different host than the reverse proxy) AND a
// firewall in front of it.
const API_BIND_HOST = process.env.LUNUC_API_BIND_HOST || '127.0.0.1'

// Max time to wait for appexit hooks on SIGINT before force-exiting.
// Prevents a hanging or rejected hook from keeping the process alive forever.
const SHUTDOWN_TIMEOUT_MS = 10000

// zlib compression level for API responses. Level 4 is roughly twice as fast
// as the default (6) at only ~2-5% larger output - a good trade-off for
// per-request JSON compression in the hot path.
const COMPRESSION_LEVEL = 4

// max size of a JSON request body (see the body parser below)
// without login: public forms send attachments as base64 in the request (e.g. job applications),
// env LUNUC_ANONYMOUS_JSON_MAX_MB to allow bigger ones
const JSON_BODY_LIMIT_ANONYMOUS = (parseInt(process.env.LUNUC_ANONYMOUS_JSON_MAX_MB) || 30) * 1024 * 1024 // default 30 MB
const JSON_BODY_LIMIT_LOGGED_IN = 200 * 1024 * 1024 // 200 MB

// Graceful shutdown (systemd sends SIGTERM on stop / restart, Ctrl+C sends SIGINT):
// 1. stop accepting connections - the client server holds new requests until the new api listens
//    (server/util/apiProxy.mjs)
// 2. running requests may finish (at most SHUTDOWN_REQUESTS_MS), websockets are closed (the browsers reconnect)
// 3. appexit hooks (flush buffered tracking data etc.), then exit
const SHUTDOWN_REQUESTS_MS = 20000
let shuttingDown = false
const upgradedSockets = new Set()

const waitForRequests = () => new Promise(resolve => {
    if (!server || !server.listening) return resolve()
    const timeout = setTimeout(() => {
        console.warn(`requests still running after ${SHUTDOWN_REQUESTS_MS}ms - continue shutdown`)
        resolve()
    }, SHUTDOWN_REQUESTS_MS)
    server.close(() => {
        clearTimeout(timeout)
        resolve()
    })
    // keep-alive connections of the client server that are idle now or after their last response
    server.closeIdleConnections()
    setInterval(() => server.closeIdleConnections(), 500).unref()
    for (const socket of upgradedSockets) socket.destroy()
})

const runAppExitHooks = () => {
    const hooks = Hook.hooks['appexit']
    if (hooks && hooks.length) {

        // Wrap every hook so a synchronous throw is converted into a settled
        // promise, and use allSettled so a single rejected hook can't prevent
        // the others from completing (the old counter approach hung forever
        // if any hook rejected or never resolved).
        const allHooks = Promise.allSettled(hooks.map(h => {
            try {
                return Promise.resolve(h.callback())
            } catch (e) {
                console.error('appexit hook threw synchronously', e)
                return Promise.resolve()
            }
        }))

        const timeout = new Promise(resolve => setTimeout(() => {
            console.warn(`appexit hooks did not finish within ${SHUTDOWN_TIMEOUT_MS}ms - forcing exit`)
            resolve()
        }, SHUTDOWN_TIMEOUT_MS))

        return Promise.race([allHooks, timeout])
    }
}

const shutdown = (signal) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`Caught ${signal} - graceful shutdown`)
    const start = Date.now()
    waitForRequests()
        .then(runAppExitHooks)
        .catch(e => console.error('shutdown failed', e))
        .then(() => {
            console.log(`shutdown done after ${Date.now() - start}ms`)
            process.exit()
        })
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

/*process.on('exit', async () => {
    console.log('Goodbye')
})*/

const TWO_HOURS_AND_FIVE_MINS = (2 * 60 + 5) * 60 * 1000; // 7.500.000 ms

// Pause between two attempts to connect to the main db (each attempt itself waits up to
// serverSelectionTimeoutMS of the driver, 30s by default, and connects as soon as the db is up)
const DB_RETRY_DELAY_MS = 3000

// The api can't do anything without the main db. When mongod is not up yet (e.g. after a reboot)
// keep trying - otherwise the process stays alive without ever listening on PORT and systemd
// doesn't notice it. cb is only called once the connection is established.
const connectMainDb = (cb) => {
    dbConnection(MONGO_URL, (err, db, client) => {
        if (db) {
            return cb(err, db, client)
        }
        if (client) {
            client.close().catch(() => {})
        }
        if (shuttingDown) return
        console.warn(`main db not available (${err?.message || 'no connection'}) - retry in ${DB_RETRY_DELAY_MS}ms`)
        setTimeout(() => connectMainDb(cb), DB_RETRY_DELAY_MS)
    })
}

// holds the reference to the server
export let server

export const start = (done) => {

    // optional: keeps a Chrome with remote debugging running for other lunuc servers (env LUNUC_BROWSER_HOST)
    startBrowserHost()


    connectMainDb((err, db, client) => dbPreparation(db, () => {

        if (!db) {
            console.error(err)
        } else {

            // Initialize http api
            const app = express()

            // diagnostic only: logs event loop stalls with the requests in flight
            startEventLoopWatchdog('api')

            // start mark for the Server-Timing header (diagnostic only)
            app.use((req, res, next) => {
                req._lunucApiStartTime = performance.now()
                trackRequestForWatchdog(req, res)
                next()
            })

            app.use(compression({
                level: COMPRESSION_LEVEL,
                threshold: 1024, // don't bother compressing tiny responses
                filter: (req, res) => {
                    if (res.noCompression) {
                        // don't compress responses with this request header
                        return false
                    }

                    // fallback to standard filter function
                    return compression.filter(req, res)

                }
            }))

            // Max JSON body size. File uploads are multipart (/graphql/upload) and not affected.
            // Without login a few MB are enough (forms, cms queries). Logged in users need more
            // for the imports (type files, collections), same as the gzip limit.
            app.use((req, res, next) => {
                req._jsonBodyLimit = hasLoginToken(req) ? JSON_BODY_LIMIT_LOGGED_IN : JSON_BODY_LIMIT_ANONYMOUS
                next()
            })

            // Decompress gzip-encoded request bodies BEFORE body-parser runs.
            // The client only gzips large GraphQL payloads; everything else
            // passes through untouched.
            app.use(gunzipJsonBody)

            // fix graphql limit of 100kb body size.
            // Skip parsing when gunzipJsonBody already populated req.body,
            // otherwise body-parser would try to read the already-consumed
            // stream and hang the request.
            const jsonParserAnonymous = bodyParser.json({limit: JSON_BODY_LIMIT_ANONYMOUS})
            const jsonParserLoggedIn = bodyParser.json({limit: JSON_BODY_LIMIT_LOGGED_IN})
            app.use((req, res, next) => {
                if (req._bodyParsed) {
                    return next()
                }
                const jsonParser = req._jsonBodyLimit === JSON_BODY_LIMIT_LOGGED_IN ? jsonParserLoggedIn : jsonParserAnonymous
                return jsonParser(req, res, next)
            })

            app.use(express.urlencoded({
                extended: true
            }))

            // Authentication
            auth.initialize(app, db)

            // order is important
            Hook.call('appready', {db, app, context: {lang:_app_.lang}})

            // upload db dump
            app.use('/graphql/upload/dbdump', handleDbDumpUpload(db, client))

            // upload media dump
            app.use('/graphql/upload/mediadump', handleMediaDumpUpload(db))

            app.use('/graphql/upload/hostrule', handleHostruleDumpUpload(db))

            // server side pdf (Print component with pdfMode="server")
            app.use('/graphql/printpdf', handlePrintPdf())

            // maybe move file upload to another server
            app.use('/graphql/upload', handleUpload(db))

            const resolvers = resolver(db)

            // Graphql-Express
            const schema = buildASTSchema(schemaString)
            let rootValue = {}
            Object.keys(resolvers).forEach(key => {
                if (key === 'Query' || key === 'Mutation' || key === 'Subscription') {
                    rootValue = {...rootValue, ...resolvers[key]}
                } else {
                    rootValue[key] = resolvers[key]
                }
            })

            // to upload large files
            // app.use(bodyParser.raw({ limit : '10gb', type : '*/*'}))

            // only allow post methode
            app.post('/graphql', (req, res, next) => {

                // Check if the query is a "Probes" query and block it
                if (Array.isArray(dynamicConfig.BLOCK_GRAPHQL_QUERY) &&
                    dynamicConfig.BLOCK_GRAPHQL_QUERY.length > 0 &&
                    req.body && typeof req.body.query === 'string') {

                    const queryToCheck = req.body.query.trim(); // Leerzeichen am Anfang/Ende entfernen

                    // Überprüfe, ob die Query mit einem der konfigurierten Präfixe beginnt
                    const isBlocked = dynamicConfig.BLOCK_GRAPHQL_QUERY.some(prefix => {
                        return queryToCheck.startsWith(prefix);
                    });

                    if (isBlocked) {
                        console.warn('Blocked query matching a configured prefix from', req.ip);
                        res.writeHead(403, {'content-type': 'application/json'})
                        return res.end(JSON.stringify({
                            errors: [{
                                message: `Access to queries starting with one of the forbidden prefixes is blocked by configuration.`,
                                extensions: { code: 'FORBIDDEN_QUERY' }
                            }]
                        }));
                    }
                }

                // Server-Timing: api total + event loop health, added right before
                // the headers go out (diagnostic only, never changes the response)
                if (SERVER_TIMING_ENABLED) {
                    const originalWriteHead = res.writeHead
                    res.writeHead = function (...args) {
                        appendServerTiming(res, [
                            timingEntry('api-total', performance.now() - req._lunucApiStartTime),
                            eventLoopEntry('api-eventloop')
                        ].filter(Boolean))
                        return originalWriteHead.apply(this, args)
                    }
                }

                res.json = (body) => {
                    if (res.headersSent) {
                        console.warn('[res.json wrapper] Headers already sent, skipping')
                        return res
                    }
                    body.isAuth = !!(req.context && req.context.id)

                    // sent directly instead of express res.json/res.send: those compute an ETag
                    // (sha1 over the whole body) for every response - useless for POST requests,
                    // which are never answered with 304 (e.g. ~140µs for 300KB)
                    const payload = graphqlResponseJson(body)
                    if (!res.getHeader('Content-Type')) {
                        res.setHeader('Content-Type', 'application/json; charset=utf-8')
                    }
                    res.setHeader('Content-Length', Buffer.byteLength(payload))
                    res.end(payload)
                    return res
                }

                const formatError = (error) => formatAndLogError(db, req, error)

                // GraphiQL is not offered: this route only accepts POST
                executeGraphqlRequest(req, res, {schema, rootValue, formatError}).then(() => {

                }).catch((error) => {
                    console.warn('graphql error', error)
                    // the error can come after the response was sent (e.g. from res.json) - writeHead would throw again
                    if (!res.headersSent) {
                        res.writeHead(500, {'content-type': 'application/json'})
                        // JSON.stringify instead of string interpolation - an error
                        // message containing quotes would otherwise produce broken JSON
                        res.end(JSON.stringify({
                            errors: [{
                                message: `Error in graphql. Probably there is something wrong with the schema or the resolver: ${error.message}`
                            }]
                        }))
                    }

                    // passwords, tokens etc. are redacted before they are logged (same as formatAndLogError)
                    const errorContext = {
                        message: error.message,
                        name: error.name,
                        stack: error.stack,
                        body: redactSensitive(req.body),      // enthält query + variables
                        query: redactSensitive(req.body && req.body.query),
                        variables: redactSensitive(req.body && req.body.variables),
                        operationName: req.body && req.body.operationName,
                        url: req.originalUrl,
                        method: req.method,
                        headers: {
                            'content-type': req.headers['content-type'],
                            'user-agent': req.headers['user-agent'],
                            'x-forwarded-for': req.headers['x-forwarded-for']
                        },
                        userId: req.context && req.context.id
                    }

                    Hook.call('graphqlError', {db, req, errorContext, type:'catch'})
                })
            })


            /* fallback login for no js browsers */
            app.use('/graphql/login', async (req, res) => {
                // Express 4 does not catch errors in async handlers - without
                // the try/catch a throwing login resolver would surface as an
                // unhandled rejection and the client would hang until timeout.
                try {
                    if (req.body && req.body.username) {

                        // only plain strings: the urlencoded parser (extended) turns username[$ne]=x into an object
                        const {username, password, domain, meta} = req.body
                        const asString = value => typeof value === 'string' ? value : undefined
                        const result = await resolvers.Query.login({
                            username: asString(username),
                            password: asString(password),
                            domain: asString(domain),
                            meta: asString(meta)
                        }, req)
                        if (!result.user) {
                            res.send(`invalid login`)
                        } else {
                            // Only allow relative same-origin redirects. An absolute
                            // url in `forward` (https://evil.com) would be an open
                            // redirect - a classic phishing building block. Also
                            // reject protocol-relative urls (//evil.com).
                            let forward = req.body.forward || '/'
                            if (typeof forward !== 'string' || !forward.startsWith('/') ||
                                forward.startsWith('//') || forward.startsWith('/\\')) {
                                forward = '/'
                            }
                            res.redirect(forward)
                        }
                    } else {
                        res.send(`Username and Password is missing`)
                    }
                } catch (e) {
                    console.error('login fallback error', e)
                    if (!res.headersSent) {
                        res.status(500).send('login error')
                    }
                }
            })


            // Create WebSocket listener server
            server = createServer(app)
            // websockets (subscriptions) are closed on shutdown, they would keep server.close() waiting
            server.on('upgrade', (req, socket) => {
                upgradedSockets.add(socket)
                socket.once('close', () => upgradedSockets.delete(socket))
            })


            // Bind it to port and start listening. Explicit host argument
            // (see API_BIND_HOST above) - without it, Node defaults to
            // 0.0.0.0 and this internal API becomes directly reachable from
            // the network, bypassing every protection built into
            // server/index.mjs (rate limiting, ASN/country blocking, bot
            // challenges).
            server.listen(PORT, API_BIND_HOST, () => {
                const babel = globalThis.__babelRegisterStats
                console.log(`Server/Websocket is now running on http://${API_BIND_HOST}:${PORT} ${new Date() - _app_.start}ms` +
                    (babel ? ` (babel cache: ${babel.hits} hits, ${babel.compiled} compiled in ${babel.compileMs}ms)` : ''))
                if (typeof done === 'function') {
                    done(server)
                }
            })

            server.keepAliveTimeout = TWO_HOURS_AND_FIVE_MINS;
            server.headersTimeout   = server.keepAliveTimeout + 5000;
            server.requestTimeout   = TWO_HOURS_AND_FIVE_MINS;
            server.timeout          = TWO_HOURS_AND_FIVE_MINS;

            // attach index reference to server
            server._db = db

            createSubscriptionServer({server, schema, rootValue})


        }
    }))

    if (BACKUP_MONGO_URL) {
        dbConnection(BACKUP_MONGO_URL, async (err, db, client) => {
            // The backup db is optional: when it is unreachable the server keeps
            // running without it. Before, createUsers(null) threw
            // "Cannot read properties of null (reading 'collection')".
            if (err || !db) {
                console.warn(`backup db not available (${BACKUP_MONGO_URL.replace(/\/\/[^@/]*@/, '//***@')}): ${err?.message || 'no connection'}`)
                return
            }
            try {
                await createUsers(db)
            } catch (e) {
                console.error('backup db: createUsers failed', e.message)
            }
            _app_.backupDb = db
        })
    }
}


export const stop = (server, done) => {
    if (server) {
        console.log(`Stop server running on http://localhost:${PORT}`)

        if (server._db && server._db.close) {
            server._db.close(() => {
                server.close(() => {
                    done()
                })
            })
        } else {
            server.close(() => {
                done()
            })
        }

    } else {
        done()
    }
}

export default {start, stop}