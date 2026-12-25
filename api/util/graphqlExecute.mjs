import {execute, specifiedRules, validateSchema, Source, GraphQLError,
        NoSchemaIntrospectionCustomRule} from 'graphql'
import {cachedParse, cachedValidate} from './graphqlDocumentCache.mjs'
import config from '../../gensrc/config.mjs'
import {checkScopedOperation} from './accessScope.mjs'
import {runWithVersion} from './versionOverlay.mjs'
import {VERSION_HEADER} from './requestVersion.mjs'

// Introspection only in dev; off in production so the schema isn't
// exposed to anonymous clients. Constant array -> stays cache-friendly
// for cachedValidate's sameRules check.
const validationRules = config.DEV_MODE
    ? specifiedRules
    : [...specifiedRules, NoSchemaIntrospectionCustomRule]

/*
 GraphQL over HTTP for /graphql (replaces express-graphql, which is no longer maintained and
 built its options and parsed the parameters again on every request).
 Same behaviour as express-graphql 0.12 (see the tests in test/unit/graphqlExecute.test.js):
 - parameters (query, variables, operationName) from the url and the request body
 - 400 for a missing query, invalid variables, syntax and validation errors and execution
   context errors, 500 if the result has no data
 - context = req, response via res.json, errors formatted with formatError
 GraphiQL is not offered (the route only accepts POST, GraphiQL needs GET).
 */

const httpError = (status, message, graphqlErrors) => {
    const error = new Error(message)
    error.status = status
    error.graphqlErrors = graphqlErrors
    return error
}

// without the limit of api/server.mjs (tests)
const DEFAULT_BODY_LIMIT = 1024 * 1024

// body of "Content-Type: application/graphql" (not read by the json / urlencoded parsers), with the
// same size limit as a json body (req._jsonBodyLimit, api/server.mjs)
const readGraphqlBody = (req) => new Promise((resolve, reject) => {
    const limit = req._jsonBodyLimit || DEFAULT_BODY_LIMIT
    const tooLarge = () => reject(httpError(413, 'request entity too large'))
    if (parseInt(req.headers['content-length']) > limit) {
        return tooLarge()
    }
    const chunks = []
    let size = 0
    const onData = chunk => {
        size += chunk.length
        if (size > limit) {
            // the rest is read and dropped (like express with a too large json body), otherwise the
            // connection stays open with unread data
            req.off('data', onData)
            req.resume()
            chunks.length = 0
            return tooLarge()
        }
        chunks.push(chunk)
    }
    req.on('data', onData)
    req.on('end', () => resolve({query: Buffer.concat(chunks).toString('utf8')}))
    req.on('error', reject)
})

const getParams = async (req) => {
    let body = req.body
    if ((!body || typeof body !== 'object' || Object.keys(body).length === 0) &&
        (req.headers['content-type'] || '').startsWith('application/graphql') && req.readable) {
        body = await readGraphqlBody(req)
    }
    if (!body || typeof body !== 'object' || Buffer.isBuffer(body)) {
        body = {}
    }
    const queryIndex = req.url.indexOf('?')
    const urlData = queryIndex >= 0 ? new URLSearchParams(req.url.substring(queryIndex + 1)) : null

    let query = urlData?.get('query') ?? body.query
    if (typeof query !== 'string') {
        query = null
    }
    let variables = urlData?.get('variables') ?? body.variables
    if (typeof variables === 'string') {
        try {
            variables = JSON.parse(variables)
        } catch (e) {
            throw httpError(400, 'Variables are invalid JSON.')
        }
    } else if (typeof variables !== 'object') {
        variables = null
    }
    let operationName = urlData?.get('operationName') ?? body.operationName
    if (typeof operationName !== 'string') {
        operationName = null
    }
    return {query, variables, operationName}
}

export const executeGraphqlRequest = async (req, res, {schema, rootValue, formatError}) => {
    let result
    try {
        const {query, variables, operationName} = await getParams(req)
        if (query == null) {
            throw httpError(400, 'Must provide query string.')
        }

        // cached by graphql-js on the schema object
        const schemaValidationErrors = validateSchema(schema)
        if (schemaValidationErrors.length > 0) {
            throw httpError(500, 'GraphQL schema validation error.', schemaValidationErrors)
        }

        let document
        try {
            document = cachedParse(new Source(query, 'GraphQL request'))
        } catch (syntaxError) {
            throw httpError(400, 'GraphQL syntax error.', [syntaxError])
        }

        const validationErrors = cachedValidate(schema, document, validationRules)
        if (validationErrors.length > 0) {
            throw httpError(400, 'GraphQL validation error.', validationErrors)
        }

        // logins limited to lunuc: scopes may only call the operations of their scopes
        const scopeError = checkScopedOperation(req.context, document)
        if (scopeError) {
            throw httpError(403, scopeError)
        }

        // _version as variable (/@version/slug, admin lists): the whole operation runs in that version
        const version = variables && variables._version && req.chooseVersion ? await req.chooseVersion(variables._version) : undefined
        if (version !== undefined && !res.headersSent) {
            // the client shows the version the data comes from (client/util/dataVersion.mjs)
            if (version) res.setHeader(VERSION_HEADER, version)
            else res.removeHeader(VERSION_HEADER)
        }
        const run = () => execute({
            schema,
            document,
            rootValue,
            contextValue: req,
            variableValues: variables,
            operationName
        })
        try {
            result = await (version === undefined ? run() : runWithVersion(version || undefined, run))
        } catch (contextError) {
            throw httpError(400, 'GraphQL execution context error.', [contextError])
        }
    } catch (rawError) {
        const error = rawError instanceof Error ? rawError : new Error(String(rawError))
        res.statusCode = error.status || 500
        result = {
            data: undefined,
            errors: error.graphqlErrors || [new GraphQLError(error.message, {originalError: error})]
        }
    }

    // no data = runtime error (the error itself is in the payload)
    if (res.statusCode === 200 && result.data == null) {
        res.statusCode = 500
    }

    res.json({
        ...result,
        errors: result.errors ? result.errors.map(formatError) : undefined
    })
}
