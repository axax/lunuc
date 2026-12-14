/**
 * Personal access tokens for the cli and AI agents: "Authorization: Bearer lunuc_pat_..." on
 * POST /graphql, always limited to lunuc: scopes (api/util/accessScope.mjs).
 * build.json: the types are visible in the admin under Types (read, delete); creating and changing go
 * only through this api, the hashes are not part of the type.
 */
import Hook from '../../util/hook.cjs'
import schema from './schema/index.mjs'
import resolver from './resolver/index.mjs'
// generated from build.json (types AccessToken, McpOAuth*: list and delete under Types)
import schemaGen from './gensrc/schema.mjs'
import resolverGen from './gensrc/resolver.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {CAPABILITY_ACCESS_TOKENS, ACCESS_TOKEN_COLLECTION} from './constants.mjs'
import {applyAccessTokenLogin, clearAccessTokenCache} from './util/accessToken.mjs'
import {ObjectId} from 'mongodb'
import {registerMcpOAuthRoutes, createMcpOAuthIndexes} from './util/mcpOAuth.mjs'

Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolverGen(db))
    deepMergeToFirst(resolvers, resolver(db))
})

Hook.on('schema', ({schemas}) => {
    schemas.push(schemaGen)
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

// a token deleted under Types ends right away (the lookup is cached per api process)
Hook.on('typeBeforeDelete', async ({db, type, data}) => {
    if (type !== 'AccessToken' || !data || !data._id) return
    try {
        const doc = await db.collection(ACCESS_TOKEN_COLLECTION).findOne({_id: new ObjectId(data._id)}, {projection: {tokenHash: 1}})
        if (doc) clearAccessTokenCache(doc.tokenHash)
    } catch (e) {
        console.warn('accesstoken: could not clear the cache of a deleted token', e.message)
    }
})

// login with a token (api/auth.mjs, only for requests without login)
Hook.on('requestContext', applyAccessTokenLogin)
