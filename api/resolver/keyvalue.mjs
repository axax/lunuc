import GenericResolver from './generic/genericResolver.mjs'
import Util from '../util/index.mjs'
import {ObjectId} from 'mongodb'
import {CAPABILITY_MANAGE_KEYVALUES, CAPABILITY_MANAGE_TYPES} from '../../util/capabilities.mjs'
import Cache from '../../util/cache.mjs'
import {withFilter} from "graphql-subscriptions";
import {pubsub, pubsubHooked} from "../subscription.mjs";
import Hook from "../../util/hook.cjs";

// documents {_id, key, createdBy} of the given ids (one id or a list) - read before a change or
// delete, so the cache of exactly these keys can be updated afterwards
const keysOfIds = async (db, collection, _id) => {
    const ids = [].concat(_id || []).filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))
    if (!ids.length) return []
    return db.collection(collection).find({_id: {$in: ids}}, {projection: {key: 1, createdBy: 1}}).toArray()
}
const invalidateKeyValues = (docs) => docs.forEach(doc => {
    if (doc && doc.createdBy && doc.key) Util.invalidateKeyValueCache(doc.createdBy.toString(), doc.key)
})
const invalidateKeyValueGlobals = (db, keys, options) => {
    [...new Set(keys)].forEach(key => Util.invalidateKeyValueGlobalCache(db, key, options))
    // clear caches from dataResolver --> see method createCacheKey
    Cache.clearStartWith('dataresolver_keyValueGlobals')
}

const updateKeyValueGlobal = async ({_id, key, value, ispublic, createdBy, ownerGroup}, {context}, db) => {

    let res
    try {
        // key before the update: renaming a key must update the cache of the old name too
        const before = _id ? await keysOfIds(db, 'KeyValueGlobal', _id) : []

        const dataToUpdate = {
            _id,
            key,
            value
        }

        if (createdBy) {
            dataToUpdate.createdBy = new ObjectId(createdBy)
        } else if (!_id) {
            dataToUpdate.createdBy = new ObjectId(context.id)
            dataToUpdate.ispublic = false
        }

        if (ispublic !== undefined) {
            dataToUpdate.ispublic = ispublic
        }

        if(ownerGroup !== undefined){
            dataToUpdate.ownerGroup = ownerGroup?ownerGroup.reduce((o,id)=>{o.push(new ObjectId(id));return o},[]):ownerGroup
        }

        res = await GenericResolver.updateEnity(db, context, 'KeyValueGlobal', dataToUpdate, {
            capability: CAPABILITY_MANAGE_TYPES,
            primaryKey: _id ? '_id' : 'key',
            returnDocument:'after',
            upsert: await Util.userHasCapability(db, context, CAPABILITY_MANAGE_TYPES)
        })

        // cache: exactly this key (and the old name after a rename). The previous value is
        // served until the new one is loaded, the old name is removed at once
        invalidateKeyValueGlobals(db, [res && res.key, key].filter(Boolean))
        invalidateKeyValueGlobals(db, before.map(doc => doc.key).filter(k => k && k !== (res && res.key)), {immediate: true})

            // another version was set live: cached pages, data resolver results etc. of the previous one are
            // stored under keys without the version (cmsPage-live-..., custom cache keys) - drop everything once.
            // Rare admin action, a cold cache afterwards is the price
            if (res && res.key === 'TypesSelectedVersions') {
                Cache.clearAll()
            }

        if(res){
           // publish every change; the subscription filter below decides who may
           // actually receive non-public entries (public / own / ownerGroup / manage)
           await pubsubHooked.publish('subscribeKeyValueGlobal', {session:context.session,userId:context.id,subscribeKeyValueGlobal: {action: 'update', data: [res]}}, db, context)
        }


    } catch (e) {
        throw e
    }
    return res
}

function extractQuerySelection(operation) {
    const firstSelection = operation?.selectionSet?.selections?.[0];
    const selection = firstSelection?.selectionSet?.selections;

    if (!selection?.length) return null;

    return selection[selection.length - 1]?.selectionSet?.selections ?? null;
}

function extractFields(operation) {
    const querySelection = extractQuerySelection(operation);
    if (!querySelection?.length) return [];

    const excluded = new Set(['status', '_id', 'createdBy']);
    const fields = [];

    for (const se of querySelection) {
        const val = se?.name?.value;
        if (val && !excluded.has(val)) {
            fields.push(val);
        }
    }

    return fields;
}

export const keyvalueResolver = (db) => ({
    Query: {
        keyValues: async ({keys, limit, sort, offset, page, filter, all, global}, {context}, {operation}) => {
            const match = {}

            if (!all || !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_TYPES)) {
                match.createdBy = new ObjectId(context.id)
            }
            if (keys && keys.length > 0) {
                match.key = {$in: keys}
            }

            const fields = extractFields(operation)
            if (!fields?.length) {
                fields.push('key', 'value')
            }


            const result =  await GenericResolver.entities(db, context, 'KeyValue', fields, {
                limit,
                offset,
                page,
                sort,
                filter,
                match
            })

            if(global){
                const foundKeys = result.results.map(f=>f.key)
                const notFoundKeys = keys.filter(k => foundKeys.indexOf(k)<0 )

                const resultGlobal = await keyvalueResolver(db).Query.keyValueGlobals({keys:notFoundKeys},{context},{operation})

                result.results.push(...resultGlobal.results)
            }

            return result
        },
        keyValueGlobals: async ({keys, limit, sort, offset, page, filter}, {context}, {operation}) => {

            const fields = extractFields(operation)

            if (!fields?.length) {
                fields.push('key', 'value', 'ispublic')
            }

            const match = {}
            if (keys && keys.length > 0) {
                match.key = {$in: keys}
            }
            // if user don't have capability to manage keys he can only see the public ones,
            // the ones assigned to them (createdBy / junior) or the ones shared with one of their groups (ownerGroup)
            if (!await Util.userHasCapability(db, context, CAPABILITY_MANAGE_KEYVALUES)) {
                const or = [{createdBy: {$in: await Util.userAndJuniorIds(db, context.id)}}, {ispublic: true}]
                if (context.group && context.group.length > 0) {
                    or.push({ownerGroup: {$in: context.group.map(g => new ObjectId(g))}})
                }
                match.$or = or
            }
            const data = await GenericResolver.entities(db, context, 'KeyValueGlobal', fields, {
                limit,
                offset,
                sort,
                page,
                filter,
                match
            })


            for (let i = 0; i < data.results.length; i++) {
                const item = data.results[i]
                if (item.value && item.value.constructor !== String) {
                    item.value = JSON.stringify(item.value)
                }
            }

            return data
        },
        keyValue: async ({key}, {context}) => {
            const keyValues = await GenericResolver.entities(db, context, 'KeyValue', ['key', 'value'], {
                match: {
                    createdBy: new ObjectId(context.id),
                    key
                }
            })
            if (keyValues && keyValues.results)
                return keyValues.results[0]
        }
    },
    Mutation: {
        createKeyValue: async ({key, value, createdBy}, req) => {
            await Util.checkIfUserHasCapability(db, req.context, CAPABILITY_MANAGE_TYPES)

            const res = await GenericResolver.createEntity(db, req, 'KeyValue', {key, value, createdBy})
            // a missing key is cached as null
            invalidateKeyValues([{key, createdBy: createdBy || req.context.id}])
            return res
        },
        updateKeyValue: async ({_id, key, value, createdBy}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_TYPES)

            const before = await keysOfIds(db, 'KeyValue', _id)
            const res = await GenericResolver.updateEnity(db, context, 'KeyValue', {
                _id,
                key,
                value,
                createdBy: (createdBy ? new ObjectId(createdBy) : createdBy)
            })
            invalidateKeyValues(before.concat(await keysOfIds(db, 'KeyValue', _id)))
            return res
        },
        deleteKeyValue: async ({_id}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_TYPES)
            const before = await keysOfIds(db, 'KeyValue', _id)
            const res = await GenericResolver.deleteEnity(db, context, 'KeyValue', {_id})
            invalidateKeyValues(before)
            return res
        },
        deleteKeyValues: async ({_id}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_TYPES)
            const before = await keysOfIds(db, 'KeyValue', _id)
            const res = await GenericResolver.deleteEnities(db, context, 'KeyValue', {_id})
            invalidateKeyValues(before)
            return res
        },
        cloneKeyValue: async (data, {context}) => {
            return GenericResolver.cloneEntity(db, context, 'KeyValue', data)
        },
        createKeyValueGlobal: async ({key, value, ispublic, ownerGroup}, req) => {
            await Util.checkIfUserHasCapability(db, req.context, CAPABILITY_MANAGE_TYPES)
            const res = await GenericResolver.createEntity(db, req, 'KeyValueGlobal', {
                key,
                value,
                ispublic,
                ownerGroup:(ownerGroup?ownerGroup.reduce((o,id)=>{o.push(new ObjectId(id));return o},[]):ownerGroup),
            })
            // a missing key is cached as null
            invalidateKeyValueGlobals(db, [key], {immediate: true})
            return res
        },
        updateKeyValueGlobal: async (data, req) => {
            return await updateKeyValueGlobal(data, req, db)
        },
        deleteKeyValueGlobal: async ({_id}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_TYPES)
            const before = await keysOfIds(db, 'KeyValueGlobal', _id)
            const res = await GenericResolver.deleteEnity(db, context, 'KeyValueGlobal', {_id})
            invalidateKeyValueGlobals(db, before.map(doc => doc.key), {immediate: true})
            return res
        },
        deleteKeyValueGlobals: async ({_id}, {context}) => {
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_TYPES)
            const before = await keysOfIds(db, 'KeyValueGlobal', _id)
            const res = await GenericResolver.deleteEnities(db, context, 'KeyValueGlobal', {_id})
            invalidateKeyValueGlobals(db, before.map(doc => doc.key), {immediate: true})
            return res
        },
        setKeyValue: async ({key, value}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)
            //await Util.checkIfUserHasCapability(db, context, 'manage_keyvalues')

            // update or insert if not exists
            return Util.setKeyValue(db, context, key, value).then((doc) => {
                return {
                    key,
                    value,
                    status: 'created',
                    createdBy: {
                        _id: new ObjectId(context.id),
                        username: context.username
                    },
                }
            })
        },
        setKeyValueGlobal: async ({key, value}, {context}) => {

            // check if key already exists
            const existing = await db.collection('KeyValueGlobal').distinct('_id',{key})
            const data = {key, value}
            if(existing && existing.length>0){
                data._id = existing[0]
            }
            return await updateKeyValueGlobal(data, {context}, db)


            /*
            await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_TYPES)

            // update or insert if not exists
            return Util.setKeyValueGlobal(db, context, key, value).then((doc) => {
                return {
                    key,
                    value,
                    status: 'created',
                    createdBy: {
                        _id: new ObjectId(context.id),
                        username: context.username
                    }
                }
            })*/
        },
        deleteKeyValueByKey: async ({key}, {context}) => {
            Util.checkIfUserIsLoggedIn(context)

            const collection = db.collection('KeyValue')

            const deletedResult = await collection.deleteOne({createdBy: new ObjectId(context.id), key})
            if (deletedResult.deletedCount) {
                Util.invalidateKeyValueCache(context.id, key)
            }

            if (deletedResult.deletedCount) {
                return {
                    key,
                    createdBy: {
                        _id: new ObjectId(context.id),
                        username: context.username
                    },
                    status: 'deleted'
                }
            } else {
                return {
                    key,
                    createdBy: {
                        _id: new ObjectId(context.id),
                        username: context.username
                    },
                    status: 'error'
                }
            }
        },
        cloneKeyValueGlobal: async (data, {context}) => {
            const res = await GenericResolver.cloneEntity(db, context, 'KeyValueGlobal', data)
            // a missing key is cached as null
            if (res && res.key) invalidateKeyValueGlobals(db, [res.key], {immediate: true})
            return res
        }
    },
    Subscription:{
        subscribeKeyValueGlobal: withFilter(() => pubsub.asyncIterableIterator('subscribeKeyValueGlobal'),
            async (payload, context) => {
                if( payload &&
                    context?.variables?.keys &&
                    payload?.subscribeKeyValueGlobal?.data &&
                    payload.session !== context.session) {

                    const keys = JSON.parse(context.variables.keys)
                    const datas = payload.subscribeKeyValueGlobal.data || []
                    const matching = keys.length > 0 ? datas.filter(data => keys.indexOf(data.key) >= 0) : []
                    // only deliver entries the subscriber may see: public (as before),
                    // their own (createdBy / junior), their group (ownerGroup) or manage capability
                    let allowed = false
                    if (matching.length > 0) {
                        const ownIdStr = (context.id ? await Util.userAndJuniorIds(db, context.id) : []).map(id => id.toString())
                        const groupStr = (context.group || []).map(g => g.toString())
                        let hasManage
                        for (const d of matching) {
                            if (d.ispublic) { allowed = true; break }
                            if (!context.id) continue
                            const cb = d.createdBy && (d.createdBy._id || d.createdBy).toString()
                            if (cb && ownIdStr.indexOf(cb) >= 0) { allowed = true; break }
                            if (d.ownerGroup && d.ownerGroup.length && groupStr.length &&
                                d.ownerGroup.some(g => groupStr.indexOf((g._id || g).toString()) >= 0)) { allowed = true; break }
                            if (hasManage === undefined) hasManage = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_KEYVALUES)
                            if (hasManage) { allowed = true; break }
                        }
                    }
                    if(allowed) {

                        const hookResponse = {}
                        if (Hook.hooks['ResolverBeforePublishSubscription'] && Hook.hooks['ResolverBeforePublishSubscription'].length) {
                            for (let i = 0; i < Hook.hooks['ResolverBeforePublishSubscription'].length; ++i) {
                                await Hook.hooks['ResolverBeforePublishSubscription'][i].callback({
                                    db, payload, context, hookResponse
                                })
                            }
                        }

                        if (hookResponse.abort) {
                            return false
                        }
                        return true
                        //return await Util.userCanSubscribe(db, context, 'KeyValueGlobal', payload)

                    }
                }
                return false
            }
        )
    }
})
