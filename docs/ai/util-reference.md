# Util and DomUtil reference

`Util` is a global helper object available in `template` expressions, in `script`,
and inside `dataResolver` expressions. It is never imported — reference it
directly as `Util.<name>(…)`.

Two `Util` helpers are documented in the component specification instead of here,
because they belong to the constructs they serve: `Util.getImageObject(ref, options)`
(§2.2, images and media) and `Util.escapeForJson(value)` (§2.1, escaping user input
in a resolver).

Usage follows the normal expression rules of a template: outside a loop `${…}`,
inside a `$for` the whole call within `$.<s>{…}`.

## Date and time formatting

| Helper | Input | Returns |
| --- | --- | --- |
| `Util.formattedDatetime(stamp, options?)` | epoch ms, numeric string, ISO/date string, `Date` | formatted string, `''` when the input is falsy |
| `Util.formattedDateFromObjectId(objectId, options?)` | Mongo ObjectId | formatted string of the id's creation time |
| `Util.formattedDatetimeFromObjectId(objectId)` | Mongo ObjectId | same, without option support |
| `Util.getDateTimeFormat(options?)` | — | the underlying cached `Intl.DateTimeFormat` |

**Never build a date string by hand** (`d.getDate() + '.' + …`) — it ignores locale and time zone, which these helpers handle. The locale is resolved from `options.lang`, then `_app_.lang`, then the runtime.

**A falsy input returns `''`**, so an unset date needs no guard. That includes `0`: the epoch renders as `''` and cannot be used as a real timestamp.

`formattedDateFromObjectId` uses the creation time every Mongo ObjectId carries, so no separate `createdAt` field is needed. **Despite the name it includes the time** — use the options below to drop it. `formattedDatetimeFromObjectId` does the same without options; prefer `formattedDateFromObjectId`.

```json
[
  { "c": "${_e(Util.formattedDatetime(this.scope.data.post.results[0].data.publishedAt))}" },
  {
    "$for": {
      "d": "this.scope.data.entries.results",
      "s": "entry",
      "c": [{ "t": "small", "c": "$.entry{_e(Util.formattedDateFromObjectId(entry._id))}" }]
    }
  }
]
```

### Options

Options are merged over the defaults — `year`/`month`/`day`/`hour`/`minute`/`second` all `'numeric'`, `timeZone` the runtime's resolved zone — so you only specify what differs. Everything `Intl.DateTimeFormat` accepts works (`'2-digit'`, `month: 'long'`, `weekday`, `timeZone`, …), plus `lang` to override the locale.

**Removing a field: pass `undefined`.** `false` or `null` do not work. This is the only way to get a date without a time.

Examples for one timestamp with `lang: 'de'`:

| Options | Output |
| --- | --- |
| *(none)* | `8.8.2025, 08:00:00` |
| `{ lang: 'en' }` | `8/8/2025, 8:00:00 AM` |
| `{ hour: undefined, minute: undefined, second: undefined }` | `8.8.2025` |
| `{ day: '2-digit', month: '2-digit' }` | `08.08.2025, 08:00:00` |
| `{ month: 'long', weekday: 'long' }` | `Freitag, 8. August 2025 um 08:00:00` |

### Util.getDateTimeFormat(options)

Returns the cached `Intl.DateTimeFormat` behind the helpers above. Use it directly only when formatting many dates in one pass — it resolves the formatter once instead of per value:

```js
const fmt = Util.getDateTimeFormat({ hour: undefined, minute: undefined, second: undefined })
const labels = items.map(i => fmt.format(new Date(i.date)))
```

Formatters are cached per locale-and-option combination and the returned object is shared — never mutate it.

Two things that surprise people: `Europe/Zurich` is silently mapped to `Europe/Oslo` (identical offsets and DST rules, so the output is the same — some runtimes lack the Zurich zone). And if the formatter cannot be constructed, usually because of an invalid `timeZone`, the helpers return the `Date` **unchanged** — a date rendering as `[object Date]` or an ISO dump means checking `timeZone` first.

### Common mistakes

| ❌ | Why | ✅ |
| --- | --- | --- |
| `d.getDate() + '.' + (d.getMonth()+1)` | ignores locale and time zone | `Util.formattedDatetime(d)` |
| `Util.formattedDateFromObjectId(id)` expecting a date only | the default format includes the time | add `{ hour: undefined, minute: undefined, second: undefined }` |
| `{ hour: false }` / `{ hour: null }` to drop a field | only `undefined` removes a field | `{ hour: undefined }` |
| `"${Util.formattedDatetime(post.data.x)}"` inside a loop | `${…}` is global scope | `"$.post{Util.formattedDatetime(post.data.x)}"` |
| output not escaped | formatted values are still text in the document | `_e(Util.formattedDatetime(…))` |
| `if (!stamp) return ''` around the call | the helper already returns `''` for falsy input | call it directly |
| `Util.formattedDatetime(0)` for the epoch | `0` is falsy and yields `''` | pass a `Date` or a non-zero timestamp |

## Navigation (`history`)

`history` is a second global, available in the client `script` only, for client-side navigation without a full page reload.

| Method | Effect | Browser back button |
| --- | --- | --- |
| `history.push(url)` | navigates to `url` | adds an entry — back returns to the previous page |
| `history.replace(url)` | navigates to `url` | replaces the current entry — back skips this navigation |

Use `push` for ordinary navigation, `replace` when the page you leave should not be reachable via back — after a redirect, or when writing a filter or tab state into the URL that should not stack up one entry per change.

```javascript
history.push(Util.baseUrl('article/' + article._id))
history.replace(Util.baseUrl('', { filter: value }))
```

## URL helpers

| Helper | Returns |
| --- | --- |
| `Util.baseUrl(path?, query?)` | the app's base URL, with an optional pretty-url path and query string appended |
| `Util.translateUrl(lang)` | the current url in another language, for a language switch (`<a>`, never a fixed `/` or `/en`) |
| `Util.removeTrailingSlash(url)` | `url` without a single trailing `/`; `/` itself stays untouched |
| `Util.paramsToQuery(obj)` | `key=value&…`, skipping keys whose value is `undefined` or `''` |

`Util.baseUrl` cuts `location.pathname` at the pretty-url separator (`config.PRETTYURL_SEPERATOR`), so it yields the same base whether or not the current URL already carries a pretty-url segment. **`Util.baseUrl('')` is the plain base path** — no trailing slash, nothing appended; that is the form to use when you only want to change the query.

`path` is appended after the separator and encoded with `encodeURI`, not `encodeURIComponent` — slashes inside `path` survive, so `'article/42'` stays a two-segment path. `query` is a plain object run through `Util.paramsToQuery` and appended as `?…`, or omitted entirely when that string is empty.

```javascript
Util.baseUrl()                                  // → '/shop'
Util.baseUrl('article/42')                      // → '/shop/p/article/42'
Util.baseUrl('', { page: 2, filter: '' })       // → '/shop?page=2'
```

| ❌ | Why | ✅ |
| --- | --- | --- |
| `location.href = url` | full reload, app state is lost | `history.push(url)` |
| `history.push(url)` after a redirect | leaves the intermediate page in back-history | `history.replace(url)` |
| hand-built query strings | misses encoding and the empty-value skip | `Util.paramsToQuery(obj)` |

## External resources (DomUtil)

`DomUtil` is a further global helper, available in the client `script` only. Use it to load a stylesheet or a third-party library at runtime.

```javascript
on('mount', () => {
  DomUtil.addStyle('https://cdn.example.com/lib.min.css', { id: 'libCss' })

  DomUtil.addScript('https://cdn.example.com/lib.min.js', {
    id: 'libJs',
    onload: () => { scope.libReady = true; forceUpdate() }
  })
})
```

`id` makes the call idempotent — a script whose id is already present is not loaded twice. But then `onload` does not fire again (e.g. on a second mount of the component): pass `{ ignoreIfExist: true }` as **third** argument, `onload` is then called at once for an existing tag. Loading is asynchronous, so everything touching the library's globals belongs inside `onload`. Call both from `mount`, never in the root scope of the script (§2.3).

| ❌ | ✅ |
| --- | --- |
| no `id` → re-injected on every mount | `{ id: 'libJs' }` |
| `window.Lib` used right after the call | use it inside `onload` |
| state set in `onload` without re-render | call `forceUpdate()` |

### ES modules (three.js, …)

Many current libraries ship **only as ES modules** — three.js since r160 has no `three.min.js` any more. Load them with a dynamic `import()` in `mount`; it returns a promise of the module. Use **esm.sh**: it resolves the bare imports inside the library.

```javascript
let renderer, frame
on('mount', async () => {
  const THREE = await import('https://esm.sh/three@0.170.0')
  const canvas = __this.node.querySelector('canvas')
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, canvas.clientWidth / canvas.clientHeight, 0.1, 100)
  camera.position.z = 3
  const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshNormalMaterial())
  scene.add(cube)
  const loop = () => { cube.rotation.y += 0.01; renderer.render(scene, camera); frame = requestAnimationFrame(loop) }
  loop()
})
on('unmount', () => { cancelAnimationFrame(frame); if (renderer) renderer.dispose() })
```

* The browser caches the module: a second `import()` of the same URL returns the same module without loading it again.
* Add-ons (OrbitControls, GLTFLoader, …) from **esm.sh with the same version**, e.g. `await import('https://esm.sh/three@0.170.0/examples/jsm/controls/OrbitControls.js')` — so both share one three.js instance.

| ❌ | ✅ |
| --- | --- |
| `three@0.17x/build/three.min.js` via `addScript` (does not exist any more) | `await import('https://esm.sh/three@0.170.0')` |
| `import * as THREE from 'three'` at the top of the script | the script is no module — use `import()` inside `mount` |
| a separate HTML file or iframe "because Three.js can't be a component" | load the library in `mount` as above |
