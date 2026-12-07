import fs from 'fs'
import {createSimpleEtag} from './etag.mjs'

/**
 * manifest.json of a hostrule (fileMapping '/manifest.json', e.g. written by system/hostrules) with
 * defaults for the values browsers need to install the site as an app. A manifest without
 * start_url / display / scope is not installable as standalone app (Chrome, Android).
 * Values of the file always have priority
 */
export const MANIFEST_DEFAULTS = {
    start_url: '/',
    display: 'standalone',
    scope: '/'
}

export const applyManifestDefaults = (manifest) => {
    const result = {...manifest}
    for (const key in MANIFEST_DEFAULTS) {
        if (result[key] === undefined || result[key] === null || result[key] === '') {
            result[key] = MANIFEST_DEFAULTS[key]
        }
    }
    return result
}

// generated json per file, valid as long as mtime and size of the file are the same
const manifestCache = new Map()

const buildManifest = async (filename) => {
    let stat
    try {
        stat = await fs.promises.stat(filename)
    } catch (e) {
        return null
    }
    if (!stat.isFile()) {
        return null
    }
    const cached = manifestCache.get(filename)
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        return cached
    }
    let manifest
    try {
        manifest = JSON.parse(await fs.promises.readFile(filename, 'utf8'))
    } catch (e) {
        // invalid json -> sent as it is by the normal file handling
        return null
    }
    if (!manifest || manifest.constructor !== Object) {
        return null
    }
    const content = JSON.stringify(applyManifestDefaults(manifest), null, 2)
    const entry = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        mtime: stat.mtime,
        content,
        etag: `"${createSimpleEtag({content})}"`
    }
    manifestCache.set(filename, entry)
    return entry
}

// sends the manifest with defaults. false if the file is missing or no valid json object
export const sendManifestWithDefaults = async (req, res, {filename, headers = {}, cacheControl}) => {
    const entry = await buildManifest(filename)
    if (!entry) {
        return false
    }
    if (req.headers['if-none-match'] === entry.etag) {
        res.writeHead(304, {
            'ETag': entry.etag,
            'Cache-Control': headers['Cache-Control'] || cacheControl,
            'Last-Modified': entry.mtime.toUTCString()
        })
        res.end()
        return true
    }
    res.writeHead(200, {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Cache-Control': cacheControl,
        'Last-Modified': entry.mtime.toUTCString(),
        'ETag': entry.etag,
        'Content-Length': Buffer.byteLength(entry.content),
        ...headers
    })
    res.end(req.method === 'HEAD' ? undefined : entry.content)
    return true
}
