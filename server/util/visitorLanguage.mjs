import {getDynamicConfig} from '../../util/config.mjs'
import Util from '../../client/util/index.mjs'
import {WEB_PARSER_HEADER} from '../../api/constants/index.mjs'

const config = getDynamicConfig()

// typed url, bookmark, link of another site. Not a new visit: a click on "DE" (/) in the language switch must not
// lead back to /en, and a reload (Cache-Control) stays on the page. Browsers without Sec-Fetch-* (Safari < 16.4): referer
const isNewVisit = (headers, host) => {
    const site = headers['sec-fetch-site']
    return !headers['cache-control'] && !headers.pragma && (site ? site !== 'same-origin' :
        !headers.referer || headers.referer.split('/')[2]?.split(':')[0] !== host)
}

// language of the domain for a url without language: hostrule defaultLanguage, if it is one of several languages
export const getDefaultLanguage = hostrule => {
    const {languages, defaultLanguage} = hostrule || {}
    return languages && languages.length > 1 && languages.indexOf(defaultLanguage) >= 0 ? defaultLanguage : config.DEFAULT_LANGUAGE
}

/*
 Redirect of a url without language: on the start page to the first language of the browser (hostrule detectLang),
 otherwise to defaultLanguage. null = no redirect, the url is the page in DEFAULT_LANGUAGE. On a domain with another
 defaultLanguage every language has its path (Util.languagePath), there also DEFAULT_LANGUAGE is redirected (/de).

 No detection on other pages: a link to /foo (search engine, mail, return from a payment) means the page in the default
 language, /en/foo is the link to the english page

 Never for bots and for the prerendering (web2html.mjs, a chrome with english as its language), the client redirects
 them to defaultLanguage: they have to get the page in the language of the url
 */
export const getLanguageRedirect = (req, {parsedUrl, hostrule, host, isBot}) => {
    const languages = hostrule && hostrule.languages, {headers} = req, {pathname, search} = parsedUrl
    if (!languages || languages.length < 2 || isBot || headers[WEB_PARSER_HEADER] || req.method !== 'GET' ||
        (headers['sec-fetch-dest'] || 'document') !== 'document' || (headers.accept || '').indexOf('text/html') < 0 ||
        pathname === '/404' || pathname.indexOf('//') >= 0 ||
        Util.urlContext(pathname) || languages.indexOf(pathname.split('/')[1]) >= 0) {
        return null
    }
    const defaultLanguage = getDefaultLanguage(hostrule),
        detected = hostrule.detectLang && pathname === '/' && isNewVisit(headers, host) &&
            (headers['accept-language'] || '').trim().substring(0, 2).toLowerCase(),
        lang = languages.indexOf(detected) >= 0 ? detected : defaultLanguage

    if (lang === config.DEFAULT_LANGUAGE && lang === defaultLanguage) {
        return null
    }
    const path = Util.removeTrailingSlash(pathname)
    return '/' + lang + (path === '/' && !search ? '' : path) + (search || '')
}
