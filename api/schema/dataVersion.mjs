// versions of the data (staging), see api/util/dataVersion.mjs
export const dataVersionSchemaRaw = `
    type DataVersionCollection {
        collection: String
        count: Int
    }

    type DataVersion {
        name: String
        total: Int
        collections: [DataVersionCollection]
    }

    type DataVersionEntry {
        # "Collection:_id" - the value for apply / reset
        entry: String
        collection: String
        _id: String
        # new, changed, deleted, conflict, same
        state: String
        # insert, replace, delete
        action: String
        reason: String
        label: String
        # changed fields of a changed entry
        fields: [String]
        modifiedAt: Float
        # the entry live / in the version (if an extension knows it, e.g. cms pages)
        url: String
        previewUrl: String
    }

    type DataVersionApplyResult {
        applied: [String]
        conflicts: [String]
        failed: [String]
    }

    type DataVersionResetResult {
        count: Int
    }

    type Query {
        dataVersions: [DataVersion]
        compareDataVersion(version: String!): [DataVersionEntry]
    }

    type Mutation {
        # entries: "Collection:_id" (default: everything), force: also entries with a conflict
        applyDataVersion(version: String!, entries: [String], force: Boolean): DataVersionApplyResult
        resetDataVersion(version: String!, entries: [String]): DataVersionResetResult
    }
`
