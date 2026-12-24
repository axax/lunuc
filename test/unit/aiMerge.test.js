import {suggestMerge, textParts, joinParts} from '../../client/util/aiMerge.mjs'
import {mergeParts} from '../../client/util/lineDiff.mjs'

const code = fn => fn.then(() => null, e => e.code)

describe('aiMerge', () => {
    const base = 'a\nb\nc\nd\ne', live = 'a\nLIVE\nc\nd\nE', version = 'A\nSTAGING\nc\nd\ne'

    it('splits into merged parts and conflicts', () => {
        expect(mergeParts('a\nb\nc\nd', 'a\nX\nc\nD', 'a\nY\nc\nd')).toEqual([
            {lines: ['a']}, {conflict: true, start: 1, base: ['b'], a: ['X'], b: ['Y']}, {lines: ['c']}, {lines: ['D']}])
        expect(mergeParts(null, 'a\nX\nc', 'a\nY\nc')).toEqual([
            {lines: ['a']}, {conflict: true, start: 0, base: null, a: ['X'], b: ['Y']}, {lines: ['c']}])
    })

    it('the AI only decides the conflict, the rest is merged', async () => {
        let prompt
        const r = await suggestMerge({base, live, version, name: 'script', ask: async p => {
            prompt = p
            return '<<<RESULT 1>>>\n```js\nA\n  BOTH\n```\n<<<END 1>>>\n<<<NOTE>>> beides behalten'
        }})
        expect(r).toEqual({text: 'A\n  BOTH\nc\nd\nE', note: 'beides behalten', places: 1})
        expect(prompt.includes('--- LIVE\na\nLIVE\n')).toBe(true)
    })

    it('does not ask without a conflict', async () => {
        const r = await suggestMerge({base, live: 'a\nb\nc\nd\nE', version: 'A\nb\nc\nd\ne', name: 'script', ask: () => {
            throw new Error('asked')
        }})
        expect(r).toEqual({text: 'A\nb\nc\nd\nE', note: '', places: 0})
    })

    it('an empty block removes the lines', async () => {
        const r = await suggestMerge({base: 'a\nb\nc', live: 'a\nX\nc', version: 'a\nY\nc', name: 's', ask: async () => '<<<RESULT 1>>>\n<<<END 1>>>'})
        expect(r.text).toBe('a\nc')
    })

    it('keeps json valid and in one line', async () => {
        const json = c => JSON.stringify({t: 'div', c})
        const args = {base: json('x'), live: json('y'), version: json('z'), name: 'template'}
        const r = await suggestMerge({...args, ask: async () => '<<<RESULT 1>>>\n  "c": "yz"\n<<<END 1>>>'})
        expect(r.text).toBe(json('yz'))
        expect(await code(suggestMerge({...args, ask: async () => '<<<RESULT 1>>>\n  "c": \n<<<END 1>>>'}))).toBe('invalidJson')
    })

    it('asks in several prompts when there are many conflicts', async () => {
        const text = c => Array.from({length: 40}, (_, i) => `same ${i}\n${c.repeat(500)} ${i}`).join('\n')
        let asked = 0
        const r = await suggestMerge({base: null, live: text('l'), version: text('v'), name: 's', ask: async prompt => {
            asked++
            return [...prompt.matchAll(/=== CONFLICT (\d+) ===/g)].map(m => `<<<RESULT ${m[1]}>>>\nR${m[1]}\n<<<END ${m[1]}>>>`).join('\n') + '\n<<<NOTE>>> ok'
        }})
        expect(asked > 1 && asked <= 10).toBe(true)
        expect(r.text).toBe(Array.from({length: 40}, (_, i) => `same ${i}\nR${i + 1}`).join('\n'))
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

    it('refuses an incomplete answer and too large conflicts', async () => {
        const args = {base: 'a', live: 'b', version: 'c', name: 's'}
        expect(await code(suggestMerge({...args, ask: async () => '<<<RESULT 1>>>\nb'}))).toBe('incomplete')
        expect(await code(suggestMerge({...args, live: 'b'.repeat(70000), ask: async () => ''}))).toBe('tooLarge')
    })
})
