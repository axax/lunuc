/*
 A page that fails renders an error block instead of its content (JsonDom.js, data-jsondom-error = slug of the page).
 In the browser that shows what is wrong, in a mail the recipient would get the error text.
 */
const ERROR_BLOCK = /<div data-jsondom-error="([^"]*)">(?:Error in )?([\s\S]*?)<\/div>/g

const ENTITIES = {'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': '\''}

const removeTags = html => html.replace(/<(style|script|title)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<[^>]*>/gi, '')

/**
 * Takes the error blocks out of the html of a mail template.
 * @returns {html, errors, empty} errors: "slug: type: message" of each block (without duplicates),
 * empty: an error and nothing readable left - the template itself or its layout failed, not only an included element
 */
export const removeTemplateErrors = (html) => {
    const errors = new Set()
    const cleanHtml = html.replace(ERROR_BLOCK, (block, slug, content) => {
        const text = `${slug}: ${removeTags(content)}`
        errors.add(text.replace(/&(?:amp|lt|gt|quot|#x27);/g, entity => ENTITIES[entity]).replace(/\s+/g, ' ').trim())
        return ''
    })
    return {
        html: cleanHtml,
        errors: [...errors],
        empty: errors.size > 0 && !/[\p{L}\p{N}]/u.test(removeTags(cleanHtml).replace(/&#?\w+;/g, ' '))
    }
}
