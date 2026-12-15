#!/usr/bin/env node
/**
 * lunuc cli - edit pages, cronjobs, hooks and apis of a lunuc site as local files.
 *
 *   lunuc login <host> [--token]     sign in (browser, or token from the profile)
 *   lunuc pull [pattern...]          get the files (only entries without local changes)
 *   lunuc status [pattern...]        local changes since the last pull / push
 *   lunuc push [pattern...]          preview, confirm, import (conflicts are never overwritten)
 *   lunuc init <host>                login, pull and connect Claude Code (MCP) in one step
 *
 * Exit codes: 0 ok, 1 error, 2 conflicts (push) / entries kept because of local changes (pull)
 */
import fs from 'fs'
import readline from 'readline'
import {spawn} from 'child_process'
import {
    normalizeHost, saveCredential, removeCredential, readCredentials, findProjectRoot, readProject, saveProject
} from '../lib/config.mjs'
import {whoami, checkServer, resolveHost, ApiError, CLI_VERSION} from '../lib/api.mjs'
import {browserLogin, tokenLogin, promptSecret, openBrowser} from '../lib/login.mjs'
import {pull, status, buildPushZip, classifyResult, refreshAfterPush, importAll} from '../lib/sync.mjs'
import {entryLabel, readLocalFiles} from '../lib/files.mjs'
import {checkMcp, writeMcpConfig, writeAgentPermissions, mcpHeaders, mcpUrl, MCP_SCOPE, AGENT_COMMANDS, callMcpTool} from '../lib/mcp.mjs'

const VERSION = CLI_VERSION

const HELP = `lunuc ${VERSION} - lunuc-Seiten, CronJobs, Hooks und APIs als Dateien bearbeiten

  lunuc init <host>                alles in einem: anmelden, Dateien holen, Claude Code verbinden
  lunuc login <host> [--token]     anmelden (Browser, oder Token aus dem Profil)
  lunuc logout [host]              lokale Anmeldung entfernen
  lunuc whoami                     angemeldeter Benutzer
  lunuc pull [muster…] [--host h]  Dateien holen (lokal geänderte Einträge bleiben, ausser --force)
  lunuc status [muster…]           lokale Änderungen seit dem letzten pull / push
  lunuc push [muster…]             Vorschau, bestätigen, importieren
        --yes        ohne Rückfrage     --dry-run   nur Vorschau
        --force      Konflikte überschreiben (die Änderungen im Admin gehen verloren)
  lunuc open <ordner>              Seite im Browser öffnen
  lunuc query <Collection> [filter]  Daten abfragen, mit deinen Rechten, z. B.
        lunuc query Log 'type==mailRenderFailed' --since 24h --sort 'modifiedAt desc'
        --fields a,b   --sort 'feld desc'   --limit 50   --page 2   --all (alle Seiten)
        --since 24h|7d|30m (modifiedAt)     --json (für Skripte und KI-Agents)
  lunuc update [host]              CLI vom lunuc-Server neu installieren
  lunuc mcp [host]                 Claude Code im Projekt verbinden (.mcp.json) und testen

  Muster: cmspages/gemeinde, cmspages/gemeinde/*, cronjobs/**
  --json: Ausgabe als JSON (für Skripte und KI-Agents)
  Exit-Codes: 0 ok · 1 Fehler · 2 Konflikte bzw. lokal geänderte Einträge nicht überschrieben`

// ─── arguments ───────────────────────────────────────────────────────────────────────────────
const parseArgs = (argv) => {
    const args = {_: [], flags: {}}
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]
        if (a.startsWith('--')) {
            const [key, value] = a.substring(2).split('=')
            if (value !== undefined) {
                args.flags[key] = value
            } else if (['host', 'admin-path', 'fields', 'sort', 'limit', 'page', 'since'].includes(key) && argv[i + 1] && !argv[i + 1].startsWith('-')) {
                args.flags[key] = argv[++i]
            } else if (key === 'token' && argv[i + 1] && argv[i + 1].startsWith('lunuc_pat_')) {
                // better: LUNUC_TOKEN or the prompt, a token on the command line ends up in the shell history
                args.flags[key] = argv[++i]
            } else {
                args.flags[key] = true
            }
        } else if (a === '-y') {
            args.flags.yes = true
        } else if (a === '-h') {
            args.flags.help = true
        } else {
            args._.push(a)
        }
    }
    return args
}

const args = parseArgs(process.argv.slice(2))
const json = !!args.flags.json
const log = (...m) => {
    if (!json) console.log(...m)
}
const output = (data) => {
    if (json) console.log(JSON.stringify(data, null, 2))
}

class CliError extends Error {
}

const fail = (message) => {
    throw new CliError(message)
}

// ─── project / host ──────────────────────────────────────────────────────────────────────────
/**
 * root and host of the project in the current folder. pull may create the project:
 * --host, or the only host you are logged in to.
 */
const resolveProject = ({create = false} = {}) => {
    let root = findProjectRoot()
    const flagHost = args.flags.host ? normalizeHost(args.flags.host) : null
    if (root) {
        const project = readProject(root)
        if (flagHost && flagHost !== project.host) {
            fail(`Dieser Ordner gehört zu ${project.host}, nicht zu ${flagHost}.`)
        }
        return {root, host: project.host}
    }
    if (!create) {
        fail('Kein lunuc-Projekt in diesem Ordner. Zuerst: lunuc pull --host <host>')
    }
    let host = flagHost
    if (!host) {
        const hosts = Object.keys(readCredentials())
        if (hosts.length !== 1) {
            fail(hosts.length ? `Mehrere Anmeldungen (${hosts.join(', ')}) - bitte mit --host <host> wählen.` :
                'Nicht angemeldet. Zuerst: lunuc login <host>')
        }
        host = hosts[0]
    }
    root = process.cwd()
    const entries = fs.readdirSync(root).filter(n => !n.startsWith('.'))
    if (entries.length && !args.flags.here) {
        fail(`Der Ordner ist nicht leer. In einem leeren Ordner starten, oder mit --here hier anlegen.`)
    }
    saveProject(root, {host})
    return {root, host}
}

/**
 * protocol check before pull / push; a newer cli on the server is reported on stderr
 */
const checkCompatible = async (host) => {
    const {newer, version} = await checkServer(host)
    if (newer) {
        console.error(`Hinweis: ${host} hat eine neuere Version des CLI (${version}, installiert ${VERSION}) - lunuc update`)
    }
}

const ask = (question) => new Promise(resolve => {
    const rl = readline.createInterface({input: process.stdin, output: process.stdout})
    rl.question(question, answer => {
        rl.close()
        resolve(answer.trim().toLowerCase())
    })
})

// ─── login / mcp ──────────────────────────────────────────────────────────────────────────────
const login = async (host) => {
    let credential
    if (args.flags.token) {
        const token = typeof args.flags.token === 'string' ? args.flags.token :
            process.env.LUNUC_TOKEN || await promptSecret('Token (Profil → Zugriffstokens): ')
        credential = await tokenLogin({host, token})
    } else {
        credential = await browserLogin({host, adminPath: args.flags['admin-path'] || '/admin', log})
        // the token works (and belongs to that user)
        credential.username = await whoami(host, {token: credential.token})
    }
    saveCredential(host, {...credential, createdAt: Date.now()})
    const until = credential.expiresAt ? ` · gültig bis ${new Date(credential.expiresAt).toLocaleDateString()}` : ''
    log(`✓ Angemeldet als ${credential.username} auf ${host}`)
    log(`  Zugriff: ${(credential.scopes || []).join(', ') || 'lunuc:files'}${until}`)
    return credential
}

/**
 * tests the mcp server with the token and writes .mcp.json; without access only a hint (the files
 * work without it)
 */
const connectMcp = async (root, host, credential) => {
    if (!(credential.scopes || []).includes(MCP_SCOPE)) {
        log(`  KI-Werkzeuge (MCP): für deine Rolle auf ${host} nicht freigegeben - Claude Code arbeitet nur mit den Dateien.`)
        return {ok: false, error: 'scope ' + MCP_SCOPE + ' missing'}
    }
    const check = await checkMcp(host, credential.token)
    if (!check.ok) {
        log(`  KI-Werkzeuge (MCP): ${mcpUrl(host)} antwortet nicht (${check.error}) - Claude Code arbeitet nur mit den Dateien.`)
        return check
    }
    const files = writeMcpConfig(root, host)
    log(`✓ Claude Code verbunden: MCP-Server "lunuc" mit ${check.tools.length} Werkzeugen (${files.join(', ')})`)
    return {ok: true, tools: check.tools, files}
}

// ─── output of an import result ──────────────────────────────────────────────────────────────
const STATUS_LABEL = {created: 'neu      ', updated: 'geändert ', deleted: 'gelöscht ', conflict: 'Konflikt ', skipped: 'übersprungen'}

const parseName = (name) => {
    const colon = name.indexOf(': ')
    const paren = name.match(/^(.*?) \((.*)\)$/)
    let label = name, text = ''
    if (colon > 0 && (!paren || colon < paren[1].length)) {
        label = name.substring(0, colon)
        text = name.substring(colon + 2)
    } else if (paren) {
        label = paren[1]
        text = paren[2]
    }
    const status = /^(created|new)\b/.test(text) ? 'created' : /conflict/.test(text) ? 'conflict' :
        /^(deleted|already deleted)\b/.test(text) ? 'deleted' :
        /skipped|does not exist|ignored|no permission/.test(text) ? 'skipped' : 'updated'
    return {label, status, text: status === 'created' ? text.replace(/^(created|new)\s*/, '') : text}
}

const printResult = (result) => {
    for (const name of result.names || []) {
        const {label, status, text} = parseName(name)
        log(`  ${STATUS_LABEL[status]} ${label}${text ? '   ' + text : ''}`)
    }
    for (const w of result.warnings || []) log(`  Hinweis   ${w}`)
    for (const e of result.errors || []) log(`  Fehler    ${e}`)
    if (!(result.names || []).length && !(result.errors || []).length) log('  keine Änderungen')
}

// ─── commands ────────────────────────────────────────────────────────────────────────────────
const commands = {
    async login() {
        const host = normalizeHost(args._[0] || args.flags.host || (findProjectRoot() && readProject(findProjectRoot()).host))
        if (!host) fail('Bitte den Host angeben: lunuc login https://example.com')
        const credential = await login(host)
        output({host, username: credential.username, scopes: credential.scopes, expiresAt: credential.expiresAt})
    },

    /**
     * the way in for a new person: sign in, get the files, connect Claude Code - in an empty folder
     */
    async init() {
        const given = normalizeHost(args._[0] || args.flags.host)
        if (!given) fail('Bitte die Website angeben: lunuc init lixs.ch')
        const host = await resolveHost(given)
        const existing = findProjectRoot()
        if (existing && readProject(existing).host !== host) {
            fail(`Dieser Ordner gehört schon zu ${readProject(existing).host}. Für ${host} einen neuen Ordner anlegen.`)
        }
        if (!existing && !args.flags.here && fs.readdirSync(process.cwd()).some(n => !n.startsWith('.'))) {
            fail('Der Ordner ist nicht leer. In einem leeren Ordner starten (mkdir lixs && cd lixs), oder mit --here hier anlegen.')
        }
        args.flags.host = host

        // 1. login - again if the token has no lunuc:mcp yet (from an older "lunuc login")
        let credential = readCredentials()[host]
        if (credential && !(credential.scopes || []).includes(MCP_SCOPE)) {
            log(`Die Anmeldung für ${host} hat noch keinen Zugriff für KI-Agents - neu anmelden.`)
            credential = null
        }
        if (!credential) {
            credential = await login(host)
        } else {
            log(`✓ Angemeldet als ${credential.username} auf ${host}`)
        }

        // 2. files and guide (AGENTS.md, CLAUDE.md, _lunuc/)
        const pullCode = await commands.pull()

        // 3. Claude Code: may get and send the files itself, and the tools of the site (MCP)
        writeAgentPermissions(findProjectRoot())
        log(`✓ Claude Code darf ohne Rückfrage: ${AGENT_COMMANDS.join(', ')} (.claude/settings.local.json)`)
        const mcp = await connectMcp(findProjectRoot(), host, credential)

        log('')
        log('Fertig. Jetzt in diesem Ordner Claude Code starten:')
        log('  claude')
        if (mcp.ok) log('  (beim ersten Start den Ordner als vertrauenswürdig bestätigen - dann ist "lunuc" verbunden, prüfen mit /mcp)')
        log('Änderungen ansehen und übernehmen: lunuc status · lunuc push')
        output({host, username: credential.username, mcp})
        return pullCode
    },

    async mcp() {
        const {root, host} = resolveProject()
        const credential = readCredentials()[host]
        if (!credential) fail(`Nicht angemeldet bei ${host}. Zuerst: lunuc login ${host}`)
        const result = await connectMcp(root, host, credential)
        output({host, ...result})
        return result.ok ? 0 : 1
    },

    /**
     * headersHelper of Claude Code: prints {"Authorization": "Bearer ..."} - the token is read from
     * ~/.config/lunuc at connect time and never stored in the project
     */
    async 'mcp-headers'() {
        const toHost = value => {
            try {
                return normalizeHost(value)
            } catch (e) {
                return null
            }
        }
        // the token only ever goes to the server Claude Code connects to: a .mcp.json with another url
        // and "lunuc mcp-headers <host>" must not send the token of <host> elsewhere
        const target = toHost(process.env.CLAUDE_CODE_MCP_SERVER_URL)
        const asked = toHost(args._[0])
        if (target && asked && asked !== target) {
            console.error(`lunuc: ${target} ist nicht ${asked} - kein Token`)
            return 1
        }
        let host = target || asked
        if (!host) {
            const root = findProjectRoot()
            host = root && readProject(root).host
        }
        const headers = mcpHeaders(host)
        if (!headers) {
            console.error(`lunuc: nicht angemeldet bei ${host || '?'} - lunuc login ${host || '<host>'}`)
            return 1
        }
        process.stdout.write(JSON.stringify(headers))
        return 0
    },

    async logout() {
        const host = normalizeHost(args._[0] || (findProjectRoot() && readProject(findProjectRoot()).host))
        if (!host) fail('Bitte den Host angeben: lunuc logout https://example.com')
        const removed = removeCredential(host)
        log(removed ? `✓ Lokale Anmeldung für ${host} entfernt.` : `Keine Anmeldung für ${host}.`)
        if (removed) log('  Das Token selbst gilt weiter, bis es abläuft - widerrufen im Profil unter "Zugriffstokens".')
        output({host, removed})
    },

    async whoami() {
        const host = normalizeHost(args.flags.host || args._[0]) || resolveProject().host
        const username = await whoami(host)
        log(`${username} auf ${host}`)
        output({host, username})
    },

    async pull() {
        const {root, host} = resolveProject({create: true})
        await checkCompatible(host)
        const result = await pull({root, host, patterns: args._, force: !!args.flags.force})
        log(`✓ ${result.written.length} Einträge von ${host} geholt (${result.folders.join(', ')})`)
        for (const dir of result.keptLocal) {
            log(`  lokal geändert, nicht überschrieben: ${dir}   (erst pushen, oder lunuc pull ${dir} --force)`)
        }
        for (const dir of result.localOnly) {
            log(`  nur noch lokal: ${dir}   (auf dem Server gelöscht oder umbenannt)`)
        }
        output({host, ...result})
        return result.keptLocal.length ? 2 : 0
    },

    async status() {
        const {root, host} = resolveProject()
        const {entries, unknown} = status(root, args._)
        const list = [...entries].map(([dir, changes]) => ({entry: dir, files: changes}))
        if (!list.length) {
            log(`Keine lokalen Änderungen (${host}).`)
        }
        const mark = {modified: 'M', added: 'A', deleted: 'D'}
        for (const {entry, files} of list) {
            log(entry)
            files.forEach(f => log(`  ${mark[f.status]} ${f.path.substring(entry.length + 1)}`))
        }
        for (const p of unknown) log(`  ? ${p}   (gehört zu keinem Eintrag, wird nicht importiert)`)
        output({host, entries: list, unknown})
    },

    async push() {
        const {root, host} = resolveProject()
        const {entries} = status(root, args._)
        if (entries.size === 0) {
            log('Nichts zu pushen - keine lokalen Änderungen.')
            output({host, pushed: [], result: null})
            return 0
        }
        const {zip, warnings} = buildPushZip(root, entries)
        warnings.forEach(w => log(`  Hinweis   ${w}`))
        if (!zip) {
            output({host, pushed: [], warnings})
            return 0
        }
        const force = !!args.flags.force
        await checkCompatible(host)

        const preview = await importAll(host, zip, {dryRun: true, force})
        log(`Vorschau (${host}):`)
        printResult(preview)
        // "deleted" is not queried (older servers don't have it): counted from the names, incl. "already deleted"
        const deletions = (preview.names || []).filter(n => parseName(n).status === 'deleted').length
        const changes = (preview.created || 0) + (preview.updated || 0) + deletions
        if (changes === 0 || args.flags['dry-run']) {
            output({host, dryRun: true, preview})
            return preview.conflicts ? 2 : (preview.errors || []).length ? 1 : 0
        }
        if (!args.flags.yes) {
            if (!process.stdin.isTTY || json) {
                log('Nur Vorschau. Mit --yes importieren.')
                output({host, dryRun: true, preview})
                return preview.conflicts ? 2 : 0
            }
            const answer = await ask(`${changes} Einträge übernehmen? [j/N] `)
            if (!['j', 'ja', 'y', 'yes'].includes(answer)) {
                log('Abgebrochen.')
                return 0
            }
        }

        const result = await importAll(host, zip, {dryRun: false, force})
        const classified = classifyResult(root, entries, result)
        const refresh = await refreshAfterPush({root, host, entries, classified})
        log(`✓ ${result.created || 0} neu · ${result.updated || 0} geändert · ${classified.deleted.length} gelöscht · ${result.conflicts || 0} Konflikte`)
        printResult({...result, warnings: []})
        for (const {from, to} of refresh.moved) log(`  ${from} liegt jetzt unter ${to}`)
        for (const dir of refresh.missing) log(`  ${dir}: auf dem Server nicht gefunden - lunuc pull ausführen`)
        for (const dir of refresh.removed) log(`  ${dir}: lokaler Ordner entfernt`)
        for (const dir of classified.conflicts) {
            log(`  Konflikt ${dir}: lunuc pull ${dir} --force holt den Server-Stand (lokale Änderungen vorher sichern), oder lunuc push ${dir} --force überschreibt den Admin`)
        }
        output({host, result, conflicts: classified.conflicts, failed: classified.failed, refreshed: refresh.refreshed, moved: refresh.moved, removed: refresh.removed})
        return classified.conflicts.length ? 2 : classified.failed.length || (result.errors || []).length ? 1 : 0
    },

    async update() {
        let host = args._[0] ? normalizeHost(args._[0]) : null
        if (!host) {
            const root = findProjectRoot()
            const hosts = Object.keys(readCredentials())
            host = root ? readProject(root).host : hosts.length === 1 ? hosts[0] : null
        }
        if (!host) fail('Von welchem Server? lunuc update <host>')
        log(`Installiere das CLI von ${host} …`)
        return new Promise(resolve => {
            // Windows: the PowerShell installer (static_template/cli.ps1), LUNUC_NO_LOGIN = install only
            const child = process.platform === 'win32'
                ? spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
                    `$env:LUNUC_NO_LOGIN='1'; irm '${host}/cli.ps1' | iex`], {stdio: 'inherit'})
                : spawn('sh', ['-c', `curl -fsSL "${host}/cli.sh" | sh -s -- --no-login`], {stdio: 'inherit'})
            child.on('close', code => resolve(code ? 1 : 0))
        })
    },

    /**
     * data of any collection over the MCP tool queryData: same filter syntax, same rights as in the
     * admin and for the AI agents (scope lunuc:mcp)
     */
    async query() {
        const collection = args._[0]
        if (!collection) fail("Welche Collection? lunuc query <Collection> [filter], z. B. lunuc query Log 'type==error' --since 24h")
        const root = findProjectRoot()
        const hosts = Object.keys(readCredentials())
        const host = normalizeHost(args.flags.host) || (root ? readProject(root).host : hosts.length === 1 ? hosts[0] : null)
        if (!host) fail('Von welchem Server? --host <host> (oder im Projektordner ausführen)')

        let filter = args._.slice(1).join(' ').trim()
        if (args.flags.since) {
            const m = String(args.flags.since).match(/^(\d+)\s*(m|h|d)$/)
            if (!m) fail('--since erwartet z. B. 30m, 24h oder 7d')
            const since = Date.now() - Number(m[1]) * {m: 60000, h: 3600000, d: 86400000}[m[2]]
            filter = (filter ? `(${filter}) && ` : '') + `modifiedAt>=${since}`
        }
        const fields = args.flags.fields ? String(args.flags.fields).split(',').map(f => f.trim()).filter(Boolean) : undefined
        const limit = Math.max(1, Math.min(1000, parseInt(args.flags.limit, 10) || 50))
        let page = Math.max(1, parseInt(args.flags.page, 10) || 1)
        const MAX_ITEMS = 10000

        const items = []
        let total = 0
        for (;;) {
            const text = await callMcpTool(host, 'queryData', {
                collection, filter: filter || undefined, fields, sort: args.flags.sort || undefined, limit, page
            })
            if (/^No results/.test(text)) break
            const head = text.match(/(\d+) of (\d+) result/)
            const block = text.match(/```json\n([\s\S]*?)\n```/)
            if (!head || !block) fail(text)
            const pageItems = JSON.parse(block[1])
            total = Number(head[2])
            items.push(...pageItems)
            if (!args.flags.all || !pageItems.length || items.length >= total || items.length >= MAX_ITEMS) break
            page++
        }

        output({host, collection, filter: filter || null, total, count: items.length, items})
        if (!json) {
            log(`${collection}: ${items.length} von ${total}${filter ? `  (${filter})` : ''}`)
            const width = process.stdout.columns || 120
            const show = v => {
                if (typeof v === 'number' && v > 1e12 && v < 1e13) return new Date(v).toLocaleString()
                return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)
            }
            for (const item of items) {
                const parts = Object.keys(item).filter(k => k !== '_id' && item[k] !== null && item[k] !== undefined && item[k] !== '')
                    .map(k => `${k}: ${show(item[k])}`)
                const line = `${item._id}  ${parts.join(' · ')}`.replace(/\s+/g, ' ')
                log(line.length > width ? line.slice(0, width - 1) + '…' : line)
            }
            if (items.length < total && !args.flags.all) log(`… ${total - items.length} weitere: --page ${page + 1} oder --all`)
        }
        return 0
    },

    async open() {
        const {root, host} = resolveProject()
        const dir = (args._[0] || '').replace(/\/+$/, '')
        let url = host
        if (dir.startsWith('cmspages/')) {
            // the url of a page is its slug (page.json), not the folder
            const label = entryLabel(readLocalFiles(root, ['cmspages']), dir)
            url = host + '/' + label.substring('cmspages/'.length)
        }
        log(url)
        openBrowser(url)
    }
}

const main = async () => {
    const [command] = args._.splice(0, 1)
    if (args.flags.version) {
        console.log(VERSION)
        return 0
    }
    if (!command || args.flags.help || !commands[command]) {
        console.log(HELP)
        return command && !commands[command] ? 1 : 0
    }
    return (await commands[command]()) || 0
}

main().then(code => process.exit(code), e => {
    const message = e instanceof ApiError && e.auth && !/lunuc login/.test(e.message) ?
        `${e.message}\n  Anmelden: lunuc login` : e.message
    if (json) {
        console.log(JSON.stringify({error: message}, null, 2))
    } else {
        console.error((e instanceof CliError || e instanceof ApiError ? '✗ ' : '✗ Fehler: ') + message)
    }
    process.exit(1)
})
