import {splitDiff, compactDiff} from '../../api/util/vcs/compactDiff.mjs'

const file = (name, lines, extra = '') => `diff --git a/${name} b/${name}\n${extra}index 1234567..89abcde 100644\n--- a/${name}\n+++ b/${name}\n@@ -1,2 +1,2 @@\n` +
    lines.map(l => l + '\n').join('')

describe('compactDiff', () => {

    it('splits by file, not by changed lines that look like a header', () => {
        const text = file('a.js', ['+diff --git a/x b/x', ' diff ']) + file('b.js', ['-b'])
        expect(splitDiff(text).length).toBe(2)
        expect(splitDiff(text).join('')).toBe(text)
        expect(splitDiff('')).toEqual([])
    })

    it('only names a deleted file', () => {
        const text = compactDiff([file('old.js', ['-secret code'], 'deleted file mode 100644\n')], 1000)
        expect(text).toBe('diff --git a/old.js b/old.js\n(file deleted)')
    })

    it('keeps small files complete and shortens the big one', () => {
        const big = file('big.js', Array.from({length: 1000}, (_, i) => '+line ' + i))
        const text = compactDiff([big, file('small.js', ['+small change'])], 2000)
        expect(text.length).toBeLessThan(2100)
        expect(text).toContain('+small change')
        expect(text).toContain('+line 50')
        expect(text).toContain('... (shortened)')
        expect(text).not.toContain('index 1234567')
    })

    it('every file is named, even if there is no space left', () => {
        const text = compactDiff(Array.from({length: 120}, (_, i) => file(`f${i}.js`, ['+x'])), 100)
        expect(text).toContain('b/f0.js')
        expect(text).toContain('b/f99.js')
        expect(text).toContain('... and 20 more files')
    })
})
