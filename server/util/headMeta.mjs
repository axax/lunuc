/*
 Title and meta tags (description, link preview) in the html of the server.

 Link preview crawlers don't run javascript, so the values have to be in the delivered html. The values of
 the page win, the values of the domain (hostrule, see getShareMeta in file.mjs) are the fallback.

 Runs for every page view, so the work is split:
 - prepareHead: everything that is the same for all requests of a domain (regex over the template), kept by the caller
 - applyNonce / addHeadTags: per request, only string concatenation at known positions
 */
export const PAGE_TITLE_PLACEHOLDER = '<%=pageTitle%>'

const TITLE_MAX = 200
const DESCRIPTION_MAX = 500

export const escapeAttr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const RE_TITLE_TAG = /<title>[\s\S]*?<\/title>/i
const RE_DESCRIPTION_TAG = /<meta\b[^>]*\bname=["']description["'][^>]*>\s*/gi
const RE_SHARE_META_TAG = /<meta\b[^>]*\b(?:name|property)=["'](?:description|og:(?:title|description|image|url|type|site_name)|twitter:(?:card|title|description|image))["'][^>]*>\s*/gi
const RE_AUTHOR_META_TAG = /<meta\b[^>]*\bname=["']author["'][^>]*>\s*/gi
const RE_SCRIPT_WITHOUT_NONCE = /<script(?![^>]*\snonce=)/gi

/**
 * The template of a domain without the tags that addHeadTags writes.
 * @param html template with the links and html head of the hostrule
 * @param author value of <meta name="author">, empty = the tag of the template stays
 * @param hasShareMeta the domain has a link preview: its tags of the template are replaced
 * @returns {html, scriptParts, hasDescription}
 */
export const prepareHead = (html, {author, hasShareMeta}) => {
    if (hasShareMeta) {
        html = html.replace(RE_SHARE_META_TAG, '')
    }
    if (author) {
        html = html.replace(RE_AUTHOR_META_TAG, '').replace('</head>', () => `<meta name="author" content="${escapeAttr(author)}">\n</head>`)
    }
    return {
        html,
        // cut before the end of each '<script' that gets a nonce
        scriptParts: html.replace(RE_SCRIPT_WITHOUT_NONCE, '$&\u0000').split('\u0000'),
        hasDescription: !hasShareMeta && html.search(RE_DESCRIPTION_TAG) >= 0
    }
}

// nonce for the scripts of the template (and hostrule.htmlHead). Must be called BEFORE dynamic data is
// inserted, so injected markup never gets a nonce
export const applyNonce = (head, nonce) => nonce ? head.scriptParts.join(` nonce="${nonce}"`) : head.html

// Text of a localized field of the page ({de: '...'}). For visitors the api returns only the language of the
// request, so another one is that language too (e.g. a domain with its own default language).
// Texts with expressions are only known in the browser
const localizedText = (value, lang, max) => {
    const text = value && (value[lang] || value[Object.keys(value).find(key => value[key] && !key.startsWith('_'))])
    return typeof text === 'string' && text.indexOf('${') < 0 ? text.replace(/\s+/g, ' ').trim().substring(0, max) : ''
}

/**
 * Title and description of a page.
 * @param cmsPage page of the api response, may be null (editor, error page)
 */
export const getPageMeta = (cmsPage, lang) => ({
    title: cmsPage ? localizedText(cmsPage.name, lang, TITLE_MAX) : '',
    description: cmsPage ? localizedText(cmsPage.description, lang, DESCRIPTION_MAX) : ''
})

/**
 * Writes title and meta tags into the html, together with other tags for the end of the head (one insert).
 * @param page {title, description} of getPageMeta
 * @param share {title, description, image} of the domain, null = no link preview
 * @param isEntryUrl url of an entry (/page/-/entry): the page is only the template of many entries, its
 *        name would be wrong in a link preview
 * @param tags further tags (preloads)
 */
export const addHeadTags = (html, {page, share, isEntryUrl, hasDescription, origin, pathname, tags = ''}) => {
    let meta = ''
    if (page.description && hasDescription) {
        html = html.replace(RE_DESCRIPTION_TAG, '')
    }
    if (share) {
        const title = escapeAttr((!isEntryUrl && page.title) || share.title || ''),
            description = escapeAttr(page.description || share.description || '')
        meta = `<meta property="og:type" content="website">\n<meta property="og:url" content="${escapeAttr(origin + pathname)}">\n`
        if (title) {
            meta += `<meta property="og:title" content="${title}">\n<meta name="twitter:title" content="${title}">\n`
        }
        if (description) {
            meta += `<meta name="description" content="${description}">\n<meta property="og:description" content="${description}">\n<meta name="twitter:description" content="${description}">\n`
        }
        if (share.image) {
            const image = escapeAttr(/^https?:\/\//i.test(share.image) ? share.image : origin + (share.image.startsWith('/') ? '' : '/') + share.image)
            meta += `<meta property="og:image" content="${image}">\n<meta name="twitter:image" content="${image}">\n`
        }
        meta += '<meta name="twitter:card" content="summary">\n'
    } else if (page.description) {
        meta = `<meta name="description" content="${escapeAttr(page.description)}">\n`
    }

    if (html.indexOf(PAGE_TITLE_PLACEHOLDER) >= 0) {
        html = html.replace(PAGE_TITLE_PLACEHOLDER, () => escapeAttr(page.title || (share && share.title) || ''))
    } else {
        const title = (!isEntryUrl && page.title) || (share && share.title)
        if (title) {
            const titleTag = `<title>${escapeAttr(title)}</title>`
            if (RE_TITLE_TAG.test(html)) {
                html = html.replace(RE_TITLE_TAG, () => titleTag)
            } else {
                meta = titleTag + '\n' + meta
            }
        }
    }
    meta += tags
    const pos = meta ? html.indexOf('</head>') : -1
    return pos < 0 ? html : html.substring(0, pos) + meta + html.substring(pos)
}
