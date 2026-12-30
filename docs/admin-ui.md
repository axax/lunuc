# Admin UI

Reuse these parts instead of adding own ones. Import components from `ui/admin`.

- **Empty / loading:** `EmptyState` (`title`, `text`, `action`, `icon`, `compact`) and `LoadingState` (`label`, `delay` in ms against flicker, `compact`).
- **Dialog that saves:** `SimpleDialog` with `lockActions`: if `onClose` returns the promise of the request, the buttons (except `cancel`) are locked until it is done.
- **Editable text in a table:** `client/components/types/EditableCell.js`. Shows the value as text (values can come from visitors, never render them as html) and saves only real changes.
- **Menu in every row of a list:** `SimpleMenu` with a function as `items`, it is only called when the menu is open.
- **Checkbox / switch in a table:** `TableCheckbox` and `TableSwitch` (only inside of `SimpleTable`), one native element each with the look of the theme. The mui versions are too expensive in every row.
- **Rows of `SimpleTable`** are only rendered again if the row object is a new one. To change a row later (outside of the hook `TypeTable`), replace the object or call `forceUpdate` on the container.
- **Navigation:** always a real link (`Link` or `getLinkProps(to, onClick)` of `client/util/route.js`), never only `onClick` with `history.push`. Otherwise it can't be opened in a new tab.
- **Dialog opened from a `SimpleMenu`:** nothing to do for the focus. The menu gives it back to its button before the `onClick` of the item is called, then the dialog takes it (escape works) and returns it when it closes.
- **Chunks:** the admin is one chunk (`webpackChunkName: "admin"`), except the big parts that are only used on their own page: `adminFiles`, `adminSystem`, `adminStaging`, `adminPost`. They are loaded by `client/components/routing/adminContainers.js` (post: `loadPostContainer.js`), which is part of the admin chunk. Never import such a container directly in another file of the admin, otherwise it is back in the admin chunk: use `lazy(loadFiles, {asyncKey: 'FilesContainer'})`. The cms editor (`adminCmsEditor`, imported in `extensions/cms/containers/withCms.js`) is independent of the admin chunk, webpack puts what they have in common in shared chunks: don't import `CmsViewEditorContainer` anywhere else.
- **Tabs:** `SimpleTabs` are scrollable. A tab panel has no heading with the name of the tab.
- **Tabs in `/admin/system`:** hook `SystemTabs`, push `{key, label, component}`.
- **Command palette** (Cmd/Ctrl+K, `client/components/layout/CommandPalette.js`): menu, system tabs, content search with `extra_options`. Own entries: hook `CommandPaletteItems`, push `{key, name, hint, to | onClick}`.
- **Menu** (key value `BaseLayoutSettings`, `client/util/adminMenu.mjs`, `MenuEditor.js`): built-in entries (`BaseLayout`, hook `MenuMenu`) are in `menu.items` as references `{key, label, icon, remove, open, items}` when `menu.sorted` is `true`. `key` is the key of the entry, or its name if it has none, so don't rename them. Settings without `menu.sorted` keep the old behaviour (built-in entries first, `key` only extends or hides).
- **Notification bell** (`NotificationBell.js`): hook `NotificationSources`, push `{key, useItems}`. `useItems` is a React hook that returns `[{key, title, text, count, icon, to}]`; it runs on every render, keep it cheap. Example: `extensions/chat/util/chatNotifications.js`.
- **App flyout** (`extensions/cms/components/AppLauncher.js`): the cms page `system/apps`, embedded with `scope.props.embedded` (compact layout). Favorites: key value `AppFavorites`. Apps open inside the admin (`/[admin]/<slug>`), unless the app setting `pwa.openStandalone` is set (dialog «Als App installieren»).
- **File picker in cms pages:** component `core/media-picker` (media library, computer, drag & drop), no own pickers. Include `{"t": "Cms", "p": {"component": [{"__typename": "CmsPage", "slug": "core/media-picker"}]}}` once, wait for the window event `lunucmediapicker`, then `window.lunucMediaPicker.open({accept, multi, fromComputer, fields})` (also `.query`, `.url`, `.blob`). Details: `manual.md` of the page.
- **Theme in cms pages:** `ai/components-specification.md` §2.4.
