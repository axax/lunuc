import React from 'react'
import Util from './index.mjs'

// cmd / ctrl / shift / alt click: the browser opens the link in a new tab, a new window ...
const isBrowserClick = e => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey

// props for an element that navigates without a page load but is still a real link (open in a new tab, copy ...).
// onClick is only called for a normal click, before the navigation
export const getLinkProps = (to, onClick) => ({
    href: Util.addUrlContext(to),
    onClick: e => {
        if (isBrowserClick(e)) return
        if (onClick) {
            onClick(e)
        }
        // another website: left to the browser
        if (!/^([a-z][a-z\d+.-]*:|\/\/)/i.test(to)) {
            e.preventDefault()
            _app_.history.push(to)
        }
    }
})

export const Link = ({to, href, target, onClick, ...rest}) => {
    const newHref = to || href
    return <a href={newHref} onClick={(e)=>{
        if(onClick){
            onClick(e)
        }
        if(newHref && target!=='_blank' && !e.isDefaultPrevented() && !isBrowserClick(e)) {
            _app_.history.push(newHref)
            e.preventDefault()
        }
    }} target={target} {...rest} />
}

export const Redirect = ({to, push}) => {
    if(_app_.ssr){
        return
    }
    if (/^(?:[a-z]+:)?\/\//i.test(to)){
        location.href = to
    }else {
        _app_.history.push(to, !push)
    }
    return
}

export class RouteHistory {
    _listeners = []
    _blocker = []
    _urlStack = [location.href.substring(location.origin.length)]
    location = window.location
    constructor() {
        window.addEventListener('popstate', event => {
            this._pushReplace(this.location.href.substring(this.location.origin.length),{ignoreState:true})
        })
    }

    _pushReplace = (url, {replace, ignoreState}) => {

        // for compatibility reason
        if (url.constructor === Object) {
            url = url.pathname
        }

        const contextLanguage = Util.setUrlContext(url)

        if(contextLanguage && _app_.lang !== contextLanguage) {
            console.log(`switch language from ${_app_.lang} to ${contextLanguage}`)
            _app_.lang = contextLanguage
            if(!Util.languagePath(contextLanguage)){
                // "/de" -> "/", an empty url would keep the current one
                url = url.substring(contextLanguage.length+1).replace(/^(?!\/)/, '/')
                _app_.contextPath = ''
            }
        }

        const newPath = Util.addUrlContext(url)

        if(this._callBlockers(newPath)) {
            const index = this._urlStack.indexOf(newPath)

            if(index===0){
                //ignore
                return
            }else if (index > 0) {
                this._urlStack.splice(index, 1);
            }

            this._urlStack.unshift(url)
            if (this._urlStack.length > 10) {
                this._urlStack = this._urlStack.slice(0, 9)
            }

            if (!ignoreState) {
                if (replace) {
                    window.history.replaceState({}, '', newPath)
                } else {
                    window.history.pushState({}, '', newPath)
                }
            }
            this._callListener()
        }
    }

    _callListener = () =>{
        this._listeners.forEach((fn)=>{
            fn()
        })
    }

    _callBlockers = (newPath) => this._blocker.every(fn => fn(newPath))

    // adds fn to the list, returns a function that removes it
    _register = (list, fn) => {
        list.push(fn)
        return () => {
            const idx = list.indexOf(fn)
            if (idx !== -1) {
                list.splice(idx, 1)
            }
        }
    }

    push = (path) => {
        this._pushReplace(path,{replace:false})

    }
    replace = (path) => {
        this._pushReplace(path, {replace:true})
    }

    listen = (fn) => this._register(this._listeners, fn)

    // same api as window.history - the router reacts via the popstate listener (blockers included)
    back = () => {
        window.history.back()
    }
    forward = () => {
        window.history.forward()
    }
    go = (delta) => {
        window.history.go(delta)
    }

    block = (fn) => this._register(this._blocker, fn)
}
