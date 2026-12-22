# AGENTS.md

Guidance for AI coding agents (Claude, Codex, Cursor, …) working in this repository.
Loaded into every agent session — keep it short and current.

## What this is

**lunuc** is a full-stack framework/CMS for progressive web apps:
Node.js + Express, GraphQL API, MongoDB, React/Preact client (MUI in admin), Webpack, Jest.
Most features live in **extensions** that plug into core via a **hook system**.
Much of the site-specific logic (CMS pages, cronjobs, hooks, APIs) lives **in the database** and is mirrored as files under `dbscripts/`.

## Performance first

Performance is very important. **Every change must be performance-optimized** - also small ones, and also when nobody asked for it. If a faster way exists at reasonable cost, use it.
- **Server / API:** no queries in loops (batch with `$in`, aggregate once), indexes for new query fields, `projection` instead of whole documents, cache what is read often (`Cache`, key value cache) and invalidate it precisely. Nothing expensive per request that can be computed once.
- **Client:** lazy-load what is not needed at once (`lazy` / `Async`, `webpackChunkName`), no new dependencies for small things, load data only when it is shown (no queries on pages/tabs that are not open), memoize, avoid re-renders of big trees, debounce input-driven requests.
- **Pages / SSR:** keep the first render small, images in the right size (`getImageSrc` variants), no blocking scripts.
- When a change costs performance (an extra request, a bigger bundle, a heavier query), say so and why it is needed.

## Repository map

| Path | Purpose |
|------|---------|
| `api/` | GraphQL API server. Entry `api/index.mjs` / `index.cjs` → `server.mjs`. Core `schema/` + `resolver/` (User, KeyValue, System, …). `resolver/generic/` = generic CRUD for types. |
| `server/` | Web/SSR server that serves the client (`server/index.mjs`). |
| `client/` | React client: `components/`, `containers/`, `store/`, `middleware/`, `util/`. |
| `extensions/<name>/` | Feature modules (cms, media, post, shop, mailclient, bot, …). See below. |
| `util/` | Shared helpers for api, server and client (`hook.cjs`, `hookAsync.mjs`, `i18n.mjs`, `config.mjs`, `deepMerge.mjs`, …). |
| `dbscripts/` | File mirror of DB content (CmsPages, CronJobs, Hooks, Apis, GenericDataDefinitions, BotCommands) + impex data imports. Gitignored, per host. See below. |
| `gensrc/` | **Generated** by `webpack.gensrc.js` (config, extension manifests, schema). Never edit by hand. |
| `test/` | Jest tests: `unit/`, `api/`. |
| `shell/` | Install/start scripts for Ubuntu/systemd deployments. |
| `buildconfig.json` | Default build config: active extensions, options, UI icons. Overridden by `/etc/lunuc/buildconfig.json` on servers. |
| `doc.md` | Framework docs: type definitions, field properties, hooks, CMS data resolver. **Read it before touching types or hooks.** |

## Extensions

Typical layout (not every file is required):

```
extensions/<name>/
├── extension.json     # name, description, lazyLoad, dependencies
├── build.json         # type definitions (→ MongoDB collections + generated GraphQL/CRUD), see doc.md
├── server.mjs         # API side: registers schema/resolver/indexes via Hook.on(...)
├── root-server.mjs    # optional: hooks into the web server (server/)
├── client.js          # client hooks (public)
├── client-admin.js    # client hooks (admin UI: menu entries, routes, form fields)
├── schema/index.mjs   # GraphQL SDL as template string
├── resolver/index.mjs # export default db => ({Query: {...}, Mutation: {...}})
├── components/, containers/, translations/, util/, constants/
```

- Activation: `buildconfig.json` → `extensions.<name>.active`. Generated manifests land in `gensrc/`.
- Server registration pattern (see `extensions/post/server.mjs`):
  ```js
  Hook.on('resolver', ({db, resolvers}) => deepMergeToFirst(resolvers, resolver(db)))
  Hook.on('schema', ({schemas}) => schemas.push(schema))
  Hook.on('index', ({db}) => { /* create mongodb indexes */ })
  ```
- Prefer declaring data types in `build.json` (generic resolver is generated) over hand-written schema/resolvers.
- Every collection has a type in a `build.json` - also internal ones that an extension manages itself: keep fields that must never be read (hashes) out of the type, block generic writes with `access` (`create` / `update` / `clone` with a capability nobody has) and set `"mcp": false` if the AI tools must not see them (see `extensions/accesstoken/build.json`). `"hideInTypes": true` leaves a type out of the admin types list (needed when it has no generated query, `genSchema: false` without an own schema in the generic shape like Post).
- Use `GenericResolver` (`api/resolver/generic/genericResolver.mjs`) for list/CRUD queries.
- Access control: `Util.checkIfUserIsLoggedIn(context)` / `Util.hasCapability` in resolvers and admin UI.
- Smallest extension to copy from: `extensions/post`.
- Notifications to users: web push through the extension `push` - `Hook.call('pushSend', {db, userIds, notification})` on the server, `_app_.push` in the browser (see doc.md, «Web push»). Don't add another push implementation.

## Logins limited to scopes, personal access tokens

- `api/util/accessScope.mjs`: a login is limited as soon as `context.accessScope` contains a scope with the prefix `lunuc:` (e.g. `lunuc:files`). Logins without such a scope are unchanged — existing OAuth clients (`group:read`, `openid profile`, …) keep their unlimited login, `accessScope` had no function for them.
- A limited login only works for `POST /graphql` (`api/auth.mjs` removes it on other routes, `api/subscription.mjs` on websockets), may only call the root fields of its scopes (`checkScopedOperation` in `graphqlExecute.mjs`, aliases / fragments / several operations are covered) and never gets the capabilities in `SCOPED_DENIED_CAPABILITIES` (`Util.userHasCapability`). The rights of the user apply as usual on top. New scopes: `registerAccessScope('lunuc:x', {description, requires, operations})`.
- Extension `accesstoken`: personal access tokens `lunuc_pat_…` as `Authorization: Bearer …` (hook `requestContext` in `api/auth.mjs`, only for requests without cookie login). Only the sha256 hash is stored (collection `AccessToken`). The types in `build.json` (`AccessToken`, `McpOAuthClient`, `McpOAuthRequest`, `McpOAuthCode`) are visible under Types to look at and delete (deleting a token clears its cache): `tokenHash` / `codeHash` are not part of the types, generic create / update / clone are blocked by `access` with a capability nobody has (`no_generic_write`) - tokens are only issued by this extension (`issueAccessToken`, list `accessTokenList`; renamed so the generated `accessTokens` / `createAccessToken` don't collide), `mcp` false (not for the AI tools). A token ends when revoked, expired, the user is blocked or the password changes (`tokenVersion`). Lookups are cached 60 s per api process (a revoke in another process takes up to 60 s). Capability `access_tokens` (administrator, editor, author). Profile section "Zugriffstokens"; `/admin/profile/cli-login?port=&state=&device=` creates a `lunuc:files` token and posts it to `http://127.0.0.1:<port>/callback` (login of the cli).
- Installation of the cli: `GET /cli.sh` = `static_template/cli.sh` (the server fills in the host - the file is a JavaScript template literal, so the shell code must not contain dollar-brace, backticks or backslashes) and `GET /cli/lunuc.tar.gz` (the folder `cli/` of this installation, tar built in memory, `server/util/cliDownload.mjs`, only with the extension `accesstoken`). `cliInfo {protocol version}` tells the cli whether it fits: change `CLI_PROTOCOL` in `cli/lib/api.mjs` and `extensions/accesstoken/constants.mjs` together when the export / import format changes.
- `cli/` (package `lunuc-cli`, no dependencies, Node 18+): `lunuc login/pull/status/push` on top of these tokens and `exportAllTypeFiles` / `importAllTypeFiles` (see `cli/README.md`). Pull never overwrites locally changed entries and merges `_export-state.json` per entry, so a partial pull can't make an old local file look newer than the server. Push sends only changed entries, dry run first, then pulls the written entries again (new baseline). End-to-end behaviour is tied to the result format of the import (`"<folder>/<slug or folder>: …"` / `" (…)"`, see `classifyResult` in `cli/lib/sync.mjs`) - keep both in sync.
- OAuth for AI apps on the MCP server (`extensions/accesstoken/util/mcpOAuth.mjs`): e.g. Claude custom connector with the url `https://<host>/lunucapi/system/ai/mcp`. 401 of the MCP server carries `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource"`; `/.well-known/oauth-protected-resource[/<mcp path>]`, `/.well-known/oauth-authorization-server` (issuer = origin; `server/server.mjs` proxies `/.well-known/oauth-*` to the api), `POST /oauth/mcp/register` (dynamic registration, public clients only, collection `McpOAuthClient`, TTL), `GET /oauth/mcp/authorize` (PKCE S256 required, keeps the request in `McpOAuthRequest` and opens `/admin/profile/mcp-login?request=`), `POST /oauth/mcp/token` -> `lunuc_pat_` token with only `lunuc:mcp`, `DEFAULT_EXPIRES_IN_DAYS`, no refresh token; a new connection of the same app and user revokes its previous token. Env `LUNUC_MCP_OAUTH_REDIRECT_HOSTS` (e.g. `claude.ai,claude.com`) limits the redirect hosts. Separate from the existing OAuth/OIDC clients of the extension `oauth` (`/oauth/authorize`, `/oauth/token`). Tab `/admin/system/mcp` (`components/McpConnectPanel.js`, capability `access_tokens`, also in the user menu (avatar) and the command palette): button "add to Claude" opens `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=&connectorUrl=` (org owners: `admin-settings/connectors`), plus the `claude mcp add` command and the plain url - all from the current host. Extensions add tabs to `/admin/system` with the hook `SystemTabs` (`{tabs, user}`, push `{key, label, component}`). The tab also lists the connected apps (active tokens with `lunuc:mcp`, `util/mcpConnections.js`) and revokes them. Writes with a token are marked in the history: `meta.via` (`mcp` = token only with `lunuc:mcp`, else `token`) and `meta.token` (name, `accessTokenName` of the login context), shown as "KI" badge in the tab Änderungen.
- CMS pages that let the user choose files use the component `core/media-picker` (media library + computer + drag & drop): include `{"t":"Cms","p":{"slug":"core/media-picker"}}` once, then `window.lunucMediaPicker.open({accept, multi, fromComputer, fields})` / `.query` / `.url` / `.blob` (it loads after the page: wait for the window event `lunucmediapicker`, see its `manual.md`). No own pickers in pages. Used by `system/image_editor`, `system/pdf_edit`.
- Admin header: app flyout (`extensions/cms/components/AppLauncher.js`, hook `HeaderRight`) embeds the cms page `system/apps` with `_props={embedded:true}` (page script: `scope.props.embedded` -> compact layout; favorites per user in key value `AppFavorites`; apps open with `?preview=true`, from the flyout inside the admin `/[admin]/<slug>` unless the app setting `pwa.openStandalone` is set - switch "Im Admin öffnen" in the dialog "Als App installieren"; Cmd/Ctrl/Shift click: on its own in a new tab). Notification bell (`client/components/layout/NotificationBell.js`): core source "Lunuc update available" (run_command, checked at most every 30 min per tab), extensions add sources with hook `NotificationSources` push `{key, useItems}` - `useItems` is a React hook returning `[{key, title, text, count, icon, to}]` (messenger: `extensions/chat/util/chatNotifications.js`).
- Admin UI: command palette Cmd/Ctrl+K (`client/components/layout/CommandPalette.js`: menu, system tabs, content search with `extra_options`; hook `CommandPaletteItems` push `{key, name, hint, to | onClick}`). Empty and loading states: `EmptyState` (`title`, `text`, `action`, `compact`) and `LoadingState` (`label`, `delay` against flicker, `compact`) from `ui/admin` (`StateViews.js`) instead of own texts / spinners. `SimpleTabs` are scrollable by default; a tab panel has no own heading with the name of the tab (the tab is the heading).
- MCP data tools (same in the LLM endpoint `system/llm`): `queryData` finds and lists entries, `readEntity` reads fields of ONE entry precisely (`match` = regex lines with numbers, `from`/`to` = verbatim range, `path` = JSON / template subtree with `$path`, large JSON collapsed with paths), `updateEntity` changes whole fields (`data`) or text inside them (`edits` with old_string copied from readEntity). All with the rights of the user (GenericResolver). The component editor of the LLM endpoint reads the open component with `readEntity` too (default entry; `getComponentPart` no longer exists).
- MCP without login: always `401` with `WWW-Authenticate` (so Claude detects OAuth), except requests from the machine itself and - only with `LLMGlobalData.MCP_PUBLIC` - clients that ask for the public tools explicitly with `?public=1` or the header `x-lunuc-mcp-public: 1`. The playground / LLM endpoint calls MCP in-process and is not affected.
- MCP header `x-lunuc-mcp-client: cli` (sent by the cli, `cli/lib/mcp.mjs`): code fields can't be written over MCP from a cli project folder - edit the files and `lunuc push`.
- Requests with a token count as anonymous for the JSON body limit (`LUNUC_ANONYMOUS_JSON_MAX_MB`, default 30 MB) — enough for normal ZIP imports.

## Rights for code and content (roles)

The same rules apply to every way of writing: admin UI, MCP / AI, cli / ZIP import, clone.
- CmsPage: `manage_cms_content` (author) = content incl. `template`; `manage_cms_template` (editor) = additionally `script`, `style`, `resources` (free, no check of `${}`); `manage_cms_server_code` (developer) = additionally `serverScript`, `dataResolver`. Administrators have everything.
- Central check: `createEntity` / `updateEntity` / `cloneEntity` in `api/resolver/generic/genericResolver.mjs` call the hook `typeCheckWriteAccess` (`WRITE_ACCESS_HOOK`, `api/util/writeAccess.mjs`) unless `skipCheck`. The CmsPage rules are registered in `extensions/cms/util/serverCodeAccess.mjs` (`registerCmsPageWriteCheck`, compares with the DB, default values count as empty). Types with code that runs on the server declare it in `build.json`: `"access": {"create": {...}, "update": {...}, "clone": {"capability": "run_script"}}` (Api, Hook, CronJob).
- SSR: pages with `ssr` are rendered in Node (`renderReact`), so without `manage_cms_server_code` nobody may turn `ssr` on or change `template` / `script` / `style` of an `ssr` page (turning it off is allowed).
- Mails: `sendMail` from the browser goes through `api/util/mailGuard.mjs` (unless `admin_options`): Origin / Referer of the own site, no template of another site, `from` only on the own domain (or the domain of MailSettings.from), `fromName` cleaned. Mail templates can be rendered in an isolated headless Chrome instead of Node (`extensions/cms/util/isolatedRender.mjs`, entry `client/isolatedRender.js`, no network but the own `/graphql`): env `LUNUC_ISOLATED_MAIL_RENDER` = `shadow` (default, renders both, logs differences, sends the Node result) / `on` (only Chrome, no fallback to Node: a failed rendering means no mail) / `off` (Node only). The mail header `X-Lunuc-Renderer` (`chrome` / `node`) shows which one was used; a failed rendering is logged (`OnMailError`, `meta.renderError`) and `sendMail` returns `{error, renderError: true}` (newsletter: no bounce).
- Hostrules of a user: only through `api/util/hostruleAccess.mjs` (`accessibleHostrules`, `hasHostruleAccess`, `listAccessibleHostrules`, `parseHostruleKeys`) - never read `user.hostrule` yourself. Administrators (`manage_other_users`) have every hostrule, everybody else needs `manage_cms_pages` (or the capability passed) and gets exactly the domains of `user.hostrule` (comma separated, exact match, no parent domain, no `general`) and only the fields of `HOSTRULE_USER_KEYS`; `HOSTRULE_EDITABLE_KEYS` = what they may change. Look up a single rule with `findHostruleExact`, not `getBestMatchingHostRule` (falls back to the parent domain).
- Writing hostrule fields: only `saveHostrule` of `api/util/hostruleEdit.mjs` (rights, validation of every field - redirects, regex redirects that would throw on every request, sitemap, llms, robots, link preview, staging -, only changed fields, atomic write in one queue, `null` removes a value). Every way uses it: `system/hostrules` (serverScript), the export / import as files and `restoreHostrule`. After a write it calls the hook `hostruleUpdated` `{db, context, hostruleKey, keys, before, batchId}`; the extension `history` stores the values before as History entry `type: 'Hostrule'`, `data._id` = domain (`hostruleHistory`, `restoreHostrule`, tab "Verlauf" of `system/hostrules`). Other files of a hostrule (favicon, manifest, certificates, subdomains) are written with `writeHostruleFile` and are not in the history.
- AI tools (MCP `system/ai/mcp`, LLM endpoint `system/llm`): every tool has a level - 0 public (no lunuc data), 1 content (`manage_cms_content`), 2 technical (`manage_cms_template`), 3 admin (`run_command`), see `TOOL_CAPABILITIES` in the MCP script (advertised as `annotations.requiredCapability`). The tools stay behind the router (core / ext); write tools still go through the checks above.

## Versions of the data (staging)

- Types with `collectionClonable: true` (CmsPage, Media, MediaGroup, GenericData, GenericDataDefinition, CronJob, Api, Hook, ...) and `KeyValueGlobal` (`VERSIONED_CORE_COLLECTIONS`) have versions: collection `<Type>_<version>` holds only what was changed (`_v: {hash}`), created (`_v: {hash: null}`) or deleted (tombstone `_v.deleted`) in the version, everything else comes read-only from live. `api/util/versionOverlay.mjs` wraps every method of the mongodb `Collection` once: without a version nothing changes, with a version reads are merged (`$unionWith`) and writes go to the version (copy on write). Code never builds version collection names itself - always use the type name.
- Version of a request (`api/util/requestVersion.mjs`, AsyncLocalStorage): header `x-lunuc-version`, cookie `lunucVersion` or graphql variable `_version`, otherwise hostrule `version` (e.g. staging host via `subDomains`), otherwise live. A version is only shown to logins with the capability `view_staging` (all roles but subscriber) - everybody else sees live. Hosts with a `version` require a login and are `noindex` (`server/server.mjs`, `isPrivateVersionHost` in `util/hostrules.mjs`), unless the hostrule has `versionPublic: true` (preview without login). Hostrule `stagingPublic: true` (host shows live): its `stagingVersion` (default `staging`) can be opened by everybody with `?lunucVersion=<version>`, also without login (`publicLinkVersion` in `util/hostrules.mjs`) - use a name that is hard to guess. `runLive` / `runWithVersion` switch inside a request. Hostrule `protectLive: true`: users without `publish_staging` can't write versioned data on live (`stagingVersion` = where they work instead). Limited logins (`lunuc:` scopes: MCP / cli tokens) never get `publish_staging` (`SCOPED_DENIED_CAPABILITIES`), so on a protected host they always work in the version and never apply or discard it.
- Hosts with a `slugContext` (customer domains): the page is looked up as `<slugContext>/<slug>` first; the bare slug only with `slugFallback` (`default`, `exceptions`) - and always for the shared pages of lunuc `system/*` and `core/*` (`SHARED_PAGE_PATTERNS` in `extensions/cms/util/cmsPage.mjs`; off with `slugFallback.sharedPages: false`), so apps (`/[admin]/system/...`) and core components work on every domain.
- Hostrules of a request: `general.json` merged with the own rule of the host (own rule wins) - the same in the web server (`getMergedHostrule`) and the api (`hostruleOf` in `requestVersion.mjs`). So `version`, `versionPublic`, `stagingPublic` and `protectLive` never belong in `general.json` in production (they would apply to every host) - set them in the rule of the host (admin `system/hostrules`, tab Staging).
- Version names (`isAllowedVersion`): only the versions of the hostrules (`version`, `stagingVersion`), `staging` and versions that already have changes; a new name only for users with `publish_staging`, otherwise the choice is ignored (live). Never a name that another collection `<Type>_<name>` without the marker `_v` uses (e.g. the full copies of "manage versions"); `undefined` / `null` are never valid. Queries in a version push the leading `$match` before the `$unionWith` (indexes of live) and run with `allowDiskUse`.
- The SSR page cache of the web server (bots, `noJsRendering`) and its error cache are never used for requests with a login or the cookie `lunucVersion` (`personalized` in `server/server.mjs`).
- Compare / apply / discard: `api/util/dataVersion.mjs` (graphql `dataVersions`, `compareDataVersion`, `applyDataVersion`, `resetDataVersion`), admin page `/admin/staging`, hooks `dataVersionEntries`, `dataVersionApplied` (history records it), `dataVersionReset`. Client: `client/util/dataVersion.mjs` (badge, cookie, `?lunucVersion=`).
- Diff and conflicts: `dataVersionEntryDiff(version, entry)` returns the fields of ONE entry that differ between live and the version (read only for this entry, loaded when the row is opened in `/admin/staging`; fields with `hash` in the type are left out; line diff in the client: `client/util/lineDiff.mjs`). `resolveDataVersionConflict(version, entry, fromLive)` (`publish_staging`) resolves a conflict: the fields in `fromLive` get the live value, the rest keeps the version, and the base (`_v.hash`) becomes the current live document - only the version is written, the entry is then changed / new / deleted and can be applied (`versionOverlay.mjs` `versionEntry`, `resolveVersionConflict`). When an entry is first copied into a version, `ensureInVersion` also stores the live document as `_v.base` (left out of every other read with `BASE_EXCLUDED`, the overlay aggregate unsets `_v`; `resolveVersionConflict` / merge set the new base to live). `mergeDataVersionEntry(version, entry, dryRun, resolveRemaining, fromLive)` (`mergeVersionEntry`, pure merge in `api/util/versionMerge.mjs`) merges a conflict three way: fields changed only live are taken, fields changed on both sides are merged (JSON - also one line JSON text like `template` / `dataResolver` - key by key, otherwise line by line), what can't be merged is a conflict per field. dryRun = preview (admin access), writing needs `publish_staging`. Entries copied before the base existed can only be resolved by hand. The admin diff formats JSON text before the line diff.
- Rules for extensions: with a version (`getCurrentVersion()`) nothing may have an effect outside the data of the version (files, search index, websocket, registered hooks / cronjobs, external services) - skip it and do it in the hooks `dataVersionApplied` / `dataVersionReset` (they run live, with `applied: [{collection, _id, action, before, after}]` / `removed: [{collection, _id, created, doc}]`). Module caches / in-flight maps keyed per version (`versionKey(key)`, `util/cache.mjs` has a namespace per version). Background work that is not part of the request (timers, queues, startup) in `runRequestContext({}, fn)` = live. Worker threads get `versionContext` (`setDefaultVersionContext`). Websocket triggers of versioned data (`subscribe<Type>` of a versioned type and `addVersionedTrigger(name)`, `api/subscription.mjs`): an event published in a version only reaches the websockets of that version (version of a websocket like a request: variable `_version`, cookie, host), live events only live ones; other triggers reach everybody. Writes that only make sense on live (e.g. an upload creating a Media): `assertLiveWritable(collection)`.
- In a version: user Hooks / Api / CronJobs run with the data of the version ("run now"). Hooks changed, created or deleted in a version are registered for that version (`extensions/hook/server.mjs`, key `<id>@<version>`): requests in the version run them instead of the live hook, live runs only its own (effects outside the data, e.g. mails, still happen). Frontend hooks and CronJob schedules are only registered after apply. The search shows live. Websocket subscribers of a version only get the events of their version (not live changes of entries the version didn't change). A media file can't be replaced (new upload = new Media); files of media that only exist in a version are kept by the orphan cleanup (`versionEntryIds`). KeyValueGlobal `asFile` uses `KeyValueGlobal_<key>.<version>.txt` until apply.
- MCP (`system/ai/mcp`): tool `stagingStatus` (current version and its open changes); agents work in the version of the token / host and a user with `publish_staging` applies it (`/admin/staging`).
- Not supported in a version (throws): `$out`/`$merge`, `$text` and other first stages, `drop`/`rename`, `watch`, ordered/unordered bulk builders.

## Hooks

`Hook.on('Name', fn)` / `Hook.call(...)` from `util/hook.cjs` (async variant `util/hookAsync.mjs`).
`Hook.on('Name.key', fn)` registers only once per key. Full list of client and server hooks in `doc.md`
(e.g. `Routes`, `MenuMenu`, `TypeCreateEdit`, `appready`, `typeUpdated_<Type>`, `typeBeforeCreate`).

## dbscripts/ (DB content as files)

The database is the source of truth; `dbscripts/` is a two-way file mirror so content can be edited with normal tools.
Gitignored — each host has its own copy (synced locally via rsync from `/opt/lunuc/dbscripts/`).

| Folder | Type | One folder per entry, containing |
|---|---|---|
| `cmspages/<slug>/` | CmsPage | `page.json` (all attributes, required), `template.json` (JsonDom), `style.css`, `script.js` (client), `serverScript.js`, `dataResolver.json`, `resources.json`, `manual.md` |
| `cronjobs/<name>/` | CronJob | `script.js` / `script.py` + `meta.json` |
| `hooks/<name>/` | Hook | `script.js` + `meta.json` |
| `apis/<slug>/` | Api | `script.js` / `script.py` + `meta.json` |
| `impex/` | — | declarative data imports, see below |

Sync is done by CronJobs (all run with the rights of their creator → create them as admin):
- **`System: export all dbscripts`** — DB → files (impl. `extensions/cms/util/cmsPageFilesServer.mjs`, `api/util/typeScriptFiles.mjs`). Writes `.export-state.json` (field hashes) per folder as baseline. Folder `README.md`s in `cmspages/`, `cronjobs/`, `hooks/`, `apis/` are regenerated by the export.
- **`System: import all dbscripts`** — files → DB, three-way merge per field (file / DB / `.export-state.json`): changed only in file → imported; only in admin → kept; both → conflict, nothing written (`FORCE` = file wins). Supports `DRY_RUN`. New entries are created: CmsPage folders with `page.json` without `_id`, CronJob/Hook/Api/GenericDataDefinition/BotCommand folders whose `meta.json` has no `_id` (generated and written back) or an `_id` that is neither in the DB nor in `.export-state.json` (`CREATE_NEW_ENTRIES`). Entries deleted in the admin are not recreated. A folder without usable `_id` whose entry already exists (same `importKey` of the type in `build.json`: Api `slug`, Hook `hook`+`name`, GenericDataDefinition `name`, BotCommand `bot`+`name`, CronJob its unique `key`) updates that entry and gets its `_id` written back instead of creating a duplicate; the ZIP import matches the same way. `"_delete": true` in `meta.json` / `page.json` deletes the entry (matched by `_id`, else by import key / slug) if it is unchanged in the admin since the baseline (otherwise conflict; `FORCE` / `force` deletes anyway; without baseline only with force), then the folder and its baseline entry are removed (impl. `api/util/importDelete.mjs`; same in the ZIP import and `lunuc push`, which then removes the local folder). Deleting a page in a version is not supported.

**Export / import as ZIP (Admin > System > Export / Import)** — same layout as `dbscripts/` (`cmspages/`, `cronjobs/`, `hooks/`, `apis/`, `genericdatadefinitions/`, `botcommands/` with the bot extension) plus `hostrules/` (`api/util/hostruleFiles.mjs`: `hostrules/<domain>/meta.json` with `_id` = domain and only `HOSTRULE_FILE_KEYS`, for the domains of `accessibleHostrules`, capability `manage_cms_pages`; written through `saveHostrule`, one history `batchId` per import, no create / delete), but only entries the current user may read; import writes with the user's own rights (dry-run preview first). Needs capability `export_import_data` (administrator, editor, author) plus the capability of each type handler (`run_script` for code types, `cms_page_files` for pages), so authors only get pages. Page fields that run on the server (`serverScript`, `dataResolver`) are only imported with `manage_cms_server_code`; otherwise they are left unchanged and reported. Impl. `exportAllTypeFiles` / `importAllTypeFiles` in `api/util/typeFiles.mjs`; new types join via `registerTypeFiles`.
Conflict check: every type folder of a ZIP export (and the page ZIP of the page editor) contains `_export-state.json` (field hashes at export time, `ZIP_EXPORT_STATE_FILE` in `api/util/exportState.mjs`; visible name because `zipToFiles` drops dot files, and different from `.export-state.json` so unzipping into `dbscripts/` does not replace the cronjob baseline). The import compares three way like the import cronjob: fields changed in the ZIP and in the admin since the export are reported as conflicts and not written; `force` (checkbox in the preview, GraphQL argument) lets the ZIP win. Entries without baseline (new entries, ZIPs without the file) are imported as before (file wins, warning in `warnings`). The state comes from the uploader, so it is a safety net against lost updates, not an access control — rights are checked as before.

**Deploying dbscript changes as an agent (no SSH)** — the agent's shell has no network access and no SSH keys, so `rsync` + the import CronJob is not possible. Instead, in the browser of the Claude desktop app with an admin session on the target host:
1. Zip only the folders that were changed (e.g. `cronjobs/<name>/`, `cmspages/<slug>/`; a common root `dbscripts/` is stripped), base64-encode it.
2. From the admin page, `fetch('/graphql', …)` with `mutation{importAllTypeFiles(data:"<base64>", dryRun:true){created updated unchanged skipped names errors}}` (pass data as a GraphQL variable) — the session's own login and rights apply (body limit 200 MB when logged in).
3. Show the dry-run result to the user, then run again with `dryRun:false`.
Caveat: `importAllTypeFiles` only checks for conflicts if the ZIP has an `_export-state.json` per type folder (from a ZIP export); files from `dbscripts/` have none (their baseline is `.export-state.json`, which is not sent), so the file always wins and admin edits made since the files were last exported are overwritten — send only the folders you changed and check the dry run. After the deploy, a `System: export all dbscripts` on the host refreshes the baseline (otherwise a later rsync import may report conflicts).

Rules when editing these files:
- Edit only the content files; never edit `.export-state.json`. Don't rename folders — entries are matched by `_id` (`meta.json`) or by the slug in `page.json`, not by folder name.
- A missing file leaves the field unchanged, an empty file clears it. `null` attributes are not set (use `""` to clear text).
- Ids/dates in JSON as `{"$oid": "..."}` / `{"$date": "..."}`. `_id`, `modifiedAt`, `createdBy` in `page.json` are informational.
- New CmsPage: new folder with `page.json` without `_id` → created on import, `_id` written back. New CronJobs/Hooks/Apis are **not** created from files (create them in the admin).
- Secrets (e.g. Api basic-auth passwords) are not exported — don't add them to files.
- Scripts in these entries run inside lunuc (`this.db`, `this.context`, `this.log`, `requireAsync('@api/…' | '@ext/…')`), not as standalone Node.
- CmsPage `script.js` runs after a prefix that already declares `serverMethod, on, setLocal, getLocal, refresh, getComponent, addMetaTag, setStyle, fetchMore, history, clientQuery, setKeyValue, getKeyValue, updateResolvedData, scope, parent, root, Util, DomUtil, _t, forceUpdate, __this` (`JsonDom.js`) — never declare these names at the top level of a page script (e.g. use `rootEl`, not `root`). A `serverScript.js` must not declare `result` at the top level. After writing or changing a page, run `npm run check:cmsscripts -- <slug>`: it compiles the scripts with lunuc's prefixes (a plain `node --check` / `new Function` misses these clashes).
- `template.json`: a JSON string that is exactly one expression with `=` after the brace keeps the type of the value (object, array, number, boolean; undefined -> null): `"${= data.items}"`, in a `$for` with `s:"row"`: `"$.row{= row.sel}"`. Use it for props, event payloads and dataResolver values. Old code may contain `"###${…}###"` (loops: `"item###$.item{…}###item"`), which still works; when changing such a value replace it with `${= …}` - request values then need `Number(…)`, because `###` turned the text `"2"` into the number `2`. Plain `${...}` always gives text (`[object Object]` for objects); an object as `c` is rendered as child elements, so to show json as text use `${_e(JSON.stringify(x))}`.
- Admin theme in CmsPages (`client/util/themeMode.mjs`): only in the admin context (admin UI mounted, or iframe of it) `html[data-lunuc-admin]` gets `data-theme="dark|light"` and the variables `--lunuc-bg|surface|subtle|border|border-strong|text|text-muted|primary|primary-contrast|primary-soft|primary-hover|secondary|success|warning|error|info(-soft)|font|radius` (`themeCssVars` in `client/components/ui/impl/material/themes.js`). Pages must work standalone → always with fallback: `var(--lunuc-surface, #fff)`. Examples: `system/notes`, `system/llm` (maps its own `--llm-*` variables under `html[data-lunuc-admin]`).

### dbscripts/impex/ — declarative data import

Inspired by SAP Commerce ImpEx. Impl. `api/util/impex.mjs`, runner CronJob `System: run impex` (source `impex/_setup/run-impex.cronjob.js`).

| Folder | Content |
|---|---|
| `pending/` | files to import, processed alphabetically → prefix `YYYY-MM-DD_NN_` |
| `done/` | successfully imported files + `.log` |
| `scripts/` | files referenced via `$file` (e.g. hook/api scripts) |
| `files/` | optional binaries for `$uploadFile` (Media) |
| `_setup/` | runner cronjob + `transform` helpers |
| `prod/` | complete files for another system (copy into its `pending/`) |

Workflow: file into `pending/` → run with `DRY_RUN = true` → check `pending/<file>.dryrun.log` → run with `DRY_RUN = false`.
On errors the file stays in `pending/` with a `.log`; fix and rerun (`INSERT_UPDATE` is idempotent).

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

Operation properties:
- `mode`: `INSERT` (error if exists) · `UPDATE` (error if missing) · `INSERT_UPDATE` (default) · `REMOVE` (needs `"allowRemove": true`)
- `type`: collection/type, must be in the cronjob's `ALLOWED_TYPES`. `definition`: GenericData only, name of the `GenericDataDefinition`.
- `key`: fields identifying an existing entry (`GenericDataDefinition` defaults to `name`).
- `replace`: object fields replaced completely; other objects are deep-merged.
- `defaults`: merged into every item. `stringify`: fields stored as JSON string (e.g. `KeyValueGlobal.value`).
- `mergeArray`: `{"value": "name"}` merges into the existing array by `name` (replace/append); `{"name": "x", "$remove": true}` removes.
- `multi` (UPDATE only): update every entry matching `key`; `"key": []` = all entries of type/definition. Without it, multiple matches are an error.
- `transform` (UPDATE only): `{"$file": "../_setup/x.js"}` or inline JS function body, called per entry with `input = {doc, data, values, item}`, returns fields to write or `null` to skip (example `_setup/jb-content-to-elements.js`).
- GenericData shorthand: item without `data` property *is* the data; keys are relative to `data` (`"slug"` = `"data.slug"`).

Special values:
- `{"$ref": {"slug": "x"}}` → `_id` string of the entry with that key (same type/definition); `{"$ref": {"type": "GenericData", "definition": "Other", "slug": "x"}}` for other types; `{"$ref": [{…}, {…}]}` → array; add `"as": "objectId"` for native ObjectId refs. Also resolves entries created earlier in the same file (even in dry run).
- `{"$file": "scripts/hook.js"}` → text of a file (relative to the impex file) · `{"$json": {…}}` → stored as JSON string · `{"$oid"}`, `{"$date"}` → Mongo extended JSON.
- Media: item with `"$uploadFile": "../files/x.jpg"` or `"$uploadBase64": "<base64>"` → file written to the upload folder under the entry's `_id` (skipped if same size exists). Use `"key": ["_id"]` + `"_id": {"$oid": "…"}` to keep source-system ids so references stay valid; `size` is filled from the file.

Writes go through `GenericResolver` (access rights of the cronjob creator, hooks, cache invalidation). Running an impex (also dry run) needs the capability `admin_options` (checked in `runImpex` / `runImpexFile`).
Owner of new entries: user chosen on the page `system/impex`, else `"createdBy": "<username or id>"` on the top level of the file, else the running user. New entries get that user's `createdBy` (+ its `ownerGroup` if the item sets none); existing entries keep their owner. Needs `manage_other_users`.

## Commands

```bash
npm install
npm run start:dev     # api:dev (nodemon, port 3001) + client:dev (webpack serve)
npm run api:dev       # API only
npm run client:dev    # client only
npm run build         # production client build
npm test              # starts temporary mongod on :27018, runs jest, cleans up
npm run lint          # eslint
```

Requires `MONGO_URL` (e.g. `mongodb://localhost:27017/lunuc`).

## Conventions

- **ES modules**: server-side files `.mjs`; `.cjs` only where CommonJS is required (`util/hook.cjs`, `api/index.cjs`). Client files `.js`.
- **Style (eslint)**: single quotes, **no semicolons**, unix line endings, 4-space indent.
- **Language**: code, comments, identifiers and commit messages in English. UI strings via translations (`registerTrs`, `translations/`), languages de/en/fr/it, default `de`.
- Client import aliases: `util/…`, `client/…`, `gen/…` (→ `gensrc/`), defined in `babel.config.json`. In production builds `react`/`react-dom` are aliased to `preact/compat` (`webpack.config.js`).
- Globals: `_app_` (app state, user, config, language) exists on client and in API/SSR — don't introduce new globals.
- Keep changes minimal and local; don't refactor unrelated code.

## Browser support (IE11 must keep working)

The public site must keep running on old browsers, **including Internet Explorer 11**. Keep `main.bundle.js` and all lazy chunks ES5:
- `webpack.config.js`: `target: ['web', 'es5']` — never switch to `es2017`/`es6` (the webpack runtime would start with `(()=>{` → IE11 "Syntax error").
- `babel.config.json` → `env.client_build`: browser targets must contain `"ie 11"` explicitly (`">0.25%"` alone no longer includes IE11 with current browser data).
- `@babel/plugin-transform-runtime` with `"regenerator": true` — with `false` the code needs a global `regeneratorRuntime` and breaks in ES5 mode.
- Prefer plain promises over `async/await` in code that lands in the main bundle (avoids the regenerator runtime, ~7 KB).
- Modern APIs (`Object.assign`, `Promise`, `Map`, `fetch`, …) are polyfilled at runtime (`BASE_POLYFILL` in `index.html`, `/polyfill/more.js` in `client/index.js`); don't rely on APIs without a polyfill or feature check.
- Don't remove IE fallbacks as "dead code", e.g. the `location.origin` fallback in `client/index.js` (IE11 has no `location.origin`; without it the page redirects to `/undefined/<lang>` and `RouteHistory` crashes). Check guards like `typeof window.CustomEvent === 'function'` and `navigator.serviceWorker` too.
- Very old browsers (e.g. Safari 5.1 on Windows, served over http) lack even more than IE11: `window.performance`, `requestAnimationFrame`, `MutationObserver`, the `Event`/`CustomEvent` constructors. Guard them (see `now()` in `client/middleware/graphql.js`, `nextFrame` in `extensions/cms/util/urlUtil.js`). An unguarded `performance.now()` in the graphql client made every request fail → redirect to the 404 page.
- CMS scripts in the database are converted at runtime for old browsers (`legacyjs.js`, `DomUtil.toES5`), not by the build. buble can't convert `async/await`: `transpileAsync` in `legacyjs.js` rewrites it into promise chains first (parser `static/legacyjs-acorn.js`, result cached in localStorage). Not supported there: `await` in switch cases, labeled blocks, `for await`, loop conditions with `&&`/`||`/`?:` — avoid these in CMS scripts that must run on old browsers.
- Check after building: every `build/*.bundle.js` must parse as ES5 (e.g. `acorn` with `ecmaVersion: 5`); `serviceworker.js` is not loaded by IE11 and is exempt.

## Do not touch / ignore

- `gensrc/`, `extensions/*/gensrc/` — generated, regenerate via build.
- `dbscripts/**/.export-state.json` — sync baseline, written only by the export.
- `node_modules/`, `build/`, `build_api/`, `backups/`, `projectFilesBackup/`, `uploads/`, `static_private/`, `local_tmp/`, `mongodb_tmp/`, `_neu/`, `neuer ordner/`, `Claude outputs/`.
- `server/*.key`, `*.pem`, `*.crt` — certificates, never read out or modify.
- `index.min.html` — minified build output.

## Gotchas

- Server config is merged from `buildconfig.json` and `/etc/lunuc/buildconfig.json`; behaviour can differ per host (see `hostrules/`, `util/hostrules.mjs`).
- After adding an extension or changing `build.json`, gensrc must be regenerated (webpack build / dev server) before the API sees new types.
- Resolvers receive `db` (native MongoDB driver) — use `ObjectId` from `mongodb` for ids.
- API also renders React server-side (SSR) — avoid browser-only APIs at module top level.
- Editing a file in `dbscripts/` changes nothing until the import cronjob runs on that host.
