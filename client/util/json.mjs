export function assignIfObjectOrArray(obj) {
    if (obj) {
        if (obj.constructor === Array) {
            // slice() instead of Object.assign([], obj): same shallow copy for the data
            // used here (dense arrays from json), but ~80x faster for large arrays
            // (60000 entries: 0.1ms instead of 9ms - e.g. reduce with assign on all products)
            return obj.slice()
        } else if (obj.constructor === Object) {
            return Object.assign({}, obj)
        }
    }
    return obj
}

/*
 split a path into its segments once, so hot callers can reuse the result
 */
export function pathToParts(path, separator = '.') {
    if (!path) {
        return []
    }
    const raw = path.split(separator)
    const last = raw.length - 1
    const parts = []
    let escaped = ''
    for (let i = 0; i <= last; i++) {
        const prop = raw[i]
        // a trailing backslash only escapes if a separator actually follows
        if (i < last && prop.charCodeAt(prop.length - 1) === 92 /* \ */) {
            escaped += prop.slice(0, -1) + separator
            continue
        }
        parts.push(escaped ? escaped + prop : prop)
        escaped = ''
    }
    return parts
}

export function propertyByParts(parts, obj) {
    let res = obj
    for (let i = 0, len = parts.length; i < len; i++) {
        if (!res) return null
        res = res[parts[i]]
    }
    return res
}

export const isFalse = value => value === 'false' || value === false
export const isTrue = value => value === 'true' || value === true

export const isString = (variable) => typeof variable === 'string'

// comparison of a value, or of an array: true if one of its elements matches (like ' in ' does)
function someNumber(prop, op, e) {
    if (Array.isArray(prop)) {
        for (let i = 0, l = prop.length; i < l; i++) {
            if (compareNumber(prop[i], op, e)) {
                return true
            }
        }
        return false
    }
    return compareNumber(prop, op, e)
}

function compareNumber(v, op, e) {
    switch (op) {
        case OP_GT:
            return v > e.num
        case OP_GTE:
            return v >= e.num
        case OP_LT:
            return v < e.num
        case OP_LTE:
            return v <= e.num
        case OP_BETWEEN:
            // null, '' and non numbers are never in a range
            if (v === null || v === undefined || v === '') {
                return false
            }
            v = +v
            return v >= e.min && v <= e.max
    }
    return false
}

/*
return true if expression is not valid
 */
const EXPR_REGEX = /([\w$.|]*)(==|!=|>=|<=|>|<| in | nin | between )(.*)/
const QUOTED_REGEX = /"([^"]*)"/g

// int op codes -> the switch below compiles into a jump table
const OP_EQ = 1, OP_NE = 2, OP_GT = 3, OP_GTE = 4, OP_LT = 5, OP_LTE = 6, OP_IN = 7, OP_NIN = 8, OP_BETWEEN = 9

const OPS = {
    '==': OP_EQ,
    '!=': OP_NE,
    '>': OP_GT,
    '>=': OP_GTE,
    '<': OP_LT,
    '<=': OP_LTE,
    ' in ': OP_IN,
    ' nin ': OP_NIN,
    // 'value.flux between 830,862': the value (or one element of an array) lies in [830, 862];
    // a bound may be left out ('830,' or ',862')
    ' between ': OP_BETWEEN
}

const EXPR_CACHE_LIMIT = 2000
const exprCache = new Map()

function parseExpr(expr) {
    const match = EXPR_REGEX.exec(expr)
    if (!match) {
        return null
    }
    const op = OPS[match[2]]
    if (!op) {
        return null
    }

    const raw = match[3]

    let set = null
    if (op === OP_IN || op === OP_NIN) {
        set = new Set()
        const found = raw.match(QUOTED_REGEX)
        if (found) {
            for (let i = 0; i < found.length; i++) {
                set.add(found[i].slice(1, -1))
            }
        }
    }

    let min = -Infinity, max = Infinity
    if (op === OP_BETWEEN) {
        const bounds = raw.split(',')
        const a = parseFloat(bounds[0]), b = parseFloat(bounds[1])
        if (!isNaN(a)) min = a
        if (!isNaN(b)) max = b
    }

    return {
        op,
        // path is split only once per unique expression
        parts: pathToParts(match[1]),
        raw,
        num: (op >= OP_GT && op <= OP_LTE) ? parseFloat(raw) : 0,
        set,
        min,
        max
    }
}

function getExpr(expr) {
    let parsed = exprCache.get(expr)
    if (parsed === undefined) {
        parsed = parseExpr(expr)
        if (exprCache.size >= EXPR_CACHE_LIMIT) {
            exprCache.clear()
        }
        exprCache.set(expr, parsed)
    }
    return parsed
}

export function matchExpr(expr, scope) {
    // fast paths first, these cover most of the calls
    if (expr === 'true' || expr === true) {
        return false
    }
    if (expr === 'false' || expr === false) {
        return true
    }
    if (typeof expr !== 'string') {
        return false
    }

    const e = getExpr(expr)
    if (e === null) {
        return false
    }

    const prop = propertyByParts(e.parts, scope)
    const raw = e.raw

    switch (e.op) {
        case OP_EQ:
            // 'field==' means "is empty": '', null, undefined or empty array
            if (raw === '') {
                return !(prop == null || prop === '' || (Array.isArray(prop) && prop.length === 0))
            }
            return raw !== (typeof prop === 'string' ? prop : String(prop))
        case OP_NE:
            // 'field!=' means "is not empty": matches undefined, null, '' and empty array
            if (raw === '') {
                return prop == null || prop === '' || (Array.isArray(prop) && prop.length === 0)
            }
            return raw === (typeof prop === 'string' ? prop : String(prop))
        case OP_GT:
        case OP_GTE:
        case OP_LT:
        case OP_LTE:
        case OP_BETWEEN:
            // an array matches if one of its elements does (before, [830, 1200] >= 830 was always false)
            return !someNumber(prop, e.op, e)
        case OP_IN:
        case OP_NIN: {
            const isNin = e.op === OP_NIN
            const set = e.set
            if (Array.isArray(prop)) {
                for (let i = 0, l = prop.length; i < l; i++) {
                    const p = prop[i]
                    if (p === raw || set.has(typeof p === 'string' ? p : String(p))) {
                        return isNin
                    }
                }
                return !isNin
            }
            const found = set.has(typeof prop === 'string' ? prop : String(prop))
            return isNin ? found : !found
        }
    }

    return false
}


export function propertyByPath(path, obj, separator = '.', assign = false) {
    if (!path) {
        return assign ? assignIfObjectOrArray(obj) : obj
    }
    if (!obj) {
        return null
    }

    // Fast-Path: einzelnes Segment ohne Escaping -> direkter Zugriff ohne Array
    if (path.indexOf(separator) === -1) {
        if (assign) {
            obj[path] = assignIfObjectOrArray(obj[path])
        }
        return obj[path]
    }

    const parts = pathToParts(path, separator)

    if (!assign) {
        return propertyByParts(parts, obj)
    }

    let res = obj
    for (let i = 0, len = parts.length; i < len; i++) {
        if (!res) return null
        const prop = parts[i]
        res[prop] = assignIfObjectOrArray(res[prop])
        res = res[prop]
    }
    return res
}


export function setPropertyByPath(value, path, obj, separator = '.') {
    const parts = pathToParts(path, separator)
    let objLast, finalPathLast
    for (let i = 0, n = parts.length; i < n; i++) {
        const finalPath = parts[i]

        if (i === n - 1) {
            obj[finalPath] = value
        } else {
            if (obj[finalPath] == undefined) {
                if (!isNaN(finalPath)) {
                    if (obj.constructor !== Array) {
                        obj = objLast[finalPathLast] = [obj]
                    }
                }
                // after wrapping into an array the index can exist (the former single child): keep it
                if (obj[finalPath] == undefined) {
                    obj[finalPath] = {}
                }
            }

            objLast = obj
            finalPathLast = finalPath
            obj = obj[finalPath]
        }

    }
}


export const findSegmentByKeyOrPath = ({json, key, path}) => {

    let firstOfPath
    if (path) {
        if (path.indexOf('.') < 0) {
            firstOfPath = path
        } else {
            firstOfPath = path.substring(0, path.indexOf('.'))

        }
    }
    let segment, index = -1
    for (let i = 0; i < json.length; i++) {
        const subJson = json[i]
        if(!subJson){
            continue
        }
        if (key) {
            if (subJson.key === key) {
                index = i
                segment = subJson
                break
            }
        } else if (subJson[firstOfPath]) {
            index = i
            segment = subJson
            break
        }
    }
    return {segment, index}
}

export const parseOrElse = (str, elseValue) => {
    if(str) {
        if(typeof str==='object') {
            return str
        }
        try {
            return JSON.parse(str)
        } catch (e) {
            //console.warn('parseOrElse', e, str, elseValue)
        }
    }
    return elseValue===undefined ? str : elseValue
}

export const findObjectsByAttributeValue = (obj, attr, attrValue, options = {}) => {
    let results = []
    const isAttrValueArray = Array.isArray(attrValue)

    function traverse(obj, parentObj, keyIndex) {
        if (typeof obj === 'object' && obj !== null) {
            if (Array.isArray(obj)) {
                // Handle arrays
                for (let i = 0; i < obj.length; i++) {
                    traverse(obj[i], obj, i)
                }
            } else {
                // Handle objects
                if ((isAttrValueArray && attrValue.indexOf(obj[attr])>=0) || obj[attr] === attrValue) {
                    if(options.returnParent) {
                        results.push({data:obj, parent:parentObj, keyIndex})

                    }else{
                        results.push(obj)
                    }
                }
                for (let key in obj) {
                    if (obj.hasOwnProperty(key)) {
                        traverse(obj[key], obj, key)
                    }
                }
            }
        }
    }

    traverse(obj)
    return results
}


/*
0.1.0.1
0.0.0.10
0.0.0.9
0.0.0.8
--> 0.1.0.1, 0.0.0.10, 0.0.0.9, 0.0.0.8
 */
const parsePart = (part) => {
    const num = Number(part)
    return isNaN(num) ? 0 : num
}
export const sortJsonKeysDesc = (keys) => {
    return keys.sort((a, b) => {
        const aParts = a.split('.').map(parsePart)
        const bParts = b.split('.').map(parsePart)

        const len = Math.max(aParts.length, bParts.length)
        for (let i = 0; i < len; i++) {
            const diff = (bParts[i] || 0) - (aParts[i] || 0) // descending
            if (diff !== 0) return diff
        }
        return 0
    })
}
