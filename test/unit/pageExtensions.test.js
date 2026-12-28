import {planPageExtensionsMigration} from '../../extensions/cms/util/migratePageExtensions.mjs'

describe('migration of PageExtensions-<slug> into the page', () => {
    const plan = (entries, pages) => planPageExtensionsMigration(entries, pages, 1)

    it('moves the value into the page and keeps the old entry under another key', () => {
        const {pageUpdates, keyUpdates, skipped} = plan(
            [{_id: 'k1', key: 'PageExtensions-system/notes', value: '{"pwa":{"name":"Notes"}}'},
                {_id: 'k2', key: 'PageExtensions-', value: {seo: {a: 1}}}],
            [{_id: 'p1', slug: 'system/notes'}, {_id: 'p2', slug: ''}])
        expect(pageUpdates.map(u => u.updateOne)).toEqual([
            {filter: {_id: 'p1'}, update: {$set: {pageExtensions: {pwa: {name: 'Notes'}}, modifiedAt: 1}}},
            {filter: {_id: 'p2'}, update: {$set: {pageExtensions: {seo: {a: 1}}, modifiedAt: 1}}}])
        expect(keyUpdates.map(u => u.updateOne.update.$set.key)).toEqual(
            ['Migrated-PageExtensions-system/notes', 'Migrated-PageExtensions-'])
        expect(skipped).toEqual([])
    })

    it('never overwrites extensions a page already has', () => {
        const {pageUpdates, keyUpdates} = plan(
            [{_id: 'k1', key: 'PageExtensions-a', value: '{"pwa":{"name":"old"}}'}],
            [{_id: 'p1', slug: 'a', pageExtensions: {pwa: {name: 'new'}}}])
        expect(pageUpdates).toEqual([])
        expect(keyUpdates.length).toBe(1)
    })

    it('leaves entries without page or without valid json alone', () => {
        const {pageUpdates, keyUpdates, skipped} = plan(
            [{_id: 'k1', key: 'PageExtensions-gone', value: '{}'}, {_id: 'k2', key: 'PageExtensions-a', value: '{'}],
            [{_id: 'p1', slug: 'a'}])
        expect([pageUpdates, keyUpdates]).toEqual([[], []])
        expect(skipped).toEqual(['PageExtensions-gone', 'PageExtensions-a'])
    })
})
