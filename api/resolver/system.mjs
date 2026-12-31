import Util from '../util/index.mjs'
import {execSync, spawn} from 'child_process'
import config from '../../gensrc/config.mjs'
import {
    CAPABILITY_MANAGE_BACKUPS,
    CAPABILITY_MANAGE_COLLECTION,
    CAPABILITY_RUN_COMMAND,
    CAPABILITY_BULK_EDIT, CAPABILITY_BULK_EDIT_SCRIPT, CAPABILITY_ADMIN_OPTIONS, CAPABILITY_MANAGE_OTHER_USERS,
    CAPABILITY_MANAGE_USER_GROUP, CAPABILITY_MANAGE_SAME_GROUP
} from '../../util/capabilities.mjs'
import Cache from '../../util/cache.mjs'
import {pubsub} from '../subscription.mjs'
import {clientIps} from '../util/connection.mjs'
import {withFilter} from 'graphql-subscriptions'
import {ObjectId} from 'mongodb'
import {sendMail} from '../util/mail.mjs'
import {guardBrowserMail} from '../util/mailGuard.mjs'
import {getType} from '../../util/types.mjs'
import {getBulkEditSubPathConfig, parseBulkEditSubPath, setValueAtSubPath} from '../../util/bulkEditSubPath.mjs'
import {findAndReplaceObjectIds} from '../util/graphql.js'
import {listBackups, createBackup, removeBackup} from './backups.mjs'
import {getCollections} from '../util/collection.mjs'
import {resolver} from './index.mjs'
import {createRequireForScript} from '../../util/require.mjs'
import {csvToObjects} from '../../util/csv.mjs'

const IMPORT_BATCH_SIZE = 500
// types without "access" whose own mutations check more than the import can (role, groups, server settings)
const IMPORT_ADMIN_TYPES = ['User', 'UserGroup', 'KeyValueGlobal']
// column names (dot notation) that would write outside of the entry, into every object of the process
const IMPORT_UNSAFE_PATH = /(^|\.)(__proto__|constructor|prototype)(\.|$)/
import {setPropertyByPath} from '../../client/util/json.mjs'
import Hook from '../../util/hook.cjs'
import HookAsync from '../../util/hookAsync.mjs'
import {WRITE_ACCESS_HOOK} from '../util/writeAccess.mjs'
import {filterUpdatableIds} from '../util/dbquery.mjs'
import {createAllIndexes} from '../index/indexes.mjs'
import {
    getTypeFilesTypes, exportTypeFiles, importTypeFiles, getExportAllSources, listAllTypeFilesEntries, exportAllTypeFiles, importAllTypeFiles
} from '../util/typeFiles.mjs'
import jwt from 'jsonwebtoken'
import {SECRET_KEY} from '../constants/index.mjs'
import {MONGO_URL} from '../database.mjs'
import {isTemporarilyBlocked} from '../../server/util/requestBlocker.mjs'
import {clientAddress} from "../../util/host.mjs";
import {getSystemUpdateInfo, getSystemUpdateStatus, startSystemUpdate} from '../util/systemUpdate.mjs'
import {getSystemPackagesInfo} from '../util/systemPackages.mjs'
import {getSystemRuntimeInfo, startNodeUpdate, startMongoUpdate, setMongoFeatureCompatibility} from '../util/systemRuntime.mjs'
import {startPtySession, writePtySession, resizePtySession, killPtySession, getPtySession} from '../util/ptyShell.mjs'

const SKIP_CAPABILITY_CHECK = ['ls -l', 'pwd', 'ls', 'ping lunuc.com']
const ENDOFCOMMAND = '__ENDOFCOMMAND__\n'
// a console without input is reset after this time (also the upper limit for users without run_command)
const DEFAULT_RUN_TIMEOUT = 600000

const execs = {}

// a running console belongs to the user (or anonymous session) that started it
const execOwner = context => context.id || ('session:' + context.session)
const checkExecOwner = async (db, context, id) => {
    const running = execs[id] || getPtySession(id)
    if (running && running.owner !== execOwner(context) &&
        !await Util.userHasCapability(db, context, CAPABILITY_RUN_COMMAND)) {
        throw new Error('Not allowed to access this console')
    }
}

// answers of the lunuc commands (console: `lu <command>`)
const luCommand = (command) => {
    if (command === 'clearcache') {
        const size = Cache.size()
        // also notifies cache listeners (e.g. dataResolver workers)
        Cache.clearAll()
        return `${size} cached items cleared.`
    } else if (command === 'memusage') {
        const mem = process.memoryUsage()
        return `heap used: ${(mem.heapUsed / 1024 / 1024).toFixed(1)} MB, rss: ${(mem.rss / 1024 / 1024).toFixed(1)} MB`
    } else if (command === 'connectedclients') {
        return clientIps().join('\n')
    }
    throw new Error(`Unknown command: ${command}`)
}

const killExec = (id) => {
    killPtySession(id)
    if (execs[id]) {
        // the reset timer of this console - otherwise it fired later and killed a new console with the same
        // id (e.g. the guest console of system/console after ctrl+c)
        clearTimeout(execs[id].execTimeout)
        //execs[id].kill('SIGINT')
        if (execs[id].exitCode === null) {
            process.kill(-execs[id].pid, 'SIGKILL')
        }
        delete execs[id]
    }
}

export const systemResolver = (db) => ({
    Query: {
        // types that can be exported / imported as files (zip), see api/util/typeFiles.mjs
        typeFilesTypes: async ({}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)
            return getTypeFilesTypes()
        },
        exportTypeFiles: async ({type, ids, aiGuide}, {context}) => {
            return exportTypeFiles({db, context, type, ids, aiGuide: !!aiGuide})
        },
        // export / import of everything the user has access to (/admin/system), needs capability export_import_data
        exportAllTypeFilesSources: async ({}, {context}) => {
            return getExportAllSources({db, context})
        },
        // the entries without their content, so that the cli only exports what has changed
        exportAllTypeFilesEntries: async ({}, {context}) => {
            return listAllTypeFilesEntries({db, context})
        },
        exportAllTypeFiles: async ({aiGuide, entries}, {context}) => {
            return exportAllTypeFiles({db, context, aiGuide: !!aiGuide, entries})
        },
        killRun: async ({id}, {context}) => {
            await checkExecOwner(db, context, id)
            killExec(id)
            return {id}
        },
        run: async ({command, scope, id, sync, timeout}, {context}) => {
            let response = ''

            const currentId = id || (context.id + String(Date.now()))

            if (SKIP_CAPABILITY_CHECK.indexOf(command) < 0) {
                await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            } else {
                // the commands without capability check still need a login (they show the server's directory)
                Util.checkIfUserIsLoggedIn(context)
                // the commands without capability check must not be written into the console of another user
                await checkExecOwner(db, context, currentId)
                if (!await Util.userHasCapability(db, context, CAPABILITY_RUN_COMMAND)) {
                    // without run_command only the fixed command is chosen, never how it runs: sync blocked
                    // the whole api (execSync of "ping lunuc.com" never ends) and timeout 0 kept the
                    // process running forever
                    sync = false
                    if (!(timeout > 0) || timeout > DEFAULT_RUN_TIMEOUT) {
                        timeout = DEFAULT_RUN_TIMEOUT
                    }
                }
            }

            if (scope === 'lu') {
                try {
                    pubsub.publish('subscribeRun', {
                        userId: context.id,
                        subscribeRun: {event: 'end', response: luCommand(command), id: currentId}
                    })
                } catch (e) {
                    pubsub.publish('subscribeRun', {
                        userId: context.id,
                        subscribeRun: {event: 'error', error: e.message, id: currentId}
                    })
                }
            } else {
                // one bash per console id; the end of a command is detected by an echoed marker
                if (!command) {
                    throw new Error('No command to execute.')
                }
                if (sync) {
                    response = execSync(command, {
                        encoding: 'utf8',
                        shell: '/bin/bash'
                    })
                } else {
                    if (!execs[currentId] || execs[currentId].exitCode !== null) {
                        execs[currentId] = spawn('bash', [], {detached: true})
                        execs[currentId].owner = execOwner(context)
                        execs[currentId].isRunning = false
                        execs[currentId].stdout.on('data', (data) => {
                            let str = data.toString('utf8')
                            const isEnd = str.endsWith(ENDOFCOMMAND)
                            if (isEnd) {
                                execs[currentId].isRunning = false
                                str = str.substring(0, str.length - ENDOFCOMMAND.length)
                            }
                            pubsub.publish('subscribeRun', {
                                userId: context.id,
                                subscribeRun: {event: isEnd ? 'end' : 'data', response: str, id: currentId}
                            })
                        })

                        execs[currentId].stderr.on('data', (data) => {
                            const error = data.toString('utf8')
                            pubsub.publish('subscribeRun', {
                                userId: context.id,
                                subscribeRun: {event: 'error', error, id: currentId}
                            })
                        })

                        execs[currentId].on('close', (code) => {
                            pubsub.publish('subscribeRun', {
                                userId: context.id,
                                subscribeRun: {event: 'close', id: currentId}
                            })
                        })
                        execs[currentId].on('error', (error) => {
                            pubsub.publish('subscribeRun', {
                                userId: context.id,
                                subscribeRun: {event: 'error', error, id: currentId}
                            })
                        })
                    }
                    // while a command runs the input goes to its stdin
                    const exec = execs[currentId]
                    exec.stdin.write(exec.isRunning ? `${command}\n` : `${command} ; echo ${ENDOFCOMMAND}`)
                    exec.isRunning = true

                    clearTimeout(exec.execTimeout)
                    if (timeout !== 0) {
                        exec.execTimeout = setTimeout(() => {
                            killExec(currentId)
                            pubsub.publish('subscribeRun', {
                                userId: context.id,
                                subscribeRun: {
                                    event: 'error',
                                    error: 'Execution timeout reached. Console has been reseted',
                                    id: currentId
                                }
                            })
                        }, timeout || DEFAULT_RUN_TIMEOUT)
                    }
                }
            }

            return {response, id: currentId}
        },
        sendMail: async (data, req) => {
            //Util.checkIfUserIsLoggedIn(context)
            const {context} = req
            const remoteAddress = clientAddress(req)
            if(isTemporarilyBlocked({requestTimeInMs: 2000, requestPerTime: 2,requestBlockForInMs:6000, key:'graphqlSendMail-'+remoteAddress})){
                return {response: JSON.stringify({error: 'Too many requests. Please try again later.'})}
            }
            if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_SAME_GROUP)) {
                // public forms (e.g. contact forms) send mails without login, and everybody can sign up - limit how
                // many mails visitors and normal users can send, per ip and in total, so the api can't be abused as a
                // mail relay
                if (isTemporarilyBlocked({requestTimeInMs: 600000, requestPerTime: 5, requestBlockForInMs: 600000, key: 'graphqlSendMailAnonymous-' + remoteAddress}) ||
                    isTemporarilyBlocked({requestTimeInMs: 600000, requestPerTime: 100, requestBlockForInMs: 600000, key: 'graphqlSendMailAnonymousTotal'})) {
                    return {response: JSON.stringify({error: 'Too many requests. Please try again later.'})}
                }
            }

            // without admin_options: only from the own website, own sender domain, no template
            // (api/util/mailGuard.mjs)
            let mailData = data
            if (!await Util.userHasCapability(db, context, CAPABILITY_ADMIN_OPTIONS)) {
                const guarded = await guardBrowserMail(db, context, req, data)
                if (guarded.error) {
                    return {response: JSON.stringify({error: guarded.error})}
                }
                mailData = guarded.data
            }

            const response = await sendMail(db, context, mailData)
            return {response: JSON.stringify(response)}
        },
        ping: async ({}, {context}) => {

            // read something from the db
            const values = Util.keyValueGlobalMap(db, context, ['MailSettings'])

            const response = 'ok'

            return {response}
        },
        brokenReferences: async ({command}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)

            throw new Error('Not implmented yet.')
        },
        bulkEdit: async ({collection, _id, action, data}, {context}) => {

            const isScript = action === 'editScript'

            await Util.checkIfUserHasCapability(db, context, isScript ? CAPABILITY_BULK_EDIT_SCRIPT : CAPABILITY_BULK_EDIT)

            const $in = []
            _id.forEach(id => {
                $in.push(new ObjectId(id))
            })

            const options = {
                _id: {$in}
            }


            const entries = await db.collection(collection).find(options).toArray()

            const save = (entry) => {
                db.collection(collection).updateOne({_id: entry._id}, {$set: entry})
            }
            if(isScript) {
                const requireContext = createRequireForScript(import.meta.url)

                const tpl = new Function(`  
                      ${requireContext.script}
                this.entries.forEach(entry=>{
                    ${data}            
                })`)

                try {
                    tpl.call({entries, save, ObjectId, Util, require, __dirname, db, context})
                    return {result: `Successful executed`}
                } catch (e) {
                    console.log(e)
                    return {result: `Failed executed: ${e.message}`}
                }
            }else{
                const json = JSON.parse(data)

                // edits of a single sub field inside an Object field, e.g. {info: {path: 'format.tags.genre', mode: 'string', value: 'Spoken & Audio'}}
                const subPathEdits = json._bulkSubPaths
                delete json._bulkSubPaths
                const subPathOps = []
                if (subPathEdits && subPathEdits.constructor === Object) {
                    const typeDefinition = getType(collection)
                    for (const [fieldName, edit] of Object.entries(subPathEdits)) {
                        const fieldDefinition = typeDefinition?.fields?.find(f => f.name === fieldName)
                        if (!getBulkEditSubPathConfig(fieldDefinition)) {
                            return {result: `Field ${fieldName} is not bulk editable by sub path`}
                        }
                        let parts, value
                        const mode = edit?.mode || 'string'
                        try {
                            parts = parseBulkEditSubPath(edit?.path)
                            if (mode === 'json') {
                                value = JSON.parse(edit.value)
                            } else if (mode === 'string') {
                                value = edit.value === undefined || edit.value === null ? '' : String(edit.value)
                            } else if (mode !== 'remove') {
                                throw new Error(`Unknown mode ${mode}`)
                            }
                        } catch (e) {
                            return {result: `${fieldName}: ${e.message}`}
                        }
                        subPathOps.push({fieldName, parts, value, remove: mode === 'remove'})
                    }
                }

                const updater = resolver(db).Mutation[`update${collection}`]
                if(updater){
                    for(const entry of entries){
                        const entryData = Object.assign({_id:entry._id}, json)
                        for (const op of subPathOps) {
                            let current = entry[op.fieldName]
                            if (current && current.constructor === String) {
                                try {
                                    current = JSON.parse(current)
                                } catch (e) {
                                    current = null
                                }
                            }
                            // all other values in the object stay as they are
                            entryData[op.fieldName] = setValueAtSubPath(current, op.parts, op.value, op.remove)
                        }
                        await updater(entryData, {context})
                    }
                    return {result: `Successful executed`}
                }else{
                    return {result: `Updater for type ${collection} doesn't exist`}
                }

            }
        },
        backups: async ({type}, {context}) => {
            // names and sizes of the backups - only for users who may manage them (like the backup tab)
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_BACKUPS)

            const files = listBackups(type, {includePending: true})

            const response = {
                results: files,
                offset: 0,
                limit: 0,
                total: files.length
            }
            return response
        },
        collections: async ({filter}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_COLLECTION)

            return {results: await getCollections({db, filter})}
        },
        collectionAggregate: async ({collection, json}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)

            const jsonParsed = JSON.parse(json)
            findAndReplaceObjectIds(jsonParsed)
            const startTimeAggregate = new Date()
            // 'executionStats' MUST be passed explicitly. Without a verbosity the
            // driver sends allPlansExecution, which executes EVERY candidate plan
            // in full - on a heavy pipeline that alone can exhaust the server.
            // executionStats runs only the winning plan and is what an explain
            // tool actually needs.
            const explanation = await db.collection(collection)
                .aggregate(jsonParsed, {allowDiskUse: true}).explain('executionStats')
            let results = await (db.collection(collection).aggregate(jsonParsed, {allowDiskUse: true}).toArray())
            const aggregateTime = new Date() - startTimeAggregate
            console.log(`Aggregate time = ${aggregateTime}ms`)

            return {result: JSON.stringify({aggregateTime, data: results[0], explanation})}
        },
        importCollection: async ({collection, json, meta, dryRun = false, createMissing = true}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_COLLECTION)


            if(!await Util.userHasAccessRights(db,context,{typeName:collection, access:'create'})){
                throw new Error('Benutzer hat keine Berechtigung zum Importieren')
            }

            const typeDefinition = getType(collection)
            if (!typeDefinition) {
                return {result: 'imported', created: 0, updated: 0, skipped: 0, errors: []}
            }

            // The import writes directly into the collection: same rights as a write with GenericResolver
            // (api/util/writeAccess.mjs), otherwise it would be a way around them
            const canManageOthers = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
            const {create, update} = typeDefinition.access || {}
            for (const access of [create, update, IMPORT_ADMIN_TYPES.includes(collection) && CAPABILITY_MANAGE_OTHER_USERS]) {
                if (access && !await Util.userHasCapability(db, context, access)) {
                    throw new Error(`No permission to import ${collection}`)
                }
            }
            const checkWrite = (set, uniqueMatch, _id) => HookAsync.call(WRITE_ACCESS_HOOK, {
                db, context, typeName: collection, data: {...uniqueMatch, ...set}, _id, operation: _id ? 'update' : 'create'
            })
            const ownGroups = typeDefinition.fields.some(f => f.name === 'ownerGroup') && context.group || []
            const canManageGroups = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_USER_GROUP)
            const groupsOf = set => [].concat(set.ownerGroup || []).map(String)
            // a new entry belongs to the groups of the user if it has none
            const prepareCreate = set => {
                if (ownGroups.length > 0 && context.role !== 'administrator' && groupsOf(set).length === 0) {
                    set.ownerGroup = ownGroups.map(g => new ObjectId(g))
                }
            }
            // an existing entry keeps its owner, and its groups unless one of the new ones is a group of the user
            const prepareUpdate = set => {
                if (canManageOthers) return
                delete set.createdBy
                if (!canManageGroups || !groupsOf(set).some(g => ownGroups.includes(g))) {
                    delete set.ownerGroup
                }
            }

            // BOM of files saved by Excel / of our own csv export
            json = (json || '').replace(/^\ufeff/, '')

            let jsonParsed, isCsv = false
            try {
                jsonParsed = JSON.parse(json)
            } catch (e) {
                // csv (separator ; tab or , detected), same parser as the preview of the import dialog
                const csv = csvToObjects(json)
                if (csv.items.length > 0) {
                    jsonParsed = csv.items
                    isCsv = true
                }
            }

            if (!jsonParsed) {
                return {result: 'No valid data to import', created: 0, updated: 0, skipped: 0, errors: ['No valid data to import (JSON or CSV)']}
            }

            if (jsonParsed.constructor !== Array) {
                jsonParsed = [jsonParsed]
            }
            const stats = {created: 0, updated: 0, skipped: 0, errors: []}

            const OBJECT_ID = /^[0-9a-f]{24}$/i
            const toObjectId = v => {
                if (v && v.$oid) {
                    v = v.$oid
                }
                if (v && v.constructor === Object && v._id) {
                    // referenced entry as exported by the type list (e.g. {_id, name})
                    v = v._id
                }
                return v && v.constructor === String && OBJECT_ID.test(v) ? new ObjectId(v) : v
            }
            // fields whose values are objects/arrays: in a csv they are written as json into one cell
            const isStructuredField = field => field.reference || field.localized || field.multi ||
                field.type === 'Object' || field.uitype === 'json'

            const col = db.collection(collection)
            const prepared = []

            for (let i = 0; i < jsonParsed.length; i++) {

                const entry = jsonParsed[i],
                    match = {},
                    set = {}

                if (isCsv) {
                    Object.keys(entry).forEach(k => {
                        // an empty cell keeps the current value (export without a value for the field)
                        if (entry[k] === '') {
                            delete entry[k]
                        }
                    })
                }

                // convert to proper ObjectId
                Object.keys(entry).forEach(k => {
                    if (entry[k] && entry[k].constructor === String && OBJECT_ID.test(entry[k])) {
                        entry[k] = new ObjectId(entry[k])
                    } else if (k.indexOf('.') >= 0 && !IMPORT_UNSAFE_PATH.test(k)) {
                        //dot notation
                        setPropertyByPath(entry[k], k, entry)
                    }
                })

                if (entry._id) {
                    if (entry._id.$oid) {
                        entry._id = entry._id.$oid
                    }
                    match._id = entry._id && entry._id.constructor === String ? new ObjectId(entry._id) : entry._id
                }

                if (entry.createdBy) {
                    entry.createdBy = toObjectId(entry.createdBy)
                    if (entry.createdBy && entry.createdBy.constructor !== ObjectId) {
                        delete entry.createdBy
                    }
                }

                typeDefinition.fields.forEach(field => {
                    let value = entry[field.name]

                    // fields missing in the import data stay unchanged (e.g. an export of only some columns)
                    if (value === undefined) {
                        return
                    }

                    if (value && value.constructor === String && isStructuredField(field) && /^\s*[\[{]/.test(value)) {
                        try {
                            value = JSON.parse(value)
                        } catch (e) {
                        }
                    }

                    if (field.reference) {
                        if (Array.isArray(value)) {
                            value = value.map(toObjectId)
                        } else if (value && value.constructor === String && field.multi && value.indexOf(',') > 0) {
                            value = value.split(',').map(v => toObjectId(v.trim()))
                        } else {
                            value = toObjectId(value)
                        }
                    } else if (value && value.$oid) {
                        value = new ObjectId(value.$oid)
                    }
                    entry[field.name] = value

                    if (field.unique) {
                        match[field.name] = value
                    } else {
                        set[field.name] = value
                    }
                })

                // only with manage_other_users entries can be created for somebody else
                set.createdBy = (canManageOthers && entry.createdBy) || new ObjectId(context.id)

                const aggHook = Hook.hooks['SystemBeforeCollectionImport']
                if (aggHook && aggHook.length) {
                    for (let j = 0; j < aggHook.length; ++j) {
                        await aggHook[j].callback({set, match, entry, collection, meta, db, context, dryRun})
                    }
                }

                prepared.push({match, set, label: match.slug || match._id || i + 1})
            }

            // existing entries and writes per batch: one find ($in) and one bulkWrite instead of 2-3 round trips per entry
            for (let start = 0; start < prepared.length; start += IMPORT_BATCH_SIZE) {
                const batch = prepared.slice(start, start + IMPORT_BATCH_SIZE)

                const idsOnly = batch.filter(p => Object.keys(p.match).length === 1 && p.match._id !== undefined)
                const existingIds = new Set()
                if (idsOnly.length > 0) {
                    const found = await col.find({_id: {$in: idsOnly.map(p => p.match._id)}}, {projection: {_id: 1}}).toArray()
                    found.forEach(e => existingIds.add(String(e._id)))
                }

                // existingId: the entry that is updated, a new entry has none
                let ops = []
                for (const {match, set, label} of batch) {
                    try {
                        if (Object.keys(match).length === 0) {
                            if (!createMissing) {
                                stats.skipped++
                            } else {
                                prepareCreate(set)
                                await checkWrite(set)
                                ops.push({label, op: {insertOne: {document: set}}})
                            }
                            continue
                        }

                        // match on _id AND the unique fields (e.g. slug) fails when the entry comes from another
                        // system (same slug, other _id): the upsert then inserted a duplicate. Here:
                        // 1. an entry with the same unique values exists -> update it (keeps its _id)
                        // 2. otherwise an entry with the same _id exists -> update it, incl. the unique fields
                        // 3. otherwise insert it
                        const {_id, ...uniqueMatch} = match
                        let existing
                        if (_id !== undefined && Object.keys(uniqueMatch).length === 0) {
                            existing = existingIds.has(String(_id)) ? [match] : []
                        } else if (_id !== undefined) {
                            existing = await col.find(uniqueMatch, {projection: {_id: 1}}).toArray()
                            if (existing.length > 1) {
                                // duplicates (e.g. from an earlier import): update all of them, otherwise it is
                                // random whether the entry that is actually used gets the new content
                                stats.errors.push(`${match.slug || JSON.stringify(uniqueMatch)} exists ${existing.length} times (${existing.slice(0, 10).map(e => e._id).join(', ')}) - please delete the duplicates`)
                            } else if (existing.length === 0) {
                                existing = await col.find({_id}, {projection: {_id: 1}}).limit(1).toArray()
                                if (existing.length > 0) {
                                    Object.assign(set, uniqueMatch)
                                }
                            }
                        } else {
                            existing = await col.find(match, {projection: {_id: 1}}).limit(1).toArray()
                        }

                        if (existing.length === 0) {
                            if (!createMissing) {
                                stats.skipped++
                                continue
                            }
                            prepareCreate(set)
                            await checkWrite(set, uniqueMatch)
                            ops.push({label, op: {updateOne: {filter: match, update: {$set: set}, upsert: true}}})
                            continue
                        }
                        prepareUpdate(set)
                        // written by _id: exactly the entries that were checked
                        for (const {_id: existingId} of existing) {
                            await checkWrite(set, uniqueMatch, existingId)
                            ops.push({label, existingId, op: {updateOne: {filter: {_id: existingId}, update: {$set: set}}}})
                        }
                    } catch (e) {
                        stats.errors.push(label + ': ' + e.message)
                    }
                }

                // without manage_other_users only own entries and those of the own groups, like GenericResolver.updateEntity
                const updatableIds = await filterUpdatableIds({
                    db, context, typeName: collection, ids: ops.filter(o => o.existingId).map(o => o.existingId)
                })
                ops = ops.filter(({label, existingId}) => {
                    if (!existingId || updatableIds.has(String(existingId))) {
                        return true
                    }
                    stats.errors.push(label + ': no permission to update')
                    return false
                })

                const failed = new Set()
                if (!dryRun && ops.length > 0) {
                    try {
                        await col.bulkWrite(ops.map(o => o.op), {ordered: false})
                    } catch (e) {
                        const writeErrors = e.writeErrors || []
                        if (writeErrors.length === 0) {
                            throw e
                        }
                        writeErrors.forEach(we => {
                            failed.add(we.index)
                            stats.errors.push(ops[we.index].label + ': ' + (we.errmsg || we.message))
                        })
                    }
                }
                ops.forEach((o, index) => {
                    if (!failed.has(index)) {
                        o.existingId ? stats.updated++ : stats.created++
                    }
                })
            }

            if (!dryRun) {
                Hook.call('SystemAfterCollectionImport', {collection, db, context})
            }

            return {
                ...stats,
                result: `${dryRun ? 'dry run' : 'imported'}: ${stats.updated} updated, ${stats.created} created` +
                    (stats.skipped ? `, ${stats.skipped} skipped` : '') +
                    (stats.errors.length ? `, ${stats.errors.length} errors: ` + stats.errors.join('; ') : '')
            }
        },
        searchInCollections: async ({search}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_COLLECTION)


            const collectionNames = db.getCollectionNames()
            const results = []

            for (const collectionName in collectionNames) {
                const coll = collectionNames[collectionName]
                if (coll === "system.indexes") continue

                console.log(`Search in collection ${collectionName}`)

                db[coll].find({
                    $where: function () {
                        for (const key in this) {
                            if (this[key] === "bar") {
                                return true
                            }
                        }
                        return false
                    }
                }).forEach((rec) => {
                    results.push({collection: collectionName, field: ''})
                })
            }

            return {result}
        },
        getTokenLink: async ({filePath,mediaIds}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_ADMIN_OPTIONS)

            filePath = filePath?filePath.replace(/%(\w+)%/g, (all, key) => {
                return config[key] !== undefined ? config[key] : all
            }):''
            const payload = {filePath, mediaIds}
            const token = jwt.sign(payload, SECRET_KEY, {expiresIn: '5h'})
            return {token}
        },
        getAllCollectionIndexes: async ({}, { context }) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_ADMIN_OPTIONS);

            const collections = await db.listCollections().toArray();

            // Every collection needs three independent reads. Sequentially that
            // is 3 x <number of collections> round trips before the page renders,
            // so they run per collection in parallel.
            const results = await Promise.all(collections.map(async (collection) => {
                const name = collection.name
                let indexSizes = {}, totalIndexSize = 0, indexes = [], usageByName = {}

                // Views and collections dropped mid-listing have no collStats /
                // indexes / indexStats. A failure on one must not take out the
                // whole listing, so each read is guarded on its own.
                try {
                    const stats = await db.command({ collStats: name })
                    indexSizes = stats.indexSizes || {}
                    totalIndexSize = stats.totalIndexSize || 0
                } catch (e) {
                    console.warn(`getAllCollectionIndexes: no collStats for ${name}`, e.message)
                }

                try {
                    indexes = await db.collection(name).indexes()
                } catch (e) {
                    console.warn(`getAllCollectionIndexes: no indexes for ${name}`, e.message)
                }

                try {
                    // $indexStats returns the usage counters of every index of the
                    // collection in one call, so it is folded into this listing
                    // instead of being fetched per index on demand.
                    const usage = await db.collection(name).aggregate([{ $indexStats: {} }]).toArray()
                    for (const stat of usage) {
                        usageByName[stat.name] = {
                            // Counter lives in the mongod process and resets on
                            // restart - only meaningful together with `since`.
                            ops: Number(stat.accesses?.ops ?? 0),
                            since: stat.accesses?.since
                        }
                    }
                } catch (e) {
                    console.warn(`getAllCollectionIndexes: no indexStats for ${name}`, e.message)
                }

                return {
                    name,
                    totalIndexSize,
                    indexes: indexes.map(index => JSON.stringify({
                        ...index,
                        sizeOnDisk: indexSizes[index.name] || 0,
                        ops: usageByName[index.name]?.ops,
                        opsSince: usageByName[index.name]?.since
                    }))
                }
            }))

            return { results };
        },
        systemInfo: async ({}, {context}) =>{
            // the url of the database may contain credentials
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_ADMIN_OPTIONS)

            return {dbUrl:MONGO_URL}
        },
        // update via git tracking branch + shell/start.sh, see api/util/systemUpdate.mjs
        systemUpdateInfo: async ({fetch}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return getSystemUpdateInfo({fetch: !!fetch})
        },
        systemUpdateStatus: async ({}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return getSystemUpdateStatus()
        },
        // node / mongodb versions, see api/util/systemRuntime.mjs
        systemRuntimeInfo: async ({fetch}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return getSystemRuntimeInfo({db, fetch: !!fetch})
        },
        // available updates of the npm packages, see api/util/systemPackages.mjs
        systemPackagesInfo: async ({fetch}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return getSystemPackagesInfo({fetch: !!fetch})
        }
    },
    Mutation: {
        // interactive shell of the console page (see api/util/ptyShell.mjs)
        // cwd: start directory of a new shell (ignored when an existing session is reattached)
        ptyStart: async ({id, cols, rows, cwd}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            const currentId = id || (context.id + String(Date.now()))
            await checkExecOwner(db, context, currentId)
            const userId = context.id
            const {mode, replay} = startPtySession({
                id: currentId, owner: execOwner(context), cols, rows, cwd,
                publish: subscribeRun => pubsub.publish('subscribeRun', {userId, subscribeRun}),
                luHandler: luCommand
            })
            return {id: currentId, event: mode, response: replay}
        },
        ptyWrite: async ({id, data}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            await checkExecOwner(db, context, id)
            writePtySession(id, data)
            return {id}
        },
        ptyResize: async ({id, cols, rows}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            await checkExecOwner(db, context, id)
            await resizePtySession(id, cols, rows)
            return {id}
        },
        // mode: update (git pull + build + restart), rebuild (build + restart), restart
        // or npm (update the npm packages + build + restart, target: latest or semver)
        startSystemUpdate: async ({restart, force, mode, target}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return startSystemUpdate({restart: restart || 'all', force: !!force, mode: mode || 'update', target: target || 'latest'})
        },
        startNodeUpdate: async ({version}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return startNodeUpdate({version})
        },
        startMongoUpdate: async ({series, backup}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return startMongoUpdate({db, series, backup: !!backup})
        },
        setMongoFeatureCompatibility: async ({version}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_RUN_COMMAND)
            return setMongoFeatureCompatibility({db, version})
        },
        importTypeFiles: async ({type, data, dryRun, createMissing, force}, {context}) => {
            return importTypeFiles({db, context, type, data, dryRun, createMissing, force: !!force})
        },
        importAllTypeFiles: async ({data, dryRun, createMissing, exclude, force}, {context}) => {
            return importAllTypeFiles({db, context, data, dryRun, createMissing, exclude, force: !!force})
        },
        createDbIndexes: async ({}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_COLLECTION)
            return await createAllIndexes(db)
        },
        dropDbIndexes: async ({name,indexes}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_COLLECTION)

            indexes.forEach(indexName => {
                db.collection(name).dropIndex(indexName)
            })


            return {status:'Indexes dropped'}
        },
        createBackup: async ({type, options}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_BACKUPS)

            const optionsAsJson = options ? JSON.parse(options) : {}
            return createBackup(type, optionsAsJson)
        },
        removeBackup: async ({type, name}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_BACKUPS)

            return removeBackup(type, name)
        }
    },
    Subscription: {
        subscribeRun: withFilter(() => pubsub.asyncIterableIterator('subscribeRun'),
            (payload, context) => {
                if (payload) {
                    return payload.userId === context.id
                }
            }
        )
    }
})
