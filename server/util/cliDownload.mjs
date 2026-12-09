/**
 * Installation of the lunuc cli from this server (extension accesstoken):
 *
 *   curl -fsSL https://<host>/cli.sh | sh
 *
 * /cli.sh              installer, static_template/cli.sh (the host of the request is filled in)
 * /cli/lunuc.tar.gz    the cli (folder cli/ of this installation), so the cli always matches the server
 */
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import {isHeadRequest} from './file.mjs'
import {isExtensionEnabled} from '../../gensrc/extensions-private.mjs'

export const CLI_TARBALL_URL = '/cli/lunuc.tar.gz'

const CLI_DIR = path.join(path.resolve(), 'cli')
// what the tarball contains (relative to cli/)
const CLI_CONTENT = ['package.json', 'README.md', 'bin', 'lib']

export const isCliRequest = (pathname) => pathname === CLI_TARBALL_URL && isExtensionEnabled('accesstoken')


// ─── tarball ─────────────────────────────────────────────────────────────────────────────────
const listFiles = (rel, result = []) => {
    const abs = path.join(CLI_DIR, rel)
    if (!fs.existsSync(abs)) return result
    const stat = fs.statSync(abs)
    if (stat.isDirectory()) {
        fs.readdirSync(abs).filter(n => !n.startsWith('.')).sort().forEach(n => listFiles(rel + '/' + n, result))
    } else if (stat.isFile()) {
        result.push(rel)
    }
    return result
}

const octal = (value, length) => value.toString(8).padStart(length - 1, '0') + '\0'

// ustar header (names below 100 characters)
const tarHeader = (name, size, mode) => {
    const header = Buffer.alloc(512)
    header.write(name, 0, 100, 'utf8')
    header.write(octal(mode, 8), 100)
    header.write(octal(0, 8), 108)
    header.write(octal(0, 8), 116)
    header.write(octal(size, 12), 124)
    header.write(octal(Math.floor(Date.now() / 1000), 12), 136)
    header.write('        ', 148) // checksum placeholder
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    let sum = 0
    for (const byte of header) sum += byte
    header.write(octal(sum, 7) + ' ', 148)
    return header
}

let cachedTarball = null

// built once per process (the cli only changes with an update of lunuc, which restarts the server)
const getTarball = () => {
    if (!cachedTarball) {
        const parts = []
        for (const rel of CLI_CONTENT.flatMap(name => listFiles(name))) {
            const content = fs.readFileSync(path.join(CLI_DIR, rel))
            parts.push(tarHeader(rel, content.length, rel.startsWith('bin/') ? 0o755 : 0o644), content)
            const padding = (512 - content.length % 512) % 512
            if (padding) parts.push(Buffer.alloc(padding))
        }
        parts.push(Buffer.alloc(1024))
        cachedTarball = zlib.gzipSync(Buffer.concat(parts), {level: 9})
    }
    return cachedTarball
}


export const sendCli = (req, res) => {
    const tarball = getTarball()
    res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': tarball.length,
        'Content-Disposition': 'attachment; filename=lunuc-cli.tar.gz',
        'Cache-Control': 'no-cache'
    })
    res.end(isHeadRequest(req) ? undefined : tarball)
}
