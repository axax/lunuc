// Helpers of ElementWatch without React - testable on their own

// Shared IntersectionObserver pool.
// One observer instance per unique option set instead of one observer per watched
// element. Behaviour is identical, but memory and callback overhead is much lower
// on pages with many lazy loaded elements.
const observerPool = new Map()

const getPooledObserver = (rootMargin, threshold) => {
    const poolKey = rootMargin + '|' + threshold
    let pooled = observerPool.get(poolKey)
    if (!pooled) {
        const callbacks = new WeakMap()
        pooled = {
            callbacks,
            observer: new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    const targetCallbacks = callbacks.get(entry.target)
                    if (targetCallbacks) {
                        // copy, a callback may unobserve itself while iterating
                        Array.from(targetCallbacks).forEach(cb => cb(entry))
                    }
                })
            }, {rootMargin, threshold})
        }
        observerPool.set(poolKey, pooled)
    }
    return pooled
}

/**
 * Observe target with the pooled IntersectionObserver of rootMargin / threshold
 * @returns {Function} stops the observation (can be called more than once)
 */
export const observeElement = (target, callback, rootMargin = '0px 0px 0px 0px', threshold = 0) => {
    const pooled = getPooledObserver(rootMargin, threshold)
    let targetCallbacks = pooled.callbacks.get(target)
    if (!targetCallbacks) {
        targetCallbacks = new Set()
        pooled.callbacks.set(target, targetCallbacks)
    }
    targetCallbacks.add(callback)
    pooled.observer.observe(target)
    return () => {
        const current = pooled.callbacks.get(target)
        if (current && current.delete(callback) && current.size === 0) {
            pooled.callbacks.delete(target)
            pooled.observer.unobserve(target)
        }
    }
}

// An image that is marked as important (loading="eager" or fetchpriority="high") is rendered right
// away, like an image that has already been loaded before: no placeholder, no observer and no
// preloading with new Image(). So the browser requests it with the first render and with the
// priority set on the element.
// Only if no option of $observe is set apart from "if" and "lazyImage" - otherwise the element behaves
// as before. A lazyImage placeholder makes no sense for an important image: it would only delay the
// real image (and the request of the placeholder is canceled). The server preloads such an image as
// well (preloadLinks.mjs), assuming it is rendered right away.
const EAGER_IGNORED_OBSERVE_KEYS = ['if', 'lazyImage']
export const isEagerImage = (tagName, eleProps, $observe) =>
    tagName === 'SmartImage' && !eleProps.inlineSvg &&
    (eleProps.loading === 'eager' || eleProps.fetchpriority === 'high' || eleProps.fetchPriority === 'high') &&
    !Object.keys($observe || {}).some(key => EAGER_IGNORED_OBSERVE_KEYS.indexOf(key) < 0 && $observe[key])

// Is the element of an IntersectionObserver entry inside the viewport (not only inside the rootMargin)?
// intersectionRect already respects clipping by the parents (e.g. the hidden slides of a slider)
const isInViewport = (entry) => {
    const rect = entry && entry.intersectionRect
    return !!rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
        rect.top < window.innerHeight && rect.left < window.innerWidth
}

// Priority of the Image() that preloads a SmartImage: the fetchpriority of the element, otherwise
// "high" for an image inside the viewport. A detached Image() is requested with low priority, while
// the browser gives an <img> in the viewport high priority - and an image above the fold is
// usually the LCP element. Images that are only inside the rootMargin keep the default
export const preloadPriority = (eleProps, entry) =>
    eleProps.fetchpriority || eleProps.fetchPriority || (isInViewport(entry) ? 'high' : '')
