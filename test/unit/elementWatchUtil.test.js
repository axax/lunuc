import {isEagerImage, observeElement, preloadPriority} from '../../extensions/cms/util/elementWatchUtil.mjs'

// minimal IntersectionObserver: records the observed elements, trigger() calls the callback
class FakeIntersectionObserver {
    static instances = []

    constructor(callback, options) {
        this.callback = callback
        this.options = options
        this.targets = new Set()
        FakeIntersectionObserver.instances.push(this)
    }

    observe(target) {
        this.targets.add(target)
    }

    unobserve(target) {
        this.targets.delete(target)
    }

    trigger(target, isIntersecting = true) {
        this.callback([{target, isIntersecting}])
    }
}

describe('elementWatchUtil', () => {

    beforeAll(() => {
        global.IntersectionObserver = FakeIntersectionObserver
        global.window = global.window || {}
        window.innerHeight = 800
        window.innerWidth = 1200
    })

    it('shares one observer per option set and stops each observation on its own', () => {
        const target = {}, calls = []
        const stopA = observeElement(target, () => calls.push('a'), '10px', 0.5)
        const stopB = observeElement(target, () => calls.push('b'), '10px', 0.5)
        const stopC = observeElement({}, () => calls.push('c'), '20px', 0.5)
        const observers = FakeIntersectionObserver.instances.filter(o => o.options.rootMargin === '10px')
        expect(observers.length).toBe(1)
        expect(FakeIntersectionObserver.instances.some(o => o.options.rootMargin === '20px')).toBe(true)

        const observer = observers[0]
        observer.trigger(target)
        expect(calls).toEqual(['a', 'b'])

        // the element stays observed until its last callback is gone, stop twice is no problem
        stopA()
        stopA()
        expect(observer.targets.has(target)).toBe(true)
        observer.trigger(target)
        expect(calls).toEqual(['a', 'b', 'b'])
        stopB()
        expect(observer.targets.has(target)).toBe(false)
        observer.trigger(target)
        expect(calls).toEqual(['a', 'b', 'b'])
        stopC()
    })

    it('lets a callback stop its observation while the callbacks are called', () => {
        const target = {}, calls = []
        const stop = observeElement(target, () => {
            calls.push('first')
            stop()
        }, '30px')
        observeElement(target, () => calls.push('second'), '30px')
        const observer = FakeIntersectionObserver.instances.find(o => o.options.rootMargin === '30px')
        observer.trigger(target)
        observer.trigger(target)
        expect(calls).toEqual(['first', 'second', 'second'])
    })

    it('uses the default options', () => {
        observeElement({}, () => {})
        expect(FakeIntersectionObserver.instances.some(o => o.options.rootMargin === '0px 0px 0px 0px' && o.options.threshold === 0)).toBe(true)
    })

    it('renders an important image right away, also with a lazyImage placeholder', () => {
        const high = {fetchpriority: 'high'}
        expect(isEagerImage('SmartImage', high, {})).toBe(true)
        expect(isEagerImage('SmartImage', {fetchPriority: 'high'}, undefined)).toBe(true)
        expect(isEagerImage('SmartImage', {loading: 'eager'}, {if: true})).toBe(true)
        expect(isEagerImage('SmartImage', high, {if: true, lazyImage: {width: 928, height: 513}})).toBe(true)
        // other options, inline svgs, other elements and normal images behave as before
        expect(isEagerImage('SmartImage', high, {visibleClass: 'show'})).toBe(false)
        expect(isEagerImage('SmartImage', high, {waitVisible: true, lazyImage: {width: 10}})).toBe(false)
        expect(isEagerImage('SmartImage', {...high, inlineSvg: true}, {})).toBe(false)
        expect(isEagerImage('div', high, {})).toBe(false)
        expect(isEagerImage('SmartImage', {}, {})).toBe(false)
    })

    it('loads an image inside the viewport with high priority', () => {
        const entry = (top, height = 100) => ({intersectionRect: {top, bottom: top + height, left: 0, right: 100, width: 100, height}})
        expect(preloadPriority({fetchpriority: 'low'}, entry(0))).toBe('low')
        expect(preloadPriority({}, entry(0))).toBe('high')
        // only inside the rootMargin, clipped or forced visible without entry
        expect(preloadPriority({}, entry(900))).toBe('')
        expect(preloadPriority({}, entry(0, 0))).toBe('')
        expect(preloadPriority({}, undefined)).toBe('')
    })
})
