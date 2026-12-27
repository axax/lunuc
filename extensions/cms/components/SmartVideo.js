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

 One IntersectionObserver for all videos (pool of elementWatchUtil.mjs). The ref is a callback with cleanup (React 19 / Preact 11),
 defined on module level so it stays the same function and runs once per video element.
*/

const videoRef = (video) => {
    if (!video) return
    // the muted attribute is not reliably set by react, without it autoplay is blocked
    video.muted = true
    let active = false
    const play = () => {
        if (!active) {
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
