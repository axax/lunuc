import {parsePageExtensions, stringifyPageExtensions, mergePageExtensions, normalizePageExtensions} from '../../extensions/cms/util/pageExtensions.mjs'

describe('pageExtensions of a page', () => {
    it('reads the object and the json string', () => {
        expect(parsePageExtensions('{"seo":{"a":1}}')).toEqual({seo: {a: 1}})
        expect(parsePageExtensions({seo: {}})).toEqual({seo: {}})
        ;['{', '[]', '', null, undefined].forEach(v => expect(parsePageExtensions(v)).toBeUndefined())
    })

    it('is a json string for graphql, nothing stays nothing', () => {
        expect(stringifyPageExtensions({a: 1})).toBe('{"a":1}')
        expect(stringifyPageExtensions('{"a":1}')).toBe('{"a":1}')
        expect(stringifyPageExtensions(undefined)).toBeUndefined()
    })

    it('every write gets a plain object', () => {
        const write = pageExtensions => {
            const data = {slug: 'a', pageExtensions}
            normalizePageExtensions(data)
            return data
        }
        expect(write('{"pwa":{"name":"x"}}')).toEqual({slug: 'a', pageExtensions: {pwa: {name: 'x'}}})
        expect(write({pwa: null, seo: {a: 1}}).pageExtensions).toEqual({pwa: {}, seo: {a: 1}})
        ;[null, ''].forEach(v => expect('pageExtensions' in write(v)).toBe(false))
        ;['{', '[]', [], 5].forEach(v => expect(() => write(v)).toThrow())
    })

    it('a changed extension keeps the others', () => {
        expect(mergePageExtensions('{"seo":{"a":1},"pwa":{"name":"x"}}', '{"pwa":{}}')).toBe('{"seo":{"a":1},"pwa":{}}')
        expect(mergePageExtensions(null, '{"seo":{"a":1}}')).toBe('{"seo":{"a":1}}')
    })
})
