# Export / import of db content as files

Pages, scripts and definitions live in the database. Three ways exchange them as files, all with the same folder layout and the rights of the user:

| Way | Where | Conflict check |
|---|---|---|
| CronJobs → folder `dbscripts/` on the server | `System: export all dbscripts`, `System: import all dbscripts` | `.export-state.json` per type folder |
| ZIP | Admin > System > Export / Import, GraphQL `exportAllTypeFiles` / `importAllTypeFiles` | `_export-state.json` per type folder |
| lunuc cli (`lunuc pull` / `push`), uses the ZIP api | `cli/README.md` | `_export-state.json` |

A part of the export: `exportAllTypeFiles(entries: ["cmspages/home", "cronjobs/System__Foo"])` returns the same files as the export of everything, only for these entries (folder, or the name in the import result). `exportAllTypeFilesEntries` lists all entries with a hash of their content, computed by MongoDB without loading them. A type registered with `registerTypeFiles` needs `entryList` for this, otherwise it is exported as a whole and filtered.

`dbscripts/` is only an export: gitignored, one per host, may be missing or outdated. The database is the source of truth.

## Files

| Folder | Type | Files per entry |
|---|---|---|
| `cmspages/<slug>/` | CmsPage | `page.json` (all attributes, required), `template.json`, `style.css`, `script.js`, `serverScript.js`, `dataResolver.json`, `resources.json`, `manual.md` |
| `cronjobs/<name>/` | CronJob | `meta.json`, `script.js` or `script.py` |
| `hooks/<name>/`, `apis/<slug>/`, `botcommands/<name>/` | Hook, Api, BotCommand (extension bot) | `meta.json`, `script.js` |
| `genericdatadefinitions/<name>/` | GenericDataDefinition | `meta.json`, `structure.json` |
| `hostrules/<domain>/` | only ZIP / cli | `meta.json`, only the fields of `HOSTRULE_FILE_KEYS`, see `hostrules.md` |

## Editing the files

- Never edit `.export-state.json` / `_export-state.json` (hashes of the values at export time). Don't rename folders.
- A missing file leaves the field unchanged, an empty file clears it. `null` attributes are not set, use `""` to clear a text.
- Ids and dates: `{"$oid": "…"}`, `{"$date": "…"}`. `_id`, `modifiedAt`, `createdBy` are never written by an import.
- **New entry:** new folder with `page.json` / `meta.json` without `_id`. This works for all types. The CronJob import writes the new `_id` back into the file. A new CronJob runs on its schedule at once unless `meta.json` has `"active": false`.
- **Delete:** `"_delete": true` in `page.json` / `meta.json`. Deleting the folder deletes nothing.
- **Renaming a page (slug):** in `dbscripts/` the page is found by `_id`, so a changed `slug` renames it. In a ZIP / with the cli a page is found by `slug`, so a changed slug creates a **new** page.
- Secrets in attributes (`baPassword` of an Api) are not exported. Don't write secrets into scripts.
- Scripts of CronJobs, Hooks, Apis and serverScripts run inside lunuc, not as standalone Node: `this.db`, `this.context`, `this.log` (CronJob), `await requireAsync('@api/…' | '@ext/…' | '@util/…')`.
- CmsPage files: rules and check command in `cms.md`.

## How the import decides

Per field, compared with the state at export time:

| Changed in | Result |
|---|---|
| file only | imported |
| admin only | kept |
| file and admin | conflict, field not written (`FORCE` / `force`: file wins) |

- An entry whose `_id` is in the db but has no baseline: the CronJob skips it ("run the export first"). The ZIP import lets the file win and reports a warning.
- An entry deleted in the admin is not created again by the CronJob.
- `_delete` only deletes if the entry is unchanged in the admin since the export, otherwise it is a conflict. Without baseline only with force. The cli asks before it deletes (`lunuc push`, see `cli/README.md`).
- Without a usable `_id`, an existing entry with the same import key is updated instead of creating a duplicate (`importKey` of the type, else its first unique index, `api/util/importKey.mjs`): Api `slug`, Hook `hook` + `name`, BotCommand `bot` + `name`, GenericDataDefinition `name`, CronJob `key`. Several matches = error.

**The options are constants at the top of the CronJob scripts; check them before a run:**
- Export: with `FORCE = false` entries with local changes that were not imported yet are kept (number in the log). `FORCE = true` resets the folder to the database, these changes are lost. `REMOVE_STALE = true` removes folders of deleted entries.
- Import: `DRY_RUN`, `FORCE`, `CREATE_NEW_PAGES`, `CREATE_NEW_ENTRIES`.

## Rights

- CronJobs run with the rights of their creator: create them as admin.
- "Export / import all" needs `export_import_data` plus the capability of each type: `run_script` for CronJob, Hook, Api, BotCommand, `cms_page_files` for pages.
- `serverScript` and `dataResolver` are only imported with `manage_cms_server_code`, otherwise left unchanged and reported.
- The baseline of a ZIP comes from the uploader: a safety net against lost updates, no access control.

## Deploying to a server as an agent

Preferred: a cli project folder (`lunuc pull`, edit, `lunuc push`). It has a conflict check.

Without the cli, in a browser with an admin session on the target host:
1. Zip only the changed entry folders with their type folder (a common root folder like `dbscripts/` is removed), base64-encode the ZIP.
2. `POST /graphql` with `mutation($data:String!){importAllTypeFiles(data:$data,dryRun:true){created updated deleted unchanged skipped conflicts names errors warnings}}`.
3. Show the result to the user, then run it with `dryRun:false`.

Files from `dbscripts/` have no `_export-state.json`, so there is **no conflict check**: admin changes since the last export are overwritten. Run the export CronJob on the host afterwards, otherwise a later import reports conflicts.

## Entries every installation gets from lunuc.com

The CronJob `LUNUC: Copy important db entries` (`*/10 * * * *`) copies the shared entries from the database of lunuc.com into the one of the installation: static files (`robots.txt`, `llms.txt`, cli scripts), Apis (e.g. `sitemap.xml`), CronJobs (also itself), key values and CmsPages (`core/…`, `system/…`). The list is the constant `COLLECTIONS` at the top of its script.

- **Change these entries only on lunuc.com.** A change on another installation is overwritten: at the next change on lunuc.com, at the latest by the full comparison once a day (`FULL_COMPARE_HOUR`). Don't push them from the files of a customer either.
- One way, only new and changed entries (`modifiedAt`) are written. An entry removed from the list stays on the installations and is no longer updated.
- Staging: copies of these CmsPages and Apis in a version are discarded (`DISCARD_IN_VERSIONS`), so staging shows the same as live. See `staging.md`.
- `execfilter` excludes the source server and the development machines.
- New shared page or Api: add the slug to `COLLECTIONS`. Site-specific entries don't belong there.

## Impex: declarative data import

JSON files with operations, inspired by SAP Commerce. Impl. `api/util/impex.mjs`, page `system/impex`, CronJob `System: run impex` for `dbscripts/impex/`:

- `scripts/`, `files/` (optional): files used with `$file` / `$uploadFile`.
- `pending/`: files to import, in alphabetical order (prefix `YYYY-MM-DD_NN_`). `done/`: imported files with their `.log`.
- Set `DRY_RUN = true` in the CronJob, check `pending/<file>.dryrun.log`, then run with `DRY_RUN = false`.
- With errors the file stays in `pending/` with a `.log`. Fix and run again, `INSERT_UPDATE` is idempotent.

```json
{
  "description": "what this file does",
  "allowRemove": false,
  "operations": [{
    "mode": "INSERT_UPDATE", "type": "GenericData", "definition": "ThalGeschaeftsberichtBereich",
    "key": ["slug"], "replace": [], "defaults": {},
    "items": [{"name": "Gemeindehaushalt", "slug": "gemeindehaushalt", "parent": {"$ref": {"slug": "finanzen-und-jahresrechnungen"}}}]
  }]
}
```

| Property | Meaning |
|---|---|
| `mode` | `INSERT` (error if it exists), `UPDATE` (error if missing), `INSERT_UPDATE` (default), `REMOVE` (needs `"allowRemove": true`) |
| `type` | one of `DEFAULT_ALLOWED_TYPES`: GenericDataDefinition, GenericData, CronJob, Hook, Api, KeyValue, KeyValueGlobal, Media. **Not CmsPage** |
| `definition` | GenericData only: name of the GenericDataDefinition |
| `key` | fields that identify an entry (GenericDataDefinition: default `name`) |
| `replace` | object fields that are replaced; others are merged one level deep |
| `defaults` | merged into every item |
| `stringify` | fields stored as JSON string (e.g. `KeyValueGlobal.value`) |
| `mergeArray` | `{"value": "name"}`: merge into the existing array by `name`. `{"name": "x", "$remove": true}` removes an element |
| `multi` | UPDATE only: every match (`"key": []` = all entries of the type / definition). Otherwise several matches are an error |
| `transform` | UPDATE only: JS function body, inline or `{"$file": "x.js"}`, gets `input = {doc, data, values, item}`, returns the fields to write or `null` to skip |

GenericData: an item without `data` *is* the data, keys are relative to `data`.

| Value | Result |
|---|---|
| `{"$ref": {"slug": "x"}}` | id (string) of an entry of the same type / definition, also one created earlier in the file. Other type: `{"$ref": {"type": "GenericData", "definition": "Other", "slug": "x"}}`. Array of refs = array of ids. `"as": "objectId"` = ObjectId |
| `{"$file": "scripts/x.js"}` | text of a file, relative to the impex file |
| `{"$json": {…}}` | JSON string |
| `{"$oid": "…"}`, `{"$date": "…"}` | ObjectId, Date |
| Media: `"$uploadFile": "files/x.jpg"` or `"$uploadBase64": "…"` | the file is stored under the `_id` of the entry. With `"key": ["_id"]` and `"_id": {"$oid": "…"}` references of the source system stay valid |

Running an impex, also a dry run, needs `admin_options`. Writes go through `GenericResolver` (rights, hooks, caches). Owner of new entries: the user chosen in `system/impex`, else `"createdBy"` (username or id) at the top level of the file, else the running user; another user needs `manage_other_users`. Existing entries keep their owner.
