// versions of the data (staging), see api/util/dataVersion.mjs
import {
    listDataVersions, compareDataVersion, applyDataVersion, resetDataVersion, dataVersionEntryDiff, resolveDataVersionConflict,
    mergeDataVersionEntry
} from '../util/dataVersion.mjs'

export const dataVersionResolver = (db) => ({
    Query: {
        dataVersions: (args, {context}) => listDataVersions({db, context}),
        compareDataVersion: ({version, collection}, {context}) => compareDataVersion({db, context, version, collection}),
        dataVersionEntryDiff: ({version, entry}, {context}) => dataVersionEntryDiff({db, context, version, entry})
    },
    Mutation: {
        applyDataVersion: ({version, entries, force}, {context}) => applyDataVersion({db, context, version, entries, force: !!force}),
        resetDataVersion: async ({version, entries}, {context}) => ({count: await resetDataVersion({db, context, version, entries})}),
        resolveDataVersionConflict: ({version, entry, fromLive, values}, {context}) =>
            resolveDataVersionConflict({db, context, version, entry, fromLive, values}),
        mergeDataVersionEntry: ({version, entry, fromLive, dryRun, resolveRemaining, values}, {context}) =>
            mergeDataVersionEntry({db, context, version, entry, fromLive, dryRun, resolveRemaining, values})
    }
})
