/*
 * FTP client (extensions/ftp/ftpClient.mjs, used by the CmsPage system/ftp): listing parsers, paths, password encryption.
 */
import assert from 'node:assert'
import {
    parseUnixLine, parseMlsdLine, parseDosLine, parseList, joinPath, parentPath, baseName, checkPath,
    encryptSecret, decryptSecret
} from '../../extensions/ftp/ftpClient.mjs'

const NOW = Date.UTC(2026, 11, 8, 12, 0)

describe('ftp client', () => {

    it('parses unix listings', () => {
        let e = parseUnixLine('drwxr-xr-x    5 www-data www-data     4096 Nov 30 14:02 public_html', NOW)
        assert.deepStrictEqual([e.name, e.type, e.size, e.mode, e.owner, e.group], ['public_html', 'dir', 4096, 0o755, 'www-data', 'www-data'])
        assert.strictEqual(new Date(e.modified).toISOString(), '2026-11-30T14:02:00.000Z')

        e = parseUnixLine('-rw-r--r--    1 1001     1001       123456 Mar  3  2021 backup file.zip', NOW)
        assert.deepStrictEqual([e.name, e.type, e.size, e.mode], ['backup file.zip', 'file', 123456, 0o644])
        assert.strictEqual(new Date(e.modified).toISOString(), '2021-03-03T00:00:00.000Z')

        // date without year in the future -> last year
        e = parseUnixLine('lrwxrwxrwx    1 root     root            11 Dec 24 10:00 www -> public_html', NOW)
        assert.deepStrictEqual([e.name, e.type, e.target, new Date(e.modified).getUTCFullYear()], ['www', 'link', 'public_html', 2025])

        e = parseUnixLine('-rw-r--r--   1 ftp ftp  42 2024-05-06 07:08 a.txt', NOW)
        assert.strictEqual(new Date(e.modified).toISOString(), '2024-05-06T07:08:00.000Z')

        assert.strictEqual(parseUnixLine('drwxr-xr-x    2 a b 4096 Jan  1 00:00 .', NOW), null)
    })

    it('parses mlsd listings', () => {
        let e = parseMlsdLine('type=file;size=2048;modify=20240102030405;UNIX.mode=0644;UNIX.owner=web;perm=adfrw; index.html')
        assert.deepStrictEqual([e.name, e.type, e.size, e.mode, e.owner], ['index.html', 'file', 2048, 0o644, 'web'])
        assert.strictEqual(new Date(e.modified).toISOString(), '2024-01-02T03:04:05.000Z')

        e = parseMlsdLine('type=dir;modify=20240102030405.123; with space dir')
        assert.deepStrictEqual([e.name, e.type], ['with space dir', 'dir'])
        assert.strictEqual(parseMlsdLine('type=cdir;modify=20240102030405; .'), null)

        e = parseMlsdLine('type=OS.unix=slink:/var/www;modify=20240102030405; link')
        assert.deepStrictEqual([e.name, e.type, e.target], ['link', 'link', '/var/www'])
    })

    it('parses windows listings', () => {
        let e = parseDosLine('10-27-20  03:04PM       <DIR>          folder name')
        assert.deepStrictEqual([e.name, e.type], ['folder name', 'dir'])
        assert.strictEqual(new Date(e.modified).toISOString(), '2020-10-27T15:04:00.000Z')
        e = parseDosLine('01-02-2021  12:05AM              1234 file.txt')
        assert.deepStrictEqual([e.name, e.type, e.size, new Date(e.modified).getUTCHours()], ['file.txt', 'file', 1234, 0])
    })

    it('skips the total line and keeps the order', () => {
        const list = parseList('total 8\r\ndrwxr-xr-x 2 a b 4096 Jan  1 2020 x\r\n-rw-r--r-- 1 a b 1 Jan  1 2020 y\r\n', false, NOW)
        assert.deepStrictEqual(list.map(e => e.name), ['x', 'y'])
    })

    it('handles paths and refuses line breaks (command injection)', () => {
        assert.strictEqual(joinPath('/', 'a'), '/a')
        assert.strictEqual(joinPath('/a/', 'b'), '/a/b')
        assert.strictEqual(parentPath('/a/b'), '/a')
        assert.strictEqual(parentPath('/a'), '/')
        assert.strictEqual(baseName('/a/b.txt'), 'b.txt')
        assert.throws(() => checkPath('/a\r\nDELE x'), e => e.code === 'INVALID_PATH')
    })

    it('encrypts stored passwords', () => {
        const enc = encryptSecret('geheim äöü', 'secret')
        assert.ok(enc.startsWith('v1:'))
        assert.ok(enc.indexOf('geheim') < 0)
        assert.strictEqual(decryptSecret(enc, 'secret'), 'geheim äöü')
        assert.strictEqual(decryptSecret(enc, 'other'), '')
        assert.strictEqual(encryptSecret('', 'secret'), '')
    })
})
