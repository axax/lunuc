# Configuration

## buildconfig.json

If `/etc/lunuc/buildconfig.json` exists (servers), it is used **instead of** the file in the repository. Only missing `options` and icons are filled in from the repository, `extensions` are not. An extension must be activated there too.

`options` end up in `gensrc/config.mjs`; `gensrc/config-client.js` is the public part.

## Environment variables

The most important ones. All others are described where they are read: search for `process.env.LUNUC_`.

| Variable | Meaning |
|---|---|
| `LUNUC_MONGO_URL` / `MONGO_URL` | connection to MongoDB |
| `LUNUC_BACKUP_MONGO_URL` | MongoDB for backups |
| `LUNUC_SECRET_KEY` | signs the login tokens. **Set it on every server**, the default is public |
| `LUNUC_AUTH_EXPIRES_IN` | validity of a login, default `240d` |
| `PORT` | port of the process, wins over the next two |
| `API_PORT` / `LUNUC_API_PORT` | port of the api, default 3000 |
| `LUNUC_PORT` | port of the web server, default 8080 |
| `LUNUC_HTTPX` | http and https on the same port, default on, `false` = off |
| `LUNUC_FORCE_HTTPS` | `true` = redirect to https |
| `LUNUC_CERT_DIR` | folder of the certificates |
| `LUNUC_GROUP` | name of the server for execution rules (`execfilter`) of CronJobs and Hooks |
| `LUNUC_TRUSTED_PROXIES` | proxies whose forwarding headers are trusted |
| `LUNUC_ANONYMOUS_JSON_MAX_MB` | JSON body limit without login and with access tokens, default 30 (logged in: 200) |
| `LUNUC_PRELOAD_LINKS` | `false` = no preload links in the head, see `cms.md` |
| `LUNUC_ISOLATED_MAIL_RENDER`, `LUNUC_MCP_OAUTH_REDIRECT_HOSTS` | see `access.md` |
| `LUNUC_PUSH_*` | see `web-push.md` |
| `AWS_KEY`, `AWS_SECRET`, `GOOGLE_API_KEY`, `LUNUC_ALPHA_VANTAGE_API_KEY` | keys of external services |
