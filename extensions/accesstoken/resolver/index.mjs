import fs from 'fs'
import path from 'path'
import Util from '../../../api/util/index.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {getAccessScopes, isScopedContext} from '../../../api/util/accessScope.mjs'
import {
    CAPABILITY_ACCESS_TOKENS, ACCESS_TOKEN_COLLECTION, DEFAULT_EXPIRES_IN_DAYS, MAX_EXPIRES_IN_DAYS, MAX_TOKENS_PER_USER,
    CLI_PROTOCOL
} from '../constants.mjs'
import {clearAccessTokenCache, toObjectId, createAccessTokenDoc} from '../util/accessToken.mjs'
import {getMcpAuthorizationRequest, answerMcpAuthorization} from '../util/mcpOAuth.mjs'

let cliVersion
const getCliVersion = () => {
    if (cliVersion === undefined) {
        try {
            cliVersion = JSON.parse(fs.readFileSync(path.join(path.resolve(), 'cli', 'package.json'), 'utf8')).version
        } catch (e) {
            cliVersion = null
        }
    }
    return cliVersion
}

// never returns the hash
const toInfo = (doc, username) => ({
    _id: doc._id.toString(),
    name: doc.name,
    prefix: doc.prefix,
    scopes: doc.scopes || [],
    createdAt: doc.createdAt,
    expiresAt: doc.expiresAt,
    lastUsedAt: doc.lastUsedAt,
    lastUsedIp: doc.lastUsedIp,
    revoked: !!doc.revoked,
    username
})

/**
 * managing tokens needs a normal login: a token (or any login limited to scopes) can never
 * create, list or revoke tokens (the operations are not in any scope either)
 */
export const checkCanManage = async (db, context) => {
    Util.checkIfUserIsLoggedIn(context)
    if (isScopedContext(context)) {
        throw new Error('not allowed with a login limited to scopes')
    }
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_ACCESS_TOKENS)
}

/**
 * scopes the user may give a token: the user needs one of the capabilities in "requires"
 */
export const availableScopes = async (db, context) => {
    const scopes = getAccessScopes()
    const result = []
    for (const name of Object.keys(scopes)) {
        if (scopes[name].internal) continue
        const requires = scopes[name].requires || []
        let ok = requires.length === 0
        for (const capability of requires) {
            if (ok) break
            ok = await Util.userHasCapability(db, context, capability)
        }
        if (ok) {
            result.push({name, description: scopes[name].description})
        }
    }
    return result
}

export default db => ({
    Query: {
        cliInfo: () => ({protocol: CLI_PROTOCOL, version: getCliVersion()}),
        accessTokenList: async ({all}, {context}) => {
            await checkCanManage(db, context)
            const collection = db.collection(ACCESS_TOKEN_COLLECTION)
            const projection = {tokenHash: 0}
            if (all) {
                await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
                const docs = await collection.find({}, {projection}).sort({createdAt: -1}).limit(1000).toArray()
                const names = {}
                for (const doc of docs) {
                    const id = doc.createdBy && doc.createdBy.toString()
                    if (id && names[id] === undefined) {
                        const user = await Util.userById(db, id)
                        names[id] = user ? user.username : '?'
                    }
                }
                return docs.map(doc => toInfo(doc, doc.createdBy && names[doc.createdBy.toString()]))
            }
            const docs = await collection.find({createdBy: toObjectId(context.id)}, {projection}).sort({createdAt: -1}).toArray()
            return docs.map(doc => toInfo(doc))
        },
        accessTokenScopes: async ({}, {context}) => {
            await checkCanManage(db, context)
            return availableScopes(db, context)
        },
        // the page to allow an AI app (util/mcpOAuth.mjs)
        mcpAuthorizationRequest: async ({requestId}, {context}) => {
            await checkCanManage(db, context)
            return getMcpAuthorizationRequest(db, requestId)
        }
    },
    Mutation: {
        issueAccessToken: async ({name, scopes, expiresInDays}, {context}) => {
            await checkCanManage(db, context)

            name = typeof name === 'string' ? name.trim() : ''
            if (!name || name.length > 100) {
                throw new Error('name is required (max. 100 characters)')
            }
            const allowed = (await availableScopes(db, context)).map(s => s.name)
            scopes = [...new Set(scopes || [])]
            if (scopes.length === 0) {
                throw new Error('at least one scope is required')
            }
            const notAllowed = scopes.filter(s => allowed.indexOf(s) < 0)
            if (notAllowed.length) {
                throw new Error(`scope not available: ${notAllowed.join(', ')}`)
            }
            const days = expiresInDays === undefined || expiresInDays === null ? DEFAULT_EXPIRES_IN_DAYS : expiresInDays
            if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRES_IN_DAYS) {
                throw new Error(`expiresInDays must be between 1 and ${MAX_EXPIRES_IN_DAYS}`)
            }

            const {token, doc} = await createAccessTokenDoc(db, {
                userId: context.id, name, scopes, days,
                userAgent: context.requestInfo ? context.requestInfo.userAgent : undefined
            })
            return {token, accessToken: toInfo(doc)}
        },
        answerMcpAuthorization: async ({requestId, allow}, {context}) => {
            await checkCanManage(db, context)
            if (allow && !(await availableScopes(db, context)).some(s => s.name === 'lunuc:mcp')) {
                throw new Error('scope not available: lunuc:mcp')
            }
            return answerMcpAuthorization(db, {requestId, allow, userId: context.id})
        },
        revokeAccessToken: async ({_id}, {context}) => {
            await checkCanManage(db, context)
            const id = toObjectId(_id)
            if (!id) {
                throw new Error('invalid id')
            }
            const collection = db.collection(ACCESS_TOKEN_COLLECTION)
            const doc = await collection.findOne({_id: id})
            if (!doc) {
                throw new Error('token not found')
            }
            if (!doc.createdBy || doc.createdBy.toString() !== context.id) {
                await Util.checkIfUserHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
            }
            await collection.updateOne({_id: id}, {$set: {revoked: true, revokedAt: Date.now(), revokedBy: toObjectId(context.id)}})
            clearAccessTokenCache(doc.tokenHash)
            delete doc.tokenHash
            return toInfo({...doc, revoked: true})
        }
    }
})
