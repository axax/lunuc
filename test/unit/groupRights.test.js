/*
 * Rights through a group are for people who work on the content. A site can put everybody who signs up into the group
 * that owns its entries: with the rights of a subscriber they must not get the entries of the others.
 */
import assert from 'node:assert'
import {ObjectId} from 'mongodb'
import {createMatchForCurrentUser} from '../../api/util/dbquery.mjs'
import {groupRightsContext} from '../../api/util/access.mjs'

const group = String(new ObjectId())

// every user has an own role: roles and users are cached by id
const signIn = capabilities => {
    const user = {_id: new ObjectId(), username: 'u', role: new ObjectId()}
    const db = {
        collection: name => ({
            findOne: async () => name === 'UserRole' ? {_id: user.role, name: 'role', capabilities} : user,
            find: () => ({toArray: async () => []})
        })
    }
    return {db, id: String(user._id), context: {id: String(user._id), username: 'u', lang: 'en', group: [group]}}
}
const read = async ({db, context}, options) => JSON.stringify(await createMatchForCurrentUser({typeName: 'GenericData', db, context, ...options}))

describe('rights through a group', () => {
    it('signed up only: own entries', async () => {
        const user = signIn(['view_app'])
        const match = await read(user)
        assert.ok(match.includes(user.id))
        assert.ok(!match.includes(group))
        for (const operation of ['update', 'delete']) {
            assert.ok(!(await read(user, {operation})).includes(group))
        }
    })

    it('people who work on the content: own entries and those of the group', async () => {
        for (const capability of ['manage_same_group', 'access_admin_page', 'view_cms_editor']) {
            const user = signIn(['view_app', capability])
            const match = await read(user)
            assert.ok(match.includes(user.id), capability)
            assert.ok(match.includes(group), capability)
        }
    })

    it('private files stay open for all members (allGroupMembers)', async () => {
        assert.ok((await read(signIn(['view_app']), {allGroupMembers: true})).includes(group))
    })

    it('groupRightsContext does not change the context', async () => {
        const {db, context} = signIn(['view_app'])
        assert.deepStrictEqual((await groupRightsContext(db, context)).group, [])
        assert.deepStrictEqual(context.group, [group])
        const visitor = {lang: 'en'}
        assert.strictEqual(await groupRightsContext(db, visitor), visitor)
    })
})
