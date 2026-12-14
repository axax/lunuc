# lunuc cli

Pages, cronjobs, hooks and apis of a lunuc site as local files - edit them with any editor or an AI
coding agent (Claude Code, Codex, Cursor …) and push the changes back. Node 18+, no dependencies.

## Install

Every lunuc server with the extension `accesstoken` delivers the cli in the version that matches it:

```bash
curl -fsSL https://thal.ch/cli.sh | sh        # installs and signs in (macOS, Linux, WSL)
lunuc update                                  # later: install the current cli of the server again
```

The script needs Node.js 18+, installs to `~/.lunuc/cli` and links `lunuc` into `~/.local/bin`
(`LUNUC_CLI_DIR`, `LUNUC_BIN_DIR`). The command is also shown in the profile under "Zugriffstokens und Geräte".

From the repository: `npm install -g ./cli`, or `node cli/bin/lunuc.mjs <command>`.

Before pull / push the cli asks the server for its protocol (`cliInfo`): a different protocol stops
with a message, a newer cli on the server is only a hint (`lunuc update`).

## Connected devices

Every `lunuc login` creates a token named "CLI <computer name>". They are listed in the profile under
"Zugriffstokens und Geräte" (last use, ip address) and can be revoked there; admins can also see the
tokens of all users.

## Quick start (one step)

```bash
mkdir lixs && cd lixs
lunuc init lixs.ch      # sign in, pull, connect Claude Code (MCP)
claude                  # trust the folder once - "/mcp" shows the server "lunuc"
```

`lunuc init` asks for the scopes `lunuc:files` (files) and `lunuc:mcp` (tools of the MCP server
`system/ai/mcp`, with the rights of the user's role, never the shell). It writes `.mcp.json` with
`"headersHelper": "lunuc mcp-headers"`: Claude Code gets the token at connect time from
`~/.config/lunuc`, the token is never stored in the project. `.claude/settings.local.json` approves the
server and allows the agent to run `lunuc pull`, `lunuc status`, `lunuc push` and `lunuc whoami` without
asking - it gets and sends the files itself (nothing else: no other shell commands, no login). Without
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
lunuc login https://thal.ch        # browser: sign in, "Allow" -> token for this computer
mkdir thal && cd thal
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
| `lunuc pull [pattern…]` | Gets the files. Entries with local changes are **not** overwritten (`--force` does). Creates the project on the first pull (`--host`, or the only host you are logged in to). |
| `lunuc status [pattern…]` | Local changes per entry (M modified, A added, D deleted). |
| `lunuc push [pattern…]` | Dry run, confirmation, import. Only changed entries are sent. `--yes` without question, `--dry-run` only the preview, `--force` overwrites conflicts. |
| `lunuc open <folder>` | Opens a page in the browser. |

Patterns: `cmspages/gemeinde` (and everything below), `cmspages/gemeinde/*`, `cronjobs/**`.
`--json` prints machine readable output.

Exit codes: `0` ok · `1` error · `2` conflicts (push) or locally changed entries kept (pull).

## How it works

- **Login**: the cli listens on `127.0.0.1:<random port>` and opens `/admin/profile/cli-login`. After
  "Allow" lunuc creates a personal access token with the scope `lunuc:files` (90 days) and posts it to
  that address. The token is stored in `~/.config/lunuc/credentials.json` (mode 600), never in the project.
- **Scope `lunuc:files`**: the token can only export and import files - with the rights of your user.
  Server code (`serverScript`, `dataResolver`) is only imported if your role may change it.
- **Conflicts**: every type folder has an `_export-state.json` (state of the server at the last pull).
  If a field was changed locally *and* in the admin since then, the import reports a conflict and keeps
  the admin version. `lunuc pull <entry> --force` gets the server version (save your changes first),
  `lunuc push <entry> --force` overwrites the admin version.
- **Project state**: `.lunuc/` (host and hashes of the pulled files) - not meant for git.

Rules for editing (also in `AGENTS.md` of the project, written by `pull`):
- don't edit or delete `_export-state.json`
- a missing file leaves a field unchanged, an empty file clears it
- entries are found by `_id` / `slug`, not by folder name; a new page = new folder with a `page.json` without `_id`
- deleting an entry is only possible in the admin

## For AI agents

```bash
lunuc status --json
lunuc push --yes --json      # exit code 2: conflict -> lunuc pull <entry> --force, apply the change again, push
```
