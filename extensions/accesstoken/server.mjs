/**
 * Personal access tokens for the cli and AI agents: "Authorization: Bearer lunuc_pat_..." on
 * POST /graphql, always limited to lunuc: scopes (api/util/accessScope.mjs).
 * No build.json on purpose: the generated CRUD resolvers would expose the token hashes.
 */
import Hook from '../../util/hook.cjs'
import schema from './schema/index.mjs'
import resolver from './resolver/index.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {CAPABILITY_ACCESS_TOKENS, ACCESS_TOKEN_COLLECTION} from './constants.mjs'
import {applyAccessTokenLogin} from './util/accessToken.mjs'
import {registerMcpOAuthRoutes, createMcpOAuthIndexes} from './util/mcpOAuth.mjs'

Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolver(db))
})

Hook.on('schema', ({schemas}) => {
    schemas.push(schema)
})

Hook.on('index', ({db}) => {
    const collection = db.collection(ACCESS_TOKEN_COLLECTION)
    collection.createIndex({tokenHash: 1}, {unique: true})
        .catch(e => console.warn('accesstoken: could not create index', e.message))
    collection.createIndex({createdBy: 1, createdAt: -1})
        .catch(e => console.warn('accesstoken: could not create index', e.message))
    createMcpOAuthIndexes(db)
})

// OAuth for AI apps (e.g. Claude custom connector) on the MCP server, see util/mcpOAuth.mjs
Hook.on('appready', ({app, db}) => {
    registerMcpOAuthRoutes(app, db)
})

Hook.on('userCapabilities', ({capabilities}) => {
    capabilities.push(CAPABILITY_ACCESS_TOKENS)
})

// same roles as the export / import of pages as files (cms extension)
Hook.on('createUserRoles', ({userRoles}) => {
    userRoles.forEach(userRole => {
        if (['administrator', 'editor', 'developer', 'author'].indexOf(userRole.name) >= 0) {
            userRole.capabilities.push(CAPABILITY_ACCESS_TOKENS)
        }
    })
})

// login with a token (api/auth.mjs, only for requests without login)
Hook.on('requestContext', applyAccessTokenLogin)
