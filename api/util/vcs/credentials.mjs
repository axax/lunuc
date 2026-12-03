/*
 * Access token for the https remote of a git repository (git panel of the file browser, api/resolver/git.mjs),
 * e.g. a GitHub personal access token: without it push / pull fail with "could not read Username" because
 * git runs without terminal prompts (api/util/git.mjs).
 *
 * Stored per host in the KeyValueGlobal "GitCredentials" ({hosts: {"github.com": {username, token}}}), the token
 * encrypted (encryptSecret), not public. It never goes back to the client (only a mask) and is never written
 * to the remote url, .git/config or a command line argument: git gets it through a credential helper that
 * reads it from the environment of the git process. Only fetch, push and pull get it.
 */
import Util from '../index.mjs'
import {encryptSecret, decryptSecret, maskSecret} from '../jwt.mjs'
import {git} from '../git.mjs'

const KEY = 'GitCredentials'
export const DEFAULT_USERNAME = 'x-access-token'
const MAX_TOKEN_LENGTH = 1000
const USERNAME_REGEX = /^[^\s:@\/]{1,100}$/

// credential helper (run by git with sh): answers "get" with the values of the environment, ignores store / erase
const HELPER = '!f() { if [ "$1" = get ]; then printf \'username=%s\\npassword=%s\\n\' "$LUNUC_GIT_USERNAME" "$LUNUC_GIT_PASSWORD"; fi; }; f'

/*
 * remote that push / pull use: the one of the upstream of the current branch, otherwise origin or the first one
 * -> {remote, host, supported}. supported: https url without credentials in it (ssh does not need a token)
 */
export const remoteInfo = async (root) => {
    const remotes = (await git(root, ['remote']).catch(() => '')).split('\n').filter(r => r)
    if (!remotes.length) {
        return {remote: null, host: null, supported: false}
    }
    const branch = await git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')
    const configured = branch ? await git(root, ['config', '--get', `branch.${branch}.remote`]).catch(() => '') : ''
    const remote = remotes.indexOf(configured) >= 0 ? configured : remotes.indexOf('origin') >= 0 ? 'origin' : remotes[0]
    const url = await git(root, ['remote', 'get-url', '--push', remote]).catch(() => '')
    let parsed = null
    try {
        parsed = new URL(url)
    } catch (e) {
        // scp like ssh syntax (git@github.com:user/repo.git)
    }
    if (!parsed || parsed.protocol !== 'https:' || !parsed.host) {
        return {remote, host: null, supported: false}
    }
    return {remote, host: parsed.host.toLowerCase(), supported: !parsed.username && !parsed.password}
}

const readHosts = async (db, context) => {
    const value = await Util.getKeyValueGlobal(db, context, KEY, true)
    return (value && value.constructor === Object && value.hosts && value.hosts.constructor === Object) ? value.hosts : {}
}

// state for the panel, never the token itself
export const credentialInfo = async (db, context, root) => {
    const {remote, host, supported} = await remoteInfo(root)
    const entry = host ? (await readHosts(db, context))[host] : null
    const tokenSet = !!(entry && entry.token && decryptSecret(entry.token))
    return {
        remote, host, supported, tokenSet,
        username: tokenSet ? entry.username || DEFAULT_USERNAME : null,
        masked: tokenSet ? maskSecret(entry.token) : null
    }
}

// token empty -> the stored one of the host is removed
export const setCredential = async (db, context, root, {username, token}) => {
    const {host, supported} = await remoteInfo(root)
    if (!host || !supported) {
        throw new Error('The remote is not an https url without credentials')
    }
    token = (token || '').trim()
    username = (username || '').trim() || DEFAULT_USERNAME
    if (token.length > MAX_TOKEN_LENGTH || /\s/.test(token)) {
        throw new Error('Invalid token')
    }
    if (!USERNAME_REGEX.test(username)) {
        throw new Error('Invalid username')
    }
    const hosts = {...await readHosts(db, context)}
    if (token) {
        hosts[host] = {username, token: encryptSecret(token), updatedAt: new Date().toISOString()}
    } else {
        delete hosts[host]
    }
    // access is checked by the caller (checkFileAccess), not public
    await Util.setKeyValueGlobal(db, context, KEY, JSON.stringify({hosts}), {skipCheck: true})
    return credentialInfo(db, context, root)
}

/*
 * options for runGit of fetch / push / pull: {config, env, secrets} or undefined (no token -> git as before).
 * "credential.helper=" first: other helpers (e.g. osxkeychain) are neither asked nor do they store the token
 */
export const gitAuth = async (db, context, root) => {
    const {host, supported} = await remoteInfo(root)
    if (!host || !supported) return undefined
    const entry = (await readHosts(db, context))[host]
    const token = entry && entry.token ? decryptSecret(entry.token) : ''
    if (!token) return undefined
    return {
        config: ['credential.helper=', `credential.https://${host}.helper=${HELPER}`],
        env: {LUNUC_GIT_USERNAME: entry.username || DEFAULT_USERNAME, LUNUC_GIT_PASSWORD: token},
        secrets: [token]
    }
}
