/*
 * Cache keys of lists with template expressions: the inserted text can come from the request. It must only lead to
 * the entry of the same list with the same values.
 */
import assert from 'node:assert'
import {templateSegment} from '../../extensions/cms/util/dataResolverCore.mjs'

const run = (raw, params = {}) => templateSegment(JSON.parse(JSON.stringify(raw)), {
    scope: {params, props: {}, page: {slug: 'x'}}, resolvedData: {}, context: {}, editmode: false, dynamic: false
})
const list = (key, other) => ({t: 'GenericData', f: 'data.a==1', ...other, cache: {key, expires: 1000}})
const keyOf = (raw, params) => run(raw, params).cache.key

describe('cache keys', () => {

    it('a fixed key is not changed', () => {
        assert.strictEqual(keyOf(list('NewsHome')), 'NewsHome')
        assert.strictEqual(keyOf(list('NewsHome', {p: '${params.page || 1}'}), {page: '2'}), 'NewsHome')
    })

    it('a changing key starts as the page writes it, lists are removed from the cache by the start', () => {
        assert.ok(keyOf(list('News-${params.id}-${params.page || 1}'), {id: 'a'}).startsWith('News-a-1~'))
    })

    it('the same list with the same values has the same key', () => {
        const raw = list('News${params.page || 1}', {p: '${params.page || 1}'})
        assert.strictEqual(keyOf(raw, {page: '2'}), keyOf(raw, {page: '2', other: 'x'}))
        assert.strictEqual(keyOf(raw), keyOf(raw, {page: '1'}))
        assert.notStrictEqual(keyOf(raw), keyOf(raw, {page: '2'}))
    })

    it('a value does not lead to the key of another list', () => {
        const single = list('News${params.id}', {f: '_id==${params.id}'}), paged = list('News${params.page}', {p: '${params.page}'})
        assert.notStrictEqual(keyOf(single, {id: 'Home'}), keyOf(list('NewsHome')))
        assert.notStrictEqual(keyOf(single, {id: '1'}), keyOf(paged, {page: '1'}))
        // not even with the complete key of the other list
        const key = keyOf(paged, {page: '1'})
        assert.notStrictEqual(keyOf(single, {id: key.substring('News'.length)}), key)
    })

    it('a quoted value can not replace the key by the one of another list', () => {
        const raw = list('Job${params.s}')
        assert.notStrictEqual(keyOf(raw, {s: 'x","key":"NewsHome'}), 'NewsHome')
        assert.notStrictEqual(keyOf(raw, {s: 'x","key":"NewsHome'}), keyOf(raw, {s: 'x'}))
    })

    it('values next to each other are not mixed up', () => {
        const raw = list("Job${params.place || ''}${params.s || ''}${params.page || 1}")
        const keys = [{place: 'Bern'}, {s: 'Bern'}, {page: '11'}, {s: '1'}, {place: '1'}, {place: ',1'}, {s: ',1'}].map(params => keyOf(raw, params))
        assert.strictEqual(new Set(keys).size, keys.length)
    })

    it('an empty key stays empty, the list gets its key from the query', () => {
        const raw = list("${params.all ? 'NewsAll' : ''}")
        assert.strictEqual(keyOf(raw), '')
        assert.ok(keyOf(raw, {all: '1'}).startsWith('NewsAll~'))
    })

    it('a key that is one typed value is marked as well', () => {
        const raw = list('${= params.id}')
        assert.ok(keyOf(raw, {id: 'NewsHome'}).startsWith('NewsHome~'))
        assert.strictEqual(keyOf(raw), null)
    })

    it('the other cache options are not changed', () => {
        const raw = {t: 'GenericData', cache: {key: 'News${params.id}', policy: "${params.id ? 'cache-only' : ''}", expires: '###${1000 * 60}###'}}
        const {key, ...other} = run(raw, {id: '1'}).cache
        assert.deepStrictEqual(other, {policy: 'cache-only', expires: 60000})
        assert.strictEqual(run({t: 'GenericData', f: '${params.f}', cache: 60000}, {f: 'a'}).cache, 60000)
        assert.strictEqual(run({t: 'GenericData', f: '${params.f}', cache: null}, {f: 'a'}).cache, null)
        assert.strictEqual('cache' in run({t: 'GenericData', f: '${params.f}'}, {f: 'a'}), false)
    })
})
