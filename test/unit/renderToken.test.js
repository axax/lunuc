import {ObjectId} from 'mongodb'
import {auth} from '../../api/auth.mjs'
import {contextByRequest} from '../../api/util/sessionContext.mjs'
import {isScopedContext} from '../../api/util/accessScope.mjs'
import {AUTH_SCHEME, USE_COOKIES, AUTH_HEADER} from '../../api/constants/index.mjs'

const role = {_id: new ObjectId(), name: 'administrator', capabilities: []}
const user = {_id: new ObjectId(), username: 'tester', role: role._id}
const db = {collection: name => ({findOne: async () => ({...(name === 'User' ? user : role)})})}

const contextOf = token => {
    const cookies = [], value = `${AUTH_SCHEME} ${token}`
    const headers = USE_COOKIES ? {cookie: 'session=s; auth=' + encodeURIComponent(value)} : {[AUTH_HEADER]: value}
    const res = {cookie: name => cookies.push(name), header() {}, setHeader() {}, set() {}}
    return {context: contextByRequest({headers, connection: {}, socket: {}}, res), cookies}
}

describe('auth.signRenderToken', () => {
    it('is a short login of the user limited to the scope lunuc:render', async () => {
        const {context} = contextOf(await auth.signRenderToken(db, user._id.toString()))
        expect(context.id).toBe(user._id.toString())
        expect(context.accessScope).toEqual(['lunuc:render'])
        expect(isScopedContext(context)).toBe(true)
        expect(context.exp - context.iat).toBe(300)
    })

    it('is not renewed, a normal login is', async () => {
        // both are in the second half of the normal lifetime
        expect(contextOf(await auth.signRenderToken(db, user._id.toString())).cookies).not.toContain('auth')
        if (USE_COOKIES) {
            const {token} = await auth.signPayload(db, user._id.toString(), {}, {expiresIn: '5m'})
            expect(contextOf(token).cookies).toContain('auth')
        }
    })
})
