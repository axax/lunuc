/*
 * Who may add and change entries of a GenericData type. People who have only signed up own the entries the forms have
 * saved for them: they must not approve their own event or mark their order as paid.
 */
import assert from 'node:assert'
import {ObjectId} from 'mongodb'
import {checkEntryAccess} from '../../extensions/genericdata/util/createAccess.mjs'
import {runPageMethod} from '../../api/util/pageMailLimit.mjs'

// every user and type is new: users, roles and definitions are cached by id
const setUp = (capabilities, access) => {
    const user = {_id: new ObjectId(), username: 'u', role: new ObjectId()}
    const type = {_id: new ObjectId(), name: 'Event', createdBy: new ObjectId(), structure: {fields: [], access}}
    const entry = {_id: new ObjectId(), definition: type._id, createdBy: user._id}
    const documents = {UserRole: {_id: user.role, name: 'role', capabilities}, User: user, GenericDataDefinition: type, GenericData: entry}
    const db = {
        collection: name => ({
            findOne: async ({_id} = {}) => name === 'User' && _id && String(_id) !== String(user._id) ? null : documents[name],
            find: () => ({toArray: async () => name === 'GenericDataDefinition' ? [type] : [], limit: () => ({toArray: async () => [type]})})
        })
    }
    const check = (operation, definition) => checkEntryAccess({
        db, operation, definition, _id: operation === 'create' ? undefined : String(entry._id),
        context: {id: String(user._id), username: 'u', lang: 'en', group: []}
    })
    return {user, type, check}
}
const signedUp = ['view_app']

describe('entries of a generic type', () => {
    it('signed up only: no direct changes, also not of the own entry', async () => {
        const {type, check} = setUp(signedUp)
        await assert.rejects(check('create', String(type._id)), /No permission to create/)
        await assert.rejects(check('update', String(type._id)), /No permission to update/)
        // without the type in the request
        await assert.rejects(check('update'), /No permission to update/)
        await assert.rejects(check('clone'), /No permission to clone/)
    })

    it('signed up only: what the type allows', async () => {
        const create = setUp(signedUp, {create: {type: 'role', role: 'view_app'}})
        await create.check('create', String(create.type._id))
        await assert.rejects(create.check('update'), /No permission/)

        const update = setUp(signedUp, {update: {type: 'role', role: 'view_app'}})
        await update.check('update')
        await assert.rejects(update.check('create', String(update.type._id)), /No permission/)

        const users = []
        const explicit = setUp(signedUp, {update: {type: 'role', role: 'manage_types', users}})
        await assert.rejects(explicit.check('update'), /No permission/)
        users.push(String(explicit.user._id))
        await explicit.check('update')
    })

    it('the method of a page decides itself', async () => {
        const {type, check} = setUp(signedUp)
        await runPageMethod({req: {}, args: {}}, () => check('create', String(type._id)))
        await runPageMethod({req: {}, args: {}}, () => check('update'))
    })

    it('people who work on the content change entries as before', async () => {
        for (const capability of ['manage_same_group', 'access_admin_page', 'view_cms_editor', 'manage_other_users']) {
            const {type, check} = setUp(['view_app', capability])
            await check('update')
            await check('update', String(type._id))
            await check('clone')
        }
    })
})
