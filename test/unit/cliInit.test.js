import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import {spawn} from 'child_process'
import {createZip} from '../../cli/lib/zip.mjs'
import {findClaude} from '../../cli/lib/claude.mjs'
import {createProgress} from '../../cli/lib/progress.mjs'

const CLI = path.join(process.cwd(), 'cli/bin/lunuc.mjs')
const TOKEN = 'lunuc_pat_' + 'a'.repeat(43)
const EXPIRED = 'lunuc_pat_' + 'b'.repeat(43)
const MCP_TOOLS = ['queryData', 'readEntity', 'updateEntity', 'webRead', 'renderComponent']

// the parts of a lunuc server that "lunuc init" uses
const startServer = () => new Promise(resolve => {
    const zip = createZip([
        {path: 'cmspages/home/page.json', content: '{"_id":"1","slug":"home"}'},
        {path: 'cmspages/home/style.css', content: 'a{}'},
        {path: 'apis/x/meta.json', content: '{"_id":"2"}'},
        {path: 'AGENTS.md', content: '# guide'}
    ]).toString('base64')
    const server = http.createServer((req, res) => {
        let data = ''
        req.on('data', chunk => data += chunk)
        req.on('end', () => {
            const send = body => {
                res.writeHead(200, {'Content-Type': 'application/json'})
                res.end(JSON.stringify(body))
            }
            const isAuth = req.headers.authorization === 'Bearer ' + TOKEN
            if (req.url === '/graphql') {
                const {query} = JSON.parse(data)
                if (!isAuth) return send({isAuth, data: {me: null}})
                return send({isAuth, data: {
                    me: {username: 'tester'},
                    cliInfo: {protocol: 1, version: '0.0.1'},
                    ...(/exportAllTypeFiles/.test(query) ? {exportAllTypeFiles: {name: 'x', count: 2, data: zip}} : {})
                }})
            }
            if (req.url === '/lunucapi/system/ai/mcp') {
                if (server.dropNextMcp) {
                    server.dropNextMcp = false
                    return req.socket.destroy()
                }
                const {method, id} = JSON.parse(data)
                return send({jsonrpc: '2.0', id, result: method === 'tools/list' ?
                    {tools: MCP_TOOLS.map(name => ({name}))} : {serverInfo: {name: 'lunuc'}}})
            }
            res.end('')
        })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
})

describe('lunuc init', () => {
    let server, host, tmp, cwd, config

    const run = (args, {dir = cwd, env = {}} = {}) => new Promise(resolve => {
        const child = spawn(process.execPath, [CLI, ...args], {
            cwd: dir, env: {...process.env, LUNUC_CONFIG_DIR: config, LUNUC_NO_BROWSER: '1', ...env}
        })
        let out = ''
        child.stdout.on('data', d => out += d)
        child.stderr.on('data', d => out += d)
        child.on('close', code => resolve({code, out}))
    })

    const writeLogin = token => {
        fs.mkdirSync(config, {recursive: true})
        fs.writeFileSync(path.join(config, 'credentials.json'),
            JSON.stringify({[host]: {token, username: 'tester', scopes: ['lunuc:files', 'lunuc:mcp']}}))
    }

    beforeAll(async () => {
        server = await startServer()
        host = 'http://127.0.0.1:' + server.address().port
    })
    afterAll(() => new Promise(resolve => server.close(resolve)))
    beforeEach(() => {
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lunuc-init-')))
        cwd = path.join(tmp, 'work')
        config = path.join(tmp, 'config')
        fs.mkdirSync(cwd)
        writeLogin(TOKEN)
    })
    afterEach(() => fs.rmSync(tmp, {recursive: true, force: true}))

    it('gets all entries - the host is no pattern for pull', async () => {
        const {code, out} = await run(['init', host])
        expect(out).toContain('✓ 2 Einträge')
        expect(code).toBe(0)
        expect(fs.existsSync(path.join(cwd, 'cmspages/home/page.json'))).toBe(true)
        expect(fs.existsSync(path.join(cwd, 'apis/x/meta.json'))).toBe(true)
    })

    it('allows only tools that read data of the site', async () => {
        await run(['init', host])
        const {permissions} = JSON.parse(fs.readFileSync(path.join(cwd, '.claude/settings.local.json'), 'utf8'))
        expect(permissions.allow.filter(rule => rule.startsWith('mcp__'))).toEqual(['mcp__lunuc__queryData', 'mcp__lunuc__readEntity'])
        expect(permissions.allow).toContain('Bash(lunuc push:*)')
        // deleting and overwriting: Claude Code asks, no allowed prefix covers it
        expect(permissions.ask).toEqual(['Bash(lunuc confirm-push:*)'])
        expect(permissions.allow.some(rule => 'Bash(lunuc confirm-push'.startsWith(rule.replace(/:\*\)$/, '')))).toBe(false)
    })

    it('connects MCP although the server closed the connection during the pull', async () => {
        server.dropNextMcp = true
        const {out} = await run(['init', host])
        expect(server.dropNextMcp).toBe(false)
        expect(out).toContain('✓ Claude Code verbunden')
        expect(fs.existsSync(path.join(cwd, '.mcp.json'))).toBe(true)
    })

    it('writes only the files that differ from the server', async () => {
        await run(['init', host])
        const page = path.join(cwd, 'cmspages/home/page.json'), css = path.join(cwd, 'cmspages/home/style.css')
        const old = new Date(2020, 0, 1)
        fs.utimesSync(page, old, old)
        fs.writeFileSync(css, 'changed')
        fs.writeFileSync(path.join(cwd, 'cmspages/home/script.js'), 'not on the server')
        expect((await run(['pull'])).code).toBe(2)
        expect(fs.readFileSync(css, 'utf8')).toBe('changed')
        expect((await run(['pull', '--force'])).code).toBe(0)
        expect(fs.readFileSync(css, 'utf8')).toBe('a{}')
        expect(fs.existsSync(path.join(cwd, 'cmspages/home/script.js'))).toBe(false)
        expect(fs.statSync(page).mtimeMs).toBe(old.getTime())
        expect((await run(['status'])).out).toContain('Keine lokalen Änderungen')
    })

    it('shows the status line only in a terminal', () => {
        const lines = []
        const stream = {isTTY: true, columns: 40, write: s => lines.push(s)}
        const progress = createProgress({stream})
        progress.step('Dateien speichern')
        progress.detail('1/2')
        progress.end()
        expect(lines[0]).toContain('Dateien speichern')
        expect(lines[lines.length - 1]).toBe('\r\x1b[K')
        expect(createProgress({stream: {isTTY: false}}).enabled).toBe(false)
    })

    it('creates a folder if the current one is not empty, without host for the only login', async () => {
        fs.writeFileSync(path.join(cwd, 'other.txt'), 'x')
        const {code, out} = await run(['init'])
        expect(code).toBe(0)
        expect(fs.existsSync(path.join(cwd, '127.0.0.1/cmspages/home/page.json'))).toBe(true)
        expect(fs.existsSync(path.join(cwd, 'cmspages'))).toBe(false)
        expect(out).toContain('Fertig: ' + path.join(cwd, '127.0.0.1'))
        // again: the same project, not a folder in the folder
        expect((await run(['init'])).code).toBe(0)
        expect(fs.existsSync(path.join(cwd, '127.0.0.1/127.0.0.1'))).toBe(false)
    })

    it('does not write into a given folder with other files', async () => {
        fs.mkdirSync(path.join(cwd, 'site'))
        fs.writeFileSync(path.join(cwd, 'site/other.txt'), 'x')
        const {code, out} = await run(['init', host, 'site'])
        expect(code).toBe(1)
        expect(out).toContain('nicht leer')
        expect(fs.readdirSync(path.join(cwd, 'site'))).toEqual(['other.txt'])
    })

    describe('folder of another host', () => {
        const file = p => path.join(cwd, p)
        const connectedTo = () => JSON.parse(fs.readFileSync(file('.lunuc/project.json'), 'utf8')).host
        const connectToOld = () => {
            fs.mkdirSync(file('.lunuc'), {recursive: true})
            fs.writeFileSync(file('.lunuc/project.json'), '{"host": "https://old.example"}')
        }

        it('cleaned up: connected to the new host only after a confirmation', async () => {
            connectToOld()
            const asked = await run(['init', host])
            expect(asked.code).toBe(3)
            expect(asked.out).toContain('--yes')
            expect(connectedTo()).toBe('https://old.example')
            const {code, out} = await run(['init', host, '--yes'])
            expect(out).toContain('✓ 2 Einträge')
            expect(code).toBe(0)
            expect(connectedTo()).toBe(host)
        })

        it('with files: has to be cleaned up first, also with --yes', async () => {
            await run(['init', host])
            connectToOld()
            fs.writeFileSync(file('cmspages/home/style.css'), 'mine')
            const {code, out} = await run(['init', host, '--yes'])
            expect(code).toBe(1)
            expect(out).toContain('lunuc cleanup')
            expect(connectedTo()).toBe('https://old.example')
            expect(fs.readFileSync(file('cmspages/home/style.css'), 'utf8')).toBe('mine')
        })
    })

    it('signs in again if the token has expired', async () => {
        writeLogin(EXPIRED)
        const {code, out} = await run(['init', host, '--token'], {env: {LUNUC_TOKEN: TOKEN}})
        expect(out).toContain('abgelaufen oder widerrufen')
        expect(out).toContain('✓ 2 Einträge')
        expect(code).toBe(0)
    })

    it('prints one JSON document with --json', async () => {
        const {out} = await run(['init', host, '--json'])
        expect(JSON.parse(out)).toMatchObject({host, root: cwd, mcp: {ok: true}})
    })

    it('finds the claude command in the PATH', () => {
        const bin = path.join(tmp, 'bin')
        fs.mkdirSync(bin)
        expect(findClaude({env: {PATH: bin}, platform: 'linux', home: tmp})).toEqual({cli: false, app: false})
        fs.writeFileSync(path.join(bin, 'claude'), '')
        expect(findClaude({env: {PATH: bin}, platform: 'linux', home: tmp})).toEqual({cli: true, app: false})
    })
})
