# Admin UI

Reuse these parts instead of adding own ones. Import components from `ui/admin`.

- **Empty / loading:** `EmptyState` (`title`, `text`, `action`, `icon`, `compact`) and `LoadingState` (`label`, `delay` in ms against flicker, `compact`).
- **Tabs:** `SimpleTabs` are scrollable. A tab panel has no heading with the name of the tab.
- **Tabs in `/admin/system`:** hook `SystemTabs`, push `{key, label, component}`.
- **Command palette** (Cmd/Ctrl+K, `client/components/layout/CommandPalette.js`): menu, system tabs, content search with `extra_options`. Own entries: hook `CommandPaletteItems`, push `{key, name, hint, to | onClick}`.
- **Menu** (key value `BaseLayoutSettings`, `client/util/adminMenu.mjs`, `MenuEditor.js`): built-in entries (`BaseLayout`, hook `MenuMenu`) are in `menu.items` as references `{key, label, icon, remove, open, items}` when `menu.sorted` is `true`. `key` is the key of the entry, or its name if it has none, so don't rename them. Settings without `menu.sorted` keep the old behaviour (built-in entries first, `key` only extends or hides).
- **Notification bell** (`NotificationBell.js`): hook `NotificationSources`, push `{key, useItems}`. `useItems` is a React hook that returns `[{key, title, text, count, icon, to}]`; it runs on every render, keep it cheap. Example: `extensions/chat/util/chatNotifications.js`.
- **App flyout** (`extensions/cms/components/AppLauncher.js`): the cms page `system/apps`, embedded with `scope.props.embedded` (compact layout). Favorites: key value `AppFavorites`. Apps open inside the admin (`/[admin]/<slug>`), unless the app setting `pwa.openStandalone` is set (dialog «Als App installieren»).
- **File picker in cms pages:** component `core/media-picker` (media library, computer, drag & drop), no own pickers. Include `{"t": "Cms", "p": {"component": [{"__typename": "CmsPage", "slug": "core/media-picker"}]}}` once, wait for the window event `lunucmediapicker`, then `window.lunucMediaPicker.open({accept, multi, fromComputer, fields})` (also `.query`, `.url`, `.blob`). Details: `manual.md` of the page.
- **Theme in cms pages:** `ai/components-specification.md` §2.4.
