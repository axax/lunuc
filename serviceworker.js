// Names of the two caches used in this version of the service worker.
// Change to vxxx, etc. when you update any of the local resources, which will
// in turn trigger the install event again.
const PRECACHE = 'precache-v${BUILD_NUMBER}'
const RUNTIME = 'runtime-v${BUILD_NUMBER}'

// A list of local resources we always want to be cached.
const PRECACHE_URLS = [
    'main.bundle.js?v=${BUILD_NUMBER}',
    'manifest.json?v=${BUILD_NUMBER}'
]

// Cross-origin requests (fonts, CDNs) are not handled: loaded via <link>/<script>/<img> they are
// opaque (no-cors, status 0) and were never cached anyway - the browser's HTTP cache handles them.

// Only these urls are served cache-first: their content never changes under the same url.
// Everything else (CMS resources, files in static/ or hostrule paths, other GET endpoints)
// is left to the browser's HTTP cache (ETag/304) - otherwise a change made without a new
// build would not reach the clients until the next deploy.
const isImmutable = (url) =>
    /[.][0-9a-f]{8}[.]bundle[.]js$/.test(url.pathname) || // content-hashed chunks
    url.searchParams.get('v') === '${BUILD_NUMBER}' // files versioned with the current build

// errors (quota, ...) must not break the response
const putInCache = (req, response) =>
    caches.open(RUNTIME).then((cache) => cache.put(req, response)).catch((e) => console.warn(e))

const SHARE_TARGET_PATH = '/share-target', SHARE_TARGET_CACHE = 'share-target'

const receiveShare = async (req) => {
    try {
        const form = await req.formData()
        // only the last share is kept
        await caches.delete(SHARE_TARGET_CACHE)
        const cache = await caches.open(SHARE_TARGET_CACHE)
        const files = form.getAll('files').filter(f => f && typeof f !== 'string' && f.size > 0)
        const meta = {title: form.get('title') || '', text: form.get('text') || '', url: form.get('url') || '', files: []}
        await Promise.all(files.map((f, i) => {
            const key = SHARE_TARGET_PATH + '/file/' + i
            meta.files.push({key, name: f.name, type: f.type})
            return cache.put(key, new Response(f, {headers: {'Content-Type': f.type || 'application/octet-stream'}}))
        }))
        await cache.put(SHARE_TARGET_PATH + '/meta', new Response(JSON.stringify(meta), {headers: {'Content-Type': 'application/json'}}))
    } catch (e) {
        console.warn('share target', e)
    }
    return Response.redirect('/#share', 303)
}

// The install handler takes care of precaching the resources we always need.
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(PRECACHE).then(async (cache) => {
            // allSettled instead of addAll: a single failing URL (e.g. a new
            // bundle not yet uploaded during the deploy window) must not abort
            // the whole installation.
            // cache: 'no-cache': never take a copy from the HTTP cache without asking the server. The page
            // has just loaded the main bundle, so the answer is a 304 instead of a second download. A file
            // that has changed in the meantime has another ETag and is loaded again
            await Promise.allSettled(PRECACHE_URLS.map(url => cache.add(new Request(url, {cache: 'no-cache'}))))
        }).then(() => self.skipWaiting())
    )
})

// remove old cache if any
self.addEventListener('activate', (event) => {
    const expectedCaches = [PRECACHE, RUNTIME, SHARE_TARGET_CACHE]
    event.waitUntil((async () => {
        const cacheNames = await caches.keys()

        await Promise.all(cacheNames.map(async (cacheName) => {
            if (!expectedCaches.includes(cacheName)) {
                await caches.delete(cacheName)
                console.log('cache key ' + cacheName + ' deleted')
            }
        }))

        // Navigation preload: the browser starts the request of a page load in parallel to
        // booting the worker, instead of waiting for fetch() in the fetch handler
        if (self.registration.navigationPreload) {
            await self.registration.navigationPreload.enable()
        }

        // No clients.claim(): pages without a worker stay uncontrolled until reload.
        // Note: skipWaiting() above already moves pages controlled by the old worker
        // to this one.
    })())
})

// The fetch handler serves responses for same-origin resources from a cache.
// If no response is found, it populates the runtime cache with the response
// from the network before returning it to the page.
self.addEventListener('fetch', event => {
    const req = event.request

    if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') {
        return
    }

    // req.url is always absolute, so compare against the pathname.
    const { pathname } = new URL(req.url)
    if (pathname === '/graphql' || pathname.startsWith('/uploads/') || pathname.startsWith('/lunucapi/')) {
        return
    }

    // Web Share Target (manifest share_target, see system/hostrules): keep the shared data
    // in a cache and open the start page with #share - the page (e.g. the messenger) takes it from there
    if (req.method === 'POST' && pathname === SHARE_TARGET_PATH) {
        event.respondWith(receiveShare(req))
        return
    }

    // Only handle same-origin GET requests.
    if (req.method !== 'GET') {
        return
    }
    if (!req.url.startsWith(self.location.origin + '/')) {
        return
    }

    // Navigation / HTML documents: network-first so new deploys are picked up
    // immediately. Fall back to the cache only when offline.
    if (req.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                // response of the navigation preload (see activate), if enabled
                const response = (await event.preloadResponse) || await fetch(req)
                if (response.status === 200 && !response.headers.has('x-no-serviceworker-cache')) {
                    // waitUntil: keep the worker alive until the cache write is done
                    event.waitUntil(putInCache(req, response.clone()))
                }
                return response
            } catch (e) {
                // offline: always resolve to a Response, never undefined.
                const cached = await caches.match(req)
                return cached || Response.error()
            }
        })())
        return
    }

    // Not immutable: don't intercept, the browser's HTTP cache handles it.
    if (!isImmutable(new URL(req.url))) {
        return
    }

    // Immutable urls (content-hashed chunks, versioned build files): cache-first.
    event.respondWith(
        caches.match(req).then((resp) => {
            if (resp && !resp.redirected) {
                return resp
            }
            return fetch(req).then((response) => {
                if (response.status === 200 && !response.headers.has('x-no-serviceworker-cache')) {
                    // waitUntil: keep the worker alive until the cache write is done
                    event.waitUntil(putInCache(req, response.clone()))
                }
                return response
            }).catch((error) => {
                // Must return a Response, otherwise respondWith throws
                // "Failed to convert value to 'Response'".
                console.log(error)
                return Response.error()
            })
        })
    )
})
/*
 * Web push (extensions/push). The payload is the notification as JSON:
 * {title, body, url, icon, badge, image, tag, renotify, silent, requireInteraction, skipIfFocused, data}
 * skipIfFocused: not shown while a window showing the url (or a sub path of it; a string = that
 * path prefix instead) has the focus - the page then shows the news itself.
 */
self.addEventListener('push', event => {
    let n = {}
    try {
        n = event.data ? event.data.json() : {}
    } catch (e) {
        n = {body: event.data ? event.data.text() : ''}
    }
    event.waitUntil((async () => {
        if (n.skipIfFocused) {
            const prefix = n.skipIfFocused === true ? n.url : n.skipIfFocused
            const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true})
            if (prefix && windows.some(c => c.focused && new URL(c.url).pathname.indexOf(prefix) === 0)) {
                return
            }
        }
        await self.registration.showNotification(n.title || self.location.hostname, {
            body: n.body,
            icon: n.icon || '/favicon-192x192.png',
            badge: n.badge,
            image: n.image,
            tag: n.tag,
            renotify: !!n.tag && n.renotify !== false,
            silent: !!n.silent,
            requireInteraction: !!n.requireInteraction,
            data: {...(n.data || {}), url: n.url}
        })
    })())
})

// Click on a notification of the service worker (web push, or pages on Android, where a page
// can't create notifications itself): focus an open window and show the url of the
// notification (options.data.url) there, otherwise open a new window.
self.addEventListener('notificationclick', event => {
    event.notification.close()
    const url = event.notification.data && event.notification.data.url
    event.waitUntil((async () => {
        const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true})
        const target = url ? new URL(url, self.location.origin) : null
        const pathOf = c => {
            try {
                return new URL(c.url).pathname
            } catch (e) {
                return ''
            }
        }
        // a window that already shows the page of the notification first (several lunuc apps of the
        // same origin share this service worker - another app must not be navigated client-side)
        const client = (target && windows.find(c => pathOf(c) === target.pathname)) ||
            windows.find(c => c.focused) || windows.find(c => 'focus' in c)
        if (client) {
            await client.focus().catch(() => {})
            if (!target) return
            if (pathOf(client) === target.pathname) {
                // same page: handled without a reload (extensions/push/client.js)
                client.postMessage({type: 'lunuc-push-navigate', url})
            } else if (client.navigate) {
                // another page: loaded completely (a client-side switch from another app showed
                // "page does not exist")
                await client.navigate(target.href).catch(() => self.clients.openWindow && self.clients.openWindow(target.href))
            } else if (self.clients.openWindow) {
                await self.clients.openWindow(target.href)
            }
        } else if (target && self.clients.openWindow) {
            await self.clients.openWindow(target.href)
        }
    })())
})
