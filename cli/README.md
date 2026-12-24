# lunuc cli

Pages, cronjobs, hooks, apis and the settings of the own domains (hostrules) of a lunuc site as local files - edit them with any editor or an AI
coding agent (Claude Code, Codex, Cursor …) and push the changes back. Node 18+, no dependencies.

## Install

Every lunuc server with the extension `accesstoken` delivers the cli in the version that matches it:

```bash
curl -fsSL https://lunuc.com/cli.sh | sh        # installs and signs in (macOS, Linux, WSL)
lunuc update                                  # later: install the current cli of the server again
```

Windows (PowerShell):

```powershell
irm https://lunuc.com/cli.ps1 | iex             # installs and signs in, lunuc works in the same window
```

Both need Node.js 18+ and install to `~/.lunuc/cli` (`LUNUC_CLI_DIR`). `cli.sh` links `lunuc` into a
writable folder that is already in the PATH (e.g. `/opt/homebrew/bin`), else into `~/.local/bin` and adds
that to the shell profile (`--no-modify-path` to skip). `cli.ps1` puts `lunuc.cmd` into `~/.lunuc/bin` and adds
it to the PATH of the user and of the open window. `LUNUC_BIN_DIR` sets the folder; at the end both show
what is left to do. The command is also shown in the profile under "Zugriffstokens und Geräte".

From the repository: `npm install -g ./cli`, or `node cli/bin/lunuc.mjs <command>`.

Before pull / push the cli asks the server for its protocol (`cliInfo`): a different protocol stops
with a message, a newer cli on the server is only a hint (`lunuc update`).

## Connected devices

Every `lunuc login` creates a token named "CLI <computer name>". They are listed in the profile under
"Zugriffstokens und Geräte" (last use, ip address) and can be revoked there; admins can also see the
tokens of all users.

## Quick start (one step)

```bash
lunuc init lixs.ch      # sign in, pull, connect Claude Code (MCP)
cd lixs.ch && claude    # trust the folder once - "/mcp" shows the server "lunuc"
```

In an empty folder `lunuc init` sets up the project right there, else in a new folder with the name of the site
(`lunuc init lixs.ch my-folder` = own name, `--here` = the current folder although it is not empty). Without a host
it takes the project of the folder or the only host you are logged in to. An expired or revoked login is renewed.
A folder of another host has to be cleaned up first (`lunuc cleanup`), then `lunuc init <new host>` asks and connects it to the new
host (`--yes` without question, without a terminal exit code 3).
With the Claude desktop app instead of the terminal: open the folder in a new session under "Code".

`lunuc init` asks for the scopes `lunuc:files` (files) and `lunuc:mcp` (tools of the MCP server
`system/ai/mcp`, with the rights of the user's role, never the shell). It writes `.mcp.json` with
`"headersHelper": "lunuc mcp-headers"`: Claude Code gets the token at connect time from
`~/.config/lunuc`, the token is never stored in the project. `.claude/settings.local.json` approves the
server and allows the agent to run `lunuc pull`, `lunuc status`, `lunuc push` and `lunuc whoami` without
asking - it gets and sends the files itself (nothing else: no other shell commands, no login). Deleting entries and
overwriting changes of the admin needs `lunuc confirm-push`, Claude Code asks for it every time. Of the MCP
tools only those that read data of the site are allowed (`AGENT_TOOLS` in `lib/mcp.mjs`), Claude Code asks for the others. Without
`lunuc:mcp` (role without the capability `access_tokens`, older server) the agent works with the files only.
`lunuc mcp` writes and tests the connection again in an existing project.
The headers of the connection mark it as coming from a project folder: the server then refuses changes to
the code of pages, apis, cronjobs and hooks through its tools - the agent changes the files and pushes them,
so the folder and the server never differ.

On a host with a version (e.g. a preview domain with hostrule `version: staging`) or with `protectLive`,
everything the agent pushes ends up on staging - the token never gets `publish_staging`, a person applies
the changes in `/admin/staging`.

## Usage

```bash
lunuc login https://lunuc.com        # browser: sign in, "Allow" -> token for this computer
mkdir lunuc-site && cd lunuc-site
lunuc pull                         # everything you have access to
lunuc pull 'cmspages/gemeinde/*'   # or a part of it

# edit the files, or let an agent do it
claude "Make the contact form on gemeinde/kontakt mobile friendly"

lunuc status                       # what changed since the last pull / push
lunuc push                         # preview, confirm, import
```

| Command | |
|---|---|
| `lunuc login <host>` | Sign in through the browser. Without a browser: `lunuc login <host> --token` (token from Profile → Zugriffstokens, or `LUNUC_TOKEN`). |
| `lunuc logout [host]` | Removes the local credential. The token stays valid until it expires - revoke it in the profile. |
| `lunuc whoami` | User of the current project. |
| `lunuc pull [pattern…]` | Gets the entries that are new or changed on the server since the last pull. Entries with local changes are **not** overwritten. `--force` gets all of them again, also the locally changed ones (these changes are lost). If all files of the last pull are gone (emptied folder), everything is fetched again. Creates the project on the first pull (`--host`, or the only host you are logged in to). |
| `lunuc status [pattern…]` | Local changes per entry (M modified, A added, D deleted). |
| `lunuc push [pattern…]` | Dry run, confirmation, import. Only changed entries are sent. `--yes` without question, `--dry-run` only the preview, `--force` overwrites conflicts. Deleting entries and `--force` are always asked in the terminal, `--yes` is not enough; without a terminal nothing is imported (exit code 3). |
| `lunuc confirm-push [pattern…]` | Like `push`, but `--yes` also covers deleting entries and `--force` (scripts, agents after the user agreed). |
| `lunuc cleanup` | Removes the pulled files, the guide and the state of the last pull; nothing changes on the server. Asks first (`--yes` without question, `--dry-run` only the preview). Stops if changes are not pushed yet (exit code 2), `--force` discards them after a question in the terminal. Own files that belong to no entry and `.claude/` stay. `--logout` also removes the login of the host (it is shared by all projects of that host). |
| `lunuc open <folder>` | Opens a page in the browser. |

Patterns: `cmspages/gemeinde` (and everything below), `cmspages/gemeinde/*`, `cronjobs/**`.
`--json` prints machine readable output.

Exit codes: `0` ok · `1` error · `2` conflicts (push) or locally changed entries kept (pull, cleanup) ·
`3` push / cleanup needs a confirmation (deleting entries, `--force`), nothing was imported or removed.

## Query data

Any collection, with the same filter syntax as in the admin and for AI agents (MCP tool `queryData`) and
with the rights of your user (token scope `lunuc:mcp`, e.g. logs only as admin):

```bash
lunuc query Log                                          # newest 50 entries (see --sort)
lunuc query Log 'type==mailRenderFailed' --since 24h --sort 'modifiedAt desc'
lunuc query CmsPage 'slug=~^blog' --fields slug,modifiedAt --limit 200
lunuc query Log --since 7d --all --json > logs.json      # all pages (max. 10000) as JSON
```

`--fields a,b` · `--sort 'field desc'` · `--limit` (max. 1000) · `--page` · `--all` · `--since 30m|24h|7d`
(on `modifiedAt`) · `--json` · `--host` (outside a project folder, if you are logged in to several servers).

## How it works

- **Login**: the cli listens on `127.0.0.1:<random port>` and opens `/admin/profile/cli-login`. After
  "Allow" lunuc creates a personal access token with the scope `lunuc:files` (90 days) and posts it to
  that address. The token is stored in `~/.config/lunuc/credentials.json` (mode 600), never in the project.
- **Scope `lunuc:files`**: the token can only export and import files - with the rights of your user.
  Server code (`serverScript`, `dataResolver`) is only imported if your role may change it.
- **Only what is needed**: `pull` asks for the list of the entries with a hash of their content and loads those whose hash
  is not the one of the last pull, `push` loads the pushed entries again. After an update of the server the next pull
  loads everything once. A server with a cli before 0.6.0 can't do this, it always sends everything.
- **Conflicts**: every type folder has an `_export-state.json` (state of the server at the last pull).
  If a field was changed locally *and* in the admin since then, the import reports a conflict and keeps
  the admin version. `lunuc pull <entry> --force` gets the server version (save your changes first),
  `lunuc push <entry> --force` overwrites the admin version.
- **Project state**: `.lunuc/` (host and hashes of the pulled files) - not meant for git.
- **Change the user**: `lunuc cleanup --logout`, sign out of the site in the browser, then `lunuc init` in the same folder.

Rules for editing (also in `AGENTS.md` of the project, written by `pull`):
- don't edit or delete `_export-state.json`
- a missing file leaves a field unchanged, an empty file clears it
- entries are found by `_id` / `slug`, not by folder name; a new page = new folder with a `page.json` without `_id`
- to delete an entry: keep the folder, set `"_delete": true` in its `page.json` / `meta.json` and push. The server deletes it
  (only if it was not changed in the admin since the pull, otherwise conflict; `--force` deletes anyway) and `push` removes
  the local folder. It asks in the terminal, without one use `lunuc confirm-push`. Deleting the folder itself deletes nothing on the server.
- `hostrules/<domain>/meta.json`: redirects, sitemap, robots.txt, llms.txt and link preview of the domains
  your user has rights on (only these fields). `null` = not set. Domains can't be created or deleted, and a
  push is live at once (no staging) - every change is in the history of the domain (`system/hostrules`,
  tab "Verlauf") and can be undone there.

## For AI agents

```bash
lunuc status --json
lunuc push --yes --json      # exit code 2: conflict -> lunuc pull <entry> --force, apply the change again, push
                             # exit code 3: deletes entries or --force -> ask the user, then run "command" of the output
```

Analysing data (e.g. logs): write it to a file with `--json`, then count / group with a short script
instead of reading every entry:

```bash
lunuc query Log --since 24h --all --json > logs.json
node -e "const d=require('./logs.json');const c={};d.items.forEach(i=>c[i.type]=(c[i.type]||0)+1);console.log(c)"
```
