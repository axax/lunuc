export default `

type CmsServerMethod{
    result: String
}
type CmsCustomData{
    data: String
}
type CmsPageStatus{
    user: UserPublic  
    data: String  
    editors: String
}

type CmsPageEditors{
    slug: String
    editors: String
}

type CmsPageChanged{
    slug: String
    userId: ID
    username: String
    modifiedAt: String
    fields: [String]
}

# a direct child of a folder (path): the folder path/name and / or the page path/name
type CmsPageGroupResult{
    name: String,
    # number of pages below path/name (without the page path/name itself)
    childrenCount: Int,
    # a page with the slug path/name exists
    hasPage: Boolean,
    # the page path/name: id, public, name (json of the localized name) and last change
    pageId: ID,
    pagePublic: Boolean,
    pageName: String,
    modifiedAt: Float
}

type CmsPagesExport{
    name: String
    data: String
    count: Int
}

type CmsPagesImportResult{
    created: Int
    updated: Int
    unchanged: Int
    skipped: Int
    # pages with fields changed in the zip and in the admin since the export (not written)
    conflicts: Int
    slugs: [String]
    errors: [String]
    warnings: [String]
}

type Query {
    exportCmsPages(ids:[ID], slugs:[String], _version: String, aiGuide: Boolean): CmsPagesExport
    cmsPageGroups(path:String,_version: String): [CmsPageGroupResult]
    cmsPage(slug: String!, props: String, query: String, nosession: String, editmode: Boolean, inEditor: Boolean, meta: String, dynamic: Boolean, _version: String): CmsPage
    cmsServerMethod(slug: String!, methodName: String!, args: String, props: String, query: String, _version: String, dynamic: Boolean): CmsServerMethod
    cmsPageStatus(slug: String!): CmsPageStatus
    # which saves of a page really changed a field: json {historyId: true|false} (revision view filter)
    cmsPageActivity(slug: String!, typing: Boolean, elementKey: String, elementLabel: String): CmsPageStatus
}

type Mutation {
    importCmsPages(data: String!, _version: String, createMissing: Boolean, dryRun: Boolean, force: Boolean): CmsPagesImportResult
}

type Subscription{
    cmsPageData: CmsPage
    cmsCustomData(filter:String): CmsCustomData
    cmsPageEditors(slug: String): CmsPageEditors
    cmsPageChanged(slug: String): CmsPageChanged
}
`
