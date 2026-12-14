/*
 Rights of a write that apply whatever the way: admin, graphql, MCP / AI agents, cli / ZIP import, clone.

 1. Declarative, per type (build.json "access"): GenericResolver checks the capability of
    "create" (createEntity), "update" (updateEntity) and "clone" (cloneEntity), e.g. Api, Hook and CronJob
    only with run_script - their script runs with all rights on the server.
 2. Rules that need the values (which fields change, compared with the db): the hook WRITE_ACCESS_HOOK,
    called by GenericResolver before createEntity, updateEntity and cloneEntity:

      Hook.on(WRITE_ACCESS_HOOK, async ({db, context, typeName, data, _id, operation}) => { ... })

    operation: 'create' | 'update' | 'clone'; data: the values that are written (clone: the values that
    replace the ones of the copied entry). A rule looks at its own typeName and throws to refuse the write.
    E.g. the code fields of a CmsPage (extensions/cms/util/serverCodeAccess.mjs).

 Neither runs with options.skipCheck (server side code, e.g. cronjobs).
 */
export const WRITE_ACCESS_HOOK = 'typeCheckWriteAccess'
