import {filesToZip, zipToFiles} from '../../api/util/zipFiles.mjs'

describe('zip files', () => {

    it('zip contains all files unchanged', async () => {
        const files = [
            {path: 'pages/a/meta.json', content: '{"slug":"a"}'},
            {path: 'pages/ä/manual.md', content: 'Grüezi 😀\n'.repeat(1000)},
            {path: 'pages/a/empty.css', content: ''}
        ]
        const sorted = list => list.map(f => f.path + '|' + f.content).sort()

        expect(sorted(zipToFiles(await filesToZip(files)))).toEqual(sorted(files))
        expect(zipToFiles(await filesToZip(files, {rootFolder: 'root'})).every(f => f.path.startsWith('root/pages/'))).toBe(true)
    })

    it('other work is done while a big zip is built', async () => {
        const files = Array.from({length: 3000}, (_, i) => ({path: `pages/${i}/script.js`, content: `const x${i} = ${i}\n`.repeat(200)}))
        let finished = false, turns = 0
        const count = () => {
            if (!finished) {
                turns++
                setImmediate(count)
            }
        }
        setImmediate(count)
        await filesToZip(files)
        finished = true

        // at least one turn of the event loop per file
        expect(turns).toBeGreaterThan(files.length / 2)
    })
})
