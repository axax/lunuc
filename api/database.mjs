import {MongoClient} from 'mongodb'
import {attachMongoMonitor, MONGO_MONITOR_ENABLED} from '../util/mongoMonitor.mjs'
import {installMongoSizeGuard} from '../util/mongoSizeGuard.mjs'
import {createAllInitialData} from './data/initialData.mjs'
import ClientUtil from '../client/util/index.mjs'
import Hook from '../util/hook.cjs'
import Util from './util/index.mjs'
import {registerTrs} from '../util/i18nServer.mjs'
import {createAllIndexesAndWait, getIndexFingerprint} from './index/indexes.mjs'
import {installVersionOverlay, VERSIONED_CORE_COLLECTIONS} from './util/versionOverlay.mjs'
import {getTypes, getRuntimeFields} from '../util/types.mjs'



export const MONGO_URL = (process.env.LUNUC_MONGO_URL || process.env.MONGO_URL || 'mongodb://127.0.0.1:27018/lunuc')
export const BACKUP_MONGO_URL = (process.env.LUNUC_BACKUP_MONGO_URL || 'mongodb://127.0.0.1:27018/lunuc_backup') // 'mongodb://localhost:27018/lunuc'

/*

 Backup: mongodump --uri $LUNUC_MONGO_URL -v --archive=backup.25022018.gz --gzip
 Restore: mongorestore --gzip --archive=backup.1522675219299.gz --port 27018

 mongorestore --gzip --archive=/Users/simonscharer/dev/react/lunuc/backups/dbdumps/backup.db.1535921775342.gz --db lunuc --host Cluster0-shard-0/cluster0-shard-00-00-zi771.gcp.mongodb.net:27017,cluster0-shard-00-01-zi771.gcp.mongodb.net:27017,cluster0-shard-00-02-zi771.gcp.mongodb.net:27017 --ssl --username lunuc --authenticationDatabase admin

 */

export const dbPreparation = async (db, cb) => {

    if (db) {

        await createAllInitialData(db)

        Hook.call('dbready', {db})

        ensureIndexesOnStartup(db)

        console.log(`load global translations from key/value store ${new Date() - _app_.start}ms`)
        const globalTranslations = (await Util.getKeyValueGlobal(db, null, "GlobalTranslations", true)) || {}

        registerTrs(globalTranslations)

    }

    cb(db)
}

/*
 Creates the mongodb indexes in the background after startup, but only when
 the index definitions (build.json, Hook.on('index'), indexes.mjs) changed
 since the last successful run. The fingerprints of the last successful runs
 are stored in KeyValueGlobal as JSON array - several servers with different
 code versions or buildconfigs on the same db don't trigger each other.

 LUNUC_INDEXES_ON_START: auto (default) | always | never
 */
const INDEX_FINGERPRINT_KEY = 'SystemIndexFingerprint'
const ensureIndexesOnStartup = (db) => {
    const mode = (process.env.LUNUC_INDEXES_ON_START || 'auto').toLowerCase()
    if (mode === 'never') {
        return
    }
    // delayed, so it doesn't compete with the startup and the first requests
    setTimeout(async () => {
        try {
            const fingerprint = getIndexFingerprint()
            const readKnown = async () => {
                const stored = await db.collection('KeyValueGlobal').findOne({key: INDEX_FINGERPRINT_KEY}, {projection: {value: 1}})
                if (!stored || !stored.value) {
                    return []
                }
                try {
                    const parsed = JSON.parse(stored.value)
                    return Array.isArray(parsed) ? parsed : [stored.value]
                } catch (e) {
                    return [stored.value]
                }
            }
            if (mode !== 'always' && (await readKnown()).includes(fingerprint)) {
                console.log('Indexes are up to date')
                return
            }
            console.log('Index definitions changed - creating indexes in background')
            const result = await createAllIndexesAndWait(db)
            if (result.ok) {
                // re-read right before writing: the other server may have added its own
                const known = [fingerprint, ...(await readKnown()).filter(f => f !== fingerprint)].slice(0, 10)
                await Util.setKeyValueGlobal(db, null, INDEX_FINGERPRINT_KEY, JSON.stringify(known), {skipCheck: true})
                console.log(`All ${result.total} indexes are in place`)
            } else {
                // fingerprint not stored -> retried on next start
                console.warn(`${result.failed} of ${result.total} indexes could not be created - see errors above`)
            }
        } catch (e) {
            console.error('ensureIndexesOnStartup failed', e)
        }
    }, 10000).unref()
}

const DbConnectionCache = {}
export const dbConnectionCached = (dburl, cachKey, cb) =>{
    if(DbConnectionCache[cachKey] /*&& DbConnectionCache[cachKey].client.topology && DbConnectionCache[cachKey].client.topology.isConnected()*/){
        cb(null, DbConnectionCache[cachKey].db, DbConnectionCache[cachKey].client)
    }else {
        dbConnection(MONGO_URL, async (err, db, client) => {
            if(!err){
                DbConnectionCache[cachKey] = {db, client}
            }
            cb(err, db, client)
        })
    }
}

/**
 * Promise version of dbConnectionCached for the web server process (one shared connection).
 * Resolves with {db, err} - db is null if no connection could be made.
 */
// The web server must never wait long for the db: with the default server selection timeout of the
// driver (30s) every request that needs the db (e.g. a missing upload -> UploadedFileFetchAllowed)
// hung for 30s when the db was not reachable. Short timeout, one shared connect attempt and a
// failed attempt is remembered for SERVER_DB_RETRY_MS (no new connect per request)
const SERVER_DB_SELECTION_TIMEOUT_MS = 5000
const SERVER_DB_RETRY_MS = 30000
let serverDbPending = null, serverDbFailedUntil = 0, serverDbError = null
export const getServerDb = () => {
    const cached = DbConnectionCache['server']
    if (cached) {
        return Promise.resolve({db: cached.db, err: null})
    }
    if (Date.now() < serverDbFailedUntil) {
        return Promise.resolve({db: null, err: serverDbError})
    }
    if (!serverDbPending) {
        serverDbPending = new Promise(resolve => {
            dbConnection(MONGO_URL, (err, db, client) => {
                serverDbPending = null
                if (!err && db) {
                    DbConnectionCache['server'] = {db, client}
                } else {
                    serverDbError = err || new Error('no db connection')
                    serverDbFailedUntil = Date.now() + SERVER_DB_RETRY_MS
                    if (client) {
                        client.close().catch(() => {})
                    }
                }
                resolve({db: db || null, err})
            }, {serverSelectionTimeoutMS: SERVER_DB_SELECTION_TIMEOUT_MS})
        })
    }
    return serverDbPending
}

/**
 * true if every host of a mongodb:// url is on this machine (loopback or
 * unix socket). Wire compression brings nothing there - it only costs cpu on
 * mongod and in the driver (inflate runs in the libuv thread pool).
 * mongodb+srv:// and unparsable urls are treated as remote (keep compression).
 */
export const isLocalMongoUrl = (dburl) => {
    try {
        const m = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/i.exec(dburl.trim())
        if (!m) {
            return false
        }
        const hosts = m[1].split(',')
        return hosts.length > 0 && hosts.every(h => {
            h = h.trim().toLowerCase()
            if (h.startsWith('%2f') || h.startsWith('/')) {
                return true // unix domain socket
            }
            let host
            if (h.startsWith('[')) {
                host = h.substring(1, h.indexOf(']'))
            } else {
                host = h.split(':')[0]
            }
            return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
        })
    } catch (e) {
        return false
    }
}

// extraOptions: defaults for the MongoClient, parameters of the url win
export const dbConnection = (dburl, cb, extraOptions) => {
    if (!dburl) {
        console.error('Mongo URL missing. Please set env variable (export MONGO_URL=mongodb://user:password@mongodb/)')

        cb(new Error('Mongo URL missing. Please set env variable (export MONGO_URL=mongodb://user:password@mongodb/)'), null)
    } else {
        const urlParts = dburl.split('?')
        const urlParams = urlParts.length > 1 ? ClientUtil.extractQueryParams(urlParts[1], true) : {}
        const options = {
            /* http://mongodb.github.io/node-mongodb-native/2.1/reference/connecting/connection-settings/ */
            /*reconnectTries: 99,
            autoReconnect: true,
            ssl: false,
            useNewUrlParser: true,
            poolSize: 20,
            socketTimeoutMS: 480000,
            keepAlive: 300000,
            sslValidate: false,*/
            /*useUnifiedTopology: true,*/
            ...extraOptions,
            ...urlParams
        }
        // compression only for remote servers; an explicit compressors
        // parameter in the url always wins (e.g. ?compressors=zlib)
        if (urlParams.compressors === undefined && !isLocalMongoUrl(urlParts[0])) {
            options.compressors = 'zlib'
        }
        if (MONGO_MONITOR_ENABLED) {
            // diagnostic only - see util/mongoMonitor.mjs
            options.monitorCommands = true
        }
        // names collection, operation and size in the error when a document exceeds the BSON size limit
        installMongoSizeGuard()
        // versions of the data (staging): types with collectionClonable and the core collections with their
        // own schema (KeyValueGlobal), see util/versionOverlay.mjs
        installVersionOverlay([...Object.values(getTypes()).filter(type => type.collectionClonable).map(type => type.name),
            ...VERSIONED_CORE_COLLECTIONS], getRuntimeFields)
        const client = new MongoClient(urlParts[0], options)
        attachMongoMonitor(client)
        console.log(`Start connecting to db ${dburl} (compressors: ${options.compressors || 'none'})... ${new Date() - _app_.start}ms`)

        client.connect().then( async client => {
                const metadata = (typeof client.options.metadata.then === 'function') ? await client.options.metadata : client.options.metadata

                console.log(`Connection to db ${dburl} (driver version ${metadata.driver.version}) established. 🚀 ${new Date() - _app_.start}ms`)
                const parts = urlParts[0].split('/')
                const db = client.db(parts[parts.length - 1])
                db._metadata = metadata

                const adminDb = db.admin()
                db._versionInt = parseInt(metadata.driver.version)
                const info = await adminDb.serverStatus()
                db._version = info.version
                db._versionInt = parseInt(info.version)
                console.log(`mongodb version is ${db._version}`)

                Hook.call('dbconnected', {db})
                cb(null, db, client)
            }
        ).catch(err=>{
            console.error(err.message, dburl)
            cb(err, null, client)
        })
    }
}