import {
    parseHostruleKeys, resolveAccessibleHostrules, allowsHostrule, findHostruleExact, hostruleForUser
} from '../../api/util/hostruleAccess.mjs'

describe('hostruleAccess', () => {

    it('parses user.hostrule as a list', () => {
        expect(parseHostruleKeys('lixs.ch, Proflight.ch,,lixs.ch ')).toEqual(['lixs.ch', 'proflight.ch'])
        expect(parseHostruleKeys(['a.ch', ' b.ch'])).toEqual(['a.ch', 'b.ch'])
        expect(parseHostruleKeys('general,a.ch')).toEqual(['a.ch'])
        expect(parseHostruleKeys(undefined)).toEqual([])
        expect(parseHostruleKeys('')).toEqual([])
    })

    it('gives administrators every hostrule', () => {
        const access = resolveAccessibleHostrules({isAdmin: true})
        expect(access.all).toBe(true)
        expect(allowsHostrule(access, 'lixs.ch')).toBe(true)
        expect(allowsHostrule(access, '')).toBe(false)
    })

    it('gives nothing without the capability', () => {
        const access = resolveAccessibleHostrules({isAdmin: false, hasCapability: false, userHostrule: 'lixs.ch'})
        expect(allowsHostrule(access, 'lixs.ch')).toBe(false)
    })

    it('compares exactly, not as part of the text', () => {
        const access = resolveAccessibleHostrules({isAdmin: false, hasCapability: true, userHostrule: 'shop.lixs.ch,www.beispiel.ch'})
        expect(allowsHostrule(access, 'shop.lixs.ch')).toBe(true)
        expect(allowsHostrule(access, ' SHOP.lixs.ch ')).toBe(true)
        // before: indexOf on the text gave rights on all of these
        expect(allowsHostrule(access, 'lixs.ch')).toBe(false)
        expect(allowsHostrule(access, 'beispiel.ch')).toBe(false)
        expect(allowsHostrule(access, 'ch')).toBe(false)
        expect(allowsHostrule(access, 'general')).toBe(false)
    })

    it('finds a hostrule without falling back to the parent domain', () => {
        const rules = {
            'lixs.ch': {paths: ['/srv'], redirects: {'/a': '/b'}, subDomains: {'preview.lixs.ch': {version: 'staging'}}},
            general: {redirects: {}}
        }
        expect(findHostruleExact('lixs.ch', rules).host).toBe('lixs.ch')
        const sub = findHostruleExact('preview.lixs.ch', rules)
        expect(sub.host).toBe('lixs.ch')
        expect(sub.hostrule._subDomain).toBe('preview.lixs.ch')
        expect(sub.hostrule.version).toBe('staging')
        // getBestMatchingHostRule would return the rule of lixs.ch here
        expect(findHostruleExact('shop.lixs.ch', rules)).toBe(null)
        expect(findHostruleExact('general', rules)).toBe(null)
    })

    it('shows users only the allowed fields', () => {
        const rule = {
            paths: ['/srv/media'], certDir: '/etc/letsencrypt', reverseProxy: {'/x': 'http://10.0.0.1'}, htmlHead: '<script>',
            _basedir: '/opt/lunuc/hostrules', subDomains: {'a.lixs.ch': {}}, slugContext: 'lixs',
            redirects: {'/agb': '/allgemeine-geschaeftsbedingungen'}, llms: {name: 'LIXS'}, metaTitle: 'LIXS', fileMapping: {'/favicon.ico': '/lixs/favicon.ico'}
        }
        const visible = hostruleForUser(rule)
        expect(Object.keys(visible).sort()).toEqual(['fileMapping', 'llms', 'metaTitle', 'redirects'])
        expect(hostruleForUser(null)).toEqual({})
    })
})
