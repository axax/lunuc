/* Remove this this line if you don't want to support older browser such as IE 11 */
import 'gen/extensions-client'
import React from 'react'
import {createRoot} from 'react-dom/client'
import App from './components/App'
import config from 'gen/config-client'
import DomUtil from 'client/util/dom.mjs'
import Util from 'client/util/index.mjs'
import {unregisterAllServiceworker} from './util/serviceWorkerUtil.mjs'
import {client} from './middleware/graphql'

const hasStorageSupport = () => {
    try {
        localStorage.setItem('_', '_')
        localStorage.removeItem('_')
        return true
    } catch (e) {
        console.log('Your web browser does not support storing settings locally. In Safari, the most common cause of this is using "Private Browsing Mode". Some settings may not save or some features may not work properly for you.')
        return false
    }
}
_app_.noStorage = !hasStorageSupport()
// admin theme for CmsPages in an iframe of the admin (html[data-theme], --lunuc-* variables, see util/themeMode.mjs)
// themeMode.mjs is only needed in the admin context, so it is not part of the main bundle: the admin ui
// imports it itself, and here it is loaded on demand only if this window is an iframe of an admin window
// (same check as parentAdminWindow in themeMode.mjs)
const isAdminIframe = (() => {
    try {
        return !!window.parent && window.parent !== window &&
            window.parent.document.documentElement.hasAttribute('data-lunuc-admin')
    } catch (e) {
        // cross origin -> not admin context
        return false
    }
})()
// done is always called (also if the chunk could not be loaded), the page then renders without the admin theme
const loadThemeMode = (done) => {
    import(/* webpackChunkName: "thememode" */ './util/themeMode.mjs').then(m => {
        m.initThemeMode()
    }).catch(e => {
        console.warn('theme mode not loaded', e)
    }).then(done)
}

function addCanonicalTag(href) {
    DomUtil.createAndAddTag('link', 'head', {
        id: 'canonicalTag',
        rel: 'canonical',
        href
    },{ignoreIfExist:true})
}


function mainInit() {
    _app_.contextPath = ''
    _app_.user = {}
    if (!_app_.clientId) {
        _app_.clientId = Date.now().toString(36) + Math.random().toString(36).substring(2, 9)
    }
    // translation map
    _app_.tr = {}

    // override config
    if (_app_.languages) {
        config.LANGUAGES = _app_.languages
    }

    const LANGUAGES = config.LANGUAGES, DEFAULT_LANGUAGE = config.DEFAULT_LANGUAGE

    // add config to the global app object
    _app_.config = config

    let contextLanguage, loc = window.location, basePath,
        hasMultiLanguages = LANGUAGES && LANGUAGES.length > 1

    // IE11 fallback: location.origin is undefined there. Needed before anything else uses it
    // (redirects below, RouteHistory, ...) - do not remove while IE11 is supported
    if (!loc.origin) {
        loc.origin = loc.protocol + "//" + loc.hostname + (loc.port ? ':' + loc.port : '')
    }

    // remove double slashes
    const pathname = loc.pathname
    const cleanPathname = pathname.replace(/\/\/+/g, '/')
    if (cleanPathname !== pathname && loc.protocol !== 'file:') {
        window.location = loc.origin + cleanPathname + loc.search + loc.hash
        return
    }

    // context language
    // we expect the first part of the path to be the language when its length is 2
    contextLanguage = Util.setUrlContext(pathname)
    const basePathname = Util.removeTrailingSlash(contextLanguage ? pathname.substring(contextLanguage.length + 1) : pathname)
    basePath = basePathname + loc.search + loc.hash

    // if multi languages
    if (hasMultiLanguages) {
        // if lang is not set already
        if (!_app_.lang || LANGUAGES.indexOf(_app_.lang) < 0) {
            let lang

            if (contextLanguage) {
                lang = contextLanguage
            } else {
                if (_app_.detectLang && sessionStorage.getItem('detectedLang')==null) {
                    lang = (navigator.language || navigator.userLanguage).substr(0, 2)
                    sessionStorage.setItem('detectedLang', lang)
                }
                if (!lang || LANGUAGES.indexOf(lang) < 0) {
                    lang = _app_.defaultLang || DEFAULT_LANGUAGE
                }
            }
            _app_.lang = lang
        }

        if (!contextLanguage && DEFAULT_LANGUAGE !== _app_.lang && basePathname !== _app_.redirect404 && loc.protocol !== 'file:') {
            // add language to url and redirect
            window.location = loc.origin + '/' + _app_.lang + (basePath === '/' ? '' : basePath)
            return
        }
    } else {
        _app_.lang = DEFAULT_LANGUAGE
    }

    // soft 404 (see extensions/cms/util/redirect404.mjs): the server answered /404?from=... with a
    // 404 status code, now show the error page under the original url again
    if (pathname === _app_.redirect404 && loc.search) {
        try {
            const from = new URLSearchParams(loc.search).get('from')
            if (from && from.charAt(0) === '/' && from.charAt(1) !== '/' && from.indexOf('\\') < 0) {
                _app_.show404 = true
                // only for this url, a navigation to another page renders normally again
                _app_.show404Path = from.split(/[?#]/)[0]
                window.history.replaceState(window.history.state, '', from)
            }
        } catch (e) {
            // old browser or invalid url -> the error page stays under /404
        }
    }

    if (typeof window.CustomEvent === 'function') {
        // Dispatch the custom event on window
        window.dispatchEvent(new CustomEvent('appReady', {detail: {client}}))
    }

    if(_app_.renderApp !== false) {
        const root = createRoot(document.getElementById('app'))
        root.render(<App/>)
    }
    // from now on errors don't switch to the server side rendered page anymore (inline script in index.html)
    window.__lunucAppStarted = true


    document.documentElement.setAttribute('lang', _app_.lang)

    // set canonical link
    addCanonicalTag(loc.origin + (_app_.lang && _app_.lang !== DEFAULT_LANGUAGE?'/'+_app_.lang:'') + (basePath === '/' ? '' : basePath))

    if (hasMultiLanguages) {

        // set alternative language
        DomUtil.createAndAddTag('link', 'head', {
            rel: 'alternate',
            hreflang: 'x-default',
            href: loc.origin + (basePath === '/' ? '' : basePath)
        })
        for (let i = 0; i < LANGUAGES.length; i++) {
            const curLang = LANGUAGES[i]
            if(curLang !== DEFAULT_LANGUAGE) {
                DomUtil.createAndAddTag('link', 'head', {
                    rel: 'alternate',
                    hreflang: curLang,
                    href: loc.origin + '/' + curLang + (basePath === '/' ? '' : basePath)
                })
            }
        }
    }


    /* Notification.requestPermission(result => {
         console.log(result)
         if (result === 'granted') {
             navigator.serviceWorker.ready.then(registration => {
                 console.log(registration)
                 registration.showNotification('Vibration Sample', {
                     body: 'Buzz! Buzz!',
                     tag: 'vibration-sample'
                 });
             });
         }
     });*/

    /* Register serviceworker only on production. only works with https */
    if (_app_.installServiceWorker !== false && 'serviceWorker' in navigator) {
        console.log('Service Worker is supported')

        if ('PushManager' in window) {
            console.log('Push is supported')
            if (config.DEV_MODE || location.host.startsWith('localhost')) {
                unregisterAllServiceworker()
            } else {

                navigator.serviceWorker.register('/serviceworker.js?v=' + config.BUILD_NUMBER)
                    .then((swReg) => {
                        console.log('Service Worker is registered')
                        // tabs that stay open for days (admin, chat) only checked for a new worker
                        // on load: check again when the tab becomes visible, at most every 30 min
                        let lastUpdateCheck = Date.now()
                        document.addEventListener('visibilitychange', () => {
                            if (document.visibilityState === 'visible' && Date.now() - lastUpdateCheck > 30 * 60 * 1000) {
                                lastUpdateCheck = Date.now()
                                swReg.update().catch(() => {})
                            }
                        })
                        return swReg.update()
                    })
                    .catch(function (error) {
                        console.error('Service Worker Error', error)
                    })
            }
        } else {
            console.warn('Push is not supported')
        }

    } else {
        console.warn('Service Worker is not supported')
    }
}

if (window.__lunucIsolatedRender) {
    // mail templates rendered in an isolated headless chrome (extensions/cms/util/isolatedRender.mjs):
    // no app, only the renderer - in its own chunk
    import(/* webpackChunkName: "isolatedrender" */ './isolatedRender.js').then(m => m.init())
} else if (!window.LUNUC_PREPARSED) {
    const morePolyfill = !window.fetch || !window.AbortController || !window.Event || typeof String.prototype.replaceAll !== 'function'

    _app_.lacksBasicEs6 = morePolyfill && (() => {
        try {
            new Function('(a={x:1})=>{const {x}=a;let b={...a};}')
            return false
        } catch (err) {
            console.log(err)
            return true
        }
    })()

    _app_.lacksOptionalChaining = _app_.lacksBasicEs6 || (() => {
            try {
                new Function('window?.b')
                return false
            } catch (err) {
                console.log(err)
                return true
            }
        })()

   // _app_.lacksOptionalChaining = _app_.lacksBasicEs6 = true



    // ?lunucVersion=staging / =live: work in a version of the data (cookie) - before the first request.
    // util/dataVersion.mjs is not part of the main bundle: loaded only with the parameter, and only after the
    // polyfills (the chunk loading of webpack needs Promise). A version in the cookie alone is shown by
    // middleware/graphql.js as soon as the server answers with its header
    const start = () => {
        if (window.location.search.indexOf('lunucVersion=') < 0) {
            mainInit()
            return
        }
        import(/* webpackChunkName: "dataversion" */ './util/dataVersion.mjs')
            .then(m => m.applyVersionFromUrl())
            .catch(e => console.warn('data version not loaded', e))
            .then(mainInit)
    }

    let maxCounter = 0, counter = 0
    const onload = () => {
        counter++
        if (counter === maxCounter) {
            start()
        }
    }
    if (isAdminIframe) {
        // as before the theme is set before the page renders (no flash of the unthemed page)
        maxCounter++
        loadThemeMode(onload)
    }
    if (document.readyState === 'loading') {
        // This script is async: it can run while the html is still arriving (bundle from the cache or
        // preloaded with early hints, html in several network packets). The inline script with the
        // preloaded page data comes AFTER the script tag of the bundle and listens for 'appReady' -
        // if the app starts before that script has run, the event is missed, the data in the html is
        // never used and the page is requested once more. So wait until the html is parsed completely
        // (the rest of it is exactly the data the app needs to render).
        maxCounter++
        document.addEventListener('DOMContentLoaded', onload)
    }
    // ?v=: these files are cached for a year -> a new build must load the new version
    const loadScript = (file) => {
        maxCounter++
        DomUtil.addScript(file + '?v=' + config.BUILD_NUMBER, {
            async: true,
            onload,
            // a failed download never fires onload: start anyway instead of leaving the page empty.
            // If the app then fails before it has started, the inline script of index.html switches
            // to the server side rendered page
            onerror: () => {
                console.warn('could not load ' + file)
                onload()
            }
        })
    }
    if (morePolyfill) {
        loadScript('/polyfill/more.js')
        if (!window.Intl || !Intl.DateTimeFormat || !Intl.DateTimeFormat().resolvedOptions().timeZone) {
            loadScript('/polyfill/intl.js')
        }
    }
    if (_app_.lacksBasicEs6 || _app_.lacksOptionalChaining) {
        // transpiler for optional chaining / nullish coalescing and the toLegacyJs entry point
        loadScript('/legacyjs.js')
    }
    if (_app_.lacksBasicEs6) {
        // buble (ES6 -> ES5, 200kb) and acorn (115kb, parser for the async/await conversion in
        // legacyjs.js): only needed by browsers without basic ES6 support
        loadScript('/legacyjs-buble.js')
        loadScript('/legacyjs-acorn.js')
    }

    if (maxCounter === 0) {
        start()
    }
} else {
    window.__lunucAppStarted = true
    if (isAdminIframe) {
        loadThemeMode()
    }
}
