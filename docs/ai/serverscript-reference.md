# Lunuc serverScript Reference

*Reference for the `serverScript` element of a Lunuc component. Load this before writing or modifying server-side methods; the main Lunuc Components Specification carries only a stub. All other rules of that specification — especially the `<lunuc_component>` output format — remain in force.*

* **Type:** JavaScript
* **Runs:** Server-side
* **Purpose:** Server-side methods callable from the client script via
  `serverMethod('name', args)` and from the template via `this.serverMethod('name', args)`.
  Completely independent from the `dataResolver`.
* **Available on `this`:** `db`, `req`, `context` (login: `id`, `username`, `lang`), `GenericResolver`, `ObjectId`.
  Modules: `await requireAsync('@api/…')`, `'@ext/…'`, `'@util/…'`.
* Do not declare `result` at the top level of the serverScript.

```javascript
const getMyData = async (args) => {
  return await this.db.collection('Data').findOne(/* ... */);
};
```

## Security

Every function and variable declared in the serverScript can be called with any `args` by **everybody who can open the page**, except names starting with `_` (use that for helpers).

* Check the rights in the method (`this.context.id`, a capability) before it reads or writes data that is not public.
* Never pass `args` unchecked into a filter, a query or a write. `skipCheck: true` in the examples below turns off all checks of the GenericResolver — leave it out when the rights of the user should apply.

## Response of a serverMethod call

The GraphQL response always wraps the return value under `data.cmsServerMethod`.
The `result` field is **not** the raw return value — it is the return value
**serialized to a JSON string**: objects, arrays, numbers, … are stringified, so the
client must `JSON.parse()` them before use. A returned **string is passed on as it is**
— do not parse it. If the method throws, `result` is `{"error": …}`.

```json
{
  "data": {
    "cmsServerMethod": {
      "result": "{\"_id\":\"6a535ece0d89deb0e0644083\"}"
    }
  },
  "isAuth": true
}
```

| Field                     | Type    | Description                                                        |
|---------------------------|---------|-------------------------------------------------------------------|
| `data.cmsServerMethod`    | Object  | Wrapper for every serverMethod response                           |
| `data.cmsServerMethod.result` | String  | The method's return value, JSON-stringified (parse it client-side) |

Parsing on the client:

```javascript
const response = await serverMethod('getMyData', args)
const data = JSON.parse(response.data.cmsServerMethod.result)
// data => { _id: "6a535ece0d89deb0e0644083" }
```

## Query data

Use `GenericResolver.entities` to query generic-type entries. It returns a paged
result set and supports filtering, projection and caching.

```javascript
const entities = await this.GenericResolver.entities(this.db, this.context, 'GenericData',
  ['_id'],
  {
    includeCount: false,
    projectResult: true,
    skipCheck: true,
    postConvert: false,
    limit: 1,
    cache: false,
    filter: `definition.name==LogbookEntry && _id==${_id}`
  })
```

always set postConvert=false

The returned `entities` (before stringification) looks like:
```json
{"results":[{"_id":"6a537ec30d89deb0e0644ae4"}],"limit":1,"offset":0,"page":1,"total":1,"meta":"{\"aggregateTime\":37,\"totalTime\":38,\"debugInfo\":[]}"}
```

## Create / insert data

Use `GenericResolver.createEntity` to insert a new generic-type entry:

```javascript
const insertedData = await this.GenericResolver.createEntity(this.db, this.req, 'GenericData', {
  definition: { name: 'LogbookEntry' },
  data
}, { skipCheck: true })
```

The returned `insertedData` (before stringification) looks like:

```json
{
  "_id": "6a535ece0d89deb0e0644083",
  "status": "created",
  "definition": { "_id": "6a533b55ab44b86decaa7dab" },
  "data": { "title": "test" }
}
```


## Update data

Use `GenericResolver.updateEntity` (older code: `updateEnity`, the same) to update an existing entry by `_id`:

```javascript
await this.GenericResolver.updateEntity(this.db, this.req, 'GenericData', {
  _id: entry._id,
  data
}, { skipCheck: true })
```

## Delete data

Use `GenericResolver.deleteEnity` (really spelled like this) to delete an existing entry by `_id`:

```javascript
await this.GenericResolver.deleteEnity(this.db, this.req, 'GenericData', {_id})
```