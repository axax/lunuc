# Hostrules

Settings per domain, files in `hostrules/` (`util/hostrules.mjs`), edited in the admin page `system/hostrules`.

- `general.json` applies to every host, the rule of the host wins (`getMergedHostrule` in the web server, `hostruleOf` in the api). Never put `version`, `versionPublic`, `stagingPublic`, `protectLive` or `ssrQueryWhitelist` into `general.json` in production.
- Write only with `saveHostrule` (`api/util/hostruleEdit.mjs`): checks rights, validates every field, writes only changes, atomically. `null` removes a value; a subdomain then inherits it from the main domain. It is used by `system/hostrules`, the import as files and `restoreHostrule`.
- After a write the hook `hostruleUpdated` runs. The extension `history` stores the old values (`type: 'Hostrule'`, `data._id` = domain; tab «Verlauf» of `system/hostrules`).
- Other files of a hostrule (favicon, manifest, certificates, subdomains): `writeHostruleFile`, not in the history.
- **No staging: a change is live at once.** Also through import and `lunuc push`.
- Rights: `access.md`. Staging fields: `staging.md`.

## Pages per domain (`slugContext`)

A host with `slugContext` looks up `<slugContext>/<slug>` first. The bare slug is only used if `slugFallback` allows it (`default`, `exceptions`), and always for the shared pages `system/*` and `core/*` (`SHARED_PAGE_PATTERNS` in `extensions/cms/util/cmsPage.mjs`; off with `slugFallback.sharedPages: false`).

## Language of the visitor (`languages`, `defaultLanguage`, `detectLang`)

Which language a url without language (`/`, `/foo`) of a host with several `languages` gets (`server/util/visitorLanguage.mjs`):

- `detectLang`: a new visit of the start page (`/`) gets the first language of the browser, if the host has it. Not for a reload or a click within the site, so «DE» (`/`) of a language switch stays on `/`. Not for other pages: `/foo` is the link to the page in the default language, `/en/foo` to the english one.
- Otherwise `defaultLanguage`. If the result is not `DEFAULT_LANGUAGE` (`buildconfig.json`, for all hosts), the web server redirects to `/<language>` (302).
- Bots and the prerendering (`web2html.mjs`) always get `defaultLanguage`: `/` and `/en` have to be different pages for them.

Which languages have a path (`Util.languagePath`: links, canonical, hreflang):

| `defaultLanguage` of the domain | `/foo` | german | english |
| --- | --- | --- | --- |
| not set or `DEFAULT_LANGUAGE` (`de`) | german page | `/foo` | `/en/foo` |
| `en` | redirects to `/en/foo` | `/de/foo` | `/en/foo` |

So a language switch never has a fixed `/`, it uses `Util.translateUrl(lang)`: the current page in that language, right on both kinds of domains.

## robots.txt (`robots`)

`/robots.txt` is the template `static_template/robots.txt`, unless the hostrule maps its own file (`fileMapping`). Public templates only get `host`, `robots`, `languages` (default `["de"]`) and `llms` of the hostrule.

```json
"robots": {
  "disallowAll": true,
  "allow": ["/schule"],
  "disallow": ["/mietangebote?"],
  "extra": ["User-agent: GPTBot", "Disallow: /"],
  "sitemap": false
}
```

- `disallowAll`: `Disallow: /` instead of the default list (`/core/`, `/system/`, `/admin/`, languages the host doesn't offer, …). Hosts starting with `test.` or `demo.` always get it, hosts with a private version get it from the server.
- `allow` / `disallow`: additional paths for `User-agent: *`, starting with `/` or `*`, without whitespace.
- `extra`: raw lines after the default group, only known robots.txt fields or `#`.
- `sitemap: false`: no `Sitemap:` line.

## Data sources of the sitemap (`sitemapSources`)

One url per entry of a data source, below a page of the domain. Read by the Api `sitemap.xml`. Separate from `sitemap` (`disabled`, `exclude`, `include`), which every user of the domain may change: sources can publish any stored value, so **only administrators** may set them. Not in the export as files.

```json
"sitemapSources": [{
  "page": "/produktfinder/detail",
  "includePage": false,
  "keyValueGlobal": "LixsShopData-de",
  "items": "products",
  "join": {"model": "models"},
  "unique": "model",
  "where": {"searchable": true, "isNetto": false},
  "url": "-/{model.name}/?p={nr}"
}]
```

- `page`: public page of the domain (without `slugContext`). `includePage: false`: the page itself is not in the sitemap.
- Exactly one source: `keyValueGlobal` (`items` = path of the list in the value), `genericData` (name of the type, `match` = MongoDB filter) or `cmsPageKeyword` (public pages with this text in the keyword; placeholders `{key}`, `{slug}`).
- `where`: values an entry must have. `unique`: only the first entry per value. `join`: replaces a field by its entry in a map of the value (`item.model = value.models[item.model]`).
- `url`: relative to the page, or absolute with a leading `/`. An entry without a value for a placeholder is skipped.
- `lastmod`: path of a date in the entry, default: the change of the source.

## Prerendered pages for bots (`ssrQueryWhitelist`)

Bots get a page rendered on the server, cached per url in `server/cache/<host>/` for 7 days (cleaned by the CronJob «System: Cleanup cached Browser SSR Files»). Every query variant is its own page. `ssrQueryWhitelist` = parameters that count: not set = all, `[]` = none, `["page"]` = only `page`. Tracking parameters (utm, gclid, …) never count.

Requests with a login or an opened staging version never use this cache.
