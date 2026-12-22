// Capabilities needed in the main bundle of the client. Everything else is in capabilities.mjs (which also
// exports these): code of the main bundle must import from here, otherwise the whole list lands in main.bundle.js
export const CAPABILITY_ACCESS_ADMIN_PAGE = 'access_admin_page'
