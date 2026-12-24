/**
 * Logins limited to scopes ("lunuc:files", ...).
 *
 * A login (cookie JWT, OAuth token or personal access token of the extension accesstoken) is
 * limited as soon as context.accessScope contains at least one scope with the prefix "lunuc:".
 * Without such a scope nothing changes - e.g. OAuth clients with "group:read" or "openid profile"
 * keep their unlimited login exactly as before (accessScope had no function for them).
 *
 * A limited login
 * - only works for POST /graphql and POST to the apis of its scopes ("apis", under every
 *   API_PREFIX) - api/auth.mjs removes the login on every other route and on websockets
 *   (api/subscription.mjs)
 * - may only call the root fields of its scopes (checkScopedOperation in graphqlExecute.mjs)
 * - never gets the capabilities in SCOPED_DENIED_CAPABILITIES (Util.userHasCapability) - the
 *   operations of a scope don't need them, so this is a second line of defense
 * Everything else is unchanged: the rights of the user (role, ownerGroup, ...) apply as usual.
 */
import config from '../../gensrc/config.mjs'
import {
    CAPABILITY_RUN_COMMAND, CAPABILITY_MANAGE_BACKUPS, CAPABILITY_MANAGE_USER_ROLE, CAPABILITY_MANAGE_USER_GROUP,
    CAPABILITY_SET_INITIAL_PASSWORD, CAPABILITY_BULK_EDIT, CAPABILITY_BULK_EDIT_SCRIPT, CAPABILITY_MANAGE_COLLECTION,
    CAPABILITY_PUBLISH_STAGING
} from '../../util/capabilities.mjs'

export const LUNUC_SCOPE_PREFIX = 'lunuc:'

// login the server creates itself to show a page as a user (auth.signRenderToken), never for a token
export const RENDER_SCOPE = 'lunuc:render'

/**
 * name -> {description, operations: root fields of Query / Mutation, apis: api slugs the login may
 * POST to, requires: the user needs one of these capabilities to get a token with this scope,
 * internal: true = not available for tokens}. Extensions can add scopes with registerAccessScope.
 */
const scopes = {
    'lunuc:files': {
        description: 'Export / import of pages, cronjobs, hooks, apis ... as files (the rights of the user apply)',
        requires: ['export_import_data', 'cms_page_files'],
        operations: [
            // who am I, which cli version the server delivers (lunuc cli)
            'me', 'cliInfo',
            // export / import of everything (api/util/typeFiles.mjs)
            'exportAllTypeFilesSources', 'exportAllTypeFilesEntries', 'exportAllTypeFiles', 'importAllTypeFiles',
            // per type
            'typeFilesTypes', 'exportTypeFiles', 'importTypeFiles',
            // pages with collection version (extensions/cms)
            'exportCmsPages', 'importCmsPages'
        ]
    },
    'lunuc:mcp': {
        description: 'AI agents (Claude Code, ...) via the MCP server: tools by the role of the user, never the shell',
        requires: ['access_tokens'],
        operations: ['me'],
        apis: ['system/ai/mcp']
    },
    // what a page loads while it is shown. The scripts of the page run with this login and an agent may have
    // written them: no mutations, no other queries
    [RENDER_SCOPE]: {
        description: 'Show a page as the user (renderComponent of the MCP server)',
        internal: true,
        operations: ['me', 'cmsPage', 'cmsServerMethod', 'keyValues', 'keyValueGlobals']
    }
}

export const registerAccessScope = (name, definition) => {
    if (!name || !name.startsWith(LUNUC_SCOPE_PREFIX)) {
        throw new Error(`access scope "${name}" must start with ${LUNUC_SCOPE_PREFIX}`)
    }
    scopes[name] = definition
}

export const getAccessScopes = () => scopes

// never granted to a limited login, whatever its role has.
// publish_staging: a limited login (ai agent, cli) never applies or discards a version and on a host with
// protectLive always works in the version (api/util/requestVersion.mjs) - a human with a normal login
// takes the changes over to live (/admin/staging)
export const SCOPED_DENIED_CAPABILITIES = [
    CAPABILITY_RUN_COMMAND, CAPABILITY_MANAGE_BACKUPS, CAPABILITY_MANAGE_USER_ROLE, CAPABILITY_MANAGE_USER_GROUP,
    CAPABILITY_SET_INITIAL_PASSWORD, CAPABILITY_BULK_EDIT, CAPABILITY_BULK_EDIT_SCRIPT, CAPABILITY_MANAGE_COLLECTION,
    CAPABILITY_PUBLISH_STAGING
]

/**
 * the lunuc: scopes of a context, [] for an unlimited login
 */
export const getLunucScopes = (context) =>
    context && Array.isArray(context.accessScope) ?
        context.accessScope.filter(s => typeof s === 'string' && s.startsWith(LUNUC_SCOPE_PREFIX)) : []

export const isScopedContext = (context) => getLunucScopes(context).length > 0

export const scopeAllowsCapability = (context, capability) =>
    !isScopedContext(context) || SCOPED_DENIED_CAPABILITIES.indexOf(capability) < 0

const API_PREFIXES = (Array.isArray(config.API_PREFIX) ? config.API_PREFIX : [config.API_PREFIX]).filter(Boolean)

/**
 * true if the route of a request may use a limited login: POST /graphql, or POST to an api of
 * one of its scopes (/<API_PREFIX>/<slug>)
 */
export const isScopedRequestAllowed = (req, context = req.context) => {
    if (req.method !== 'POST') {
        return false
    }
    if (req.path === '/graphql') {
        return true
    }
    const match = /^\/([^/]+)\/(.+?)\/?$/.exec(req.path || '')
    if (!match || API_PREFIXES.indexOf(match[1]) < 0) {
        return false
    }
    return getLunucScopes(context).some(scope => scopes[scope] && (scopes[scope].apis || []).indexOf(match[2]) >= 0)
}

const allowedOperations = (context) => {
    const allowed = new Set(['__typename'])
    getLunucScopes(context).forEach(scope => {
        // unknown scopes allow nothing
        (scopes[scope] && scopes[scope].operations || []).forEach(op => allowed.add(op))
    })
    return allowed
}

// root field names of a selection set, fragments resolved
const rootFieldNames = (selectionSet, fragments, visited, names) => {
    if (!selectionSet) return names
    for (const selection of selectionSet.selections) {
        if (selection.kind === 'Field') {
            names.push(selection.name.value)
        } else if (selection.kind === 'InlineFragment') {
            rootFieldNames(selection.selectionSet, fragments, visited, names)
        } else if (selection.kind === 'FragmentSpread') {
            const name = selection.name.value
            if (!visited.has(name) && fragments[name]) {
                visited.add(name)
                rootFieldNames(fragments[name].selectionSet, fragments, visited, names)
            }
        }
    }
    return names
}

/**
 * @param document parsed and validated graphql document
 * @returns null if allowed, otherwise the error message
 */
export const checkScopedOperation = (context, document) => {
    if (!isScopedContext(context)) {
        return null
    }
    const allowed = allowedOperations(context)
    const fragments = {}
    document.definitions.forEach(d => {
        if (d.kind === 'FragmentDefinition') fragments[d.name.value] = d
    })
    // all operations of the document, not only the executed one: stricter and simpler
    for (const definition of document.definitions) {
        if (definition.kind !== 'OperationDefinition') continue
        if (definition.operation === 'subscription') {
            return 'subscriptions are not allowed with the scopes of this login'
        }
        const denied = rootFieldNames(definition.selectionSet, fragments, new Set(), [])
            .filter(name => !allowed.has(name))
        if (denied.length) {
            return `not allowed with the scopes of this login (${getLunucScopes(context).join(', ')}): ${[...new Set(denied)].join(', ')}`
        }
    }
    return null
}
