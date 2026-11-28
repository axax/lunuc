'use strict'
/**
 * Require hook that compiles the api code with babel (babel.config.json, env "api") - replaces @babel/register.
 *
 * Why: @babel/register 8 deletes every cache entry older than 24 hours at startup. The api normally runs
 * for days, so practically every restart compiled the whole code again (~500 files, 15-30s).
 *
 * Same options as @babel/register (envName, caller, cwd, sourceRoot), but a cache without expiry:
 *   local_tmp/babel-cache/<xx>/<sha1>.js (+ .map)   key: file path + mtime + size + config fingerprint
 *   the source map is only read when an error stack is built
 * config fingerprint: babel version, babel.config.json, package-lock.json, node major version, env
 *
 * - warmCache(dirs): compiles all files into the cache in advance (shell/start.sh after the build,
 *   while the old api is still running) -> the restart finds everything compiled
 * - unused entries (no hit for CACHE_MAX_AGE_DAYS) are deleted in the background
 * - LUNUC_BABEL_REGISTER=babel uses @babel/register as before
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ROOT_DIR = path.resolve()
const CACHE_DIR = path.join(ROOT_DIR, 'local_tmp', 'babel-cache')
const CACHE_MAX_AGE_DAYS = 30
const PRUNE_DELAY_MS = 5 * 60 * 1000
// fixed like before in api/index.cjs (envName: 'api'), independent of BABEL_ENV
const ENV_NAME = 'api'
const NODE_MODULES_RE = /[\\/]node_modules[\\/]/

let babel = null
const getBabel = () => {
    if (!babel) {
        const core = require('@babel/core')
        babel = core.default || core
    }
    return babel
}

const readOrEmpty = file => {
    try {
        return fs.readFileSync(file)
    } catch (e) {
        return ''
    }
}

// everything that changes the output of babel for an unchanged source file
let fingerprint = null
const getFingerprint = () => {
    if (!fingerprint) {
        fingerprint = crypto.createHash('sha1')
            .update(String(getBabel().version)).update('\0')
            .update(readOrEmpty(path.join(ROOT_DIR, 'babel.config.json'))).update('\0')
            .update(readOrEmpty(path.join(ROOT_DIR, 'package-lock.json'))).update('\0')
            // preset-env targets "node": "current"
            .update(process.versions.node.split('.')[0]).update('\0')
            .update(ENV_NAME)
            .digest('hex')
    }
    return fingerprint
}

const cacheFile = (filename, stat) => {
    const key = crypto.createHash('sha1')
        .update(getFingerprint()).update('\0')
        .update(filename).update('\0')
        .update(String(stat.mtimeMs)).update('\0')
        .update(String(stat.size))
        .digest('hex')
    return path.join(CACHE_DIR, key.slice(0, 2), key + '.js')
}

// same options as @babel/register (lib/worker/index.js: setOptions / transform)
const transformOptions = filename => ({
    envName: ENV_NAME,
    cwd: ROOT_DIR,
    sourceRoot: path.dirname(filename) + path.sep,
    filename,
    caller: {
        name: '@babel/register',
        supportsStaticESM: false,
        supportsDynamicImport: false,
        supportsExportNamespaceFrom: false
    },
    sourceMaps: true,
    ast: false
})

const writeAtomic = (file, content) => {
    const tmp = file + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, content)
    fs.renameSync(tmp, file)
}

// map first: an existing .js means the entry is complete
const writeCache = (file, code, map) => {
    try {
        fs.mkdirSync(path.dirname(file), {recursive: true})
        if (map) writeAtomic(file + '.map', JSON.stringify(map))
        writeAtomic(file, code)
    } catch (e) {
        // the cache is optional
    }
}

const stats = {hits: 0, compiled: 0, compileMs: 0}
const usedCacheFiles = []

/*
 css-modules-transform (babel.config.json) reads imported .css/.less files while compiling: their
 mtimes are stored in a first line of the cache entry, a changed stylesheet compiles the file again
 */
const DEPS_PREFIX = '//@lunuc-deps '
const STYLE_IMPORT_RE = /(?:from\s+|import\s+|require\(\s*)['"](\.{1,2}\/[^'"]+\.(?:less|css))['"]/g
const styleDeps = (filename, source) => {
    const deps = []
    for (const match of source.matchAll(STYLE_IMPORT_RE)) {
        const dep = path.resolve(path.dirname(filename), match[1])
        try {
            deps.push([dep, fs.statSync(dep).mtimeMs])
        } catch (e) {
            deps.push([dep, 0])
        }
    }
    return deps
}
const depsUnchanged = deps => deps.every(([dep, mtime]) => {
    try {
        return fs.statSync(dep).mtimeMs === mtime
    } catch (e) {
        return mtime === 0
    }
})

/** returns {code, file} for a source file, from the cache or compiled (file: cache file) */
const compileFile = (filename, code) => {
    const file = cacheFile(filename, fs.statSync(filename))
    try {
        let cached = fs.readFileSync(file, 'utf8')
        let valid = true
        if (cached.startsWith(DEPS_PREFIX)) {
            const newline = cached.indexOf('\n')
            valid = depsUnchanged(JSON.parse(cached.slice(DEPS_PREFIX.length, newline)))
            cached = cached.slice(newline + 1)
        }
        if (valid) {
            stats.hits++
            usedCacheFiles.push(file)
            return {code: cached, file}
        }
    } catch (e) {
        // not cached yet
    }
    const start = Date.now()
    const source = code ?? fs.readFileSync(filename, 'utf8')
    const result = getBabel().transformSync(source, transformOptions(filename))
    stats.compileMs += Date.now() - start
    stats.compiled++
    if (!result) return {code: source, file: null}
    const deps = styleDeps(filename, source)
    writeCache(file, (deps.length ? DEPS_PREFIX + JSON.stringify(deps) + '\n' : '') + result.code, result.map)
    return {code: result.code, file}
}

// source maps for stack traces: loaded only when an error stack is built
const sourceMapFiles = Object.create(null)
let sourceMapSupportInstalled = false
const installSourceMapSupport = () => {
    if (sourceMapSupportInstalled) return
    sourceMapSupportInstalled = true
    require('@cspotcode/source-map-support').install({
        handleUncaughtExceptions: false,
        environment: 'node',
        retrieveSourceMap(filename) {
            const file = sourceMapFiles[filename]
            if (!file) return null
            try {
                return {url: null, map: JSON.parse(fs.readFileSync(file + '.map', 'utf8'))}
            } catch (e) {
                return null
            }
        }
    })
}

/** deletes cache entries that had no hit for CACHE_MAX_AGE_DAYS (mtime is updated on every hit) */
const pruneCache = () => {
    const now = new Date()
    for (const file of usedCacheFiles.splice(0)) {
        fs.utimes(file, now, now, () => {
        })
        fs.utimes(file + '.map', now, now, () => {
        })
    }
    const maxAge = Date.now() - CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000
    fs.readdir(CACHE_DIR, (err, dirs) => {
        if (err) return
        for (const dir of dirs) {
            const sub = path.join(CACHE_DIR, dir)
            fs.readdir(sub, (err, files) => {
                if (err) return
                for (const name of files) {
                    const file = path.join(sub, name)
                    // a .map belongs to its .js: deleted together with it
                    if (!name.endsWith('.js')) continue
                    fs.stat(file, (err, stat) => {
                        if (!err && stat.mtimeMs < maxAge) {
                            fs.unlink(file, () => {
                            })
                            fs.unlink(file + '.map', () => {
                            })
                        }
                    })
                }
            })
        }
    })
}

const register = () => {
    if (process.env.LUNUC_BABEL_REGISTER === 'babel') {
        const babelRegister = require('@babel/register')
        ;(babelRegister.default || babelRegister)({envName: ENV_NAME, ignore: [NODE_MODULES_RE]})
        return
    }
    // read by the startup log in api/server.mjs
    globalThis.__babelRegisterStats = stats
    const pirates = require('pirates')
    pirates.addHook((code, filename) => {
        const result = compileFile(filename, code)
        if (result.file) {
            sourceMapFiles[filename] = result.file
            installSourceMapSupport()
        }
        return result.code
    }, {
        exts: ['.js', '.jsx', '.es6', '.es', '.mjs', '.cjs'],
        ignoreNodeModules: true,
        matcher: filename => !NODE_MODULES_RE.test(filename)
    })
    setTimeout(pruneCache, PRUNE_DELAY_MS).unref()
}

/** compiles every file below dirs into the cache (only files that are not cached yet) */
const warmCache = (dirs) => {
    const start = Date.now()
    let errors = 0
    const walk = dir => {
        let entries
        try {
            entries = fs.readdirSync(dir, {withFileTypes: true})
        } catch (e) {
            return
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) {
                if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(full)
            } else if (/\.(m?js|cjs|jsx)$/.test(entry.name)) {
                try {
                    compileFile(full)
                } catch (e) {
                    // not every file is meant for the api (e.g. browser only code) - it is compiled on require
                    errors++
                }
            }
        }
    }
    dirs.forEach(dir => walk(path.join(ROOT_DIR, dir)))
    console.log(`babel cache: ${stats.compiled} compiled (${stats.compileMs}ms), ${stats.hits} cached, ${errors} not compilable, ${Date.now() - start}ms`)
}

module.exports = {register, warmCache, compileFile, stats}

// node api/util/babelRegister.cjs warm
if (require.main === module && process.argv[2] === 'warm') {
    warmCache(['api', 'extensions', 'client', 'util', 'server', 'gensrc'])
}
