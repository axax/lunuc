import {createZip, readZip, crc32} from '../../cli/lib/zip.mjs'
import {entryMatcher, entryDirsOf, entryLabel} from '../../cli/lib/files.mjs'

describe('cli', () => {

    it('zip round trip (deflate, store, utf8 names)', () => {
        const files = [
            {path: 'cmspages/home/style.css', content: '.a{color:red}'.repeat(50)},
            {path: 'cmspages/über/page.json', content: '{"slug":"über"}'},
            {path: 'cronjobs/x/script.js', content: Buffer.from([1, 2, 3])}
        ]
        const back = readZip(createZip(files))
        expect(back.map(f => f.path)).toEqual(files.map(f => f.path))
        expect(back[0].content.toString()).toBe(files[0].content)
        expect(back[2].content.equals(Buffer.from([1, 2, 3]))).toBe(true)
    })

    it('crc32 of a known value', () => {
        expect(crc32(Buffer.from('123456789'))).toBe(0xCBF43926)
    })

    it('rejects paths that leave the folder', () => {
        expect(() => readZip(createZip([{path: '../x', content: 'a'}]))).toThrow(/invalid path/)
    })

    it('matches entry folders by pattern', () => {
        const all = entryMatcher([])
        expect(all('cmspages/home')).toBe(true)
        const below = entryMatcher(['cmspages/gemeinde'])
        expect(below('cmspages/gemeinde')).toBe(true)
        expect(below('cmspages/gemeinde/kontakt')).toBe(true)
        expect(below('cmspages/gemeindehaus')).toBe(false)
        const star = entryMatcher(['cmspages/gemeinde/*'])
        expect(star('cmspages/gemeinde/kontakt')).toBe(true)
        expect(star('cmspages/gemeinde/kontakt/sub')).toBe(false)
        expect(entryMatcher(['cronjobs/**'])('cronjobs/a/b')).toBe(true)
    })

    it('finds entries and names them like the import result', () => {
        const files = {
            'cmspages/neu/page.json': Buffer.from('{"slug":"neue-seite"}'),
            'cmspages/neu/style.css': Buffer.from(''),
            'cronjobs/System__Foo/meta.json': Buffer.from('{}'),
            'cmspages/README.md': Buffer.from('')
        }
        expect([...entryDirsOf(Object.keys(files))].sort()).toEqual(['cmspages/neu', 'cronjobs/System__Foo'])
        expect(entryLabel(files, 'cmspages/neu')).toBe('cmspages/neue-seite')
        expect(entryLabel(files, 'cronjobs/System__Foo')).toBe('cronjobs/System__Foo')
    })
})
