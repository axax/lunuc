/*
 Values of a mail template that a visitor can influence (form, order, sign up, newsletter subscriber).

 The text of a template is compiled. Most templates insert their values without protection, so a value that contains
 one of the characters below could end the text and add elements or code ("$for": {"d": "<js>"}). Mail templates are
 rendered in the server process -> everybody who can trigger a mail could run code there. _e() in the template is not
 enough: a value inside of a loop is compiled twice. So the characters are replaced here, once for all templates.
 */
const SIMILAR = {'"': '”', '\\': '/', '`': '\'', '{': '(', '}': ')'}

// html in a value (e.g. the information of an order, field with an html editor): <a href="..."> needs its quotes
const TAG = /<[a-z][^<>]*>/gi
const keepAttributes = tag => tag.replace(/"([^"]*)"/g, (match, text) => '\'' + text.replace(/'/g, '&#39;') + '\'')

// Names are compiled as well (loops). Other names, e.g. $for, and t (type of an element) would be instructions
const isDataKey = key => /^[\w .@\u0080-\uffff-]+$/.test(key) && key !== 't' && key !== '__proto__'

const isPlainObject = value => {
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
}

/** copy of the values without anything a template could take for code, other types (ObjectId, Date, ...) stay the same */
export const cleanMailContext = value => {
    if (typeof value === 'string') {
        return value.replace(TAG, keepAttributes).replace(/["\\`{}]/g, char => SIMILAR[char])
    }
    if (Array.isArray(value)) {
        return value.map(cleanMailContext)
    }
    if (value && typeof value === 'object' && isPlainObject(value)) {
        const result = {}
        Object.keys(value).forEach(key => {
            if (isDataKey(key)) {
                result[key] = cleanMailContext(value[key])
            }
        })
        return result
    }
    return value
}
