# Lunuc Components Specification

A Lunuc component is a modular web element (e.g. page, slider, webpage, form). Client-side and server-side logic are strictly separated. The system uses a JSON-defined template that is interpreted on the client to render HTML.

Any kind of web application can be built as a Lunuc component, from simple UI elements up to complex apps such as interactive dashboards, real-time tools, and complete browser games.

## 0. Hard Rules (never violate)

1. **Output format:** §6 — a new component is ONE `<lunuc_component>` block in
   an `xml` fence; a modification (CURRENT COMPONENT present) uses `key` / `op` /
   `path` blocks without a fence.
2. **`template` and `dataResolver` must parse with `JSON.parse()`** — no
   comments, no trailing commas, no unquoted keys, no stray or non-ASCII
   control characters. Your finished answer is validated automatically; if a
   parse error comes back, the output is not finished — fix it first.
3. **`script`, `style`, `serverScript` are raw code** inside their tags — no JSON escaping.
4. **Never declare or reassign `scope`** in a script; it is already injected.
5. **`.results` and `.data` are not decorations — they mirror where the data came from.** `.results` exists only on a key fetched by a resolver block containing `t` (§2.1). `.data` exists only on a **generic-type entry**, because the record itself stores its user fields there (§2.1) — never because a value sits inside a loop (§2.2).
6. **In a `$for`, the `$.<s>{...}` prefix and the variable inside the braces must both equal the value of `s`**, and all loop logic stays inside the braces. Never nest `${...}` — or another `$.<s>{...}` — inside them.
7. **`c` holds children, `p` holds attributes** — never put `c` inside `p`.
   A `c` string is rendered as **text**: markup inside it appears literally on
   the page. Any string containing HTML tags belongs in `$c`.
8. **Omit empty tags.**
9. **Load the referenced documentation** with `getDocumentation` before writing a `reduce` block, a `serverScript`, a generic data type, or a date-formatting / resource-loading call — topics `reduce`, `serverScript`, `types`, `util`. The stubs in §2.1, §2.5, §5 and §7 are not sufficient. If no documentation tool is available, say that the reference is required instead of guessing the syntax.
10. **Never touch the file system** and stay on the topic of Lunuc components.
11. **Every data source a `dataResolver` names must already exist.** The `t` of a
    resolver block is a real collection and a `genericType` is a type defined in
    THIS installation — look both up with `describeCollection`, never derive them
    from the request, the component name or an example in this document. An
    invented source resolves to nothing and reports nothing (§2.1).
12. **The component must work at any width from 320 px up** — it is usually
    shown in a narrow preview (often only 300–480 px wide). No fixed pixel
    widths on containers: use `width: 100%` with `max-width`. A `canvas` keeps
    its internal `width` / `height` attributes for drawing but is scaled by CSS
    (`width: 100%; height: auto;`), and pointer coordinates are converted with
    `getBoundingClientRect()`. Text and HUD elements must not be cut off.
13. **External libraries are allowed** (three.js, Chart.js, Leaflet, GSAP, …) —
    never answer that something "cannot be a Lunuc component" and never fall
    back to a separate HTML file or an iframe. Load them in `mount`: a classic
    script with `DomUtil.addScript(url, { id, onload })`, an ES module (three.js
    ≥ r160) with `const THREE = await import('https://esm.sh/three@<version>')`.
    Load topic `util` for the details before you write it (rule 9). For a
    canvas, WebGL or any render loop follow §2.3 "Canvas, WebGL and render
    loops": the template owns the DOM, the library only draws into it.

---

## 1. Components Overview

A Lunuc component consists of 5 clearly separated elements:

| Element | Runs | Type |
| --- | --- | --- |
| `dataResolver` | Server-side | JSON |
| `serverScript` | Server-side | JavaScript |
| `template` | Client-side | JSON / HTML |
| `script` | Client-side | JavaScript |
| `style` | Client-side | CSS |

---

## 2. Component Structure

### 2.1 dataResolver (Optional)

* **Type:** JSON array of operation blocks
* **Runs:** Server-side
* **Purpose:** Analytics tracking, fetching data from predefined server sources, transforming the resolved data, and providing translations. All resolved data is attached to `scope.data`.
* **Rules:** include the `dataResolver` key only when tracking, data fetching or translations are needed; otherwise omit it. Never fetch data directly from a URL inside a `dataResolver`.

#### Block types

The array can hold **any number of blocks, in any order**:

| Block | Shape | Purpose |
| --- | --- | --- |
| Tracking | `{ "track": { ... } }` | Record an analytics event |
| Data resolver from type/collection | `{ "key": ..., "t": ..., ... }` | Fetch records into `scope.data[key]` |
| Global | `{ "key": ..., "keyValueGlobals": [ ... ] }` | Load global key-value (KeyValueGlobal) documents into `scope.data[key]` |
| Value | `{ "data": { ... } }` | Declare values (constants, request parameters), available as `${data.*}` and as `scope.data.*` |
| Reduce | `{ "reduce": [ ... ] }` | Transform the already resolved data (map / filter / sort / join / facet) |
| Eval | `{ "eval": "…" }` | Escape hatch: transform the resolved data with server-side JavaScript |
| Translation | `{ "tr": { ... } }` | Provide localized strings |

None is mandatory — include only what the component needs. A **data resolver block** may appear as often as needed (each with its own `key`), so multiple data sources are simply multiple resolver blocks. A **tracking block** only makes sense once. **Reduce blocks** run after the data has been resolved, in array order, and may appear as often as needed.

---

#### Tracking block

```json
{ "track": { "event": "visit" } }
```

---

#### Data resolver from type/collection block

Fetches a **paginated collection** from a server source and stores it under `scope.data[key]`.

| Field | Required | Description |
| --- | --- | --- |
| `key` | yes | Name under which the result is stored in `scope.data` |
| `t` | yes | Resolver: a native collection (`Media`, `KeyValue`, …) or `"GenericData"` |
| `genericType` | generic only | Concrete generic type name, as defined in `GenericDataDefinition`; set **only** when `t` is `"GenericData"` |
| `d` | yes | Fields to fetch (selection array) |
| `f` | no | Filter criteria |
| `l` | no | Limit (max number of records) |
| `s` | no | Sort order, e.g. `"_id desc"` or `"data.date desc, data.title asc"`. Entries with equal values keep the same order on every page, `_id` behind it is not needed |
| `cache` | no | Caching config (see below) |

> **`t` and `genericType` name data that must already exist — they are looked up, never invented.**
> `YOUR_GENERIC_TYPE` in the examples below is a placeholder, not a type name.
> The real generic types are the entries of `GenericDataDefinition`: ask
> `describeCollection` for them and copy one verbatim, capitalization included.
> Native names for `t` (`Media`, `KeyValue`, `CmsPage`, …) are looked up the same
> way. Deriving a name from the request ("show the products" → `Product`) or
> copying one out of this document is the single most common way to produce a
> component that renders empty: a source that does not exist resolves to nothing,
> and neither the parser nor the interpreter says a word about it. The
> `dataResolver` is checked against the database automatically when you answer
> (or on request with `validateComponent`), and the check will tell you. If the data genuinely does not exist yet, use the demo data from §4 and
> say so — never invent a type to fill the gap.

**Filter syntax (`f`):**

* `==` exact, `!==` not equal, `=` contains (case-insensitive), `!=` does not contain, `^=` begins with, `$=` ends with (both case-insensitive), `=~` regular expression, `>` `>=` `<` `<=` numbers
* One of several values: `status==[draft,public]`
* Combine with `&&`, `||`, and parentheses. Generic types: inside parentheses write the field with its prefix, `type==a && (data.color==blue || data.color==red)`. Without `data.` the parentheses match nothing
* Reference fields: filter a referenced collection by one of its fields with dot notation, e.g. `group.name==GroupName`
* Reference by id: filter a reference directly by its id without dot notation, e.g. `group==Id`
* Example: `status==available && type=sedan && (color=blue || color==red)`
* Example (reference): `group.name==Premium || group==5f3a9b...`

##### Quoting values

**Values are written bare. The only quote character is `"`, and it is only used when the value contains a space.** Single quotes are not part of this syntax — `'` is never a delimiter here and ends up as a literal character in the value, which silently matches nothing.

| | Filter | Note |
| --- | --- | --- |
| ✅ | `status==public` | no quotes needed |
| ✅ | `mimeType=~image` | no quotes needed |
| ✅ | `title=="Hello World"` | space → double quotes |
| ✅ | `name=="Van der Meer" && status==public` | quotes around one value only |
| ❌ | `mimeType=~'image'` | single quotes are not a delimiter |
| ❌ | `status=='public'` | same — matches the literal `'public'` |
| ❌ | `title==Hello World` | space without quotes breaks the expression |
| ❌ | `"status"=="public"` | the field name is never quoted |

**Interpolated values.** A value coming from `${data.*}` may contain a space at runtime even when it looks harmless in the source. Wrap the interpolation in double quotes whenever the value is free text — a search term, a title, anything typed by a user:

```json
[
  { "data": { "search": "${Util.escapeForJson(params.q || '')}", "cat": "${props.cat1 || ''}" } },
  {
    "key": "products",
    "t": "GenericData",
    "genericType": "YOUR_GENERIC_TYPE",
    "d": ["_id", { "data": ["title"] }],
    "f": "title==\\\"${data.search}\\\" && category==${data.cat}"
  }
]
```

`search` is free text and is quoted; `cat` is a known slug without spaces and is not. Quoting a value that never contains a space is harmless, so when in doubt, quote.

**In a block with `${…}` a quote inside a string is written `\\\"`** (three backslashes): the block is evaluated as a template first, which resolves the backslashes once.

**`cache` field** (a property of this data resolver block, not a separate operation block):

```json
"cache": {
  "key": "ProflightBlog",
  "policy": "${this.editmode ? 'cache-only' : ''}",
  "expires": 86400000
}
```

The list is stored for `expires` milliseconds. How the key starts decides whether it is renewed earlier:

* Generic type: the name of the type, `YOUR_GENERIC_TYPE-…`. Renewed when an entry of this type is created, changed or deleted, not when it is cloned
* Native type: `$` and the name, `$Media-…`. Renewed when an entry is changed, not when one is created or deleted
* Any other key, or none: not renewed, changes are visible after `expires`

What the rest of the key has to contain:

* **Key with `${…}`:** every value the list depends on, `"YOUR_GENERIC_TYPE-${data.cat}-${data.page}"`. The server adds the inserted values and a mark of the block at the end of the key, so whatever a visitor writes into the address, a value never leads to the entry of another list. A value that is missing in the key is not noticed.
* **Fixed key:** stays as it is. All blocks with this key share one entry, also on other pages: only use the same key if type, fields, filter, sort and limit are the same.

Not renewed in any case: when a script saves generic entries with `ignoreHooks` or writes directly into the database, when an entry of **another** type that the list shows was saved, and on other servers with the same database.

##### Native vs. generic types

The two differ only in the resolver declaration; the `d` projection syntax is identical:

|  | Native type | Generic type |
| --- | --- | --- |
| `t` | the type name directly (`Media`, `KeyValue`, `Api`, `CmsPage`, `Form`, …) | always `"GenericData"` |
| `genericType` | **omitted entirely** | the concrete type name, looked up in `GenericDataDefinition` |
| Field organization | fields sit directly on the entry | user fields under `data`, definition under `definition`; system fields like `_id` stay top-level |

**That last row is the origin of every `.data` in this document.** A generic-type entry carries its user fields in a `data` attribute on the record, so it is read as `entry.data.title`. A native entry is read as `entry.title`. Nothing else — no loop, no reduce step, no wrapper — ever adds a `.data`.

##### Field selection (`d`) — projection

`d` is a **projection**: only the listed fields are resolved, nothing else is fetched. Two notations, freely mixable and nestable — the access path always mirrors the projection structure:

* **String** → a direct property: `"_id"` → `entry._id`
* **Object** `{ "<field>": [ ... ] }` → projects into a nested type: `{ "data": ["title"] }` → `entry.data.title`
* **Creator** (`createdBy`): always with sub-fields, `{ "createdBy": ["_id", "username"] }`. A plain `"createdBy"` sends the whole user (email, address, phone) to the browser.

```json
{
  "key": "ProflightBlog",
  "t": "GenericData",
  "genericType": "YOUR_GENERIC_TYPE",
  "d": ["_id", { "data": ["status", "title"] }, { "definition": ["name"] }],
  "f": "status==public && title=Demo",
  "l": 10,
  "s": "_id desc",
  "cache": { "key": "ProflightBlog", "policy": "${this.editmode ? 'cache-only' : ''}", "expires": 86400000 }
}
```

resolves to `entry._id`, `entry.data.status`, `entry.data.title`, `entry.definition.name`. A native resolver looks the same without `genericType`, and its fields are read without `.data`:

```json
{ "key": "myMedia", "t": "Media", "d": ["_id", "name", "mimeType"], "l": 1 }
```

→ `entry._id`, `entry.name`, `entry.mimeType`.

##### Accessing resolved data (client side) in the template, script or in the style

Everything a `dataResolver` produces lands on `scope.data`, but **not everything has the same shape**. The shape is decided by the block that wrote the key:

| Written by | Shape of `scope.data[key]` | Read as |
| --- | --- | --- |
| **Data resolver block** — the one with `"t"` | pagination wrapper | `scope.data[key].results` (array), `scope.data[key].total` |
| **Global block** — `keyValueGlobals` | the loaded documents, keyed by their global name | `scope.data[key].<GlobalName>.<field>` |
| **Value block** — `{ "data": { … } }` | exactly the structure you wrote | `scope.data.<name>` |
| **Reduce step** writing a `key` | exactly what the step produced | `scope.data[key]` |

**The rule in one sentence: `.results` exists only on a key that was fetched by a block containing `t`.** Before writing an access path, look at the resolver and find the block that produced that key — the block type answers the question, not the name of the key.

```json
[
  { "key": "pimData", "keyValueGlobals": ["LixsPimDataMin"] },
  { "key": "posts", "t": "GenericData", "genericType": "YOUR_GENERIC_TYPE", "d": ["_id"] },
  { "reduce": [{ "path": "pimData.LixsPimDataMin.articles", "limit": 20, "key": "topArticles" }] }
]
```

| Path | Correct? | Why |
| --- | --- | --- |
| `scope.data.posts.results` | ✅ | `posts` came from a `t` block |
| `scope.data.posts.total` | ✅ | same wrapper |
| `scope.data.posts` used as an array | ❌ | that is the wrapper, not the records |
| `scope.data.pimData.LixsPimDataMin.articles` | ✅ | global — no wrapper anywhere in the path |
| `scope.data.pimData.LixsPimDataMin.articles.results` | ❌ | a global never has `.results` |
| `scope.data.topArticles` | ✅ | written by a reduce step, shape as produced |
| `scope.data.topArticles.results` | ❌ | reduce output is not wrapped |

**Reduce copies, it never re-wraps.** A step writing `"key": "x"` puts its
result under `data.x` in whatever shape it read — follow the step's `path`
back to the block that produced the source.
  
A step may also write **into** a wrapper. `"path": "posts.results"` sorts the records in place; `data.posts.results` stays the array it was, and `.results` is still required on the client. What matters is the last thing written to that exact path — not that a reduce block exists somewhere in the resolver.

Example — a single `KeyValue` lookup through a `t` block:

```json
{
  "key": "someDataKey",
  "t": "KeyValue",
  "d": ["key", "value"],
  "f": "key==SomeDataKey",
  "l": 1
}
```

Access the value via `this.scope.data.someDataKey.results[0].value` — `.results` is required even for a single entry, because the block has `t`. No `.data`, because `KeyValue` is a native type.

---

#### Global block

Loads one or more global key-value documents in full and stores them under `scope.data[key]`. Use it for large, rarely changing datasets that serve as a **lookup table** for a reduce block — not for paginated queries.

```json
{ "key": "base", "public": true, "keyValueGlobals": ["ProflightShopData"] }
```

The document is reachable as `data.base.ProflightShopData`. Strip it again at the end of the pipeline (see the reduce example) so it is not shipped to the client.

**A global is plain JSON, exactly as it was stored.** It has no pagination
wrapper and no `.data` — those exist only for records fetched through a
resolver block with `t`. The entries inside a global carry whatever field
names the document itself uses: `article.title`, not `article.data.title`.
If you do not know the field names of a global, read the document instead
of guessing them.

---

#### Value block

Declares request-scoped values — query parameters, props, limits, flags — that **every following block** reads back as `${data.<name>}`. It fetches nothing. Its job is to resolve everything dynamic about the request **once**, at the top, so the blocks below stay static and readable.

```json
[
  { "data": { "status": "public" } },
  {
    "key": "posts",
    "t": "GenericData",
    "genericType": "YOUR_GENERIC_TYPE",
    "d": ["_id", { "data": ["title"] }],
    "f": "status==${data.status}"
  }
]
```

The value block sets `status`, the resolver below reads it — the filter is evaluated as `status==public`.

##### Order matters

A value is only visible to blocks that come **after** it in the array. The resolver runs top to bottom, so a `${data.x}` above its own value block resolves to nothing and silently produces a broken filter — not an error.

```json
[
  { "data": { "limit": 20 } },
  { "key": "posts", "t": "GenericData", "genericType": "YOUR_GENERIC_TYPE", "d": ["_id"], "l": "${= data.limit}" }
]
```

Reversing those two entries does **not** work — `data.limit` does not exist yet when the resolver is evaluated. Put value blocks **first**, before everything that uses them.

##### The two interpolation forms

This is the single most common source of broken resolvers, because both forms look correct in the JSON:

| Form | Produces | Use for |
| --- | --- | --- |
| `"${…}"` | a **string** | filter fragments, sort expressions, cache keys, any text |
| `"${= …}"` | the value **with its type** — number, boolean, null, object, array | `l`, `page`, flags, lists, anything the consumer must not receive as text |

```json
{
  "data": {
    "cat":     "${props.cat1 || ''}",
    "page":    "${= isNaN(params.page) ? 1 : Number(params.page)}",
    "limit":   50,
    "isAdmin": "${= this.editmode ? true : false}"
  }
}
```

`cat` becomes the string `"shoes"`. `page` becomes the number `1`. `limit` is a literal — no interpolation is needed for a constant. `isAdmin` becomes the boolean `true`, not the string `"true"`.

`=` keeps the type **the expression has** — and request values (`params.*`) are always strings: `"${= params.page}"` is `"2"`, `"${= Number(params.page)}"` is `2`. The expression must be the **whole** value; `undefined` becomes `null`. The value is inserted as JSON, so a request value can never add keys.

A limit written as `"${params.limit}"` arrives as the string `"50"` and nothing reports it — the resolver just behaves oddly.

##### What is available inside the block

The expression inside `${…}` is evaluated server-side, per request:

| Reference | What it is |
| --- | --- |
| `params.*` | query parameters of the current request |
| `props.*` | props passed into the component |
| `page.slug`, `page.host`, `page.lang` | the current page, host and language |
| `this.context` | the login: `id`, `username`, `lang` |
| `this.editmode` | true while the page is being edited in the CMS, only for users who are allowed to (`view_cms_editor`). A visitor can't set it, so it can decide whether drafts are shown |

Values are plain JavaScript expressions — ternaries, `||` defaults, `isNaN()`, string methods. No statements, no assignments.

Always provide a fallback for anything that can be absent. `props.cat1` on a page that does not pass `cat1` is `undefined`, and `"${props.cat1}"` then interpolates the text `"undefined"` into your filter: `{ "data": { "cat": "${props.cat1 || ''}" } }`.

##### Nested values

A value block may hold a nested object. The read path mirrors the structure exactly, the same way `d` projections do:

```json
{
  "data": {
    "options": {
      "page": "${= isNaN(params.page) ? 1 : Number(params.page)}",
      "limit": 50,
      "cat1": "${props.cat1 || ''}"
    }
  }
}
```

→ `${data.options.page}`, `${data.options.limit}`, `${data.options.cat1}`.

Grouping under one name keeps the resolver readable when several values belong together, and makes the origin obvious at the point of use.

##### Where `${data.*}` can be read

Any following block, in every field that accepts an expression:

```json
[
  {
    "data": {
      "cat":  "${props.cat1 || ''}",
      "page": "${= isNaN(params.page) ? 1 : Number(params.page)}"
    }
  },
  {
    "key": "products",
    "t": "GenericData",
    "genericType": "YOUR_GENERIC_TYPE",
    "d": ["_id", { "data": ["title", "price"] }],
    "f": "category==${data.cat} && status==public",
    "l": 24,
    "s": "_id desc",
    "cache": { "key": "YOUR_GENERIC_TYPE-${data.cat}", "expires": 86400000 }
  },
  {
    "if": "${data.cat ? true : false}",
    "reduce": []
  }
]
```

Note the cache key: it starts with the type name, so the list is renewed when an entry is saved, and it includes `${data.cat}`, so each category gets its own cache entry. A cache key that ignores the values the query depends on serves the first category's result to every other category.

##### Escaping user input

Anything coming from `params` reaches a filter expression as text. Wrap it so it cannot break out of the surrounding JSON or expression:

```json
{ "data": { "search": "${Util.escapeForJson(params.q || '')}" } }
```

What the server does on top of that:

* **Filters:** an inserted value can only narrow a list. If it adds an alternative (`||`) or ends a quote or parenthesis of the filter, the list is empty. For that the block needs a condition of its own: in `"f": "${params.f}"` the visitor writes the whole filter, only use it for data that is public anyway.
* **Structure:** a value that adds keys to the block, or a `$lookup` / `$function` to a pipeline, fails with `Invalid parameters in data resolver`.
* **`data` and `tr` blocks:** in `params` the characters `` ` `` `\` `{` `}` and a `<` that starts a tag have their fullwidth form (`＜b>`), because templates insert these values. An `eval` block gets the original values: check them there (`/^[a-z]{2}$/.test(params.lang) ? params.lang : 'de'`).

##### Common mistakes

| ❌ | Why | ✅ |
| --- | --- | --- |
| value block placed after its consumer | values are only visible to later blocks | put value blocks first |
| `"l": "${data.limit}"` | yields the string `"20"` | `"l": "${= data.limit}"` |
| `"${= params.page}"` | request values are strings, `=` keeps the string | `"${= Number(params.page)}"` |
| `"${= data.cat}"` inside a filter text | `=` only works for a whole value | `"f": "category==${data.cat}"` |
| `"${props.cat1}"` without a fallback | interpolates `"undefined"` into the filter | `"${props.cat1 \|\| ''}"` |
| `"${params.q}"` unescaped | user input can break the expression | `"${Util.escapeForJson(params.q || '')}"` |
| `"f": "title==${data.search}"` for free text | a value with a space breaks the filter | `"f": "title==\\\"${data.search}\\\""` |
| `"f": "status=='${data.status}'"` | single quotes are not a filter delimiter | `"f": "status==${data.status}"` |
| `data.options.page` written as `data.page` | the read path must mirror the nesting | `${data.options.page}` |
| cache key without the values it depends on | one category's result is served for all | `"key": "YOUR_GENERIC_TYPE-${data.cat}"` |
| the same fixed cache key in two blocks with other fields, filter or limit | one block gets the list of the other | a key of its own, `"key": "YOUR_GENERIC_TYPE-names"` |
| cache key that does not start with the type name, `"products-${data.cat}"` | a saved entry is only visible after `expires` | `"key": "YOUR_GENERIC_TYPE-${data.cat}"` |

---

#### Reduce block

Transforms the **already resolved** data server-side — filtering, sorting, joining ids against a lookup table (`keyValueGlobals`), building facets, paginating. Prefer it over doing the same work client-side in `script`.

```json
{ "$comment": "ignored", "if": "${data.options.x?true:false}", "debug": "bucketName", "reduce": [] }
```

`reduce` holds an ordered list of steps. Each step carries exactly **one** of `sort`, `lookup`, `random`, `set`, `key`, `loop`, `reduce`, `limit` (plus the optional `remove` modifier) — the branches are mutually exclusive and evaluated in that order, so a step with two of them silently ignores all but the first. `path` reads from the local scope (the current item inside a loop), `key` writes to the root scope. `assign: true` is required whenever a step mutates data from a global or cached source.

**CRITICAL:** the reduce syntax has non-obvious rules — `or` is not a boolean OR, filters are keep conditions, `loop.limit` does not exist, loop filters only delete with `assign`. Do **not** write or modify a reduce block from this stub alone. Load the full reference first (topic `reduce`, see §0 rule 9) and follow it.

---

#### Eval block

Runs a snippet of JavaScript on the **server**, over the data resolved so far. It is the escape hatch for a transformation that no other block can express — stateful ones above all: deduplicating, running totals, reshaping one structure into another.

```json
{ "eval": "const seen = new Set(); data.grouped = data.products.filter(p => seen.has(p.groupId) ? false : seen.add(p.groupId))" }
```

**Reach for it last, not first.** A reduce block is declarative, cacheable and covered by a reference; `eval` is none of that and runs unsandboxed in the server process. Use it only when the blocks above genuinely cannot do the job, and keep it to a few lines. If a reduce step would work, use the reduce step.

**Scope.** Available: `data` (everything earlier blocks resolved — read and write it directly), `params`, `props`, `page`, `editmode`, plus `this.context` and `this.scope`. **Not** available: `Util`, `_e`, `ApiUtil`, `ObjectId` — those exist only inside `${…}` interpolation, and naming one here throws a `ReferenceError`.

**Output** goes on `data`: `data.x = …` is visible to every following block and reaches the client as `scope.data.x`, in exactly the shape written (no `.results` wrapper). A `return` value is discarded.

**Synchronous only.** `await` is a syntax error, and a promise created here is never awaited — the resolver moves on and whatever the promise writes arrives too late. There is no database access; fetch with a data resolver block first, transform afterwards.

**An error aborts the whole dataResolver**, not just this block — every later block is skipped and `data.error` is set (message plus a JSON dump of the scope, which then ships to the client). A reduce block fails far more gracefully. `"ignoreError": true` swallows the error and lets the resolver continue.

**Two syntax traps**, both fatal for the entire resolver:

* `${…}` or `###` inside the snippet is refused (`Template expressions in "eval" are not allowed`). Read values directly: `data.x`, `params.x`.
* A **backtick** in the snippet breaks the block as soon as another field of it (e.g. `if`) contains `${…}`. Never use template literals in `eval`; single quotes and `+` are safe.

Multi-line snippets are written with `\n` in the JSON string.

---

#### Translation block

```json
{
  "tr": {
    "de": { "key": "Hallo Welt" },
    "en": { "key": "Hello World" }
  }
}
```

Translations are stored under `scope.data.tr`. Access them via the `_t` helper (preferred) or directly: `${_t('key')}` or `this.scope.data.tr.key`.

### 2.2 template

* **Type:** JSON (default) / HTML (only if raw HTML is explicitly requested)
* **Runs:** Client-side (interpreter → HTML)
* **Output:** must be valid JSON. The server validates the template and the `dataResolver` of your answer automatically and sends any error back for correction — the interpreter itself fails silently on scope-expression mistakes. Calling `validateComponent` yourself is optional: use it only when you are unsure about an expression or a data source, not as a routine step before every answer.

---

#### Expressions — read this first

A template embeds expressions in exactly **two** forms. They are never mixed or nested; almost every broken template comes from confusing them.

| Where | Syntax | Example |
| --- | --- | --- |
| Outside any `$for` | `${ … }` | `"${_e(this.scope.name)}"` |
| Inside a `$for` | `$.<s>{ … }` | `"$.item{_e(item.name)}"` |

`<s>` is not a keyword — it is whatever string the loop puts in its `s` key, and it appears **twice**: once as the prefix, once as the variable. With `s: "post"` that is `$.post{post.title}`; with `s: "row"`, `$.row{row.title}`.

**Never nest one form inside the other**, in either direction — they are
alternatives, not layers. The same applies to a form inside itself: `$.<s>{`
opens the scope exactly once, and a literal `$` in the text (currency, CSS
variable, id prefix) is an ordinary character, not the start of an expression.

**No JS template literals (backticks).** The interpreter resolves `${…}` itself, so a backtick string collides with it. Build strings with `+`:

```text
❌  "$.item{`card card--${item.data.type}`}"     ✅  "$.item{'card card--'+item.data.type}"
❌  "${`page-${this.scope.id}`}"                  ✅  "${'page-'+this.scope.id}"
❌  "$.item{_e('$' + $.item{item.data.price})}"  ✅  "$.item{_e('$' + item.data.price)}"
```

##### Typed values — `${= …}`

An expression yields a **string**. A value that must be a number, boolean, null,
object or array is written with `=` after the opening brace: `"${= …}"`, in a loop
`"$.item{= …}"`. It must be the whole value. Details: section
`typed-values-numbers-booleans-objects`.

---

##### Every expression must be null-safe

**`$is` does not gate the expressions below it.** The whole subtree is evaluated first and visibility is applied afterwards, so a child expression reaching through a missing object throws even when the parent's `$is` is `false`.

```text
{ "$is": "${this.scope.img ? true : false}", "t": "img",
  "p": { "src": "${_e(this.scope.img.src)}" } }                      ❌ throws when img is undefined
  "p": { "src": "${this.scope.img ? _e(this.scope.img.src) : ''}" }   ✅
```

Guard every path that traverses something which can be absent:

| Situation | Form |
| --- | --- |
| optional object | `${x ? _e(x.field) : ''}` |
| optional object, inside a loop | `$.item{item.data.img ? _e(item.data.img.src) : ''}` |
| resolved list that may be empty | `${this.scope.data.posts.results[0] ? _e(this.scope.data.posts.results[0].data.title) : ''}` |

A single level needs no guard: `_e(x.field)` is safe when `x` itself always exists, because a missing **field** is `undefined` and renders as nothing. Only traversing *through* something undefined throws.

---

#### What does NOT exist

The constructs most frequently invented, written out verbatim so they can be recognised on sight.

| ❌ Invalid | Why | ✅ Instead |
| --- | --- | --- |
| `"_.item{_e(item.name)}"` | the sigil is `$.`, never `_.` | `"$.item{_e(item.name)}"` |
| `"${$.item{item.name}}"` | scope expression wrapped in `${…}` | `"$.item{item.name}"` |
| `"$.item{${item.name}}"` | `${…}` nested inside a scope expression | `"$.item{item.name}"` |
| ``"$.item{`row--${item._index}`}"`` | backtick literal — its `${…}` collides with the interpreter | `"$.item{'row--'+item._index}"` |
| `"$if"`, `"$else"`, `"$switch"` | no such directives | sibling nodes with inverse `$is`, or a ternary |
| `"$each"`, `"$map"`, `"$repeat"` | no such directives | `$for` |
| `"$show"`, `"$hide"` | no such directives | `$is` |
| `"$.item{item.mime =~ ^image}"` | `=~` is **queryData filter** syntax, not JavaScript | `"$.item{item.mime.startsWith('image')}"` |
| `"d": "$.outer{outer.items}"` | `d` is always a raw expression | `"d": "outer.items"` |
| `{"p": {"c": [...]}}` | `c` is never a key inside `p` | `{"p": {...}, "c": [...]}` |
| `"c": "Time: <span>${…}</span>"` | a `c` string is text — the tags render literally | `"$c": "Time: <span>${…}</span>"` |
| `"$.item{item.data.title}"` for anything but a `GenericData` entry | only a `GenericData` resolver adds `.data` — not a loop, not a global, not a reduce | `"$.item{item.title}"` — see *What each item exposes* |

The valid node directives are exactly: `$is`, `$for`, `$c`, `$inlineEditor` (and `$observe` in existing templates).

Existing templates may also contain the old directives `$loop`, `$if` and `$ifexist`. They still work: leave them as they are, but never write new ones.

---

#### Node keys

| Key | Purpose |
| --- | --- |
| `$is` | visibility — boolean expression string. Outside a loop `"${this.scope.x ? true : false}"`, inside `"$.item{item.active ? true : false}"`. Does **not** gate child expressions. |
| `t` | tagName — native HTML tags or special tags like `Row`, `Col`, `Cms`, `SmartImage`. |
| `p` | properties/attributes. All native HTML attributes (`onClick`, `onChange`, `className`, `style`, …) go inside `p`. |
| `c` | children — a child node, an array of child nodes, or a **text** string. A string is rendered as text: a `<span>` inside it is shown literally, not as an element. **Never** place `c` inside `p`. |
| `$c` | children given as an **HTML string**, parsed as markup. Required whenever the string contains tags — there is no other way to emit HTML from a value. |

* Scope access uses `this.scope.name`; functions returned by the script are `this.scope.script.<name>`.
* No imperative logic — expressions only, no statements or assignments.

---

#### Conditional rendering

There is no `$if`. Two ways:

**Ternary inside a value** — when only the value changes:

```json
{
  "$for": {
    "d": "this.scope.users",
    "s": "item",
    "c": [{ "t": "span", "c": "$.item{item.active ? 'online' : 'offline'}" }]
  }
}
```

**Sibling nodes with inverse `$is`** — when the markup itself differs:

```json
{
  "$for": {
    "d": "this.scope.data.media.results",
    "s": "item",
    "c": [
      {
        "$is": "$.item{item.mimeType && item.mimeType.startsWith('image') ? true : false}",
        "t": "img",
        "p": { "src": "$.item{_e(Util.getImageObject(item).src)}", "loading": "lazy" }
      },
      {
        "$is": "$.item{item.mimeType && item.mimeType.startsWith('image') ? false : true}",
        "t": "video",
        "p": { "controls": true, "src": "$.item{_e('/uploads/' + item._id + '/-/' + item.name)}" }
      }
    ]
  }
}
```

Outside a loop the same pattern uses `${…}`: `"$is": "${this.scope.loggedIn ? true : false}"` and its inverse.

---

#### `$for` — Loop / List Rendering

Standalone node — never nested inside `t`, `p`, or `c`.

| Key | Purpose |
| --- | --- |
| `d` | data source (array or object to iterate) |
| `s` | **scope name** — the handle used to reach each item |
| `c` | children rendered once per item |

```json
{
  "$for": {
    "d": "this.scope.data.array",
    "s": "loopName",
    "c": [
      { "c": "$.loopName{_e(loopName.name)}" },
      {
        "c": {
          "$for": {
            "d": "loopName.subField",
            "s": "subLoop",
            "c": "$.subLoop{_e(subLoop.name)}"
          }
        }
      }
    ]
  }
}
```

**`d` is always a raw expression** — never wrapped in `${…}` or `$.<s>{…}`, neither in an outer nor a nested `$for`. A nested loop references the outer variable directly: `"d": "loopName.subField"`.

**CRITICAL rules:**

* All logic involving a loop variable — ternaries, comparisons, `_e()`, `_t()`, `Util.*` — lives **entirely inside** the single `{…}` of the expression.
* The global scope is reachable inside the braces: `$.post{post.id === this.scope.currentId}`.
* Outside a loop use `${this.scope.…}` — never the `$.` prefix.
* In a nested loop the prefix is the **inner** scope, even when the expression reads the outer variable: `$.subLoop{subLoop.name + loopName.title}`.

**Correct vs. incorrect** (assuming `s: "post"`):

| | Expression | Reason |
| --- | --- | --- |
| ✅ | `"$.post{post.title}"` | prefix and variable both match `s` |
| ✅ | `"$.post{post.active ? 'on' : 'off'}"` | conditional fully inside the braces |
| ❌ | `"${post.title}"` | `${…}` is global scope — `post` does not exist there |
| ❌ | `"$.loopName{post.title}"` | prefix must equal `s` (`post`), not the placeholder from the docs |
| ❌ | `"$.post{item.title}"` | variable must equal `s` (`post`), not some other name |

Also invalid here, as everywhere: `"_.post{…}"`, `"${$.post{…}}"`, `"$.post{${…}}"`. See *What does NOT exist*.

##### What each item exposes

**The loop exposes each item exactly as it is in the array.** It adds `_index` and, for objects being iterated as entries, `key` / `value`. It adds nothing else — in particular it does **not** wrap items in a `.data`.

Examples assume `s: "row"`:

| `d` points to… | Per-item access |
| --- | --- |
| an **object** (iterates its entries) | `row.key`, `row.value`, `row._index` |
| an **array of primitives** | `row.data` (the value), `row._index` |
| an **array of objects** | the object's own fields, e.g. `row.title` — plus `row._index` |

**When you do see `.data` in a loop, it comes from the record, not the loop.** Generic-type entries store their user fields under `data` (§2.1), so iterating `this.scope.data.posts.results` from a `GenericData` resolver correctly yields `post.data.title`. The same loop over a native `Media` resolver yields `media.name`, and over an array built in the `script` yields `item.title`.

Decide by asking where the array came from:

| `d` points to… | Item access | Why |
| --- | --- | --- |
| `this.scope.data.posts.results` — a `GenericData` resolver | `post.data.title`, `post._id` | generic entry: user fields under `data`, system fields top-level |
| `this.scope.data.media.results` — a native resolver (`Media`, `KeyValue`, `KeyValueGlobal`, …) | `media.name` | native entry: fields sit directly on the record |
| `this.scope.products` — an array built in the `script` | `product.title` | plain objects, untouched |
| `this.scope.data.topArticles` — written by a reduce step | follow the step's `path` back to the block that produced it, and use that block's shape | reduce copies, it never re-wraps |
| `this.scope.data.pim.LixsPimDataMin.articles` — a global | `article.title` | a global is stored JSON: no wrapper, no `data` |
| `this.scope.data.products` — a reduce step reading from a global | `product.title` | reduce copies the entries unchanged; the shape is the global's |

Adding `.data` to a plain object silently renders nothing — there is no error, the value is simply `undefined`. Removing it from a generic entry does the same.

---

#### `_e()` — Value Escaping

Every expression is inserted into a quoted JSON string, so escape every dynamic value — in `c`, `$c` **and attribute values** (`p`, event payloads). Inside a loop the call sits **inside** the braces. Not needed only inside `${= …}` (inserted as JSON) and for expressions that yield `true`/`false` or a number (`$is`, a ternary of literals).

To show an object as text: `"$.item{_e(JSON.stringify(item))}"`.

**Values of the address** (`params`, `hashParams`) can't become elements, html or code: in a template the characters `"` `\` `` ` `` `{` `}` and a `<` that starts a tag have their fullwidth form (`＂`). `script` and events get the original values, `value` / `defaultValue` of an `input`, `textarea` or `select` show them. A value that the script puts into the scope (`scope.search = scope.params.q`) is not protected: `_e()`. And never write a value into the expression of a loop, it is run as code there:

```text
❌  "$.item{'${params.cat}'==item._id?'active':''}"     ✅  "$.item{this.scope.params.cat==item._id?'active':''}"
```

```json
[
  { "c": "${_e(this.scope.myVar)}" },
  { "$for": { "d": "this.scope.messages", "s": "loop", "c": [{ "t": "a", "p": { "title": "$.loop{_e(loop.title)}" }, "$c": "$.loop{_e(loop.text)}" }] } }
]
```

#### `_t()` — Localized fields & translations

Wrap a value in `_t()` when it needs language resolution — either a translatable field (`localized: true`) or a key of the `tr` block. Like every function it only works inside an expression, and its result is escaped with `_e()`.

```json
[
  { "c": "${_e(_t(this.scope.product.title))}" },
  { "c": "${_e(_t('key'))}" },
  { "$for": { "d": "this.scope.data.entries.results", "s": "loop", "c": [{ "c": "$.loop{_e(_t(loop.data.localizedText))}" }] } }
]
```

**Second parameter — placeholders.** A translation may contain `%name%` placeholders; the second parameter is the object that fills them, each key replacing `%<key>%`.

```json
{ "tr": { "de": { "myname": "Mein Name ist %name%" } } }
```

```json
{ "c": "${_t('myname', { name: 'Simon' })}" }
```

#### `getImageObject()` — Images & media

Always embed images through `Util.getImageObject()` — never a raw URL. The first argument takes a **string**, **array** or **object** reference; prefer the full object over `image._id` or `image.src`, so the helper can resolve resizing and WebP variants. Read the URL from `.src`.

Second argument: `resize: { width, height }`, `webp: true`.

```json
[
  { "t": "img", "p": { "src": "${_e(Util.getImageObject(props.image, { resize: { width: 500, height: 300 }, webp: true }).src)}" } },
  {
    "$for": {
      "d": "this.scope.data.gallery.results",
      "s": "loop",
      "c": [{ "t": "img", "p": { "src": "$.loop{_e(Util.getImageObject(loop.data.img, { resize: { width: 400, height: 400 }, webp: true }).src)}" } }]
    }
  }
]
```

In the loop form the whole call — helper, options object and `_e()` — sits inside the single `$.loop{…}`. The `{ }` of the options object do not end the scope expression.

#### Typed values — numbers, booleans, objects

Every value is a **string** by default — `${…}` inserts text, an object becomes `"[object Object]"`. A value that must arrive as a number, boolean, null, object or array is written with `=` directly after the opening brace: `"${= …}"`, in a loop `"$.item{= …}"`. The result keeps its real type.

This works for **every value in a template** — attributes and event payloads. No key behaves differently.

```json
[
  { "t": "img", "p": { "width": "${= this.scope.imageWidth}" } },
  {
    "$for": {
      "d": "this.scope.todos",
      "s": "item",
      "c": [{
        "t": "button",
        "c": "×",
        "p": { "onClick": {
          "action": "delete",
          "id": "$.item{_e(item._id)}",
          "index": "$.item{= item._index}"
        } }
      }]
    }
  }
]
```

`index` is a number and uses `=`, `id` is a string and does not — the value's type decides, not the key. Text and JSON literals (`"controls": true`, `"limit": 50`) never need `=`.

Rules:

- The expression must be the **whole** value: `"a$.item{= n}b"` is not recognised.
- `=` keeps the type the expression has (strings stay strings, `undefined` → `null`).
- What the handler gets is the value itself: `payload.image.src` works directly. No `JSON.parse`, no `parseInt`, no comparison against `"true"`.
- Not for `c`: an object there is rendered as child elements. Show data as text with `"c": "${_e(JSON.stringify(x))}"`.
- No large data (hundreds of objects): it is copied into the template text and parsed on every render. Read it in the script through `scope`.

**Forgetting `=` fails silently.** A number arriving as text renders identically and breaks only later — `payload.id === item.id` is false, `payload.index + 1` yields `"21"`, a numeric HTML attribute is ignored. Whenever the consumer is JavaScript rather than the DOM, ask whether the type matters.

Old templates and dataResolvers may contain `"###${…}###"` (in loops `"item###$.item{…}###item"`) — it still works. When you change such a value, replace it with `${= …}`; request values then need `Number(…)`, because `###` turned the text `"2"` into the number `2`.

#### Event Listeners

A listener is an object inside `p`. **Everything the handler needs must be in that object** — it is the only thing the handler receives.

```json
{
  "$for": {
    "d": "this.scope.todos",
    "s": "item",
    "c": [
      {
        "t": "input",
        "p": {
          "type": "checkbox",
          "checked": "$.item{= item.done}",
          "onChange": { "action": "toggle", "index": "$.item{= item._index}" }
        }
      },
      {
        "t": "button",
        "c": "×",
        "p": { "onClick": { "action": "delete", "index": "$.item{= item._index}" } }
      }
    ]
  }
}
```

```javascript
on('change', (payload, event) => {
  if (payload.action === 'toggle') {
    const todo = scope.todos[payload.index]
    if (todo) { todo.done = !todo.done; forceUpdate() }
  }
})

on('click', (payload) => {
  if (payload.action === 'delete') {
    scope.todos.splice(payload.index, 1)
    forceUpdate()
  }
})
```

`payload` is the event object, `event` the native browser event. Note the `=`: `index` and `checked` are not text — see *Typed values*. Note also `item.done` without `.data`: `scope.todos` is a plain array built in the script.

> The first parameter is an ordinary function parameter. These docs name it `payload` because `p` means the element's attributes in a template; components naming it `p` behave identically.

Template and script must line up: `"onClick"` ↔ `on('click', …)`, `"onChange"` ↔ `on('change', …)`, and `{ "action": "delete" }` ↔ `payload.action === 'delete'`.

**Attributes never reach the payload.** A `data-index` set in `p` is readable only through the second parameter, as `event.target.dataset.index` — the `data-` prefix is dropped, the value is always a string, and `event.target` may be a child of the element. Use it only when the value must live in the DOM anyway.

##### Common mistakes

| ❌ | Why | ✅ |
| --- | --- | --- |
| `"index": "$.item{item._index}"` | arrives as a string | `"index": "$.item{= item._index}"` |
| `JSON.parse(payload.image)` | a `=` value is already the object | use `payload.image` directly |
| `payload['data-index']` | attributes are not part of the event object | pass it in the event object, read `payload.index` |
| `"onChange"` in the template, `on('click', …)` in the script | the names must pair up | `on('change', …)` |
| `"action": "toggle"`, handler checks `=== 'delete'` | the strings must match | same value in both places |
| `scope.todos[event.target.dataset.index]` | `dataset` values are strings | `parseInt(…, 10)`, or use the event object |
| state changed without `forceUpdate()` | the template does not re-render on its own | call `forceUpdate()` after the change |

#### Nested Components

An element with `"t": "Cms"` renders another CMS component inside the current template. The referenced component is addressed through the `component` array; data is passed into it via `props`.

```json
{
  "t": "Cms",
  "p": {
    "component": [{ "__typename": "CmsPage", "slug": "core/signup" }],
    "props": { "buttonClass": "button primary" }
  }
}
```

| Key | Required | Purpose |
| --- | --- | --- |
| `p.component` | yes | The referenced component — an array of `{ "__typename": "CmsPage", "slug": … }` |
| `p.props` | no | Data passed into the embedded component, readable there as `props.*` |
| `p.slug` | **deprecated** | Shorthand for the same reference. Still resolved, but `component` takes precedence when both are set — do not write it in new templates |
| `p.data-element-key` | no | Editor-only hook that makes the element selectable for styling. No effect on the rendered output |
| `$inlineEditor` | no | Editor-only metadata identifying the element type (`{ "elementKey": "Cms" }`) |

The embedded component brings its own `template`, `script`, `serverScript`, `style` and `dataResolver`. None of them can be changed from the embedding component — `props` is the only channel between the two. A component must not embed itself, directly or through a chain of other components.

**Finding and reading the referenced component.** Use `queryData` on collection `CmsPage` with a filter like `slug=slugName` to find available components. To see what an embedded component actually does — which `props` it reads, what it renders — read its source with `readEntity({ collection: "CmsPage", slug: "<the embedded slug>", fields: [...] })` instead of guessing (large code: `match` for the lines, then `from`/`to`; a template subtree: `path`). Never invent `props` for a component you have not read.


#### Template JSON Example

Constructs not covered above: a dynamic tag name, `this.serverMethod()` (in a template always with `this.`; it shows `...` until the result arrives as text), and `SmartImage`.

A `SmartImage` whose media is a video renders a muted, looped `<video>` with a poster (first frame, or the image in `poster` of the media value: `{_id, name, mimeType, poster: {_id, name, mimeType}}`, in the slider element chosen per slide). With `data-video-play="desktop"` on an element around it (option of the slider element) only the poster is shown on small screens (up to `--breakpoint-mobile` of the page, otherwise 600px), with data saver / a slow connection and with reduced motion, the video is not loaded. Style `video` like `img`, it is a different tag.

```json
[
  {
    "$is": "${this.scope.isH1Visible ? true : false}",
    "t": "h1",
    "p": { "className": "headline", "style": { "marginBottom": "2rem" } },
    "c": "My Data"
  },
  {
    "t": "SmartImage",
    "p": {
      "wrapper": false,
      "src": "/uploads/67c065a348914ad0826abd15/-/image.jpg",
      "options": { "quality": "90", "resize": { "width": "800", "height": "600" }, "webp": true }
    }
  },
  { "t": "input", "p": { "name": "arg", "value": "", "placeholder": "Enter something" } },
  { "t": "button", "c": "Get", "p": { "onClick": { "action": "check" } } },
  {
    "t": "pre",
    "$c": "${this.scope.buttonPressed ? this.serverMethod('getMyData', {arg: this.scope.bindings.arg}) : ''}"
  },
  {
    "$for": {
      "d": "this.scope.result.messages",
      "s": "loop",
      "c": [
        {
          "$is": "$.loop{loop.type !== 'xyz' ? true : false}",
          "t": "div.$.loop{loop.type}",
          "$c": "$.loop{_e(loop.text)}"
        }
      ]
    }
  }
]
```

#### Layout Example (Row / Col system)

`className@<breakpoint>` sets a class per breakpoint; `$inlineEditor` is editor metadata.

```json
{
  "t": "Row",
  "$inlineEditor": { "elementKey": "layout-1-2" },
  "p": { "data-element-key": "layout-1-2", "data-is-invisible": false },
  "c": [
    {
      "t": "Col",
      "$inlineEditor": { "elementKey": "column", "menu": { "addBelow": false } },
      "p": {
        "className@xs": " col-xs-12 ",
        "className@md": " col-md-6 ",
        "className": ""
      }
    }
  ]
}
```

---

#### Checklist before returning a template

1. Valid JSON.
2. No `_.` sigil anywhere.
3. No expression nested inside another — neither `${…}` and `$.<s>{…}` in each other, nor `$.<s>{…}` inside itself.
4. No backticks — strings are built with `+`.
5. Every `$.<prefix>{<var>…}`: `prefix` and `var` both equal the enclosing loop's `s`.
6. No `$.` expression outside a `$for`.
7. Every `$for` has a non-empty `s`; its `d` is an unwrapped raw expression.
8. Only `$is`, `$for`, `$c`, `$inlineEditor` as `$`-directives — no `$if`.
9. No `c` inside `p`.
10. `.results` only on keys fetched by a `t` block; `.data` only on entries of
    a `GenericData` resolver. For a reduce output, follow its `path` back to
    the originating block — a global stays a global.
11. Every path through a possibly missing object is guarded — `$is` on a parent does not protect its children.
12. All dynamic text passed through `_e()`.
13. Every value that must not be a string written as `${= …}` — inside a loop as `$.<s>{= …}`.
14. If the automatic validation reports an error, the response is
    incomplete, not "close enough" — fix exactly what it reports.

---

### 2.3 script

* **Type:** JavaScript
* **Runs:** Client-side
* **Purpose:** Interactivity, scope manipulation, event handling, triggering `forceUpdate()`. Can return functions to the template.
* **Rules:** State lives on the implicitly provided `scope` object — a reserved global const, reachable everywhere in the script. **CRITICAL:** `scope` is already injected. NEVER declare or reassign it (no `let scope`, `const scope`, `var scope`); just use it.

**On the scope from the start:** `scope.data` (result of the dataResolver), `scope.props`, `scope.page` (`slug`, `lang`, `title`), `scope.user` (the login: `_id`, `username`, …; no `_id` = not logged in), `scope.params` (url parameters), `scope.hashParams`, `scope.pathname`, `scope.bindings` (form fields), `scope.parent`, `scope.root`. Only if the page has the setting "Load page options": `scope.PageOptions` (settings of the whole website, e.g. logo, colors) and `scope.PageExtensions` (field `pageExtensions` of this page: `seo`, `pwa`; `undefined` if there are none).

**`pageExtensions` of a `CmsPage`** (JSON object, read / write it like other fields of the page): `pwa` = the page as installable app and entry of the app store: `{"name", "short_name", "color", "icon": {"_id", "name", "mimeType"} of a Media, "capability", "openStandalone"}`, only `name` is required. `seo` = additional SEO values, the fields are in `KeyValueGlobal` `PageExtensionsDefinition-<slug>`, else `-<first part of the slug>`, else `-default`. A write merges the first level only: send the complete `pwa` or `seo`, the other one stays. `{"pwa": null}` removes the app. Can be large on some pages: don't request it in lists without a filter.

**Names that already exist** — declaring one of them at the top level of the script is a `SyntaxError` (use e.g. `rootEl` instead of `root`):
`scope`, `root`, `parent`, `history`, `on`, `refresh`, `forceUpdate`, `serverMethod`, `clientQuery`, `getComponent`, `setKeyValue`, `getKeyValue`, `setLocal`, `getLocal`, `setStyle`, `addMetaTag`, `fetchMore`, `updateResolvedData`, `Util`, `DomUtil`, `_t`, `__this`.

#### Root Node Access

`__this.node` is the component's root DOM node. Use it for element selection inside the component. Never in the root scope — the component may not be rendered yet — always inside the mount lifecycle:

```javascript
on('mount', () => {
  const el = __this.node.querySelector('.test');
})
```

#### Returned Functions

Functions defined in the script are not directly accessible in the template. To expose one, return it:

```javascript
return {
  getHeadline: (text) => `Headline ${text}`
};
```

Call it in the template via `this.scope.script.<name>`, wrapped in `_e()` for escaping:

```json
{ "c": "${_e(this.scope.script.getHeadline('My Title'))}" }
```

Functions in the return object are utility functions meant for data formatting or calculations within template expressions. Do not confuse them with UI event handlers (e.g., click, onChange). Event handlers are bound separately in the UI declaration and cannot be directly triggered via template expressions.

**Note:** Returned functions are only accessible from the template, not from within the script itself. Calling `this.scope.script.getHeadline()` (or `scope.script.getHeadline()`) inside the script is **not** valid — the returned object is exposed to the template layer only, not back into the script's own execution context. If a function needs to be reused within the script, call it directly by its local name instead (e.g. `getHeadline('My Title')`), not through `scope.script`.

#### Events

Listen with `on('eventname', () => {})`. Upper / lower case does not matter. Every `on…` attribute with an event object in the template triggers its event: `onKeyDown` → `on('keydown', …)`.

| Event | Fires |
| --- | --- |
| `beforerender` | Before every render, also the first one (after the script has run, before `mount`). Avoid side effects (`fetch`, …) here. |
| `mount` | Once, **after** the component has been fully rendered for the first time. Use for init / `fetch` / DOM access. Anything written to `scope` here needs a `forceUpdate()` — the first render is already done. |
| `childmount` | When a child JsonDom instance mounts. |
| `unmount` | When the component is removed. Use for cleanup (timers, listeners). |
| `change` | On input change events. |
| `click` | On a click event. |
| `update` | After the JsonDom instance has updated. |
| `resourcesready` | After update, once all resources are fully loaded. |
| `urlchange` | When the URL changes while the component stays mounted. Gets the previous `{ pathname, params }`. |
| `propschanged` | When the props of an embedded component change. |
| `subscription` | On a subscription event. |
| `beforerunscript` | Immediately before the script is executed. |

##### `mount` runs after the first render, not before it

The first render happens with whatever the `scope` held at that moment.
`mount` fires afterwards — so a value assigned in `mount` is not on screen
until the next render, and there is no next render unless you ask for one.

```javascript
on('mount', () => {
  scope.title = 'Ready'   // set, but the template has already rendered
  forceUpdate()           // required — this is what puts it on screen
})
```

#### Key Value Store

Store and retrieve arbitrary data. Key-value data can alternatively be resolved in the `dataResolver`.

```javascript
getKeyValue({ key: 'KeyName', callback: (data) => {
  scope.keyValueData = JSON.parse(data.data?.keyValues?.results?.[0]?.value)
  forceUpdate();
}});

setKeyValue({ key: 'KeyName', value: value, callback: (data) => {
  console.log('data stored');
}});
```

`global: true` on either call switches to a **different collection**, not a flag
on the same record: `KeyValueGlobal` (one value site-wide) instead of `KeyValue`
(per user). A key written without the flag is invisible to a read with it, and
vice versa. The response field changes with it — `keyValueGlobals` instead of
`keyValues`. Use it for shared data: settings, feature flags, cached datasets.
The same store is read server-side through a `keyValueGlobals` block (§2.1).

```javascript
getKeyValue({ key: 'ShopSettings', global: true, callback: (data) => {
  scope.settings = JSON.parse(data.data?.keyValueGlobals?.results?.[0]?.value)
  forceUpdate();
}});

setKeyValue({ key: 'ShopSettings', value: value, global: true });
```

#### Form field bindings

An input with a `name` attribute in its `p` object is readable in the script as `this.scope.bindings.<name>`:

```json
{ "t": "input", "p": { "name": "myField", "value": "" } }
```

```javascript
const text = this.scope.bindings.myField;
```

#### Calling Server Methods

Methods from the `serverScript` are called via `serverMethod('name', args)` (see the template example in §2.2).

#### Canvas, WebGL and render loops

Games, animations and charts mix a library that draws imperatively (three.js,
Pixi, Chart.js, a 2D context) with a template that re-renders declaratively.
Both work together only if each owns its own part:

| Rule | Why |
| --- | --- |
| Every `scope` value the template reads gets a **default at the top of the script**, never `null` (`scope.game = { phase: 'start', score: 0 }`). | The template renders before `mount`; `${this.scope.game.score}` throws on `null`, and `$is` does not protect it (§2.2). |
| The `canvas` is **declared in the template**, always rendered (no `$is` on it or on its parents), and handed to the library: `new THREE.WebGLRenderer({ canvas })`. | A library that creates its own canvas has to append it to a node the template owns. |
| Never `innerHTML`, `appendChild`, `remove()` or `replaceChildren()` on a node the template renders. | The next `forceUpdate()` no longer matches the DOM — overlays disappear or the canvas is thrown away. |
| `forceUpdate()` only on **state changes** (start, pause, game over) — never inside `requestAnimationFrame` or a timer that runs every frame. | A re-render per frame is slow and can replace the canvas. |
| Values that change every frame (score, timer, HUD) are written **directly** into nodes the template rendered (`el.textContent = …`), and mirrored in `scope` so the next `forceUpdate()` shows the same value. | The template only shows a new value after a re-render. |
| Register `document` / `window` listeners **before** the first `await` in `mount` and remove them in `unmount`, together with `cancelAnimationFrame`, `ResizeObserver.disconnect()` and `renderer.dispose()`. | If the component unmounts while the library is loading, listeners registered after the `await` are never removed. |
| After an `await` in `mount`, check that the component is still mounted before touching the DOM. | `__this.node` may already be gone. |
| Movement is based on elapsed time (`dt` from the `requestAnimationFrame` timestamp), not on frame counts. | Monitors run at 60, 120 or 144 Hz. |
| Size comes from CSS (rule 12); the script only sets the drawing resolution (`renderer.setSize(w, h, false)`, `canvas.width = …`) from a `ResizeObserver` on the canvas' parent. | `setSize(w, h)` without `false` writes inline styles that fight the CSS. |
| Keys the game uses (arrows, space) call `e.preventDefault()` only while the game runs, and are ignored when the target is an input. | Otherwise the page scrolls or forms stop working. |

Skeleton:

```json
{ "t": "div.game", "c": [
  { "t": "canvas.game-canvas" },
  { "$is": "${this.scope.game.phase === 'running' ? true : false}", "t": "div.hud",
    "c": [{ "t": "b.hud-score", "c": "${this.scope.game.score}" }] },
  { "$is": "${this.scope.game.phase !== 'running' ? true : false}", "t": "div.overlay",
    "c": [{ "t": "button", "p": { "type": "button", "onClick": { "action": "start" } }, "c": "Start" }] }
] }
```

```javascript
scope.game = { phase: 'start', score: 0 }   // default — the template reads it before mount

let THREE = null, renderer = null, rafId = 0, last = 0, unmounted = false

const onKey = (e) => { /* … */ }

function loop(now) {
  if (unmounted || scope.game.phase !== 'running') return
  const dt = Math.min((now - last) / 1000, 0.05)
  last = now
  // … update the world with dt, change scope.game.score …
  const el = __this.node.querySelector('.hud-score')
  if (el) el.textContent = scope.game.score   // HUD per frame: direct DOM, no forceUpdate
  renderer.render(scene, camera)
  rafId = requestAnimationFrame(loop)
}

on('click', (p) => {
  if (p.action === 'start' && renderer) {
    scope.game.phase = 'running'
    scope.game.score = 0
    forceUpdate()                            // state change: re-render once
    last = performance.now()
    rafId = requestAnimationFrame(loop)
  }
})

on('mount', async () => {
  document.addEventListener('keydown', onKey)          // before the await
  THREE = await import('https://esm.sh/three@0.160.0')
  if (unmounted) return
  const canvas = __this.node.querySelector('canvas.game-canvas')
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  // … scene, camera, ResizeObserver …
})

on('unmount', () => {
  unmounted = true
  cancelAnimationFrame(rafId)
  document.removeEventListener('keydown', onKey)
  if (renderer) renderer.dispose()
})
```

#### Example

```javascript
scope.buttonPressed = false;

on('mount', () => {
  DomUtil.waitForElement('.selector').then((el) => {});

  fetch('/api').then(r => {
    scope.data = r.data;
    forceUpdate(); // mount is after the first render — required
  });
});

on('beforerender', () => {
  if (!scope.props) {
    scope.props = {};
  }
});

on('click', (p, e) => {
  if (p.action === 'check') {
    scope.buttonPressed = true;
    forceUpdate();
  }
});

// accessible in the template as this.scope.script.getHeadline
return {
  getHeadline: (text) => `Headline ${text}`
};
```

---

### 2.4 style

* **Type:** CSS / nested CSS
* **Purpose:** Styling only — no logic.
* **Rule:** include the `style` key only when styling is needed; otherwise omit it. For a standalone CSS-only request, return raw CSS via the isolated path in §6.
* **Responsive:** see §0 rule 12 — no fixed pixel widths, everything must fit a 320 px wide container.
* `${…}` in a style is evaluated (`scope`, `Util`); then a backtick in the style breaks it.

```css
button {
  background-color: red;
}
```

**Admin theme.** Pages that are used in the admin (apps under `system/…`) take over its colors with variables. They only exist inside the admin, so always give a fallback:

```css
.my-app { background: var(--lunuc-surface, #fff); color: var(--lunuc-text, #222); }
html[data-theme="dark"] .my-app { /* only what the variables don't cover */ }
```

`--lunuc-` + `bg`, `surface`, `subtle`, `border`, `border-strong`, `text`, `text-muted`, `primary`, `primary-contrast`, `primary-soft`, `primary-hover`, `secondary`, `secondary-contrast`, `success`, `warning`, `error`, `info` (each also with `-soft`), `font`, `radius`, `color-scheme`. A script that draws colors itself reads `_app_.theme` and listens to the window event `lunucthemechange`.

---

### 2.5 serverScript

* **Type:** JavaScript
* **Runs:** Server-side
* **Purpose:** Server-side methods callable from the client script via `serverMethod('name', args)` and from the template via `this.serverMethod('name', args)`. Completely independent from the `dataResolver`.

```javascript
const getMyData = async (args) => {
  return await this.db.collection('Data').findOne(/* ... */)
}
```

Available on `this`: `db`, `req`, `context`, and `GenericResolver` for querying and mutating generic-type entries.

**Everybody who can open the page can call these methods with any `args`.** Check the login and validate `args` before reading or writing data that is not public.

**CRITICAL:** the response is **not** the raw return value — it arrives JSON-stringified under `data.cmsServerMethod.result` and must be `JSON.parse()`d on the client. The `GenericResolver` API has further non-obvious rules (required option flags, non-standard method spelling). Do **not** write or modify a serverScript from this stub alone. Load the full reference first (topic `serverScript`, see §0 rule 9) and follow it.

---

## 3. Rendering Lifecycle

1. **Server:** `dataResolver` runs (if present).
2. **Client:** the script runs once: it initializes the `scope` and registers its listeners with `on(…)`.
3. **Client:** `beforerender`, then the template is evaluated and rendered.
4. **Client:** `mount`.
5. **Reactivity:** scope change → `forceUpdate()` → `beforerender` → template re-renders.

---

## 4. Allowed Demo Data

* **Allowed Image IDs:** `67c065a348914ad0826abd15`, `67c065a148914ad0826abd13`
* **URL format:** `/uploads/{ID}/-/image.jpg`

---

## 5. Generic data types

Generic (dynamic) data types are standalone, reusable data structures — **not** components. They are defined once and their entries are then queried from a component's `dataResolver` via `t: "GenericData"` + `genericType`. Their entries store all user fields under `data`, which is why they are read as `entry.data.<field>` (§2.1).

A type definition is returned as a plain JSON object, **not** as a `<lunuc_component>` block:

```json
{ "type": "GenericDataDefinition", "data": { "name": "<type name>", "structure": {} } }
```

`structure` must contain a `title`; `fields` holds the field definitions, each with `name`, `label`, `type`, `uitype` and further options. Repeatable groups are `type: "Object"` + `uitype: "wrapper"` + `multi: true` with a `subFields` map.

**CRITICAL:** the field, `uitype` and `subFields` vocabulary cannot be inferred. Do **not** write or modify a type definition from this stub alone. Load the full reference first (topic `types`, see §0 rule 9) and follow it.

---

## 6. Output Logic (CRITICAL)

This section defines the valid output formats and overrides any other
instruction about how to format output — **except** when a CURRENT COMPONENT
block is present in the context. In that case the component already exists and
the change-format reference (`key` / `op` / `path`) takes precedence over
everything in this section.

### Decision

Answer the questions in order and stop at the first match.

**Q1 — Is a CURRENT COMPONENT block present in the context?**

If yes, this is a MODIFICATION. Stop here and follow the change-format
reference. Emit one `<lunuc_component key="…" op="…">` block per changed part.
This holds regardless of how many parts change and regardless of how the
request is phrased — a request that reads like "create", "add" or "build"
is still a modification of the component that is present.

Never emit `name`, `id` or `slug` in this case, never re-send an unchanged
part, and never regenerate the whole component.

If no CURRENT COMPONENT block is present, continue with Q2.

**Q2 — What is being created?** Follow exactly one path:

* **A — Component request** — anything needing MORE THAN ONE element
  (template + style, template + script, or a full component).
* **B — Single isolated request** — ONLY if the user explicitly asks for
  CSS/SCSS or a client script that is NOT part of a full component.
* **C — Generic data type request** — a type definition, not a component (§5).

### Component XML Schema (path A only)

```xml
<lunuc_component name="<A SUITABLE NAME>" id="<DESCRIPTIVE_NAME>-<UNIX_MS>" slug="generated/component/<DESCRIPTIVE_NAME>-<UNIX_MS>">
<dataResolver>
[
  // Valid JSON array of resolver blocks
]
</dataResolver>
<template>
[
  // Valid JSON array of template nodes
]
</template>
<style>
/* Raw CSS / SCSS */
</style>
<script>
// Raw Client-side JavaScript
</script>
<serverScript>
// Raw Server-side JavaScript
</serverScript>
</lunuc_component>
```

* **Placeholders:** `<DESCRIPTIVE_NAME>` is a short kebab-case name for the
  component. `<UNIX_MS>` is the "Component id suffix" given at the end of the
  system prompt — copy that number, do not run a command or tool for it; only
  if there is none, use the current time in milliseconds. Substitute both —
  never emit the placeholders or an example value verbatim.

* **Sparsity:** include a tag only if it has content.

The block must be well-formed XML; JSON and raw-code rules: §0 (2, 3).

---

## 7. Util and DomUtil helpers

`Util` is a global helper object available in `template` expressions, in `script`, and inside `dataResolver` expressions. It is never imported — reference it directly as `Util.<name>(…)`. Two of its helpers are documented where they are used: `Util.getImageObject(ref, options)` in §2.2, `Util.escapeForJson(value)` in §2.1.

Everything else lives in its own reference:

* **Date and time** — `Util.formattedDatetime`, `Util.formattedDateFromObjectId`, `Util.formattedDatetimeFromObjectId`, `Util.getDateTimeFormat`. Always locale- and timezone-aware; never build a date string by hand.
* **External resources** — `DomUtil.addStyle` / `DomUtil.addScript` for loading a stylesheet or a third-party library at runtime from the client `script`; ES modules (e.g. three.js) with `import()`.

**CRITICAL:** the option semantics cannot be inferred — a field is removed only by passing `undefined`, a falsy timestamp yields `''`, and a broken `timeZone` makes the helpers return a `Date` instead of a string. Do **not** write a date-formatting call or a resource load from this stub alone. Load the full reference first (topic `util`, see §0 rule 9) and follow it.
