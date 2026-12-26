/*
 * Redirect after login / logout: a link must not lead to another site or run a script.
 */
import {sameSiteUrl} from '../../client/util/sameSiteUrl.mjs'

describe('sameSiteUrl', () => {
    let original
    beforeAll(() => {
        original = Object.getOwnPropertyDescriptor(global, 'location')
        Object.defineProperty(global, 'location', {value: {origin: 'https://site.test'}, configurable: true, writable: true})
    })
    afterAll(() => {
        if (original) {
            Object.defineProperty(global, 'location', original)
        } else {
            delete global.location
        }
    })

    it('paths and urls of this site', () => {
        ['/', '/admin/types/Post?p=1#a', 'https://site.test/a'].forEach(url => expect(sameSiteUrl(url, '/x')).toBe(url))
        expect(sameSiteUrl(' /admin ', '/x')).toBe('/admin')
    })

    it('everything else: the fallback', () => {
        ['', undefined, 'admin', 'https://evil.test/', 'https://site.test.evil.test/', '//evil.test', '/\\evil.test', '/\t/evil.test', '\\\\evil.test',
            'javascript:alert(1)', ' java\nscript:alert(1)', 'data:text/html,x'].forEach(url => expect(sameSiteUrl(url, '/x')).toBe('/x'))
    })
})
