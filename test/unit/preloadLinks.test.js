import {
    componentFontCssUrls,
    findFontCssUrls,
    findTemplatePreloadLinks,
    fontPreloadLinks,
    mayContainPreloadLinks
} from '../../server/util/preloadLinks.mjs'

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
        expect(findTemplatePreloadLinks(smartImage({src: {_localized: true, de: media}}))).toEqual([])
        expect(findTemplatePreloadLinks({$for: {d: 'items', c: smartImage()}})).toEqual([])
        expect(findTemplatePreloadLinks({t: 'div', $is: 'false', c: [smartImage()]})).toEqual([])
    })

    it('preloads a responsive image per breakpoint with a media query', () => {
        const [links] = findTemplatePreloadLinks(smartImage({options: {resize: {responsive: true, width: 800, height: 400}}}))
        expect(links).toBe('<link rel="preload" as="image" href="/uploads/60570d30e7b556231a2a277a/-/cv-creator.png?width=720&amp;height=360" fetchpriority="high" media="(max-width: 720px)">' +
            '<link rel="preload" as="image" href="/uploads/60570d30e7b556231a2a277a/-/cv-creator.png?width=800&amp;height=400" fetchpriority="high" media="(min-width: 721px)">')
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
