import React from 'react'
import Util from 'client/util/index.mjs'
import {isEagerImage, observeElement, preloadPriority} from '../util/elementWatchUtil.mjs'

// an image that has not loaded after this time is shown anyway (gifs can be shown before they are complete)
const IMAGE_LOAD_TIMEOUT_MS = 20000

class ElementWatch extends React.Component {
    static hasLoaded = {}
    static loadedSvgData = {}

    _isMounted = false
    _observed = []
    _timeouts = new Set()
    _image = null

    constructor(props) {
        super(props)
        this.state = ElementWatch.propsToState(props)
    }


    static getDerivedStateFromProps(nextProps, prevState) {
        if (prevState.oriSrc !== nextProps.eleProps.src ||
            (prevState.href !== nextProps?.jsonDom?.props?.location?.href)) {
            return ElementWatch.propsToState(nextProps, prevState)
        }
        // in edit mode the path (_key) can change without a remount (element inserted above):
        // the attribute data-element-watch-key must follow, otherwise two elements could share it
        if (prevState.key !== nextProps._key) {
            return {key: nextProps._key}
        }
        return null
    }

    static propsToState(props, state = {}) {
        const {tagName, eleProps, $observe, _key} = props

        let tagSrc, tagImg, isVideo = false
        if (tagName === 'SmartImage') {
            tagImg = Util.getImageObject(eleProps.src, eleProps.options)
            tagSrc = tagImg.src + (eleProps.inlineSvg ? '#inlinesvg' : '')
            isVideo = tagImg?.mimeType?.startsWith('video/')
        } else {
            tagSrc = eleProps.id || _key
        }

        const href = props?.jsonDom?.props?.location?.href
        const hasMadeVisibleClass = $observe.initialClass && $observe.visibleClass && href !== state.href

        if (hasMadeVisibleClass) {
            ElementWatch.hasLoaded[tagSrc] = false
        }

        const isAlreadyMadeVisible = state.madeVisible && tagName !== 'SmartImage' ? true : ElementWatch.hasLoaded[tagSrc]
        const eager = isEagerImage(tagName, eleProps, $observe)


        return {
            href,
            oriSrc: eleProps.src,
            tagSrc,
            tagImg,
            inViewport: false,
            inFlipMode: false,
            hasError: false,
            key: _key,
            eager,
            madeVisible: (isAlreadyMadeVisible && !hasMadeVisibleClass) || eager || (_app_.JsonDom.elementWatchForceVisible && !eleProps.inlineSvg),
            initialVisible: tagName === 'SmartImage' ? isVideo : !$observe.waitVisible
        }
    }

    componentDidUpdate(prevProps, prevState, snapshot) {

        if (prevState.tagSrc !== this.state.tagSrc || prevState.key !== this.state.key ||
            (!this.state.madeVisible && prevState.madeVisible) ||
            (prevProps.$observe.flipMode && this.state.madeVisible && !this.state.inFlipMode)) {
            this.initObserver()
        }
    }

    componentDidMount() {
        this._isMounted = true
        this.initObserver()
    }

    componentWillUnmount() {
        this._isMounted = false
        this.unobserveAll()
        this._timeouts.forEach(id => clearTimeout(id))
        this._timeouts.clear()
        if (this._image) {
            this._image.onload = this._image.onerror = null
            this._image = null
        }
    }

    // prevents setState calls from timers, image events and fetch callbacks
    // after the component has been unmounted
    setStateSafe(state) {
        if (this._isMounted) {
            this.setState(state)
        }
    }

    setTimeoutSafe(fn, delay) {
        const id = setTimeout(() => {
            this._timeouts.delete(id)
            fn()
        }, delay)
        this._timeouts.add(id)
        return id
    }

    initObserver() {
        const {tagSrc, eager} = this.state
        // an eager image is already rendered with its final src - nothing to observe
        if (!eager && (!tagSrc || !ElementWatch.hasLoaded[tagSrc])) {
            this.setTimeoutSafe(() => {
                this.addIntersectionObserver()
            }, 0)
        }
    }


    render() {
        const {initialVisible, madeVisible, inFlipMode, inViewport, hasError, tagImg, tagSrc, key} = this.state
        const {$observe, eleProps, eleType, jsonDom, c, $c, scope, tagName, _key} = this.props
        const observeBgImage = $observe.backgroundImage

        if (!initialVisible && !madeVisible && !observeBgImage && (!tagSrc || !ElementWatch.hasLoaded[tagSrc])) {

            let allClassNames = eleProps.className || ''
            if ($observe.initialClass) {
                allClassNames += ' ' + $observe.initialClass
            }

            if (tagName === 'SmartImage' && eleProps) {

                let tmpSrc

                const lazyImage = $observe.lazyImage,
                    o = eleProps.options
                const hasValidLazyImage = lazyImage && (lazyImage.width || lazyImage.height)

                let w, h
                if (o && o.resize && o.resize.width && o.resize.height) {
                    w = o.resize.width
                    h = o.resize.height
                } else if (eleProps.width && eleProps.height) {
                    w = eleProps.width
                    h = eleProps.height
                } else if (!hasValidLazyImage) {
                    const data = Util.getImageObject(eleProps.src)
                    if (data.width && data.height) {
                        w = data.width
                        h = data.height
                    }
                }
                if (hasValidLazyImage) {
                    tmpSrc = Util.getImageObject(eleProps.src, {
                        quality: lazyImage.quality || 25,
                        resize: {
                            width: lazyImage.width,
                            height: lazyImage.height
                        },
                        webp: true
                    })
                } else if (w && h) {
                    tmpSrc = Util.createDummySvg(w, h, o && o.dummyColor ? o.dummyColor : _app_.JsonDom.dummyImageColor)
                }

                if (tmpSrc) {
                    return React.createElement(
                        eleType,
                        {
                            width: w,
                            height: h,
                            ...eleProps,
                            className: allClassNames,
                            options: null,
                            src: tmpSrc,
                            // caption (metaValues.caption / captionFromName) from the real image, not from the placeholder
                            captionSrc: eleProps.src,
                            alt: (tagImg.alt || eleProps.alt),
                            'data-has-error': hasError,
                            'data-element-watch-key': key,
                            key
                        },
                        ($c ? null : jsonDom.renderPart(c, _key, scope))
                    )
                }

            }

            const propsToPass = {className: allClassNames, key}
            if ($observe.passProps) {
                Object.keys(eleProps).forEach(propKey => {
                    if (propKey.startsWith('data') || propKey == 'style') {
                        propsToPass[propKey] = eleProps[propKey]
                    }
                })
            }

            return <div data-element-watch-key={key} data-wait-visible={jsonDom.instanceId}
                        style={{
                            minHeight: eleProps.style && eleProps.style.minHeight ? eleProps.style.minHeight : '1rem',
                            minWidth: '1rem'
                        }} {...propsToPass}></div>
        } else {
            const newEleProps = Object.assign({}, eleProps, {
                key,
                'data-has-error': hasError,
                'data-made-visible': madeVisible,
                'data-element-watch': true
            })

            if (newEleProps.inlineSvg && ElementWatch.loadedSvgData[tagSrc]) {
                newEleProps.svgData = ElementWatch.loadedSvgData[tagSrc].data
            }
            if ($observe.initialClass || $observe.visibleClass) {
                newEleProps['data-element-watch-key'] = key
                if (!newEleProps.className) {
                    newEleProps.className = ''
                }
                // we change props here so components get updated
                if (madeVisible && $observe.visibleClass && (!inFlipMode || inViewport)) {
                    newEleProps.className += ' ' + $observe.visibleClass
                }
                if ($observe.initialClass) {
                    newEleProps.className += ' ' + $observe.initialClass
                }
            }
            if (observeBgImage && !madeVisible) {
                // set background image when element gets visible
                newEleProps.style = {backgroundImage: ''}
                newEleProps['data-element-watch-key'] = key
            }
            return React.createElement(
                eleType,
                newEleProps,
                ($c ? null : jsonDom.renderPart(c, _key, scope))
            )
        }
    }


    // all instances of the same svg share one request
    fetchSvg(ele) {
        const {tagSrc} = this.state

        if (!tagSrc) {
            return
        }
        let loadedSvgData = ElementWatch.loadedSvgData[tagSrc]
        if (!loadedSvgData) {
            loadedSvgData = ElementWatch.loadedSvgData[tagSrc] = {data: false}
            loadedSvgData.promise = fetch(tagSrc).then(response => response.text()).then(data => {
                loadedSvgData.data = data
                ElementWatch.hasLoaded[tagSrc] = true
            }).catch(error => {
                // removed, so a later mount can retry - the waiting instances stay hidden
                delete ElementWatch.loadedSvgData[tagSrc]
                console.warn('ElementWatch: unable to load inline svg', tagSrc, error)
                throw error
            })
        }
        const done = () => ele && ele.setAttribute('data-loading', false)
        loadedSvgData.promise.then(() => {
            done()
            this.setStateSafe({madeVisible: true})
        }, done)
    }


    // entry: IntersectionObserver entry that made the element visible (not set if forced visible)
    makeVisible(ele, entry) {
        const {tagSrc} = this.state
        const {$observe, eleProps, tagName, jsonDom} = this.props

        const madeVisibleDelay = (onVisible) => {
            this.setTimeoutSafe(() => {
                if (onVisible) {
                    onVisible()
                }
                this.setStateSafe({madeVisible: true})
            }, $observe.delay || 0)
        }
        // with waitVisible it is shown again on the next mount (the jsonDom.props.inEditor check
        // prevents flickering in the cms editor)
        const markLoaded = () => {
            if (tagSrc && (!$observe.waitVisible || jsonDom.props.inEditor)) {
                ElementWatch.hasLoaded[tagSrc] = true
            }
        }
        const loadingDone = () => ele.setAttribute('data-loading', false)

        if (this.state.initialVisible) {
            if ($observe.visibleClass) {
                madeVisibleDelay()
            }
        } else {
            ele.setAttribute('data-loading', true)
            if (tagName !== 'SmartImage') {
                markLoaded()
                madeVisibleDelay(loadingDone)
            } else if (eleProps.inlineSvg) {
                this.fetchSvg(ele)
            } else {
                const img = this._image = new Image()
                const priority = preloadPriority(eleProps, entry)
                if (priority) {
                    // before src - the request starts with it
                    img.setAttribute('fetchpriority', priority)
                }
                const cleanup = () => {
                    img.onerror = img.onload = null
                    this._image = null
                    loadingDone()
                }
                const timeout = this.setTimeoutSafe(() => {
                    cleanup()
                    this.setStateSafe({madeVisible: true})
                }, IMAGE_LOAD_TIMEOUT_MS)

                const onEnd = () => {
                    clearTimeout(timeout)
                    this._timeouts.delete(timeout)
                    cleanup()
                    markLoaded()
                    madeVisibleDelay()
                }
                img.onerror = () => {
                    this.setStateSafe({hasError: true})
                    onEnd()
                }
                img.onload = onEnd

                img.src = tagSrc
            }
        }
    }

    addIntersectionObserver() {
        if (!this._isMounted) {
            return
        }
        const {key, madeVisible} = this.state
        const {$observe} = this.props

        // drop observers of a previous run, otherwise they pile up on src changes
        this.unobserveAll()

        const eles = document.querySelectorAll(`[data-element-watch-key='${key}']`)
        eles.forEach(ele => {
            if (_app_.JsonDom.elementWatchForceVisible || !window.IntersectionObserver) {
                // without IntersectionObserver (old browsers) everything is shown right away
                this.makeVisible(ele)
            } else {
                const stop = observeElement(ele, (entry) => {
                    if ($observe.flipMode && madeVisible) {
                        this.setStateSafe({inFlipMode: true, inViewport: entry.isIntersecting})
                    } else if (entry.isIntersecting) {
                        stop()
                        this._observed = this._observed.filter(s => s !== stop)
                        this.makeVisible(ele, entry)
                    }
                }, $observe.rootMargin || undefined, $observe.threshold || undefined)
                this._observed.push(stop)
            }
        })
    }

    // _observed: functions that stop an observation (observeElement)
    unobserveAll() {
        this._observed.forEach(stop => stop())
        this._observed = []
    }
}


export default ElementWatch