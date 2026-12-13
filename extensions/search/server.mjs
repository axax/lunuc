import schema from './gensrc/schema.mjs'
import resolver from './gensrc/resolver.mjs'
import Hook from '../../util/hook.cjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {isIndexedType} from './util/config.mjs'
import {queueReindex, queueRemove, queueDefinition} from './util/sync.mjs'
import {getCurrentVersion, runRequestContext} from '../../api/util/versionOverlay.mjs'

/*
 Search extension: keeps the collection SearchIndex (type and indexes in build.json) in sync with
 all types with "searchIndex" in their type definition (build.json). Changes are queued and written a moment later, so saving a document
 does not wait for the index. Changes that bypass the GenericResolver (direct db writes) are picked up
 by a periodic rebuild (cronjob, see util/sync.mjs rebuild with since).
 */

Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolver(db))
})

Hook.on('schema', ({schemas}) => {
    schemas.push(schema)
})

/*
 The index contains live only: changes in a version of the data (staging) are not indexed, the applied
 ones when the version is applied. Queued in an own context (live, no request) - the delayed reindex
 reads the documents later and must never see a version
 */
const queue = fn => runRequestContext({}, fn)

const changed = (db, type, id) => {
    if (type === 'GenericDataDefinition') {
        // other searchable fields or access rules: reindex all entries of the type
        queue(() => queueDefinition(db, id))
    } else if (isIndexedType(type)) {
        queue(() => queueReindex(db, type, id))
    }
}

Hook.on('typeCreated', ({type, result, db}) => {
    if (!getCurrentVersion() && isIndexedType(type) && result && result._id) {
        changed(db, type, result._id)
    }
})

Hook.on('typeUpdated', ({type, data, db}) => {
    if (!getCurrentVersion() && data && data._id) {
        changed(db, type, data._id)
    }
})

Hook.on('typeDeleted', ({type, ids, db}) => {
    if (!getCurrentVersion() && isIndexedType(type)) {
        queue(() => queueRemove(db, type, ids))
    }
})

Hook.on('dataVersionApplied', ({db, applied}) => {
    for (const {collection, _id, action} of applied) {
        if (action === 'delete') {
            if (isIndexedType(collection)) queue(() => queueRemove(db, collection, [_id]))
        } else {
            changed(db, collection, _id)
        }
    }
})
