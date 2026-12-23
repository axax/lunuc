/*
 * "Send again" of a tracked mail: entries can be edited, so only the file paths / urls the mail was
 * really sent with may be read again.
 */
import {Binary} from 'mongodb'
import {attachmentsForResend, getTrustedSources} from '../../extensions/mailtracking/attachments.mjs'

const names = list => list.map(a => a.filename)

describe('attachments of a mail that is sent again', () => {

    it('keeps paths and urls the mail was sent with', () => {
        const attachments = [{filename: 'a', path: '/uploads/a'}, {filename: 'b', path: null, href: 'https://x.test/b'}, {filename: 'c', content: 'c'}]
        const trustedSources = getTrustedSources(attachments)
        expect(trustedSources).toEqual(['/uploads/a', 'https://x.test/b'])
        expect(names(attachmentsForResend({attachments, trustedSources}).attachments)).toEqual(['a', 'b', 'c'])
    })

    it('drops paths and urls that were added later or have no list', () => {
        const attachments = [
            {filename: 'path', path: '/etc/passwd'}, {filename: 'href', href: 'http://127.0.0.1/'},
            {filename: 'both', path: '/uploads/a', href: 'http://127.0.0.1/'},
            {filename: 'content', path: '/uploads/a', content: {path: '/etc/passwd'}}, {filename: 'raw', raw: {path: '/etc/passwd'}},
            {filename: 'ok', content: 'ok'}
        ]
        for (const trustedSources of [undefined, ['/uploads/a']]) {
            const result = attachmentsForResend({attachments, trustedSources})
            expect(names(result.attachments)).toEqual(['ok'])
            expect(result.missing.length).toBe(5)
        }
    })

    it('restores binary content and reports missing content', () => {
        const result = attachmentsForResend({attachments: [
            {filename: 'a.txt', content: new Binary(Buffer.from('AGB'))},
            {filename: 'big', contentOmitted: true}, {filename: 'old', content: '@FILE:1'}
        ]})
        expect(Buffer.isBuffer(result.attachments[0].content)).toBe(true)
        expect(result.attachments[0].content.toString()).toBe('AGB')
        expect(names(result.missing)).toEqual(['big', 'old'])
    })

    it('stores no list without paths, handles missing attachments', () => {
        expect(getTrustedSources([{content: 'x'}, {path: 'data:text/plain,x'}])).toBeUndefined()
        expect(getTrustedSources(undefined)).toBeUndefined()
        expect(attachmentsForResend({})).toEqual({attachments: [], missing: []})
    })
})
