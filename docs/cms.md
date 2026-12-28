# CMS pages: internals and working on the files

How to **write** a page (dataResolver, template, script, style, serverScript) is in `ai/components-specification.md`. This file holds what that reference leaves out.

## Working on page files

Layout and import rules: `import-export.md`. In addition:

- The references in `docs/ai/` were written for the chat in lunuc. When you edit files, ignore their output format (`<lunuc_component>`, `key` / `op` / `path`, specification §0 rules 1, 8, 10 and §6, all of `component-changes.md`). Everything about syntax applies.
- `getDocumentation`, `describeCollection`, `validateComponent`, `renderComponent` … are tools of the lunuc MCP server. Without it: read the file in `docs/ai/` and check names in the db or ask.
- After a change run `npm run check:cmsscripts -- <slug>` (files in `dbscripts/cmspages/`). It compiles the scripts with the prefixes of lunuc and finds clashes that `node --check` misses.
- Lines like `//!#Name` in `script.js`, `serverScript.js` and `style.css` mark editor tabs, keep them.
- Blocks between `//<!!#REMOVE` and `//!!#REMOVE>` in a style are removed for visitors.
- Browser tests for pages with a lot of script: `test/cmspages/README.md`.

## Constructs in existing pages

They still work. Leave them unless you change that part anyway, never use them in new code:

| Old | New |
|---|---|
| `$loop` (`$.loop{name}` reads the field directly) | `$for` (`$.loop{loop.name}`) |
| `$d` in a loop (path as string) | `d` |
| `$if`, `$ifexist` | `$is` with an expression |
| `"###${…}###"`, in loops `"item###$.item{…}###item"` | `"${= …}"`, with `Number(…)` for request values |
| `p.slug` of a `Cms` element | `p.component` |

Rarely needed, but current:
- `$observe`: element is rendered or gets a class when it becomes visible (`ElementWatch.js`).
- `x`: a component with preset props under a new name: `{"x": {"t": "FileDrop", "n": "ImageDrop", "p": {"multi": false}}}`, then `"t": "ImageDrop"`.
- `_i('this.a.b.c')` in an expression: value or `''` if a part is missing (short for `Util.tryCatch`).
- dataResolver: `"t": "$ProductCategory"` subscribes to changes of the type, `o` = offset, `p` = page, `g` = group.

## Values from outside in templates

A template is compiled, so text of a visitor could become an element, html or code. `extensions/cms/util/addressValues.mjs` replaces the values of the address while a template is rendered (rules: `ai/components-specification.md`, `_e()`). In addition:

- `parseResolvedData` of a page runs its data as a template (`${location.origin}` in a `tr`). The entries of lists (`results`) are left out, users can write them.
- `?context={…}` / `#context={…}` (a mail template in the browser): cleaned like the values of the mail itself, only simple tags without attributes stay. `?context=opener`: the preview of the admin UI, the values come from `_app_.mailPreview` of the window that opened the page.
- Not covered: stored texts that a page prints as `$c` or inserts into the template of a loop. Use `c`, or `Util.safeTags`.

## Embedded components (`include`)

A `Cms` element normally loads with its own request after the parent page. `"p": {"include": true}` (editor: «Load with the page») sends it together with the page (`extensions/cms/util/cmsIncludes.mjs`).

- Ignored (the component then loads as before) if the slug or `props.$` contain placeholders, or with `forceInlineEditor` / `urlSensitiv`. Other props are client side only and may contain placeholders.
- Not in edit mode and for editors. Max. 3 levels and 30 components per request.

## Cache of the pages

The api server keeps a loaded page in memory for 24h (`extensions/cms/util/cmsPage.mjs`).

- Every write through `GenericResolver` (editor, MCP, scripts, import, delete) clears it on this server.
- Other servers with the same database compare a cached page with `modifiedAt` in the database, at most once a minute and in the background (`cachedPageCheck.mjs`): the first request after a change may still get the old page.
- A script that writes directly to the collection must set `modifiedAt`, otherwise nobody notices the change.

## Settings of a page: `pageExtensions`

Field `pageExtensions` of the CmsPage, `{pwa, seo, …}`: `pwa` = the page as app («Als App installieren», `util/pageApp.mjs`), `seo` = additional SEO values. It is part of the page, so it is copied, renamed, exported and deleted with it.

- Read: field `pageExtensions` of the query `cmsPage` (JSON string), not part of `meta`. Editors always get it, visitors only with `loadPageOptions` («Load page options») - it can be large. In the script of a page: `scope.PageExtensions` (object).
- The values are shown read only in the editor: Development → tab `pageExtensions`. They are changed in the section SEO (`seo`) and with ⋮ → «Als App installieren» (`pwa`).
- Every write (editor, `GenericResolver`, MCP, import) merges the first level: `{seo}` keeps `pwa`. An extension is removed with `null` (`{pwa: null}`, stored as `{}`), leaving out the key changes nothing. Checked in the hooks `typeBeforeCreate` / `typeBeforeUpdate` (`normalizePageExtensions`).
- MCP / AI: visible in `describeCollection`, read and written like other fields (`queryData` with `"fields": ["slug", "pageExtensions"]`, `updateEntity`).
- The fields of the SEO form are still in `KeyValueGlobal` `PageExtensionsDefinition-<slug | first part of the slug | default>` (the first one that exists). Edit them in «Allgemeine Seiteneigenschaften» with the gear, below the definition of the PageOptions.
- Not to be confused with `PageOptions-<first part of the slug>` (`KeyValueGlobal`): logo, colors … of a whole website.
- Helpers for client and api: `util/pageExtensions.mjs`.
- Until December 2026 the values were in `KeyValueGlobal` `PageExtensions-<slug>`. `util/migratePageExtensions.mjs` moves them when the api starts and keeps the old entry as `Migrated-PageExtensions-<slug>`.

## Main image (LCP) and preloads

- Mark the main image above the fold: `{"t": "SmartImage", "p": {"src": "…", "fetchpriority": "high", "options": {…}}}`. It loads at once, and the server puts a matching preload into the head (`server/util/preloadLinks.mjs`).
- This only works with fixed values: no placeholders, not below `$for` / `$loop` / `$if` / `$is` / `$ifexist`, not with `resize: 'auto'`. Max. 3 links per page.
- Slider: `"data-fetchpriority": "high"` on the slider, not with random order.
- Image only known at runtime: write the preload yourself with the same url as the image. `link` elements with `rel` `preload` / `preconnect` are taken into the head:
  `{"t": "link", "$inlineEditor": false, "p": {"rel": "preload", "as": "image", "fetchpriority": "high", "href": "/uploads/<id>/-/name.jpg?width=450&height=300&format=webp"}}`
- Google Fonts imported in a style (`@import`) get preload and preconnect automatically. A change in the layout is in the head after a minute at the latest.

## Styles of the inline editor

They are in `extensions/cms/constants/editorStyle.mjs`, not in the page, and are only loaded while an editor is mounted. A page overwrites them in its own style. Exception: the gap around containers is `!important` and is changed with `--editor-container-padding`. All variables (`--editor-*`) are listed at the top of that file.

## Title, description and link preview

`server/util/headMeta.mjs` writes them into the html of the server, from the page data that is embedded anyway (no extra request).

- `<title>` = `name` of the page, `description` = field «Beschreibung (SEO)», in the language of the request. Without own value: the value of the domain (hostrule `metaTitle` / `metaDescription`, else its `manifest.json`).
- `og:*` / `twitter:*` only for domains with a link preview (`getShareMeta` in `server/util/file.mjs`).
- Urls of entries (`/page/-/entry`): the name of the page is not used, it is only the template. The script of the page sets title and description (`document.title`, content of `meta[name="description"]`); bots get the prerendered page and see them.
- Texts with `${…}` are ignored.
- Everything that is the same for all requests of a domain belongs into `prepareHead` (cached), not into `addHeadTags`.
