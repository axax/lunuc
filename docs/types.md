# Types (`build.json`)

A type is a MongoDB collection plus its generated GraphQL schema, resolvers and admin form. Types are declared in `extensions/<name>/build.json`.
After a change gensrc must be regenerated (webpack build / dev server) before the api sees it.

Not to be confused with **generic types** (`GenericDataDefinition`, created in the admin, entries in `GenericData`): see `ai/types-reference.md`.

```json
{"types": [{
  "name": "Product",
  "fields": [
    {"name": "name", "required": true, "index": 1},
    {"name": "price", "type": "Float", "uitype": "number"},
    {"name": "image", "type": "Media"},
    {"name": "categories", "type": "ProductCategory", "multi": true}
  ]
}]}
```

## Rules

- Prefer a type over hand-written schema / resolvers. Lists and CRUD go through `GenericResolver` (`api/resolver/generic/genericResolver.mjs`).
- Every collection has a type, also internal ones that an extension manages itself. For those: leave fields out of the type that must never be read (hashes), and block generic writes with an `access` capability nobody has (example: `no_generic_write` in `extensions/accesstoken/build.json`).
- Types with code that runs on the server need `access` for `create`, `update` **and** `clone` (Api, Hook, CronJob: `run_script`).
- `createdBy` is reserved, it is added automatically.

## Type properties

| Property | Meaning |
|---|---|
| `name`, `fields` | name of the type / collection, list of fields |
| `access` | capability per operation: `create`, `update`, `clone`, `read`, `subscribe`. Value: `"run_script"`, `{"capability": "…"}` or `{"role": "…"}` (also a capability, not a role name). `"anonymous"` = everybody. Without `read`, users see their own entries and those of their groups (`ownerGroup`); `manage_other_users` sees everything. **Whoever has the capability of `read`, `update` or `delete` gets all entries**, not only the own ones: leave these out if users work with their own entries. Without `create` everybody with a login can create entries |
| `collectionClonable` | the type has versions of its data, see `staging.md` |
| `entryClonable` | single entries can be copied |
| `noUserRelation` | no `createdBy` |
| `importKey` | fields that identify an entry on file import without a usable `_id`, e.g. `["slug"]`, see `import-export.md` |
| `indexes` | additional indexes `[{"fields": {"key": 1}, "options": {"unique": true}}]` |
| `createdByIndex: false` | no automatic index on `createdBy` (types with many inserts) |
| `genResolver: false`, `genSchema: false` | not generated, the extension brings its own (e.g. Post) |
| `mutationResult` | return type of mutations, default `<Name>Status` |
| `backupEssential: false` | deselected with "Essential only" in the db dump dialog (logs, tracking, history) |
| `browser: false` | left out of the public browser bundle. `getTypeQueries` then only works in the admin |
| `hideInTypes: true` | not in the admin list of types. Needed if the type has no generated query |
| `mcp: false` | hides the type from the AI tools (`getMcpTypes` in the Api `system/ai/mcp`, also used by `system/llm`) |

## Field properties

| Property | Meaning |
|---|---|
| `name`, `label` | name, label in the form |
| `type` | `String` (default), `Int`, `Float`, `Boolean`, `ID`, `Object` or the name of another type (reference, stored as id) |
| `multi` | several values |
| `localized` | one value per language |
| `required`, `unique` | |
| `defaultValue` | value of a new entry (`$HOST`, `$TOKEN` = current host, random id) |
| `enum` | fixed choices, shown as select |
| `index` | db index: `1`, `-1` or `"text"`. `compoundIndex` for several fields |
| `hidden` | not in the admin form and not in the generated type definitions of the client. Exceptions: `searchable: true` (still searched), `includeInQuery: true` (still loaded) |
| `alwaysLoad: false` | not loaded in lists (large fields) |
| `vagueSearchable: false` | not part of the general search of a list, only found with `field=…` (large texts: searching them reads every document) |
| `readOnly` | can't be written through the generated api |
| `dynamic` | computed, not stored |
| `alwaysUpdate` | sent on every save, also unchanged |
| `hash` | password field: stored hashed, never shown in the history |
| `typeFiles: false` | runtime state (e.g. `lastRunAt`), not part of file export / import, not compared between live and a version (staging) |
| `clone` | value of the field in a copy, a template over the entry: `"${name} (copy)"`, `false` |
| `pickerField` | field(s) of the referenced type shown in the picker |
| `uitype` | form element. Default by type / `enum`; common: `number`, `datetime`, `date`, `textarea`, `html`, `jseditor`, `json`, `type_picker`, `select`, `color_picker`, `image`, `wrapper`. Full list: `client/components/GenericForm.js`; more through the hook `GenericFormField` |
| `height` | height of a code editor (`editor`, `htmlEditor`, `json`, …), e.g. `"16rem"`, default `30rem` |
| `tab`, `newLine`, `fullWidth`, `twoThirdWidth`, `thirdWidth`, `fourthWidth` | layout from md on, default half width |
| `placement: "header"` | in the header of the dialog, otherwise above the form (small fields, e.g. a draft switch) |
| `dependsOnForm` | rendered again when another value of the form changes (custom fields that read other values) |

## Excel fields (extension media)

- `uitype: "excelSheet"`: select with the sheets of the file in `mediaField` (default `excel`). A choice writes the used range to `rangeField` (default `excelRange`, `false` = keep the range).
- `uitype: "excelPreview"`: preview, the range can be selected with the mouse. Properties `mediaField`, `sheetField`, `rangeField`, `headerRowsField`, `sumOnlyField`, `maxHeight`.
- Both need `dependsOnForm: true`.
- The cms component `ExcelTable` renders the same table on a page (`extensions/media/components/ExcelTable.js`): props `excel`, `sheet`, `range`, `headerRows`, `sumOnly`, `caption`; css `.excel-table`, `tr.is-sum`, `tr.is-section`, `.is-num`.
