# AGENTS.md

Guidance for AI coding agents (Claude, Codex, Cursor, …) working in this repository.
Loaded into every agent session, so it only holds what every task needs. Details are in `docs/`.

## What this is

**lunuc** is a full-stack framework/CMS for progressive web apps:
Node.js + Express, GraphQL API, MongoDB, React/Preact client (MUI in admin), Webpack, Jest.
Most features live in **extensions** that plug into core via a **hook system**.
Much of the site-specific logic (CMS pages, cronjobs, hooks, APIs) lives **in the database**, not in this repository.

## Read before you change

| Task | Read first |
|---|---|
| Types, fields, `build.json` | `docs/types.md` |
| Hooks: which exist, arguments | `docs/hooks.md` |
| Rights, capabilities, tokens, scopes, MCP server, cli | `docs/access.md` |
| Anything that writes data, caches or has side effects on versioned types (CmsPage, Media, GenericData, CronJob, Api, Hook, …) | `docs/staging.md` |
| Hostrules, robots.txt, bots | `docs/hostrules.md` |
| Files in `dbscripts/`, export / import, impex | `docs/import-export.md` |
| Writing or changing a CMS page | `docs/cms.md` + `docs/ai/components-specification.md` |
| … its `reduce` block / serverScript / dates, urls, libraries / generic types / Remotion video | `docs/ai/reduce-reference.md` / `serverscript-reference.md` / `util-reference.md` / `types-reference.md` / `remotion-reference.md` |
| Admin UI (tabs, command palette, notifications, file picker) | `docs/admin-ui.md` |
| Client code for the public site | `docs/browser-support.md` |
| Push notifications | `docs/web-push.md` |
| Environment variables, `buildconfig.json` | `docs/config.md` |

`docs/ai/` is also the reference for the AI chat (`system/llm`) and the MCP server: `docs/cms.md` says what doesn't apply when you edit files. **Keep the headings there**, they are addressed by name. `component-changes.md` is only for the chat.

One source per topic: change the doc together with the code, link instead of repeating.

## Performance first

Performance is very important. **Every change must be performance-optimized** - also small ones, and also when nobody asked for it. If a faster way exists at reasonable cost, use it.
- **Server / API:** no queries in loops (batch with `$in`, aggregate once), indexes for new query fields, `projection` instead of whole documents, cache what is read often (`Cache`, key value cache) and invalidate it precisely. Nothing expensive per request that can be computed once.
- **Client:** lazy-load what is not needed at once (`lazy` / `Async`, `webpackChunkName`), no new dependencies for small things, load data only when it is shown (no queries on pages/tabs that are not open), memoize, avoid re-renders of big trees, debounce input-driven requests.
- **Pages / SSR:** keep the first render small, images in the right size (`getImageSrc` variants), no blocking scripts.
- When a change costs performance (an extra request, a bigger bundle, a heavier query), say so and why it is needed.

## Rules that are easy to break

- **Rights are checked on the server**, in `GenericResolver` or with `Util.checkIfUserHasCapability`. `skipCheck: true` turns off all checks: never with unchecked values of a client.
- **Hostrules:** rights only through `hostruleAccess.mjs`, writes only through `saveHostrule`. They have no staging: changes are live at once.
- **Staging:** never build version collection names, always use the type name. In a version nothing may have an effect outside its data (files, search index, external services).
- **Browser storage:** local and session storage cache data. Sensitive data must never end up there.
- **IE11 must keep working** on the public site: bundles stay ES5, fallbacks and guards are no dead code.

## Repository map

| Path | Purpose |
|------|---------|
| `api/` | GraphQL API server. Entry `api/index.mjs` / `index.cjs` → `server.mjs`. Core `schema/` + `resolver/` (User, KeyValue, System, …). `resolver/generic/` = generic CRUD for types. |
| `server/` | Web/SSR server that serves the client (`server/index.mjs`). |
| `client/` | React client: `components/`, `containers/`, `middleware/`, `util/`. |
| `extensions/<name>/` | Feature modules (cms, media, post, shop, mailclient, bot, …). |
| `util/` | Shared helpers for api, server and client (`hook.cjs`, `i18n.mjs`, `config.mjs`, `deepMerge.mjs`, …). |
| `cli/` | The `lunuc` cli (own package without dependencies). |
| `docs/` | Documentation, see above. |
| `test/` | Jest tests `unit/`, `api/`; browser tests for pages `cmspages/`. |
| `shell/` | Install/start scripts for Ubuntu/systemd deployments. |
| `buildconfig.json` | Active extensions, options, UI icons. Servers use `/etc/lunuc/buildconfig.json` instead. |
| `gensrc/`, `extensions/*/gensrc/` | **Generated** by `webpack.gensrc.js`. |
| `dbscripts/` | **Not part of the core:** temporary, gitignored export of the db content of one host (pages, CronJobs, Hooks, Apis, …). May be missing or outdated, never reference it from code. The database is the source of truth: editing a file changes nothing until it is imported. |

## Extensions

Not every file is required. Smallest example: `extensions/post`.

```
extensions/<name>/
├── extension.json     # name, description, lazyLoad, dependencies
├── build.json         # types → MongoDB collections + generated GraphQL/CRUD
├── server.mjs         # API side
├── root-server.mjs    # hooks into the web server (server/)
├── client.js          # client hooks (public)
├── client-admin.js    # client hooks (admin UI: menu entries, routes, form fields)
├── schema/index.mjs   # GraphQL SDL as template string
├── resolver/index.mjs # export default db => ({Query: {...}, Mutation: {...}})
├── components/, containers/, translations/, util/, constants/
```

```js
// server.mjs
Hook.on('resolver', ({db, resolvers}) => deepMergeToFirst(resolvers, resolver(db)))
Hook.on('schema', ({schemas}) => schemas.push(schema))
Hook.on('index', ({db}) => { /* create mongodb indexes */ })
```

- **If the extension has its own `AGENTS.md`, read it first** (e.g. `extensions/mailserver`). Only add one where the code hides rules that are easy to break, and keep it short.
- Activate it in `buildconfig.json` → `extensions.<name>.active`.
- Prefer types in `build.json` over hand-written schema/resolvers, and `GenericResolver` for lists and CRUD.

## Commands

```bash
npm install
npm run start:dev     # api:dev (nodemon, port 3001) + client:dev (webpack serve)
npm run api:dev       # API only
npm run client:dev    # client only
npm run build         # production client build
npm test              # starts temporary mongod on :27018, runs jest, cleans up
npm run lint          # eslint, only .js files (not .mjs)
npm run ncu               # newer versions of the npm packages (-- -u writes them to package.json)
npm run check:cmsscripts -- <slug>   # compiles the scripts of pages in dbscripts/
```

Requires `MONGO_URL` (e.g. `mongodb://localhost:27017/lunuc`).

## Conventions

- **ES modules**: server-side files `.mjs`; `.cjs` only where CommonJS is required (`util/hook.cjs`, `api/index.cjs`). Client files `.js`.
- **Style**: single quotes, **no semicolons**, unix line endings, 4-space indent.
- **Language**: code, comments, identifiers and commit messages in English. UI strings via translations (`registerTrs`, `translations/`), languages de/en/fr/it, default `de`.
- Client import aliases: `util/…`, `client/…`, `ui/…` (→ `gensrc/ui/`), `gen/…` (→ `gensrc/`), defined in `babel.config.json`. In production builds `react`/`react-dom` are aliased to `preact/compat`.
- Globals: `_app_` (app state, user, config, language) exists on client and in API/SSR. Don't introduce new globals.
- Keep changes minimal and local; don't refactor unrelated code.

## Do not touch / ignore

- Generated: `gensrc/`, `extensions/*/gensrc/`, `build/`, `build_api/`, `index.min.html`.
- Written from the database (type StaticFile), changes are overwritten: `static/`, `static_private/`, `static_template/`.
- `dbscripts/**/.export-state.json`: written only by export and import.
- `node_modules/`, `backups/`, `projectFilesBackup/`, `uploads/`, `local_tmp/`, `mongodb_tmp/`, `_neu/`, `neuer ordner/`, `Claude outputs/`.
- `server/*.key`, `*.pem`, `*.crt`: certificates, never read out or modify.

## Gotchas

- After adding an extension or changing `build.json`, gensrc must be regenerated (webpack build / dev server) before the API sees it.
- Behaviour can differ per host (`hostrules/`, `util/hostrules.mjs`) and per server (`/etc/lunuc/buildconfig.json`).
- Resolvers receive `db` (native MongoDB driver): use `ObjectId` from `mongodb` for ids.
- The API also renders React (SSR): no browser-only APIs at module top level.
