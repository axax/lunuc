import {diffLines, diffHunks} from '../../client/util/lineDiff.mjs'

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
})
