# Hooks

Extensions plug into the core with hooks: `util/hook.cjs`, awaited variant `util/hookAsync.mjs`.

```js
Hook.on('Routes', ({routes}) => { routes.push({exact: true, path: ADMIN_BASE_URL + '/post/:id*', component: PostContainer}) })

// with a key (after the dot): a second registration with the same key replaces the first one
Hook.on('Routes.post', ({routes}) => { … })
```

- `Hook.call(name, args)` is synchronous and doesn't wait for promises. Callbacks change the objects they get (`routes.push(…)`); return values are ignored.
- Hooks marked *awaited* wait for async callbacks; an exception there stops the operation.
- The tables list the hooks used most. All of them: search for `Hook.call(`, `HookAsync.call(` and `Hook.hooks[`.
- Hooks can also be entries in the db (type `Hook`, extension `hook`): the script gets the arguments as `this.<name>`.

## Client hooks

| Hook | Arguments | Purpose |
|---|---|---|
| `Routes` | routes, container | add routes |
| `Types` | types | add or change types (client and server) |
| `ApiClientQueryResponse` | response | read or change the response of an api request |
| `JsonDom` | the class `JsonDom` | add components for cms templates (`components`) |
| `MenuMenu` | menuItems | main menu of the admin |
| `HeaderRight` | headerRight | elements in the admin header (logged in users) |
| `UserMenu` | menuItems | menu of the avatar |
| `SystemTabs` | tabs, user | tabs of `/admin/system`: push `{key, label, component}` |
| `CommandPaletteItems` | items, user | push `{key, name, hint, to \| onClick}` |
| `NotificationSources` | sources | push `{key, useItems}`, see `admin-ui.md` |
| `UserProfileSections` | sections, Section, me | sections of the profile page |
| `ExtensionSystemInfo` | extension | info in the list of extensions |
| `TypeTable`, `TypeTableColumns` | type, dataSource / columns, data, … | rows / columns of the list of a type |
| `TypeTableAction`, `TypeTableEntryAction` | type, actions, … | actions of a list / of an entry |
| `TypeCreateEdit` | type, props, dataToEdit, formFields, meta, parentRef | change the edit dialog |
| `TypeCreateEditBeforeSave` | type, dataToEdit, editedData, optimisticData, formFields | change the values before saving |
| `GenericFormField` | field, fieldKey, value, result, … | own form element for a `uitype`: set `result.component` |

## Server hooks

| Hook | Arguments | Purpose |
|---|---|---|
| `schema`, `resolver`, `index` | schemas / db, resolvers / db | register GraphQL schema, resolvers, indexes |
| `appready` | db, app, context | db and express app are ready |
| `appexit` | | the process ends |
| `userCapabilities`, `createUserRoles` | capabilities / userRoles, db | add capabilities / give them to roles |
| `requestContext` *awaited* | req, res, db | other kinds of login (only requests without login) |
| `login` *awaited* | req, result, context, db, user, metaObj | after a successful login |
| `typeCheckWriteAccess` *awaited* | db, context, typeName, data, _id, operation | refuse a write by throwing, see `access.md` |
| `typeBeforeCreate` *awaited* | type, _version, data, db, req | before an insert (user: `req.context`) |
| `typeBeforeUpdate` *awaited* | type, _version, params, data, db, context, payload, options | before an update |
| `typeBeforeDelete` *awaited* | type, data, db, context, options | before a delete |
| `typeCreated`, `typeUpdated`, `typeCloned` | type, db, context, … (`data` except for clone) | after the write, all types |
| `typeCreated_<Type>`, `typeUpdated_<Type>`, `typeCloned_<Type>` | result, db | after the write, this type |
| `typeDeleted`, `typeDeleted_<Type>` | ids, deletedDocuments, db, context | after a delete (always arrays) |
| `typeLoaded` *awaited* | type, data, db, context, … | change a loaded list |
| `enhanceTypeMatch` | type, context, match | restrict every query of a type |
| `hostruleUpdated` | db, context, hostruleKey, keys, before, batchId | after `saveHostrule`; `before` = old values (null = not set) |
| `dataVersionEntries`, `dataVersionApplied`, `dataVersionReset` | see `staging.md` | staging |
| `cmsCustomResolver` *awaited* | db, resolvedData, segment, scope, context, req, … | own block type of a dataResolver |
| `beforeMailSend`, `mailSent`, `OnMailError` | db, context, … | mails |
| `pushSend` | db, userIds, topic, notification, ttl, urgency | web push, see `web-push.md` |
