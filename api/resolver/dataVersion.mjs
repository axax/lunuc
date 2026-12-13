// versions of the data (staging), see api/util/dataVersion.mjs
import {listDataVersions, compareDataVersion, applyDataVersion, resetDataVersion} from '../util/dataVersion.mjs'

export const dataVersionResolver = (db) => ({
    Query: {
        dataVersions: (args, {context}) => listDataVersions({db, context}),
        compareDataVersion: ({version}, {context}) => compareDataVersion({db, context, version})
    },
    Mutation: {
        applyDataVersion: ({version, entries, force}, {context}) => applyDataVersion({db, context, version, entries, force: !!force}),
        resetDataVersion: async ({version, entries}, {context}) => ({count: await resetDataVersion({db, context, version, entries})})
    }
})
