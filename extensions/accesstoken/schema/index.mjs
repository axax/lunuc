export default `
    type AccessTokenInfo {
        _id: ID!
        name: String
        # first characters of the token, to recognize it ("lunuc_pat_AbC123")
        prefix: String
        scopes: [String]
        createdAt: Float
        expiresAt: Float
        lastUsedAt: Float
        lastUsedIp: String
        revoked: Boolean
        # owner (only filled in the list of all tokens)
        username: String
    }

    type AccessTokenScope {
        name: String
        description: String
    }

    type AccessTokenCreated {
        # the token itself - only returned here, never again
        token: String
        accessToken: AccessTokenInfo
    }

    # an AI app (e.g. Claude) asks for access to the MCP server (OAuth, util/mcpOAuth.mjs)
    type McpAuthorizationRequest {
        clientName: String
        # host the app gets the access on (from its redirect uri)
        redirectHost: String
        scope: String
        expiresInDays: Int
    }

    type McpAuthorizationAnswer {
        # where the browser goes next: back to the app
        redirectUrl: String
    }

    type CliInfo {
        # format of export / import, the cli refuses other versions
        protocol: Int
        # version of the cli this server delivers (/cli.sh)
        version: String
    }

    type Query {
        # no login needed
        cliInfo: CliInfo
        # all: tokens of all users (needs manage_other_users)
        # (the type AccessToken has the generated accessTokens / createAccessToken of the types admin)
        accessTokenList(all: Boolean): [AccessTokenInfo]
        # the scopes the current user can give a token
        accessTokenScopes: [AccessTokenScope]
        mcpAuthorizationRequest(requestId: String!): McpAuthorizationRequest
    }

    type Mutation {
        issueAccessToken(name: String!, scopes: [String]!, expiresInDays: Int): AccessTokenCreated
        revokeAccessToken(_id: ID!): AccessTokenInfo
        answerMcpAuthorization(requestId: String!, allow: Boolean!): McpAuthorizationAnswer
    }
`
