/**
 * Minimal zip reader / writer without dependencies (deflate and store, no zip64, no encryption).
 * Reads the zips of the lunuc server (adm-zip) and writes zips adm-zip can read.
 */
import zlib from 'zlib'

const CRC_TABLE = (() => {
    const table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
        let c = n
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
        }
        table[n] = c >>> 0
    }
    return table
})()

export const crc32 = (buf) => {
    let crc = 0xFFFFFFFF
    for (let i = 0; i < buf.length; i++) {
        crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8)
    }
    return (crc ^ 0xFFFFFFFF) >>> 0
}

const UTF8_FLAG = 0x0800

/**
 * @param files [{path, content: Buffer | string}]
 * @returns Buffer
 */
export const createZip = (files) => {
    const locals = [], centrals = []
    let offset = 0
    for (const file of files) {
        const name = Buffer.from(file.path, 'utf8')
        const data = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8')
        const deflated = zlib.deflateRawSync(data)
        const stored = deflated.length >= data.length
        const body = stored ? data : deflated
        const crc = crc32(data)

        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)
        local.writeUInt16LE(20, 4)
        local.writeUInt16LE(UTF8_FLAG, 6)
        local.writeUInt16LE(stored ? 0 : 8, 8)
        local.writeUInt32LE(0, 10) // time, date
        local.writeUInt32LE(crc, 14)
        local.writeUInt32LE(body.length, 18)
        local.writeUInt32LE(data.length, 22)
        local.writeUInt16LE(name.length, 26)
        local.writeUInt16LE(0, 28)
        locals.push(local, name, body)

        const central = Buffer.alloc(46)
        central.writeUInt32LE(0x02014b50, 0)
        central.writeUInt16LE(20, 4)
        central.writeUInt16LE(20, 6)
        central.writeUInt16LE(UTF8_FLAG, 8)
        central.writeUInt16LE(stored ? 0 : 8, 10)
        central.writeUInt32LE(0, 12)
        central.writeUInt32LE(crc, 16)
        central.writeUInt32LE(body.length, 20)
        central.writeUInt32LE(data.length, 24)
        central.writeUInt16LE(name.length, 28)
        central.writeUInt32LE(offset, 42)
        centrals.push(central, name)

        offset += local.length + name.length + body.length
    }
    const centralDir = Buffer.concat(centrals)
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(files.length, 8)
    end.writeUInt16LE(files.length, 10)
    end.writeUInt32LE(centralDir.length, 12)
    end.writeUInt32LE(offset, 16)
    return Buffer.concat([...locals, centralDir, end])
}

/**
 * @returns [{path, content: Buffer}] - files only, paths with "/"
 */
export const readZip = (buf) => {
    let end = -1
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xFFFF); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            end = i
            break
        }
    }
    if (end < 0) {
        throw new Error('not a zip file')
    }
    const count = buf.readUInt16LE(end + 10)
    let pos = buf.readUInt32LE(end + 16)
    const files = []
    for (let i = 0; i < count; i++) {
        if (buf.readUInt32LE(pos) !== 0x02014b50) {
            throw new Error('invalid zip (central directory)')
        }
        const method = buf.readUInt16LE(pos + 10)
        const compressedSize = buf.readUInt32LE(pos + 20)
        const nameLength = buf.readUInt16LE(pos + 28)
        const extraLength = buf.readUInt16LE(pos + 30)
        const commentLength = buf.readUInt16LE(pos + 32)
        const localOffset = buf.readUInt32LE(pos + 42)
        const name = buf.toString('utf8', pos + 46, pos + 46 + nameLength).replace(/\\/g, '/')
        pos += 46 + nameLength + extraLength + commentLength

        if (name.endsWith('/')) continue
        if (name.startsWith('/') || name.split('/').some(s => s === '..')) {
            throw new Error(`invalid path in zip: ${name}`)
        }
        const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28)
        const raw = buf.subarray(dataStart, dataStart + compressedSize)
        let content
        if (method === 0) {
            content = Buffer.from(raw)
        } else if (method === 8) {
            content = zlib.inflateRawSync(raw)
        } else {
            throw new Error(`unsupported compression in zip: ${name}`)
        }
        files.push({path: name, content})
    }
    return files
}
