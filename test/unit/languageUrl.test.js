/**
 * @jest-environment node
 */
import Util from '../../client/util/index.mjs'

// DEFAULT_LANGUAGE is "de" (buildconfig.json)
const open = (url, lang, defaultLang = 'de') => {
    global._app_ = {contextPath: '', lang, defaultLang}
    const [pathname, search] = url.split('?')
    global.window = {location: {pathname, search: search ? '?' + search : '', hash: ''}}
    Util.setUrlContext(pathname)
}
afterAll(() => {
    delete global._app_
    delete global.window
})

test('DEFAULT_LANGUAGE has no path', () => {
    open('/en/foo', 'en')
    expect(['de', 'en', undefined].map(Util.languagePath)).toEqual(['', '/en', ''])
    expect(Util.addUrlContext('/bar')).toBe('/en/bar')
    expect(Util.addUrlContext('?a=1')).toBe('/en?a=1')
    expect(Util.addUrlContext('/de/bar')).toBe('/de/bar')
    expect(Util.addUrlContext('https://a.ch')).toBe('https://a.ch')
    expect(Util.translateUrl('de')).toBe('/foo')
    open('/en', 'en')
    expect(Util.translateUrl('de')).toBe('/')
    open('/foo?a=1', 'de')
    expect(Util.addUrlContext('/bar')).toBe('/bar')
    expect(Util.translateUrl('en')).toBe('/en/foo?a=1')
    expect(Util.translateUrl('de')).toBe('/foo?a=1')
    // the german page under /de
    open('/de/foo', 'de')
    expect(_app_.contextPath).toBe('/de')
    expect(Util.addUrlContext('/bar')).toBe('/bar')
    Util.setUrlContext('/bar')
    expect(_app_.contextPath).toBe('')
})

test('domain with another defaultLanguage: every language has its path', () => {
    open('/de/foo', 'de', 'en')
    expect(['de', 'en', undefined].map(Util.languagePath)).toEqual(['/de', '/en', ''])
    expect(Util.addUrlContext('/bar')).toBe('/de/bar')
    Util.setUrlContext('/bar')
    expect(Util.addUrlContext('/bar')).toBe('/de/bar')
    expect(Util.translateUrl('en')).toBe('/en/foo')
    open('/en', 'en', 'en')
    expect(Util.translateUrl('de')).toBe('/de')
    expect(Util.addUrlContext('/bar')).toBe('/en/bar')
})
