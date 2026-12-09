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
        accessTokens(all: Boolean): [AccessTokenInfo]
        # the scopes the current user can give a token
        accessTokenScopes: [AccessTokenScope]
    }

    type Mutation {
        createAccessToken(name: String!, scopes: [String]!, expiresInDays: Int): AccessTokenCreated
        revokeAccessToken(_id: ID!): AccessTokenInfo
    }
`
