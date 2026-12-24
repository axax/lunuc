/**
 * Credentials (per host, never in the project) and the project state (.lunuc/ in the project).
 *
 *   ~/.config/lunuc/credentials.json   {"https://thal.ch": {token, username, scopes, expiresAt}}  (mode 600)
 *   <project>/.lunuc/project.json      {host}
 *   <project>/.lunuc/state.json        {files: {path: sha1}} - the files as of the last pull / push,
 *                                       guide: {path: sha1} - AGENTS.md, _lunuc/ ... as written by pull
 *                                       hashes: {entry: hash} - of the server at the last pull, to load only changes
 *                                       baselines: {type folder: sha1} - _export-state.json as written by the cli
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'

export const configDir = () => process.env.LUNUC_CONFIG_DIR ||
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'lunuc')

const credentialsFile = () => path.join(configDir(), 'credentials.json')

const readJson = (file, fallback) => {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
        return fallback
    }
}

const writeJson = (file, data, mode) => {
    fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700})
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', {mode})
    if (mode) {
        // also if the file existed with other permissions
        fs.chmodSync(file, mode)
    }
}

/**
 * "thal.ch", "https://thal.ch/admin" -> "https://thal.ch" (localhost without scheme -> http)
 */
export const normalizeHost = (host) => {
    if (!host) return null
    let value = String(host).trim()
    if (!/^https?:\/\//i.test(value)) {
        value = (/^(localhost|127\.|\[::1\])/.test(value) ? 'http://' : 'https://') + value
    }
    const url = new URL(value)
    return url.origin
}

export const readCredentials = () => readJson(credentialsFile(), {})

export const getCredential = (host) => readCredentials()[host] || null

export const saveCredential = (host, credential) => {
    const all = readCredentials()
    all[host] = credential
    writeJson(credentialsFile(), all, 0o600)
}

export const removeCredential = (host) => {
    const all = readCredentials()
    if (!all[host]) return false
    delete all[host]
    writeJson(credentialsFile(), all, 0o600)
    return true
}


// ─── project ─────────────────────────────────────────────────────────────────────────────────
export const PROJECT_DIR = '.lunuc'

/**
 * the project root: the nearest folder (from cwd upwards) with a .lunuc folder
 */
export const findProjectRoot = (start = process.cwd()) => {
    let dir = path.resolve(start)
    while (true) {
        if (fs.existsSync(path.join(dir, PROJECT_DIR, 'project.json'))) {
            return dir
        }
        const parent = path.dirname(dir)
        if (parent === dir) return null
        dir = parent
    }
}

export const readProject = (root) => readJson(path.join(root, PROJECT_DIR, 'project.json'), null)

export const saveProject = (root, project) => {
    writeJson(path.join(root, PROJECT_DIR, 'project.json'), project)
    // keeps the state out of git (the folder may be committed by mistake otherwise)
    const ignore = path.join(root, PROJECT_DIR, '.gitignore')
    if (!fs.existsSync(ignore)) {
        fs.writeFileSync(ignore, '*\n')
    }
}

export const readState = (root) => readJson(path.join(root, PROJECT_DIR, 'state.json'), {files: {}})

export const saveState = (root, state) => writeJson(path.join(root, PROJECT_DIR, 'state.json'), state)

/**
 * @returns true if there was a state
 */
export const removeState = (root) => {
    const file = path.join(root, PROJECT_DIR, 'state.json')
    if (!fs.existsSync(file)) return false
    fs.unlinkSync(file)
    return true
}

export const hashContent = (buf) => crypto.createHash('sha1').update(buf).digest('hex')
