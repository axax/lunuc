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

## Prerendered pages for bots (`ssrQueryWhitelist`)

Bots get a page rendered on the server, cached per url in `server/cache/<host>/` for 7 days (cleaned by the CronJob «System: Cleanup cached Browser SSR Files»). Every query variant is its own page. `ssrQueryWhitelist` = parameters that count: not set = all, `[]` = none, `["page"]` = only `page`. Tracking parameters (utm, gclid, …) never count.

Requests with a login or an opened staging version never use this cache.
