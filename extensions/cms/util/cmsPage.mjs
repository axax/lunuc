import GenericResolver from '../../../api/resolver/generic/genericResolver.mjs'
import Util from '../../../api/util/index.mjs'
import DomAdminUtil from '../../../client/util/domAdmin.mjs'
import {getHostFromHeaders} from '../../../util/host.mjs'
import Cache from '../../../util/cache.mjs'
import {preprocessCss} from './cssPreprocessor.mjs'
import {getBestMatchingHostRule} from '../../../util/hostrules.mjs'
import Hook from '../../../util/hook.cjs'
import {checkCachedPage, markPageAsChecked} from './cachedPageCheck.mjs'


const slugContextCacheKeyPart = (hostrule) => {
    if (!hostrule) {
        return ''
    }
    const fallback = hostrule.slugFallback
    const extra = fallback && fallback.constructor === Object && Array.isArray(fallback.slugContexts)
        ? fallback.slugContexts.join(',') : ''
    if (!hostrule.slugContext && !extra) {
        return ''
    }
    const fallbackDefault = fallback === true || !!(fallback && fallback.default === true)
    const noSharedPages = !!(fallback && fallback.sharedPages === false)
    return '-ctx:' + (hostrule.slugContext || '') + (extra ? '+' + extra : '') + (fallbackDefault ? '+fb' : '') + (noSharedPages ? '-shared' : '')
}

// _version: a page of a version of the data (/@staging/<slug>) - cached apart from the live page
// (the cache of a request in a version has its own namespace as well, see util/cache.mjs)
export const getCmsPageCacheKey = ({_version, slug, host, inEditor, hostrule, includeNonPublic}) => {
    return 'cmsPage-' + (_version ? _version + '-' : 'live-') + slug +
        (host ? '-' + host : '') +
        (inEditor ? '-inEditor' : '') +
        (hostrule && hostrule.host ? '-' + hostrule.host : '') +
        // The slug candidates depend on the slugContext (and the extra slugFallback contexts) of
        // the hostrule. Without them in the key a page resolved before the context was set or
        // changed in system/hostrules was still served from the cache (up to 24h).
        slugContextCacheKeyPart(hostrule) +
        // A request that may see non-public pages runs a different match, so it
        // must not share an entry with an anonymous one. Without this a negative
        // entry cached by a visitor (or a bot) hides an unpublished page from an
        // editor for the whole negative TTL.
        // Appended AFTER the slug on purpose: cache invalidation in
        // ../server.mjs uses Cache.clearStartWith() on the
        // 'cmsPage-<version>-<slug>' prefix, which keeps matching this way.
        (includeNonPublic ? '-nonpublic' : '')
}

/**
 * prefixes to clear after a page of the given version changed: its own entries and the ones of the live
 * version (the changed version can be the live one, which visitors request without _version)
 */
export const getCmsPageCacheClearKeys = ({_version, slug}) => {
    const keys = [getCmsPageCacheKey({_version, slug})]
    if (_version) {
        keys.push(getCmsPageCacheKey({slug}))
    }
    return keys
}

function pathMatches(path, pathPatterns) {
    return pathPatterns.some(pattern => {
        if (pattern.endsWith('*')) {
            const prefix = pattern.slice(0, -1) // remove trailing '*'
            return path.startsWith(prefix)
        }
        return path === pattern // exact match if no '*'
    })
}

// Shared pages of lunuc, found on every host - also with a slugContext (customer domains): the apps
// (system/*, e.g. /[admin]/system/network/info) and the components they include (core/*, e.g. core/media-picker).
// Pages of the slugContext still come first; a hostrule can turn it off with slugFallback.sharedPages: false
const SHARED_PAGE_PATTERNS = ['system/*', 'core/*']

const trimSlashes = s => (s || '').replace(/^\/+|\/+$/g, '')

// compiled slugMapping per hostrule object (hostrules are reloaded as new objects on change)
const slugMappingCache = new WeakMap()

function compileSlugMapping(slugMapping) {
    let compiled = slugMappingCache.get(slugMapping)
    if (!compiled) {
        compiled = {exact: new Map(), prefixes: []}
        for (const [from, to] of Object.entries(slugMapping)) {
            if (typeof to !== 'string') {
                console.warn(`slugMapping: target for "${from}" must be a string - ignored`)
                continue
            }
            if (from.endsWith('*')) {
                compiled.prefixes.push({
                    from: trimSlashes(from.slice(0, -1)),
                    to: trimSlashes(to.endsWith('*') ? to.slice(0, -1) : to)
                })
            } else {
                compiled.exact.set(trimSlashes(from), trimSlashes(to))
            }
        }
        // longest prefix first, so the most specific rule wins
        compiled.prefixes.sort((a, b) => b.from.length - a.from.length)
        slugMappingCache.set(slugMapping, compiled)
    }
    return compiled
}

/*
 * Internal mapping of a requested slug to another cms page (the url in the browser stays the same).
 * Hostrule example:
 *   "slugMapping": {
 *     "produktfinder": "produktfinder/v3",       // exact:  produktfinder        -> produktfinder/v3
 *     "shop/*": "shop/v2/*"                      // prefix: shop, shop/a/b        -> shop/v2, shop/v2/a/b
 *   }
 * Leading/trailing slashes are ignored. Exact entries win over prefix entries,
 * longer prefixes win over shorter ones. The mapping is applied once (no chaining)
 * and before slugContext/slugFallback, so those still apply to the mapped slug.
 */
export function mapSlug(slug, slugMapping) {
    if (!slugMapping || slugMapping.constructor !== Object) {
        return slug
    }
    const compiled = compileSlugMapping(slugMapping)
    const normalized = trimSlashes(slug)

    if (compiled.exact.has(normalized)) {
        return compiled.exact.get(normalized)
    }
    for (const {from, to} of compiled.prefixes) {
        if (normalized === from || normalized.startsWith(from + '/') || from === '') {
            const rest = from === '' ? normalized : normalized.slice(from.length + 1)
            return to + (to && rest ? '/' : '') + rest
        }
    }
    return slug
}

// Fields loaded for a CmsPage. Module level on purpose: the lookup below can run
// once per slug candidate, and two inline copies of this list would silently
// drift apart - a newly added field would then be missing on fallback pages only.
const CMS_PAGE_FIELDS = [
    'slug',
    'ownerGroup',
    'name',
    'keyword',
    'description',
    'template',
    'script',
    'style',
    'serverScript',
    'dataResolver',
    'manual',
    'resources',
    'ssr',
    'public',
    'urlSensitiv',
    'parseResolvedData',
    'fetchPolicy',
    'alwaysLoadAssets',
    'loadPageOptions',
    'ssrStyle',
    'uniqueStyle',
    'publicEdit',
    'disableRendering',
    'compress',
    'pageExtensions'
]

export const getCmsPage = async ({db, context, headers, ...params}) => {

    if (Hook.hooks['beforeCmsPage'] && Hook.hooks['beforeCmsPage'].length) {
        for (let i = 0; i < Hook.hooks['beforeCmsPage'].length; ++i) {
            await Hook.hooks['beforeCmsPage'][i].callback({db, context, headers, params})
        }
    }

    const {editmode, checkHostrules, inEditor, _version, ignorePublicState} = params
    let {slug} = params

    let host = getHostFromHeaders(headers)

    /*if (host.startsWith('www.')) {
        host = host.substring(4)
    }*/

    // hostrule is resolved on every request (cheap in-memory lookup)
    // because usedHostrule must be fresh even on cache hits
    let hostrule
    if (checkHostrules) {
        hostrule = getBestMatchingHostRule(host, false, true).hostrule
    }

    // internal slug mapping from the hostrule - before the cache key on purpose,
    // so all requested slugs that map to the same page share its cache entry
    if (hostrule && hostrule.slugMapping) {
        const mappedSlug = mapSlug(slug, hostrule.slugMapping)
        if (mappedSlug !== slug) {
            slug = mappedSlug
        }
    }

    // Decides whether {public: true} ends up in the match below - and therefore
    // belongs in the cache key. Single source of truth for both.
    const includeNonPublic = !!(ignorePublicState || Util.isUserLoggedIn(context))

    // cache key only depends on request parameters, not on the resolved slug
    // candidates, so the cache lookup can happen before any candidate computation
    const cacheKey = getCmsPageCacheKey({_version, slug, host, inEditor, hostrule, includeNonPublic})

    let cmsPages
    if (!editmode) {
        cmsPages = Cache.get(cacheKey)
        if (cmsPages) {
            checkCachedPage(db, cmsPages, page => Cache.clearStartWith([cacheKey, ...getCmsPageCacheClearKeys({_version, slug: page.slug})]))
        }
    }
    if (!cmsPages) {

        // Slug candidates in descending priority. The first candidate that resolves
        // to a page wins, so the order of this array IS the precedence rule:
        // hostrule.slugContext, then slugFallback.slugContexts in config order,
        // then - only if slugFallback allows it - the bare slug.
        //
        // They must NOT be collapsed into a single $in: sort:false keeps the $sort
        // stage out of the pipeline, so MongoDB walks the slug index bounds in
        // index (= alphabetical) order and returns whichever candidate it happens
        // to hit first, not the one that should take precedence.
        let slugCandidates

        if (hostrule && hostrule.slugContext && !(slug + '/').startsWith(hostrule.slugContext + '/')) {

            const modSlug = hostrule.slugContext + (slug.length > 0 ? '/' : '') + slug
            let slugFallback = hostrule.slugFallback
            if (slugFallback?.constructor !== Object) {
                slugFallback = {default: slugFallback === true}
            }

            // Additional slugContexts, tried after the hostrule's own slugContext,
            // e.g. slugFallback.slugContexts = ['ctxA', 'ctxB'].
            // Empty or non-string entries are filtered out to avoid invalid slug variants
            const extraContexts = Array.isArray(slugFallback.slugContexts)
                ? slugFallback.slugContexts.filter(ctx => typeof ctx === 'string' && ctx.length > 0)
                : []

            if (extraContexts.some(ctx => slug === ctx || slug.startsWith(ctx + '/'))) {
                // The slug already carries one of the slugContexts, e.g. the links of pages shared
                // with another site (/pokerhelden/turniere on a site with slugContext
                // pokerhelden/pokerraum): taken as it is, like a slug with the own slugContext.
                // Prefixing it would only give slugs that don't exist (ctx/ctx/...)
                slugCandidates = [slug]
            } else {
                slugCandidates = [
                    modSlug,
                    ...extraContexts.map(ctx => ctx + (slug.length > 0 ? '/' : '') + slug)
                ]

                // The bare slug becomes a candidate only when slugFallback opts in or it is a shared
                // page of lunuc (SHARED_PAGE_PATTERNS) - never ahead of a slugContext.
                if (slugFallback.default === true ||
                    (Array.isArray(slugFallback.exceptions) && pathMatches(slug, slugFallback.exceptions)) ||
                    (slugFallback.sharedPages !== false && pathMatches(slug, SHARED_PAGE_PATTERNS))) {
                    slugCandidates.push(slug)
                }

                // drop duplicates, keeping the first (= highest priority) occurrence
                slugCandidates = [...new Set(slugCandidates)]
            }
        } else {
            // No slugContext applies - either there is no hostrule, or the slug
            // already carries the context. The requested slug is the only candidate.
            slugCandidates = [slug]
        }

        // slug is a unique index, so one candidate resolves to at most one page.
        // That is what makes sort:false safe: with a single slug per query there is
        // nothing left for a $sort to disambiguate, and the index scan can stop at
        // the first hit instead of sorting in memory.
        const queryCmsPage = (candidateSlug) => GenericResolver.entities(db, {headers, context}, 'CmsPage',
            CMS_PAGE_FIELDS,
            {
                // if no user only match public entries
                match: includeNonPublic
                    ? {slug: candidateSlug}
                    : {$and: [{slug: candidateSlug}, {public: true}]},
                sort: false,
                limit: 1,
                includeCount: false,
                noLookupFields: ['createdBy', 'ownerGroup'],
                _version
            })

        let winnerIndex = -1
        for (let i = 0; i < slugCandidates.length; i++) {
            cmsPages = await queryCmsPage(slugCandidates[i])
            if (cmsPages.results && cmsPages.results.length) {
                winnerIndex = i
                break
            }
        }

        // minify template if no user is logged in
        if (cmsPages.results && cmsPages.results.length) {

            if (!editmode) {
                const result = cmsPages.results[0]

                if (!result.loadPageOptions) {
                    // only used with loadPageOptions or in the editor, can be large (seo texts):
                    // not kept in the page cache
                    delete result.pageExtensions
                }

                if (result.style) {
                    if (result.compress && !inEditor) {
                        // before preprocessCss on purpose: it strips all // lines and with
                        // them the markers, so the block could not be found afterwards
                        result.style = result.style.replace(/\/\/<\!\!#REMOVE[\s\S]*?\/\/\!\!#REMOVE>/g, '')
                    }
                    if (result.ssrStyle) {
                        result.style = preprocessCss(result.style)
                    } else if (result.compress) {
                        // The client evaluates the style as a template literal (${...}) and always
                        // runs preprocessCss on it afterwards, so this only has to keep that result
                        // identical. Line breaks are only removed where they can't matter for the
                        // js inside ${...} either (no ASI after { ; , and before }).
                        result.style = result.style
                            .replace(/\/\*[\s\S]*?\*\//g, '') // block comments first, so the following steps don't touch removed text
                            .replace(/([^:]|^)\/\/.*$/gm, '$1') // line comments - same rule as preprocessCss
                            .replace(/[ \t]*([{;,>])[ \t]*/g, '$1') // spaces around { ; , >
                            .replace(/[ \t]+}/g, '}') // spaces before } - NOT after, "${a} ${b}" must stay separated
                            .replace(/:[ \t]+/g, ':') // spaces after :
                            .replace(/^[ \t]+|[ \t\r]+$/gm, '') // indentation and trailing whitespace
                            .replace(/([{;,])\n+/g, '$1') // line breaks after { ; ,
                            .replace(/\n+}/g, '}') // line breaks before }
                            .replace(/\n{2,}/g, '\n') // empty lines
                            .replace(/;}/g, '}') // last ; in a block
                            .trim()
                    }
                }

                if (result.compress) {

                    if (result.script) {
                        // Never touches whitespace inside a line, so string and regex literals
                        // stay intact. Line breaks are only removed where ASI can't apply
                        // (after { ; ( [ and before } ) ]) and only on lines without //, so a
                        // trailing line comment can't swallow the next line.
                        result.script = result.script
                            .replace(/^[ \t]+|[ \t\r]+$/gm, '') // indentation and trailing whitespace
                            .replace(/^\/\/.*$/gm, '') // full line // comments
                            .replace(/^\/\*(?:[^*]|\*(?!\/))*\*\/$/gm, '') // full line /* */ comments
                            .replace(/\n{2,}/g, '\n') // empty lines
                            .replace(/^((?:(?!\/\/)[^\n])*[{;(\[])\n/gm, '$1') // line breaks after { ; ( [
                            .replace(/^((?:(?!\/\/)[^\n])*)\n(?=[})\]])/gm, '$1') // line breaks before } ) ]
                            .trim()
                    }

                    // Only parse/stringify the template when compress is enabled.
                    // Cheap pre-check, so html templates don't cost an exception + warning.
                    if (/^\s*[\[{]/.test(result.template)) {
                        try {
                            // TODO: Include sub CMS component to reduce number of requests

                            // no JSON.parse reviver here on purpose: in V8 a reviver is ~2.5x
                            // slower than a plain parse followed by findProperties
                            const template = JSON.parse(result.template)

                            if (!result.publicEdit) {
                                DomAdminUtil.findProperties(template, '$inlineEditor').forEach(({element}) => {
                                    delete element.$inlineEditor
                                })
                            }

                            result.template = JSON.stringify(template)
                        } catch (e) {
                            console.warn(`${result.slug} is not a valid json template`)
                        }
                    }
                }
            }


            //only cache if public
            if (!editmode && cmsPages.results[0].public) {
                if (slug !== cmsPages.results[0].slug) {
                    const cacheKeyAlias = getCmsPageCacheKey({_version, slug: cmsPages.results[0].slug, host, hostrule, includeNonPublic})
                    Cache.setAlias(cacheKeyAlias, cacheKey)
                }
                // A lower priority candidate won (e.g. the bare slug via slugFallback because the
                // slugContext page did not exist or was not public yet). Creating or publishing a
                // skipped candidate only clears its own 'cmsPage-<version>-<slug>' prefix, not this
                // entry - so keep it short instead of 24h. (Not via Cache.setAlias: get() resolves
                // aliases, a direct request for the skipped slug would then get this page.)
                Cache.set(cacheKey, cmsPages, winnerIndex > 0 ? 300000 : 86400000) // 5 min for fallbacks, else 24h
                markPageAsChecked(cmsPages)
            }
        } else {
            console.warn(`CmsPage not found ${slug}. host=${host} slugCandidates=${JSON.stringify(slugCandidates)} includeNonPublic=${includeNonPublic}`)

            // negative caching: avoid hitting the db for every request to a non existing page
            // (e.g. bots scanning random urls). short ttl so newly created pages show up quickly
            if (!editmode) {
                Cache.set(cacheKey, cmsPages, 60000) // cache "not found" for 1 min
            }
        }
    }

    // always return a shallow copy so callers can't mutate the cached object
    // and usedHostrule is always fresh (even on cache hits)
    return {...cmsPages, usedHostrule: hostrule}
}