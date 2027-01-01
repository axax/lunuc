/*
 * The same person can have an account on several domains: sign up, login and "already taken"
 * have to look at the same accounts. Usernames stay unique over all domains.
 */
import assert from 'node:assert'
import {ObjectId} from 'mongodb'
import Cache from '../../util/cache.mjs'
import {createUser, userResolver} from '../../api/resolver/user.mjs'
import {findUserForLogin} from '../../api/auth.mjs'

const EMAIL = 'info@example.com'
const PASSWORD = 'Test1234!'

const same = (value, expected) => {
    if (expected && expected.$in) return expected.$in.some(v => same(value, v))
    if (expected && expected.$ne) return !same(value, expected.$ne)
    if (expected && expected.$regex) return new RegExp(expected.$regex, expected.$options).test(value)
    // mongodb: null also matches a missing field
    return expected === null ? value === null || value === undefined : String(value) === String(expected)
}
const matches = (doc, query) => Object.keys(query).every(key =>
    key === '$or' ? query.$or.some(q => matches(doc, q)) : same(doc[key], query[key]))

const createDb = users => ({
    collection: name => ({
        findOne: async query => name === 'User' ? users.find(u => matches(u, query)) || null :
            name === 'UserRole' ? {_id: new ObjectId(), name: 'subscriber', capabilities: []} : null,
        insertOne: async doc => {
            // the unique indexes of api/index/indexes.mjs
            if (users.some(u => u.username === doc.username || (u.email === doc.email && u.domain === doc.domain))) {
                throw new Error('E11000 duplicate key')
            }
            const insertedId = new ObjectId()
            users.push({...doc, _id: insertedId})
            return {insertedId}
        },
        updateOne: async (query, update) => {
            Object.assign(users.find(u => matches(u, query)), update.$set)
            return {}
        },
        findOneAndUpdate: async (query, update) => {
            const user = users.find(u => matches(u, query))
            Object.assign(user, update.$set)
            return {ok: 1, value: user}
        }
    })
})
const user = (username, domain, props) => ({_id: new ObjectId(), username, email: EMAIL, domain, ...props})
const signUp = (users, props, opts) =>
    createUser({db: createDb(users), context: {lang: 'en'}, username: EMAIL, email: EMAIL, password: PASSWORD, ...props}, opts)
const isTaken = e => !!(e.state && e.state.usernameError)

describe('users of several domains', () => {

    beforeEach(() => Cache.clearAll())

    it('sign up without domain ignores accounts of other domains', async () => {
        const users = [user('a', 'one'), user('b', 'two')]
        await signUp(users)
        assert.strictEqual(users.length, 3)
        assert.strictEqual(users[2].username, EMAIL)
        assert.strictEqual(users[2].domain, undefined)
        assert.strictEqual((await findUserForLogin(createDb(users), {username: EMAIL}))._id, users[2]._id)
    })

    it('generates a username if the email is the username of another domain, the login works', async () => {
        for (const domain of [undefined, 'two']) {
            const users = [user(EMAIL, 'one')]
            await signUp(users, {domain})
            assert.match(users[1].username, /^info-[0-9a-f]{6}$/)
            assert.strictEqual((await findUserForLogin(createDb(users), {username: EMAIL, domain}))._id, users[1]._id)
        }
    })

    it('a chosen username of another domain is taken', async () => {
        const users = [user('admin', undefined, {email: 'admin@example.com'})]
        await assert.rejects(signUp(users, {username: 'admin', domain: 'one'}), isTaken)
        assert.strictEqual(users.length, 1)
    })

    it('the same email is taken within the domain and by an account for all domains', async () => {
        await assert.rejects(signUp([user('a', undefined)]), isTaken)
        await assert.rejects(signUp([user('a', null)]), isTaken)
        await assert.rejects(signUp([user('a', 'one')], {domain: 'one'}), isTaken)
        await assert.rejects(signUp([user('a', '$ALL')]), isTaken)
        await assert.rejects(signUp([user('a', '$ALL')], {domain: 'one'}), isTaken)
    })

    it('override replaces only an account of the own domain', async () => {
        const own = [user('a', 'one'), user('b', 'two')]
        await signUp(own, {domain: 'one'}, {override: true})
        assert.strictEqual(own.length, 2)
        assert.strictEqual(own[0].username, EMAIL)
        assert.strictEqual(own[1].username, 'b')

        await assert.rejects(signUp([user('a', '$ALL')], {domain: 'one'}, {override: true}), isTaken)
    })

    it('updateMe: email is checked within the domain, username over all domains', async () => {
        const users = [user('a', 'one'), user('b', undefined), user('c', undefined, {email: 'c@example.com'})]
        const updateMe = data => userResolver(createDb(users)).Mutation.updateMe(data,
            {context: {id: users[1]._id.toString(), username: 'b', role: 'subscriber', lang: 'en'}})

        await updateMe({username: 'b', email: EMAIL})
        await assert.rejects(updateMe({email: 'c@example.com'}), /already taken/)
        await assert.rejects(updateMe({username: 'a'}), /already taken/)
    })
})
