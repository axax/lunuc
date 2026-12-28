# Versions of the data (staging)

A version only holds what was changed, created or deleted in it. Everything else comes read-only from live.

**Rules for code**
- Always use the type name as collection name, never build `<Type>_<version>` yourself. The overlay (`api/util/versionOverlay.mjs`) wraps the methods of the mongodb `Collection` and picks the right data.
- In a version (`getCurrentVersion()`) nothing may have an effect outside the data of the version: files, search index, websockets, registered hooks / CronJobs, external services. Skip it and do it in the hook `dataVersionApplied` / `dataVersionReset` (both run on live).
- Caches and in-flight maps of a module: key per version with `versionKey(key)`. `util/cache.mjs` does this itself.
- Background work outside a request (timers, queues, startup): `runRequestContext({}, fn)` = live. Inside a request: `runLive(fn)`, `runWithVersion(version, fn)`. Worker threads get `versionContext` (`setDefaultVersionContext`).
- Before a side effect that only makes sense on live (e.g. writing a file for a new Media): `assertLiveWritable(collection)`.
- Not supported in a version (throws): `$out` / `$merge`, stages that must come first (`$text`, `$geoNear`, `$search`, …), `drop`, `rename`, `watch`, bulk builders.

## Storage

- Versioned: types with `collectionClonable: true` (CmsPage, Media, GenericData, CronJob, Api, Hook, …) and `KeyValueGlobal` (`VERSIONED_CORE_COLLECTIONS`).
- Collection `<Type>_<version>`: changed `_v: {hash}`, new `_v: {hash: null}`, deleted `_v: {hash, deleted: true}`. `hash` = the live document when it was copied, `_v.base` = that document itself (only read for a merge).
- Reads merge both with `$unionWith` (leading `$match` first, so the indexes of live are used); writes copy on write. Without a version nothing changes.

## Which version a request gets

`api/util/requestVersion.mjs`, in this order:
1. chosen: header `x-lunuc-version`, cookie `lunucVersion`, graphql variable `_version` (also urls `/@<version>/<slug>`). `live` chooses live.
2. hostrule `version` (e.g. staging host via `subDomains`)
3. live

Only logins with `view_staging` (all roles but subscriber) see a version, everybody else sees live.

| Hostrule field | Effect |
|---|---|
| `version` | the host shows this version. It requires a login and is `noindex` |
| `versionPublic: true` | that version without login |
| `stagingVersion` | version to work in, default `staging` |
| `stagingPublic: true` | the host shows live, but everybody can open `stagingVersion` with `?lunucVersion=<version>`: use a name that is hard to guess |
| `protectLive: true` | users of the admin and limited logins (cli, MCP) without `publish_staging` can't write versioned data on live. Visitors (e.g. forms) are not affected |

Allowed names: those in the hostrules, `staging`, and versions that already have changes. Only users with `publish_staging` create a new one, otherwise the choice is ignored (live).

Limited logins (`lunuc:` scopes) never get `publish_staging`: agents work in the version, a person applies it.

## Overview, apply, discard

Admin page `/admin/staging`, server `api/util/dataVersion.mjs`, client `client/util/dataVersion.mjs`. An entry is named `"Collection:_id"`.

| GraphQL | Needs |
|---|---|
| `dataVersions`, `compareDataVersion` (optional `collection`: only one type), `dataVersionEntryDiff` (fields of one entry) | `access_admin_page` |
| `applyDataVersion`, `resetDataVersion` | `publish_staging` |
| `resolveDataVersionConflict(version, entry, fromLive, values)`: fields in `fromLive` take the live value, the rest keeps the version | `publish_staging` |
| `mergeDataVersionEntry(…, dryRun, resolveRemaining)`: three-way merge | dry run `access_admin_page`, writing `publish_staging` |

- Shown in the admin: banner above the lists of versioned types, e.g. pages and medias (`StagingBanner` in `TypesContainer`), marks in the CmsPage list (`CmsPageStaging`), menu entry with the number of open changes (`client/util/openChanges.mjs`) with `publish_staging` or `view_staging`, for other users of the admin where staging is used (in a version, live protected, or open changes).
- Conflict = the live entry changed after it was copied into the version.
- Fields with runtime state (`typeFiles: false`, e.g. `CronJob.lastRunAt`, `Api.accessCount`) are not compared: they are neither a change nor a conflict, and apply keeps the value of live.
- Merge (`api/util/versionMerge.mjs`): fields changed only live are taken; fields changed on both sides are merged, JSON (also JSON text like `template`) key by key, other text line by line. The rest stays a conflict per field. Entries without `_v.base` (copied before it existed) can only be resolved by hand.
- For a long text every differing place can be taken from live or the version (`textParts` / `joinParts` in `client/util/lineDiff.mjs`). The new text is sent as `values` and written by GenericResolver with all write rights of the type.
- Resolving and merging only write the version. The entry can be applied afterwards.
- MCP tool `stagingStatus`: current version and its open changes.

Hooks:

| Hook | Arguments |
|---|---|
| `dataVersionEntries` | version, collection, entries (add `url` / `previewUrl`) |
| `dataVersionApplied` | db, context, version, `applied: [{collection, _id, action, before, after}]` |
| `dataVersionReset` | db, context, version, collections, `removed: [{collection, _id, created, doc}]` |

## What behaves differently in a version

- CmsPages and Apis that come from lunuc.com (e.g. `core/dropdown`) can't be changed permanently in a version: the CronJob `LUNUC: Copy important db entries` discards their copies (`import-export.md`).
- Hooks changed, created or deleted in a version run for requests of that version instead of the live hook. Effects outside the data (e.g. mails) still happen.
- Frontend hooks and CronJob schedules are only registered after apply. «Run now» uses the data of the version.
- The search shows live.
- A media file can't be replaced (a new upload is a new Media).
- `KeyValueGlobal` with `asFile` uses `KeyValueGlobal_<key>.<version>.txt` until apply.
- Websockets: events of versioned data only reach the websockets of the same version. Mark own triggers with `addVersionedTrigger(name)` (`api/subscription.mjs`).
