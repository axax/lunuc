import schema from './gensrc/schema.mjs'
import resolver from './gensrc/resolver.mjs'
import Hook from '../../util/hook.cjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import Util from '../../api/util/index.mjs'
import {getType} from '../../util/types.mjs'
import {getFormFieldsByType} from '../../util/typesAdmin.mjs'
import {ObjectId} from 'mongodb'
import crypto from 'crypto'
import {changedFields} from '../../api/util/versionOverlay.mjs'

// written with an access token (extension accesstoken): an AI app over MCP (token only with the scope
// lunuc:mcp, e.g. Claude connected with OAuth) or another token (cli, own token) - shown in the history
const tokenMeta = (context) => {
    if (!context || !context.accessTokenId) {
        return {}
    }
    const scopes = context.accessScope || []
    return {
        via: scopes.length === 1 && scopes[0] === 'lunuc:mcp' ? 'mcp' : 'token',
        token: context.accessTokenName
    }
}

// who did it: ip, browser, session (distinguishes people that share a login) and a batch id
// (all entries of one operation, e.g. a bulk delete, have the same one)
const requestMeta = (context) => {
    const info = context?.requestInfo || {}
    return {
        ip: info.ip,
        userAgent: info.userAgent,
        // only a hash: enough to tell sessions apart, the session id itself is not stored
        session: context?.session ? crypto.createHash('sha256').update(context.session).digest('hex').substring(0, 12) : undefined,
        batchId: new ObjectId().toString(),
        ...tokenMeta(context)
    }
}

// types that are written by the system itself (logs, executions, tracking)
// a type can also opt out with "history": false in its build.json
const TYPES_TO_IGNORE = ['History', 'Log', 'UserTracking', 'MailTracking', 'MailAccountMessage', 'MailAccountFolder',
    'CronJobExecution', 'MediaConversion', 'NewsletterSent', 'NewsletterTracking', 'SmsLog']

const isHistoryEnabled = (type) => {
    if (TYPES_TO_IGNORE.includes(type)) {
        return false
    }
    const typeDef = getType(type)
    return !(typeDef && typeDef.history === false)
}

const logInsertError = (type, action) => (e) => {
    // never let a failed history insert end as unhandled rejection
    // (e.g. document larger than 16MB) - it would count towards the process exit
    console.error(`History: could not store ${action} of ${type}`, e.message)
}

// Hook to add mongodb resolver
Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolver(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schema)
})

// keys of an update that are no real fields
const IGNORE_KEYS = ['_id', '_version', '_meta', 'modifiedAt']
// stored instead of the value of a hashed field (password)
const HIDDEN_VALUE = '********'

const isPlainObject = (value) => !!value && value.constructor === Object

const sameValue = (a, b) => {
    if (a === b) {
        return true
    }
    if (typeof a === 'string' && typeof b === 'string') {
        return false
    }
    // ObjectIds and dates become strings, so an id as string equals the ObjectId
    return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b)
}

/*
 * value that is stored by the update (same rules as prepareDataForUpdate in the generic resolver):
 * plain objects (e.g. localized values) are merged into the existing value, null keys are skipped
 */
const effectiveValue = (oldValue, newValue, fieldDef) => {
    if (isPlainObject(newValue)) {
        const merged = isPlainObject(oldValue) ? Object.assign({}, oldValue) : {}
        Object.keys(newValue).forEach(key => {
            // _localized is only a marker of the form
            if (newValue[key] !== null && (key !== '_localized' || merged._localized !== undefined)) {
                merged[key] = newValue[key]
            }
        })
        return merged
    }
    if (newValue && fieldDef && fieldDef.type === 'Object' && typeof newValue === 'string') {
        try {
            return JSON.parse(newValue)
        } catch (e) {
        }
    }
    return newValue
}

/*
 * An update entry stores the values BEFORE the update, only of the fields that really changed (meta.keys).
 * The value after it is the value before the next newer entry with the field, or the current value of the document.
 * So a save costs only the old values of the changed fields, the work is done when the history is viewed (rarely).
 * Every entry can be undone on its own, also if entries are missing (cleanup, writes without history).
 */

// before the update: ask for the current values of the sent fields (payload.returnPrevious = projection).
// The update returns them in the same atomic step (findOneAndUpdate), no extra query.
// Runs last (order 1000), after other hooks changed the data.
Hook.on('typeBeforeUpdate', ({type, data, payload, options}) => {
    if (!payload || !data || (options && options.ignoreHooks) || !isHistoryEnabled(type)) {
        return
    }
    const projection = {}
    Object.keys(data).forEach(key => {
        if (IGNORE_KEYS.indexOf(key) < 0 && data[key] !== undefined) {
            projection[key] = 1
        }
    })
    if (Object.keys(projection).length > 0) {
        payload.returnPrevious = Object.assign(payload.returnPrevious || {}, projection)
    }
}, 1000)

// Hook when a type has changed
Hook.on('typeUpdated', async ({db, data, type, context, payload}) => {
    // previous: values before the update (null if the document was inserted by an upsert)
    if (!isHistoryEnabled(type) || !payload || payload.previous === undefined) {
        return
    }
    const old = payload.previous || {}
    const fieldDefs = getFormFieldsByType(type) || {}
    const entryData = {_id: data._id}
    const keys = []
    Object.keys(data).forEach(key => {
        const value = data[key]
        if (IGNORE_KEYS.indexOf(key) >= 0 || value === undefined) {
            return
        }
        const fieldDef = fieldDefs[key]
        if (fieldDef && fieldDef.hash) {
            // a password is never stored, a hash can not be compared
            entryData[key] = HIDDEN_VALUE
            keys.push(key)
        } else if (!sameValue(old[key], effectiveValue(old[key], value, fieldDef))) {
            entryData[key] = old[key] === undefined ? null : old[key]
            keys.push(key)
        }
    })
    if (keys.length === 0) {
        // saved without any change
        return
    }

    const historyEntry = {
        type,
        action: 'update',
        data: entryData,
        meta: {keys, ...requestMeta(context)},
        createdBy: await Util.userOrAnonymousId(db, context)
    }

    Hook.call('ExtensionHistoryBeforeCreate', {historyEntry})

    db.collection('History').insertOne(historyEntry).catch(logInsertError(type, 'update'))
})


// a version of the data (staging) was applied to live (api/util/dataVersion.mjs): the live values
// before are recorded like a save / a delete, so every applied entry can be undone in its history
// fields that differ between two versions of a document
const changedKeys = (before, after) => changedFields(before, after).filter(key => IGNORE_KEYS.indexOf(key) < 0)

Hook.on('dataVersionApplied', async ({db, context, applied}) => {
    const createdBy = await Util.userOrAnonymousId(db, context)
    const meta = requestMeta(context)
    const entries = []
    applied.forEach(({collection, action, before, after}) => {
        if (!before || !isHistoryEnabled(collection)) {
            // inserted: nothing to restore
            return
        }
        if (action === 'delete') {
            entries.push({type: collection, action: 'delete', data: before, meta: {...meta}, createdBy})
        } else if (action === 'replace') {
            const keys = changedKeys(before, after)
            if (!keys.length) return
            const data = {_id: String(before._id)}
            keys.forEach(key => data[key] = before[key] === undefined ? null : before[key])
            entries.push({type: collection, action: 'update', data, meta: {keys, ...meta}, createdBy})
        }
    })
    if (entries.length) {
        db.collection('History').insertMany(entries, {ordered: false}).catch(logInsertError('version', 'apply'))
    }
})

// a hostrule was changed (api/util/hostruleEdit.mjs saveHostrule: admin page system/hostrules, import as files,
// restore). Hostrules are files, not a type: the entry has type "Hostrule" and the domain as data._id,
// restoreHostrule / hostruleHistory read it. batchId groups the entries of one import
Hook.on('hostruleUpdated', async ({db, context, hostruleKey, keys, before, batchId}) => {
    if (!db || !hostruleKey || !keys || !keys.length) {
        return
    }
    const data = {_id: hostruleKey}
    keys.forEach(key => data[key] = before && before[key] !== undefined ? before[key] : null)
    const meta = {keys, ...requestMeta(context)}
    if (batchId) {
        meta.batchId = batchId
    }
    try {
        await db.collection('History').insertOne({
            type: 'Hostrule',
            action: 'update',
            data,
            meta,
            createdBy: await Util.userOrAnonymousId(db, context)
        })
    } catch (e) {
        logInsertError('Hostrule', 'update')(e)
    }
})

// Hook when a type has been deleted
Hook.on('typeDeleted', async ({db, type, deletedDocuments, context, ids}) => {

    if (isHistoryEnabled(type) && deletedDocuments && deletedDocuments.length > 0) {
        const createdBy = await Util.userOrAnonymousId(db, context)
        const meta = requestMeta(context)
        const historyEntries = []
        for (const data of deletedDocuments) {
            const historyEntry = {
                meta: {...meta},
                type,
                action: 'delete',
                data: data,
                createdBy
            }

            const aggHook = Hook.hooks['ExtensionHistoryBeforeDelete']
            if (aggHook && aggHook.length) {
                for (let i = 0; i < aggHook.length; ++i) {
                    await aggHook[i].callback({db, historyEntry})
                }
            }
            historyEntries.push(historyEntry)
        }
        // one round trip instead of one insert per deleted document
        db.collection('History').insertMany(historyEntries, {ordered: false}).catch(logInsertError(type, 'delete'))
    }


})


// Hook to create mongodb index
Hook.on('index', ({db}) => {

    console.log('Creating indexes for history...')

    // create indexes
    const collection = db.collection('History')
    collection.createIndex({'data._id': 1})
    // cleanup of old updates (System: Cleanup general DB) and the media trash (deletes newest first)
    collection.createIndex({action: 1, _id: 1})
    collection.createIndex({type: 1, action: 1, _id: -1})


})
