import {
    componentFontCssUrls,
    componentHeadInfo,
    findFontCssUrls,
    findTemplatePreloadLinks,
    fontPreloadLinks,
    limitTemplateLinks,
    mayContainPreloadLinks
} from '../../server/util/preloadLinks.mjs'
import Util from '../../client/util/index.mjs'

const media = {__typename: 'Media', _id: '60570d30e7b556231a2a277a', name: 'cv-creator.png', mimeType: 'image/png', alt: {de: 'CV'}}
const options = {quality: '85', resize: {width: '450', height: '300'}, webp: true}
const imageLink = '<link rel="preload" as="image" href="/uploads/60570d30e7b556231a2a277a/-/cv-creator.png?width=450&amp;height=300&amp;format=webp&amp;quality=85" fetchpriority="high">'
const smartImage = (p, extra) => ({t: 'SmartImage', p: {fetchpriority: 'high', src: media, options, ...p}, ...extra})

describe('preloadLinks', () => {

    beforeAll(() => {
        // the server process has an _app_ without config
        global._app_ = global._app_ || {start: new Date()}
    })

    it('preloads a SmartImage marked with fetchpriority high with the url the client requests', () => {
        expect(findTemplatePreloadLinks({t: 'div', c: [smartImage()]})).toEqual([imageLink])
        // media as json string (inline editor) and as array
        expect(findTemplatePreloadLinks([smartImage({src: JSON.stringify([media])})])).toEqual([imageLink])
        expect(findTemplatePreloadLinks(smartImage({fetchpriority: undefined, fetchPriority: 'high'}))).toEqual([imageLink])
    })

    it('ignores images that are not marked or whose url is only known in the browser', () => {
        expect(findTemplatePreloadLinks(smartImage({fetchpriority: undefined}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({src: '$.item{item.image}'}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({options: {resize: {width: '${width}'}}}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({options: {resize: 'auto'}}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({src: {...media, mimeType: 'video/mp4'}}))).toEqual([])
        expect(findTemplatePreloadLinks({$for: {d: 'items', c: smartImage()}})).toEqual([])
        expect(findTemplatePreloadLinks({t: 'div', $is: 'false', c: [smartImage()]})).toEqual([])
    })

    it('preloads a localized image only if every language gets the same image', () => {
        // DEFAULT_LANGUAGE is de: languages without a value fall back to it (_t)
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: [media]}}))).toEqual([imageLink])
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: media, en: [{...media, alt: {en: 'x'}}], fr: ''}}))).toEqual([imageLink])
        expect(findTemplatePreloadLinks(smartImage({src: JSON.stringify({_localized: true, de: [media]})}))).toEqual([imageLink])
        // another image for a language / no value for the fallback language / no image for a language
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: [media], en: [{...media, _id: 'x'}]}}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, en: [media]}}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: [media], en: []}}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: [{...media, mimeType: 'video/mp4'}]}}))).toEqual([])
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: '$.item{item.image}'}}))).toEqual([])
    })

    it('walks into a tag with a placeholder only in its classes', () => {
        expect(findTemplatePreloadLinks({t: "div${notouch?'.notouch':''}", c: [smartImage()]})).toEqual([imageLink])
        expect(findTemplatePreloadLinks({t: "div.page${x}", c: [smartImage()]})).toEqual([imageLink])
        expect(findTemplatePreloadLinks({t: "${tag}", c: [smartImage()]})).toEqual([])
        expect(findTemplatePreloadLinks({t: "$.item{item.link?'Link':'#'}", c: [smartImage()]})).toEqual([])
    })

    it('preloads a responsive image per breakpoint with a media query', () => {
        const [links] = findTemplatePreloadLinks(smartImage({options: {resize: {responsive: true, width: 800, height: 400}}}))
        expect(links).toBe('<link rel="preload" as="image" href="/uploads/60570d30e7b556231a2a277a/-/cv-creator.png?width=720&amp;height=360" fetchpriority="high" media="(max-width: 720px)">' +
            '<link rel="preload" as="image" href="/uploads/60570d30e7b556231a2a277a/-/cv-creator.png?width=800&amp;height=400" fetchpriority="high" media="(min-width: 721px)">')
    })

    it('gives a responsive image with an emptied width field the widths of the breakpoints, like the client', () => {
        // the editor saves an emptied field as ''
        const emptied = {resize: {responsive: true, width: '', height: ''}, webp: true}
        const links = findTemplatePreloadLinks(smartImage({options: emptied}))
        expect(links).toEqual(findTemplatePreloadLinks(smartImage({options: {resize: {responsive: true}, webp: true}})))

        const windowBefore = global.window
        try {
            for (const [innerWidth, width] of [[390, 720], [720, 720], [721, 1024], [1100, 1200], [1300, 1400], [2200, 1600]]) {
                global.window = {innerWidth}
                const {src} = Util.getImageObject(media, emptied)
                expect(src).toBe(`/uploads/60570d30e7b556231a2a277a/-/cv-creator.png?width=${width}&format=webp`)
                expect(links[0]).toContain(`href="${src.replace('&', '&amp;')}"`)
                // a filled in width is still the upper limit
                expect(Util.getImageObject(media, {resize: {responsive: true, width: '800'}}).src).toContain(`?width=${Math.min(width, 800)}`)
            }
        } finally {
            if (windowBefore) {
                global.window = windowBefore
            } else {
                delete global.window
            }
        }
    })

    it('takes static <link rel="preload|preconnect"> of the template into the head', () => {
        expect(findTemplatePreloadLinks({t: 'div', c: [{t: 'link', p: {rel: 'preload', as: 'image', fetchpriority: 'high', href: '/a.jpg?x=1&y=2'}}]}))
            .toEqual(['<link rel="preload" as="image" fetchpriority="high" href="/a.jpg?x=1&amp;y=2">'])
        expect(findTemplatePreloadLinks({t: 'link', p: {rel: 'preconnect', href: 'https://cdn.example.com', crossorigin: true, onLoad: 'x'}}))
            .toEqual(['<link rel="preconnect" href="https://cdn.example.com" crossorigin>'])
        expect(findTemplatePreloadLinks({t: 'link', p: {rel: 'stylesheet', href: '/a.css'}})).toEqual([])
        expect(findTemplatePreloadLinks({t: 'link', p: {rel: 'preload', as: 'image', href: '${data.image}'}})).toEqual([])
        expect(findTemplatePreloadLinks({t: 'link', p: {rel: 'preload', as: 'image', href: '/a.jpg" onload="x'}}))
            .toEqual(['<link rel="preload" as="image" href="/a.jpg&quot; onload=&quot;x">'])
    })

    it('preloads the first image of a slider marked with data-fetchpriority high', () => {
        // structure of the element slider (baseElements.mjs)
        const slider = (p, $set) => ({
            t: 'section', p: {'data-element-key': 'slider', 'data-fetchpriority': 'high', ...p},
            $set: [{key: '__sliderData', value: [{image: [media]}, {image: [{...media, _id: 'x'}]}], chunk: '1', ...$set}],
            c: [{t: 'ul', c: {$for: {$d: '__sliderData', s: 'slide', c: {t: 'li', c: [{$for: {$d: 'slide.data', s: 'item',
                c: {t: '#', c: [{t: 'div.slide-title', $is: 'true'}, {t: 'SmartImage', $is: 'true', p: {src: '$.item{_e(item.image)}', options}}]}}}]}}}}]
        })
        expect(findTemplatePreloadLinks(slider())).toEqual([imageLink])
        expect(findTemplatePreloadLinks(slider({'data-fetchpriority': ''}))).toEqual([])
        // random order: the first slide is only known in the browser
        expect(findTemplatePreloadLinks(slider({}, {chunkOptions: {randomize: '1'}}))).toEqual([])
        expect(findTemplatePreloadLinks(slider({}, {chunkOptions: {randomize: false}}))).toEqual([imageLink])
        expect(findTemplatePreloadLinks(slider({}, {value: [{image: [{...media, mimeType: 'video/mp4'}]}]}))).toEqual([])
        expect(findTemplatePreloadLinks(slider({}, {value: []}))).toEqual([])
    })

    it('returns at most 3 different links', () => {
        const images = [1, 2, 3, 4, 1].map(i => smartImage({src: `/img${i}.jpg`, options: undefined}))
        expect(findTemplatePreloadLinks(images).length).toBe(3)
        expect(findTemplatePreloadLinks([smartImage(), smartImage()])).toEqual([imageLink])
    })

    it('puts the links of the page before those of the components, at most 3', () => {
        expect(limitTemplateLinks(['a', 'b', 'a', 'c', 'd'])).toEqual(['a', 'b', 'c'])
        expect(limitTemplateLinks([])).toEqual([])
    })

    it('finds the links in the template of a component once per minute', () => {
        const key = 'www.example.com|site/layout-links-' + Date.now()
        const body = template => JSON.stringify({data: {cmsPage: {slug: 'site/layout', template: JSON.stringify(template)}}})
        const layout = {t: '#div', c: [{t: "div${notouch?'.notouch':''}", c: [{t: 'header', c: smartImage()}, {t: '$children'}]}]}
        expect(componentHeadInfo(key, Buffer.from(body(layout))).links).toEqual([imageLink])
        // changed text within the minute: the result found before is used
        expect(componentHeadInfo(key, body({t: 'div'})).links).toEqual([imageLink])
        expect(componentHeadInfo(key + '-none', body({t: 'div', c: smartImage({fetchpriority: undefined})})).links).toEqual([])
        expect(componentHeadInfo(key + '-invalid', '{"data":{"cmsPage":{"template":"{fetchpriority"}}}').links).toEqual([])
        expect(componentHeadInfo(key + '-text', 'fetchpriority').links).toEqual([])
    })

    it('detects templates that may contain links', () => {
        expect(mayContainPreloadLinks(JSON.stringify(smartImage()))).toBe(true)
        expect(mayContainPreloadLinks(JSON.stringify({t: 'link', p: {rel: 'preload'}}))).toBe(true)
        expect(mayContainPreloadLinks(JSON.stringify({t: 'SmartImage', p: {src: media}}))).toBe(false)
    })

    it('preloads google fonts imported in a style or in the json text of a cmsPage', () => {
        const url = 'https://fonts.googleapis.com/css2?family=Open+Sans:wght@300;400;600&display=swap'
        const style = `//!#Layout\n@import url('${url}');\nbody{font-family:'Open Sans'}`
        expect(findFontCssUrls(style)).toEqual([url])
        expect(findFontCssUrls(JSON.stringify({data: {cmsPage: {style: `@import url("${url}");`}}}))).toEqual([url])
        expect(findFontCssUrls(`@import "${url}";\n@import url(${url});`)).toEqual([url])
        expect(fontPreloadLinks([url, url])).toBe('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>' +
            '<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?family=Open+Sans:wght@300;400;600&amp;display=swap">')
        expect(fontPreloadLinks([])).toBe('')
    })

    it('ignores google fonts that are commented out or part of an expression', () => {
        const url = 'https://fonts.googleapis.com/css2?family=Lexend&display=swap'
        expect(findFontCssUrls(`/*@import url('${url}');*/`)).toEqual([])
        expect(findFontCssUrls(`/* old:\n@import url('${url}');\n*/`)).toEqual([])
        expect(findFontCssUrls(`//@import url('${url}');`)).toEqual([])
        expect(findFontCssUrls('${isLighthouse?"":"@import url(\'' + url + '\');"}')).toEqual([])
        expect(findFontCssUrls('body{color:red}')).toEqual([])
        expect(findFontCssUrls(undefined)).toEqual([])
    })

    it('scans the text of a component only once per minute', () => {
        const url = 'https://fonts.googleapis.com/css2?family=Lato&display=swap'
        const key = 'www.example.com|site/layout-' + Date.now()
        expect(componentFontCssUrls(key, `@import url('${url}');`)).toEqual([url])
        // changed text within the minute: the urls found before are used
        expect(componentFontCssUrls(key, 'body{}')).toEqual([url])
        expect(componentFontCssUrls(key + '-other', 'body{}')).toEqual([])
        // the json text of the api response as bytes (parseAndSendFile)
        expect(componentFontCssUrls(key + '-bytes', Buffer.from(JSON.stringify({data: {cmsPage: {style: `@import url('${url}');`}}})))).toEqual([url])
    })
})
