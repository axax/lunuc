# Web push (extension push)

Notifications that also arrive while the site or the browser is closed. Any extension or script can send, any page can subscribe. Don't add another push implementation.

Needs the service worker, which is only registered on a deployed https instance, not in dev mode or on localhost.

**Subscribe (browser)**: `_app_.push`, on every page, for logged in users (`extensions/push/util/pushClient.js`):

```js
const status = await _app_.push.getStatus()  // {state, subscribed, devices, settings, topics}
                                             // state: unsupported | no-serviceworker | denied | default | granted
await _app_.push.subscribe({topics: ['news'], settings: {chatPreview: false}}) // asks for the permission
await _app_.push.setSettings({chatPreview: true}) // per device, on the server: subscription.settings
await _app_.push.unsubscribe()
await _app_.push.test()                      // to all own devices
```

**Send (server)**: `extensions/push/util/push.mjs`

```js
// extension: no import, nothing happens if the push extension is not active
Hook.call('pushSend', {db, userIds: [userId], notification: {title: 'Hello', body: 'World', url: '/admin'}})

// script in the db (CronJob, Hook, Api)
const {sendPush} = await requireAsync('@ext/push/util/push.mjs')
const {sent, failed, removed} = await sendPush(this.db, {topic: 'news', notification: {title: 'Hello', url: '/'}})
```

- `userIds` = all devices of these users, `topic` = all devices with the topic. Both can be combined.
- `notification` = `{title, body, url, icon, badge, image, tag, renotify, silent, requireInteraction, skipIfFocused, data}` or a function `(subscription) => notification | null` per device (`subscription.settings`, `.lang`, `.createdBy`).
- `url` is opened on click. `tag` replaces an older notification with the same tag. `skipIfFocused: true` = not shown while a window with this url has the focus.
- `ttl` in seconds for offline devices (default 1 day), `urgency` = `very-low` | `low` | `normal` | `high`.
- One entry of the type `PushSubscription` per device, max. 20 per user. Devices that are gone are removed when sending.
- The VAPID keys are created on first use (collection `PushConfig`) and must never change, otherwise all subscriptions are lost: include the collection in backups or set `LUNUC_PUSH_PUBLIC_KEY` / `LUNUC_PUSH_PRIVATE_KEY` (`LUNUC_PUSH_SUBJECT` = `mailto:` or `https:` url of the operator).
- Example: `pushMessage` in `extensions/chat/resolver/index.js`.
