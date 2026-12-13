/**
 * GraphQL requests with the personal access token ("Authorization: Bearer lunuc_pat_...").
 */
import fs from 'fs'
import {getCredential} from './config.mjs'

// format of export / import the cli understands - the server reports its own in cliInfo.
// Increase on both sides (extensions/accesstoken/constants.mjs) when the format changes.
export const CLI_PROTOCOL = 1
export const CLI_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const versionParts = v => String(v || '0').split('.').map(n => parseInt(n, 10) || 0)
export const isNewerVersion = (a, b) => {
    const x = versionParts(a), y = versionParts(b)
    for (let i = 0; i < 3; i++) {
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
    }
    return false
}

export class ApiError extends Error {
    constructor(message, {status, auth} = {}) {
        super(message)
        this.status = status
        // the token is missing, invalid, expired or revoked
        this.auth = !!auth
    }
}

const AUTH_RE = /logged in|not logged|missing permission|Berechtigung|nicht angemeldet|scopes of this login/i

export const graphql = async (host, query, variables, {token} = {}) => {
    if (!token) {
        const credential = getCredential(host)
        if (!credential) {
            throw new ApiError(`Nicht angemeldet bei ${host}. Bitte zuerst: lunuc login ${host}`, {auth: true})
        }
        token = credential.token
    }
    let response
    try {
        response = await fetch(host + '/graphql', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + token,
                'User-Agent': 'lunuc-cli/' + CLI_VERSION
            },
            body: JSON.stringify({query, variables})
        })
    } catch (e) {
        throw new ApiError(`${host} ist nicht erreichbar (${e.cause && e.cause.code || e.message})`)
    }
    let body
    try {
        body = await response.json()
    } catch (e) {
        throw new ApiError(`Unerwartete Antwort von ${host} (HTTP ${response.status})`, {status: response.status})
    }
    if (body.errors && body.errors.length) {
        const message = body.errors.map(e => e.message).join(', ')
        throw new ApiError(message, {status: response.status, auth: AUTH_RE.test(message) || !body.isAuth})
    }
    if (!body.isAuth) {
        throw new ApiError(`Das Token für ${host} ist ungültig, abgelaufen oder widerrufen. Bitte neu anmelden: lunuc login ${host}`, {auth: true})
    }
    return body.data
}

const checked = {}

/**
 * the server must speak the same protocol; a newer cli on the server is only a hint
 * @returns {version, newer: Boolean}
 */
export const checkServer = async (host) => {
    if (checked[host]) return checked[host]
    let info
    try {
        info = (await graphql(host, '{cliInfo{protocol version}}', null)).cliInfo
    } catch (e) {
        if (/cliInfo/.test(e.message)) {
            throw new ApiError(`${host} ist für dieses CLI zu alt (lunuc auf dem Server aktualisieren)`)
        }
        throw e
    }
    if (info.protocol > CLI_PROTOCOL) {
        throw new ApiError(`Dieses CLI (${CLI_VERSION}) ist für ${host} zu alt. Aktualisieren: lunuc update`)
    }
    if (info.protocol < CLI_PROTOCOL) {
        throw new ApiError(`${host} ist für dieses CLI (${CLI_VERSION}) zu alt (lunuc auf dem Server aktualisieren)`)
    }
    return (checked[host] = {version: info.version, newer: isNewerVersion(info.version, CLI_VERSION)})
}

/**
 * the address the site really answers on: "lixs.ch" often redirects to "www.lixs.ch", and a POST does
 * not survive a redirect
 */
export const resolveHost = async (host) => {
    try {
        const response = await fetch(host + '/robots.txt', {redirect: 'follow', headers: {'User-Agent': 'lunuc-cli/' + CLI_VERSION}})
        return new URL(response.url).origin
    } catch (e) {
        return host
    }
}

export const whoami = async (host, options) => {
    const data = await graphql(host, '{me{username}}', null, options)
    return data.me && data.me.username
}

export const exportAll = async (host) => {
    const data = await graphql(host, 'query exportAllTypeFiles($aiGuide:Boolean){exportAllTypeFiles(aiGuide:$aiGuide){name count data}}', {aiGuide: true})
    return Buffer.from(data.exportAllTypeFiles.data, 'base64')
}

export const importAll = async (host, zip, {dryRun, force}) => {
    const data = await graphql(host,
        'mutation importAllTypeFiles($data:String!,$dryRun:Boolean,$force:Boolean){importAllTypeFiles(data:$data,dryRun:$dryRun,force:$force){created updated unchanged skipped conflicts names errors warnings}}',
        {data: zip.toString('base64'), dryRun: !!dryRun, force: !!force})
    return data.importAllTypeFiles
}
