# Documentation


__How to use this framework__

## Core
### Types
| Name        | Description           |
| ------------- |:-------------:|
| Keyvalue      | Key/Value store  |
| User |       |
| UserRole |    There are different user roles like administrator or subscriber with different privileges    |

## Extensions

| Name        | Description           |
| ------------- |:-------------:|
| Media      | Media Handling / Image conversion and uploading | 
| Cms      |  Content management system     | 

## Types
A type is basically a collection in mongodb or a table in relational databases.

A Type can be define in the build.json of an extension. Types can also have references to other types. 

**Type properties**
* name = Name of the type
* fields = An array of the fields
* collectionClonable = If true the type has versions of its data (staging): a version only stores what was changed, created or deleted in it, everything else comes from live (api/util/versionOverlay.mjs, overview /admin/staging)
* entryClonable = If true a single data record is cloneable
* genResolver = If set to false the resolver is not generated automatically
* mutationResult = The type that is returned after a mutation (default is {TypeName}Status)
* access = Control who has access -> Object {create: 'anonymous'}
* noUserRelation = if true the createdBy field won't be created
* backupEssential = if set to false the collection is not essential (logs, tracking, history...) and is deselected when choosing "Essential only" in the db dump dialog (admin/backup)
* browser = if set to false the type is left out of the type definitions in the public browser bundle (gensrc/extensions-browser.mjs) - for types that are only used on the server or in the admin (which loads the full definitions). Client code outside of the admin can't use getTypeQueries for such a type.
* importKey = fields that identify an entry when files are imported without a usable `_id` (ZIP import, `System: import all dbscripts`), e.g. `["slug"]` for Api. An existing entry with the same values is updated instead of creating a duplicate (several matches = error). Without importKey the fields of the first unique index are used, without either such files always create a new entry (api/util/importKey.mjs). `"_delete": true` in meta.json / page.json deletes the matched entry on import (api/util/importDelete.mjs)

**Field properties**

* name = Name of the field
* label = The label that is show in the frontend editor
* required = If set to true the filed must have a value
* default = Default value if no value is provided (TODO)
* multi = If true multiple values can be selected
* type = The type of the field. It can be String (default), Boolean, Float or the name of another type
* index = Creates a database index. For FTS the value can be text
* hidden = If true the field is not visible in the type editor nor it is included in the search. It is as if it is non-existent
* searchable = If true the field is included in the search also if it is hidden
* uitype = It can be datetime, number, editor, jseditor. If the value is set you can force the type editor to use a certain ui element
* readOnly = The value is read only. It is not defined whether the field exist in the database or is only dynamic
* pickerField = When the type is a reference you can define which field you want to show in the frontend for type picking
* alwaysUpdate = always sends the data even if there was no change
* dynamic = the value of the field is calculated dynamically
* placement = `header`: the field is shown in the header of the dialog (element with `data-form-header-slot`, e.g. the GenericData dialog), otherwise above the form. Good for small fields like a draft switch
* fullWidth / twoThirdWidth / thirdWidth / fourthWidth = width of the field from md on (default half width). fourthWidth: 4 per row from lg on, half width on md
* dependsOnForm = if true the field is re-rendered whenever another value of the form changes (needed for custom fields from the hook `GenericFormField` that read other form values)
* uitype excelSheet = select with the sheets of an excel file chosen in another field (`mediaField`, default `excel`). Choosing a sheet writes its used range to `rangeField` (default `excelRange`, `false` = keep the range)
* uitype excelPreview = preview of an excel file (result of `excelSheet`/range/header rows, or the whole sheet where a range can be selected with the mouse). Properties: `mediaField`, `sheetField`, `rangeField`, `headerRowsField`, `sumOnlyField`, `maxHeight`. Both excel uitypes need `dependsOnForm: true`
* cms component `ExcelTable` (element «Excel-Tabelle», extensions/media/components/ExcelTable.js) renders the same table on a page: props `excel`, `sheet`, `range`, `headerRows`, `sumOnly`, `caption`; css classes `.excel-table`, `tr.is-sum`, `tr.is-section`, `.is-num`

**An example of a type definition**
```json
 {"types": [
    {
      "name": "Product",
      "fields": [
        {
          "name": "name",
          "required": true
        },
        {
          "name": "description"
        },
        {
          "name": "price",
          "uitype": "numeric"
        },
        {
          "name": "image",
          "type": "Media"
        },
        {
          "name": "categories",
          "type": "ProductCategory",
          "multi": true
        }
      ]
    },
    {
      "name": "ProductCategory",
      "fields": [
        {
          "name": "name",
          "required": true
        }
      ]
    }
  ]
}
```
 
## Hooks 

**Who to use a hook?**
```javascript
Hook.on('Routes', ({routes}) => {
    routes.push({exact: true, path: ADMIN_BASE_URL+'/post/:id*', component: PostContainer})
})

// use with key (after .) so if it executed multiple times the function is only called once
Hook.on('Routes.myroute', ({routes}) => {
    routes.push({exact: true, path: ADMIN_BASE_URL+'/post/:id*', component: PostContainer})
})
```

**Client hooks**
 
| Hook        | Params           |  Description           | 
| ------------- |-------------| -------------|
| ApiResponse      |  data  | Exposes the response after an api request. Here you can modify or populate values  |   
| Routes      |  routes  |Where custom routes can be added  |   
| TypeTable      |  type, dataSource, data, fields  | Before the types table is rendered  |   
| TypeTableColumns      |  type, columns  | After the creation of the columns for the type table  |   
| Types      |  types  | Add or remove a type from the type list  |   
| TypeCreateEdit      |  type, props  | Here you can change the behavior of the dialog which is shown when you create or edit data of type  |   
| TypeCreateEditBeforeSave      |  type, props  | Is called before data are saved  |   
| ExtensionSystemInfo      |  extension  | Here you can add extension info which are shown in the system menu |   
| HeaderRight      |  headerRight  | Add elements to the right side of the admin header (logged in users only), e.g. the messenger icon of the chat extension  |   
| UserMenu      |  menuItems  | Add entries to the user menu of the admin header  |   



**Server hooks**
 
| Hook        | Params           |  Description           | 
| ------------- |-------------| -------------|
| appready      |  db, app  | Is called as soon as connection and db is ready  |   
| appexit      |    |Is called on precess exit  |  
| typeUpdated      | type,data, db   |Is called when any type gets updated  |  
| typeUpdated_{typeName}      | result, db   |Is called when a type gets updated  |  
| typeDeleted_{typeName}      | _id, db   |Is called when a type gets deleted  |  
| typeBeforeCreate      | type, _version, data, db, context   |Is called before data gets inserted into type collection  |  
| hostruleUpdated      | db, context, hostruleKey, keys, before, batchId   |Is called after fields of a hostrule were saved (api/util/hostruleEdit.mjs saveHostrule: system/hostrules, import of hostrules as files, restore). before = values before the change (null = not set). The history extension stores them  |  
| pushSend      | db, userIds, topic, notification, ttl, urgency   |Sends a web push notification (extension push, see below). Called by other extensions, nothing happens if the push extension is not active  |  

## Web push (extension push)

Notifications that also arrive while the site / the browser is closed. Generic: any extension or script can send, any page can subscribe.
Needs the service worker (`serviceworker.js`), which is only registered on a deployed https instance - not in dev mode or on localhost.

**Subscribe (browser)** - `_app_.push` is available on every page for logged in users (`extensions/push/util/pushClient.js`):
```javascript
const status = await _app_.push.getStatus()  // {state, subscribed, devices, settings, topics}
                                             // state: unsupported | no-serviceworker | denied | default | granted
await _app_.push.subscribe({topics: ['news'], settings: {chatPreview: false}}) // asks for the permission
await _app_.push.setSettings({chatPreview: true}) // per device, the server reads it as subscription.settings
await _app_.push.unsubscribe()
await _app_.push.test()                      // test notification to all own devices
```

**Send (server)** - `extensions/push/util/push.mjs`:
```javascript
// from an extension (no import, so no dependency on the push extension)
Hook.call('pushSend', {db, userIds: [userId], notification: {title: 'Hello', body: 'World', url: '/admin'}})

// from a script in the db (CronJob, Hook, Api)
const {sendPush} = await requireAsync('@ext/push/util/push.mjs')
const {sent, failed, removed} = await sendPush(this.db, {topic: 'news', notification: {title: 'Hello', url: '/'}})
```
* `userIds` = all devices of these users, `topic` = all devices that subscribed to the topic (both can be combined)
* `notification` = `{title, body, url, icon, badge, image, tag, renotify, silent, requireInteraction, skipIfFocused, data}` or a function `(subscription) => notification | null` to build it per device (`subscription.settings`, `subscription.lang`, `subscription.createdBy` = user)
* `url` is opened on click (an open window navigates without reload). `tag` replaces an older notification with the same tag. `skipIfFocused: true` = not shown while a window with this url has the focus (the page shows it itself)
* `ttl` = seconds the push service keeps the message for an offline device (default 1 day), `urgency` = very-low | low | normal | high
* Subscriptions are the type `PushSubscription` (`extensions/push/build.json`, indexes included; visible under Types): one entry per device, `createdBy` = its user, max. 20 per user. Devices that are gone are removed when sending
* The VAPID keys are created on first use and stored in the collection `PushConfig`. They must not change (all subscriptions would be lost) - include the collection in backups, or set `LUNUC_PUSH_PUBLIC_KEY` / `LUNUC_PUSH_PRIVATE_KEY` (and optionally `LUNUC_PUSH_SUBJECT`, a `mailto:` or `https:` url of the operator)
* Example: the chat extension (`pushMessage` in `extensions/chat/resolver/index.js`)

## Content Management
### Data Resolver
It is a simple json structure to select data on the server. The json is never exposed to the client. Only the resolved data are sent to the client.

+ f = filter for the query
+ t = type
+ d = the data / fields you want to access
+ l = limit of results
+ o = offset
+ p = page (if no offset is defined, offset is limit * (page -1) )
+ g = group

you can subcribe to data changes with $ character placed in front of the type.
                    
```json
[
  {
    "t": "$ProductCategory",
    "f": [
      "name"
    ],
    "l": 100
  }
]                    
```                    
                    
### Template

Here are some useful helper methods that can be used with in the template 

**this.escape** can be use to make sure the json doesn't break after inserting the value.

```json
"data": "$.x{this.escape(body)}"       
```    


**Util.tryCatch** to eval a string and return result. errors are ignored and in case of an error an empty string is returned

```json
"c": "Category ${Util.tryCatch('this.filter.parts.categories[0]')}"   
```

or use the short form
```json
"c": "Category ${_i('this.filter.parts.categories[0]')}"   
```
    
**define a click event in template**
```json
{
    "t": "button",
    "c": "send",
    "p": {
      "onClick":{"action":"send"}
    }
}
```
      
**Extending a type**

In this example the type FileDrop is extended under the name ImageDrop. Now the type ImageDrop can be referenced anywhere within the template.
```json
{
  "x": {
    "t": "FileDrop",
    "n": "ImageDrop",
    "p": {
      "label": "Add image",
      "multi": false
    }
  }
}
```    


**Main image of a page (LCP) and preloads in the html**

The page is rendered by the client, so the browser finds its images only after the main bundle has run.
For the main image above the fold (usually the LCP element) mark it as important:
```json
{"t": "SmartImage", "p": {"src": "...", "fetchpriority": "high", "options": {"resize": {"width": 1600, "height": 600}, "webp": true}}}
```
+ The client renders it right away with high priority (no lazy loading, see `isEagerImage` in `ElementWatch.js`).
  Other SmartImages that are inside the viewport when they are loaded get high priority automatically.
+ The server puts `<link rel="preload" as="image" fetchpriority="high">` with the same url into the head of the
  html, so the image loads in parallel to the main bundle (`server/util/preloadLinks.mjs`). Only if src and
  options are fixed: no placeholders, not below `$for` / `$loop` / `$if` / `$is` / `$ifexist`. A responsive image
  (`resize.responsive`) gets one preload per breakpoint with a media query, `resize: 'auto'` none.
+ Slider (element slider): `"data-fetchpriority": "high"` on the slider (editor: image optimization → loading
  priority) preloads its first image the same way. Not if the order of the slides is random (`chunkOptions.randomize`).
+ For an image that is only known at runtime write the preload yourself - static
  `link` elements with `rel` preload / preconnect are taken into the head as well (keep the url in sync with the image):
  `{"t": "link", "$inlineEditor": false, "p": {"rel": "preload", "as": "image", "fetchpriority": "high", "href": "/uploads/<id>/-/name.jpg?width=450&height=300&format=webp&quality=85"}}`
+ Google Fonts imported in the style of a page or of its layout (`@import url('https://fonts.googleapis.com/...')`)
  get a preload of the css and a preconnect to fonts.gstatic.com automatically. The style of a component (layout) is
  checked at most once a minute, a changed import is in the head after that time at the latest.
+ Only the template of the page itself is checked (not included components), max. 3 links. `LUNUC_PRELOAD_LINKS=false` turns it off.

#### The scope

Within a template all scope properties (See the section scope below) are accessible. For example if you want to access the parent scope just write ${parent.scope} or if you want to use data that has been resolved by the Data Resolver just type ${data.ProductCategory.total}


#### loop
Let's assume there is a property array **breadcrumbs** on the scope like this:

```json
scope.breadcrumbs = [{name:'Home',url:'/'},{name:'Page 1', url: '/page1'}]
```  

In the template we can iterate through it with the $loop expression:

```json
{
  "$loop": {
    "d": "breadcrumbs",
    "c": {
      "t": "Link",
      "c": "$.loop{name}",
      "p": {
        "to": "$.loop{url}"
      }
    }
  }
}
```  

##### Properties
+ d = data source (access on the scope)
+ $d = data source as string that gets parsed to an array
+ c = children in loop
+ s = name of scope in loop to access data (default is loop). If s is equal to x for example data can be accessed with $.x{name}

##### Other
+ Use this.scope to access the main scope within a loop.
+ Use this.loop to access the whole data object
+ If the data is not an object use $.loop{data} to access it
+ Use _index to get the current position in the loop

#### Embedded Cms components (include)
An embedded component (`{"t": "Cms", "p": {"component": [{"slug": "..."}]}}`) is normally loaded with its own
cmsPage request after the parent page has been rendered (one round trip per nesting level).
With `"p": {"include": true}` (editor: CMS component -> "Load with the page") the server resolves the component
together with the page and returns it in the field `includes`; the client puts it into its query cache and the
component renders without a request. Implementation: `extensions/cms/util/cmsIncludes.mjs`, resolver `cmsPage`,
`writeCmsIncludesToCache` in `extensions/cms/containers/withCms.js`.
+ Only possible if the server knows the request of the component: no placeholders (`${...}`, `$.x{...}`, `###`) in
  the slug or in the server props `props.$` (other props are client side only and may contain placeholders),
  no `forceInlineEditor`, no `urlSensitiv`. Otherwise the flag is ignored and the component loads as before.
+ Not for editors (capability view cms editor), in edit mode and for fetchMore requests.
+ Included components can include components themselves (max. 3 levels, max. 30 components per request).
+ The client sends the keys of included components it already has in its cache (`meta.includes`), they are not
  sent again on the next page.
+ If anything does not match (other variables, include failed) the component simply loads with its own request.



### Script
**Reserved keywords**

* this => is the current JsonDom
* parent => reference to the parent JsonDom
* root => reference to the root parent JsonDom
* getComponent(id) => get any JsonDom by its id
* clientQuery => for communication with the graphql api
* setStyle => set a css style for this page. Will automatically be removed when page is released
* scope => Object with properties related to the current template
* on => Add an event listener function
* setLocal => put data to the localstorage
* getLocal => get data from the localstorage
* forceUpdate(id,refreshScript) => refresh a component
* history => history obj  
* _t => i18n
* Util => Utilities
* setKeyValue => set key value for the user if there is a session otherwise the values are kept in the local storage
* getKeyValueFromLS => read key value from local storage


#### Scope
The scope is an object with all relevant properties which is accessible in the script as well as in the template

Here is an example of a scope object:
```json
{
  "page": {
    "slug": "mailer"
  },
  "user": {
    "userData": {
      "username": "admin",
      "email": "axax@gmx.net",
      "_id": "590effdab75b10094f8543b8",
      "role": {
        "_id": "59358a39d56f6b06cc266433",
        "capabilities": [
          "manage_keyvalues",
          "manage_cms_pages",
          "access_admin_panel",
          "view_app",
          "access_admin_page",
          "manage_types",
          "manage_other_users"
        ],
        "__typename": "UserRole"
      },
      "__typename": "User"
    },
    "isAuthenticated": true
  },
  "pathname": "/en/mailer",
  "params": {},
  "hashParams": {},
  "data": {
    "globals": {
      "MailSettings": {
        "smtp": {
          "host": "localhost"
        }
      }
    }
  },
  "_app_": {
    "tr": {
    },
    "lang": "en",
    "config": {
      "DEBUG": true,
      "ADMIN_BASE_URL": "/admin",
      "BACKUP_DIR": "/backups",
      "BACKUP_URL": "/backups",
      "UPLOAD_DIR": "/uploads",
      "UPLOAD_URL": "/uploads",
      "LANGUAGES": [
        "de",
        "en"
      ],
      "DEFAULT_LANGUAGE": "de",
      "DEFAULT_RESULT_LIMIT": 10,
      "DEV_MODE": true
    }
  },
  "bindings": {
    "xx": "1234"
  },
  "parent": [object Object]
  "root": [object Object]
}
```

### Style

The styles of the inline editor (outlines of rows / cols, empty and invisible elements, preview area) are not part
of the style of a page. They are in `extensions/cms/constants/editorStyle.mjs` and added as first `<style>`
of the document while at least one inline editor helper (JsonDomHelper, GenericDataContent) is mounted, also on pages with `publicEdit`
(`extensions/cms/util/editorStyle.js`); pages that can only be viewed never get them.
A page overwrites them in its own style (same specificity is enough, the page style comes later, no `!important` there).
Only the gap around containers (rows, container, background …) is `!important`; a page changes it with the variable,
e.g. `[_inlineeditor=true].row{ --editor-container-padding:0 }`. Further variables (e.g. for a dark design):
`--editor-content-bg`, `--editor-content-color`, `--editor-container-bg`, `--editor-outline`, `--editor-empty-bg`, `--editor-empty-label`,
`--editor-custom-outline`, `--editor-query-outline`, `--editor-invisible-outline` (see the comment in `editorStyle.mjs`). The markers take no space (outline instead
of border), so the page breaks in the editor like on the live page.
Blocks between `//<!!#REMOVE` and `//!!#REMOVE>` are still removed from the style for visitors.

### Events

* beforeRender => is called before template is rendered
* change => input change
* click => simple click event
* mount => JsonDom is mounted
* childmount => A child JsonDom is mounted
* unmount => JsonDom is unmounted
* update => Is called after JsonDom is updated
* resourcesReady => Is called after JsonDom is updated and all resources are loaded
* urlchanged => is called when the url has changed (it only makes sens if the page is not urlSensitive) 
* subscription => on subscription event
* beforerunscript => gets called right before the script is executed

```javascript

on('unmount',()=>{
    console.log('unmount');
})

on('change',(payload, e)=>{
	if( payload.action === 'sortby' ){
  	...
	}
})

on('click',(payload, e)=>{
	if( payload.action === 'speak' ){               
	}
})
``` 

### Internalization

[local].tr.json

_tr()


### Config environment vars
LUNUC_HTTPX --> if true webserver handles http and https request on the same port (default is true)
LUNUC_FORCE_HTTPS --> If true reqeust is forced to be https
LUNUC_AUTH_EXPIRES_IN --> Expiration of authentication
LUNUC_SECRET_KEY --> Secret key for user token
LUNUC_MONGO_URL = MONGO_URL --> Connection to mongodb
LUNUC_CERT_DIR --> SSL cert location
LUNUC_API_PORT = API_PORT --> Graphql API port
LUNUC_PORT = PORT --> Webserver port
LUNUC_GROUP --> Is used for execution rule
AWS_SECRET --> Amason web service secret key
GOOGLE_API_KEY --> Google cloud key
LUNUC_ALPHA_VANTAGE_API_KEY --> Alpha vantage spi key
LUNUC_ISOLATED_MAIL_RENDER --> shadow (default): renders mail templates in Node and in an isolated headless Chrome, logs differences, sends the Node result / on: only the isolated Chrome, no fallback to Node / off: Node only
LUNUC_MCP_OAUTH_REDIRECT_HOSTS --> comma list of hosts AI apps may connect to the MCP server with OAuth (e.g. claude.ai,claude.com), empty = every https host
LUNUC_ANONYMOUS_JSON_MAX_MB --> JSON body limit for anonymous requests and access tokens (default 30)


### robots.txt per host (hostrule `robots`)
`/robots.txt` is the template `static_template/robots.txt` (unless the hostrule maps its own file with `fileMapping`). The template gets `host`, the hostrule key `robots` and `languages` (hostrule `languages`, default `["de"]`; only these keys and `llms` of the hostrule reach the public templates). Language prefixes of `LANGUAGES` (buildconfig) the host doesn't offer are disallowed (`/en/`, `/fr/`, ...):

```json
"robots": {
  "disallowAll": true,
  "allow": ["/schule"],
  "disallow": ["/mietangebote?"],
  "extra": ["User-agent: GPTBot", "Disallow: /"],
  "sitemap": false
}
```

- `disallowAll`: `Disallow: /` instead of the default list (`/core/`, `/system/`, `/admin/`, `/en/`, ...). Hosts starting with `test.` or `demo.` always get it.
- `allow` / `disallow`: additional paths for `User-agent: *` (string or array).
- `extra`: raw lines added after the default group (own `User-agent` groups, `Crawl-delay`, ...).
- `sitemap: false`: no `Sitemap:` line.

Hosts with a private version (staging host) get `Disallow: /` from the server, independent of the template.

Editable in the admin page `system/hostrules` (tab with link preview and languages, card «Suchmaschinen (robots.txt)») by every user with rights on the domain, also as file `hostrules/<domain>/meta.json` in the export / import (admin > System > Export / Import, `lunuc pull` / `push`); `saveHostrule` (`api/util/hostruleEdit.mjs`) validates the rules (paths start with `/` or `*` without whitespace, extra lines only with known robots.txt fields or `#`).


### Prerendered pages for bots (hostrule `ssrQueryWhitelist`)
Bots get a page rendered on the server and cached per url in `server/cache/<host>/` (`CACHED_FILES_VALIDATION_TIME` 7 days, cleaned by the cronjob «System: Cleanup cached Browser SSR Files», max. 2 GB per host). Every query variant is its own page. `ssrQueryWhitelist` limits the parameters that count (`createCanonicalSsrQuery` in `server/util/index.mjs`): not set = all, `[]` = none (`/list?ort=x` renders and caches `/list`), `["page"]` = only `page`. Tracking parameters (utm, gclid, ...) never count. Editable in `system/hostrules` (card «Vorgerenderte Seiten für Suchmaschinen»). Never in `general.json`.


### Security

This framework uses the local and the session storage to cache data. Be aware of the vulnerability and make sure that sensitiv data never end up in the local storage.
