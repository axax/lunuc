import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import {spawn} from 'child_process'
import {createZip} from '../../cli/lib/zip.mjs'

const CLI = path.join(process.cwd(), 'cli/bin/lunuc.mjs')

const FILES = {
    'AGENTS.md': '# guide',
    'README.md': '# readme',
    '_lunuc/spec.md': '# spec',
    'cmspages/README.md': '# pages',
    'cmspages/_export-state.json': '{"items":{"1":{"a":1},"2":{"a":1}}}',
    'cmspages/home/page.json': '{"_id":"1","slug":"home"}',
    'cmspages/home/style.css': 'a{}',
    'cmspages/blog/post/page.json': '{"_id":"2","slug":"blog/post"}'
}

// the parts of a lunuc server that "lunuc pull" uses
const startServer = () => new Promise(resolve => {
    const zip = createZip(Object.keys(FILES).map(p => ({path: p, content: FILES[p]}))).toString('base64')
    const server = http.createServer((req, res) => {
        req.resume()
        req.on('end', () => {
            res.writeHead(200, {'Content-Type': 'application/json'})
            res.end(JSON.stringify({isAuth: true, data: {
                me: {username: 'tester'}, cliInfo: {protocol: 1, version: '0.0.1'}, exportAllTypeFiles: {name: 'x', count: 2, data: zip}
            }}))
        })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
})

describe('lunuc cleanup', () => {
    let server, host, tmp, cwd, config

    const run = (args, dir = cwd) => new Promise(resolve => {
        const child = spawn(process.execPath, [CLI, ...args], {
            cwd: dir, env: {...process.env, LUNUC_CONFIG_DIR: config, LUNUC_NO_BROWSER: '1'}
        })
        let out = ''
        child.stdout.on('data', d => out += d)
        child.stderr.on('data', d => out += d)
        child.on('close', code => resolve({code, out}))
    })
    const file = p => path.join(cwd, p)
    const write = (p, content) => {
        fs.mkdirSync(path.dirname(file(p)), {recursive: true})
        fs.writeFileSync(file(p), content)
    }
    const logins = () => Object.keys(JSON.parse(fs.readFileSync(path.join(config, 'credentials.json'), 'utf8')))
    const expectUntouched = () => {
        expect(fs.existsSync(file('cmspages/home/page.json'))).toBe(true)
        expect(fs.existsSync(file('.lunuc/state.json'))).toBe(true)
    }

    beforeAll(async () => {
        server = await startServer()
        host = 'http://127.0.0.1:' + server.address().port
    })
    afterAll(() => new Promise(resolve => server.close(resolve)))
    beforeEach(async () => {
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lunuc-cleanup-')))
        cwd = path.join(tmp, 'work')
        config = path.join(tmp, 'config')
        fs.mkdirSync(cwd)
        fs.mkdirSync(config)
        fs.writeFileSync(path.join(config, 'credentials.json'),
            JSON.stringify({[host]: {token: 'lunuc_pat_' + 'a'.repeat(43), username: 'tester', scopes: ['lunuc:files']}}))
        await run(['pull', '--host', host])
    })
    afterEach(() => fs.rmSync(tmp, {recursive: true, force: true}))

    it('removes everything pull has written and keeps the project and the login', async () => {
        write('cmspages/.DS_Store', 'x')
        // from a folder that is removed
        const {code, out} = await run(['cleanup', '--yes'], file('cmspages/home'))
        expect(out).toContain('✓ 8 Dateien')
        expect(code).toBe(0)
        expect(fs.readdirSync(cwd)).toEqual(['.lunuc'])
        expect(fs.existsSync(file('.lunuc/state.json'))).toBe(false)
        expect(logins()).toEqual([host])
        // the project is still connected
        expect((await run(['pull'])).code).toBe(0)
        for (const p of Object.keys(FILES)) expect(fs.existsSync(file(p))).toBe(true)
        expect((await run(['status'])).out).toContain('Keine lokalen Änderungen')
    })

    it('asks first, without a terminal nothing is removed', async () => {
        expect((await run(['cleanup'])).code).toBe(3)
        expectUntouched()
        const {code, out} = await run(['cleanup', '--dry-run'])
        expect(code).toBe(0)
        expect(out).toContain('8 Dateien')
        expectUntouched()
    })

    it('stops at changed and new entries that are not pushed', async () => {
        write('cmspages/home/style.css', 'changed')
        write('cmspages/new/page.json', '{"slug":"new"}')
        const {code, out} = await run(['cleanup', '--yes'])
        expect(code).toBe(2)
        expect(out).toContain('cmspages/home')
        expect(out).toContain('cmspages/new')
        expect(out).not.toContain('cmspages/blog')
        expectUntouched()
        // discarding needs a person, --yes is not enough
        expect((await run(['cleanup', '--force', '--yes'])).code).toBe(3)
        expect(JSON.parse((await run(['cleanup', '--force', '--yes', '--json'])).out))
            .toMatchObject({removed: false, needsConfirmation: true, unpushed: ['cmspages/home', 'cmspages/new']})
        expect(fs.readFileSync(file('cmspages/home/style.css'), 'utf8')).toBe('changed')
        expectUntouched()
    })

    it('keeps own files and changed guide files', async () => {
        write('notes.txt', 'x')
        write('.claude/settings.json', '{}')
        write('cmspages/drafts/idea.md', 'x')
        write('cmspages/todo.md', 'x')
        write('AGENTS.md', '# my guide')
        const {code, out} = await run(['cleanup', '--yes'])
        expect(code).toBe(0)
        for (const p of ['cmspages/drafts/idea.md', 'cmspages/todo.md', 'AGENTS.md']) expect(out).toContain(p)
        expect(fs.readdirSync(cwd).sort()).toEqual(['.claude', '.lunuc', 'AGENTS.md', 'cmspages', 'notes.txt'])
        expect(fs.readdirSync(file('cmspages')).sort()).toEqual(['drafts', 'todo.md'])
    })

    it('takes no pattern', async () => {
        const {code, out} = await run(['cleanup', 'cmspages/home', '--yes'])
        expect(code).toBe(1)
        expect(out).toContain('ohne Muster')
        expectUntouched()
    })

    it('removes the login only with --logout, also if the folder is already empty', async () => {
        await run(['cleanup', '--yes'])
        expect(logins()).toEqual([host])
        const {code, out} = await run(['cleanup', '--logout'])
        expect(code).toBe(0)
        expect(out).toContain('Nichts aufzuräumen')
        expect(logins()).toEqual([])
    })

    it('pull gets everything again if the folder was emptied by hand', async () => {
        for (const name of fs.readdirSync(cwd)) {
            if (name !== '.lunuc') fs.rmSync(file(name), {recursive: true})
        }
        // a new version of an entry is still protected
        write('cmspages/home/page.json', '{"_id":"1","slug":"home","mine":true}')
        fs.renameSync(file('cmspages/home'), file('cmspages/mine'))
        const {code, out} = await run(['pull'])
        expect(out).toContain('Der Ordner war geleert')
        expect(out).toContain('✓ 2 Einträge')
        expect(code).toBe(0)
        expect(fs.readFileSync(file('cmspages/mine/page.json'), 'utf8')).toContain('mine')
    })

    it('pull still keeps the entries if only some files are missing', async () => {
        fs.rmSync(file('cmspages/home'), {recursive: true})
        const {code, out} = await run(['pull'])
        expect(code).toBe(2)
        expect(out).not.toContain('Der Ordner war geleert')
        expect(fs.existsSync(file('cmspages/home'))).toBe(false)
    })
})
