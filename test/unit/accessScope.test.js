import {parse} from 'graphql'
import {
    isScopedContext, getLunucScopes, scopeAllowsCapability, checkScopedOperation, isScopedRequestAllowed
} from '../../api/util/accessScope.mjs'

const files = {id: 'u1', accessScope: ['lunuc:files']}

describe('accessScope', () => {

    it('leaves existing logins unlimited', () => {
        // normal login, OAuth client with own scopes (e.g. group:read), OIDC scopes
        expect(isScopedContext({id: 'u1'})).toBe(false)
        expect(isScopedContext({id: 'u1', accessScope: []})).toBe(false)
        expect(isScopedContext({id: 'u1', accessScope: ['group:read', 'group:write', 'group:delete']})).toBe(false)
        expect(isScopedContext({id: 'u1', accessScope: ['openid', 'profile']})).toBe(false)
        expect(isScopedContext(null)).toBe(false)
        expect(scopeAllowsCapability({id: 'u1', accessScope: ['group:read']}, 'run_command')).toBe(true)
        expect(checkScopedOperation({id: 'u1', accessScope: ['group:read']}, parse('mutation{setKeyValue(key:"a",value:"b"){key}}'))).toBe(null)
    })

    it('limits logins with a lunuc: scope', () => {
        expect(isScopedContext(files)).toBe(true)
        expect(getLunucScopes({accessScope: ['group:read', 'lunuc:files']})).toEqual(['lunuc:files'])
        expect(scopeAllowsCapability(files, 'run_command')).toBe(false)
        expect(scopeAllowsCapability(files, 'manage_user_role')).toBe(false)
        expect(scopeAllowsCapability(files, 'export_import_data')).toBe(true)
        expect(scopeAllowsCapability(files, 'cms_page_files')).toBe(true)
    })

    it('allows only the operations of the scope', () => {
        expect(checkScopedOperation(files, parse('query{exportAllTypeFiles(aiGuide:true){name data}}'))).toBe(null)
        expect(checkScopedOperation(files, parse('mutation x($d:String!){importAllTypeFiles(data:$d,dryRun:true){created conflicts}}'))).toBe(null)
        expect(checkScopedOperation(files, parse('query{__typename me{username} cliInfo{protocol version}}'))).toBe(null)
        expect(checkScopedOperation(files, parse('mutation{setKeyValue(key:"a",value:"b"){key}}'))).toMatch(/setKeyValue/)
        expect(checkScopedOperation(files, parse('mutation{updateMe(password:"x"){username}}'))).toMatch(/updateMe/)
    })

    it('can not be tricked with aliases, fragments or several operations', () => {
        expect(checkScopedOperation(files, parse('query{me:keyValues{total}}'))).toMatch(/keyValues/)
        expect(checkScopedOperation(files, parse('query{...F} fragment F on Query{keyValues{total}}'))).toMatch(/keyValues/)
        expect(checkScopedOperation(files, parse('query{... on Query{keyValues{total}}}'))).toMatch(/keyValues/)
        expect(checkScopedOperation(files, parse('query a{me{username}} mutation b{setKeyValue(key:"a",value:"b"){key}}'))).toMatch(/setKeyValue/)
        expect(checkScopedOperation(files, parse('subscription{subscribeKeyValueGlobal{keys}}'))).toMatch(/subscriptions/)
    })

    it('an unknown lunuc: scope allows nothing', () => {
        expect(checkScopedOperation({id: 'u1', accessScope: ['lunuc:unknown']}, parse('query{me{username}}'))).toMatch(/me/)
    })

    it('limited logins only work for POST /graphql', () => {
        expect(isScopedRequestAllowed({method: 'POST', path: '/graphql'})).toBe(true)
        expect(isScopedRequestAllowed({method: 'GET', path: '/graphql'})).toBe(false)
        expect(isScopedRequestAllowed({method: 'POST', path: '/graphql/upload'})).toBe(false)
        expect(isScopedRequestAllowed({method: 'POST', path: '/graphql/login'})).toBe(false)
    })
})
