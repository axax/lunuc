import {diffLines, diffHunks, mergeParts, textParts, joinParts} from '../../client/util/lineDiff.mjs'

const sides = ops => ({
    a: ops.filter(o => o.type !== 'add').map(o => o.text).join('\n'),
    b: ops.filter(o => o.type !== 'del').map(o => o.text).join('\n')
})

describe('lineDiff', () => {

    it('rebuilds both texts from the operations', () => {
        const letters = 'abcde'
        for (let t = 0; t < 500; t++) {
            const A = Array.from({length: t % 23}, (_, i) => letters[(i * 7 + t) % 5]).join('\n')
            const B = Array.from({length: (t * 3) % 19}, (_, i) => letters[(i * 3 + t) % 5]).join('\n')
            const {a, b} = sides(diffLines(A, B))
            expect(a).toBe(A)
            expect(b).toBe(B)
        }
    })

    it('marks only the changed lines', () => {
        const ops = diffLines('1\n2\n3', '1\nX\n3')
        expect(ops.filter(o => o.type !== 'same')).toEqual([{type: 'del', text: '2'}, {type: 'add', text: 'X'}])
        expect(diffLines(null, 'a')).toEqual([{type: 'add', text: 'a'}])
    })

    it('collapses equal lines around the changes', () => {
        const a = Array.from({length: 20}, (_, i) => 'line ' + i).join('\n')
        const b = a.replace('line 10', 'changed')
        const hunks = diffHunks(diffLines(a, b), 2)
        expect(hunks[0]).toEqual({type: 'skip', count: 8})
        expect(hunks.filter(h => h.type === 'del' || h.type === 'add').length).toBe(2)
        expect(hunks[hunks.length - 1]).toEqual({type: 'skip', count: 7})
    })

    it('is fast for a small change in a long text', () => {
        const lines = Array.from({length: 20000}, (_, i) => 'line ' + i)
        const changed = [...lines]
        changed[12000] = 'x'
        const start = Date.now()
        expect(diffLines(lines.join('\n'), changed.join('\n')).filter(o => o.type !== 'same').length).toBe(2)
        expect(Date.now() - start).toBeLessThan(500)
    })

    it('splits into merged parts and conflicts', () => {
        expect(mergeParts('a\nb\nc\nd', 'a\nX\nc\nD', 'a\nY\nc\nd')).toEqual([
            {lines: ['a']}, {conflict: true, start: 1, base: ['b'], a: ['X'], b: ['Y']}, {lines: ['c']}, {lines: ['D']}])
        expect(mergeParts(null, 'a\nX\nc', 'a\nY\nc')).toEqual([
            {lines: ['a']}, {conflict: true, start: 0, base: null, a: ['X'], b: ['Y']}, {lines: ['c']}])
    })

    it('takes single places from live', () => {
        const version2 = 'A\nb\nc\nd', {json, parts} = textParts({base: null, live: 'a\nb\nc\nLIVE\nd', version: version2})
        const take = sides => {
            let n = 0
            return joinParts(parts.map(p => p.conflict ? (sides[n++] === 'live' ? p.a : p.b) : p.lines), json, version2)
        }
        expect(take(['version', 'version'])).toBe(version2)
        expect(take(['version', 'live'])).toBe('A\nb\nc\nLIVE\nd')
        expect(take(['live', 'live'])).toBe('a\nb\nc\nLIVE\nd')
        expect(joinParts([['{'], ['"a":']], true, '{}')).toBe(null)
    })
})
