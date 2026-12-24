import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import {spawn} from 'child_process'
import {createZip, readZip} from '../../cli/lib/zip.mjs'

const CLI = path.join(process.cwd(), 'cli/bin/lunuc.mjs')
const TOKEN = 'lunuc_pat_' + 'a'.repeat(43)
const STATE_FILE = 'cmspages/_export-state.json'

const folderOf = slug => 'cmspages/' + slug.replace(/ /g, '_')

/**
 * a lunuc server with pages {slug: style}. exports: the entries of every export request (null = everything),
 * version: of the cli on the server, older ones neither list their entries nor export single ones
 */
const startServer = () => new Promise(resolve => {
    const server = http.createServer((req, res) => {
        let data = ''
        req.on('data', chunk => data += chunk)
        req.on('end', () => {
            const {query, variables} = JSON.parse(data)
            const result = {me: {username: 'tester'}, cliInfo: {protocol: 1, version: server.version}}
            const slugs = Object.keys(server.pages)
            if (/importAllTypeFiles/.test(query)) {
                const names = []
                for (const {path: p, content} of readZip(Buffer.from(variables.data, 'base64'))) {
                    if (!p.endsWith('/style.css')) continue
                    const slug = server.slugOf[p.slice(0, -'/style.css'.length)] || Object.keys(server.pages).find(s => p === folderOf(s) + '/style.css')
                    names.push(`cmspages/${slug} (style)`)
                    if (!variables.dryRun) server.pages[slug] = content.toString()
                }
                result.importAllTypeFiles = {created: 0, updated: names.length, unchanged: 0, skipped: 0, conflicts: 0, names, errors: [], warnings: []}
            } else if (/exportAllTypeFilesEntries/.test(query)) {
                server.lists++
                result.exportAllTypeFilesEntries = slugs.map(slug => ({
                    path: folderOf(slug), hash: crypto.createHash('sha1').update(server.pages[slug]).digest('hex')
                }))
                if (server.deleteAfterList) delete server.pages[server.deleteAfterList]
            } else if (/exportAllTypeFiles/.test(query)) {
                const entries = variables.entries || null
                server.exports.push(entries)
                const exported = slugs.filter(slug => !entries || entries.includes(folderOf(slug)) || entries.includes('cmspages/' + slug))
                const files = exported.flatMap(slug => [
                    {path: folderOf(slug) + '/page.json', content: JSON.stringify({_id: 'id-' + slug, slug})},
                    {path: folderOf(slug) + '/style.css', content: server.pages[slug]}
                ])
                const items = Object.fromEntries(exported.map(slug => ['id-' + slug, {fields: {style: server.pages[slug]}}]))
                result.exportAllTypeFiles = {name: 'x', count: exported.length, data: createZip([
                    {path: 'README.md', content: '# readme'}, {path: STATE_FILE, content: JSON.stringify({items})}, ...files
                ]).toString('base64')}
            }
            res.writeHead(200, {'Content-Type': 'application/json'})
            res.end(JSON.stringify({isAuth: true, data: result}))
        })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
})

describe('lunuc pull', () => {
    let server, tmp, cwd, config

    const run = (...args) => new Promise(resolve => {
        const child = spawn(process.execPath, [CLI, ...args], {
            cwd, env: {...process.env, LUNUC_CONFIG_DIR: config, LUNUC_NO_BROWSER: '1'}
        })
        let out = ''
        child.stdout.on('data', d => out += d)
        child.stderr.on('data', d => out += d)
        child.on('close', code => resolve({code, out}))
    })
    const read = p => fs.readFileSync(path.join(cwd, p), 'utf8')
    const write = (p, content) => {
        fs.mkdirSync(path.dirname(path.join(cwd, p)), {recursive: true})
        fs.writeFileSync(path.join(cwd, p), content)
    }
    const baseline = () => Object.keys(JSON.parse(read(STATE_FILE)).items).sort()
    // what the command asked the server for
    const requested = async (...args) => {
        server.exports = []
        const {code, out} = await run(...args)
        return {code, out, exports: server.exports}
    }

    beforeAll(async () => {
        server = await startServer()
    })
    afterAll(() => new Promise(resolve => server.close(resolve)))
    beforeEach(async () => {
        const host = 'http://127.0.0.1:' + server.address().port
        Object.assign(server, {pages: {home: 'a{}', other: 'b{}', third: 'c{}'}, slugOf: {}, exports: [], lists: 0, version: '0.6.0', deleteAfterList: null})
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lunuc-pull-')))
        cwd = path.join(tmp, 'work')
        config = path.join(tmp, 'config')
        fs.mkdirSync(cwd)
        fs.mkdirSync(config)
        fs.writeFileSync(path.join(config, 'credentials.json'), JSON.stringify({[host]: {token: TOKEN, username: 'tester', scopes: ['lunuc:files']}}))
        await run('pull', '--host', host)
    })
    afterEach(() => fs.rmSync(tmp, {recursive: true, force: true}))

    it('gets everything once, then only what is new or changed', async () => {
        expect(server.exports).toEqual([null])
        const unchanged = await requested('pull')
        expect(unchanged.exports).toEqual([[]])
        expect(unchanged.out).toContain('0 Einträge')
        expect(unchanged.out).toContain('3 unverändert')

        server.pages.home = 'changed{}'
        server.pages['new page'] = 'n{}'
        expect((await requested('pull')).exports).toEqual([['cmspages/home', 'cmspages/new_page']])
        expect(read('cmspages/home/style.css')).toBe('changed{}')
        expect(read('cmspages/new_page/style.css')).toBe('n{}')
        // the entries that were not loaded keep their files and their baseline
        expect(read('cmspages/other/style.css')).toBe('b{}')
        expect(baseline()).toEqual(['id-home', 'id-new page', 'id-other', 'id-third'])
        expect((await requested('pull')).exports).toEqual([[]])
    })

    it('gets only entries of the pattern, all of them with --force', async () => {
        Object.assign(server.pages, {home: 'x{}', other: 'x{}'})
        expect((await requested('pull', 'cmspages/home')).exports).toEqual([['cmspages/home']])
        expect(read('cmspages/other/style.css')).toBe('b{}')
        expect((await requested('pull', 'cmspages/home', '--force')).exports).toEqual([['cmspages/home']])
        expect((await requested('pull')).exports).toEqual([['cmspages/other']])
        expect((await requested('pull', '--force')).exports).toEqual([null])
    })

    it('does not load locally changed entries', async () => {
        write('cmspages/home/style.css', 'local{}')
        Object.assign(server.pages, {home: 'admin{}', other: 'admin{}'})
        const {code, out, exports} = await requested('pull')
        expect(code).toBe(2)
        expect(out).toContain('lokal geändert, nicht überschrieben: cmspages/home')
        expect(exports).toEqual([['cmspages/other']])
        expect(read('cmspages/home/style.css')).toBe('local{}')
        await run('pull', 'cmspages/home', '--force')
        expect(read('cmspages/home/style.css')).toBe('admin{}')
    })

    it('reports deleted entries and leaves their files', async () => {
        delete server.pages.home
        expect((await run('pull')).out).toContain('nur noch lokal: cmspages/home')
        expect(read('cmspages/home/style.css')).toBe('a{}')
        // deleted after the list was sent
        server.pages.other = 'x{}'
        server.deleteAfterList = 'other'
        expect((await run('pull')).code).toBe(0)
        expect(read('cmspages/other/style.css')).toBe('b{}')
    })

    it('gets the entries again if the baseline was removed, also after a pull of one entry or a push', async () => {
        fs.unlinkSync(path.join(cwd, STATE_FILE))
        expect((await requested('pull', 'cmspages/home')).exports).toEqual([['cmspages/home']])
        expect(baseline()).toEqual(['id-home'])
        expect((await requested('pull')).exports).toEqual([['cmspages/other', 'cmspages/third']])
        expect(baseline()).toEqual(['id-home', 'id-other', 'id-third'])

        fs.unlinkSync(path.join(cwd, STATE_FILE))
        write('cmspages/home/style.css', 'local{}')
        await run('push', '--yes')
        expect(baseline()).toEqual(['id-home'])
        await run('pull')
        expect(baseline()).toEqual(['id-home', 'id-other', 'id-third'])
    })

    it('gets only the pushed entries after a push', async () => {
        write('cmspages/home/style.css', 'local{}')
        expect((await requested('push', '--yes')).exports).toEqual([['cmspages/home']])
        expect(server.pages.home).toBe('local{}')
        expect((await run('status', '--json')).out).toContain('"entries": []')
        // the hash after the push is not known: loaded once more
        expect((await requested('pull')).exports).toEqual([['cmspages/home']])
        expect((await requested('pull')).exports).toEqual([[]])
    })

    it('finds a new page by its slug', async () => {
        write('cmspages/draft/page.json', JSON.stringify({slug: 'new page'}))
        write('cmspages/draft/style.css', 'n{}')
        server.slugOf = {'cmspages/draft': 'new page'}
        const {out, exports} = await requested('push', '--yes')
        expect(exports).toEqual([['cmspages/draft', 'cmspages/new page']])
        expect(out).toContain('cmspages/draft liegt jetzt unter cmspages/new_page')
        expect(read('cmspages/new_page/style.css')).toBe('n{}')
        expect(fs.existsSync(path.join(cwd, 'cmspages/draft'))).toBe(false)
    })

    it('gets everything from an older server', async () => {
        Object.assign(server, {version: '0.5.0', lists: 0})
        server.pages.home = 'x{}'
        expect((await requested('pull')).exports).toEqual([null])
        expect(read('cmspages/home/style.css')).toBe('x{}')
        write('cmspages/other/style.css', 'local{}')
        expect((await requested('push', '--yes')).exports).toEqual([null])
        expect(server.lists).toBe(0)
    })
})
