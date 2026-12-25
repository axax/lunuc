export const AUTH_HEADER = 'authorization'
export const SESSION_HEADER = 'x-session'
export const HOSTRULE_HEADER = 'x-host-rule'
export const CLIENT_ID_HEADER = 'x-client-id'
export const TRACK_REFERER_HEADER = 'x-track-referer'
export const TRACK_IP_HEADER = 'x-track-ip'
export const TRACK_URL_HEADER = 'x-track-url'
export const TRACK_IS_BOT_HEADER = 'x-track-is-bot'
export const TRACK_USER_AGENT_HEADER = 'x-track-user-agent'
export const WEB_PARSER_HEADER = 'x-web-parser'

export const FORWARDED_FOF_HEADER = 'x-forwarded-for'
// set by the proxy of the web server (server/util/apiProxy.mjs) to "1" when the request and every
// forwarding address in it are loopback addresses - a client supplied value is always removed
export const LOCAL_REQUEST_HEADER = 'x-lunuc-local-request'

export const USE_COOKIES = true
export const CONTENT_LANGUAGE_HEADER = 'content-language'
export const AUTH_SCHEME = 'JWT'
export const SECRET_KEY = process.env.LUNUC_SECRET_KEY || 'fa-+3452sdfas!ä$$34dää$' /* set your own SECRET_KEY here. Only the server must know it */
export const AUTH_EXPIRES_IN = process.env.LUNUC_AUTH_EXPIRES_IN || '240d'
export const AUTH_EXPIRES_IN_COOKIE = process.env.LUNUC_AUTH_EXPIRES_IN_COOKIE || (1000 * 60 * 60 * 24 * 240)

export const HEADER_TIMEOUT = 60 * 1000 // time to send the headers of a request. Uploads (body) are not limited by it

export const ONE_DAY_IN_MS = 86400000