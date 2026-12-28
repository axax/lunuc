import {parsePageExtensions, stringifyPageExtensions, mergePageExtensions} from '../../extensions/cms/util/pageExtensions.mjs'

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

    it('a changed extension keeps the others', () => {
        expect(mergePageExtensions('{"seo":{"a":1},"pwa":{"name":"x"}}', '{"pwa":{}}')).toBe('{"seo":{"a":1},"pwa":{}}')
        expect(mergePageExtensions(null, '{"seo":{"a":1}}')).toBe('{"seo":{"a":1}}')
    })
})
