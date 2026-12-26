import schema from './gensrc/schema.mjs'
import resolver from './gensrc/resolver.mjs'
import Hook from '../../util/hook.cjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import Cache from '../../util/cache.mjs'
import GenericResolver from '../../api/resolver/generic/genericResolver.mjs'
import Util from '../../api/util/index.mjs'
import {ObjectId} from 'mongodb'
import {matchExpr, parseOrElse} from '../../client/util/json.mjs'
import {getGenericTypeDefinitionWithStructure} from './util/index.mjs'
import {addGenericTypeLookup, postLookupResult, createLookupViewer} from './addGenericTypeLookup.mjs'
import ClientUtil from '../../client/util/index.mjs'
import {resolveDynamicFieldQuery} from '../../api/resolver/generic/postQueryConverter.mjs'
import {schema as fieldTemplatesSchema, resolver as fieldTemplatesResolver} from './fieldTemplates.mjs'
import {narrowDefinitionProjection} from './narrowDefinitionProjection.mjs'
import {getPublicReadFilter} from './util/publicFilter.mjs'
import {checkEntryAccess} from './util/createAccess.mjs'
import {WRITE_ACCESS_HOOK} from '../../api/util/writeAccess.mjs'


/*
 dynamic.action 'map' computes an attribute on every entry of an array field (see postQueryConverter).
 If only the computed attribute is requested (e.g. teilnehmer[_id,publicDisplayName]) the sub fields
 the template needs (dynamic.requires) are not loaded. Replace the target by the required sub fields
 in the requested projection and remember which ones were only added for the calculation.
 */
const prepareDynamicMapProjection = (field, projection, otherOptions) => {
    const dyn = field.dynamic
    if (!dyn || dyn.action !== 'map' || !dyn.target || !Array.isArray(projection)) {
        return
    }
    const dataEntry = projection.find(p => p && p.constructor === Object && Array.isArray(p.data))
    if (!dataEntry) {
        return
    }
    const sourceKey = dyn.source || field.name
    const requires = dyn.requires || []
    const remember = (key, value) => {
        if (!otherOptions[key]) {
            otherOptions[key] = {}
        }
        otherOptions[key][sourceKey] = value
    }

    const plainIndex = dataEntry.data.indexOf(sourceKey)
    if (plainIndex >= 0) {
        // requested as a whole (e.g. "teilnehmer"): without sub fields no lookup is done and
        // only the ids are returned -> request the required sub fields and strip them afterwards
        if (requires.length > 0) {
            dataEntry.data[plainIndex] = {[sourceKey]: ['_id', ...requires.filter(k => k !== '_id')]}
            remember('dynamicMapStrip', requires.filter(k => k !== '_id'))
        }
        return
    }

    const sub = dataEntry.data.find(p => p && p.constructor === Object && Array.isArray(p[sourceKey]))
    if (!sub) {
        // field not requested
        remember('dynamicMapSkip', true)
        return
    }
    const list = sub[sourceKey]
    const targetIndex = list.indexOf(dyn.target)
    if (targetIndex < 0) {
        // sub fields requested but not the computed attribute
        remember('dynamicMapSkip', true)
        return
    }
    list.splice(targetIndex, 1)
    const added = []
    requires.forEach(key => {
        if (list.includes(key)) {
            return
        }
        const objIndex = list.findIndex(p => p && p.constructor === Object && p[key])
        if (objIndex >= 0) {
            // e.g. {meta:['virtualId']} requested -> the template needs the whole meta
            list[objIndex] = key
        } else {
            list.push(key)
            added.push(key)
        }
    })
    if (!list.includes('_id')) {
        list.unshift('_id')
    }
    if (added.length > 0) {
        remember('dynamicMapStrip', added)
    }
}

const postCheckResult = async (def, result, db, context, otherOptions) => {
    for (let i = 0; i < def.structure.fields.length; i++) {
        const field = def.structure.fields[i]

        // post lookup
        if (field.genericType) {
            if (otherOptions.postLookup) {

                await postLookupResult(result, field, db, context)
            }
        }

        if (field.dynamic) {
            for (let j = 0; j < result.results.length; j++) {
                const item = result.results[j]
                if (item?.data) {

                    // make sure date is an Object not a serialized string Object
                    const wasObject = item.data.constructor === Object
                    item.data = wasObject ? item.data : parseOrElse(item.data, {})

                    if (field.dynamic.genericType) {
                        const subData = await GenericResolver.entities(db, context, 'GenericData', ['_id', {definition: ['_id']}, 'data'],
                            {
                                filter: `definition.name==${field.dynamic.genericType}${field.dynamic.filter ? ' && ' + ClientUtil.replacePlaceholders(field.dynamic.filter, item) : ''}`,
                                limit: 1000,
                                includeCount: false,
                                meta: field.dynamic.genericType
                            })

                        subData.results.forEach(subItem => {
                            subItem.data = JSON.parse(subItem.data)
                            subItem.__typename = field.type
                        })

                        item.data[field.name] = subData.results
                    } else {
                        if (field.dynamic.action === 'map' && otherOptions.dynamicMapSkip && otherOptions.dynamicMapSkip[field.dynamic.source || field.name]) {
                            if (!wasObject) {
                                item.data = JSON.stringify(item.data)
                            }
                            continue
                        }
                        await resolveDynamicFieldQuery(db, field, item, item.data)

                        // remove sub fields that were only loaded for the calculation
                        const sourceKey = field.dynamic.source || field.name
                        const strip = otherOptions.dynamicMapStrip && otherOptions.dynamicMapStrip[sourceKey]
                        if (field.dynamic.action === 'map' && strip && Array.isArray(item.data[sourceKey])) {
                            item.data[sourceKey].forEach(entry => {
                                if (entry && entry.constructor === Object) {
                                    strip.forEach(key => delete entry[key])
                                }
                            })
                        }
                    }
                    if (!wasObject) {
                        // make it a string again if it was a string initially
                        item.data = JSON.stringify(item.data)
                    }
                }
            }
        }
    }

    delete result.tempProjection
}

const fromAnyToIdStrings = (any) => {
    const ids = []

    if (!any) {
        return ids
    }

    const addId = (idStringOrObject) => {
        if (idStringOrObject) {
            if (idStringOrObject.constructor === Object) {
                if (idStringOrObject._id) {
                    ids.push(idStringOrObject._id.toString())
                }
            } else if (idStringOrObject.constructor === String) {
                const idTrimmed = idStringOrObject.trim()
                if (idTrimmed) {
                    ids.push(idTrimmed)
                }
            }
        }
    }

    if (any.constructor === Array) {
        any.forEach(addId)
    } else {
        addId(any)
    }

    return ids
}


// Hook to add mongodb resolver
Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolver(db))
    deepMergeToFirst(resolvers, fieldTemplatesResolver(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schema)
    schemas.push(fieldTemplatesSchema)
})

Hook.on('beforePubSub', async ({triggerName, payload, db, context}) => {
    if (triggerName === 'subscribeGenericData') {
        if (payload.subscribeGenericData.action === 'update' || payload.subscribeGenericData.action === 'create') {
            const item = payload.subscribeGenericData.data[0]
            if (item && item.definition && item.data) {

                const def = await getGenericTypeDefinitionWithStructure(db, {id: item.definition._id})

                if (def && def.structure) {
                    const struct = def.structure

                    if (struct.fields) {
                        let jsonData

                        for (let i = 0; i < struct.fields.length; i++) {
                            const field = struct.fields[i]
                            if (field.genericType && field.pickerField) {
                                if (!jsonData) {
                                    jsonData = item.data.constructor === Object ? item.data : JSON.parse(item.data)
                                }
                                const idsStr =fromAnyToIdStrings(jsonData[field.name])


                                if (idsStr.length>0) {
                                    console.log(`Resolve ids ${idsStr.join(',')} for ${def.name}.${field.name}`)

                                    const subData = await GenericResolver.entities(db, context, 'GenericData', ['_id', {definition: ['_id']}, 'data'],
                                        {
                                            filter: `_id==[${idsStr.join(',')}]`,
                                            limit: 1000,
                                            includeCount: false,
                                            projectResult: true
                                        })

                                    if (subData.results.length > 0) {
                                        jsonData[field.name] = []

                                        subData.results.forEach(row => {
                                            row.data = JSON.parse(row.data)
                                            jsonData[field.name].push(row)

                                        })
                                    }
                                }
                            }
                        }
                        if (jsonData) {
                            item.data = JSON.stringify(jsonData)
                        }
                    }

                }
            }
        }
    }
})


Hook.on('beforeTypeLoaded', async ({type, db, context, match, data, otherOptions}) => {


    if (type === 'GenericData') {

        // the generic type name can either be passed with the property genericType (when called from the server)
        // or with generic property meta (when called via graphql request)
        const genericType = otherOptions.genericType || otherOptions.meta

        if (genericType) {
            narrowDefinitionProjection(data, otherOptions)
            const def = await getGenericTypeDefinitionWithStructure(db, {name: genericType})
            if (def && def.structure) {
                const struct = def.structure

                if (struct.access && struct.access.read && !otherOptions.skipGenericTypeAccessFilter) {
                    const accessMatch = await Util.getAccessFilter(db, context, struct.access.read)
                    if (accessMatch.createdBy) {
                        match.createdBy = accessMatch.createdBy
                    } else if (Object.keys(accessMatch).length > 0) {
                        // e.g. roleGroup without the role: {$or: [own entries, own group]} - has to be added as a
                        // condition, otherwise a user restriction that extends createdBy / ownerGroup would open the type
                        match.$and = [...(match.$and || []), accessMatch]
                    } else if (struct.access.read.force) {
                        delete match.createdBy
                    }
                    // condition every reader has to meet (e.g. no drafts), see util/publicFilter.mjs
                    const publicFilter = await getPublicReadFilter(db, context, struct)
                    if (publicFilter) {
                        match.$and = [...(match.$and || []), publicFilter]
                    }

                }

                match.definition = {$eq: new ObjectId(def._id)}
                if (struct.fields) {
                    // reader for lookups with publicProjection (see addGenericTypeLookup),
                    // determined only when such a lookup needs it, at most once per query
                    if (!otherOptions.getLookupViewer) {
                        let viewerPromise
                        otherOptions.getLookupViewer = () => viewerPromise || (viewerPromise = createLookupViewer(db, context))
                    }

                    for (let i = 0; i < struct.fields.length; i++) {
                        const field = struct.fields[i]
                        prepareDynamicMapProjection(field, data, otherOptions)
                        await addGenericTypeLookup(field, otherOptions, data, db)
                    }
                }
            } else {
                throw new Error(`Invalid type GenericType.${genericType}`)
            }
        }
    }
}, 99)


/*
Return the structure of the dynamic type as meta data
 */
Hook.on('typeLoaded', async ({type, db, context, result, otherOptions}) => {
    if (type === 'GenericData') {

        const genericType = otherOptions.genericType || otherOptions.meta
        if (genericType) {

            const def = await getGenericTypeDefinitionWithStructure(db, {name: genericType})


            if (def && def.structure && def.structure.fields) {

                await postCheckResult(def, result, db, context, otherOptions)
            }


            if (otherOptions.returnMeta !== false) {
                result.meta = def
            }

            // remove definition on entries
            if (otherOptions.removeDefinition !== false && result.results) {
                result.results.forEach(item => {
                    delete item.definition
                })
            }
        }
    }
})

// who may add entries to a type, the same for every way of writing (api/util/writeAccess.mjs)
Hook.on(WRITE_ACCESS_HOOK, async ({db, context, typeName, data, _id, operation}) => {
    if (typeName === 'GenericData' && data) {
        await checkEntryAccess({db, context, definition: data.definition, _id, operation})
    }
})

Hook.on('typeBeforeUpdate', async ({type, data, params, _meta, db, context}) => {

    if (type === 'GenericData' && data.definition) {


        const def = await getGenericTypeDefinitionWithStructure(db, {id: data.definition})

        if (def && def.structure) {
            const accessMatch = await Util.getAccessFilter(db, context, def.structure?.access?.update)
            if (accessMatch) {
                if (accessMatch.createdBy) {
                    params.createdBy = accessMatch.createdBy
                } else if (def?.structure?.access?.update?.force) {
                    delete params.createdBy
                }
            }
        }

        if (_meta) {

            const meta = JSON.parse(_meta)

            if (meta.partialUpdate) {
                // if object it is updated partially
                data.data = JSON.parse(data.data)

                //console.log(data)
            }
        }
    }

})


Hook.on('typeBeforeCreate', async ({db, type, data}) => {
    if (type === 'GenericData' && data.definition) {

        const defQuery = {}

        if(data.definition.constructor === Object) {
            if(data.definition._id){
                defQuery._id = data.definition._id
            }else if(data.definition.name){
                defQuery.name = data.definition.name
            }
        }else if (ObjectId.isValid(data.definition)) {
            defQuery.id = data.definition
        }

        const def = await getGenericTypeDefinitionWithStructure(db, defQuery)

        if (def && def.structure) {
            data.definition = def._id

            const struct = def.structure
            if (struct.fields) {
                for (let i = 0; i < struct.fields.length; i++) {
                    const field = struct.fields[i]
                    if (field.autoinc) {

                        const last = await db.collection('GenericData').find({definition: def._id}).sort({_id: -1}).limit(1).toArray()
                        if (last && last.length) {
                            try {
                                const nr = parseFloat(last[0].data[field.name])
                                if (data.data.constructor !== Object) {
                                    data.data = JSON.parse(data.data)
                                }
                                data.data[field.name] = nr + 1
                            } catch (e) {
                                console.log(e)
                            }
                        } else {
                            data.data[field.name] = 1
                        }

                    }

                    if (field.defaultValue && data.data.constructor === Object) {
                        if (!data.data[field.name]) {
                            data.data[field.name] = field.defaultValue
                        }
                    }
                }

            }

            if (struct.extendFields) {
                Object.keys(struct.extendFields).forEach(key => {
                    const dvalue = struct.extendFields[key].defaultValue
                    if (dvalue && !data[key]) {

                        if (dvalue.constructor === Array) {
                            data[key] = dvalue.map(f => new ObjectId(f))
                        } else {

                            data[key] = dvalue
                        }
                    }
                })
            }
        }
    }
})


// Hook when the type GenericDataDefinition has changed
Hook.on('typeUpdated_GenericDataDefinition', ({db, result}) => {
    Cache.clearStartWith('GenericDataDefinition')
})

// Clear cache when the type GenericData has changed.
// Cache keys starting with the definition name are cleared on create, update and delete.
// On update the result often carries `definition` as a plain string id, or not at all
// (only the changed fields are sent) - previously only {_id} was handled, so updates
// left those cache entries stale. The definition is then read from the document.
Hook.on(['typeUpdated_GenericData', 'typeCreated_GenericData'], async ({db, result}) => {
    if (!result) return

    let defQuery = null
    const definition = result.definition
    if (definition && definition.constructor === Object) {
        if (definition._id) defQuery = {id: definition._id}
        else if (definition.name) defQuery = {name: definition.name}
    } else if (definition && ObjectId.isValid(String(definition))) {
        defQuery = {id: definition}
    }

    if (!defQuery && result._id && ObjectId.isValid(String(result._id))) {
        const doc = await db.collection('GenericData').findOne(
            {_id: new ObjectId(String(result._id))}, {projection: {definition: 1}})
        if (doc?.definition) defQuery = {id: doc.definition}
    }

    if (defQuery) {
        const def = await getGenericTypeDefinitionWithStructure(db, defQuery)
        if (def) {
            Cache.clearStartWith(def.name)
        }
    }
})

// staging overview (admin): a readable name of an entry (its data has no top level name)
const LABEL_FIELDS = ['name', 'title', 'titel', 'bezeichnung', 'label']
Hook.on('dataVersionEntries', ({collection, entries}) => {
    if (collection !== 'GenericData') return
    entries.forEach(entry => {
        const data = parseOrElse((entry.doc || entry.live || {}).data, {})
        const field = data && typeof data === 'object' && LABEL_FIELDS.find(f => typeof data[f] === 'string' && data[f])
        if (field) entry.label = data[field]
    })
})

// a version of the data (staging) was applied: the caches of the changed types and definitions of live
Hook.on('dataVersionApplied', async ({db, applied}) => {
    const names = new Set()
    for (const {collection, before, after} of applied) {
        const doc = after || before
        if (!doc) continue
        if (collection === 'GenericDataDefinition') {
            names.add('GenericDataDefinition')
            ;[before, after].forEach(d => d && d.name && names.add(d.name))
        } else if (collection === 'GenericData' && doc.definition) {
            const def = await getGenericTypeDefinitionWithStructure(db, {id: doc.definition})
            if (def) names.add(def.name)
        }
    }
    if (names.size > 0) {
        Cache.clearStartWith([...names])
    }
})

Hook.on(['typeDeleted_GenericData'], async ({db, deletedDocuments}) => {
    // one clearStartWith for all types (each call walks through the whole cache) -
    // before: one call per deleted document, also for the same type again and again
    const names = new Set()
    try {
        for (const deltedDoc of deletedDocuments) {
            if (deltedDoc.definition) {
                const def = await getGenericTypeDefinitionWithStructure(db, {id: deltedDoc.definition})
                if (def) {
                    names.add(def.name)
                }
            }
        }
    } finally {
        if (names.size > 0) {
            Cache.clearStartWith([...names])
        }
    }
})


// a condition on the same field that already exists still counts: "data.status==a && status==b"
const moveFilterPart = (parts, from, to) => {
    parts[to] = parts[to] ? [].concat(parts[to], parts[from]) : parts[from]
    delete parts[from]
}

Hook.on('AggregationBuilderBeforeQuery', async ({db, type, filters}) => {

    // performance optimization
    if (type === 'GenericData' && filters) {
        const part = filters.parts['definition.name']
        if (part && part.value && part.comparator === '==') {

            const def = await getGenericTypeDefinitionWithStructure(db, {name: part.value})

            if (def) {
                console.log(`change name ${part.value} to id ${def._id}`)

                part.value = def._id
                moveFilterPart(filters.parts, 'definition.name', 'definition')
            }
        }
        Object.keys(filters.parts).forEach(key => {
            if (key.indexOf('.') < 0 && key !== 'data' && key !== '_id' && key !== 'definition' && key !== 'createdBy' && key !== 'ownerGroup') {
                moveFilterPart(filters.parts, key, 'data.' + key)
            }
        })
    }

})


Hook.on('ResolverBeforePublishSubscription', async ({context, payload, hookResponse}) => {

    //return payload.userId === context.id
    if (context.variables && context.variables.filter) {

        const filters = JSON.parse(context.variables.filter),
            action = payload.subscribeGenericData.action,
            datas = payload.subscribeGenericData.data,
            filter = filters[action]

        if (filter) {

            for (let i = 0; i < datas.length; i++) {
                const data = datas[i]
                //console.log(data, filter)
                if (matchExpr(filter, data)) {
                    console.log('abort publish')
                    hookResponse.abort = true
                    return
                }
            }
        }
        payload.subscribeGenericData.filter = filter
    }

})


Hook.on(['ExtensionHistoryBeforeCreate'], async ({historyEntry}) => {
    if (historyEntry.type === 'GenericData') {
        try {
            historyEntry.data = Object.assign({}, historyEntry.data, {data: JSON.parse(historyEntry.data.data)})
        } catch (e) {
        }
    }
})

Hook.on(['ExtensionHistoryBeforeDelete'], async ({db, historyEntry}) => {
    if (historyEntry.type === 'GenericData' && historyEntry.data.definition) {
        const def = await getGenericTypeDefinitionWithStructure(db, {id: historyEntry.data.definition})
        if (def && def?.structure?.title) {
            historyEntry.meta.name = def.structure.title
        }
    }
})

Hook.on('SystemBeforeCollectionImport', async ({set, match, entry, collection, meta, db, context}) => {

    if (collection === 'GenericData') {

        // data as string (e.g. json export of the type list)
        if (set.data && set.data.constructor === String) {
            try {
                set.data = JSON.parse(set.data)
            } catch (e) {
            }
        }

        if (meta) {
            const def = await getGenericTypeDefinitionWithStructure(db, {name: meta})
            if (def && def?.structure?.title) {
                set.definition = def._id
            }

            // csv export of GenericData has one column per field of the definition:
            // put them back into data (dot notation, the other fields of data stay unchanged)
            let structure = def && def.structure
            if (structure && structure.constructor === String) {
                try {
                    structure = JSON.parse(structure)
                } catch (e) {
                    structure = null
                }
            }
            if (entry && set.data === undefined && structure && structure.fields) {
                structure.fields.forEach(field => {
                    let value = entry[field.name]
                    if (value === undefined || field.name === 'data' || field.name === 'definition') {
                        return
                    }
                    // the import converts id strings to ObjectIds, inside data ids are kept as strings
                    if (value && value._bsontype === 'ObjectId') {
                        value = value.toString()
                    }
                    if (value && value.constructor === String) {
                        if (/^\s*[\[{]/.test(value)) {
                            try {
                                value = JSON.parse(value)
                            } catch (e) {
                            }
                        } else if ((field.genericType || field.reference || field.type === 'Media') && field.multi) {
                            // references are exported as comma separated ids
                            value = value.split(',').map(v => v.trim()).filter(v => v)
                        } else if (field.type === 'Number' || field.type === 'Float' || field.type === 'Int') {
                            const n = parseFloat(value)
                            value = isNaN(n) ? value : n
                        } else if (field.type === 'Boolean') {
                            value = value === 'true' || value === '1'
                        }
                    }
                    set['data.' + field.name] = value
                })
            }
        }
    }
})