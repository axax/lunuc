// extensions/cms/util/dataResolverCore.mjs
//
// Parts of resolveData (dataResolver.mjs) that are shared between the api
// thread and the dataResolver worker threads (dataResolverWorker.mjs):
// templating of a segment and the "pure" segment types that only work on
// data (data, _data, eval, reduce, keyValueGlobals). The code is moved here
// 1:1 from resolveData, so both threads execute exactly the same logic.
//
// This module must stay importable as native ESM (no babel-only syntax, no
// JSX, no imports of api-only modules like the http server or subscriptions),
// because the worker loads it without babel.

import {createHash} from 'crypto'
import {ObjectId} from 'mongodb'
import ApiUtil from '../../../api/util/index.mjs'
import ClientUtil from '../../../client/util/index.mjs'
import {CAPABILITY_MANAGE_KEYVALUES} from '../../../util/capabilities.mjs'
import config from '../../../gensrc/config.mjs'
import {resolveReduce} from './resolver/resolveReduce.mjs'
import {fixAndParseJSON} from '../../../client/util/fixJson.mjs'
import {toTypedValues, TYPED_JSON_FN_CODE} from './typedTemplate.mjs'
import {toDataValues, restoreQuotes} from './addressValues.mjs'

/*
 Compiled functions of the data resolver (templates, $if, d, eval) by their code. The code only
 depends on the segment and the names of the scope keys, so the same function is used again
 instead of compiling it on every request (same as the fnCache of JsonDom in the browser).
 LRU: a hit moves the entry to the end of the Map, the first key is the least recently used.
 */
const COMPILED_FN_CACHE_MAX = 1000
const compiledFnCache = new Map()

export const compileCached = (code) => {
    let fn = compiledFnCache.get(code)
    if (fn) {
        compiledFnCache.delete(code)
        compiledFnCache.set(code, fn)
        return fn
    }
    // throws on syntax errors -> nothing gets cached
    fn = new Function(code)
    if (compiledFnCache.size >= COMPILED_FN_CACHE_MAX) {
        compiledFnCache.delete(compiledFnCache.keys().next().value)
    }
    compiledFnCache.set(code, fn)
    return fn
}

export function addDebugInfos(resolvedData, segment, startTime, startTimeSegment, debugLog) {
    resolvedData[segment.debug.key || segment.debug] = {
        totalTime: new Date().getTime() - startTime,
        segmentTime: new Date().getTime() - startTimeSegment,
        log: debugLog
    }
}
function unescapeControlChars(str) {
    return str.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r')
}
const UNESCAPE_RE = /\\([nrtbf\\'"`])/g;
const UNESCAPE_MAP = { n:'\n', r:'\r', t:'\t', b:'\b', f:'\f' };


// without replacePlaceholders: it executes its text as code, and here this text would come from the request (props, params)
const ResolverUtil = {
    ...ClientUtil,
    replacePlaceholders: () => {
        throw new Error('Util.replacePlaceholders is not allowed in a data resolver')
    }
}

const isDynamicValue = (value) => typeof value === 'string' && (value.includes('${') || value.includes('###'))

/**
 * Makes sure that the inserted values only changed values, not the structure of the segment.
 *
 * Values from the request (params, props, page.referer ...) are inserted into the JSON text of
 * the segment. A value with a quote could otherwise add its own keys or override existing ones
 * (JSON.parse takes the last of duplicate keys), e.g. "t":"User" or "d"/"$if" - which
 * typeResolver evaluates as code. So:
 * - every object must have exactly the keys of the raw segment
 * - values without a template expression must be unchanged
 * Values with ${...} may change (also into objects / arrays with "${= ...}" or "###"), but not into
 * instructions for the database that reach other collections or run code.
 * Returns the path of the first difference or null.
 */
const normalizeStatic = str => str.replace(/[\s\\]/g, '')

const DB_INSTRUCTIONS = /"\$(?:lookup|graphLookup|unionWith|out|merge|function|accumulator|where)"/
const hasDbInstructions = value => value !== null && typeof value === 'object' && DB_INSTRUCTIONS.test(JSON.stringify(value))

// the name of the key is written in the templated key: "${cond?'before':'#'}"
const isNamedIn = (dynamicKey, key) => dynamicKey.includes(`'${key}'`) || dynamicKey.includes(`"${key}"`)

// Returns the path of the first difference or null. The path is only built when a difference
// is found (this runs for every templated segment of every request).
export const findSegmentStructureChange = (raw, templated) => {
    if (raw === templated) {
        return null
    }
    if (isDynamicValue(raw)) {
        return hasDbInstructions(templated) ? '/' : null
    }
    if (raw === null || typeof raw !== 'object') {
        if (typeof raw === 'string' && typeof templated === 'string') {
            // static strings: the templating unescapes control characters and backslashes
            return normalizeStatic(raw) === normalizeStatic(templated) ? null : '/'
        }
        return '/'
    }
    if (templated === null || typeof templated !== 'object' || Array.isArray(raw) !== Array.isArray(templated)) {
        return '/'
    }
    if (Array.isArray(raw)) {
        if (raw.length !== templated.length) {
            // one templated entry can expand into several ("###${list}###")
            return raw.some(isDynamicValue) && (!hasDbInstructions(templated) || hasDbInstructions(raw)) ? null : '/'
        }
        for (let i = 0; i < raw.length; i++) {
            const change = findSegmentStructureChange(raw[i], templated[i])
            if (change) return '/' + i + (change === '/' ? '' : change)
        }
        return null
    }

    // keys can be templated as well ("${cond?'before':'#'}") - each of them results in one key
    let staticKeyCount = 0
    const dynamicKeys = []
    for (const key in raw) {
        if (key.includes('${')) {
            dynamicKeys.push(key)
            continue
        }
        staticKeyCount++
        if (!(key in templated)) {
            return '/' + key
        }
        const change = findSegmentStructureChange(raw[key], templated[key])
        if (change) return '/' + key + (change === '/' ? '' : change)
    }
    let templatedKeyCount = 0
    for (const key in templated) templatedKeyCount++
    if (templatedKeyCount > staticKeyCount) {
        // two templated keys can have the same result ('#'). The free place must not be used by a key of the request:
        // a key that is written in no templated key needs one whose name is computed
        const added = Object.keys(templated).filter(key => !Object.hasOwn(raw, key))
        const unknown = added.filter(key => !dynamicKeys.some(dynamicKey => isNamedIn(dynamicKey, key)))
        const computed = dynamicKeys.filter(dynamicKey => !added.some(key => isNamedIn(dynamicKey, key)))
        if (added.length > dynamicKeys.length || unknown.length > computed.length) {
            return '/' + (unknown[unknown.length - 1] || added[added.length - 1] || '')
        }
        // and its value is the one of a templated key
        const changed = added.find(key => !dynamicKeys.some(dynamicKey => !findSegmentStructureChange(raw[dynamicKey], templated[key])))
        if (changed !== undefined) return '/' + changed
    }
    return null
}

/*
 Filters with template expressions: an inserted value may only narrow a list. With the value "1 || _id!=1" the filter
 "definition.name==X && data.type==${params.a}" would return the entries of all types, and a quote that is not closed
 would swallow the conditions after it. So the values are marked while the template is evaluated, and the filter is
 parsed twice: with the values and without them. If a condition of the page is missing or an alternative was added,
 the list is empty. An "||" that the page writes itself in an expression still works: "${cond ? 'a==1 || b==1' : ''}".
 */
const FILTER_KEYS = ['f', 'filter', 'resultFilter', 'lookupFilter']
const NO_RESULT_FILTER = '_id==000000000000000000000000'
const VALUE_MARK = '\uE000'
// characters of the private use area: start (\uE...) and end (\uF...) of value number i
const START_MARK = 0xE000, END_MARK = 0xF000

// "${= ...}" and ### have their own meaning, there the whole filter counts as one value
const canMarkValues = filter => isDynamicValue(filter) && !filter.startsWith('${=') && !filter.includes('###')

// Tag function of the template of a filter. A value also has to stay inside of the string in the JSON text
const markValues = (texts, ...values) => texts.reduce((filter, text, i) => filter + VALUE_MARK +
    `${values[i - 1]}`.replace(/\\["\\/bfnrt]|###|[\\"\u0000-\u001f\uE000-\uF8FF]/g, m => m.length === 2 ? m : m === '"' ? '\\"' : m < ' ' ? ' ' : '') +
    VALUE_MARK + text)

const listConditions = ({parts, rest}) => [
    ...Object.keys(parts).flatMap(key => [].concat(parts[key]).map(({comparator, value}) => key + comparator + value)),
    ...rest.map(({value}) => String(value))
]

// what the page writes in the conditions: "data.a==<start>value<end>" -> "data.a==<start>", "<end>"
const getPageTexts = node => listConditions(node).flatMap(condition => condition
    .replace(/([\uE000-\uEFFF])[^\uF000-\uF8FF]*/g, '$1')
    .replace(/^[^\uE000-\uF8FF]*(?=[\uF000-\uF8FF])/, '')
    .split(/(?<=[\uE000-\uEFFF])/))

// alternatives of an "or", a single condition as well as a group
const getBranches = node => [
    ...listConditions(node).map(value => ({operator: 'and', parts: {}, rest: [{value}], groups: []})),
    ...node.groups
]

// the filter still has all conditions of the page at their place. More conditions are fine, more alternatives not
const isNarrower = (node, pageNode) => {
    if (node.operator !== pageNode.operator) {
        return false
    }
    if (pageNode.operator === 'or') {
        const branches = getBranches(node), pageBranches = getBranches(pageNode)
        return branches.length === pageBranches.length &&
            pageBranches.every(pageBranch => branches.some(branch => isNarrower(branch, pageBranch)))
    }
    const texts = getPageTexts(node)
    return getPageTexts(pageNode).every(text => texts.includes(text)) &&
        pageNode.groups.every(pageGroup => node.groups.some(group => isNarrower(group, pageGroup)))
}

const getLastComparator = text => (/[=~<>:!]$/.exec(text) || [''])[0]

const sealFilter = (filter, rawFilter) => {
    // text of the page, value, text, value, ...
    let parts = restoreQuotes(filter).split(VALUE_MARK)
    if (parts.length === 1) {
        parts.unshift('')
    }
    if (!parts.some((part, i) => i % 2 && /["()[\]\\|]/.test(part))) {
        return parts.join('')
    }
    // could be completed by the text after the value: "|" + "|", "\" + ")"
    parts = parts.map((part, i) => i % 2 ? part.replace(/\\+$|^\|(?!\|)|(?<!\|)\|$/g, '') : part)

    // what the page writes in the expressions
    const written = (rawFilter.match(/'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g) || []).join('').replace(/['`"\\]/g, '')
    if (!parts.some((part, i) => i % 2 === 0 && part.trim()) && !written.trim()) {
        // no conditions of the page: "${params.f}"
        return parts.join('')
    }
    const pageHasOr = written.includes('||') && ApiUtil.parseFilterV2('_id!=0 ' + written).operator === 'or'

    const parse = withValues => ApiUtil.parseFilterV2(parts.map((part, i) => i % 2 === 0 ? part :
        // the comparator is repeated: a "[" right after it has a meaning for the parser
        String.fromCharCode(START_MARK + i) + getLastComparator(parts[i - 1]) +
        (!withValues ? '' : pageHasOr ? `(${part})` : part) +
        String.fromCharCode(END_MARK + i) + getLastComparator(part)
    ).join(''))

    if (!isNarrower(parse(true), parse(false))) {
        console.warn('dataResolver: an inserted value would change the conditions of the filter - no results')
        return NO_RESULT_FILTER
    }
    return parts.join('')
}

/*
 Cache keys with template expressions: the inserted text can come from the request. With "News${params.id}" the id "Home"
 would replace the list "NewsHome" for everybody, and with "Job${params.place}${params.s}" the search for "Bern" would get
 the list of the place "Bern". So a mark of the segment and the inserted values are added: a value only leads to the entry
 of the same list with the same values. They are added at the end, lists are removed from the cache by the start of the key.
 */
const markCacheKey = (key, values, segmentStr, tpl) => {
    // the same for all requests: once per compiled template
    tpl.mark ??= createHash('sha1').update(segmentStr).digest('base64url')
    return `${key}~${tpl.mark}${JSON.stringify(values)}`
}

/**
 * Replaces the template expressions of one (raw) segment and returns the
 * resulting segment object. Moved 1:1 from resolveData.
 */
// segment strings whose repaired JSON was already reported - one log line per segment, not per request
const REPORTED_REPAIRS_MAX = 500
const reportedRepairs = new Set()

const reportRepairedSegment = (segmentStr, parseError, {scope, index}) => {
    if (reportedRepairs.has(segmentStr)) {
        return
    }
    if (reportedRepairs.size >= REPORTED_REPAIRS_MAX) {
        reportedRepairs.clear()
    }
    reportedRepairs.add(segmentStr)
    console.warn(`dataResolver ${scope?.page?.slug || '?'} segment ${index ?? '?'}: invalid JSON after templating, ` +
        `repaired (${parseError}). Most likely an escaped quote - backslashes are resolved once, ` +
        `write \\\\\\" for a quote (the data resolver editor marks such places)`)
}

// "if" that is false without any template expression
const isStaticFalse = (value) => value === false || value === 'false' || value === '${false}'

export const templateSegment = (rawSegment, {scope, resolvedData, context, editmode, dynamic, index}) => {
    // switched off segment (e.g. "if": "${false}" for debugging): skipped by the caller anyway,
    // no need to template it. Only a static debug key is kept, a templated one is not evaluated
    if (isStaticFalse(rawSegment.if)) {
        const skipped = {if: false}
        if (rawSegment.debug && !isDynamicValue(rawSegment.debug)) {
            skipped.debug = rawSegment.debug
        }
        return skipped
    }

    let tempBrowser
    if (rawSegment.website) {
        // exclude pipline from replacements
        tempBrowser = rawSegment.website.pipeline
        rawSegment.website.pipeline = null
    }

    let template = rawSegment
    for (const key of FILTER_KEYS) {
        if (canMarkValues(rawSegment[key])) {
            template = {...template, [key]: '${this.markValues`' + rawSegment[key] + '`}'}
        }
    }
    const rawCacheKey = rawSegment.cache?.key
    let cacheKeyValues = []
    if (canMarkValues(rawCacheKey)) {
        template = {...template, cache: {...rawSegment.cache, key: '${this.keepValues`' + rawCacheKey + '`}'}}
    }
    let segmentStr = JSON.stringify(template)

    // tpl nur ausführen wenn Template-Expressions vorhanden
    const needsTemplate = segmentStr.includes('${')

    let segment
    if (needsTemplate) {
        const tpl = compileCached(`
            const {${Object.keys(scope).join(',')}} = this.scope
            const {data} = this
            const Util = this.ResolverUtil
            const _e = Util.escapeForJson
            const _j = ${TYPED_JSON_FN_CODE}
            const ApiUtil = this.ApiUtil
            const ObjectId = this.ObjectId
            return \`${unescapeControlChars(toTypedValues(segmentStr))}\`
        `)

        // the browser inserts these two into its templates
        const params = ['data', 'tr'].includes(segmentKind(rawSegment)) ? toDataValues(scope.params) : scope.params

        const replacedSegmentStr = tpl.call({
            scope: params === scope.params ? scope : {...scope, params},
            data: resolvedData,
            context,
            editmode,
            dynamic,
            markValues,
            keepValues: (texts, ...values) => {
                cacheKeyValues = values.map(String)
                return String.raw({raw: texts}, ...cacheKeyValues)
            },
            ResolverUtil,
            ApiUtil,
            config,
            ObjectId
        }).replace(/"###/g, '').replace(/###"/g, '')

        const parsedJson = fixAndParseJSON(replacedSegmentStr)
        if(!parsedJson.fixed && parsedJson.errors.length > 0) {
            throw new Error(parsedJson.errors[0])
        }
        if (parsedJson.parseError) {
            reportRepairedSegment(segmentStr, parsedJson.parseError, {scope, index})
        }
        segment = parsedJson.json

        const change = findSegmentStructureChange(rawSegment, segment)
        if (change) {
            // most likely a request value with quotes that tried to inject keys
            console.warn(`dataResolver: segment structure changed by inserted values at ${change} - segment ignored`)
            throw new Error('Invalid parameters in data resolver')
        }

        for (const key of FILTER_KEYS) {
            if (isDynamicValue(rawSegment[key]) && typeof segment[key] === 'string') {
                segment[key] = sealFilter(segment[key], rawSegment[key])
            }
        }

        // an empty key stays empty: the list gets its key from the query then
        const cacheKey = segment.cache?.key
        if (cacheKey && cacheKey !== rawCacheKey) {
            segment.cache.key = markCacheKey(cacheKey, cacheKeyValues, segmentStr, tpl)
        }

        // "$if" and "d" (as string) are executed as code by the type resolver. If they contain a
        // template expression, the inserted value could come from the request:
        // - $if: the result is used as a value (true / false), not executed
        // - d: not allowed
        if (isDynamicValue(rawSegment.$if) && typeof segment.$if === 'string') {
            segment.$if = !['', 'false', '0', 'undefined', 'null', 'NaN'].includes(segment.$if.trim())
        }
        if (isDynamicValue(rawSegment.d) && typeof segment.d === 'string') {
            throw new Error('Template expressions in "d" are not allowed')
        }
        if (isDynamicValue(rawSegment.eval)) {
            throw new Error('Template expressions in "eval" are not allowed')
        }
    } else {
        const needsUnescape = segmentStr.includes('\\')
        if(needsUnescape || segmentStr.includes('###')){
            segmentStr = segmentStr.replace(/"###/g, '').replace(/###"/g, '')
            if(needsUnescape) {
                try {
                    segment = JSON.parse(segmentStr.replace(UNESCAPE_RE, (_, c) => UNESCAPE_MAP[c] ?? c))
                }catch (e){
                    segment = JSON.parse(segmentStr)
                }
            }else{
                segment = JSON.parse(segmentStr)
            }
        }else{
            segment = rawSegment
        }
    }


    if (tempBrowser) {
        segment.website.pipeline = tempBrowser
    }

    // a website url or pipeline with template expressions may contain values from the request -
    // the headless browser may then only open public http(s) urls (see browser.mjs)
    if (segment.website && (isDynamicValue(rawSegment.website?.url) ||
        (tempBrowser && JSON.stringify(tempBrowser).includes('${')))) {
        segment.website._restrictNetwork = true
    }

    return segment
}

/**
 * The segment type resolveData dispatches to. Same checks in the same order as
 * the if/else chain in resolveData - a segment with several type keys is
 * handled by the first one that matches.
 */
export const segmentKind = (segment) => {
    if (segment.access) return 'access'
    if (segment._data) return '_data'
    if (segment.resolveFrom) return 'resolveFrom'
    if (segment.data) return 'data'
    if (segment.t) return 't'
    if (segment.request) return 'request'
    if (segment.tr) return 'tr'
    if (segment['eval']) return 'eval'
    if (segment.reduce) return 'reduce'
    if (segment.subscription) return 'subscription'
    if (segment.system) return 'system'
    if (segment.keyValueGlobals) return 'keyValueGlobals'
    if (segment.session) return 'session'
    if (segment.user) return 'user'
    if (segment.keyValues) return 'keyValues'
    if (segment.website) return 'website'
    return 'custom'
}

// segment types that only work on data and can run in a worker thread
export const WORKER_SEGMENT_KINDS = new Set(['_data', 'data', 'eval', 'reduce', 'keyValueGlobals'])

// segment.data
export const resolveDataSegment = (segment, resolvedData) => {
    Object.keys(segment.data).forEach(k => {
        resolvedData[k] = segment.data[k]
    })
}

// segment.eval
export const resolveEvalSegment = (segment, resolvedData, scope, context) => {
    try {
        const tpl = compileCached('const {' + Object.keys(scope).join(',') + '} = this.scope; const {data} = this;' + segment.eval)
        tpl.call({data: resolvedData, scope, context})
    } catch (e) {
        if (!segment.ignoreError)
            throw e
    }
}

// segment.reduce
export const resolveReduceSegment = (segment, resolvedData, debugLog) => {
    try {
        resolveReduce(segment.reduce, resolvedData, resolvedData, {debugLog, debug: !!segment.debug})
    } catch (e) {
        debugLog.push({type:'error', message:`segment ${segment.key} can not be reduced: ${e.message}`})
        console.warn(`segment ${segment.key} can not be reduced`, e)
    }
}

// segment.keyValueGlobals
export const resolveKeyValueGlobalsSegment = async ({segment, db, context, resolvedData, subscriptions}) => {

    const hasManage = await ApiUtil.userHasCapability(db, context, CAPABILITY_MANAGE_KEYVALUES)
    const dataKey = segment.key || 'keyValueGlobals'

    // owner-aware mode ("owned": true): a logged in user also sees entries that
    // belong to them (createdBy / junior) or one of their groups (ownerGroup),
    // even when ispublic is false. Per-user result -> not from the shared cache.
    const owned = segment.owned && !hasManage && ApiUtil.isUserLoggedIn(context)

    const readOptions = {parse: true, includeMetaData: segment.includeMetaData}
    if (owned) {
        readOptions.owner = true
        readOptions.cache = false
    } else {
        // if user don't have capability to manage keys he can only see the public ones
        readOptions.public = segment.public!==undefined ? segment.public : !hasManage
        readOptions.cache = true
    }

    const map = await ApiUtil.keyValueGlobalMap(db, context, segment.keyValueGlobals, readOptions)

    resolvedData[dataKey] = map

    if(segment.subscribe) {
        subscriptions.push({query: 'action keys data{_id key value}',
            variables:{'keys':JSON.stringify(segment.keyValueGlobals)},
            autoUpdate:true,
            updateMap: [{toKey:`${dataKey}.\${fromKey}`,fromKey:'key', fromValueKey: 'value', parse:true}],
            callback: false, name: 'subscribeKeyValueGlobal'})
    }
}
