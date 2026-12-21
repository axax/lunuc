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

    # one field of an entry that differs between live and the version (null = not set there)
    type DataVersionFieldDiff {
        field: String
        live: String
        version: String
        # both values are text: show a line diff
        text: Boolean
    }

    type DataVersionEntryDiff {
        entry: String
        state: String
        action: String
        reason: String
        fields: [DataVersionFieldDiff]
    }

    type DataVersionResolveResult {
        entry: String
        # state after resolving (changed, same, new, deleted)
        state: String
    }

    type Query {
        dataVersions: [DataVersion]
        compareDataVersion(version: String!): [DataVersionEntry]
        # the differing fields of one entry ("Collection:_id"), loaded on demand
        dataVersionEntryDiff(version: String!, entry: String!): DataVersionEntryDiff
    }

    type Mutation {
        # entries: "Collection:_id" (default: everything), force: also entries with a conflict
        applyDataVersion(version: String!, entries: [String], force: Boolean): DataVersionApplyResult
        resetDataVersion(version: String!, entries: [String]): DataVersionResetResult
        # conflict of one entry: fromLive = fields that take the live value, the others keep the version
        resolveDataVersionConflict(version: String!, entry: String!, fromLive: [String]): DataVersionResolveResult
    }
`
