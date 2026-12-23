# Lunuc dataResolver — Reduce Block Reference

*Load this before writing or modifying a reduce block; the main Lunuc Components Specification carries only a stub. All its other rules — especially the `<lunuc_component>` output format — stay in force.*

Transforms the **already resolved** data in place: filtering, sorting, joining ids against lookup tables, building facets, paginating. Use it instead of doing the same work client-side in `script`.

```json
{
  "$comment": "free text, ignored",
  "if": "${data.options.showFacets?true:false}",
  "debug": "debugReduce2",
  "reduce": []
}
```

`if` gates the whole block, `debug` names its debug bucket, `reduce` holds the steps — executed strictly in order.

**A step that throws aborts the whole reduce block, silently.** The resolver wraps the block in a try/catch: the error goes to the server console and the debug log, the remaining steps of that block never run, and the response contains neither an error nor the keys those steps would have written. A component that renders empty for no visible reason is usually this.

### Read and write scope

`path` reads from the **local** scope, `key` writes to the **root** scope. Two steps are the exception and write locally: `set`, and `lookup` with `onCurrent: true`.

* **root** — the whole data object (resolver keys, globals, `data`). Also the base for `lookup.path`, `facets.path`, `total.path`, `toArray.pathTo`.
* **local** — identical to root at top level, but **the current item** inside `loop.reduce` / `reduce`.

A step inside a loop therefore reads `"path": "baseKey"` off the item and writes `"key": "baseKeys"` into the global result. Paths are dot-separated. `assign: true` resolves the path copy-on-write — mandatory when a step mutates data from a global or cached source. On a `key` step it additionally copies the direct object children one level deep.

### Step dispatch (mutually exclusive, in this order)

`sort` → `lookup` → `random` → `set` → `key` → `loop` → `reduce` → `limit`, then `remove` (the only modifier that combines with any branch).

A step containing e.g. both `key` and `loop` executes **only** the `key` branch — the rest is silently ignored. `$is: false` (or the string `"false"`) disables a step; the same gate applies to `filter[].is`, `cache.$is`, `facets.$is`.

### Steps

| Step | Config | Effect |
| --- | --- | --- |
| `sort` | `[{ "key"\|"path", "desc", "localCompare" }]` | Sorts the array at `path` in place. **Only `sort[0]` is used.** `localCompare` → `Intl.Collator`, and only that branch honours the deep per-item `path` (resolved once per item). **Without `localCompare` only the shallow `key` is read — a `path` is silently ignored and the array stays unsorted.** |
| `lookup` | see below | Resolves id(s) at `path` against a keyed table. |
| `random` | `"random": 5, "key": "x"` | Picks 5 random elements **with replacement** from the array at `path`. |
| `set` | `"set": <literal>, "key": "a.b"` | Writes the literal into the local scope at the path given by `key`. |
| `key` | `"key", "get", "separator", "ignoreNull", "toArray", "duplicates"` | Reads / projects / collects, see below. |
| `loop` | see below | Iterates, filters, counts, facets, recurses. |
| `reduce` | `[ Step ]` | Sub-pipeline with `path` as the new local scope. No `assign`, no iteration. |
| `limit` | `"limit": 50, "offset": 100` | `offset` removes the head, then truncates to `limit`. Destructive → use `assign`. |
| `remove` | `"remove": true` | Deletes the leaf property at `path`. |

**`key` branch variants** (all `toArray` / `separator` forms **append**, so never run them twice):

| Variant | Result |
| --- | --- |
| plain | `root[key] = value` |
| `toArray: true` + array value | appends all elements (one-level flatten) |
| `toArray: "fromObject"` + object value | appends `Object.values(value)` |
| `toArray: true` + scalar | pushes, deduplicated unless `duplicates: true` |
| `get: "a.b"` | `getKey = <a.b from local scope> ?? "a.b"`, then `root[key] = value[getKey]`; an array `getKey` collects all |
| `get` + `toArray: true` | pushes the single `value[getKey]` into `root[key]`, deduplicated unless `duplicates: true` |
| `get` + `separator: ","` | splits `get`, resolves each token as a path (fallback: literal), appends each `value[token]`; `ignoreNull: true` skips misses |

`get` is the idiomatic "pick these ids out of the map at `path`".

### `lookup`

```json
{
  "path": "baseKey",
  "lookup": {
    "path": "base.ShopData.baseProducts",
    "limit": 20,
    "filterBefore": [],
    "filter": [],
    "facets": { "$is": true, "path": "facets" },
    "group": { "key": "model", "keepOnlyOne": true, "lookup": "base.ShopData.models" },
    "sum": { "path": "totalFound" }
  },
  "extend": { "fields": ["images"] },
  "key": "products",
  "onCurrent": false
}
```

`lookup.path` is the keyed table in the root scope; `lookup.assign: true` resolves it copy-on-write and is **mandatory whenever `group.lookup` is used** on a global or cached table (see below). `sum` only applies to array results.

Order per id: `beforeFilter` facet counts → `filterBefore` → facet counts → `group.keepOnlyOne` → `limit` → `filter` → accept. Three consequences:

* `lookup.filter` runs **after** the facet counting and therefore never influences it. `or: true` is pointless there — a filter that must stay facet-aware belongs in `filterBefore`.
* `limit` caps the accepted entries but does not stop the facet counting, which is what makes the facets describe the whole result instead of the current page.
* An id that is not in the table produces `undefined` in the output array — a hole, not a skipped entry.

Placement precedence: `extend` / `override` (merge into the local scope, plain-object results only; existing arrays are concatenated unless `extend.fieldOptions.<f>.mergeArray === false`) → `key` (`onCurrent: true` writes to the local scope) → otherwise the id at `path` is replaced in place by the resolved value.

#### `lookup.group`

Not a SQL `GROUP BY`: it creates no buckets and writes no extra key. `group.key` names a field on the looked-up entry, and the two options do two independent things with that field. To group the iterated data itself rather than a resolved id list, use `loop.group` — it is the same idea one step earlier, and it keeps the facet counts consistent with the result.

**`keepOnlyOne: true` — keep one representative per value.** The first entry that reaches the accept stage for a given `entry[group.key]` claims that value; every later entry with the same value is skipped. "First" is the order of the id array at `path`. An entry rejected by `filter` does not claim its group, so a later sibling can still win it. `limit` then counts representatives, not raw entries.

```json
{ "path": "sel", "key": "products",
  "lookup": { "path": "base.products", "assign": true,
              "group": { "key": "model", "keepOnlyOne": true } } }
```

Four products with the models `m1, m1, m2, m3` come back as three — one per model.

**`lookup: "<root path>"` — join the group value against a second table.** For every accepted entry, `entry[group.key]` is replaced by `<that table>[entry[group.key]]`, so the template reads `product.model.title` instead of the bare id. The engine writes the modified entry back into the lookup table.

```json
"group": { "key": "model", "keepOnlyOne": true, "lookup": "base.models" }
```

That write-back is the reason **`lookup.assign: true` is mandatory here** as soon as the table comes from a global or a cache. Without it the group id in the shared table is permanently replaced by the resolved object; the next request then looks that object up as a key, gets `undefined`, and quietly returns a different result set. Nothing is logged.

`group` with neither `keepOnlyOne` nor `lookup` does nothing at all.

⚠️ With `keepOnlyOne`, an id that is missing from the table throws (`entry[group.key]` on `undefined`) and, because reduce errors are swallowed, takes the whole block down without a trace. Drop unknown ids first:

```json
"filterBefore": [{ "is": true, "expr": "value!=undefined" }]
```

### `loop`

```json
{
  "path": "temp",
  "assign": true,
  "loop": {
    "cache": { "$is": true, "keyPrefix": "Shop", "expires": 86400000, "includeFilter": true },
    "facets": { "$is": true, "path": "facets" },
    "total": { "path": "total" },
    "filter": [],
    "group": { "key": "modelId", "keepOnlyOne": true, "total": { "path": "totalGroups" } },
    "assign": true,
    "reduce": [],
    "toArray": { "pathTo": "baseKeys", "key": "baseKey", "duplicates": false }
  }
}
```

Objects iterate by key, arrays **in reverse index order** — so `toArray` collects an array in reverse source order; sort afterwards when the order matters. Kept items increment `total`, feed the facets, run `loop.reduce` (with `loop.assign` as per-item copy-on-write) and are collected by `toArray` (`Set`-deduplicated unless `duplicates: true`). `group` (below) thins out what `toArray` collects, and changes nothing else. **Dropped items are only actually removed if the step has `assign: true`** — otherwise filters merely affect `total`, `facets` and `toArray`, which is the normal mode.

#### `loop.group`

Collects **at most one item per value of `group.key`** into `toArray`. `keepOnlyOne: true` activates it; `group` on its own does nothing.

```json
{ "path": "products", "assign": true,
  "loop": {
    "group":  { "key": "article_group_id", "keepOnlyOne": true,
                "total": { "path": "totalGroups" } },
    "total":  { "path": "totalProducts" },
    "facets": { "path": "facets" },
    "filter": [],
    "toArray": { "duplicates": false, "pathTo": "grouped" }
  } }
```

**Grouping affects `toArray` and nothing else.** The filters run unchanged, `total` counts the items that passed them, the facets — both buckets, and the `or: true` multi-select path with them — count the same items they would count without `group`, `loop.reduce` runs for every kept item, and nothing extra is removed from the data by `assign`. Switching grouping on never moves a number. That is the same division of labour as `lookup.group`, which also leaves the facet counts alone and only thins out the collected result.

The consequence is worth stating plainly: with grouping, `total` and the facet counts describe **items**, while the delivered list contains **groups**. A facet reading "12" next to 5 rendered tiles is correct, not a bug — the facet answers "how many articles match", the list answers "how many groups do they form". Render the two numbers accordingly, or use `group.total`.

`group.total` writes the number of distinct groups among the items that passed the filters — the counterpart to `lookup.sum`, and the right value for paginating the grouped list. It is cached together with `total`.

The group value is read **after** `loop.reduce`, like the `toArray` value itself, so a nested pipeline that rewrites the entry is taken into account. An item dropped by a filter never reaches this point and therefore does not claim its group; a later sibling can still represent it.

Which item wins is decided by iteration order: for an object the first key, for an **array the last element**, because arrays are walked in reverse. Items whose `group.key` is missing all share the value `undefined` and collapse into a single entry — filter them out first if that is not what you want.

Choosing between the two: `loop.group` when you iterate the data yourself, `lookup.group` when you resolve an id list against a keyed table — only there can `group.lookup` join the group value against a second table.

### Filters

Used by `loop.filter`, `lookup.filter`, `lookup.filterBefore`. A filter is a **keep condition**; an item survives only if it passes **all** enabled filters (logical AND).

```json
[
  { "is": true, "expr": "value.watt>=10", "or": true },
  { "is": true, "search": { "expr": "term", "fields": { "nr": "nr", "name.de": "name" } } }
]
```

* Expression scope: `value` = the current item, `key` = its index / property name. Operators: `==`, `!=`, `>`, `>=`, `<`, `<=`, ` between `, ` in `, ` nin `.
* **Never put spaces around the operator.** `value.w>=10` is correct; `value.w >= 10` parses with an empty left-hand side and therefore drops **every** item (with `!=` it keeps every item). The only exceptions are ` in `, ` nin ` and ` between `, which require their surrounding spaces.
* `==` / `!=` compare as **strings** — `value.flag==true` tests the text `"true"`, and `value.x==undefined` is how a missing field is tested. `>`, `>=`, `<`, `<=` read the right side with `parseFloat`. `value.x==` / `value.x!=` without a right side test for empty / not empty (`undefined`, `null`, `''`, `[]`).
* `value.flux between 830,862` includes both bounds; one may be left out (`830,`). On an array field `between` and the comparisons keep the item if any element matches.
* ` in ` / ` nin ` only see **double-quoted** values: `value.c in "red","blue"`. An unquoted list yields an empty set, so `in` drops everything (a single unquoted value only works on an array field). When the list is interpolated, the quotes have to be part of the value and `_e()` keeps the JSON valid: `"value.c in ${_e(data.options.c)}"` with `options.c` = `"red","blue"`. On an array field, `in` keeps the item if any element matches.
* An expression whose operator is not recognised is discarded and **keeps every item** — the opposite failure of the spaces case, and equally silent.
* `is` is the on/off gate — idiomatic: `"is": "${data.options.x===''?false:true}"`.
* `search`: `expr` becomes a case-insensitive RegExp; the item is kept if **any** field matches. The **keys** of `fields` are field names or dot-paths on the item; the values are labels only. `expr` is **not escaped** — a search term containing `(`, `[` or `*` either mismatches or throws a RegExp error, and a throw takes the whole reduce block with it. Escape the term before it reaches the expression.
* **`or: true` is not a boolean OR.** All filters stay AND-ed. It marks a **multi-select facet**: an item rejected only by this filter still contributes to that facet's own value counts, so the remaining options stay selectable. Requires the `expr` to start with `value.<facetKey>`. In a `loop` the item is added only to the facet its own `expr` names; in a `lookup` (where only `filterBefore` sees it) it is added to **all** facets.

### Facets

**Two separate things — do not conflate them:**

1. **`loop.facets` / `lookup.facets` is only a pointer**, never a definition. Its only keys are `$is` and `path`:

```json
"facets": { "$is": true, "path": "facets" }
```

2. **The facet definition** — one entry per **item field name** — must already exist at that root-scope `path` *before* the reduce block runs. Seed it with a preceding `data` block on the resolver:

```json
{
  "data": {
    "facets": {
      "root_category": { "type": "", "unit": "" },
      "width": { "type": "slider", "unit": " mm" },
      "cri": { "type": "", "unit": "", "sort": true, "multiSelect": true }
    }
  }
}
```

The engine fills this pre-existing object in place. Writing the definitions inline into `loop.facets` produces no facets at all — it is the most common mistake with this feature.

Per entry the engine adds:

* `type: "slider"` → `min`, `max`, `otherValues` (all non-numeric values).
* any other `type` → `values` as `{ <value>: { value, count } }`; falsy values collapse to `""`, array fields count once per element.
* pre-filter counts land in a nested `beforeFilter` object of the same shape.
* `unit`, `sort`, `multiSelect` are UI metadata and unused by the engine — they simply survive into the output.

Result shape after the loop (`data.facets`):

```json
{
  "width": { "type": "slider", "unit": " mm", "beforeFilter": { "min": 0, "max": 1045 }, "min": 0, "max": 1045 },
  "cri": {
    "type": "", "unit": "", "sort": true,
    "beforeFilter": { "values": { "80": { "value": 80, "count": 7 } } },
    "values": { "80": { "value": 80, "count": 7 }, "": { "value": "", "count": 1 } }
  }
}
```

### Cache (`loop.cache`)

Active only when `cache.$is` is not `false`, the loop has **no `reduce`**, and either there are no active filters or `includeFilter: true` (the resolved filters are part of the cache key, so every filter combination gets its own entry — scope with `keyPrefix`).

Cached are **only** the `facets`, `total` and `toArray` outputs. In-place item removals are **not** cached, so never cache a loop that filters with `assign`.

`expires` is in milliseconds; omitted or `0` means the entry **never expires** for the lifetime of the process. The key is built from `keyPrefix`, `path` and the resolved `loop` config — never from the data being iterated, so a changed source is not noticed: the same config over a grown array still returns the old `total` and the old `toArray`.

### Recommended order

**narrow → count/facet → resolve → sort → paginate → enrich → strip.** Resolving before narrowing is the most common performance mistake.

```json
[
  { "key": "base", "public": true, "keyValueGlobals": ["ShopData"] },
  {
    "data": {
      "options": {
        "p": "${Util.escapeForJson(props.ids || '')}",
        "cat1": "${Util.escapeForJson(props.cat1 || '')}",
        "color": "${Util.escapeForJson(props.color || '')}",
        "page": "${= Number(params.page) || 1}",
        "limit": 50,
        "showFacets": true
      },
      "facets": {
        "color": { "type": "", "unit": "", "multiSelect": true },
        "watt": { "type": "slider", "unit": " W" }
      }
    }
  },
  {
    "$comment": "1. ids",
    "reduce": [
      { "path": "base.ShopData.products", "get": "${data.options.p||''}", "separator": ",", "ignoreNull": true, "key": "temp" }
    ]
  },
  {
    "$comment": "2. filter + facets + baseKeys",
    "reduce": [
      {
        "path": "temp",
        "assign": true,
        "loop": {
          "cache": { "keyPrefix": "Shop-${_e(data.options.cat1)}", "expires": 86400000, "includeFilter": false },
          "facets": { "$is": "${data.options.showFacets?true:false}", "path": "facets" },
          "total": { "path": "total" },
          "filter": [
            { "is": "${data.options.cat1?true:false}", "expr": "value.cat1 in ${_e(data.options.cat1)}" },
            { "is": "${data.options.color===''?false:true}", "expr": "value.color in ${_e(data.options.color)}", "or": true }
          ],
          "toArray": { "pathTo": "baseKeys", "key": "baseKey", "duplicates": false }
        }
      }
    ]
  },
  {
    "$comment": "3. resolve, sort, paginate",
    "if": "${data.baseKeys && data.baseKeys.length>0?true:false}",
    "reduce": [
      { "path": "base.ShopData.baseProducts", "get": "${data.baseKeys||''}", "separator": ",", "ignoreNull": true, "key": "products" },
      { "path": "products", "sort": [{ "path": "name.${this.context.lang}", "localCompare": true, "desc": false }] },
      { "path": "products", "limit": "${= data.options.limit}", "offset": "${= (data.options.page-1)*data.options.limit}" }
    ]
  },
  {
    "$comment": "4. strip working data",
    "reduce": [
      { "path": "products", "assign": true, "loop": { "assign": true, "reduce": [{ "path": "desc", "remove": true }] } },
      { "path": "base", "remove": true },
      { "path": "temp", "remove": true },
      { "path": "baseKeys", "remove": true }
    ]
  }
]
```

### What the client sees

A reduce step writing `"key": "x"` puts **its own result** under `data.x`. There is no pagination wrapper — the shape is whatever the step produced:

| Step | `data.x` afterwards |
| --- | --- |
| `{ "path": "…", "get": "…", "key": "x" }` | array of the resolved values |
| `{ "path": "…", "loop": { "toArray": { "pathTo": "x" } } }` | array of collected values |
| `{ "set": <literal>, "key": "x" }` | the literal |
| `{ "loop": { "total": { "path": "x" } } }` | number |
| `{ "loop": { "facets": { "path": "x" } } }` | the seeded facet object, filled in |

So the client reads `this.scope.data.x` **directly**. Writing `this.scope.data.x.results` is the most common mistake here — that form belongs to keys fetched by a data resolver block (the one with `t`), and a reduce output is not one of those.

* A step writing **into** an existing wrapper (`"path": "posts.results"`) leaves the wrapper intact: `data.posts.results` is still the array, `.results` stays required for that key.
* Working keys that only feed later steps (`temp`, `baseKeys`, the loaded `base` global) must be removed at the end with `remove` — otherwise they ship to the client and inflate the payload (step 4 above).

### Silently ignored / gotchas

| Option | Status |
| --- | --- |
| facet definitions inline in `loop.facets` | ignored — seed them via `data` and reference with `path` |
| `loop.limit` | **not implemented** — use a separate `limit` step |
| `sort[1..n]`, `sort[].cache` | ignored — only `sort[0]`, no cache |
| `sort[].path` without `localCompare` | ignored — the array stays unsorted; use `key` or add `localCompare` |
| spaces around `==` `>` `>=` `<` `<=` | left side parses as empty → **every** item is dropped (`!=`: every item is kept) |
| `expr` with an unrecognised operator | never rejects → every item is kept |
| unquoted ` in ` / ` nin ` list | empty value set → `in` drops everything |
| `toArray` over an array | collected in **reverse** source order |
| `group` without `keepOnlyOne` (`loop` or `lookup`) | no effect; in `lookup` also without `group.lookup` |
| `loop.group` on items without `group.key` | all collapse into one — `undefined` is a group value like any other |
| `loop.group` over an array | the **last** element of a group wins (reverse iteration), over an object the first |
| `loop.group` without `toArray` | nothing is grouped; only `group.total` is written |
| `total` / facets next to `loop.group` | they count items, not groups — by design; `group.total` counts groups |
| `group.lookup` without `lookup.assign` | mutates the shared table — every following request gets a different result |
| `group.keepOnlyOne` + an id missing from the table | throws → the whole reduce block is skipped silently |
| `lookup.filter` + `or: true` | no effect — facets are already counted; use `filterBefore` |
| `cache.expires` omitted or `0` | never expires, and the source data is not part of the key |
| `search.fields` values | labels only, only the keys are evaluated |
| `lookup.sum` with a scalar id | yields `NaN` |
| nested `reduce` | no `assign` support |
| `random` | samples with replacement; an empty array yields `undefined` entries, a missing `path` throws |
| `extend` / `override` | no effect on array results |
| any step that throws | reduce block aborted; server console warning only, nothing in the response |