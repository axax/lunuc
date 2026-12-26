import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import {isContentStaff} from '../../../api/util/access.mjs'
import {createMatchForCurrentUser} from '../../../api/util/dbquery.mjs'
import {isPageMethod} from '../../../api/util/pageMailLimit.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {getGenericTypeDefinitionWithStructure} from './index.mjs'

// a definition can be given as id, {_id} or {name} (see typeBeforeCreate in server.mjs)
const loadDefinitions = async (db, definition) => {
    const id = definition._id || (definition.constructor !== Object && definition)
    return (await Promise.all([
        id && ObjectId.isValid(String(id)) && getGenericTypeDefinitionWithStructure(db, {id: String(id)}),
        definition.name && getGenericTypeDefinitionWithStructure(db, {name: String(definition.name)})
    ])).filter(Boolean)
}

/*
 The lists on the pages (news, events ...) show all entries of a GenericData type, no matter who created them. So
 without manage_other_users a user can only add entries to a type (or move them there) if
 - structure.access.create of the type allows it, e.g. {"type": "role", "role": "access_admin_page"}, or
 - the type belongs to him, to a junior or to a user of one of his groups, or
 - he may already change an entry of the type
 People who have only signed up own what the forms have saved for them and could approve their event or mark their order
 as paid: they need structure.access.create to add entries and structure.access.update to change their own.
 Methods of a page (serverScript, e.g. a form) decide themselves what they save.
 */
export const checkEntryAccess = async ({db, context, definition, _id, operation}) => {
    if (isPageMethod() || await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        return
    }
    const entries = db.collection('GenericData')
    const isAllowed = async access =>
        !!access && (access.users?.includes(context.id) || await Util.userHasCapability(db, context, access))

    if (!await isContentStaff(db, context)) {
        // the type the entry has now and the new one
        const entry = _id && await entries.findOne({_id: new ObjectId(String(_id))}, {projection: {definition: 1}})
        const types = (await Promise.all([entry?.definition, definition].filter(Boolean).map(d => loadDefinitions(db, d)))).flat()
        const allowed = await Promise.all(types.map(({structure}) =>
            isAllowed(structure?.access?.[operation === 'update' ? 'update' : 'create'])))
        if (allowed.length === 0 || allowed.includes(false)) {
            throw new Error(`No permission to ${operation} entries of the type "${types[0]?.name || ''}"`)
        }
        return
    }
    if (!definition) {
        return
    }
    const groups = (context.group || []).map(String)
    const userIds = (await Util.userAndJuniorIds(db, context.id)).map(String)

    for (const {_id: definitionId, name, createdBy, structure} of await loadDefinitions(db, definition)) {
        if (await isAllowed(structure?.access?.create)) {
            continue
        }
        if (createdBy && (userIds.includes(String(createdBy)) ||
            (await Util.userById(db, createdBy))?.group?.some(group => groups.includes(String(group))))) {
            continue
        }
        if (operation === 'update' && await entries.findOne({_id: new ObjectId(String(_id)), definition: definitionId}, {projection: {_id: 1}})) {
            // the type doesn't change
            continue
        }
        const access = await createMatchForCurrentUser({typeName: 'GenericData', db, context, operation: 'update'})
        if (access && await entries.findOne({$and: [{definition: definitionId}, access]}, {projection: {_id: 1}})) {
            continue
        }
        throw new Error(`No permission to create entries of the type "${name}"`)
    }
}
