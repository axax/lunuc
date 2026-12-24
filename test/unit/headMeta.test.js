import {addHeadTags, applyNonce, getPageMeta, prepareHead} from '../../server/util/headMeta.mjs'

const TEMPLATE = '<html><head><title>Template</title>\n<meta name="description" content="old">\n<meta property="og:title" content="old">\n<script>a()</script><script async src="/b.js"></script></head><body><script nonce="x">c()</script></body></html>'
const share = {title: 'Domain', description: 'Domain text', image: '/uploads/1/-/a.png'}
const cmsPage = {name: {__typename: 'LocalizedString', de: 'FAQ', en: null}, description: {__typename: 'LocalizedString', de: 'Page text'}}

const render = ({template = TEMPLATE, page = cmsPage, shareMeta = share, pathname = '/faq', author, tags, nonce, lang = 'de'} = {}) => {
    const head = prepareHead(template, {author, hasShareMeta: !!shareMeta})
    return addHeadTags(applyNonce(head, nonce), {
        page: getPageMeta(page, lang), share: shareMeta, isEntryUrl: pathname.indexOf('/-/') >= 0,
        hasDescription: head.hasDescription, origin: 'https://a.ch', pathname, tags
    })
}
const all = (html, name) => (html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`, 'g')) || []).map(m => m.split('content="')[1].slice(0, -1))

describe('headMeta', () => {

    it('writes title and description of the page, each tag once', () => {
        const html = render()
        expect(html).toContain('<title>FAQ</title>')
        ;['description', 'og:description', 'twitter:description'].forEach(name => expect(all(html, name)).toEqual(['Page text']))
        ;['og:title', 'twitter:title'].forEach(name => expect(all(html, name)).toEqual(['FAQ']))
        expect(all(html, 'og:url')).toEqual(['https://a.ch/faq'])
        expect(all(html, 'og:image')).toEqual(['https://a.ch/uploads/1/-/a.png'])
    })

    it('uses the values of the domain for a page without own values and without a page', () => {
        [{name: null, description: {}}, null, undefined].forEach(page => {
            const html = render({page: page === undefined ? null : page})
            expect(html).toContain('<title>Domain</title>')
            expect(all(html, 'description')).toEqual(['Domain text'])
            expect(all(html, 'og:title')).toEqual(['Domain'])
        })
    })

    it('domain without link preview: only title and description, no og tags', () => {
        const html = render({shareMeta: null, template: '<html><head></head></html>'})
        expect(html).toBe('<html><head><title>FAQ</title>\n<meta name="description" content="Page text">\n</head></html>')
        expect(all(render({shareMeta: null}), 'description')).toEqual(['Page text'])
        // nothing to write: the template stays as it is
        expect(render({shareMeta: null, page: null})).toBe(TEMPLATE)
        expect(render({shareMeta: null, page: {name: {de: ''}}})).toBe(TEMPLATE)
    })

    it('url of an entry: the name of the template page is not the title', () => {
        const html = render({pathname: '/produkt/-/lampe'})
        expect(html).toContain('<title>Domain</title>')
        expect(all(html, 'og:title')).toEqual(['Domain'])
    })

    it('takes the language of the request, or the only one returned', () => {
        const page = {name: {de: 'Haus', en: 'House'}}
        expect(render({page, lang: 'en'})).toContain('<title>House</title>')
        expect(render({page: {name: {__typename: 'LocalizedString', fr: 'Maison'}}})).toContain('<title>Maison</title>')
    })

    it('escapes values and inserts $ patterns literally', () => {
        const html = render({page: {name: {de: 'A & B </title><script>x</script> $& $1'}, description: {de: 'say "hi"\n  <b> $\' $$'}}})
        expect(html).toContain('<title>A &amp; B &lt;/title&gt;&lt;script&gt;x&lt;/script&gt; $&amp; $1</title>')
        expect(all(html, 'description')).toEqual(['say &quot;hi&quot; &lt;b&gt; $\' $$'])
    })

    it('ignores texts with expressions', () => {
        expect(render({page: {name: {de: '${data.title}'}, description: {de: 'x ${data.y}'}}})).toContain('<title>Domain</title>')
    })

    it('fills the title placeholder of the template', () => {
        const template = '<html><head><title><%=pageTitle%> | A</title></head></html>'
        expect(render({template})).toContain('<title>FAQ | A</title>')
        expect(render({template, page: null})).toContain('<title>Domain | A</title>')
        expect(render({template, page: null, shareMeta: null})).toContain('<title> | A</title>')
    })

    it('adds the nonce only to scripts of the template without one', () => {
        const html = render({nonce: 'n1', page: {name: {de: '<script>'}}})
        expect(html.match(/<script nonce="n1"/g)).toHaveLength(2)
        expect(html).toContain('<script nonce="x">c()')
        expect(html.match(/<script/g)).toHaveLength(3)
        expect(render()).not.toContain('n1')
    })

    it('author and further tags', () => {
        const html = render({author: 'A "B"', template: '<html><head><meta name="author" content="old"></head></html>', tags: '<link rel="preload" href="/x">'})
        expect(all(html, 'author')).toEqual(['A &quot;B&quot;'])
        expect(html).toContain('<link rel="preload" href="/x"></head>')
    })
})
