/**
 * Html dom helper methods
 */
import {propertyByPath} from './json.mjs'

const DomUtil = {
    removeElements(selector, butIds, container = document) {
        const addedElements = container.querySelectorAll(selector)
        if (addedElements) {
            for (let i = 0; i < addedElements.length; ++i) {
                const ele = addedElements[i]
                if (!butIds || butIds.indexOf(ele.id) < 0) {
                    ele.parentNode.removeChild(ele)
                }
            }
        }
    },
    addStyle(href, attrs, opts) {
        DomUtil.createAndAddTag('link', 'head', {
            type: 'text/css',
            rel: 'stylesheet',
            href, ...attrs
        }, opts)
    },
    addScript(src, attrs, opts) {
        DomUtil.createAndAddTag('script', 'head', {
            src, async: true, defer: true, ...attrs,
            onload: (e) => {
                if(e && e.target) {
                    e.target.setAttribute('loaded', true)
                }
                if(attrs && attrs.onload){
                    attrs.onload(e)
                }
            }
        }, opts)
    },
    noIndexNoFollow(){
        DomUtil.createAndAddTag('meta', 'head', {
            name: 'robots',
            content: 'noindex,nofollow',
            id: 'noIndexNoFollow'
        })
    },
    createAndAddTag(name, target, attrs, opts) {
        if (_app_.ssr) {
            //TODO: implmentation for server side rendering
            return
        }
        const doc = opts && opts.document ? opts.document : document
        let tag
        if (attrs.id) {
            tag = doc.getElementById(attrs.id)
        }
        if (!tag) {
            tag = doc.createElement(name)
        } else if (opts && opts.ignoreIfExist) {
            if (attrs.onload) {
                attrs.onload()
            }
            return
        }
        Object.keys(attrs).forEach(key => {
            if (key === 'data') {
                Object.keys(attrs[key]).forEach(dataKey => {
                    const value = attrs[key][dataKey]
                    if (value === undefined) {
                        delete tag.dataset[dataKey]
                    } else {
                        tag.dataset[dataKey] = value
                    }
                })
            } else if (key === 'async') {
                // as property: setAttribute can't turn it off, and a script created with
                // createElement is async by default. async=false -> executed in insertion order
                tag.async = !!attrs[key]
            } else if (key === 'style' && attrs[key].constructor === Object) {
                tag[key] = DomUtil.styleObjectToString(attrs[key])
            } else if (attrs[key]) {
                if (/^(innerHTML|innerText|textContent|onload|onerror)$/.test(key)) {
                    tag[key] = attrs[key]
                } else {
                    tag.setAttribute(key, attrs[key])
                }
            }
        })
        doc[target].appendChild(tag)
        return tag
    },
    styleObjectToString(style) {
        return Object.keys(style).map(key => `${key}:${style[key]};`).join('')
    },
    toES5: (code) => {
        if (code && _app_.toLegacyJs) {
            const startTime = new Date().getTime()
            const result = _app_.toLegacyJs(code)
            console.log(`Js to es5 in ${new Date().getTime() - startTime}ms for ${code.substring(0, 60)}...`)
            return result
        }
        return code
    },
    waitForElement: (selector, options) => {
        return new Promise((resolve, reject) => {

            try {
                const {all, timeout, resolveOnTimeout, callback} = options || {}
                const doc = (options && options.document) || document
                // null as long as there is no element
                const find = () => {
                    const el = all ? doc.querySelectorAll(selector) : doc.querySelector(selector)
                    return all && !el.length ? null : el
                }
                const el = find()
                if (el) {
                    return resolve(el)
                }
                const timer = timeout && setTimeout(() => {
                    observer.disconnect()
                    console.log('waitForElement timeout')
                    if (resolveOnTimeout) {
                        resolve()
                    }else{
                        reject(new Error('waitForElement timeout'))
                    }
                }, timeout)

                const observer = new MutationObserver(() => {
                    const el = find()
                    if (el) {
                        clearTimeout(timer)

                        resolve(el)
                        observer.disconnect()
                    }
                })

                if (callback) {
                    observer.callback = callback({observer})
                }

                observer.observe(doc, {
                    childList: true,
                    subtree: true
                })
            }catch (e) {
                console.log(e)
                reject(e)
            }
        })
    },
    waitForVariable: (name, obj = window) => {
        return new Promise(resolve => {

            const check = ()=>{
                const value = propertyByPath(name, obj )
                if(value){
                    resolve(value)
                }else {
                    setTimeout(check, 100)
                }
            }
            check()
        })
    }
}

export default DomUtil
