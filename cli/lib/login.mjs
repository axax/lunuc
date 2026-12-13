/**
 * "lunuc login": the browser shows the lunuc login and "Allow" (/admin/profile/cli-login), the
 * token is posted to a server of the cli on 127.0.0.1. Without browser: --token (token from the profile).
 */
import http from 'http'
import os from 'os'
import crypto from 'crypto'
import {spawn} from 'child_process'
import {whoami} from './api.mjs'
import {checkMcp, MCP_SCOPE} from './mcp.mjs'

// what the browser login asks for; the server grants the ones the user may have
export const LOGIN_SCOPES = ['lunuc:files', MCP_SCOPE]

const TIMEOUT_MS = 5 * 60 * 1000

const PAGE = (title, text) => `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#222}h1{font-size:1.4rem}</style>
</head><body><h1>${title}</h1><p>${text}</p></body></html>`

export const openBrowser = (url) => {
    const command = process.platform === 'darwin' ? ['open', [url]] :
        process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]] :
            ['xdg-open', [url]]
    try {
        const child = spawn(command[0], command[1], {stdio: 'ignore', detached: true})
        child.on('error', () => {})
        child.unref()
        return true
    } catch (e) {
        return false
    }
}

const readBody = (req) => new Promise((resolve, reject) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', chunk => {
        data += chunk
        if (data.length > 10000) req.destroy()
    })
    req.on('end', () => resolve(new URLSearchParams(data)))
    req.on('error', reject)
})

/**
 * @returns {token, username, scopes, expiresAt}
 */
export const browserLogin = ({host, adminPath = '/admin', log = console.log, scopes = LOGIN_SCOPES}) => new Promise((resolve, reject) => {
    const state = crypto.randomBytes(24).toString('base64url')
    let timer
    const server = http.createServer(async (req, res) => {
        if (req.method !== 'POST' || !req.url.startsWith('/callback')) {
            res.writeHead(404).end()
            return
        }
        const params = await readBody(req).catch(() => new URLSearchParams())
        if (params.get('state') !== state) {
            res.writeHead(400, {'Content-Type': 'text/html; charset=utf-8'})
                .end(PAGE('Ungültige Anmeldung', 'Der Anmeldelink passt nicht zu diesem Terminal. Starte <code>lunuc login</code> neu.'))
            return
        }
        const done = (error, value) => {
            clearTimeout(timer)
            server.close()
            error ? reject(error) : resolve(value)
        }
        if (params.get('error')) {
            res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'})
                .end(PAGE('Abgebrochen', 'Die Anmeldung wurde abgebrochen. Du kannst dieses Fenster schliessen.'))
            done(new Error('Anmeldung im Browser abgebrochen'))
            return
        }
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'})
            .end(PAGE('Angemeldet', 'Das lunuc CLI ist angemeldet. Du kannst dieses Fenster schliessen und zum Terminal zurückkehren.'))
        done(null, {
            token: params.get('token'),
            username: params.get('username'),
            scopes: (params.get('scopes') || '').split(' ').filter(Boolean),
            expiresAt: parseInt(params.get('expiresAt'), 10) || null
        })
    })
    server.on('error', reject)
    // port 0: the system picks a free one; only the loopback interface
    server.listen(0, '127.0.0.1', () => {
        const {port} = server.address()
        const url = `${host}${adminPath}/profile/cli-login?` + new URLSearchParams({port: String(port), state, device: os.hostname(), scopes: scopes.join(' ')})
        log(`Browser wird geöffnet … bitte anmelden und Zugriff erlauben.`)
        if (process.env.LUNUC_NO_BROWSER || !openBrowser(url)) {
            log(`Falls sich kein Browser öffnet, diese Adresse aufrufen:\n  ${url}`)
        } else {
            log(`(sonst: ${url})`)
        }
        timer = setTimeout(() => {
            server.close()
            reject(new Error('Zeitüberschreitung - keine Anmeldung innerhalb von 5 Minuten'))
        }, TIMEOUT_MS)
    })
})

/**
 * reads a line without echo (token)
 */
export const promptSecret = (question) => new Promise((resolve) => {
    const {stdin, stdout} = process
    stdout.write(question)
    if (!stdin.isTTY) {
        // piped: "echo $TOKEN | lunuc login host --token"
        let data = ''
        stdin.setEncoding('utf8')
        stdin.on('data', chunk => data += chunk)
        stdin.on('end', () => resolve(data.trim()))
        return
    }
    let value = ''
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    const onData = (char) => {
        if (char === '\r' || char === '\n' || char === '\u0004') {
            stdin.setRawMode(false)
            stdin.pause()
            stdin.removeListener('data', onData)
            stdout.write('\n')
            resolve(value.trim())
        } else if (char === '\u0003') {
            stdout.write('\n')
            process.exit(130)
        } else if (char === '\u007f' || char === '\b') {
            value = value.slice(0, -1)
        } else {
            value += char
        }
    }
    stdin.on('data', onData)
})

export const tokenLogin = async ({host, token}) => {
    if (!/^lunuc_pat_[A-Za-z0-9_-]{43}$/.test(token || '')) {
        throw new Error('Das ist kein lunuc-Zugriffstoken (beginnt mit lunuc_pat_)')
    }
    const username = await whoami(host, {token})
    // the scopes of a token can't be read with the token itself - the mcp server tells whether it has lunuc:mcp
    const mcp = await checkMcp(host, token)
    return {token, username, scopes: mcp.ok ? ['lunuc:files', MCP_SCOPE] : ['lunuc:files'], expiresAt: null}
}
