import {
    normalizeRedirects, normalizeRegexRedirects, normalizeSitemap, normalizeSitemapSources, normalizeLlms, prepareHostruleValues, HOSTRULE_FILE_KEYS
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

    it('validates the data sources of the sitemap', async () => {
        const source = {
            page: 'produktfinder/detail/', includePage: false, keyValueGlobal: 'LixsShopData-de', items: 'products',
            join: {model: 'models'}, unique: 'model', where: {searchable: true, isNetto: false}, url: '-/{model.name}/?p={nr}'
        }
        expect(normalizeSitemapSources([source])).toEqual([{...source, page: '/produktfinder/detail'}])
        expect(normalizeSitemapSources([{page: '/tools', cmsPageKeyword: 'tool-', url: '-/{key}', lastmod: 'modifiedAt'}])).toHaveLength(1)
        expect(normalizeSitemapSources([{...source, page: '/'}])[0].page).toBe('/')
        expect(normalizeSitemapSources([])).toBe(null)
        expect(normalizeSitemapSources('[{')).toBe(false)
        expect(normalizeSitemapSources([{...source, genericData: 'X'}])).toBe(false) // two sources
        expect(normalizeSitemapSources([{page: '/a', url: '-/{x}'}])).toBe(false) // no source
        expect(normalizeSitemapSources([{...source, uniqe: 'model'}])).toBe(false) // typo
        expect(normalizeSitemapSources([{...source, constructor: 'x'}])).toBe(false)
        expect(normalizeSitemapSources([{...source, where: {a: {$ne: 1}}}])).toBe(false)
        expect(normalizeSitemapSources([{...source, url: '-/"><x>'}])).toBe(false)
    })

    it('lets only admins change the data sources of the sitemap', async () => {
        const sitemapSources = [{page: '/tools', cmsPageKeyword: 'tool-', url: '-/{key}'}]
        expect((await prepareHostruleValues({sitemapSources}, {isAdmin: false})).values).toEqual({})
        expect((await prepareHostruleValues({sitemapSources: null}, {isAdmin: false})).values).toEqual({})
        expect((await prepareHostruleValues({sitemapSources}, {isAdmin: true})).values).toEqual({sitemapSources})
        expect((await prepareHostruleValues({sitemapSources: 'x'}, {isAdmin: true})).error).toBeTruthy()
        expect(HOSTRULE_FILE_KEYS.indexOf('sitemapSources')).toBe(-1)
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
