import {graphql, TOKEN_FIELDS} from '../components/AccessTokenSettings'
import {MCP_SCOPE} from '../constants.mjs'

/*
 Active connections of the logged in user that can use the MCP server (tokens with the scope lunuc:mcp:
 AI apps connected with OAuth and own tokens). Used by the MCP tab and the overview on the admin home.
 */
export const isActiveMcpToken = (token, now = Date.now()) =>
    !token.revoked && token.expiresAt > now && (token.scopes || []).indexOf(MCP_SCOPE) >= 0

export const loadMcpConnections = () =>
    graphql(`query accessTokenList{accessTokenList{${TOKEN_FIELDS}}}`).then(data => {
        const now = Date.now()
        return (data.accessTokenList || []).filter(token => isActiveMcpToken(token, now))
    })

export const revokeMcpConnection = _id =>
    graphql('mutation revokeAccessToken($_id:ID!){revokeAccessToken(_id:$_id){_id}}', {_id})
