import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {createMatchForCurrentUser, filterReadableIds} from '../../../api/util/dbquery.mjs'
import {groupRightsContext} from '../../../api/util/access.mjs'
import {getGenericTypeDefinitionWithStructure} from '../../genericdata/util/index.mjs'
import {getPublicReadFilter} from '../../genericdata/util/publicFilter.mjs'
import ClientUtil from '../../../client/util/index.mjs'
import Hook from '../../../util/hook.cjs'
import {SEARCH_COLLECTION, getIndexedTypes, isSearchActive, DEFAULT_LANGUAGE, ANY_LANGUAGE, textLanguage} from './config.mjs'
import {MAX_WORD_LENGTH} from './extract.mjs'
import {findCorrections} from './fuzzy.mjs'

const MAX_LIMIT = 50

// optional measuring: timings (object) gets the milliseconds per step (search api with timings=1)
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
const timed = async (timings, name, fn) => {
    if (!timings) return fn()
    const start = now()
    try {
        return await fn()
    } finally {
        timings[name] = Math.round(((timings[name] || 0) + now() - start) * 10) / 10
    }
}
const SNIPPET_LENGTH = 180
// the substring search cannot use an index: it is stopped after this time and the hits found so far are used
const SUBSTRING_SEARCH_MAX_MS = 500

const getViewer = async (db, context) => {
    const id = context && context.id
    let capabilities = []
    if (id) {
        const user = await Util.userById(db, id)
        const role = user && user.role ? await Util.getUserRoles(db, user.role) : null
        capabilities = (role && role.capabilities) || []
    }
    return {
        isGuest: !id,
        canSeeAll: await Util.userHasCapability(db, context, CAPABILITY_MANAGE_OTHER_USERS),
        ids: await Util.userAndJuniorIds(db, id),
        groups: ((await groupRightsContext(db, context))?.group || []).map(g => new ObjectId(g)),
        roles: ['anonymous', ...capabilities]
    }
}

// values of a field in a match (top level, $in and inside $or / $and)
const collectMatchValues = (match, key, values = []) => {
    if (!match || typeof match !== 'object') return values
    const value = match[key]
    if (value !== undefined) {
        if (value && value.$in) values.push(...value.$in)
        else if (value && typeof value === 'object' && !(value instanceof ObjectId) && !Array.isArray(value)) {
            // other operators: not usable for the pre-filter
        } else values.push(...(Array.isArray(value) ? value : [value]))
    }
    ;[...(match.$or || []), ...(match.$and || [])].forEach(sub => collectMatchValues(sub, key, values))
    return values
}

// whether a match still filters on this field (top level or inside $or / $and)
const hasMatchKey = (match, key) => !!match && typeof match === 'object' &&
    (match[key] !== undefined || [...(match.$or || []), ...(match.$and || [])].some(sub => hasMatchKey(sub, key)))

/**
 * Rough pre-filter in the index (the final check is done on the documents themselves).
 * User restrictions (hook enhanceTypeMatch, extension userrestriction) can extend what a user sees:
 * more users / groups (ownerGroup, createdBy) or no user relation at all ($remove) - the pre-filter
 * has to include these entries, otherwise they would never reach the final check.
 */
export const viewerMatch = (viewer, context, types) => {
    if (viewer.canSeeAll) return {}
    const createdBy = [...viewer.ids], ownerGroup = [...viewer.groups], unrestrictedTypes = []
    for (const type of types) {
        const probe = {createdBy: {$in: [...viewer.ids]}, ownerGroup: {$in: [...viewer.groups]}}
        Hook.call('enhanceTypeMatch', {type, context, match: probe})
        const probeCreatedBy = collectMatchValues(probe, 'createdBy'), probeOwnerGroup = collectMatchValues(probe, 'ownerGroup')
        if (!hasMatchKey(probe, 'createdBy') && !hasMatchKey(probe, 'ownerGroup')) {
            // no user relation left: all entries of the type are candidates
            unrestrictedTypes.push(type)
        }
        createdBy.push(...probeCreatedBy)
        ownerGroup.push(...probeOwnerGroup)
    }
    const unique = (list) => [...new Map(list.map(v => [String(v), v])).values()]
    return {
        $or: [
            {createdBy: {$in: unique(createdBy)}},
            {ownerGroup: {$in: unique(ownerGroup)}},
            {readRoles: {$in: viewer.roles}},
            ...(unrestrictedTypes.length > 0 ? [{type: {$in: unrestrictedTypes}}] : [])
        ]
    }
}

// same splitting as toWords in extract.mjs
const searchTerms = (query) => String(query).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2)

// German compounds: "wasser versorgung" is one word in the text ("Wasserversorgung"), the text index does not split
// compounds. For 2 to 4 terms the joined neighbours and the whole query joined are searched as well
const MAX_COMPOUND_TERMS = 4
const compoundVariants = (terms) => {
    if (terms.length < 2 || terms.length > MAX_COMPOUND_TERMS) return []
    const variants = new Set()
    for (let i = 0; i < terms.length - 1; i++) {
        variants.add(terms[i] + terms[i + 1])
    }
    variants.add(terms.join(''))
    return [...variants]
}

// bonus for hits whose title contains all terms (also joined, e.g. "Wasserversorgung" for "wasser versorgung"):
// the text search combines the terms with OR, these hits should come first
const ALL_TERMS_IN_TITLE_BONUS = 10

const makeSnippet = (parts, terms, allowedFields) => {
    const usable = allowedFields ? parts.filter(p => allowedFields.includes(p.f)) : parts
    // match stems too: "turniere" -> "turnier"
    const probes = terms.map(t => t.length > 5 ? t.substring(0, t.length - 2) : t)
    for (const part of usable) {
        const lower = part.t.toLowerCase()
        let pos = -1
        for (const probe of probes) {
            pos = lower.indexOf(probe)
            if (pos >= 0) break
        }
        if (pos >= 0) {
            const start = Math.max(0, pos - Math.floor(SNIPPET_LENGTH / 3))
            const text = part.t.substring(start, start + SNIPPET_LENGTH)
            return {field: part.f, snippet: (start > 0 ? '…' : '') + text + (start + SNIPPET_LENGTH < part.t.length ? '…' : '')}
        }
    }
    const first = usable[0]
    return first ? {field: first.f, snippet: first.t.substring(0, SNIPPET_LENGTH) + (first.t.length > SNIPPET_LENGTH ? '…' : '')} : {field: null, snippet: ''}
}

/**
 * Which candidates the viewer may read - same rules as a normal query of the type:
 * GenericData like GraphQL (createMatchForCurrentUser + access.read of the definition),
 * visitors without login only types with publicSearch. Other types: createMatchForCurrentUser,
 * public CmsPages for everybody.
 * Returns Map key "type:ref" -> {allowedFields} (null = all fields).
 */
const checkAccess = async (db, context, viewer, candidates) => {
    const allowed = new Map()
    const byGroup = new Map()
    // the same for every GenericData type: computed once, only when needed
    let genericDataMatch = null
    const getGenericDataMatch = () => {
        if (!genericDataMatch) genericDataMatch = createMatchForCurrentUser({typeName: 'GenericData', db, context})
        return genericDataMatch
    }
    for (const c of candidates) {
        const groupKey = c.type === 'GenericData' ? 'GenericData:' + c.definition : c.type
        if (!byGroup.has(groupKey)) byGroup.set(groupKey, [])
        byGroup.get(groupKey).push(c)
    }
    await Promise.all([...byGroup.values()].map(async (list) => {
        const type = list[0].type
        const refs = [...new Set(list.map(c => c.ref.toString()))].map(id => new ObjectId(id))
        let readable = new Set(), allowedFields = null

        if (type === 'GenericData') {
            const def = await getGenericTypeDefinitionWithStructure(db, {id: list[0].definition.toString()})
            const structure = def && def.structure
            if (!structure || !structure.access) return
            if (viewer.isGuest) {
                const publicSearch = structure.publicSearch
                if (!publicSearch) return
                let pickerFields = structure.searchFields || structure.pickerField || 'name'
                if (!Array.isArray(pickerFields)) pickerFields = [pickerFields]
                allowedFields = publicSearch.constructor === Object && Array.isArray(publicSearch.fields)
                    ? publicSearch.fields
                    : [...pickerFields, ...(structure.projectFields || [])]
            }
            // same order as GenericResolver.entities: base match, user restrictions (enhanceTypeMatch),
            // then the read rights of the type (genericdata hook beforeTypeLoaded). The rights of the type
            // come last on purpose: a restriction that extends createdBy must not open types like contact
            // forms that are only readable for certain roles (there createdBy is set back to the own ids)
            let match = {}
            if (!viewer.canSeeAll) {
                match = await getGenericDataMatch()
                if (!match) return
            }
            match = {...match}
            Hook.call('enhanceTypeMatch', {type: 'GenericData', context, match})
            const read = structure.access.read
            if (read) {
                const accessMatch = await Util.getAccessFilter(db, context, read)
                if (accessMatch.createdBy) {
                    match.createdBy = accessMatch.createdBy
                } else if (Object.keys(accessMatch).length > 0) {
                    // e.g. roleGroup without the role: {$or: [own entries, own group]} (same as genericdata beforeTypeLoaded)
                    match.$and = [...(match.$and || []), accessMatch]
                } else if (structure.publicSearch) {
                    // publicSearch: the type is declared public for the search and the reader meets access.read -
                    // all entries readable (like the search api before the index), only user restrictions apply
                    match = {}
                    Hook.call('enhanceTypeMatch', {type: 'GenericData', context, match})
                } else if (read.force) {
                    // entries of others readable (like GraphQL)
                    delete match.createdBy
                }
            }
            // condition every reader has to meet (e.g. no drafts), like GraphQL
            const publicFilter = await getPublicReadFilter(db, context, structure)
            if (publicFilter) {
                match.$and = [...(match.$and || []), publicFilter]
            }
            const docs = await db.collection('GenericData')
                .find({$and: [{_id: {$in: refs}}, {definition: def._id}, match]}, {projection: {_id: 1}}).toArray()
            readable = new Set(docs.map(d => d._id.toString()))
        } else {
            // filterReadableIds: rights of the type and user restrictions (without restrictions no query for admins)
            readable = await filterReadableIds({db, context, typeName: type, ids: refs})
            if (!viewer.canSeeAll) {
                // public CmsPages
                list.filter(c => (c.readRoles || []).some(r => viewer.roles.includes(r))).forEach(c => readable.add(c.ref.toString()))
            }
        }
        readable.forEach(id => allowed.set(type + ':' + id, {allowedFields}))
    }))
    return allowed
}

const adminUrl = (hit) => {
    if (hit.type === 'GenericData') {
        return `/admin/types/GenericData?fixType=GenericData&meta=${encodeURIComponent(hit.genericType)}&open=${hit.ref}`
    }
    return `/admin/types/${hit.type}?open=${hit.ref}`
}

/**
 * Full text search over the SearchIndex with the rights of the given user.
 *
 *  query     search terms
 *  lang      language of the query (default: DEFAULT_LANGUAGE), entries without language are always included
 *  types     subset of the indexed types (types with searchIndex in build.json)
 *  genericTypes  only these GenericData types (names)
 *  fallbackBelow  the slower steps (prefix, fuzzy, substring) only run while there are fewer hits than this
 *            (default offset + limit). For callers that fetch more candidates than they show (e.g. to filter them
 *            afterwards), so that a large limit does not run all steps every time
 *  fuzzy     default true: if there are not enough hits, misspelled terms are corrected to similar words
 *  timings   optional object, gets the milliseconds per step (viewer, text, prefix, fuzzy, substring, access, parts)
 *
 * Returns {total, results: [{type, genericType, _id, title, field, snippet, score, lang, url, adminUrl}], corrections}
 * corrections (only if used): {term: [similar words that were searched as well]}
 * total = number of readable hits found (at most the candidates that were checked)
 */
export const search = async (db, context, {query, lang, types, genericTypes, limit = 10, offset = 0, fuzzy = true, fallbackBelow, timings} = {}) => {
    const q = String(query || '').trim()
    if (q.length < 2) {
        return {total: 0, results: []}
    }
    limit = Math.max(1, Math.min(parseInt(limit) || 10, MAX_LIMIT))
    offset = Math.max(0, parseInt(offset) || 0)
    const language = lang || DEFAULT_LANGUAGE
    const viewer = await timed(timings, 'viewer', () => getViewer(db, context))
    const collection = db.collection(SEARCH_COLLECTION)

    const indexedTypes = getIndexedTypes()
    const typeList = (Array.isArray(types) && types.length > 0 ? types : indexedTypes).filter(t => indexedTypes.includes(t))
    // extension not active (no index) or none of the requested types is indexed
    if (!isSearchActive() || typeList.length === 0) {
        return {total: 0, results: []}
    }
    const filter = {
        lang: {$in: [language, ANY_LANGUAGE]},
        type: {$in: typeList},
        ...viewerMatch(viewer, context, typeList)
    }
    if (Array.isArray(genericTypes) && genericTypes.length > 0) {
        if (typeList.length === 1 && typeList[0] === 'GenericData') {
            // only GenericData: a plain condition, so the index {type, genericType} narrows the substring search
            filter.genericType = {$in: genericTypes}
        } else {
            filter.$and = [{$or: [{type: {$ne: 'GenericData'}}, {genericType: {$in: genericTypes}}]}]
        }
    }
    const candidateLimit = Math.min((offset + limit) * 4, 400)
    const wanted = Math.min(fallbackBelow > 0 ? fallbackBelow : offset + limit, offset + limit)
    const needMore = () => candidates.length < wanted
    // candidates without text and parts (can be large) - the parts are loaded for the returned hits only
    const projection = {_id: 1, type: 1, ref: 1, definition: 1, genericType: 1, lang: 1, title: 1, readRoles: 1}

    const queryTerms = [...new Set(searchTerms(q))]
    const compounds = compoundVariants(queryTerms)
    let corrections = null

    // 0. several terms: AND - every term (or its correction, for typos) has to occur somewhere in the title or the
    //    text, also as part of a word ("wasser versogung" -> "Trinkwasserversorgung", "Versorgung mit Wasser").
    //    These hits are the result, ranked by the text search below. Without such hits: the usual steps (OR)
    const multiTerm = queryTerms.length > 1
    let alternatives = queryTerms.map(t => [t])
    let allTermsHits = null
    if (multiTerm) {
        if (fuzzy) {
            try {
                const found = await timed(timings, 'fuzzyWords', () => findCorrections(db, queryTerms))
                if (Object.keys(found).length > 0) {
                    corrections = found
                    alternatives = queryTerms.map(t => [t, ...(found[t] || [])])
                }
            } catch (e) {
                console.warn('search: fuzzy search failed', e.message)
            }
        }
        const allTermsMatch = {
            $and: alternatives.map(alts => ({
                $or: alts.flatMap(a => {
                    const regex = new RegExp(ClientUtil.escapeRegex(a), 'i')
                    return [{title: regex}, {'parts.t': regex}]
                })
            }))
        }
        try {
            allTermsHits = await timed(timings, 'allTerms', () => collection.find({$and: [filter, allTermsMatch]}, {projection})
                .maxTimeMS(SUBSTRING_SEARCH_MAX_MS).limit(candidateLimit).toArray())
        } catch (e) {
            if (e && (e.code === 50 || e.codeName === 'MaxTimeMSExpired')) {
                console.warn(`search: all terms search for "${q}" stopped after ${SUBSTRING_SEARCH_MAX_MS}ms`)
            } else {
                throw e
            }
        }
        if (timings) timings.allTermsHits = allTermsHits ? allTermsHits.length : 'stopped'
    }
    const correctionWords = corrections ? Object.values(corrections).flat() : []
    const textQuery = [q, ...compounds, ...correctionWords].join(' ')

    // 1. text search (stemming in the language of the entry, ranked)
    let candidates = await timed(timings, 'text', () => collection.aggregate([
        {$match: {$text: {$search: textQuery, $language: textLanguage(language)}, ...filter}},
        {$addFields: {score: {$meta: 'textScore'}}},
        {$sort: {score: -1}},
        {$limit: candidateLimit},
        {$project: {...projection, score: 1}}
    ]).toArray())
    if (timings) {
        timings.textHits = candidates.length
        // for diagnosis: the query of the text step and the file of this module
        timings.textQuery = {search: textQuery, language: textLanguage(language), filter: JSON.parse(JSON.stringify(filter))}
        timings.module = import.meta.url
    }

    // several terms with hits containing all of them: only these, scored by the text search
    const useAllTerms = !!(allTermsHits && allTermsHits.length > 0)
    if (useAllTerms) {
        const textScores = new Map(candidates.map(c => [c._id.toString(), c.score]))
        candidates = allTermsHits.map(c => ({...c, score: textScores.get(c._id.toString()) || 0.5}))
    }

    // 2. not enough hits: substring search (parts of words, article numbers, names)
    if (!useAllTerms && needMore()) {
        // one term (or e.g. an article number): the query as it is; several terms: every term somewhere (AND), so that
        // "wasser versorgung" also finds "Wasserversorgung"
        const inTitleOrParts = regex => ({$or: [{title: regex}, {'parts.t': regex}]})
        const substringMatch = queryTerms.length > 1
            ? {$and: queryTerms.map(t => inTitleOrParts(new RegExp(ClientUtil.escapeRegex(t), 'i')))}
            : inTitleOrParts(new RegExp(ClientUtil.escapeRegex(q), 'i'))
        const known = new Set(candidates.map(c => c._id.toString()))
        const addCandidates = (list) => list.forEach(c => {
            const id = c._id.toString()
            if (!known.has(id)) {
                known.add(id)
                candidates.push({...c, score: 0})
            }
        })
        // 2a. hits where every term is the beginning of a word: found via the index on words, then the same
        //     substring check as in 2b - so these are the same hits 2b finds, just fast
        // the longest term first: the index range is taken from it
        const terms = [...new Set(searchTerms(q).map(t => t.substring(0, MAX_WORD_LENGTH)))].sort((a, b) => b.length - a.length)
        if (terms.length > 0) {
            try {
                addCandidates(await timed(timings, 'prefix', () => collection.find({
                    $and: [filter, {words: {$all: terms.map(t => new RegExp('^' + ClientUtil.escapeRegex(t)))}}, substringMatch]
                }, {projection}).hint('search_words').limit(candidateLimit).toArray()))
            } catch (e) {
                // e.g. index not created yet: 2b finds these hits as well
                console.warn('search: prefix search failed', e.message)
            }
        }
        // 2c. still not enough: fuzzy - misspelled terms are replaced by similar words of the vocabulary,
        //     every term has to match (itself as beginning of a word or one of its corrections)
        const allTerms = [...new Set(searchTerms(q).map(t => t.substring(0, MAX_WORD_LENGTH)))]
        if (fuzzy && needMore() && allTerms.length > 0) {
            try {
                // several terms: already computed in step 0
                const found = corrections || await timed(timings, 'fuzzyWords', () => findCorrections(db, allTerms))
                if (Object.keys(found).length > 0) {
                    corrections = found
                    const termMatches = allTerms.map(t => ({
                        words: {$in: [new RegExp('^' + ClientUtil.escapeRegex(t)), ...(found[t] || [])]}
                    }))
                    addCandidates(await timed(timings, 'fuzzy', () => collection.find({$and: [filter, ...termMatches]}, {projection})
                        .limit(candidateLimit).toArray()))
                }
            } catch (e) {
                // e.g. vocabulary not built yet
                console.warn('search: fuzzy search failed', e.message)
            }
        }
        // 2b. still not enough: the rest (the term in the middle of a word), cannot use an index -> time limit
        if (needMore()) {
            try {
                addCandidates(await timed(timings, 'substring', () => collection.find({$and: [filter, substringMatch]}, {projection})
                    .maxTimeMS(SUBSTRING_SEARCH_MAX_MS).limit(candidateLimit).toArray()))
            } catch (e) {
                if (e && (e.code === 50 || e.codeName === 'MaxTimeMSExpired')) {
                    console.warn(`search: substring search for "${q}" stopped after ${SUBSTRING_SEARCH_MAX_MS}ms`)
                } else {
                    throw e
                }
            }
        }
    }

    // one hit per document (the best language)
    const best = new Map()
    for (const c of candidates) {
        const key = c.type + ':' + c.ref
        if (!best.has(key) || best.get(key).score < c.score) best.set(key, c)
    }
    if (multiTerm) {
        for (const c of best.values()) {
            const title = String(c.title || '').toLowerCase()
            if (alternatives.every(alts => alts.some(a => title.indexOf(a) >= 0))) {
                c.score = (c.score || 0) + ALL_TERMS_IN_TITLE_BONUS
            }
        }
    }
    const unique = [...best.values()].sort((a, b) => b.score - a.score)

    // 3. final check on the documents with the normal rights
    const allowed = await timed(timings, 'access', () => checkAccess(db, context, viewer, unique))
    const terms = [...searchTerms(q), ...(corrections ? Object.values(corrections).flat() : [])]
    const readable = unique.filter(c => allowed.has(c.type + ':' + c.ref))

    const page = readable.slice(offset, offset + limit)
    // the parts (texts per field) for snippets and urls, only for the returned hits
    const partsById = new Map()
    if (page.length > 0) {
        const docs = await timed(timings, 'parts', () => collection.find({_id: {$in: page.map(c => c._id)}}, {projection: {parts: 1}}).toArray())
        docs.forEach(d => partsById.set(d._id.toString(), d.parts || []))
    }

    const results = page.map(c => {
        const {allowedFields} = allowed.get(c.type + ':' + c.ref)
        const parts = partsById.get(c._id.toString()) || []
        const {field, snippet} = makeSnippet(parts, terms, allowedFields)
        const slugPart = c.type === 'CmsPage' ? parts.find(p => p.f === 'slug') : null
        return {
            type: c.type,
            ...(c.genericType ? {genericType: c.genericType} : {}),
            _id: c.ref.toString(),
            title: c.title,
            field,
            snippet,
            score: Math.round((c.score || 0) * 100) / 100,
            lang: c.lang,
            ...(slugPart ? {url: '/' + slugPart.t} : {}),
            adminUrl: adminUrl(c)
        }
    })
    return {total: readable.length, results, ...(corrections ? {corrections} : {})}
}
