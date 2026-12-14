// create / list / revoke own access tokens (administrator, editor, author by default)
export const CAPABILITY_ACCESS_TOKENS = 'access_tokens'

export const ACCESS_TOKEN_PREFIX = 'lunuc_pat_'
export const ACCESS_TOKEN_COLLECTION = 'AccessToken'

export const DEFAULT_EXPIRES_IN_DAYS = 90
export const MAX_EXPIRES_IN_DAYS = 365
// active (not revoked, not expired) tokens per user
export const MAX_TOKENS_PER_USER = 50

export const CLI_LOGIN_PATH = '/cli-login'

// connector of an AI app (e.g. Claude) with OAuth (util/mcpOAuth.mjs): page to allow it, under /profile
export const MCP_LOGIN_PATH = '/mcp-login'
// the MCP server (api system/ai/mcp) - the same path as the cli uses (cli/lib/mcp.mjs)
export const MCP_PATH = '/lunucapi/system/ai/mcp'
export const MCP_SCOPE = 'lunuc:mcp'

// format of export / import the cli of this server speaks (cli/lib/api.mjs CLI_PROTOCOL)
export const CLI_PROTOCOL = 1
