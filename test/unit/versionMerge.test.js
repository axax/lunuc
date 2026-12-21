import {mergeLines, mergeJson, mergeField, mergeDocuments} from '../../api/util/versionMerge.mjs'

const conflict = fn => {
    try {
        fn()
    } catch (e) {
        return true
    }
    return false
}

describe('versionMerge', () => {

    it('merges lines changed in different places', () => {
        expect(mergeLines('a\nb\nc\nd\ne', 'A\nb\nc\nd\ne', 'a\nb\nc\nd\nE')).toBe('A\nb\nc\nd\nE')
        expect(mergeLines('a\nb', 'top\na\nb', 'a\nb\nend')).toBe('top\na\nb\nend')
        expect(mergeLines('a\nb\nc', 'a\nX\nc', 'a\nX\nc')).toBe('a\nX\nc')
        expect(conflict(() => mergeLines('a\nb\nc', 'a\nX\nc', 'a\nY\nc'))).toBe(true)
    })

    it('merges json key by key', () => {
        expect(mergeJson({a: 1, b: {x: 1, y: 2}}, {a: 2, b: {x: 1, y: 2}}, {a: 1, b: {x: 1, y: 3}, c: 1}))
            .toEqual({a: 2, b: {x: 1, y: 3}, c: 1})
        expect(mergeJson({a: 1, b: 2}, {a: 1}, {a: 1, b: 2, c: 3})).toEqual({a: 1, c: 3})
        expect(conflict(() => mergeJson({a: 1}, {a: 2}, {a: 3}))).toBe(true)
    })

    it('merges a one line dataResolver like the one of a layout', () => {
        const base = JSON.stringify([{tr: {de: {a: 'A'}}}, {menus: {footer: [1, 2]}}])
        const live = JSON.stringify([{tr: {de: {a: 'A'}}}, {menus: {footer: [1, 2, 3]}}])
        const version = JSON.stringify([{tr: {de: {a: 'A2', c: 'C'}}}, {menus: {footer: [1, 2]}}])
        expect(JSON.parse(mergeField(base, live, version))).toEqual([{tr: {de: {a: 'A2', c: 'C'}}}, {menus: {footer: [1, 2, 3]}}])
        // stays one line like the version
        expect(mergeField(base, live, version).indexOf('\n')).toBe(-1)
    })

    it('merges documents field by field', () => {
        const result = mergeDocuments(
            {_id: 1, script: 'a\nb', style: 's', template: '{"t":"div"}', modifiedAt: 1},
            {_id: 1, script: 'a\nb', style: 's2', template: '{"t":"div","c":"x"}', modifiedAt: 5},
            {_id: 1, script: 'a\nB', style: 's', template: '{"t":"div","p":{}}', modifiedAt: 3})
        expect(result.fromLive).toEqual(['style'])
        expect(result.merged).toEqual(['template'])
        expect(result.conflicts).toEqual([])
        expect(result.doc.script).toBe('a\nB')
        expect(result.doc.style).toBe('s2')
        expect(JSON.parse(result.doc.template)).toEqual({t: 'div', p: {}, c: 'x'})
        expect(result.doc.modifiedAt).toBe(5)
    })

    it('reports fields it can not merge', () => {
        const result = mergeDocuments({script: 'a'}, {script: 'b'}, {script: 'c'})
        expect(result.conflicts).toEqual(['script'])
        expect(result.doc.script).toBe('c')
    })
})
