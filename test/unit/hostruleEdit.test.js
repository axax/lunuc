import {
    normalizeRedirects, normalizeRegexRedirects, normalizeSitemap, normalizeLlms, prepareHostruleValues, HOSTRULE_FILE_KEYS
} from '../../api/util/hostruleEdit.mjs'

describe('hostruleEdit', () => {

    it('validates redirects', () => {
        expect(normalizeRedirects({'/agb': ' /allgemeine-geschaeftsbedingungen '})).toEqual({'/agb': '/allgemeine-geschaeftsbedingungen'})
        // an own empty list stays (it overrides the redirects of general.json)
        expect(normalizeRedirects({})).toEqual({})
        expect(normalizeRedirects(null)).toBe(null)
        expect(normalizeRedirects({'/a': 'x\r\nSet-Cookie: a=b'})).toBe(false)
        expect(normalizeRedirects({'/a b': '/c'})).toBe(false)
        expect(normalizeRedirects({'/a': 5})).toBe(false)
        expect(normalizeRedirects('/a')).toBe(false)
    })

    it('refuses regex redirects that would throw on every request', () => {
        expect(normalizeRegexRedirects({'/blog/(.*)': '/news/{1}'})).toEqual({'/blog/(.*)': '/news/{1}'})
        expect(normalizeRegexRedirects({'/alt/(.*)': {url: '/neu/{1}', statusCode: '302'}})).toEqual({'/alt/(.*)': {url: '/neu/{1}', statusCode: 302}})
        expect(normalizeRegexRedirects({'(/blog': '/x'})).toBe(false)
        expect(normalizeRegexRedirects({'/a': {url: '/b', statusCode: 200}})).toBe(false)
    })

    it('normalizes sitemap and llms like the admin page', () => {
        expect(normalizeSitemap({exclude: ['produktfinder/detail'], include: []})).toEqual({disabled: false, exclude: ['/produktfinder/detail'], include: []})
        expect(normalizeSitemap({exclude: []})).toBe(null)
        expect(normalizeLlms({name: 'LIXS', pages: [{path: 'kontakt'}]}).pages).toEqual([{path: '/kontakt', title: '/kontakt', description: ''}])
        expect(normalizeLlms({pages: [{path: '/a b'}]})).toBe(false)
    })

    it('lets users change only the editable fields, null removes a value', async () => {
        const {values} = await prepareHostruleValues({
            redirects: {'/a': '/b'}, metaTitle: '  LIXS ', metaAuto: false, languages: 'de, en, de',
            sitemap: null, htmlHead: '<script></script>', paths: ['/etc']
        }, {isAdmin: false})
        expect(values).toEqual({sitemap: null, redirects: {'/a': '/b'}, metaAuto: null, metaTitle: 'LIXS', languages: ['de', 'en']})
    })

    it('reports invalid values', async () => {
        expect((await prepareHostruleValues({languages: 'deutsch'}, {isAdmin: false})).error).toBeTruthy()
        expect((await prepareHostruleValues({sslCertProfile: 'x'}, {isAdmin: false})).error).toBeTruthy()
        expect((await prepareHostruleValues({stagingVersion: 'live'}, {isAdmin: true})).error).toBeTruthy()
    })

    it('exports only fields users may change', () => {
        ['paths', 'certDir', 'reverseProxy', 'htmlHead', 'slugContext', 'faviconTemplate', 'version'].forEach(key =>
            expect(HOSTRULE_FILE_KEYS.indexOf(key)).toBe(-1))
        expect(HOSTRULE_FILE_KEYS.indexOf('redirects')).toBeGreaterThan(-1)
        expect(HOSTRULE_FILE_KEYS.indexOf('llms')).toBeGreaterThan(-1)
    })
})
