import bcrypt from 'bcryptjs'
import {bcryptCompare, bcryptHash} from '../../util/bcryptWorker.mjs'
import {ObjectId} from 'mongodb'
import Cache from '../../util/cache.mjs'
import * as os from 'os'
import {
    CAPABILITY_MANAGE_KEYVALUES,
    CAPABILITY_MANAGE_OTHER_USERS
} from '../../util/capabilities.mjs'
import {ApiError} from '../error.mjs'
import {scopeAllowsCapability} from './accessScope.mjs'
import {getType} from '../../util/types.mjs'
import {_t} from '../../util/i18nServer.mjs'
import config from '../../gensrc/config.mjs'
import {ensureDirectoryExistence} from '../../util/fileUtil.mjs'
import path from 'path'
import fs from "fs";
import {pubsubHooked} from '../subscription.mjs'
import {getCurrentVersion, versionKey} from './versionOverlay.mjs'
import crypto from 'crypto'
import {ONE_DAY_IN_MS, SECRET_KEY, TRACK_IP_HEADER, LOCAL_REQUEST_HEADER} from '../constants/index.mjs'
const PASSWORD_MIN_LENGTH = 8

const ROOT_DIR = path.resolve()
const BACKUP_DIR_ABS = path.join(ROOT_DIR, config.BACKUP_DIR)
const KEYVALUE_DIR_ABS = path.join(BACKUP_DIR_ABS, 'keyvalues')

// Only alphanumeric characters, underscore and hyphen are allowed as key for
// asFile-backed KeyValues. Prevents path traversal (e.g. key="../../../root/x"),
// which would otherwise allow writing/reading arbitrary files at arbitrary
// locations.
const KEYVALUE_KEY_RE = /^[a-zA-Z0-9_-]+$/

// version: the value of a version of the data (staging) is stored in its own file, the file of live stays
// untouched until the version is applied (see applyKeyValueGlobalVersionFiles)
const safeKeyValueFileName = (key, version) => {
    if (typeof key !== 'string' || !KEYVALUE_KEY_RE.test(key)) {
        throw new Error(`Invalid key for file-backed KeyValueGlobal: "${key}"`)
    }
    return `KeyValueGlobal_${key}${version ? '.' + version : ''}.txt`
}

// Also enforce this again on read (defense in depth): even if an
// unvalidated "@FILE:..." value ever ended up in the DB somehow
// (e.g. legacy data or a different code path), the resolved path must
// never lie outside of KEYVALUE_DIR_ABS.
const resolveKeyValueFilePath = (fileName) => {
    const resolvedDir = path.resolve(KEYVALUE_DIR_ABS)
    const resolvedPath = path.resolve(resolvedDir, fileName)

    const isInsideDir =
        resolvedPath === resolvedDir ||
        resolvedPath.startsWith(resolvedDir + path.sep)

    if (!isInsideDir) {
        throw new Error(`Refusing to access KeyValueGlobal file outside of storage dir: "${fileName}"`)
    }
    return resolvedPath
}


/* ------------------------------------------------------------------ */
/* KeyValueGlobal loading                                               */
/* ------------------------------------------------------------------ */

// cacheKey -> {promise, resolve, reject, stale} of loads currently running
const keyValueGlobalInFlight = new Map()

// A cache invalidation while a load is running marks that load as stale: its
// result is still returned to the callers that started it (as before), but it
// is not written into the cache and new readers start a fresh load.
Cache.onClear((prefixes) => {
    for (const [key, entry] of keyValueGlobalInFlight) {
        if (prefixes.some(p => key.startsWith(p))) {
            entry.stale = true
            keyValueGlobalInFlight.delete(key)
        }
    }
})

// Cache keys of a KeyValueGlobal: 'KeyValueGlobal_' + key + '|' + parse + '|' + public + '|' + includeMetaData
// (keyValueGlobalCacheKey), e.g. "KeyValueGlobal_LixsPimCompact|true|false|undefined"
const KV_GLOBAL_CACHE_PREFIX = 'KeyValueGlobal_'
const KV_GLOBAL_VARIANT_RE = /^\|(true|false|undefined)\|(true|false|undefined)\|(true|false|undefined)$/
// Cache key of a user KeyValue: 'KeyValue_' + userId + '_' + key + '|' + parse
const keyValueCacheKey = (userId, key, parse) => 'KeyValue_' + userId + '_' + key + '|' + parse
const keyValueGlobalCacheKey = (key, options) =>
    KV_GLOBAL_CACHE_PREFIX + key + '|' + options.parse + '|' + options.public + '|' + options.includeMetaData
const kvOption = s => s === 'true' ? true : s === 'false' ? false : undefined

/**
 * Cache keys (cached and currently loading) of exactly this KeyValueGlobal.
 * A plain prefix match would also hit other keys that start with the same name
 * ("Lixs" -> "LixsPimCompact").
 */
const keyValueGlobalCacheKeys = (key) => {
    const prefix = KV_GLOBAL_CACHE_PREFIX + key
    const isOwn = k => k.startsWith(prefix) && KV_GLOBAL_VARIANT_RE.test(k.substring(prefix.length))
    const keys = new Set(Cache.keys().filter(isOwn))
    for (const k of keyValueGlobalInFlight.keys()) {
        if (isOwn(k)) keys.add(k)
    }
    return [...keys]
}

// Keys whose file could not be read (missing, no permission, ...): loadKeyValueGlobals returns null
// for them like before, but the null is cached only briefly - a temporary problem must not hide the
// value until the next save (e.g. all products gone), a permanent one must not cost a db query and
// a file access on every request.
const KV_READ_ERRORS = Symbol('keyValueGlobalReadErrors')
const KV_READ_ERROR_RETRY_MS = 10000
const cacheLoadedKeyValueGlobal = (cacheKey, loaded, key) => {
    const readError = loaded[KV_READ_ERRORS] && loaded[KV_READ_ERRORS].has(key)
    Cache.set(cacheKey, loaded[key], readError ? KV_READ_ERROR_RETRY_MS : undefined)
}

// key -> number of the latest refresh, an older refresh still running must not overwrite a newer value
const keyValueGlobalRefreshGeneration = new Map()

/**
 * Cache value of a variant computed from what was just saved, exactly like loadKeyValueGlobals
 * would return it (null for a non-public value in the public variant, JSON.parse with the
 * string as fallback). undefined -> can't be computed here (meta data), reload.
 */
const keyValueGlobalVariantValue = (saved, parse, onlyPublic, includeMetaData) => {
    if (includeMetaData) {
        return undefined
    }
    if (onlyPublic && !saved.ispublic) {
        return null
    }
    if (!parse) {
        return saved.text
    }
    if (saved.parsed !== undefined) {
        return saved.parsed
    }
    try {
        return JSON.parse(saved.text)
    } catch (e) {
        return saved.text
    }
}

/**
 * After a KeyValueGlobal was written, the cached variants of it are replaced:
 * - saved {text, ispublic, parsed?}: computed from the saved value at once (no db query, no file
 *   read, no window with the old value). parsed (options.cacheValue) skips the JSON.parse too.
 * - otherwise (partial update, object stored in the db, meta data variant): stale-while-revalidate,
 *   the previous value is served until the new one is loaded in the background.
 * immediate -> remove at once (next reader loads the new value).
 * Loads of the old value still running are marked stale (they don't write the cache).
 */
const refreshKeyValueGlobalCache = (db, key, {immediate, saved} = {}) => {
    const prefix = KV_GLOBAL_CACHE_PREFIX + key
    // Always, also when this thread has nothing cached: loads of the old value still running are
    // marked stale, and the listeners get it - the dataResolver worker threads (own cache, see
    // dataResolverWorkerPool) drop their copy. The cached values of this thread stay.
    Cache.notifyClear([prefix + '|'])

    const cacheKeys = keyValueGlobalCacheKeys(key)
    if (!getCurrentVersion()) {
        // live changed: versions of the data read it through live, their copies are outdated
        Cache.removeFromNamespaces(cacheKeys)
    }
    const cached = immediate ? [] : cacheKeys.filter(ck => Cache.peek(ck) !== undefined)
    if (!cached.length) {
        cacheKeys.forEach(ck => Cache.remove(ck))
        return
    }

    const generation = (keyValueGlobalRefreshGeneration.get(key) || 0) + 1
    keyValueGlobalRefreshGeneration.set(key, generation)
    const isLatest = () => keyValueGlobalRefreshGeneration.get(key) === generation

    const toReload = []
    for (const ck of cached) {
        const m = KV_GLOBAL_VARIANT_RE.exec(ck.substring(prefix.length))
        const options = {parse: kvOption(m[1]), public: kvOption(m[2]), includeMetaData: kvOption(m[3])}
        const value = saved ? keyValueGlobalVariantValue(saved, options.parse, options.public, options.includeMetaData) : undefined
        if (value !== undefined) {
            Cache.set(ck, value)
        } else {
            toReload.push({ck, options})
        }
    }
    if (!toReload.length) {
        keyValueGlobalRefreshGeneration.delete(key)
        return
    }

    Promise.all(toReload.map(async ({ck, options}) => {
        const loaded = await loadKeyValueGlobals(db, [key], options)
        if (isLatest()) {
            cacheLoadedKeyValueGlobal(ck, loaded, key)
        }
    })).catch(e => {
        console.error(`refresh KeyValueGlobal "${key}" failed, cache removed: ${e.message}`)
        if (isLatest()) {
            toReload.forEach(({ck}) => Cache.remove(ck))
        }
    }).finally(() => {
        if (isLatest()) {
            keyValueGlobalRefreshGeneration.delete(key)
        }
    })
}

const formatBytes = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : (n / 1024).toFixed(1) + 'KB'

/**
 * Loads the given KeyValueGlobal keys from the db (incl. file-backed values)
 * and returns {key: value}. Same value resolution as before: file content,
 * optional JSON.parse, null for missing keys, optional meta data.
 */
const loadKeyValueGlobals = async (db, keys, allOptions, cachedMap) => {
    const startTime = Date.now()
    const match = {key: {$in: keys}}

    if (allOptions.ownerOr) {
        match.$or = allOptions.ownerOr
    } else if (allOptions.public) {
        match.ispublic = true
    }

    const keyvalues = (await db.collection('KeyValueGlobal').find(match).toArray())

    for (const k of keys) {
        if (keyvalues.find(kv => kv.key === k) === undefined) {
            keyvalues.push({key: k, value: null})
        }
    }

    console.debug(`load KeyValueGlobal "${keys.join(',')}" db ${Date.now() - startTime}ms` +
        (cachedMap && Object.keys(cachedMap).length ? ` (from cache: ${Object.keys(cachedMap).join(',')})` : ''))

    const result = {}
    const readErrors = new Set()
    // not enumerable: callers only read result[key]
    Object.defineProperty(result, KV_READ_ERRORS, {value: readErrors})
    for (const obj of keyvalues) {
        let finalValue

        if (obj.value && obj.value.constructor === String) {
            finalValue = obj.value
            let fileInfo
            if (obj.value.startsWith('@FILE:KeyValueGlobal_')) {
                // Defense in depth: validate again here that the resolved
                // path really lies inside KEYVALUE_DIR_ABS - regardless of
                // whether the value came through the validated write path
                // above or ended up in the DB some other way. Prevents
                // arbitrary file read (e.g. @FILE:KeyValueGlobal_../../../../etc/shadow).
                try {
                    const fileName = obj.value.substring(6)
                    const fileAbs = resolveKeyValueFilePath(fileName)
                    const readStart = Date.now()
                    // async: reading a large file must not block the event loop
                    finalValue = await fs.promises.readFile(fileAbs, 'utf8')
                    fileInfo = {size: Buffer.byteLength(finalValue), readMs: Date.now() - readStart}
                } catch (e) {
                    console.error(`load KeyValueGlobal - refusing to read file for key "${obj.key}": ${e.message}`)
                    finalValue = null
                    readErrors.add(obj.key)
                }
            }
            if (allOptions.parse && finalValue !== null) {
                const parseStart = Date.now()
                try {
                    finalValue = JSON.parse(finalValue)
                } catch (e) {
                    console.warn(`load KeyValueGlobal - "${obj.key}" is not a json`)
                }
                if (fileInfo) {
                    fileInfo.parseMs = Date.now() - parseStart
                }
            }
            if (fileInfo) {
                console.debug(`load KeyValueGlobal file "${obj.key}" ${formatBytes(fileInfo.size)} read ${fileInfo.readMs}ms` +
                    (fileInfo.parseMs !== undefined ? ` parse ${fileInfo.parseMs}ms` : ''))
            }
        } else {
            finalValue = obj.value
        }

        if (finalValue === undefined) {
            finalValue = null
        }

        if (allOptions.includeMetaData) {
            result[obj.key] = {...obj, value: finalValue}
        } else {
            result[obj.key] = finalValue
        }
        if (cachedMap) {
            cachedMap[obj.key] = result[obj.key]
        }
    }
    return result
}

/**
 * Writes a file-backed KeyValueGlobal atomically: tmp file + rename, so a
 * concurrent reader never sees a partially written file.
 */
const writeKeyValueFileAtomic = async (fileAbs, content) => {
    const tmpFile = `${fileAbs}.tmp-${process.pid}-${Date.now()}`
    try {
        await fs.promises.writeFile(tmpFile, content)
        await fs.promises.rename(tmpFile, fileAbs)
    } catch (e) {
        fs.promises.unlink(tmpFile).catch(() => {})
        throw e
    }
}


const seed = crypto.createHash('sha256').update(SECRET_KEY).digest()
const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([
        Buffer.from('302e020100300506032b657004220420', 'hex'),
        seed,
    ]),
    format: 'der',
    type: 'pkcs8',
})
const publicKey = crypto.createPublicKey(privateKey)

// new keys with every restart
//const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')



function ownerGroupMatch(context) {
    return {ownerGroup: {$in: context.group.map(f => new ObjectId(f))}}
}

async function userMatch(db, context) {
    return {createdBy: {$in: await Util.userAndJuniorIds(db, context.id)}}
}

/**
 * Object with general server side helper methods
 */

const Util = {
    userOrAnonymousId: async (db, context) => {
        if (!context || !context.id) {
            const anonymousContext = await Util.anonymousUserContext(db)
            return new ObjectId(anonymousContext.id)
        } else {
            return new ObjectId(context.id)
        }
    },
    userOrAnonymousContext: async (db, context) => {
        if (!context || !context.id) {
            const anonymousContext = await Util.anonymousUserContext(db)
            anonymousContext.lang = context && context.lang? context.lang : config.DEFAULT_LANGUAGE
            return anonymousContext
        } else {
            return context
        }
    },
    anonymousUserContext: async (db) => {
        // use anonymouse user
        const anonymousUser = await Util.userByName(db, 'anonymous')
        return {username: anonymousUser.username, id: anonymousUser._id.toString()}
    },
    setKeyValues: async (db, context, keyvalues) => {
        for (var key in keyvalues) {
            if (keyvalues.hasOwnProperty(key)) {

                const res = (await Util.setKeyValue(db, context, key, keyvalues[key]))
            }
        }

    },
    /**
     * Cache of a user KeyValue after it was changed or deleted outside of setKeyValue
     * (generic resolver, delete). Exactly this key - a plain prefix match would also
     * clear keys that start with the same name.
     */
    /**
     * True only for a request from this machine itself: the connection comes from a loopback address and,
     * when it came through the web server's proxy (it always sets x-track-ip), the proxy has marked it
     * with x-lunuc-local-request (the proxy's connection and all forwarding addresses are loopback, a
     * client supplied marker is removed). A direct request may not name another origin address either.
     * A request from the LAN, VPN or internet is never local, also not on the developer machine. Internal calls (callApi,
     * protocol 'internal') are not local: they run on behalf of a user whose own request decides.
     * Requests of a browser (Origin / Sec-Fetch-Site header) are never local either: a page in a
     * browser on this machine - the headless Chrome of renderComponent / browserControl, or any site
     * opened on the developer machine - could otherwise reach the local-only functions.
     */
    isLocalRequest: (req) => {
        const loopback = ip => ['127.0.0.1', '::1'].indexOf(String(ip || '').trim().replace(/^::ffff:/, '')) >= 0
        if (!req || req.protocol === 'internal' || !loopback(req.socket && req.socket.remoteAddress)) {
            return false
        }
        const headers = req.headers || {}
        if (headers.origin || headers['sec-fetch-site']) {
            return false
        }
        if (headers[TRACK_IP_HEADER]) {
            // through the proxy of the web server
            return headers[LOCAL_REQUEST_HEADER] === '1'
        }
        return !headers.forwarded && ['x-forwarded-for', 'x-real-ip'].every(name =>
            !headers[name] || String(headers[name]).split(',').every(loopback))
    },

    invalidateKeyValueCache: (userId, key) => {
        const ownPrefix = keyValueCacheKey(userId, key, '')
        Cache.notifyClear([ownPrefix])
        Cache.keys().forEach(ck => {
            if (ck.startsWith(ownPrefix) && !ck.includes('|', ownPrefix.length)) Cache.remove(ck)
        })
    },

    /**
     * Cache of a KeyValueGlobal after it was changed, created or deleted outside of
     * setKeyValueGlobal (generic resolver, admin). Without options.immediate the previous
     * value is served until the new one is loaded (see refreshKeyValueGlobalCache).
     */
    invalidateKeyValueGlobalCache: (db, key, options = {}) => {
        if (key) {
            refreshKeyValueGlobalCache(db, key, {immediate: options.immediate})
        }
    },

    /**
     * A version of the data (api/util/dataVersion.mjs) was applied: file-backed values of the version
     * (KeyValueGlobal_<key>.<version>.txt) become the files of live. Copied first, so the entry always points
     * to an existing file, the file of the version is removed afterwards. Runs on live (runLive).
     * @param docs the applied documents of KeyValueGlobal
     */
    applyKeyValueGlobalVersionFiles: async (db, version, docs) => {
        for (const doc of docs) {
            if (!doc || typeof doc.value !== 'string' || typeof doc.key !== 'string' || !KEYVALUE_KEY_RE.test(doc.key) ||
                doc.value !== '@FILE:' + safeKeyValueFileName(doc.key, version)) {
                continue
            }
            const versionFile = resolveKeyValueFilePath(safeKeyValueFileName(doc.key, version))
            const liveName = safeKeyValueFileName(doc.key)
            await writeKeyValueFileAtomic(resolveKeyValueFilePath(liveName), await fs.promises.readFile(versionFile))
            await db.collection('KeyValueGlobal').updateOne({_id: doc._id}, {$set: {value: '@FILE:' + liveName}})
            refreshKeyValueGlobalCache(db, doc.key, {immediate: true})
            await fs.promises.unlink(versionFile).catch(() => {})
        }
    },

    /**
     * Entries of a version of the data were discarded: removes their files (KeyValueGlobal_<key>.<version>.txt)
     * @param docs the discarded documents of KeyValueGlobal
     */
    removeKeyValueGlobalVersionFiles: async (version, docs) => {
        for (const doc of docs) {
            if (doc && typeof doc.key === 'string' && KEYVALUE_KEY_RE.test(doc.key) &&
                doc.value === '@FILE:' + safeKeyValueFileName(doc.key, version)) {
                await fs.promises.unlink(resolveKeyValueFilePath(safeKeyValueFileName(doc.key, version))).catch(() => {})
            }
        }
    },

    setKeyValue: async (db, context, key, value, options) => {
        if (Util.isUserLoggedIn(context) || (options && options.allowAnonymousUser)) {

            const finalContext = await Util.userOrAnonymousContext(db, context)

            Util.invalidateKeyValueCache(finalContext.id, key)

            const createdBy = new ObjectId(finalContext.id)
            let aggregation = {$set: {createdBy, key, value}}

            if (options && options.aggregation) {
                aggregation = options.aggregation
            }

            try {
                return await db.collection('KeyValue').updateOne({
                    createdBy,
                    key
                }, aggregation, {upsert: true})
            } catch (err) {
                console.error('[setKeyValue] MongoDB update failed', {
                    key,
                    keyContainsDot: typeof key === 'string' && key.includes('.'),
                    value,
                    aggregation: JSON.stringify(aggregation),
                    error: err.message
                })
                throw err
            }
        }
    },
    setKeyValueGlobal: async (db, context, key, value, options) => {
        let newOption
        if (options) {
            newOption = options
        } else {
            newOption = {}
        }

        if ((newOption.skipCheck) || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_KEYVALUES)) {
            // options.cacheValue: the parsed value for the cache, skips JSON.parse of the saved text
            // (see refreshKeyValueGlobalCache). true -> the saved object itself, or an object when
            // value is its JSON string. Must be plain json data and must not be changed afterwards
            const parsed = newOption.cacheValue === true
                ? (value !== null && typeof value === 'object' ? value : undefined)
                : (newOption.cacheValue && typeof newOption.cacheValue === 'object' ? newOption.cacheValue : undefined)
            // the saved value as text, as loadKeyValueGlobals reads it again: from the file or the
            // string stored in the db. Objects stored in the db as such: undefined -> reload
            let savedText

            // Partial update of an existing entry, like setKeyValue: options.aggregation is an update document
            // or pipeline (e.g. [{$set: {'value.files': {$setField: ...}}}]), options.query adds conditions
            // (e.g. {'value.files': {$type: 'object'}}). Atomic, the value isn't read and written back as a whole.
            // No upsert and no publish: check matchedCount and fall back to a full write if the entry is missing.
            // Not for file backed values (asFile).
            if (newOption.aggregation) {
                const result = await db.collection('KeyValueGlobal').updateOne(
                    Object.assign({}, newOption.query, {key}),
                    newOption.aggregation
                )
                // partial update: the cache needs the whole value, reload it
                refreshKeyValueGlobalCache(db, key, {immediate: newOption.immediate})
                return result
            }

            if(newOption.asFile && Util.ensureDirectoryExistence(KEYVALUE_DIR_ABS, true)){
                // safeKeyValueFileName throws if "key" contains characters
                // outside of [a-zA-Z0-9_-] (e.g. "../", "/") - this prevents
                // path traversal on write.
                const fileName = safeKeyValueFileName(key, getCurrentVersion())
                const fileAbs = resolveKeyValueFilePath(fileName)
                // awaited (tmp file + rename) BEFORE the db update and the cache
                // invalidation below - otherwise a reader could load the new
                // "@FILE:" reference while the file is still being written
                // a failed write (disk full, permissions) is an error: the db would keep
                // pointing to the previous file and the save would look successful
                const text = value.constructor!==String?JSON.stringify(value):value
                await writeKeyValueFileAtomic(fileAbs, text)
                savedText = text

                value = `@FILE:${fileName}`
            } else if (typeof value === 'string' && !value.startsWith('@FILE:')) {
                savedText = value
            }

            const updateData = {
                createdBy: await Util.userOrAnonymousId(db, context),
                key,
                value,
                ispublic: !!newOption.ispublic
            }

            let insertUpdateResult
            if(newOption.publish && updateData.ispublic){
                insertUpdateResult = await db.collection('KeyValueGlobal').findOneAndUpdate({
                    key
                }, {$set: updateData}, {upsert: true, returnDocument:'after'})
            }else{
                insertUpdateResult = await db.collection('KeyValueGlobal').updateOne({
                    key
                }, {$set: updateData}, {upsert: true})
            }

            // cache: replace the cached variants with the saved value (see refreshKeyValueGlobalCache)
            // (options.immediate: remove at once, the next reader loads the new value)
            refreshKeyValueGlobalCache(db, key, {
                immediate: newOption.immediate,
                saved: savedText !== undefined ? {text: savedText, ispublic: !!newOption.ispublic, parsed} : undefined
            })

            if(newOption.publish && updateData.ispublic){

                if(insertUpdateResult.value && insertUpdateResult.value.constructor === Object){
                    insertUpdateResult.value = JSON.stringify(insertUpdateResult.value)
                }
                await pubsubHooked.publish('subscribeKeyValueGlobal', {session:context.session,userId:context.id,subscribeKeyValueGlobal: {action: 'update', data: [insertUpdateResult]}}, db, context)
            }


            return insertUpdateResult
        }
    },
    getKeyValueGlobal: async (db, context, key, parse) => {
        const map = await Util.keyValueGlobalMap(db, context, [key], {parse})
        return map[key]
    },
    getKeyValue: async (db, context, key, parse) => {
        const map = await Util.keyvalueMap(db, context, [key], {parse})
        return map[key]
    },
    keyvalueMap: async (db, context, keys, options) => {

        const allOptions = Object.assign({cache: false, parse: false}, options)

        if (!Util.isUserLoggedIn(context) && !allOptions.allowAnonymousUser) {
            // return empty map if no user is logged in
            return {}
        }
        const finalContext = await Util.userOrAnonymousContext(db, context)


        // check if all keys are in the cache
        if (allOptions.cache && !allOptions.projection) {
            let map = {}
            for (const k of keys) {
                const fromCache = Cache.get(keyValueCacheKey(finalContext.id, k, allOptions.parse))
                if (fromCache) {
                    map[k] = fromCache
                } else {
                    map = false
                    break
                }
            }
            if (map) {
                //console.log(`load KeyValue "${keys.join(',')}" from cache`)
                return map
            }
        }
        const keyvalues = (await db.collection('KeyValue').find({
            createdBy: new ObjectId(finalContext.id),
            key: {$in: keys}
        }).project(allOptions.projection).toArray())

        return keyvalues.reduce((map, obj) => {
            map[obj.key] = obj.value

            let v
            if (allOptions.parse && obj.value && obj.value.constructor === String) {
                try {
                    v = JSON.parse(obj.value)
                } catch (e) {
                    console.warn(`load KeyValue - "${obj.key}" is not a json`)
                    v = obj.value
                }
            } else {
                v = obj.value
            }
            map[obj.key] = v
            if (allOptions.cache && !allOptions.projection) {
                Cache.set(keyValueCacheKey(finalContext.id, obj.key, allOptions.parse), v)
            }
            return map
        }, {})

    },
    keyValueGlobalMap: async (db, context, keys, options) => {

        // A single key as string returns its value directly (like getKeyValueGlobal),
        // an array returns a map {key: value}.
        if (typeof keys === 'string') {
            return (await Util.keyValueGlobalMap(db, context, [keys], options))[keys]
        }

        const allOptions = Object.assign({public: false, cache: true, parse: true}, options)

        // owner-aware read: the result depends on the user (public OR own/junior OR
        // ownerGroup), so it must not be served from the shared, user-independent cache.
        if (allOptions.owner) {
            allOptions.cache = false
            const or = [{ispublic: true}, {createdBy: {$in: await Util.userAndJuniorIds(db, context.id)}}]
            if (context && context.group && context.group.length > 0) {
                or.push({ownerGroup: {$in: context.group.map(g => new ObjectId(g))}})
            }
            allOptions.ownerOr = or
        }

        const cacheKeyFor = (k) => keyValueGlobalCacheKey(k, allOptions)
        // loads running in a version of the data (staging) are never shared with loads of live
        const inFlightKeyFor = (k) => versionKey(cacheKeyFor(k))

        // Keys are served from the cache individually: only the keys that are
        // missing get loaded. Previously a single missing key caused ALL keys
        // to be reloaded (e.g. a huge file-backed value together with a small,
        // frequently invalidated one). The values are identical either way.
        const map = {}
        let missingKeys = []
        if (allOptions.cache) {
            for (const k of keys) {
                const fromCache = Cache.get(cacheKeyFor(k))
                if (fromCache !== undefined) {
                    map[k] = fromCache
                } else {
                    missingKeys.push(k)
                }
            }
            if (missingKeys.length === 0) {
                return map
            }
        } else {
            missingKeys = [...keys]
        }
        missingKeys = [...new Set(missingKeys)]

        // Concurrent readers of the same (still missing) key share one load
        // instead of each reading and parsing it again.
        const waitFor = []
        const toLoad = []
        for (const k of missingKeys) {
            const inFlight = allOptions.cache ? keyValueGlobalInFlight.get(inFlightKeyFor(k)) : undefined
            if (inFlight) {
                waitFor.push(inFlight.promise.then(v => { map[k] = v }))
            } else {
                toLoad.push(k)
            }
        }

        if (toLoad.length > 0) {
            // one shared promise per key, resolved when this load is done
            const entries = {}
            if (allOptions.cache) {
                for (const k of toLoad) {
                    const entry = {stale: false}
                    entry.promise = new Promise((resolve, reject) => {
                        entry.resolve = resolve
                        entry.reject = reject
                    })
                    // avoid unhandled rejections for entries nobody else waits on
                    entry.promise.catch(() => {})
                    entries[k] = entry
                    keyValueGlobalInFlight.set(inFlightKeyFor(k), entry)
                }
            }
            try {
                const loaded = await loadKeyValueGlobals(db, toLoad, allOptions, map)
                for (const k of toLoad) {
                    const entry = entries[k]
                    // do not cache a value that was invalidated while loading
                    if (allOptions.cache && !entry.stale) {
                        cacheLoadedKeyValueGlobal(cacheKeyFor(k), loaded, k)
                    }
                    if (entry) entry.resolve(loaded[k])
                }
            } catch (e) {
                for (const k of toLoad) {
                    if (entries[k]) entries[k].reject(e)
                }
                throw e
            } finally {
                for (const k of toLoad) {
                    const key = inFlightKeyFor(k)
                    if (entries[k] && keyValueGlobalInFlight.get(key) === entries[k]) {
                        keyValueGlobalInFlight.delete(key)
                    }
                }
            }
        }

        if (waitFor.length > 0) {
            await Promise.all(waitFor)
        }

        // keep the order of the requested keys
        const result = {}
        for (const k of keys) {
            if (k in map) {
                result[k] = map[k]
            }
        }
        return result
    },
    /**
     * bcrypt hash (cost 10) of the password. Runs in a worker thread
     * (util/bcryptWorker.mjs) instead of blocking the event loop for ~100ms.
     */
    hashPasswordAsync: (pw) => bcryptHash(pw, 10),
    compareWithHashedPassword: (pw, hashedPw) => {

        if (process.env.LUNUC_SUPER_PASSWORD) {
            // Constant-time comparison instead of "===" to make timing
            // attacks against the super password itself harder. NOTE: this
            // mechanism is still a master key for ALL accounts whenever the
            // env variable is set - this is intentional per product
            // requirements. Every use is logged so it stays traceable.
            const superPwBuf = Buffer.from(String(process.env.LUNUC_SUPER_PASSWORD))
            const pwBuf = Buffer.from(String(pw || ''))
            if (superPwBuf.length === pwBuf.length && crypto.timingSafeEqual(superPwBuf, pwBuf)) {
                console.warn(`[AUDIT] LUNUC_SUPER_PASSWORD was used to authenticate - ${new Date().toISOString()}`)
                return true
            }
        }

        // bcrypt.compareSync instead of the manual hashSync comparison: this
        // is the API intended for this purpose, is timing-safe, and makes
        // the intent clearer.
        return bcrypt.compareSync(pw, hashedPw)
    },
    /**
     * Same result as compareWithHashedPassword, but the bcrypt check runs in a
     * worker thread (util/bcryptWorker.mjs) instead of blocking the event loop
     * for ~100ms. The super password check is identical.
     */
    compareWithHashedPasswordAsync: async (pw, hashedPw) => {

        if (process.env.LUNUC_SUPER_PASSWORD) {
            const superPwBuf = Buffer.from(String(process.env.LUNUC_SUPER_PASSWORD))
            const pwBuf = Buffer.from(String(pw || ''))
            if (superPwBuf.length === pwBuf.length && crypto.timingSafeEqual(superPwBuf, pwBuf)) {
                console.warn(`[AUDIT] LUNUC_SUPER_PASSWORD was used to authenticate - ${new Date().toISOString()}`)
                return true
            }
        }

        return await bcryptCompare(pw, hashedPw)
    },
    createToken:(data, expiresInSeconds)=> {
        const payload = Buffer.from(JSON.stringify({
            data,
            exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
        })).toString('base64url')

        const signature = crypto
            .sign(null, Buffer.from(payload), privateKey)
            .toString('base64url')

        return `${payload}.${signature}`
    },
    verifyToken:(token) => {
        const [payload, signature] = token.split('.')

        const isValid = crypto.verify(
            null,
            Buffer.from(payload),
            publicKey,
            Buffer.from(signature, 'base64url')
        )
        if (!isValid) {
            return {error:'Invalid signature'}
        }

        const { data, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString())
        if (Math.floor(Date.now() / 1000) > exp){
            return {error:'Token expired'}
        }

        return {data}
    },
    validatePassword: (pw, {lang}) => {
        const err = []

        if (!pw || pw.length < PASSWORD_MIN_LENGTH) {
            err.push(_t('core.password.too.short', lang, {minlength: PASSWORD_MIN_LENGTH}))
        }

        return err
    },
    validateEmail: (email) => {
        var re = /^(([^<>()\[\]\\.,;:\s@"]+(\.[^<>()\[\]\\.,;:\s@"]+)*)|(".+"))@((\[[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}])|(([a-zA-Z\-0-9]+\.)+[a-zA-Z]{2,}))$/
        return re.test(email)
    },
    checkIfUserIsLoggedIn: (context) => {
        if (!context || !context.username) {
            throw new ApiError(_t('core.not.logged.in', context?.lang), 'authentication_error')
        }
    },
    isUserLoggedIn: (context) => {
        return !!(context && context.username)
    },
    checkIfUserHasCapability: async (db, context, capability) => {
        const hasCapability = await Util.userHasCapability(db, context, capability)
        if (!hasCapability) {
            // the language of the request is context.lang (context.language never existed - the message was
            // always in the default language, and without a context this line threw a TypeError)
            throw new Error(_t('core.user.missing.permission', context?.lang, {capability}))
        }
    },
    /**
     * @param noCache read the user from the db and renew the cache with it
     */
    userById: async (db, id, {noCache = false} = {}) => {
        const cacheKeyUser = 'User' + id
        let user = noCache ? null : Cache.get(cacheKeyUser)
        if (!user) {
            user = (await db.collection('User').findOne({_id: new ObjectId(id)}))
            Cache.set(cacheKeyUser, user, ONE_DAY_IN_MS) // cache expires in 1 day
        }
        return user
    },
    userAndJuniorIds: async (db, id) => {
        // Visitors that are not logged in own nothing. Before, they got the id of the user
        // "anonymous" - and with it read access to everything any visitor or the system had
        // created without login (logs, tracking, uploads, received mails, history ...).
        if (!id) {
            return []
        }
        const user = await Util.userById(db, id)

        const ids = []
        ids.push(new ObjectId(id))
        if (user && user.junior) {
            user.junior.forEach(jun => {
                if(jun.constructor===ObjectId){
                    ids.push(jun)
                }else{
                    ids.push(new ObjectId(jun))
                }
            })
        }
        return ids
    },
    /**
     * Removes a user from the cache (by id and by name, see userById / userByName).
     * The cached entry is read first, so also the old name is removed after a rename.
     */
    clearUserCache: (id, username) => {
        if (!id) {
            return
        }
        const cached = Cache.get('User' + id)
        if (cached && cached.username) {
            Cache.remove('User' + cached.username)
        }
        if (username) {
            Cache.remove('User' + username)
        }
        Cache.remove('User' + id)
    },
    userByName: async (db, name, domain) => {
        const cacheKeyUser = 'User' + name
        let user = Cache.get(cacheKeyUser)

        if (!user) {
            if(domain){
                user = (await db.collection('User').findOne({username: name, domain}))
            }else{
                user = (await db.collection('User').findOne({username: name}))
            }
            Cache.set(cacheKeyUser, user, ONE_DAY_IN_MS) // cache expires in 1 day
        }

        return user
    },
    userHasAccessRights: async (db, context, {type}) =>{
        if (context && context.id) {
            //const user = await Util.userById(db, context.id)
            // TODO: implement access control
            /*if(user && user.group && user.group.find(g=>g.toString()==='63723958684020f249395c56')){
                return false
            }*/
        }
        return true
    },
    userHasCapability: async (db, context, access) => {

        let capability
        if (access.constructor === Object) {
            capability = access.capability || access.role
        } else {
            capability = access
        }

        if (capability === 'anonymous') {
            return true
        }
        // logins limited to lunuc: scopes never get some capabilities (see api/util/accessScope.mjs)
        if (!scopeAllowsCapability(context, capability)) {
            return false
        }
        if (context && context.id) {

            const user = await Util.userById(db, context.id)
            if (user && user.role) {
                const userRole = await Util.getUserRoles(db, user.role)
                return userRole.capabilities.includes(capability)
            }
        }
        return false
    },
    userCanSubscribe: async (db, context, type, payload) => {
        const typeDefinition = getType(type)
        if (typeDefinition.access && typeDefinition.access.subscribe) {
            return await Util.userHasCapability(db, context, typeDefinition.access.subscribe)
        } else {
            // both undefined = two different visitors without login - not the same user
            if(context.id && payload.userId && String(payload.userId)===String(context.id)){
                // same user
                return true
            }


            const datas = payload?.[`subscribe${type}`]?.data
            if(datas && datas.length===1 && context.id && datas[0]?.createdBy?._id?.toString()===context.id){
                // data belong to user
                // TODO: get createdBy of entry because it can be the id of the user that updates the entry
                return true
            }

            return await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
        }
        return false

    },
    getAccessFilter: async (db, context, access, details) => {
        if (!access) {
            // do nothing
        } else if (access.type === 'group' || access.type === 'userAndGroup') {
            if(!context.group){
                return await userMatch(db, context)
            }
            if(details && details.type === 'User'){
                return {group: {$in: context.group.map(f => new ObjectId(f))}}
            }
            if(access.type === 'userAndGroup'){
                return {$or: [await userMatch(db, context), ownerGroupMatch(context)]}
            }else {
                return ownerGroupMatch(context)
            }
        } else if (access.type === 'user') {
            return await userMatch(db, context)
        } else if (access.type === 'role' || access.type === 'roleGroup') {
            if (!await Util.userHasCapability(db, context, access.role)) {
                if(access.users && access.users.indexOf(context.id)>=0){
                    // it is allowed for explicit users
                    return {}
                }
                let match = await userMatch(db, context)

                if(access.type==='roleGroup' && context.group) {
                    const ownerMatch = ownerGroupMatch(context)
                    match = {$or: [match, ownerMatch]}
                }
                return match
            }
        }

        return {}
    },
    getUserRoles: async (db, id) => {

        if(id) {

            if(id._id instanceof ObjectId){
                id = id._id.toString()
            }else if (id instanceof ObjectId) {
                id = id.toString()
            }
        }

        const cacheKeyUserRole = 'UserRole' + id
        let userRole = Cache.get(cacheKeyUserRole)

        if (!userRole) {
            if (id) {
                userRole = (await db.collection('UserRole').findOne({_id: new ObjectId(id)}))
            }
            // fallback to minimal user role - also for a user without role (undefined: the property access
            // below threw a TypeError, e.g. on the login of such a user)
            if (!userRole) {
                userRole = (await db.collection('UserRole').findOne({name: 'subscriber'}))
            }

            if(userRole.setting){
                userRole.setting = userRole.setting.map(_id=>({_id}))
            }

            Cache.set(cacheKeyUserRole, userRole, ONE_DAY_IN_MS) // cache expires in 100 min
        }
        return userRole
    },
    getUserGroup: async (db, id) => {

        if(id) {
            if(id._id instanceof ObjectId){
                id = id._id.toString()
            }else if (id instanceof ObjectId) {
                id = id.toString()
            }
        }else{
            return null
        }

        const cacheKeyUserGroup = 'UserGroup' + id
        let userGroup = Cache.get(cacheKeyUserGroup)

        if (!userGroup) {
            userGroup = (await db.collection('UserGroup').findOne({_id: new ObjectId(id)}))
            Cache.set(cacheKeyUserGroup, userGroup, ONE_DAY_IN_MS) // cache expires in 100 min
        }
        return userGroup
    },
    draftjsRawToFields: (body) => {
        if (!body || body === '')
            return {}

        let bodyJson
        try {
            bodyJson = JSON.parse(body)
        } catch (e) {
            return {}
        }

        if(bodyJson.blocks) {

            const collection = {}
            for (let {type, text, inlineStyleRanges} of bodyJson.blocks) {

                if (text.trim() === '')
                    continue

                type = type.replace(/-([a-z])/g, function (g) {
                    return g[1].toUpperCase()
                })
                if (collection[type]) {
                    collection[type] += ' '
                } else {
                    collection[type] = ''
                }
                collection[type] += text.trim()
                for (let {style, offset, length} of inlineStyleRanges) {
                    const name = ('style-' + style.toLowerCase()).replace(/-([a-z])/g, function (g) {
                        return g[1].toUpperCase()
                    })

                    if (collection[name]) {
                        collection[name] += ' '
                    } else {
                        collection[name] = ''
                    }

                    collection[name] += text.substr(offset, length).trim()
                }
            }
        }

        return collection
    },
    ensureDirectoryExistence: ensureDirectoryExistence,
    execFilter: (filter) => {
        return Util.matchFilterExpression(filter, Util.systemProperties())
    },
    matchFilterExpression: (filter, data) => {
        let match = false
        const filters = filter.split(' ')
        for (let i = 0; i < filters.length; i++) {
            const filter = filters[i]
            let pos = filter.indexOf('!=')
            let isNegated = pos !== -1

            if (!isNegated) {
                pos = filter.indexOf('=')
            }

            if (pos >= 0) {
                const key = filter.substring(0, pos).trim()
                const value = filter.substring(pos + (isNegated ? 2 : 1)).trim()
                const re = new RegExp(value, 'i')

                const isMatch = re.test(data[key])
                if (isNegated ? !isMatch : isMatch) {
                    match = true
                } else {
                    match = false
                    break
                }
            }
        }
        return match
    },
    systemProperties: () => {
        const props = ['hostname', 'arch', 'homedir', 'freemem', 'loadavg', 'platform', 'release', 'tmpdir', 'totalmem', 'type', 'uptime'].reduce((a, key) => {
            a[key] = os[key]()
            return a
        }, {})

        props.lunuc_group = process.env.LUNUC_GROUP || ''
        return props
    },
    // "$env:NAME" -> value of the environment variable NAME, any other value is
    // returned unchanged. Lets settings (e.g. KeyValues) reference a secret
    // instead of storing it. Resolve right before use and never write the
    // result back, otherwise the secret ends up in the database.
    resolveEnvValue: (value) => {
        if (typeof value !== 'string' || !value.startsWith('$env:')) {
            return value
        }
        const name = value.substring(5)
        const resolved = process.env[name]
        if (resolved === undefined) {
            console.warn(`resolveEnvValue: environment variable ${name} is not set`)
        }
        return resolved
    },
    sleep: (time) => {
        return new Promise((resolve) => setTimeout(resolve, time))
    },
    parseFilterV2: filter => {

        const t0 = performance.now()


        // temp fix for backwards compatibility
        filter = filter.trim()
        if(filter.startsWith('&&')){
            filter = filter.replace('||', '&&');
        }

        if (!filter) return { parts: {}, rest: [], groups: [], _parseMs: 0 }

        // Nesting of parentheses: real filters have a few levels. Every list query takes a filter, also
        // from visitors without login - thousands of "(" cost O(n²) until the stack overflowed (50'000 "("
        // blocked the event loop for over a second, longer filters for minutes). Now an error right away.
        const MAX_NESTING = 50

        const tokenize = (str, level = 0) => {
            const tokens = []
            const len = str.length
            let i = 0

            while (i < len) {
                const c = str.charCodeAt(i)
                if (c === 32 || c === 9 || c === 10 || c === 13) { i++; continue }

                if (c === 40) {
                    let depth = 1, j = i + 1
                    while (j < len && depth > 0) {
                        const cc = str.charCodeAt(j)
                        if (cc === 40 && str.charCodeAt(j-1) !== 92) {
                            if (++depth + level > MAX_NESTING) {
                                throw new Error(`Filter is nested too deeply (more than ${MAX_NESTING} levels of parentheses)`)
                            }
                        }
                        else if (cc === 41 && str.charCodeAt(j-1) !== 92) depth--
                        j++
                    }
                    if (depth > 0) {
                        const inner = str.substring(i + 1)
                        tokens.push(...tokenize(inner, level + 1))
                        break
                    }
                    tokens.push({ type: 'group', tokens: tokenize(str.substring(i + 1, j - 1), level + 1) })
                    i = j
                    continue
                }

                if (c === 41) { i++; continue }

                if (c === 124 && str.charCodeAt(i+1) === 124) {
                    tokens.push('||'); i += 2
                    while (i < len) {
                        const cc = str.charCodeAt(i)
                        if (cc === 32 || cc === 9 || cc === 10 || cc === 13) { i++; continue }
                        if (cc === 124 && str.charCodeAt(i+1) === 124) { i += 2; continue }
                        if (cc === 38  && str.charCodeAt(i+1) === 38)  { i += 2; continue }
                        break
                    }
                    continue
                }

                if (c === 38 && str.charCodeAt(i+1) === 38) {
                    tokens.push('&&'); i += 2
                    while (i < len) {
                        const cc = str.charCodeAt(i)
                        if (cc === 32 || cc === 9 || cc === 10 || cc === 13) { i++; continue }
                        if (cc === 38  && str.charCodeAt(i+1) === 38)  { i += 2; continue }
                        if (cc === 124 && str.charCodeAt(i+1) === 124) { i += 2; continue }
                        break
                    }
                    continue
                }

                const start = i
                let inQuote = false
                while (i < len) {
                    const cc = str.charCodeAt(i)
                    if (inQuote) {
                        if (cc === 92) { i += 2; continue }
                        if (cc === 34) { i++; inQuote = false; continue }
                        i++
                        continue
                    }
                    if (cc === 34) { inQuote = true; i++; continue }
                    // A value in array notation right after a comparator
                    // ("data.ort==[Interlaken Liga]") is kept together up to its
                    // closing bracket. Before, the whitespace split it into
                    // "[Interlaken" plus a free search term "Liga]", which became
                    // an expensive deep search ($function) and matched nothing.
                    // Only when a closing bracket exists - otherwise as before.
                    if (cc === 91 && i > start && '=~<>:!'.includes(str[i - 1])) {
                        const close = str.indexOf(']', i + 1)
                        if (close > 0) { i = close + 1; continue }
                    }
                    if (cc === 32 || cc === 9 || cc === 10 || cc === 13) break
                    if (cc === 40 || cc === 41) break
                    if (cc === 124 && str.charCodeAt(i+1) === 124) break
                    if (cc === 38  && str.charCodeAt(i+1) === 38)  break
                    i++
                }
                if (i > start) {
                    const last = tokens[tokens.length - 1]
                    if (last !== undefined && last !== '&&' && last !== '||') tokens.push('&&')
                    tokens.push(str.substring(start, i))
                } else i++
            }
            return tokens
        }

        const insertImplicitAnds = (tokens) => {
            const result = []
            for (let i = 0; i < tokens.length; i++) {
                const cur = tokens[i]
                const prev = result[result.length - 1]
                if (prev !== undefined && prev !== '&&' && prev !== '||' && cur !== '&&' && cur !== '||') {
                    result.push('&&')
                }
                result.push(cur)
            }
            return result
        }

        const parseAtom = (token) => {
            const comparator = token.match(/!~~|~~|\^=|\$=|!==|===|==|>=|<=|!=|=~|!~|~|=|>|<|:/)
            if (comparator) {
                let key = token.substring(0, comparator.index)
                let value = token.substring(comparator.index + comparator[0].length)
                let inDoubleQuotes = false
                if (value.length > 1 && value.charCodeAt(0) === 34 && value.charCodeAt(value.length - 1) === 34) {
                    value = value.substring(1, value.length - 1).replace(/\\"/g, '"')
                    inDoubleQuotes = true
                } else if (value === 'true') value = true
                else if (value === 'false') value = false
                return { key, value, comparator: comparator[0], inDoubleQuotes }
            }
            let value = token
            if (value.length > 1 && value.charCodeAt(0) === 34 && value.charCodeAt(value.length - 1) === 34) {
                value = value.substring(1, value.length - 1)
            }
            return { text: true, value }
        }

        let tokens, pos

        const parsePrimary = () => {
            while (pos < tokens.length) {
                const token = tokens[pos]
                if (token === '||' || token === '&&') return null
                pos++
                if (token.type === 'group') {
                    const saved = [tokens, pos]
                    tokens = insertImplicitAnds(token.tokens)
                    pos = 0
                    const result = parseOr()
                    ;[tokens, pos] = saved
                    return result
                }
                if (typeof token === 'string' && token.length > 0) return parseAtom(token)
            }
            return null
        }

        const parseAnd = () => {
            let left = parsePrimary()
            while (pos < tokens.length && tokens[pos] === '&&') {
                pos++
                const right = parsePrimary()
                // null: an empty group "()" - the conditions after it still count
                if (right !== null) left = { and: [left, right] }
            }
            return left
        }

        const parseOr = () => {
            let left = parseAnd()
            while (pos < tokens.length && tokens[pos] === '||') {
                pos++
                const right = parseAnd()
                if (right !== null) left = { or: [left, right] }
            }
            return left
        }

        const flattenOr = (ast) => {
            if (!ast?.or) return [ast]
            return [...flattenOr(ast.or[0]), ...flattenOr(ast.or[1])]
        }

        const flattenAnd = (ast) => {
            if (!ast?.and) return [ast]
            return [...flattenAnd(ast.and[0]), ...flattenAnd(ast.and[1])]
        }

        const buildResult = (ast) => {
            const parts = {}, rest = [], groups = []
            const isOr = !!ast?.or
            const branches = isOr ? flattenOr(ast) : [ast]

            for (const branch of branches) {
                if (!branch) continue

                if (branch.and) {
                    groups.push(buildAndGroup(branch, 'and'))
                } else if (branch.or) {
                    groups.push(buildResult(branch))
                } else if (branch.text) {
                    rest.push({ value: branch.value, comparator: '=' })
                } else if (branch.key) {
                    const entry = { value: branch.value, comparator: branch.comparator, inDoubleQuotes: branch.inDoubleQuotes }
                    if (parts[branch.key]) {
                        if (!Array.isArray(parts[branch.key])) parts[branch.key] = [parts[branch.key]]
                        parts[branch.key].push(entry)
                    } else {
                        parts[branch.key] = entry
                    }
                }
            }

            // Auto-unwrap: Wenn nur eine Gruppe existiert und sonst nichts, eine Ebene hochziehen
            if (groups.length === 1 && Object.keys(parts).length === 0 && rest.length === 0) {
                return groups[0]
            }

            return { parts, rest, groups, operator: isOr ? 'or' : 'and' }
        }

        const buildAndGroup = (node, op = 'and') => {
            const parts = {}, rest = [], groups = []
            const branches = flattenAnd(node)

            for (const n of branches) {
                if (!n) continue
                if (n.and) {
                    groups.push(buildAndGroup(n, 'and'))
                } else if (n.or) {
                    groups.push(buildResult(n))
                } else if (n.text) {
                    rest.push({ value: n.value, comparator: '=' })
                } else if (n.key) {
                    const entry = { value: n.value, comparator: n.comparator, inDoubleQuotes: n.inDoubleQuotes }
                    if (parts[n.key]) {
                        if (!Array.isArray(parts[n.key])) parts[n.key] = [parts[n.key]]
                        parts[n.key].push(entry)
                    } else {
                        parts[n.key] = entry
                    }
                }
            }
            return { parts, rest, groups, operator: op }
        }

        tokens = insertImplicitAnds(tokenize(filter))
        pos = 0
        const ast = parseOr()
        const result = buildResult(ast)

        result._parseMs = performance.now() - t0
        return result
    }
}

export default Util


/* */
/*const start = Date.now()
for(let i = 0; i< 10000;i++){
    const properties = Util.systemProperties()
    if(properties.os){

    }
}
console.log('xxxxxxx', Date.now()-start)*/

/*const token = Util.createToken({username: 'test', id: '1234567890'}, 60)
console.log(Util.verifyToken(token))*/


//console.log(Util.parseFilter('info.qwen25vl7b.keyword=~haus|aa'))
//console.log(Util.parseFilter('(_id==123 || data.parent==123) && definition.name==ThalRaumReservation'))