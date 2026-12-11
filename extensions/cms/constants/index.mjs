export const CAPABILITY_MANAGE_CMS_PAGES = 'manage_cms_pages'
export const CAPABILITY_MANAGE_CMS_ELEMENTS = 'manage_cms_elements'
export const CAPABILITY_MANAGE_CMS_CONTENT = 'manage_cms_content'
export const CAPABILITY_MANAGE_CMS_TEMPLATE = 'manage_cms_template'
// code of a page that runs on the server (serverScript, dataResolver): administrator and developer,
// not editor. Server code has full access to the server (require, db) - only for trusted users
export const CAPABILITY_MANAGE_CMS_SERVER_CODE = 'manage_cms_server_code'
export const CAPABILITY_VIEW_CMS_EDITOR = 'view_cms_editor'
// export / import of pages as files (ZIP) - the files include script and serverScript
export const CAPABILITY_CMS_PAGE_FILES = 'cms_page_files'