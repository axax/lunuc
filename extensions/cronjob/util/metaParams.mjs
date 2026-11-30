/**
 * Finds the meta input parameters of a cronjob script, so they can be set in a form
 * when the job is started manually. Scheduled runs are not affected.
 *
 * 1. Explicit declaration in a comment (recommended, gives type, label and options):
 *      // @meta full boolean Full rebuild incl. removing deleted entries
 *      // @meta types json Only these types e.g. ["Media","CmsPage"]
 *      // @meta mode a|b|c Mode of the run
 *      // @meta limit number=100 Max. entries
 *    types: boolean, number, string, text, json or a list of options separated by |
 *    an optional default value follows the type after =
 *
 * 2. Auto detection (Javascript): this.meta.x, this.meta?.x, this.meta['x'],
 *    const {x, y} = this.meta and aliases like const meta = this.meta || {} -> meta.x
 */

const RE_DECLARATION = /@meta[ \t]+([\w$]+)(?:[ \t]+([^\s=]+)(?:=(\S+))?)?(?:[ \t]+([^\r\n]*))?/g
const RE_ALIAS = /(?:const|let|var)\s+([\w$]+)\s*=\s*this\.meta\b/g
const RE_DESTRUCT = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*this\.meta\b/g
const TYPES = new Set(['boolean', 'number', 'string', 'text', 'json'])

const escapeRe = s => s.replace(/[$]/g, '\\$')
const propRe = (accessor, name) => `${accessor}\\??\\.${escapeRe(name)}(?![\\w$])`

// accessor is a regex source, e.g. this\\.meta\\??\\.full
const inferType = (script, a) => {
    if (new RegExp(`${a}\\s*[!=]==?\\s*(true|false)\\b|\\b(true|false)\\s*[!=]==?\\s*${a}\\b`).test(script)) {
        return 'boolean'
    }
    if (new RegExp(`Array\\.isArray\\(\\s*${a}\\s*\\)`).test(script)) {
        return 'json'
    }
    return 'auto'
}

export const parseMetaParams = (script) => {
    if (!script || script.indexOf('meta') < 0) {
        return []
    }
    const params = new Map()

    for (const m of script.matchAll(RE_DECLARATION)) {
        const [, name, rawType, defaultValue, description] = m
        if (params.has(name)) continue
        const param = {name, label: (description || '').trim() || name}
        if (rawType && rawType.indexOf('|') >= 0) {
            param.type = 'select'
            param.options = rawType.split('|').filter(Boolean)
        } else {
            param.type = TYPES.has(rawType) ? rawType : 'auto'
        }
        if (defaultValue !== undefined) {
            param.defaultValue = parseValue(defaultValue, param.type)
        }
        params.set(name, param)
    }

    if (script.indexOf('this.meta') < 0) {
        return [...params.values()]
    }

    const add = (name, accessor) => {
        if (name && !params.has(name)) {
            params.set(name, {name, label: name, type: inferType(script, accessor)})
        }
    }

    const accessors = ['this\\.meta']
    for (const m of script.matchAll(RE_ALIAS)) {
        accessors.push(escapeRe(m[1]))
    }
    for (const m of script.matchAll(RE_DESTRUCT)) {
        m[1].split(',').forEach(part => {
            // {a, b: c, d = 1} -> a, b, d
            const name = part.split(/[:=]/)[0].trim()
            if (/^[\w$]+$/.test(name)) add(name, `(?<![\\w$.])${escapeRe(name)}(?![\\w$])`)
        })
    }
    const re = new RegExp(`(?<![\\w$.])(${accessors.join('|')})(?:\\?\\.|\\.|\\[\\s*['"])([\\w$]+)`, 'g')
    for (const m of script.matchAll(re)) {
        add(m[2], propRe(escapeRe(m[1]).replace(/\./g, '\\.'), m[2]))
    }
    return [...params.values()]
}

/** converts a form value to the value passed in this.meta */
export const parseValue = (value, type) => {
    if (value === undefined || value === null) return undefined
    if (type === 'boolean') return value === true || value === 'true'
    if (type === 'select' && typeof value === 'object') value = value.value
    if (typeof value !== 'string') return value
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    if (type === 'number') {
        const n = Number(trimmed)
        return isNaN(n) ? undefined : n
    }
    if (type === 'string' || type === 'text' || type === 'select') return value
    // json / auto: take JSON if valid (numbers, true/false, arrays, objects), otherwise the string
    try {
        return JSON.parse(trimmed)
    } catch (e) {
        if (type === 'json') throw new Error(`Invalid JSON: ${trimmed}`)
        return value
    }
}

/** converts a stored meta value back to the form value */
export const toFormValue = (value, type) => {
    if (value === undefined || value === null) return type === 'boolean' ? false : ''
    if (type === 'boolean') return !!value
    if (typeof value === 'string' && type !== 'json') return value
    return JSON.stringify(value)
}
