import {ObjectId} from 'mongodb'
import ClientUtil from '../../client/util/index.mjs'
import {getType} from '../../util/types.mjs'
import Util from './index.mjs'
import {groupRightsContext} from './access.mjs'
import {CAPABILITY_MANAGE_SAME_GROUP, CAPABILITY_MANAGE_OTHER_USERS} from '../../util/capabilities.mjs'
import Cache from '../../util/cache.mjs'
import Hook from '../../util/hook.cjs'

// How long subQuery results are cached (in milliseconds)
const SUBQUERY_CACHE_TTL_MS = 10000

/**
 * Key under which a deep search match entry carries its metadata. The property
 * is defined non-enumerable, so neither JSON.stringify nor the BSON serializer
 * ever sees it - it exists purely so AggregationBuilderV2 can recognise and
 * merge several deep searches on the same field.
 */
export const DEEP_SEARCH_META = '__deepSearch__'

/**
 * Body of the server-side deep search function. It takes an ARRAY of patterns:
 * non-negated requires every pattern to match, negated requires none to match -
 * which is exactly the AND semantics of separate $expr entries inside an $and.
 * Emitting the array form even for a single pattern is what allows several deep
 * searches to be merged later without generating a different body.
 */
const deepSearchFunctionBody = (negate) => `function(data, patterns) {
                if (data === null || data === undefined) return false;
                var haystack = (typeof data === 'object') ? JSON.stringify(data) : String(data);
                for (var i = 0; i < patterns.length; i++) {
                    if (${negate ? '' : '!'}new RegExp(patterns[i], 'i').test(haystack)) return false;
                }
                return true;
            }`

// MongoDB refuses long patterns (from about 7900 characters) and null bytes, the whole query would fail. Only bots
// search for that, such a term is found nowhere. 5000 = about 1400 characters of normal text
const MAX_PATTERN_LENGTH = 5000

/**
 * Condition of a deep search: the value of the field as JSON text contains every pattern (negate: none).
 * MongoDB converts the value itself, 6-9x faster than the server-side JavaScript above. That is only the
 * fallback per document if a value can't be converted: text over 16 MB, and every object with MongoDB < 8.3
 * or an older featureCompatibilityVersion. It costs nothing if it is not needed.
 */
export const createDeepSearchExpr = ({field, negate, patterns}) => {
    const usable = patterns.filter(pattern => pattern.length <= MAX_PATTERN_LENGTH && !pattern.includes('\0'))
    if (!negate && usable.length < patterns.length) return {$literal: false}

    const input = '$' + field
    const matches = usable.map(pattern => ({$regexMatch: {input: '$$text', regex: {$literal: pattern}, options: 'i'}}))
    return {
        $let: {
            vars: {text: {$convert: {input, to: 'string', onError: false, onNull: null}}},
            in: {
                $cond: [
                    {$eq: ['$$text', false]},
                    {$function: {body: deepSearchFunctionBody(negate), args: [input, {$literal: usable}], lang: 'js'}},
                    // a document without a value never matches, also not if negated
                    {$and: negate ? [{$ne: ['$$text', null]}, ...matches.map(match => ({$not: [match]}))] : matches}
                ]
            }
        }
    }
}

/**
 * Splits the inner part of an array filter value ("a, \"b, c\"") at commas
 * that are not inside double quotes, trims each item and removes the quotes:
 * ['a', 'b, c']. A plain split(',') tore "Bern, Stadt" apart.
 */
export const splitArrayValues = (inner) => {
    const items = []
    let current = '', inQuote = false
    for (let i = 0; i < inner.length; i++) {
        const c = inner[i]
        if (c === '\\' && inQuote && inner[i + 1] === '"') { current += '"'; i++; continue }
        if (c === '"') { inQuote = !inQuote; current += c; continue }
        if (c === ',' && !inQuote) { items.push(current); current = ''; continue }
        current += c
    }
    items.push(current)
    return items.map(f => {
        f = f.trim()
        return f.length > 1 && f.startsWith('"') && f.endsWith('"') ? f.slice(1, -1) : f
    })
}

// ─── Comparator maps ──────────────────────────────────────────────────────────

export const comparatorMap = {
    ':':   '$regex',
    '=':   '$regex',
    '~':  '$regex',
    '=~':  '$regex',
    '!~':  '$regex', /* ~ ---> Alt+N */
    '~~':  '$deepSearch',  /* searches the whole value, including nested objects */
    '!~~': '$deepSearch',
    '==':  '$eq',
    '===': '$eq',
    '>':   '$gt',
    '>=':  '$gte',
    '<':   '$lt',
    '<=':  '$lte',
    '!=':  '$regex',
    '^=':  '$regex',  /* begins with */
    '$=':  '$regex',  /* ends with */
    '!==': '$ne'
}

// Set gives O(1) lookup instead of O(n) Array.indexOf
const RANGE_COMPARATORS = new Set(['$gt', '$gte', '$lt', '$lte'])

// A 24 hex char value is an ObjectId. Accents are meaningless there, but the
// expansion would still turn every a/c/e into a character class
// ("60486d12147[aáàâåãä]373...") and make the regex needlessly expensive.
const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i

const makeAccentInsensitive = (str) => {
    if (OBJECT_ID_PATTERN.test(str)) return str
    return str
        .replace(/ss|ß|ẞ/gi, '(?:ss|ß|ẞ)')
        .replace(/ae|ä/gi, '(?:ae|ä)')
        .replace(/oe|ö/gi, '(?:oe|ö)')
        .replace(/ue|ü/gi, '(?:ue|ü)')
        .replace(/[aáàâåãä]/gi, '[aáàâåãä]')
        .replace(/[eéèêë]/gi, '[eéèêë]')
        .replace(/[iíìîï]/gi, '[iíìîï]')
        .replace(/[oóòôõö]/gi, '[oóòôõö]')
        .replace(/[uúùûü]/gi, '[uúùûü]')
        .replace(/[cç]/gi, '[cç]')
        .replace(/[nñ]/gi, '[nñ]')
}

export const addFilterToMatchV2 = async ({ db, debugInfo, filterKey, filterValue,
                                             type, subQuery, multi, filterOptions, match }) => {
    // Normalize once so every branch below can access these unguarded.
    const options = filterOptions ?? {}
    const rawComparator = options.comparator ?? ''

    // Set by the deep search branch below so the pushed match entry can be
    // tagged for later merging.
    let deepSearchMeta = null

    if (rawComparator && !comparatorMap[rawComparator] && debugInfo) {
        debugInfo.push({ code: 'unknownComparator',
            message: `Unknown comparator "${rawComparator}", falling back to regex match` })
    }

    let comparator = comparatorMap[rawComparator] ?? '$regex'

    // $regex is not meaningful for Boolean / ID / Float – fall back to $eq / $ne
    if (comparator === '$regex' && (type === 'Boolean' || type === 'ID' || type === 'Float')) {
        comparator = rawComparator === '!=' ? '$ne' : '$eq'
    }

    // ── Type-specific value coercion ──────────────────────────────────────────

    // Deep search is used when explicitly requested via ? / !?, or implicitly when
    // a regex filter targets an Object field at its root (info=vertrag). A plain
    // regex can never match an Object value, so the root case would silently
    // return nothing otherwise. Sub paths (info.foo.name) are NOT included: there
    // the value is usually a scalar and a plain regex is both correct and
    // indexable. "begins/ends with" makes no sense for the JSON text of an object.
    const isAnchored = rawComparator === '^=' || rawComparator === '$='
    const isDeepSearch =
        comparator === '$deepSearch' ||
        (comparator === '$regex' && !isAnchored && type === 'Object' && !filterKey.includes('.'))

    if (isDeepSearch) {
        if (!db || db._versionInt < 5) {
            if (debugInfo) {
                debugInfo.push({
                    code: 'deepSearchUnsupported',
                    message: 'Deep search requires MongoDB 5 or newer'
                })
            }
            return false
        }

        if (subQuery) {
            // filterKey is rewritten to '$expr' below, which cannot be nested
            // under a sub-collection field path.
            if (debugInfo) {
                debugInfo.push({
                    code: 'deepSearchNoSubQuery',
                    message: 'Deep search is not supported on reference sub fields'
                })
            }
            return false
        }

        const negate = rawComparator.startsWith('!')

        // The patterns are passed in via `args` rather than interpolated into
        // the function body, and pre-escaped, so they can never break out of the
        // generated JS source (which MongoDB executes server-side via $function).
        const escapedValue = ClientUtil.escapeRegex(String(filterValue))

        // Same accent handling as the plain $regex branch below. Without it a
        // filter on a concrete field would match "Mueller" against "Müller"
        // while the vague search over the same data would not - one input box,
        // two behaviours. Note what makeAccentInsensitive actually does: it
        // equates the German transliterations (ue/ü, ae/ä, oe/ö, ss/ß) and adds
        // diacritic classes; a bare "u" is NOT treated as "ü".
        const escapedPattern = options.ignoreAccents !== false
            ? makeAccentInsensitive(escapedValue)
            : escapedValue

        // Remember what this expression tests, so several deep searches on the
        // same field can be collapsed into one downstream.
        deepSearchMeta = { field: filterKey, negate, patterns: [escapedPattern] }

        filterKey  = '$expr'

    } else if (type === 'ID') {
        if (filterValue) {
            if (filterValue.constructor !== ObjectId) {
                // "_id==true" is parsed as a boolean
                filterValue = String(filterValue)
            }
            if (filterValue.constructor === ObjectId) {
                // Already an ObjectId – nothing to do
            } else if (filterValue.startsWith('[') && filterValue.endsWith(']')) {
                // Array of IDs: "[id1,id2,...]"
                const rawIds = filterValue.slice(1, -1).split(',').map(id => id.trim())
                const ids = []

                for (const id of rawIds) {
                    // Use try/catch instead of calling isValid() + new ObjectId() separately,
                    // since the ObjectId constructor validates internally anyway.
                    try {
                        ids.push(new ObjectId(id))
                    } catch {
                        if (debugInfo) {
                            debugInfo.push({
                                code: 'invalidId',
                                message: 'Search for IDs. But at least one ID is not valid'
                            })
                        }
                        return false
                    }
                }

                filterValue = ids
                comparator  = comparator === '$ne' ? '$nin' : '$in'

            } else {
                // Single ID string
                try {
                    filterValue = new ObjectId(filterValue)
                } catch {
                    if (debugInfo) {
                        debugInfo.push({ message: 'Search for ID. But ID is not valid', code: 'invalidId' })
                    }
                    return false
                }
            }
        } else {
            // Empty / null ID filter – check for existence or absence
            if (comparator === '$ne') {
                match.push({$and:[
                        {[filterKey]: { $exists: true }},
                        {[filterKey]: { $ne: null }}
                    ]})
            } else {

                match.push({$or:[
                        { [filterKey]: { $exists: false } },
                        { [filterKey]: null },
                        { [filterKey]: { $size: 0 } }
                    ]})
            }
            return true
        }

    } else if (type === 'Boolean') {
        if (filterValue === 'true'  || filterValue === 'TRUE')  filterValue = true
        else if (filterValue === 'false' || filterValue === 'FALSE') filterValue = false

    } else if (type === 'Float') {
        filterValue = parseFloat(filterValue)

        if (isNaN(filterValue)) {
            if (debugInfo) {
                debugInfo.push({
                    code: 'invalidNumber',
                    message: `Search for a number on field ${filterKey}. But the value is not a valid number`
                })
            }
            return false
        }

    } else if (type === 'Object' && comparator === '$regex' && debugInfo) {
        // A plain regex can never match an Object value. Point the user at the
        // two options instead of silently returning no results.
        debugInfo.push({
            code: 'objectFilterNeedsPathOrDeepSearch',
            message: `Field ${filterKey} is an Object. Use a sub path (${filterKey}.name:value) or deep search (${filterKey}?value)`
        })
    }

    // ── Build the match expression ────────────────────────────────────────────

    let matchExpression

    if (deepSearchMeta) {
        matchExpression = createDeepSearchExpr(deepSearchMeta)

    } else if (RANGE_COMPARATORS.has(comparator)) {
        matchExpression = { [comparator]: type === 'ID' ? filterValue : parseFloat(filterValue) }

    } else if (comparator === '$ne' || comparator === '$eq') {
        const eqOp  = comparator === '$eq' ? '$in'  : '$nin'

        if (multi && filterValue && filterValue.constructor !== Array) {
            matchExpression = { [eqOp]: [filterValue] }

        } else if (filterValue === '') {
            matchExpression = { [eqOp]: [null, ''] }
            if (comparator !== '$eq') {
                matchExpression.$exists = true
                matchExpression.$not = { $size: 0 }
            }

        } else if (!options.inDoubleQuotes && filterValue === 'null') {
            matchExpression = { [comparator]: null }

        } else if (filterValue?.constructor === ObjectId) {
            matchExpression = { [comparator]: filterValue }

        } else if (ObjectId.isValid(filterValue)) {
            // The id may be stored as ObjectId or as string. $in matches the
            // same documents as the former $or of two $eq, but keeps a single
            // index bound on the field. For $ne it has to be $nin: the former
            // $or of two $ne was true for every document and filtered nothing.
            // No early return any more, so a filter on a reference sub field
            // is resolved through the sub query below like every other value.
            matchExpression = { [eqOp]: [new ObjectId(filterValue), filterValue.toString()] }

        } else {
            if (options.inDoubleQuotes) {
                matchExpression = { [comparator]: filterValue }
            } else if (filterValue === true || filterValue === false) {
                matchExpression = { [comparator]: filterValue }
            } else if (!isNaN(filterValue)) {
                matchExpression = { [comparator]: parseFloat(filterValue) }
            } else if (
                filterValue?.constructor === String &&
                filterValue.startsWith('[') &&
                filterValue.endsWith(']')
            ) {
                matchExpression = {
                    $in: splitArrayValues(filterValue.slice(1, -1))
                }
            } else {
                matchExpression = { [comparator]: filterValue }
            }

        }

    } else if (comparator === '$regex') {
        if (filterValue === undefined || filterValue === null) filterValue = ''
        if (filterValue.constructor !== String) filterValue = String(filterValue)

        let finalValue

        if (rawComparator.includes('~')) {
            const regParts = filterValue.match(/^\/(.*?)\/([gim]*)$/)
            finalValue = regParts ? new RegExp(regParts[1], regParts[2]) : new RegExp(filterValue)
        } else {
            const escapedValue = ClientUtil.escapeRegex(filterValue)
            const patternSource = options.ignoreAccents !== false
                ? makeAccentInsensitive(escapedValue)
                : escapedValue
            finalValue = new RegExp(
                (rawComparator === '^=' ? '^' : '') + patternSource + (rawComparator === '$=' ? '$' : ''), 'i')
        }

        matchExpression = rawComparator.includes('!')
            ? { $not: finalValue }
            : finalValue

    } else {
        matchExpression = { [comparator]: filterValue }
    }

    // ── SubQuery: resolve IDs from a related collection ───────────────────────
    // Results are cached via Cache to avoid redundant DB round-trips when the
    // same sub-collection + condition appears more than once within a request.
    if (subQuery) {
        // $not only means "negate the whole condition" when it is the sole key.
        // Alongside other operators (e.g. { $nin, $exists, $not }) the expression
        // must be passed through to the sub-collection unchanged.
        const keys = matchExpression?.constructor === Object ? Object.keys(matchExpression) : []
        const isNegated = keys.length === 1 && keys[0] === '$not'
        const subFilter = isNegated ? matchExpression.$not : matchExpression

        const cacheKey = `subquery:${subQuery.type}:${subQuery.name}:` +
            JSON.stringify(subFilter, (k, v) => v instanceof RegExp ? `__re__:${v.source}:${v.flags}` : v)

        let ids = Cache.get(cacheKey)
        if (!ids) {
            // only _id is used - don't transfer and decode the whole documents
            ids = (await db.collection(subQuery.type).find({ [subQuery.name]: subFilter }, { projection: { _id: 1 } }).toArray())
                .map(item => item._id)
            Cache.set(cacheKey, ids, SUBQUERY_CACHE_TTL_MS)
        }

        matchExpression = { [isNegated ? '$nin' : '$in']: ids }
    }

    const matchEntry = { [filterKey]: matchExpression }

    if (deepSearchMeta) {
        // Non-enumerable: invisible to JSON.stringify and to BSON serialization,
        // so it never reaches MongoDB.
        Object.defineProperty(matchEntry, DEEP_SEARCH_META, {
            value: deepSearchMeta,
            enumerable: false,
            writable: true,
            configurable: true
        })
    }

    match.push(matchEntry)

    return true
}

// ─── extendWithOwnerGroupMatch ────────────────────────────────────────────────

/** Extends a match object to restrict results to documents owned by the user's group(s). */
export const extendWithOwnerGroupMatch = (typeDefinition, context, match, userFilter) => {
    if (!typeDefinition) return match

    const ownerGroup = typeDefinition.fields.find(f => f.name === 'ownerGroup')
    if (!ownerGroup) return match

    if (context.group?.length > 0) {
        const ownerMatch = { ownerGroup: { $in: context.group.map(f => new ObjectId(f)) } }
        match = match && Object.keys(match).length > 0
            ? { $or: [match, ownerMatch] }
            : ownerMatch
    } else if (!userFilter) {
        if (!match) match = {}
        match.ownerGroup = {}
    }

    return match
}

// ─── createMatchForCurrentUser ────────────────────────────────────────────────

/**
 * Builds a MongoDB match that limits results to documents the current user
 * is allowed to see, based on role, group membership, and type-level access config.
 * @param allGroupMembers also for members of a group who get no rights through it (groupRightsContext)
 */
export const createMatchForCurrentUser = async ({ typeName, db, context, operation = 'read', allGroupMembers = false }) => {
    let match
    const groupContext = allGroupMembers ? context : await groupRightsContext(db, context)

    if (typeName === 'UserRole') {
        match = { name: { $in: ['subscriber', context.role] } }
        const typeDefinition = getType(typeName)
        match = extendWithOwnerGroupMatch(typeDefinition, groupContext, match, true)

    } else if (typeName === 'User') {
        match = { _id: { $in: await Util.userAndJuniorIds(db, context.id) } }

        if (context.group?.length > 0) {
            const userCanManageSameGroup = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_SAME_GROUP)
            if (userCanManageSameGroup) {
                match = { $or: [match, { group: { $in: context.group.map(f => new ObjectId(f)) } }] }
            }
        }

    } else {


        if(context.accessScope && context.accessScope.length > 0){
            // oauth access scope
            if(context.accessScope.includes('user:read')){
                match = { createdBy: { $in: await Util.userAndJuniorIds(db, context.id) } }
                return match
            }
        }




        const typeDefinition = getType(typeName)
        let userFilter = true

        if (typeDefinition) {
            if (typeDefinition.noUserRelation) userFilter = false

            if (typeDefinition.access?.[operation]) {
                if (await Util.userHasCapability(db, context, typeDefinition.access[operation])) {
                    match = {}
                    if (typeDefinition.access[operation].type === 'roleAndUser') {
                        if (userFilter) {
                            match = { createdBy: { $in: await Util.userAndJuniorIds(db, context.id) } }
                        }
                        match = extendWithOwnerGroupMatch(typeDefinition, groupContext, match, userFilter)
                    }
                    // User has general access rights for this type
                    return match
                } else {
                    // User lacks permission – return undefined to signal no access
                    return
                }
            }
        }

        if (userFilter) {
            match = { createdBy: { $in: await Util.userAndJuniorIds(db, context.id) } }
        }

        match = extendWithOwnerGroupMatch(typeDefinition, groupContext, match, userFilter)
    }

    return match
}

// ids of the documents that fulfil the match, an empty match needs no query
const filterIdsByMatch = async ({db, collectionName, ids, match}) => {
    if (Object.keys(match).length === 0) {
        return new Set(ids.map(id => id.toString()))
    }
    const docs = await db.collection(collectionName)
        .find({$and: [{_id: {$in: ids}}, match]}, {projection: {_id: 1}}).toArray()
    return new Set(docs.map(doc => doc._id.toString()))
}

/**
 * The ids of the given documents the user may read (same match as the lists use, users with
 * manage_other_users read everything). Imports check this before they compare anything with
 * an existing document, so the result never tells something about entries of other users.
 * @param ids [ObjectId]
 * @returns {Promise<Set<string>>}
 */
export const filterReadableIds = async ({db, context, typeName, collectionName, ids}) => {
    if (!ids || ids.length === 0) {
        return new Set()
    }
    const canSeeAll = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)
    let match = canSeeAll ? {} : await createMatchForCurrentUser({typeName, db, context})
    if (!match) {
        return new Set()
    }
    // user restrictions (extension userrestriction) - like GenericResolver, also for users who see everything
    match = {...match}
    Hook.call('enhanceTypeMatch', {type: typeName, context, match})
    return filterIdsByMatch({db, collectionName: collectionName || typeName, ids, match})
}

/**
 * The ids of the given documents the user may change: same rights check as GenericResolver.updateEntity
 * does, without writing (e.g. for imports and dry runs), one query for all ids. Keep in sync with updateEntity.
 * @param ids [ObjectId]
 * @returns {Promise<Set<string>>}
 */
export const filterUpdatableIds = async ({db, context, typeName, collectionName, ids}) => {
    if (!ids || ids.length === 0 || !await Util.userHasAccessRights(db, context, {typeName, access: 'update'})) {
        return new Set()
    }
    const match = await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS) ?
        {} : await createMatchForCurrentUser({typeName, db, context, operation: 'update'})
    return match ? filterIdsByMatch({db, collectionName: collectionName || typeName, ids, match}) : new Set()
}

/**
 * filterUpdatableIds for one document
 * @returns {Promise<boolean>}
 */
export const userCanUpdateDoc = async ({_id, ...args}) => (await filterUpdatableIds({...args, ids: [_id]})).size > 0

/**
 * Same rights check as GenericResolver.deleteEnity does, without deleting (e.g. for dry runs).
 * Keep in sync with deleteEnity.
 * @returns {Promise<boolean>}
 */
export const userCanDeleteDoc = async ({db, context, typeName, collectionName, _id}) => {
    if (!await Util.userHasAccessRights(db, context, {typeName, access: 'delete'})) {
        return false
    }
    if (await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS)) {
        return true
    }
    const match = await createMatchForCurrentUser({typeName, db, context, operation: 'delete'})
    if (!match) {
        return false
    }
    return await db.collection(collectionName || typeName).countDocuments({$and: [{_id}, match]}, {limit: 1}) > 0
}

/**
 * Same rights check as GenericResolver.createEntity does, without writing (e.g. for dry runs):
 * access rights of the user plus the capability of the type definition (access.create).
 * @returns {Promise<boolean>}
 */
export const userCanCreate = async ({db, context, typeName}) => {
    if (!await Util.userHasAccessRights(db, context, {typeName, access: 'create'})) {
        return false
    }
    const typeDefinition = getType(typeName)
    if (typeDefinition && typeDefinition.access && typeDefinition.access.create) {
        return await Util.userHasCapability(db, context, typeDefinition.access.create)
    }
    return true
}

// ─── makeAllMatchAnAndMatch ───────────────────────────────────────────────────

/**
 * Moves all top-level keys (except $and) into match.$and so that subsequent
 * conditions can be safely appended without clobbering existing ones.
 *
 * Uses for…in instead of Object.keys() to avoid allocating an intermediate array.
 */
export const makeAllMatchAnAndMatch = (match) => {
    if (!match) return
    for (const k in match) {
        if (k === '$and') continue
        if (!match.$and) match.$and = []
        match.$and.push({ [k]: match[k] })
        delete match[k]
    }
}