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
        # value when the entry was copied into the version (null = not set or not known, see hasBase)
        base: String
        # state of both values: sent back with a new value (values), so nothing newer is overwritten
        hash: String
    }

    type DataVersionEntryDiff {
        entry: String
        state: String
        action: String
        reason: String
        # the live document from when the entry was copied into the version is known: automatic merge possible
        hasBase: Boolean
        fields: [DataVersionFieldDiff]
    }

    type DataVersionMergeResult {
        entry: String
        state: String
        hasBase: Boolean
        # fields only changed live (taken over), changed on both sides and merged, still in conflict
        fromLive: [String]
        merged: [String]
        conflicts: [String]
        written: Boolean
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
        # values: json {field: {value, hash}} new texts for fields in conflict (e.g. suggested by the AI), hash of the diff
        resolveDataVersionConflict(version: String!, entry: String!, fromLive: [String], values: String): DataVersionResolveResult
        # three way merge with live (dryRun: only show); remaining conflicts only with resolveRemaining (fromLive: those taking live)
        mergeDataVersionEntry(version: String!, entry: String!, fromLive: [String], dryRun: Boolean, resolveRemaining: Boolean, values: String): DataVersionMergeResult
    }
`
