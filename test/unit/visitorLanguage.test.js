import {getDefaultLanguage, getLanguageRedirect} from '../../server/util/visitorLanguage.mjs'

const visit = {accept: 'text/html,*/*;q=0.8', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', 'accept-language': 'en-GB,en;q=0.9,de;q=0.8'}
const oldBrowser = {'sec-fetch-dest': undefined, 'sec-fetch-site': undefined}
const redirect = ({headers, rule, pathname = '/', search = '', isBot = false, method = 'GET'} = {}) => getLanguageRedirect(
    {method, headers: {...visit, ...headers}},
    {parsedUrl: {pathname, search}, hostrule: {languages: ['de', 'en'], detectLang: true, ...rule}, host: 'www.a.ch', isBot})

test('new visit of the start page: first language of the browser', () => {
    expect(redirect()).toBe('/en')
    expect(redirect({search: '?a=1'})).toBe('/en/?a=1')
    expect(redirect({headers: {'accept-language': 'de-CH'}})).toBe(null)
    expect(redirect({headers: {'accept-language': 'es'}})).toBe(null)
    expect(redirect({headers: {'accept-language': undefined}})).toBe(null)
    expect(redirect({headers: {'sec-fetch-site': 'cross-site'}})).toBe('/en')
    expect(redirect({headers: oldBrowser})).toBe('/en')
    expect(redirect({headers: {...oldBrowser, referer: 'https://www.google.com/'}})).toBe('/en')
})

test('language switch and reload: no detection', () => {
    expect(redirect({headers: {'sec-fetch-site': 'same-origin'}})).toBe(null)
    expect(redirect({headers: {'cache-control': 'max-age=0'}})).toBe(null)
    expect(redirect({headers: {...oldBrowser, referer: 'https://www.a.ch/en'}})).toBe(null)
})

test('other pages: no detection, a link to /foo means the default language', () => {
    ['/foo', '/foo/', '/foo/bar'].forEach(pathname => expect(redirect({pathname})).toBe(null))
    expect(redirect({pathname: '/foo/', search: '?a=1', rule: {defaultLanguage: 'en'}, headers: {'accept-language': 'de'}})).toBe('/en/foo?a=1')
})

test('defaultLanguage of the domain: every url without language is redirected', () => {
    const rule = {detectLang: false, defaultLanguage: 'en'}
    expect(redirect({rule, headers: {'accept-language': 'de'}})).toBe('/en')
    expect(redirect({rule, headers: {'sec-fetch-site': 'same-origin'}})).toBe('/en')
    expect(redirect({rule: {defaultLanguage: 'en'}, headers: {'accept-language': 'es'}})).toBe('/en')
    // "/" is not the german page there
    expect(redirect({rule: {defaultLanguage: 'en'}, headers: {'accept-language': 'de-CH'}})).toBe('/de')
    expect(redirect({rule: {detectLang: false, defaultLanguage: 'de'}})).toBe(null)
    expect(redirect({rule: {detectLang: false}})).toBe(null)
    ;['/en', '/de', '/de/foo'].forEach(pathname => expect(redirect({pathname, rule})).toBe(null))
    // languages of the domain only, "es" is not in buildconfig.json
    expect(redirect({rule: {languages: ['de', 'es'], defaultLanguage: 'es'}, pathname: '/es/foo'})).toBe(null)
})

test('getDefaultLanguage: only one of several languages, otherwise it would redirect endlessly', () => {
    expect(getDefaultLanguage({languages: ['de', 'en'], defaultLanguage: 'en'})).toBe('en')
    expect(getDefaultLanguage({languages: ['de', 'en'], defaultLanguage: 'fr'})).toBe('de')
    expect(getDefaultLanguage({languages: ['en'], defaultLanguage: 'en'})).toBe('de')
    expect(getDefaultLanguage({defaultLanguage: 'en'})).toBe('de')
    expect(getDefaultLanguage()).toBe('de')
})

test('left to the client: bots, prerendering, no page request, one language, url with language', () => {
    expect(redirect({isBot: true})).toBe(null)
    expect(redirect({headers: {'x-web-parser': 'true'}})).toBe(null)
    expect(redirect({headers: {'sec-fetch-dest': 'iframe'}})).toBe(null)
    expect(redirect({headers: {accept: '*/*'}})).toBe(null)
    expect(redirect({method: 'HEAD'})).toBe(null)
    expect(redirect({rule: {languages: ['de']}})).toBe(null)
    expect(redirect({rule: {languages: undefined}})).toBe(null)
    ;['/en', '/en/foo', '/de', '/404', '//evil.com'].forEach(pathname => expect(redirect({pathname})).toBe(null))
})
