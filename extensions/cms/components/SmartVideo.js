import React from 'react'
import {observeElement} from '../util/elementWatchUtil.mjs'

/*
 Video of SmartImage (background / slider videos: muted, looped, no controls).

 - loads and plays only while visible, hidden videos (e.g. other slides of a css slider, the
   IntersectionObserver respects the clipping of overflow:hidden) only load the poster
 - pauses when out of view again
 - on unmount (navigation to another page) the download is aborted: removing the element
   alone does not stop it, the source has to be removed and load() called
 - without IntersectionObserver (very old browsers): plays immediately
 - data-video-play="desktop" on an element around the video (option of the slider element): only the poster on small
   screens (css variable --breakpoint-mobile of the page, see cmsDefaults.mjs, otherwise 600px), with data saver or a slow connection (navigator.connection, Safari and Firefox don't have it) and if the
   visitor prefers reduced motion. The video is not loaded then. Not set (default): the video always plays

 One IntersectionObserver for all videos (pool of elementWatchUtil.mjs). The ref is a callback with cleanup (React 19 / Preact 11),
 defined on module level so it stays the same function and runs once per video element.
*/

const DEFAULT_BREAKPOINT = '600px'

const getMobileBreakpoint = (video) => {
    const value = (window.getComputedStyle(video).getPropertyValue('--breakpoint-mobile') || '').trim()
    // only a plain length works in a media query (no calc() or var())
    return /^[\d.]+(px|r?em)$/.test(value) ? value : DEFAULT_BREAKPOINT
}

const showPosterOnly = (video) => {
    if (!video.closest || !video.closest('[data-video-play="desktop"]')) return false
    const connection = navigator.connection
    return window.matchMedia(`(max-width: ${getMobileBreakpoint(video)}), (prefers-reduced-motion: reduce)`).matches ||
        (!!connection && (!!connection.saveData || /2g|3g/.test(connection.effectiveType)))
}

const videoRef = (video) => {
    if (!video) return
    // the muted attribute is not reliably set by react, without it autoplay is blocked
    video.muted = true
    let active = false
    const play = () => {
        if (!active) {
            if (showPosterOnly(video)) return
            active = true
            video.src = video.dataset.src
            video.preload = 'auto'
        }
        const promise = video.play()
        // e.g. autoplay not allowed (power saving mode) -> the poster stays
        if (promise && promise.catch) promise.catch(() => {})
    }
    const stop = window.IntersectionObserver ? observeElement(video, entry => {
        if (entry.isIntersecting) {
            play()
        } else if (active) {
            video.pause()
        }
    }, undefined, 0.01) : play()
    return () => {
        if (stop) {
            stop()
        }
        if (active) {
            try {
                video.pause()
                video.removeAttribute('src')
                video.load()
            } catch (e) {
            }
        }
    }
}

const SmartVideo = ({src, poster, width, height}) =>
    <video ref={videoRef}
           data-src={src}
           width={width} height={height}
           poster={poster}
           preload="none"
           loop muted playsInline/>

export default SmartVideo
