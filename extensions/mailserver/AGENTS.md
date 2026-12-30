# mailserver

Own SMTP (receive, submission, forward) and IMAP server. Runs **inside the API process**: slow synchronous code or an uncaught error here hits the whole API.
Only what the code doesn't show at once; the reasons are in the comments next to the code.

## Where

| File | What |
|---|---|
| `smtp/index.mjs` | `onData`: with `session.user` = send, without = receive (spam check, store, forward) |
| `smtp/spam.mjs` | `detectSpam` (entry), `structuralScore` (checks), `DEFAULT_STRUCTURAL` (weights and lists) |
| `imap/index.mjs` | IMAP commands on top of `wildduck/imap-core`, `notifyNewMessage` |
| `util/dbhelper.mjs` | accounts, folders, counters, stored originals |
| `server.mjs` | start, create / update / delete hooks |

**Used by CMS pages in the database** (`system/mailclient`, `system/tempmail`): `util/dbhelper.mjs` and the generated resolver. A search in the repository doesn't find them, so don't rename exports or change what they return without checking these pages.

## Messages

- The original is a file: `BACKUP_DIR/mailraw/<mailAccount>/<rawHash>.eml`. **Despite the path it is no backup but the only full copy.** Never clean it up by hand or change a file (the name is its sha256).
- `MailAccountMessage.data` only holds headers, addresses, `searchText` and attachment metadata (`minimizeMailData`). For html, text and attachment content use `readParsedMessage`.
- Store first, then accept: if `storeRawMessage` fails, answer with an error (SMTP 451), so the sender tries again.
- Copies in an account share one file. After deleting documents call `releaseRawMessages`, never `unlink`.
- Headers added by this server go to `extraHeaders`, written with `setRawMessageFields`: `createEntity` would treat the array as a json string.

## uid, modseq and notifications

Mistakes here show up late: clients miss mails or show wrong ones.

- Create messages with `createMailAccountMessage`: the hook assigns folder, `uid` and `modseq`.
- When writing directly to the db, reserve the values with `incrementFolderCounters`. Never read, add and write back: clients use several connections in parallel.
- A message that changes folder needs a new `uid`, every change a new `modseq`.
- Open IMAP sessions only see a change at once with a notifier entry (`modseq` from the db). For new messages from outside of IMAP: `notifyNewMessage`.
- `getMessagesForFolder` forces the index `mailAccountFolder_1_uid_1_modseq_1`. Without it in `build.json` the query fails.

## SMTP and TLS

- Recipients come from the envelope, not from the headers. Bcc is removed before sending on.
- Don't "simplify" these, each one fixed a real problem: `MAIL_TLS_CIPHERS` (ECDSA first), `getIpv4Socket` (SPF / DMARC), `TRUSTED_PROXIES`, `isOwnServerConnection`.
- `sendMail` of the direct transport resolves also when nothing was delivered: 4xx answers and connection errors are in `info.pending` (retried in memory, lost on restart). `logUndelivered` writes them to `Log` as `smtpPending`.
- No message content in the `Log` type.
- `MailAccount.active: false` blocks the login (IMAP and SMTP), mails are still received.

## Spam filter

- Score = keywords + structural checks, spam from `MailAccount.spamThreshold` on (not set = 7, 0 = off).
- Spam isn't forwarded (`MailAccount.redirect`), it only ends up in Junk of the account: the ip of this server would be blamed for it.
- Keywords, `senderWhitelist`, `senderBlacklist` and overrides (`structural`) are in the global key value `MailSpamFilter`, not in the code. An overridden list replaces the default list, it isn't merged.
- The sender is **not verified** (no SPF / DKIM / DMARC check) and the whitelist skips all checks: only for low-risk senders.
- New check: weight with a comment in `DEFAULT_STRUCTURAL`, then `add(w.<name>, '<reason>')`. The reason ends up in the `X-Spam-Reason` header.
- Avoid false positives: weak signs get a low weight or only count with a second sign. Think of replies, forwards, newsletters, contact forms and own mails (`ownServer`).
- Regexes run on up to 500,000 characters: **bounded quantifiers only** (`{0,40}` instead of `*` or `+` next to something similar). One unbounded `\d+` took 27 s. Test with long runs of digits, letters and spaces.
- Match against `foldedText` (lower case, `ä` → `ae`), so write patterns that way.

## Testing

There are no tests for this extension and it is off in the `buildconfig.json` of the repository. `structuralScore` needs no db (`now` can be passed in): try changes with a spam mail **and** with similar real mails.
