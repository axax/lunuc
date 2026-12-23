import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import {spawn} from 'child_process'
import {createZip, readZip} from '../../cli/lib/zip.mjs'

const CLI = path.join(process.cwd(), 'cli/bin/lunuc.mjs')
const TOKEN = 'lunuc_pat_' + 'a'.repeat(43)

// the import of a lunuc server: pages can be changed, deleted and be in conflict (changedInAdmin)
const startServer = () => new Promise(resolve => {
    const server = http.createServer((req, res) => {
        let data = ''
        req.on('data', chunk => data += chunk)
        req.on('end', () => {
            const {query, variables} = JSON.parse(data)
            const result = {me: {username: 'tester'}, cliInfo: {protocol: 1, version: '0.0.1'}}
            if (/importAllTypeFiles/.test(query)) {
                const {dryRun, force} = variables
                server.imports.push({dryRun, force})
                const names = []
                let updated = 0
                for (const file of readZip(Buffer.from(variables.data, 'base64'))) {
                    const slug = (file.path.match(/^cmspages\/([^/]+)\/page\.json$/) || [])[1]
                    if (!slug) continue
                    if (server.changedInAdmin.includes(slug) && !force) {
                        names.push(`cmspages/${slug}: conflict, changed in the admin`)
                    } else if (JSON.parse(file.content.toString())._delete) {
                        names.push(`cmspages/${slug}: deleted`)
                        if (!dryRun) delete server.pages[slug]
                    } else {
                        names.push(`cmspages/${slug}: style`)
                        updated++
                    }
                }
                result.importAllTypeFiles = {created: 0, updated, unchanged: 0, skipped: 0, names, errors: [], warnings: [],
                    conflicts: names.filter(n => /conflict/.test(n)).length}
            } else if (/exportAllTypeFiles/.test(query)) {
                result.exportAllTypeFiles = {name: 'x', count: 2, data: createZip(Object.keys(server.pages).flatMap(slug => [
                    {path: `cmspages/${slug}/page.json`, content: JSON.stringify({_id: slug, slug})},
                    {path: `cmspages/${slug}/style.css`, content: server.pages[slug]}
                ])).toString('base64')}
            }
            res.writeHead(200, {'Content-Type': 'application/json'})
            res.end(JSON.stringify({isAuth: true, data: result}))
        })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
})

describe('lunuc push', () => {
    let server, tmp, cwd, config

    const run = args => new Promise(resolve => {
        const child = spawn(process.execPath, [CLI, ...args], {
            cwd, env: {...process.env, LUNUC_CONFIG_DIR: config, LUNUC_NO_BROWSER: '1'}
        })
        let out = ''
        child.stdout.on('data', d => out += d)
        child.stderr.on('data', d => out += d)
        child.on('close', code => resolve({code, out}))
    })
    const written = () => server.imports.filter(i => !i.dryRun)
    const markDeleted = slug => fs.writeFileSync(path.join(cwd, `cmspages/${slug}/page.json`), JSON.stringify({_id: slug, slug, _delete: true}))
    const changeStyle = slug => fs.writeFileSync(path.join(cwd, `cmspages/${slug}/style.css`), 'changed')

    beforeAll(async () => {
        server = await startServer()
    })
    afterAll(() => new Promise(resolve => server.close(resolve)))
    beforeEach(async () => {
        const host = 'http://127.0.0.1:' + server.address().port
        Object.assign(server, {pages: {home: 'a{}', other: 'b{}'}, changedInAdmin: [], imports: []})
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lunuc-push-')))
        cwd = path.join(tmp, 'work')
        config = path.join(tmp, 'config')
        fs.mkdirSync(cwd)
        fs.mkdirSync(config)
        fs.writeFileSync(path.join(config, 'credentials.json'), JSON.stringify({[host]: {token: TOKEN, username: 'tester', scopes: ['lunuc:files']}}))
        await run(['pull', '--host', host])
    })
    afterEach(() => fs.rmSync(tmp, {recursive: true, force: true}))

    it('imports changes with --yes', async () => {
        changeStyle('home')
        expect((await run(['push', '--yes'])).code).toBe(0)
        expect(written()).toEqual([{dryRun: false, force: false}])
    })

    it('does not delete with --yes, names the entry and the command for it', async () => {
        markDeleted('home')
        changeStyle('other')
        const {code, out} = await run(['push', '--yes'])
        expect(code).toBe(3)
        expect(out).toContain('LÖSCHEN       cmspages/home')
        expect(out).toContain('lunuc confirm-push --yes')
        expect(written()).toEqual([])
        expect(server.pages.home).toBe('a{}')
        const json = JSON.parse((await run(['push', 'cmspages/home', '--yes', '--json'])).out)
        expect(json).toMatchObject({needsConfirmation: true, deletions: ['cmspages/home'], command: 'lunuc confirm-push cmspages/home --yes'})
        expect(written()).toEqual([])
    })

    it('does not overwrite the admin with --force --yes, names only the entries in conflict', async () => {
        changeStyle('home')
        changeStyle('other')
        server.changedInAdmin = ['home']
        const {code, out} = await run(['push', '--force', '--yes'])
        expect(code).toBe(3)
        expect(out).toContain('ÜBERSCHREIBEN cmspages/home')
        expect(out).not.toContain('ÜBERSCHREIBEN cmspages/other')
        expect(out).toContain('lunuc confirm-push --force --yes')
        expect(written()).toEqual([])
    })

    it('deletes and overwrites with confirm-push', async () => {
        markDeleted('home')
        server.changedInAdmin = ['home']
        // still only a preview without --yes, and a conflict without --force
        expect((await run(['confirm-push', '--force'])).code).toBe(0)
        expect((await run(['confirm-push', '--yes'])).code).toBe(2)
        expect(server.pages.home).toBe('a{}')
        expect((await run(['confirm-push', '--force', '--yes'])).code).toBe(0)
        expect(server.pages.home).toBeUndefined()
        expect(fs.existsSync(path.join(cwd, 'cmspages/home'))).toBe(false)
    })

    it('shows the preview of a deletion without confirmation', async () => {
        markDeleted('home')
        expect((await run(['push', '--dry-run'])).code).toBe(0)
        expect(written()).toEqual([])
    })
})
