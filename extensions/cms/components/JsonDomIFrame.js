import React, {useState, useEffect, useRef} from 'react'
import DomUtil from '../../../client/util/dom.mjs'
import config from 'gen/config-client'
import {getGraphQlWsUrl, getGraphQlUrl} from '../../../client/middleware/graphql'
import {addPageResources} from '../util/pageResources'

const noop = () => {
}

// the page uses components that only exist in the admin (see addAdminComponents in client-admin.js):
// without them e.g. an AdminSelect is an unknown tag and its options are shown as plain text
const ADMIN_COMPONENT_RE = /"t"\s*:\s*"(?:Admin[A-Z]|DrawerLayout|TypesContainer)/

/*
 * Renders a JsonDom in an iframe (own document, own styles). The bundle is loaded once per iframe,
 * a new jsonDom (e.g. another revision) is rendered into the same document - no reload, the scroll
 * position stays.
 */
const JsonDomIFrame = ({
                           jsonDom,
                           ...props
                       }) => {
    const [contentRef, setContentRef] = useState(null)
    const latestJsonDom = useRef(jsonDom)
    const loadedWin = useRef(null)
    const instance = useRef({count: 0})
    latestJsonDom.current = jsonDom

    // once needed they stay: they have to be registered before the first page is rendered,
    // so the iframe only starts again (key) when a later version is the first one that uses them
    const adminComponents = useRef(false)
    if (!adminComponents.current) {
        adminComponents.current = ADMIN_COMPONENT_RE.test(jsonDom.template || '')
    }

    const renderJsonDom = (win) => {
        const current = latestJsonDom.current, last = instance.current
        // style and script are only applied when a JsonDom is mounted: a new instance when they differ
        if (last.style !== current.style || last.script !== current.script) {
            last.style = current.style
            last.script = current.script
            last.count++
        }
        const scrollY = win.scrollY
        win._app_.JsonDom.render({...current, key: 'v' + last.count, adminComponents: adminComponents.current})
        if (scrollY) {
            win.requestAnimationFrame(() => win.scrollTo(0, scrollY))
        }
    }

    // load the bundle once the iframe exists
    useEffect(() => {
        const win = contentRef && contentRef.contentWindow
        loadedWin.current = null
        if (!win || !win.document || !win.document.body) {
            return
        }
        win._app_ = {
            start: new Date(),
            renderApp: false,
            installServiceWorker: false,
            graphqlOptions: {
                url: getGraphQlUrl(),
                wsUrl: getGraphQlWsUrl()
            },
            // there is no App in the iframe that shows messages
            dispatcher: {dispatch: noop, setUser: noop, addError: noop, addNotification: noop},
            history: jsonDom.history
        }
        if (jsonDom.resources) {
            addPageResources(jsonDom.resources, {document: win.document})
        }
        DomUtil.addScript(`/main.bundle.js?v=${config.BUILD_NUMBER}`, {
            id: 'main',
            onload: () => {
                if (!win._app_.JsonDom) {
                    return
                }
                const start = () => {
                    loadedWin.current = win
                    renderJsonDom(win)
                    win.document.addEventListener('click', (e) => {
                        e.stopPropagation()
                        e.preventDefault()
                    })
                }
                // in an admin iframe the bundle initializes asynchronously (theme mode is loaded first),
                // _app_.config etc. only exist after 'appReady' - rendering before that fails
                if (win._app_.config) {
                    start()
                } else {
                    win.addEventListener('appReady', start, {once: true})
                }
            }
        }, {ignoreIfExist: true, document: win.document})
    }, [contentRef])

    // render a changed jsonDom into the already loaded document
    useEffect(() => {
        const win = loadedWin.current
        if (win && win._app_ && win._app_.JsonDom) {
            renderJsonDom(win)
        }
    }, [jsonDom])

    return <iframe {...props} key={adminComponents.current ? 'admin' : 'page'} ref={setContentRef}/>
}


export default JsonDomIFrame
