/**
 * MCP server of a lunuc site for AI agents (Claude Code, ...): the api system/ai/mcp, signed in with
 * the token of "lunuc login" (scope lunuc:mcp). The token is never written into the project: Claude Code
 * gets it at connect time from "lunuc mcp-headers" (headersHelper in .mcp.json).
 */
import fs from 'fs'
import path from 'path'
import {getCredential} from './config.mjs'
import {CLI_VERSION, fetchServer} from './api.mjs'

export const MCP_SCOPE = 'lunuc:mcp'
export const MCP_SERVER_NAME = 'lunuc'
const MCP_PATH = '/lunucapi/system/ai/mcp'

export const mcpUrl = (host) => host + MCP_PATH

const readJson = (file) => {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
        return null
    }
}

const writeJson = (file, data) => {
    fs.mkdirSync(path.dirname(file), {recursive: true})
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
}

// adds rules to permissions.allow / ask of a Claude Code settings file, other entries stay
const addPermissions = (settings, list, rules) => {
    settings.permissions = settings.permissions || {}
    settings.permissions[list] = [...new Set([...(settings.permissions[list] || []), ...rules])]
}

const rpc = async (host, token, method, params, id) => {
    let response
    try {
        response = await fetchServer(mcpUrl(host), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json, text/event-stream',
                'Authorization': 'Bearer ' + token,
                'User-Agent': 'lunuc-cli/' + CLI_VERSION
            },
            body: JSON.stringify({jsonrpc: '2.0', id, method, params})
        }, {repeatable: method !== 'tools/call' || params.name === 'queryData'})
    } catch (e) {
        return {status: 0, error: `${host} ist nicht erreichbar (${e.cause && e.cause.code || e.message})`}
    }
    let body = null
    try {
        body = await response.json()
    } catch (e) {
    }
    if (!response.ok || !body || body.error) {
        return {status: response.status, error: body && body.error ? body.error.message : `HTTP ${response.status}`}
    }
    return {status: response.status, result: body.result}
}

/**
 * calls a tool of the MCP server with the token of "lunuc login" - with the rights of the user
 * @returns the text of the result; throws with the message of the server on an error
 */
export const callMcpTool = async (host, name, args) => {
    const credential = getCredential(host)
    if (!credential) throw new Error(`Nicht angemeldet bei ${host}. Bitte zuerst: lunuc login ${host}`)
    const {status, result, error} = await rpc(host, credential.token, 'tools/call', {name, arguments: args}, 1)
    if (error) {
        throw new Error(status === 401 || status === 403 ?
            `Kein Zugriff auf ${host} (Anmeldung abgelaufen oder ohne ${MCP_SCOPE}): lunuc login ${host}` : error)
    }
    const text = ((result && result.content) || []).map(c => c.text || '').join('\n')
    if (result && result.isError) throw new Error(text || `${name} fehlgeschlagen`)
    return text
}

/**
 * does the MCP server answer with this token?
 * @returns {ok, tools: [name], serverInfo} or {ok: false, status, error}
 */
export const checkMcp = async (host, token) => {
    const init = await rpc(host, token, 'initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'lunuc-cli', version: CLI_VERSION}
    }, 1)
    if (init.error) {
        return {ok: false, status: init.status, error: init.error}
    }
    const list = await rpc(host, token, 'tools/list', {}, 2)
    return {
        ok: true,
        serverInfo: init.result.serverInfo,
        tools: list.result && Array.isArray(list.result.tools) ? list.result.tools.map(t => t.name) : []
    }
}

/*
 * tools of the MCP server Claude Code may use without asking: they only read data of this site. Left out:
 * tools that write, tools that reach other hosts (webRead, ...: site data could leave with the url) and
 * renderComponent (runs the scripts of a page with the login of the user)
 */
export const AGENT_TOOLS = ['queryData', 'readEntity', 'search', 'describeCollection', 'getDocumentation', 'validateComponent', 'stagingStatus']

/**
 * .mcp.json (server "lunuc", merged into an existing file) and .claude/settings.local.json (the server
 * is approved and its reading tools are allowed, so Claude Code does not ask on every new project)
 * @param tools names of the tools the server offers this user
 * @returns [path] the written files
 */
export const writeMcpConfig = (root, host, tools = []) => {
    const mcpFile = path.join(root, '.mcp.json')
    const mcp = readJson(mcpFile) || {}
    mcp.mcpServers = mcp.mcpServers || {}
    mcp.mcpServers[MCP_SERVER_NAME] = {
        type: 'http',
        url: mcpUrl(host),
        // prints {"Authorization": "Bearer <token>"} - the token stays in ~/.config/lunuc
        headersHelper: 'lunuc mcp-headers'
    }
    writeJson(mcpFile, mcp)

    const settingsFile = path.join(root, '.claude', 'settings.local.json')
    const settings = readJson(settingsFile) || {}
    const enabled = new Set(settings.enabledMcpjsonServers || [])
    enabled.add(MCP_SERVER_NAME)
    settings.enabledMcpjsonServers = [...enabled]
    addPermissions(settings, 'allow', AGENT_TOOLS.filter(name => tools.includes(name)).map(name => `mcp__${MCP_SERVER_NAME}__${name}`))
    writeJson(settingsFile, settings)
    return ['.mcp.json', '.claude/settings.local.json']
}

/*
 * commands Claude Code may run in the project without asking (.claude/settings.local.json): the agent gets
 * and sends the files itself. Nothing else (no shell commands, no lunuc login / logout / update): the token
 * can only export / import with the rights of the user. "lunuc push" refuses to delete entries and to
 * overwrite changes of the admin (--force) without a person at the terminal, see CONFIRM_COMMAND
 */
export const AGENT_COMMANDS = ['lunuc pull', 'lunuc status', 'lunuc push', 'lunuc whoami', 'lunuc query']

/*
 * deletes entries and overwrites conflicts: Claude Code asks every time (permissions.ask, wins over allow).
 * The name must not start with one of the AGENT_COMMANDS, they are prefixes
 */
export const CONFIRM_COMMAND = 'lunuc confirm-push'

/**
 * .claude/settings.local.json: permissions.allow gets the AGENT_COMMANDS, permissions.ask the
 * CONFIRM_COMMAND (merged, other entries stay)
 * @returns [path] the written files
 */
export const writeAgentPermissions = (root) => {
    const settingsFile = path.join(root, '.claude', 'settings.local.json')
    const settings = readJson(settingsFile) || {}
    addPermissions(settings, 'allow', AGENT_COMMANDS.map(command => `Bash(${command}:*)`))
    addPermissions(settings, 'ask', [`Bash(${CONFIRM_COMMAND}:*)`])
    writeJson(settingsFile, settings)
    return ['.claude/settings.local.json']
}

/**
 * headers for Claude Code (headersHelper): the host comes from CLAUDE_CODE_MCP_SERVER_URL, the
 * argument or the project. x-lunuc-mcp-client: the server knows the agent works in a project folder -
 * the code of pages, apis, cronjobs and hooks is changed in the files (lunuc push), not through the tools
 * @returns {Authorization, x-lunuc-mcp-client} or null if not logged in
 */
export const mcpHeaders = (host) => {
    const credential = host && getCredential(host)
    if (!credential || !credential.token) {
        return null
    }
    return {Authorization: 'Bearer ' + credential.token, 'x-lunuc-mcp-client': 'cli'}
}
