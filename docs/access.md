# Rights, tokens, MCP access

The same rules apply to every way of writing: admin, GraphQL, MCP / AI, cli / ZIP import, JSON / CSV import, clone.

## Basics

- `Util.checkIfUserIsLoggedIn(context)`, `Util.checkIfUserHasCapability(db, context, capability)` (throw), `Util.userHasCapability(…)` (boolean). In the client `Util.hasCapability(user, capability)`: only for the display, never as the protection.
- Core capabilities: `util/capabilities.mjs`. Extensions add theirs with the hooks `userCapabilities` and `createUserRoles`. A capability removed from the code has to be added to `OBSOLETE_CAPABILITIES` (`api/data/initialData.mjs`), otherwise it stays in the roles of existing installations.
- `role`, `group`, `junior` and `domain` of the `context` come from the user, not from the login token (`validateContextUser`, `api/util/userSession.mjs`): a change applies to existing logins with the next request. Other api processes and nodes keep a cached user for up to a day. Code that decodes a token itself has to call `validateContextUser` before it trusts these fields.
- `GenericResolver` checks login, ownership (`createdBy`, `ownerGroup`) and the `access` of the type. `{skipCheck: true}` turns **all** of this off: only for server code that did its own check, never with unchecked values of a client.

| Role | In short |
|---|---|
| subscriber | sees the app |
| contributor | + sees staging, changes content of pages |
| author | + admin, pages, files export / import, access tokens |
| editor | + template code of pages (`script`, `style`, `resources`) |
| developer | + server code of pages (`serverScript`, `dataResolver`) |
| administrator | everything |

Everybody but administrators (`manage_other_users`) only changes own entries and those of the own groups. Exact capabilities: `api/data/initialData.mjs` and the hook `createUserRoles`.

Rights through a group (`ownerGroup`) are for people who work on the content: they need `manage_same_group`, `access_admin_page` or `view_cms_editor`. A site can put everybody who signs up into the group that owns its entries (hook `beforeSignUp`), without one of these capabilities they only have their own entries. In own checks use `groupRightsContext` (`api/util/access.mjs`), not `context.group`. Still open for every member of the group: private files (`allGroupMembers` of `createMatchForCurrentUser`), shared key values and pages restricted to a group.

## Writing checks

`createEntity`, `updateEntity` and `cloneEntity` (`api/resolver/generic/genericResolver.mjs`) check, unless `skipCheck`:
1. the capability in `access` of the type (`build.json`), see `types.md`
2. the hook `typeCheckWriteAccess` (`WRITE_ACCESS_HOOK`, `api/util/writeAccess.mjs`) for rules that need the values: throw to refuse.

The JSON / CSV import (`importCollection`, `api/resolver/system.mjs`) writes in batches without `GenericResolver` and does the same checks itself, the ownership of a batch with one query (`filterUpdatableIds`, `api/util/dbquery.mjs`). Without `manage_other_users`:
- existing entries keep their owner; new ones belong to the user and, if the file sets no `ownerGroup`, to the own groups
- User, UserGroup and KeyValueGlobal can't be imported.

### User

`api/resolver/user.mjs`:
- Without `manage_user_role` only `subscriber` and roles with no more capabilities than the own one can be assigned (`isRoleWithinOwn`).
- Without `manage_other_users` users with more rights than oneself can't be changed, and only groups one is a member of or has created can be assigned (`resolveGroupIds`). Other groups a user already has are kept.

### CmsPage

`extensions/cms/util/serverCodeAccess.mjs`, compared with the page in the db; unchanged and default values are allowed:

| Capability | Fields |
|---|---|
| `manage_cms_content` | content, incl. `template` |
| `manage_cms_template` | + `script`, `style`, `resources` |
| `manage_cms_server_code` | + `serverScript`, `dataResolver` |

- Without `manage_other_users` a page can only be created in, or moved to, a site (first part of the slug, `slugContext` of a hostrule) with a page the user may change, a site of one of his hostrules or one that is still free (no hostrule, no pages): `extensions/cms/util/siteAccess.mjs`. Not on an installation with only one site.
- Without `manage_cms_server_code` the translations (`tr`) of a `dataResolver` may still be changed and segments removed.
- Pages with `ssr` are rendered in Node, so their `template`, `script` and `style` are server code: only with `manage_cms_server_code`, the same for turning `ssr` on (turning it off is free).

### GenericData

The lists of a page show all entries of a type, no matter who created them. Without `manage_other_users` entries can only be added to a type (or moved there) that belongs to the user, to a junior or (with rights through groups, see above) to a user of one of his groups, or that has an entry he may change (`extensions/genericdata/util/createAccess.mjs`). `structure.access.create` of the type opens it for more users, e.g. `{"type": "role", "role": "access_admin_page"}`. Methods of a page (`serverScript`) decide themselves what they save.

People who have only signed up (none of the capabilities for rights through groups) own the entries the forms have saved for them. Directly (GraphQL) they add entries only with `structure.access.create` and change their own only with `structure.access.update`, otherwise they could approve their own event or mark their order as paid. So a form saves with a method of the page that sets such fields itself, never with `createGenericData` from the browser.

### Hostrules

- Rights only through `api/util/hostruleAccess.mjs` (`accessibleHostrules`, `hasHostruleAccess`, …), never read `user.hostrule` yourself. `manage_other_users` = all domains. Everybody else needs `manage_cms_pages` and gets exactly the domains listed in `user.hostrule` (no parent domain, no `general`) with the fields of `HOSTRULE_USER_KEYS`; `HOSTRULE_EDITABLE_KEYS` may be changed.
- Look up one rule with `findHostruleExact`. `getBestMatchingHostRule` falls back to the parent domain.
- Write only with `saveHostrule`, see `hostrules.md`.

### Mails

- `sendMail` from the browser is limited per ip and in total without `manage_same_group` (visitors and everybody who has signed up).
- `sendMail` from the browser without `admin_options` goes through `api/util/mailGuard.mjs`: only from the own site, no template (`slug`: it is rendered on the server and can read data), `from` only of the own domain or the domain of MailSettings, `fromName` cleaned.
- Values of a mail template: a `body` in the form of JSON text is data of a visitor and goes through `cleanMailContext` (`util/mailContext.mjs`), `` " \ ` { } `` become similar characters (`"` around an html attribute becomes `'`) and instructions like `$for` are removed. Only an object that server code passes can contain elements. The subject and other texts for `replacePlaceholders` are code: never build them from the text of a visitor.
- Mails of `signUp`, `sendConformationEmail` and `subscribeNewsletter`: sender like above (`guardMailSender`), the link only leads to a host of this installation (`confirmSlug`: only a path). Mails with a token of `signUp`, `sendConformationEmail` and `forgotPassword` are refused if the host of the request has no own hostrule and is not an ip of the machine (`checkRequestHost`, `api/resolver/user.mjs`). `subscribeNewsletter` is limited per ip and per recipient. Who is subscribed already stays subscribed and keeps the token; new lists wait in `pendingList` for the confirmation.
- Mails of a serverScript method (`cmsServerMethod`, forms of a page) to an address the visitor has entered: 30 per 10 minutes and ip (`api/util/pageMailLimit.mjs`). Not limited: mails to other addresses (the site gets every message) and users with `manage_same_group`.
- Mail templates can be rendered in an isolated Chrome instead of Node (`extensions/cms/util/isolatedRender.mjs`), env `LUNUC_ISOLATED_MAIL_RENDER`: `on` (default) = only Chrome, a failed rendering means no mail; `shadow` sends the Node result, renders both and logs differences; `off` = only Node. With `shadow` and `off` the code of the template runs in the api process.
- Header `X-Lunuc-Renderer` shows which one was used. A failed rendering is logged (`OnMailError`, `meta.renderError`) and returns `{error, renderError: true}`: not a bounce.
- The error text of a page is never sent (`extensions/cms/util/templateError.mjs`). The template itself or its layout fails: a failed rendering, no mail. Only an included element fails: the mail is sent without it and logged (`OnMailError`, `meta.incomplete`).

### Newsletter

Mailings and subscribers can only be created and changed with `send_newsletter`. It gives no access to the lists and mailings of others (`extensions/newsletter/util/listAccess.mjs`), without `manage_other_users`:
- only own mailings can be sent, subscribers can only be imported into and removed from lists one can see in the admin
- a mailing or subscriber can only be saved with such lists, the lists it already has are kept. Both is checked on save, because the cronjob that sends a started mailing runs as administrator.

### Websocket events

- `cmsCustomData`: only for the session of the publisher. An event with a `room` in its data goes to everybody who subscribes with exactly the filter `room==<room>`, so the room must not be guessable.
- `subscribePost`: only for the owner of the post, except the public post of the page `liveedit`.

## Redirects

A target from the address (`?forward=…`, `?redirect=…`) only through `sameSiteUrl` (`client/util/sameSiteUrl.mjs`), otherwise a link leads to another site or runs a `javascript:` url after the login.

## Logins limited to scopes

`api/util/accessScope.mjs`. A login is limited as soon as `context.accessScope` contains a scope with the prefix `lunuc:`. Other scopes (OAuth / OIDC clients) don't limit it this way.

A limited login
- works only for `POST /graphql` and `POST` to the apis of its scopes (`apis`), not on other routes or websockets
- may only call the root fields of its scopes (`operations`; aliases, fragments and all operations of a document are checked)
- never gets the capabilities in `SCOPED_DENIED_CAPABILITIES` (`run_command`, `manage_backups`, `publish_staging`, …)
- otherwise has the rights of its user.

| Scope | For |
|---|---|
| `lunuc:files` | export / import as files (cli) |
| `lunuc:mcp` | the MCP server `system/ai/mcp` |
| `lunuc:render` | internal, never for a token: `auth.signRenderToken(db, userId)`, a 5 minute login to show a page as the user in a browser of the server |

New scope: `registerAccessScope('lunuc:x', {description, requires, operations, apis})`. `requires` = the user needs one of these capabilities, `internal: true` = not available for tokens. Limited logins are not renewed.

## Personal access tokens (extension accesstoken)

- `lunuc_pat_…` as `Authorization: Bearer …`, only for requests without cookie login (hook `requestContext`). Always limited to `lunuc:` scopes.
- Only the sha256 hash is stored. Tokens are issued by `issueAccessToken` (list: `accessTokenList`) and the OAuth below; generic writes are blocked.
- Default 90, max. 365 days. A token ends when it expires, is revoked or deleted, the user is blocked or changes the password. Lookups are cached 60 s per api process: a revoke in another process takes up to 60 s.
- Capability `access_tokens` (administrator, developer, editor, author). UI: profile, section «Zugriffstokens und Geräte».
- Requests with a token count as anonymous for the JSON body limit (`LUNUC_ANONYMOUS_JSON_MAX_MB`, default 30).
- Writes with a token are marked in the history: `meta.via` (`mcp` = only the scope `lunuc:mcp`, else `token`) and `meta.token` (name).

## MCP server and OAuth

The MCP server is the Api `system/ai/mcp` (db script): `https://<host>/lunucapi/system/ai/mcp`. How users connect an app: `ai/mcp-access.md`.

- Every tool has a level: 0 public (no lunuc data), 1 `manage_cms_content`, 2 `manage_cms_template`, 3 `run_command` (`TOOL_CAPABILITIES` in the script). The LLM endpoint `system/llm` applies the same levels. Write tools still go through the checks above.
- Without login: always `401` with `WWW-Authenticate`, so AI apps find the OAuth login. Exceptions: requests from the machine itself, and public tools with `?public=1` or the header `x-lunuc-mcp-public: 1` if `LLMGlobalData.MCP_PUBLIC` is set.
- Header `x-lunuc-mcp-client: cli` (sent by the cli): code fields can't be written over MCP, the agent edits the files and pushes them.
- `renderComponent` runs the scripts of a page, which an agent may have written: with a token it uses the login `lunuc:render` (reads only what a page loads, no mutations), in the admin chat the login of the user. Always in an own browser context. Never create an unlimited login for a request with a token.
- Data tools: `queryData` lists entries, `readEntity` reads fields of one entry precisely, `updateEntity` changes whole fields (`data`) or text inside them (`edits`, `old_string` copied from `readEntity`).

OAuth for AI apps (`extensions/accesstoken/util/mcpOAuth.mjs`, flow in the file header):

| Endpoint | |
|---|---|
| `/.well-known/oauth-protected-resource[/<mcp path>]`, `/.well-known/oauth-authorization-server` | metadata. `server/server.mjs` passes `/.well-known/oauth-*` to the api |
| `POST /oauth/mcp/register` | dynamic registration, public clients only |
| `GET /oauth/mcp/authorize` | PKCE S256 required, opens `/admin/profile/mcp-login` |
| `POST /oauth/mcp/token` | returns a `lunuc_pat_` token with only `lunuc:mcp`, 90 days, no refresh token |

- A new connection of the same app and user revokes its previous token.
- `LUNUC_MCP_OAUTH_REDIRECT_HOSTS` (e.g. `claude.ai,claude.com`) limits the redirect hosts.
- Not to be confused with the OAuth / OIDC login for other sites (extension `oauth`, `/oauth/authorize`, `/oauth/token`).
- Admin tab `/admin/system/mcp` (`components/McpConnectPanel.js`): button «add to Claude», `claude mcp add` command, connected apps.

## cli (`cli/`, package `lunuc-cli`)

Usage: `cli/README.md`. When changing it:
- No dependencies, Node 18+. Login: `/admin/profile/cli-login?port=&state=&device=&scopes=` creates the token and posts it to `http://127.0.0.1:<port>/callback`.
- If the export / import format changes, raise `CLI_PROTOCOL` in `cli/lib/api.mjs` **and** `extensions/accesstoken/constants.mjs`.
- `classifyResult` (`cli/lib/sync.mjs`) reads the result texts of the import (`"<folder>/<slug or folder>: …"`, `" (…)"`): keep both in sync.
- `lunuc init` allows Claude Code `AGENT_COMMANDS` and `AGENT_TOOLS` (`cli/lib/mcp.mjs`) without asking. A tool belongs there only if it just reads data of the site: nothing that writes, reaches other hosts or runs page scripts (`renderComponent`).
- `lunuc push` doesn't delete entries or overwrite the admin (`--force`) without a person: question in the terminal, else exit code 3. `lunuc confirm-push` (`CONFIRM_COMMAND`) does, it is in `permissions.ask` and must never be covered by an `AGENT_COMMANDS` prefix. This guards against mistakes of an agent, it is no right: the token itself may delete what the user may delete.
- `lunuc cleanup` only removes what pull has written (`state.files`, `state.guide`) and never unpushed changes without a person (`--force` + question in the terminal, else exit code 3). It is not in `AGENT_COMMANDS`.
- Long steps show a status line (`withProgress`, `cli/lib/progress.mjs`), only in a terminal: never with `--json` or in a pipe.
- Pull never overwrites locally changed entries and merges `_export-state.json` per entry. Push sends only changed entries, dry run first, then pulls them again (new baseline).
- Only what is needed is loaded: pull compares the hashes of `exportAllTypeFilesEntries` with those of the last pull (`state.hashes`) and gets the rest with `exportAllTypeFiles(entries: …)`, push only the pushed entries. If `_export-state.json` was changed or removed (`state.baselines`), the hashes of the type are forgotten: without the baseline a push could overwrite changes of the admin. Servers before `ENTRIES_VERSION` (`cli/lib/api.mjs`) always send everything.
- Install: `GET /cli.sh` and `/cli.ps1` = `static_template/` (StaticFile in the db, the server fills in the host). The files are evaluated as JavaScript template literals, so shell code must not contain `${`, backticks or backslashes. `GET /cli/lunuc.tar.gz` = the folder `cli/` of the installation (`server/util/cliDownload.mjs`).
