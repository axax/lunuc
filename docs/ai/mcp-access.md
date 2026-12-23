# Connecting AI apps to lunuc (MCP)

Every lunuc site has an MCP server at `https://<host>/lunucapi/system/ai/mcp` (`<host>` = the domain of the site, e.g. `www.example.ch`). An AI app connected to it can read and change data of the site with the rights of the user who connected it. Explain the way that fits the app the user has, with the real host filled in.

## Claude app / claude.ai (custom connector)

No token, no files, no terminal - a login in the browser:

1. In Claude: Settings → Connectors → add a custom connector.
2. URL: `https://<host>/lunucapi/system/ai/mcp` (name freely chosen, e.g. "lunuc <host>").
3. Connect: the login page of the site opens (`/admin/profile/mcp-login`). Log in with the lunuc account and click "Allow".

Then the connector is available in every Claude chat (switch it on in the chat's tools menu if needed). The access is valid for 90 days; after that Claude asks for the login again. It can be revoked any time in the lunuc profile under access tokens ("Zugriffstokens und Geräte") - the entry is named after the app.

Good to know:
- Only start the connection yourself. The login page shows the app and where the access goes - never allow an app you did not just add.
- Connecting the same app again replaces its previous access.
- The Claude app has no shell on the computer: it works only through the MCP tools, not through the lunuc CLI.

## Claude Code and other coding agents (lunuc CLI)

For working on the code of pages as files in a project folder:

1. Install the CLI once (Node 18+): `curl -fsSL https://<host>/cli.sh | sh`
2. `lunuc init <host>` - login in the browser ("Allow"), downloads the pages, sets up MCP for Claude Code and allows `lunuc pull / status / push / whoami / query` and the reading MCP tools. In an empty folder the project is created right there, else in a new folder with the name of the site.
3. Start `claude` in the folder, or open the folder in the Claude desktop app under "Code". The agent edits the files and uploads them with `lunuc push`. Deleting entries and overwriting changes of the admin needs `lunuc confirm-push`, Claude Code asks for it every time.

In such a folder code fields (template, script, style, serverScript, dataResolver) are changed through the files, not through MCP.

## Other MCP clients

Any client that speaks MCP over HTTP: either with OAuth like the Claude app (dynamic client registration, PKCE), or with a personal access token from the profile (scope `lunuc:mcp`) in the header `Authorization: Bearer lunuc_pat_...`.

## What the AI can do

Always with the rights of the user, in levels:
- everyone: general tools (web search, charts, ...) - no data of the site
- content (authors): find, read and change data and content, media
- technical (editors, developers): additionally template / script / style of pages, rendering and checking components; serverScript / dataResolver only with the developer right
- admins: additionally server tools (e.g. fetching URLs, sending mails, browser)

Never possible over MCP tokens: the shell of the server, publishing staging to live, managing access tokens.

## Troubleshooting

- "Login required" / 401: the app is not logged in or the access expired - connect again.
- "redirect_uri host not allowed": the server only allows certain apps (`LUNUC_MCP_OAUTH_REDIRECT_HOSTS`, e.g. `claude.ai,claude.com`) - an admin has to add the host of the app.
- The connector can't be added (no login page): the server must answer `https://<host>/.well-known/oauth-authorization-server` - a proxy in front of lunuc must pass `/.well-known/oauth-*` and `/oauth/mcp/*` through.
- "too many active tokens": revoke old tokens in the profile.
- A tool is missing: the user lacks the right for its level - an admin can grant it (role / user group).
