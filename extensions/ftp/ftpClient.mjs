/*
 FTP / FTPS / SFTP client for the CmsPage system/ftp (serverScript) and the Api ftp-transfer (streamed up- and downloads).

 - FTP and FTPS (explicit AUTH TLS, implicit TLS) are implemented here on top of net/tls - no dependency.
 - SFTP needs the npm package "ssh2" (optional): without it SFTP sites can't be opened (sftpAvailable()).
 - Sessions: a session belongs to one user and keeps the connection parameters (with the password, in memory only).
   It has one control connection (listings, rename, delete ...) and up to maxConnections transfer connections, which
   are reused for the next file (no new login per file). Connections idle for IDLE_CONNECTION_MS are closed and
   opened again when needed, sessions idle for IDLE_SESSION_MS are removed.
 - Security: hosts that resolve to private / local addresses are refused unless allowPrivate is set (SSRF);
   the data connection always goes to the address of the control connection (the address in the PASV answer is
   ignored -> no FTP bounce / PASV to internal hosts); paths with line breaks are refused (command injection);
   TLS certificates / SSH host keys that are not trusted lead to an error with code CERT_UNTRUSTED and the details,
   the user can then trust the fingerprint (trustedFingerprint).
 */
import net from 'net'
import tls from 'tls'
import dns from 'dns'
import crypto from 'crypto'
import {isPrivateAddress, isPrivateHostname} from '../../util/networkGuard.mjs'


export const IDLE_CONNECTION_MS = 60 * 1000
export const IDLE_SESSION_MS = 30 * 60 * 1000
const NOOP_CHECK_AFTER_MS = 15 * 1000
const MAX_SESSIONS_PER_USER = 10
const MAX_CONNECTIONS = 5
const LOG_SIZE = 400
const DEFAULT_TIMEOUT_MS = 30 * 1000
export const MAX_WALK_ENTRIES = 20000

export class FtpError extends Error {
    constructor(message, code, details) {
        super(message)
        this.code = code || 'FTP_ERROR'
        if (details) {
            this.details = details
        }
    }
}

/* ------------------------------------------------------------------ helpers */

// no line breaks / null bytes: they would end the command and start a new one
export const checkPath = (path) => {
    if (typeof path !== 'string' || !path || /[\r\n\0]/.test(path)) {
        throw new FtpError('Ungültiger Pfad', 'INVALID_PATH')
    }
    return path
}

export const joinPath = (dir, name) => {
    if (!dir || dir === '/') {
        return '/' + name
    }
    return dir.replace(/\/+$/, '') + '/' + name
}

export const parentPath = (path) => {
    const p = String(path || '/').replace(/\/+$/, '')
    const i = p.lastIndexOf('/')
    return i <= 0 ? '/' : p.substring(0, i)
}

export const baseName = (path) => {
    const p = String(path || '').replace(/\/+$/, '')
    return p.substring(p.lastIndexOf('/') + 1)
}

const fingerprintOf = (cert) => cert && cert.fingerprint256 ? cert.fingerprint256.toUpperCase() : ''

const certDetails = (cert, authorizationError) => ({
    type: 'tls',
    subject: cert && cert.subject ? Object.keys(cert.subject).map(k => k + '=' + cert.subject[k]).join(', ') : '',
    issuer: cert && cert.issuer ? Object.keys(cert.issuer).map(k => k + '=' + cert.issuer[k]).join(', ') : '',
    altNames: cert && cert.subjectaltname ? cert.subjectaltname : '',
    validFrom: cert && cert.valid_from,
    validTo: cert && cert.valid_to,
    fingerprint: fingerprintOf(cert),
    error: authorizationError ? String(authorizationError) : ''
})

/**
 * Resolves the host once. The connection goes to the resolved address (no second lookup -> no dns rebinding).
 */
export const resolveHost = async (host, allowPrivate) => {
    host = String(host || '').trim().replace(/^\[|\]$/g, '')
    if (!host || /[\s/\\]/.test(host)) {
        throw new FtpError('Ungültiger Host', 'INVALID_HOST')
    }
    if (!allowPrivate && isPrivateHostname(host)) {
        throw new FtpError('Verbindungen zu lokalen oder internen Adressen sind nicht erlaubt.', 'PRIVATE_HOST')
    }
    let address = host
    if (!net.isIP(host)) {
        try {
            address = (await dns.promises.lookup(host)).address
        } catch (e) {
            throw new FtpError(`Host "${host}" wurde nicht gefunden.`, 'HOST_NOT_FOUND')
        }
    }
    if (!allowPrivate && isPrivateAddress(address)) {
        throw new FtpError('Verbindungen zu lokalen oder internen Adressen sind nicht erlaubt.', 'PRIVATE_HOST')
    }
    return address
}

/* ------------------------------------------------------------------ listing parsers */

const MONTHS = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
    // german / french listings of some servers
    mär: 2, mrz: 2, mai: 4, okt: 9, dez: 11, janv: 0, févr: 1, mars: 2, avr: 3, juin: 5, juil: 6, août: 7, sept: 8, déc: 11
}

const permsToMode = (perms) => {
    if (!perms || perms.length < 9) {
        return null
    }
    let mode = 0
    for (let i = 0; i < 9; i++) {
        const c = perms[i]
        if (c !== '-' && c !== 'S' && c !== 'T') {
            mode |= 1 << (8 - i)
        }
    }
    return mode
}

const parseMlsdTime = (str) => {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(str || '')
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null
}

export const parseMlsdLine = (line) => {
    const i = line.indexOf(' ')
    if (i < 0) {
        return null
    }
    const name = line.substring(i + 1)
    const facts = {}
    line.substring(0, i).split(';').forEach(fact => {
        const j = fact.indexOf('=')
        if (j > 0) {
            facts[fact.substring(0, j).toLowerCase()] = fact.substring(j + 1)
        }
    })
    let type = (facts.type || '').toLowerCase()
    if (type === 'cdir' || type === 'pdir' || name === '.' || name === '..') {
        return null
    }
    const entry = {name, type: 'file', size: facts.size ? parseInt(facts.size, 10) : (facts.sizd ? parseInt(facts.sizd, 10) : 0)}
    if (type === 'dir') {
        entry.type = 'dir'
    } else if (type.startsWith('os.unix=slink') || type.startsWith('os.unix=symlink')) {
        entry.type = 'link'
        const t = facts.type.indexOf(':')
        if (t > 0) {
            entry.target = facts.type.substring(t + 1)
        }
    }
    entry.modified = parseMlsdTime(facts.modify)
    if (facts['unix.mode']) {
        entry.mode = parseInt(facts['unix.mode'], 8) & 0o777
    }
    entry.owner = facts['unix.ownername'] || facts['unix.owner'] || facts['unix.uid'] || ''
    entry.group = facts['unix.groupname'] || facts['unix.group'] || facts['unix.gid'] || ''
    if (facts.perm) {
        entry.perm = facts.perm
    }
    return entry
}

// unix "ls -l" format (incl. variants without group, with spaces in owner, numeric dates ...)
const RE_UNIX = new RegExp('^([bcdelfmpSs-])' +
    '((?:[r-][w-][xsStTL-]){2}[r-][w-][xsStTL-]?)[+@.]?' +
    '\\s*(\\d+)\\s+' +
    '(?:(\\S+(?:\\s\\S+)*?)\\s+)?' +
    '(?:(\\S+(?:\\s\\S+)*)\\s+)?' +
    '(\\d+(?:,\\s*\\d+)?)\\s+' +
    '((?:\\d+[-/]\\d+[-/]\\d+)|(?:\\S{3,4}\\.?\\s+\\d{1,2})|(?:\\d{1,2}\\.?\\s+\\S{3,4}\\.?))\\s+' +
    '((?:\\d+(?::\\d+)?))\\s' +
    '(.*)$')

const parseUnixDate = (date, time, now) => {
    let year, month, day
    let m = /^(\d+)[-/](\d+)[-/](\d+)$/.exec(date)
    if (m) {
        year = +m[1]
        month = +m[2] - 1
        day = +m[3]
    } else {
        const parts = date.replace(/\./g, '').split(/\s+/)
        let mon = parts[0], d = parts[1]
        if (/^\d+$/.test(mon)) {
            mon = parts[1]
            d = parts[0]
        }
        month = MONTHS[String(mon).toLowerCase()]
        day = parseInt(d, 10)
        if (month === undefined || isNaN(day)) {
            return null
        }
    }
    let hours = 0, minutes = 0
    if (time.indexOf(':') > 0) {
        const t = time.split(':')
        hours = +t[0]
        minutes = +t[1]
        if (year === undefined) {
            // no year: within the last 6 months
            const current = new Date(now)
            year = current.getUTCFullYear()
            if (Date.UTC(year, month, day) > now + 2 * 86400000) {
                year--
            }
        }
    } else if (year === undefined) {
        year = +time
    }
    const ts = Date.UTC(year, month, day, hours, minutes)
    return isNaN(ts) ? null : ts
}

export const parseUnixLine = (line, now) => {
    const m = RE_UNIX.exec(line)
    if (!m) {
        return null
    }
    const typeChar = m[1]
    let name = m[9]
    const entry = {
        name,
        type: typeChar === 'd' ? 'dir' : typeChar === 'l' ? 'link' : 'file',
        size: parseInt(m[6], 10) || 0,
        mode: permsToMode(m[2]),
        owner: m[4] || '',
        group: m[5] || '',
        modified: parseUnixDate(m[7], m[8], now || Date.now())
    }
    if (entry.type === 'link') {
        const i = name.indexOf(' -> ')
        if (i > 0) {
            entry.name = name.substring(0, i)
            entry.target = name.substring(i + 4)
        }
    }
    if (entry.name === '.' || entry.name === '..') {
        return null
    }
    return entry
}

// windows / IIS format: "10-27-20  03:04PM       <DIR>          folder"
const RE_DOS = /^(\d{1,2})-(\d{1,2})-(\d{2,4})\s+(\d{1,2}):(\d{2})\s*([AaPp][Mm])?\s+(<DIR>|\d+)\s+(.+)$/

export const parseDosLine = (line) => {
    const m = RE_DOS.exec(line)
    if (!m) {
        return null
    }
    let year = +m[3]
    if (year < 100) {
        year += year < 70 ? 2000 : 1900
    }
    let hours = +m[4]
    if (m[6]) {
        const pm = m[6].toLowerCase() === 'pm'
        hours = hours % 12 + (pm ? 12 : 0)
    }
    const isDir = m[7] === '<DIR>'
    return {
        name: m[8],
        type: isDir ? 'dir' : 'file',
        size: isDir ? 0 : parseInt(m[7], 10),
        modified: Date.UTC(year, +m[1] - 1, +m[2], hours, +m[5])
    }
}

export const parseList = (text, mlsd, now) => {
    const entries = []
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line || (!mlsd && /^total\s+\d+/i.test(line))) {
            continue
        }
        const entry = mlsd ? parseMlsdLine(line) : (parseUnixLine(line, now) || parseDosLine(line))
        if (entry && entry.name) {
            entries.push(entry)
        }
    }
    return entries
}

/* ------------------------------------------------------------------ FTP connection */

const waitFor = (emitter, okEvent, timeoutMs, label) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
        cleanup()
        reject(new FtpError(`Zeitüberschreitung (${label})`, 'TIMEOUT'))
    }, timeoutMs)
    const onOk = () => {
        cleanup()
        resolve()
    }
    const onError = (err) => {
        cleanup()
        reject(err)
    }
    const cleanup = () => {
        clearTimeout(timer)
        emitter.removeListener(okEvent, onOk)
        emitter.removeListener('error', onError)
    }
    emitter.once(okEvent, onOk)
    emitter.once('error', onError)
})

export class FtpConnection {
    /**
     * opts: {host, port, secure: 'none'|'explicit'|'explicit-optional'|'implicit', user, password, encoding: 'utf8'|'latin1'|'auto',
     *        timeout, allowPrivate, trustedFingerprint, log(dir, text)}
     */
    constructor(opts) {
        this.opts = opts
        this.protocol = 'ftp'
        this.timeout = opts.timeout || DEFAULT_TIMEOUT_MS
        this.encoding = opts.encoding === 'latin1' ? 'latin1' : 'utf8'
        this.features = new Set()
        this.closed = true
        this.secure = false
        this._buffer = ''
        this._lines = []
        this._responses = []
        this._waiters = []
        this._lock = Promise.resolve()
        this._cwdPath = null
        this.lastUsed = Date.now()
    }

    _log(dir, text) {
        if (this.opts.log) {
            this.opts.log(dir, text)
        }
    }

    async connect() {
        const {opts} = this
        const port = parseInt(opts.port, 10) || (opts.secure === 'implicit' ? 990 : 21)
        this.ip = await resolveHost(opts.host, opts.allowPrivate)
        this.servername = net.isIP(opts.host) ? undefined : opts.host
        this._log('status', `Verbinde mit ${opts.host} (${this.ip}:${port}) ...`)

        let socket
        if (opts.secure === 'implicit') {
            socket = tls.connect({host: this.ip, port, servername: this.servername, rejectUnauthorized: false})
            await waitFor(socket, 'secureConnect', this.timeout, 'TLS-Verbindung')
            this._checkCert(socket)
            this.secure = true
        } else {
            socket = net.connect({host: this.ip, port})
            await waitFor(socket, 'connect', this.timeout, 'Verbindungsaufbau')
        }
        this._attach(socket)
        this.closed = false

        const greeting = await this._response()
        if (greeting.code !== 220) {
            this.close()
            throw new FtpError(greeting.message, 'CONNECT_FAILED')
        }

        if (opts.secure === 'explicit' || opts.secure === 'explicit-optional') {
            const auth = await this.send('AUTH TLS')
            if (auth.code === 234) {
                await this._upgradeControl()
            } else if (opts.secure === 'explicit') {
                this.close()
                throw new FtpError('Der Server unterstützt kein FTP über TLS (AUTH TLS abgelehnt).', 'TLS_NOT_SUPPORTED')
            } else {
                this._log('warn', 'Der Server unterstützt kein TLS - die Verbindung ist unverschlüsselt.')
            }
        }
        if (this.secure) {
            await this.send('PBSZ 0')
            const prot = await this.send('PROT P')
            this.secureData = prot.code >= 200 && prot.code < 300
        }

        const user = opts.user || 'anonymous'
        let login = await this.send('USER ' + user)
        if (login.code === 331) {
            login = await this.send('PASS ' + (opts.password || (user === 'anonymous' ? 'anonymous@' : '')), {secret: true})
        }
        if (login.code === 332) {
            this.close()
            throw new FtpError('Der Server verlangt einen Account (ACCT) - nicht unterstützt.', 'LOGIN_FAILED')
        }
        if (login.code !== 230 && login.code !== 202) {
            this.close()
            throw new FtpError(login.message || 'Anmeldung fehlgeschlagen', 'LOGIN_FAILED')
        }

        const feat = await this.send('FEAT')
        if (feat.code === 211) {
            feat.message.split(/\r?\n/).slice(1, -1).forEach(line => {
                const f = line.trim().split(' ')[0].toUpperCase()
                if (f) {
                    this.features.add(f)
                }
            })
        }
        if (this.opts.encoding !== 'latin1' && this.features.has('UTF8')) {
            await this.send('OPTS UTF8 ON')
        }
        await this.send('TYPE I')
        this._log('status', 'Verbunden' + (this.secure ? ' (TLS)' : ''))
        return this
    }

    _checkCert(socket) {
        const cert = socket.getPeerCertificate()
        if (socket.authorized) {
            return
        }
        const fingerprint = fingerprintOf(cert)
        if (fingerprint && this.opts.trustedFingerprint && fingerprint === String(this.opts.trustedFingerprint).toUpperCase()) {
            return
        }
        socket.destroy()
        throw new FtpError('Das Zertifikat des Servers ist nicht vertrauenswürdig.', 'CERT_UNTRUSTED',
            certDetails(cert, socket.authorizationError))
    }

    async _upgradeControl() {
        const plain = this.socket
        plain.removeAllListeners('data')
        const socket = tls.connect({socket: plain, servername: this.servername, rejectUnauthorized: false})
        await waitFor(socket, 'secureConnect', this.timeout, 'TLS-Aushandlung')
        this._checkCert(socket)
        this.secure = true
        this._attach(socket)
    }

    _attach(socket) {
        this.socket = socket
        socket.setKeepAlive(true, 30000)
        socket.on('data', (chunk) => this._onData(chunk))
        socket.on('error', (err) => {
            this._log('error', err.message)
            this._fail(new FtpError('Verbindung unterbrochen: ' + err.message, 'CONNECTION_LOST'))
        })
        socket.on('close', () => this._fail(new FtpError('Verbindung geschlossen', 'CONNECTION_LOST')))
    }

    _fail(err) {
        if (this.closed && this._waiters.length === 0) {
            return
        }
        this.closed = true
        const waiters = this._waiters
        this._waiters = []
        waiters.forEach(w => {
            clearTimeout(w.timer)
            w.reject(err)
        })
    }

    _onData(chunk) {
        this._buffer += chunk.toString(this.encoding)
        let i
        while ((i = this._buffer.indexOf('\n')) >= 0) {
            const line = this._buffer.substring(0, i).replace(/\r$/, '')
            this._buffer = this._buffer.substring(i + 1)
            this._onLine(line)
        }
    }

    _onLine(line) {
        this._lines.push(line)
        const first = this._lines[0]
        const code = first.substring(0, 3)
        // multi line: "123-..." until "123 ..."
        const done = this._lines.length === 1 ? /^\d{3}(?: |$)/.test(first) : (line.substring(0, 3) === code && line.charAt(3) !== '-' && /^\d{3}/.test(line))
        if (!done) {
            return
        }
        const response = {code: parseInt(code, 10), message: this._lines.join('\n')}
        this._lines = []
        this._log('response', response.message)
        if (response.code === 421) {
            this.closed = true
        }
        const waiter = this._waiters.shift()
        if (waiter) {
            clearTimeout(waiter.timer)
            waiter.resolve(response)
        } else {
            this._responses.push(response)
        }
    }

    _response(timeout) {
        if (this._responses.length) {
            return Promise.resolve(this._responses.shift())
        }
        if (this.closed && this.socket) {
            return Promise.reject(new FtpError('Verbindung geschlossen', 'CONNECTION_LOST'))
        }
        return new Promise((resolve, reject) => {
            const waiter = {resolve, reject}
            waiter.timer = setTimeout(() => {
                this._waiters = this._waiters.filter(w => w !== waiter)
                reject(new FtpError('Zeitüberschreitung: keine Antwort vom Server', 'TIMEOUT'))
                this.close()
            }, timeout || this.timeout)
            this._waiters.push(waiter)
        })
    }

    _write(cmd, secret) {
        if (this.closed) {
            throw new FtpError('Verbindung geschlossen', 'CONNECTION_LOST')
        }
        this._log('command', secret ? cmd.replace(/^(\S+) .*/, '$1 ********') : cmd)
        this.socket.write(Buffer.from(cmd + '\r\n', this.encoding))
    }

    /** sends a command and returns the (final or preliminary) response */
    async send(cmd, options) {
        checkPath(cmd)
        // stale responses (e.g. late answers after an aborted transfer) don't belong to this command
        this._responses = []
        this._write(cmd, options && options.secret)
        return this._response(options && options.timeout)
    }

    /** throws if the response code is not 2xx (or in okCodes) */
    async expect(cmd, okCodes) {
        const res = await this.send(cmd)
        if (okCodes ? okCodes.indexOf(res.code) < 0 : (res.code < 200 || res.code >= 300)) {
            throw new FtpError(res.message.replace(/^\d{3}[ -]/, ''), res.code === 550 ? 'NOT_FOUND' : 'FTP_' + res.code)
        }
        return res
    }

    /** runs fn exclusively on this connection (FTP is strictly sequential) */
    exclusive(fn) {
        const run = this._lock.then(() => {
            this.lastUsed = Date.now()
            return fn()
        })
        this._lock = run.then(() => {
            this.lastUsed = Date.now()
        }, () => {
            this.lastUsed = Date.now()
        })
        return run
    }

    async _openData() {
        let port
        if (this._epsv !== false) {
            const res = await this.send('EPSV')
            const m = res.code === 229 && /\(\s*(.)\1\1(\d+)\1\s*\)/.exec(res.message)
            if (m) {
                port = parseInt(m[2], 10)
            } else {
                this._epsv = false
            }
        }
        if (!port) {
            const res = await this.send('PASV')
            const m = res.code === 227 && /(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)/.exec(res.message)
            if (!m) {
                throw new FtpError('Passiver Modus fehlgeschlagen: ' + res.message, 'PASV_FAILED')
            }
            // the address in the answer is ignored: the data connection goes to the server of the control connection
            port = parseInt(m[5], 10) * 256 + parseInt(m[6], 10)
        }
        let socket = net.connect({host: this.ip, port})
        await waitFor(socket, 'connect', this.timeout, 'Datenverbindung')
        if (this.secureData) {
            const session = this.socket.getSession ? this.socket.getSession() : undefined
            socket = tls.connect({socket, servername: this.servername, session, rejectUnauthorized: false})
            await waitFor(socket, 'secureConnect', this.timeout, 'TLS-Datenverbindung')
            this._checkCert(socket)
        }
        socket.setTimeout(this.timeout * 4)
        socket.on('timeout', () => socket.destroy(new FtpError('Zeitüberschreitung der Datenverbindung', 'TIMEOUT')))
        return socket
    }

    /**
     * Runs a data command. handler(dataSocket, started) returns a promise that resolves when the data part is done,
     * started resolves when the server accepted the command (1xx).
     * Resolves after the data part and the final answer of the server.
     */
    async _transfer(cmd, handler) {
        const data = await this._openData()
        let startResolve
        const started = new Promise(resolve => startResolve = resolve)
        try {
            this._responses = []
            this._write(cmd)
            // the handler is attached before the first answer: some servers send the data immediately
            const handlerPromise = handler(data, started)
            handlerPromise.catch(() => {
            })
            const first = await this._response()
            if (first.code >= 400) {
                data.destroy()
                throw new FtpError(first.message.replace(/^\d{3}[ -]/, ''), first.code === 550 ? 'NOT_FOUND' : 'FTP_' + first.code)
            }
            startResolve()
            // first the data (can take hours for big files - the data socket has its own inactivity timeout),
            // then the final answer (already buffered if the server sent it earlier)
            await handlerPromise
            const final = first.code < 200 ? await this._response() : first
            if (final.code >= 400) {
                throw new FtpError(final.message.replace(/^\d{3}[ -]/, ''), 'FTP_' + final.code)
            }
            return final
        } catch (e) {
            if (!data.destroyed) {
                data.destroy()
            }
            throw e
        }
    }

    async pwd() {
        const res = await this.expect('PWD')
        const m = /"((?:[^"]|"")*)"/.exec(res.message)
        return m ? m[1].replace(/""/g, '"') : '/'
    }

    async _cwd(path) {
        if (this._cwdPath !== path) {
            await this.expect('CWD ' + path)
            this._cwdPath = path
        }
    }

    list(path, options) {
        checkPath(path)
        return this.exclusive(() => this._list(path, options))
    }

    async _list(path, options) {
        const mlsd = this.features.has('MLSD') && !this._noMlsd
        let cmd
        if (mlsd) {
            cmd = 'MLSD ' + path
        } else {
            await this._cwd(path)
            cmd = options && options.showHidden ? 'LIST -a' : 'LIST'
        }
        const chunks = []
        try {
            await this._transfer(cmd, socket => new Promise((resolve, reject) => {
                socket.on('data', c => chunks.push(c))
                socket.on('end', resolve)
                socket.on('close', resolve)
                socket.on('error', reject)
            }))
        } catch (e) {
            // some servers announce MLSD but don't support it properly
            if (mlsd && /^FTP_50\d$/.test(e.code)) {
                this._noMlsd = true
                return this._list(path, options)
            }
            throw e
        }
        const text = Buffer.concat(chunks).toString(this.encoding)
        return parseList(text, mlsd)
    }

    /** streams the file into writable (pipe with backpressure); resolves when everything is written */
    download(path, writable, options = {}) {
        checkPath(path)
        return this.exclusive(async () => {
            if (options.offset > 0) {
                await this.expect('REST ' + options.offset, [350])
            }
            let bytes = 0
            await this._transfer('RETR ' + path, socket => new Promise((resolve, reject) => {
                socket.on('data', c => {
                    bytes += c.length
                    if (options.onProgress) {
                        options.onProgress(bytes)
                    }
                })
                socket.on('error', reject)
                if (options.abortSignal) {
                    options.abortSignal.addEventListener('abort', () => socket.destroy(new FtpError('Abgebrochen', 'ABORTED')), {once: true})
                }
                writable.on('error', err => {
                    socket.destroy(err)
                    reject(err)
                })
                socket.pipe(writable, {end: options.end !== false})
                socket.on('end', resolve)
                socket.on('close', resolve)
            }))
            return bytes
        })
    }

    /** uploads the readable to path (append: APPE, offset: REST + STOR) */
    upload(readable, path, options = {}) {
        checkPath(path)
        return this.exclusive(async () => {
            let cmd = 'STOR '
            if (options.append) {
                cmd = 'APPE '
            } else if (options.offset > 0) {
                await this.expect('REST ' + options.offset, [350])
            }
            let bytes = 0
            await this._transfer(cmd + path, (socket, started) => started.then(() => new Promise((resolve, reject) => {
                readable.on('data', c => {
                    bytes += c.length
                    if (options.onProgress) {
                        options.onProgress(bytes)
                    }
                })
                readable.on('error', err => {
                    socket.destroy(err)
                    reject(err)
                })
                socket.on('error', reject)
                socket.on('close', resolve)
                readable.pipe(socket)
            })))
            return bytes
        })
    }

    size(path) {
        checkPath(path)
        return this.exclusive(async () => {
            const res = await this.send('SIZE ' + path)
            return res.code === 213 ? parseInt(res.message.substring(4), 10) : -1
        })
    }

    mkdir(path) {
        checkPath(path)
        return this.exclusive(() => this.expect('MKD ' + path))
    }

    rmdir(path) {
        checkPath(path)
        return this.exclusive(async () => {
            this._cwdPath = null
            await this.expect('RMD ' + path)
        })
    }

    delete(path) {
        checkPath(path)
        return this.exclusive(() => this.expect('DELE ' + path))
    }

    rename(from, to) {
        checkPath(from)
        checkPath(to)
        return this.exclusive(async () => {
            this._cwdPath = null
            await this.expect('RNFR ' + from, [350])
            await this.expect('RNTO ' + to)
        })
    }

    chmod(path, mode) {
        checkPath(path)
        return this.exclusive(() => this.expect('SITE CHMOD ' + (mode & 0o7777).toString(8) + ' ' + path))
    }

    /** true if path is an existing directory */
    isDir(path) {
        checkPath(path)
        return this.exclusive(async () => {
            const res = await this.send('CWD ' + path)
            if (res.code >= 200 && res.code < 300) {
                this._cwdPath = path
                return true
            }
            return false
        })
    }

    noop() {
        return this.exclusive(() => this.expect('NOOP'))
    }

    close() {
        if (this.socket && !this.closed) {
            try {
                this.socket.write('QUIT\r\n')
            } catch (e) {
            }
        }
        this.closed = true
        if (this.socket) {
            this.socket.end()
            setTimeout(() => this.socket && this.socket.destroy(), 1000).unref()
        }
        this._fail(new FtpError('Verbindung geschlossen', 'CONNECTION_LOST'))
    }
}

/* ------------------------------------------------------------------ SFTP connection (optional, needs ssh2) */

let ssh2Module
let ssh2Loading = null
// async dynamic import - "require" does not exist in ES modules
const loadSsh2 = async () => {
    if (ssh2Module === undefined) {
        if (!ssh2Loading) {
            ssh2Loading = import('ssh2').then(m => {ssh2Module = m.default || m}).catch(() => {ssh2Module = null})
        }
        await ssh2Loading
    }
    return ssh2Module
}
export const sftpAvailable = async () => {
    await loadSsh2()
    return !!ssh2Module
}

const sftpError = (err) => {
    if (err instanceof FtpError) {
        return err
    }
    // ssh2: code 2 = no such file, 3 = permission denied, 4 = failure
    const code = err && err.code === 2 ? 'NOT_FOUND' : err && err.code === 3 ? 'PERMISSION_DENIED' : 'SFTP_ERROR'
    return new FtpError(err && err.message ? err.message : String(err), code)
}

export class SftpConnection {
    constructor(opts) {
        this.opts = opts
        this.protocol = 'sftp'
        this.timeout = opts.timeout || DEFAULT_TIMEOUT_MS
        this.closed = true
        this.secure = true
        this.features = new Set()
        this.lastUsed = Date.now()
        this._lock = Promise.resolve()
    }

    _log(dir, text) {
        if (this.opts.log) {
            this.opts.log(dir, text)
        }
    }

    async connect() {
        await loadSsh2()
        if (!ssh2Module) {
            throw new FtpError('SFTP ist auf diesem Server nicht verfügbar (npm-Paket "ssh2" fehlt).', 'SFTP_UNAVAILABLE')
        }
        const {opts} = this
        const port = parseInt(opts.port, 10) || 22
        this.ip = await resolveHost(opts.host, opts.allowPrivate)
        this._log('status', `Verbinde mit ${opts.host} (${this.ip}:${port}) über SFTP ...`)
        const client = new ssh2Module.Client()
        this.client = client
        let hostKey = null
        await new Promise((resolve, reject) => {
            const fail = (err) => {
                client.removeListener('ready', ready)
                reject(err)
            }
            const ready = () => {
                client.removeListener('error', fail)
                resolve()
            }
            client.once('ready', ready)
            client.once('error', fail)
            client.connect({
                host: this.ip,
                port,
                username: opts.user || 'anonymous',
                password: opts.privateKey ? undefined : opts.password,
                privateKey: opts.privateKey || undefined,
                passphrase: opts.privateKey ? opts.password || undefined : undefined,
                tryKeyboard: !opts.privateKey,
                readyTimeout: this.timeout,
                keepaliveInterval: 20000,
                hostVerifier: (key) => {
                    const fingerprint = 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
                    hostKey = fingerprint
                    return !!opts.trustedFingerprint && opts.trustedFingerprint === fingerprint
                }
            })
            client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
                finish(prompts.map(() => opts.password || ''))
            })
        }).catch(err => {
            if (hostKey && opts.trustedFingerprint !== hostKey) {
                throw new FtpError('Der Host-Schlüssel des Servers ist unbekannt.', 'CERT_UNTRUSTED', {
                    type: 'ssh', fingerprint: hostKey, error: opts.trustedFingerprint ? 'Der Host-Schlüssel hat sich geändert!' : ''
                })
            }
            if (err && err.level === 'client-authentication') {
                throw new FtpError('Anmeldung fehlgeschlagen', 'LOGIN_FAILED')
            }
            throw sftpError(err)
        })
        client.on('error', err => {
            this._log('error', err.message)
            this.closed = true
        })
        client.on('close', () => {
            this.closed = true
        })
        this.sftp = await new Promise((resolve, reject) => client.sftp((err, sftp) => err ? reject(sftpError(err)) : resolve(sftp)))
        this.closed = false
        this._log('status', 'Verbunden (SFTP)')
        return this
    }

    _call(method, ...args) {
        return new Promise((resolve, reject) => {
            this.sftp[method](...args, (err, result) => err ? reject(sftpError(err)) : resolve(result))
        })
    }

    exclusive(fn) {
        const run = this._lock.then(() => {
            this.lastUsed = Date.now()
            return fn()
        })
        this._lock = run.then(() => {
            this.lastUsed = Date.now()
        }, () => {
            this.lastUsed = Date.now()
        })
        return run
    }

    pwd() {
        return this._call('realpath', '.')
    }

    list(path) {
        checkPath(path)
        return this.exclusive(async () => {
            this._log('command', 'readdir ' + path)
            const list = await this._call('readdir', path)
            return list.filter(item => item.filename !== '.' && item.filename !== '..').map(item => {
                const attrs = item.attrs || {}
                const type = attrs.isDirectory && attrs.isDirectory() ? 'dir' : attrs.isSymbolicLink && attrs.isSymbolicLink() ? 'link' : 'file'
                const m = /^\S+\s+\d+\s+(\S+)\s+(\S+)/.exec(item.longname || '')
                return {
                    name: item.filename,
                    type,
                    size: attrs.size || 0,
                    modified: attrs.mtime ? attrs.mtime * 1000 : null,
                    mode: attrs.mode !== undefined ? attrs.mode & 0o777 : null,
                    owner: m ? m[1] : String(attrs.uid !== undefined ? attrs.uid : ''),
                    group: m ? m[2] : String(attrs.gid !== undefined ? attrs.gid : '')
                }
            })
        })
    }

    download(path, writable, options = {}) {
        checkPath(path)
        return this.exclusive(() => new Promise((resolve, reject) => {
            this._log('command', 'get ' + path)
            const stream = this.sftp.createReadStream(path, {start: options.offset > 0 ? options.offset : 0})
            let bytes = 0
            stream.on('data', c => {
                bytes += c.length
                if (options.onProgress) {
                    options.onProgress(bytes)
                }
            })
            stream.on('error', err => reject(sftpError(err)))
            writable.on('error', err => {
                stream.destroy()
                reject(err)
            })
            if (options.abortSignal) {
                options.abortSignal.addEventListener('abort', () => stream.destroy(new FtpError('Abgebrochen', 'ABORTED')), {once: true})
            }
            stream.on('end', () => resolve(bytes))
            stream.pipe(writable, {end: options.end !== false})
        }))
    }

    upload(readable, path, options = {}) {
        checkPath(path)
        return this.exclusive(() => new Promise((resolve, reject) => {
            this._log('command', 'put ' + path)
            const streamOptions = options.append ? {flags: 'a'} : options.offset > 0 ? {flags: 'r+', start: options.offset} : {flags: 'w'}
            const stream = this.sftp.createWriteStream(path, streamOptions)
            let bytes = 0
            readable.on('data', c => {
                bytes += c.length
                if (options.onProgress) {
                    options.onProgress(bytes)
                }
            })
            readable.on('error', err => {
                stream.destroy()
                reject(err)
            })
            stream.on('error', err => reject(sftpError(err)))
            stream.on('close', () => resolve(bytes))
            readable.pipe(stream)
        }))
    }

    size(path) {
        checkPath(path)
        return this.exclusive(() => this._call('stat', path).then(s => s.size, () => -1))
    }

    mkdir(path) {
        checkPath(path)
        return this.exclusive(() => this._call('mkdir', path))
    }

    rmdir(path) {
        checkPath(path)
        return this.exclusive(() => this._call('rmdir', path))
    }

    delete(path) {
        checkPath(path)
        return this.exclusive(() => this._call('unlink', path))
    }

    rename(from, to) {
        checkPath(from)
        checkPath(to)
        return this.exclusive(() => this._call('rename', from, to))
    }

    chmod(path, mode) {
        checkPath(path)
        return this.exclusive(() => this._call('chmod', path, mode & 0o7777))
    }

    isDir(path) {
        checkPath(path)
        return this.exclusive(() => this._call('stat', path).then(s => s.isDirectory(), () => false))
    }

    noop() {
        return this.exclusive(() => this._call('realpath', '.'))
    }

    close() {
        this.closed = true
        if (this.client) {
            try {
                this.client.end()
            } catch (e) {
            }
        }
    }
}

/* ------------------------------------------------------------------ operations on top of a connection */

export const createConnection = (opts) => opts.protocol === 'sftp' ? new SftpConnection(opts) : new FtpConnection(opts)

/** mkdir -p */
export const mkdirs = async (conn, path) => {
    checkPath(path)
    if (path === '/' || await conn.isDir(path)) {
        return
    }
    const parts = path.split('/').filter(Boolean)
    let current = path.startsWith('/') ? '' : '.'
    for (let i = 0; i < parts.length; i++) {
        current += '/' + parts[i]
        if (!await conn.isDir(current)) {
            await conn.mkdir(current)
        }
    }
}

/**
 * all files below path: [{path, rel, size, modified}] and the directories (dirs, deepest last)
 */
export const walk = async (conn, path, options = {}) => {
    const max = options.maxEntries || MAX_WALK_ENTRIES
    const files = [], dirs = []
    const queue = [{path, rel: options.rel !== undefined ? options.rel : baseName(path)}]
    let count = 0
    while (queue.length) {
        const dir = queue.shift()
        dirs.push(dir)
        const entries = await conn.list(dir.path, options)
        for (const e of entries) {
            if (++count > max) {
                throw new FtpError(`Zu viele Einträge (mehr als ${max}).`, 'TOO_MANY')
            }
            const item = {path: joinPath(dir.path, e.name), rel: dir.rel ? dir.rel + '/' + e.name : e.name, size: e.size, modified: e.modified}
            if (e.type === 'dir') {
                queue.push(item)
            } else {
                files.push(item)
            }
        }
    }
    return {files, dirs}
}

/** deletes a file or a directory with everything in it */
export const deleteRecursive = async (conn, path, isDir, onProgress) => {
    checkPath(path)
    if (path === '/' || path === '') {
        throw new FtpError('Das Wurzelverzeichnis kann nicht gelöscht werden.', 'INVALID_PATH')
    }
    if (!isDir) {
        await conn.delete(path)
        return 1
    }
    const {files, dirs} = await walk(conn, path, {rel: '', showHidden: true})
    let n = 0
    for (const f of files) {
        await conn.delete(f.path)
        n++
        if (onProgress) {
            onProgress(n)
        }
    }
    for (let i = dirs.length - 1; i >= 0; i--) {
        await conn.rmdir(dirs[i].path)
        n++
    }
    return n
}

/* ------------------------------------------------------------------ sessions & pool */

const sessions = new Map()

const isConnectionError = (e) => e && (e.code === 'CONNECTION_LOST' || e.code === 'TIMEOUT' || e.code === 'ECONNRESET' || e.code === 'EPIPE')

const sessionLog = (session) => (type, text) => {
    session.logSeq++
    session.log.push({seq: session.logSeq, time: Date.now(), type, text: String(text).substring(0, 2000)})
    if (session.log.length > LOG_SIZE) {
        session.log.splice(0, session.log.length - LOG_SIZE)
    }
}

const openConnection = async (session) => {
    const conn = createConnection(Object.assign({}, session.params, {log: sessionLog(session)}))
    await conn.connect()
    return conn
}

const closeSession = (session) => {
    sessions.delete(session.id)
    if (session.control) {
        session.control.close()
    }
    session.idle.forEach(c => c.close())
    session.idle = []
    session.closed = true
}

let reaper
const startReaper = () => {
    if (reaper) {
        return
    }
    reaper = setInterval(() => {
        const now = Date.now()
        sessions.forEach(session => {
            if (now - session.lastUsed > IDLE_SESSION_MS && session.busy === 0) {
                closeSession(session)
                return
            }
            if (session.control && now - session.control.lastUsed > IDLE_CONNECTION_MS) {
                session.control.close()
                session.control = null
            }
            session.idle = session.idle.filter(c => {
                if (c.closed || now - c.lastUsed > IDLE_CONNECTION_MS) {
                    c.close()
                    return false
                }
                return true
            })
        })
        if (sessions.size === 0) {
            clearInterval(reaper)
            reaper = null
        }
    }, 15000)
    reaper.unref()
}

/**
 * Opens a session (the first connection checks the login). params: connection options (see FtpConnection / SftpConnection)
 */
export const createSession = async ({userId, params}) => {
    const session = {
        id: crypto.randomBytes(18).toString('hex'),
        userId: String(userId),
        params: Object.assign({}, params),
        lastUsed: Date.now(),
        maxConnections: Math.max(1, Math.min(MAX_CONNECTIONS, parseInt(params.maxConnections, 10) || 3)),
        control: null,
        idle: [],
        busy: 0,
        waiting: [],
        log: [],
        logSeq: 0
    }
    session.control = await openConnection(session)
    session.home = await session.control.pwd().catch(() => '/')
    session.features = Array.from(session.control.features)
    session.secure = session.control.secure

    // limit the sessions per user (oldest first)
    const own = Array.from(sessions.values()).filter(s => s.userId === session.userId).sort((a, b) => a.lastUsed - b.lastUsed)
    while (own.length >= MAX_SESSIONS_PER_USER) {
        closeSession(own.shift())
    }
    sessions.set(session.id, session)
    startReaper()
    return session
}

export const getSession = (id, userId) => {
    const session = id && sessions.get(String(id))
    if (!session || session.userId !== String(userId)) {
        throw new FtpError('Die Verbindung ist abgelaufen.', 'NO_SESSION')
    }
    session.lastUsed = Date.now()
    return session
}

export const endSession = (id, userId) => {
    const session = sessions.get(String(id))
    if (session && session.userId === String(userId)) {
        closeSession(session)
    }
}

const ensureAlive = async (session, conn) => {
    if (!conn || conn.closed) {
        return false
    }
    if (Date.now() - conn.lastUsed > NOOP_CHECK_AFTER_MS) {
        try {
            await conn.noop()
        } catch (e) {
            conn.close()
            return false
        }
    }
    return true
}

/** runs fn(conn) on the control connection of the session (reconnects if needed, retries once if the connection was lost) */
export const withControl = async (session, fn) => {
    for (let attempt = 0; ; attempt++) {
        if (!await ensureAlive(session, session.control)) {
            session.control = await openConnection(session)
        }
        try {
            return await fn(session.control)
        } catch (e) {
            if (attempt === 0 && isConnectionError(e) && !(e.details && e.details.dataStarted)) {
                session.control.close()
                session.control = null
                continue
            }
            throw e
        } finally {
            session.lastUsed = Date.now()
        }
    }
}

const acquireTransfer = async (session) => {
    while (session.busy >= session.maxConnections) {
        await new Promise(resolve => session.waiting.push(resolve))
    }
    session.busy++
    while (session.idle.length) {
        const conn = session.idle.pop()
        if (await ensureAlive(session, conn)) {
            return conn
        }
    }
    try {
        return await openConnection(session)
    } catch (e) {
        releaseTransfer(session, null)
        throw e
    }
}

const releaseTransfer = (session, conn) => {
    session.busy--
    session.lastUsed = Date.now()
    if (conn && !conn.closed) {
        if (session.closed) {
            conn.close()
        } else {
            session.idle.push(conn)
        }
    }
    const next = session.waiting.shift()
    if (next) {
        next()
    }
}

/** runs fn(conn) on a transfer connection of the session (at most maxConnections at the same time) */
export const withTransfer = async (session, fn) => {
    const conn = await acquireTransfer(session)
    let ok = false
    try {
        const result = await fn(conn)
        ok = true
        return result
    } finally {
        if (!ok) {
            // the state of the connection after a failed / aborted transfer is unclear
            conn.close()
        }
        releaseTransfer(session, ok ? conn : null)
    }
}

// already compressed formats are stored in a zip, not deflated again
const STORE_EXTENSIONS = /\.(zip|gz|tgz|bz2|xz|7z|rar|jpe?g|png|gif|webp|avif|heic|mp[34]|m4a|m4v|mov|avi|mkv|webm|ogg|flac|pdf|docx|xlsx|pptx|woff2?)$/i

/**
 * Streams the items ([{path, type}]) as zip into output (e.g. the http response). Uses one transfer connection.
 * Files that can't be read are listed in "_errors.txt" in the zip.
 */
export const zipToStream = async (session, items, output, options = {}) => {
    const {ZipArchive} = await import('archiver')
    const archive = new ZipArchive({zlib: {level: 1}})
    const errors = []
    const finished = new Promise((resolve, reject) => {
        archive.on('error', reject)
        output.on('close', resolve)
        output.on('finish', resolve)
    })
    archive.pipe(output)
    await withTransfer(session, async conn => {
        const addFile = async (path, name, modified) => {
            if (options.abortSignal && options.abortSignal.aborted) {
                throw new FtpError('Abgebrochen', 'ABORTED')
            }
            const {PassThrough} = await import('stream')
            const pass = new PassThrough()
            archive.append(pass, {name, date: modified ? new Date(modified) : new Date(), store: STORE_EXTENSIONS.test(name)})
            try {
                await conn.download(path, pass, {abortSignal: options.abortSignal})
            } catch (e) {
                if (!pass.writableEnded) {
                    pass.end()
                }
                // the file can't be read (permissions, vanished ...) - the connection is still fine
                if (e.code === 'NOT_FOUND' || /^FTP_5\d\d$/.test(e.code) || e.code === 'PERMISSION_DENIED') {
                    errors.push(name + ': ' + e.message)
                } else {
                    throw e
                }
            }
        }
        for (const item of items) {
            checkPath(item.path)
            if (item.type === 'dir') {
                const {files} = await walk(conn, item.path, {showHidden: true})
                for (const f of files) {
                    await addFile(f.path, f.rel, f.modified)
                }
            } else {
                await addFile(item.path, baseName(item.path), item.modified)
            }
        }
    })
    if (errors.length) {
        archive.append(Buffer.from(errors.join('\r\n'), 'utf8'), {name: '_errors.txt'})
    }
    await archive.finalize()
    await finished
    return errors
}

export const sessionLogSince = (session, seq) => (session.log || []).filter(l => l.seq > (seq || 0))

export const sessionInfo = (session) => ({
    session: session.id,
    home: session.home,
    protocol: session.params.protocol || 'ftp',
    secure: !!session.secure,
    features: session.features || []
})

/* ------------------------------------------------------------------ password encryption (stored config) */

const keyFor = (secret) => crypto.createHash('sha256').update(String(secret) + '#lunuc-ftp-client').digest()

export const encryptSecret = (text, secret) => {
    if (!text) {
        return ''
    }
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(secret), iv)
    const ct = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()])
    return 'v1:' + iv.toString('base64') + ':' + cipher.getAuthTag().toString('base64') + ':' + ct.toString('base64')
}

export const decryptSecret = (value, secret) => {
    if (!value || typeof value !== 'string' || !value.startsWith('v1:')) {
        return ''
    }
    try {
        const [, iv, tag, ct] = value.split(':')
        const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(secret), Buffer.from(iv, 'base64'))
        decipher.setAuthTag(Buffer.from(tag, 'base64'))
        return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8')
    } catch (e) {
        return ''
    }
}
