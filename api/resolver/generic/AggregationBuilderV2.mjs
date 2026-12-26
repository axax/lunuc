import {ObjectId} from 'mongodb'
import Util from '../../util/index.mjs'
import { getType } from '../../../util/types.mjs'
import { getFormFieldsByType } from '../../../util/typesAdmin.mjs'
import config from '../../../gensrc/config.mjs'
import Hook from '../../../util/hook.cjs'
import {
    addFilterToMatchV2,
    makeAllMatchAnAndMatch,
    createDeepSearchExpr,
    DEEP_SEARCH_META
} from '../../util/dbquery.mjs'
import {batchLookups, onlyPerDocumentStages} from './lookupBatching.mjs'

// Credentials of a user. A reference to User (createdBy, ...) joins the whole document, and the result
// can end up in the browser (dataResolver, serverScript, Api) - these fields never do.
const USER_SECRET_FIELDS = ['password', 'signupToken', 'resetToken']

export default class AggregationBuilderV2 {

    constructor(type, fields, db, options) {
        this.type = type
        this.fields = fields
        this.db = db
        this.options = options
        // Per-instance cache for getFormFieldsByType results. Schema definitions are
        // stable for the lifetime of a single query, so caching avoids recomputing
        // them once per field (and per sub-field on references).
        this._typeFieldsCache = {}
        // Per-instance cache for createFieldDefinition results (string specs only).
        this._fieldDefCache = {}
    }

    /** Cached wrapper around getFormFieldsByType (keyed by type + flag). */
    _getFormFieldsByType(type, flag) {
        const key = flag ? `${type}::1` : type
        if (!(key in this._typeFieldsCache)) {
            this._typeFieldsCache[key] = getFormFieldsByType(type, flag)
        }
        return this._typeFieldsCache[key]
    }

    // ─── Pagination helpers ───────────────────────────────────────────────────

    getLimit() {
        const { limit } = this.options
        return limit ? parseInt(limit) : 10
    }

    getOffset() {
        const { offset, page } = this.options
        if (offset) return parseInt(offset)
        if (page && page > 0) return (page - 1) * this.getLimit()
        return 0
    }

    getPage() {
        return this.options.page || 1
    }

    /**
     * Parses the sort option string (e.g. "field1 asc, field2 desc") into a
     * MongoDB sort object. An explicit `false` returns an empty object, which
     * makes query() omit the $sort stage entirely.
     */
    getSort() {
        const { sort, lang, filter } = this.options;

        if (sort === false) return {};
        if (!sort) {
            if(filter){
                return {}
            }
            return {_id: -1};
        }
        if (typeof sort !== 'string') return sort;

        const typeFields = this._getFormFieldsByType(this.type);
        const sortObj = {};

        sort.split(',').forEach(val => {
            const [rawField, direction = 'asc'] = val.trim().split(/\s+/);
            const isLocalized = rawField.indexOf('.') < 0 && typeFields?.[rawField]?.localized;
            const fieldName = isLocalized ? `${rawField}.${lang}` : rawField;
            sortObj[fieldName] = direction.toLowerCase() === 'desc' ? -1 : 1;
        });

        return sortObj;
    }

    /** Parses a filter string into a structured filter object. Returns undefined if no filter given. */
    getParsedFilter(filterStr) {

        return filterStr ? Util.parseFilterV2(filterStr) : undefined
    }

    // ─── Lookup (MongoDB $lookup / join) ─────────────────────────────────────

    /**
     * Creates a $lookup stage and pushes it onto the lookups array.
     * For localized fields, a separate lookup is created for each configured language.
     */
    createAndAddLookup({ type, name, multi, localized }, lookups, { usePipeline, strictSingle, language }) {

        // Dedup on `as`: it is the output slot and must be unique, so two lookups
        // sharing it are always duplicates. The previous check compared localField,
        // which is undefined for pipeline lookups and `name.lang` for localized
        // ones - it never matched those and let duplicate joins through.
        const asField = language ? `${name}_${language}` : name
        if (lookups.some(l => l.$lookup?.as === asField)) {
            return
        }

        // Localized fields: create one lookup per language
        if (localized) {
            for (const lang of config.LANGUAGES) {
                this.createAndAddLookup({ type, name, multi }, lookups, { language: lang })
            }
            return {}
        }

        // localField / foreignField resolve the join through the _id index of the
        // referenced collection, for a single id and for an array of ids alike.
        // The former pipeline form matched with $expr: {$in: ['$_id', '$$ids']},
        // which cannot use an index - a scan of the whole referenced collection
        // for every document of the result.
        const lookup = {
            $lookup: {
                from: type,
                localField: language ? `${name}.${language}` : name,
                foreignField: '_id',
                as: asField
            }
        }

        // An additional pipeline (MongoDB 5.0+) runs on the joined documents
        // only; the caller pushes the $project that trims them.
        if (usePipeline) {
            lookup.$lookup.pipeline = []
            if (strictSingle && !multi) {
                // The former pipeline form compared a single reference with
                // $eq, so a single reference field that holds an array (data
                // not matching the definition) resolved to nothing. Kept as is:
                // this runs on the already joined documents only.
                lookup.$lookup.let = { [name]: `$${name}` }
                lookup.$lookup.pipeline.push({ $match: { $expr: { $eq: ['$_id', `$$${name}`] } } })
            }
        }

        lookups.push(lookup)
        if (type === 'User') {
            // own stage instead of a pipeline in the lookup: that would change the order of a multi reference
            lookups.push({ $unset: USER_SECRET_FIELDS.map(field => `${asField}.${field}`) })
        }
        return lookup
    }

    /**
     * Builds the $group expression for a single field.
     * Localized reference fields are grouped per language into a sub-document.
     */
    createGroup({ name, multi, localized, reference }) {
        if (reference && localized) {
            // Collect each language variant into a single grouped object
            const group = { $first: {} }
            for (const lang of config.LANGUAGES) {
                group.$first[lang] = `$${name}_${lang}`
            }
            return group
        }

        const fieldRef = multi ? `$${name}` : { $arrayElemAt: [`$${name}`, 0] }
        return { $first: fieldRef }
    }

    // ─── Filter / match building ──────────────────────────────────────────────

    /**
     * Adds filter conditions for a single field to the given match object.
     * Handles localized fields, reference fields, vague (full-text) search,
     * and nested Object fields.
     *
     * Returns true if at least one match condition was added.
     */
    async createFilterForField(
        { name, subQuery, reference, type, multi, localized, searchable, vagueSearchable },
        match,
        { exact, filters, isLocalizedPart }
    ) {
        if (!filters || searchable === false) return

        // ── Localized fields: recurse per language and merge results into match.$or ──
        if (localized) {
            const localizedMatches = []
            for (const lang of config.LANGUAGES) {
                await this.createFilterForField(
                    { name: `${name}.${lang}`, subQuery, reference },
                    localizedMatches,
                    { exact, filters, isLocalizedPart:true }
                )
            }

            // Group per-language conditions and merge them into the parent match
            if (localizedMatches.length > 0) {

                const localizedGroupMatches = {}, finalLocalizedMatch = []

                for(const localizedMatch of localizedMatches) {
                    if(localizedMatch.__filterKeyPart__) {
                        if (!localizedGroupMatches[localizedMatch.__filterKeyPart__]) {
                            localizedGroupMatches[localizedMatch.__filterKeyPart__] = []
                        }
                        localizedGroupMatches[localizedMatch.__filterKeyPart__].push(localizedMatch)
                        delete localizedMatch.__filterKeyPart__
                    }else{
                        finalLocalizedMatch.push(localizedMatch)
                    }
                }

                for (const localizedGroupMatch of Object.values(localizedGroupMatches)) {

                    finalLocalizedMatch.push({$or:localizedGroupMatch})
                }
                match.push(...finalLocalizedMatch)
            }
            return
        }

        // ── Resolve the matching filter part for this field ──
        const filterKey = name + (subQuery ? `.${subQuery.name}` : '')

        let filterPart = filters.parts[filterKey]
        if (reference && filters.parts[`${filterKey}._id`]) {
            // "field==id" and "field._id==id" mean the same: one must not replace the other
            filterPart = [].concat(filterPart || [], filters.parts[`${filterKey}._id`])
        }

        let filterKeyFirstPart
        if (!filterPart && !exact){
            filterKeyFirstPart = filterKey.split('.')[0]
            if(isLocalizedPart) {
                filterPart = filters.parts[filterKeyFirstPart]
            }
        }

        // ── Explicit filter on this specific field ──
        if (filterPart) {
            const filterPartArray = filterPart.constructor === Array ? filterPart : [filterPart]

            for (const filterPartItem of filterPartArray) {
                if(await addFilterToMatchV2({
                    filterKey: name,
                    subQuery,
                    filterValue: filterPartItem.value,
                    filterOptions: filterPartItem,
                    type: reference ? 'ID' : type,
                    multi,
                    match,
                    db: this.db,
                    debugInfo: this.debugInfo
                })){
                    if(filterKeyFirstPart) {
                        match[match.length-1].__filterKeyPart__ = `${filterKeyFirstPart}-${filterPartItem.value}`
                    }
                }

            }

        }

        if (type === 'Object') {
            // ── Object fields: check for nested sub-key filters (e.g. "meta.author"),
            //    also if there is a filter on the field itself ("data!=x data.status==y") ──
            for (const partFilterKey of Object.keys(filters.parts)) {
                if (!partFilterKey.startsWith(`${filterKey}.`)) continue

                filterPart = filters.parts[partFilterKey]
                const filterPartArray = filterPart.constructor === Array ? filterPart : [filterPart]

                for (const filterPartItem of filterPartArray) {

                    await addFilterToMatchV2({
                        filterKey: partFilterKey,
                        subQuery,
                        filterValue: filterPartItem.value,
                        filterOptions: filterPartItem,
                        match,
                        db: this.db,
                        debugInfo: this.debugInfo
                    })
                }
            }
        }

        // ── Vague (full-text / rest) search – skipped for exact, reference, and Boolean fields ──
        const isVagueEligible =
            !exact &&
            !reference &&
            vagueSearchable !== false &&
            type !== 'Boolean' &&
            type !== 'ID' &&
            (type !== 'Object' || vagueSearchable === true)

        if (isVagueEligible) {
            for (let i = 0; i < filters.rest.length; i++) {
                const restFilter = filters.rest[i]
                const restMatch = []
                await addFilterToMatchV2({
                    filterKey,
                    subQuery,
                    filterValue: restFilter.value,
                    filterOptions: restFilter,
                    type,
                    multi,
                    match: restMatch,
                    db: this.db,
                    debugInfo: this.debugInfo
                })

                if(restMatch.length === 0) continue

                if (!match.$$restQuery) match.$$restQuery = []
                // Bind the slot to the search-term index (i), NOT to a per-field
                // counter. $$restQuery is shared across all fields, so a per-field
                // counter drifts out of sync as soon as one field skips a term
                // (restMatch empty -> continue), which mixes terms into the wrong
                // slot. Indexing by i keeps each term in its own slot; the resulting
                // array may be sparse, which _buildRestQuery handles defensively.
                if (!match.$$restQuery[i]) {
                    match.$$restQuery[i] = { $: [], operator: filters.operator }
                }
                match.$$restQuery[i].$.push(...restMatch)
            }
        }
    }

    // ─── Field definition ─────────────────────────────────────────────────────

    /**
     * Normalises the various shorthand field formats into a unified field definition object.
     *
     * Supported input formats:
     *   - Plain string:            "title"
     *   - Localised string:        "title.localized"
     *   - Reference shorthand:     "image$Media" or "tags$[Tag]"
     *   - Object with array value: { categories: ['name', 'slug'] }
     *   - Object with options:     { title: { localized: true } }
     */
    createFieldDefinition(fieldData, type) {
        // String field specs are deterministic for a given (type, fieldData) and
        // are resolved many times (main loop, reference sub-fields, missing-field
        // discovery, nested filter groups). Cache them. Object specs are NOT cached
        // because building a stable cache key from them is unsafe. The returned
        // object is only ever read by callers (never mutated), so sharing it is safe.
        let cacheKey
        if (typeof fieldData === 'string') {
            cacheKey = `${type}::${fieldData}`
            const cached = this._fieldDefCache[cacheKey]
            if (cached) return cached
        }

        const typeFields = this._getFormFieldsByType(type)
        let fieldDefinition = {}

        if (fieldData.constructor === Object) {
            const [fieldName] = Object.keys(fieldData)
            if (fieldName) {
                fieldDefinition.name = fieldName
                let data = fieldData[fieldName]

                // Dot-notation key (e.g. { "categories.name": [...] }) – split into name + sub-fields
                if (fieldDefinition.name.indexOf('.') > 0) {
                    const [parent, child] = fieldDefinition.name.split('.')
                    fieldDefinition.name = parent
                    data = [child]
                }

                if (data.constructor === Array) {
                    // Reference field with explicit sub-fields to project
                    fieldDefinition.fields = data
                } else {
                    if (data.localized) fieldDefinition.projectLocal = true
                    if (data.substr) {
                        fieldDefinition.projectLocal = true
                        fieldDefinition.substr = data.substr
                    }
                }
            }

        } else if (fieldData.indexOf('$') > 0) {
            // Reference shorthand: "image$Media" or "tags$[Tag]"
            const [refName, refType] = fieldData.split('$')
            fieldDefinition.name = refName
            if (refType.startsWith('[')) {
                fieldDefinition.multi = true
                fieldDefinition.type = refType.slice(1, -1)
            } else {
                fieldDefinition.multi = false
                fieldDefinition.type = refType
            }

        } else {
            // Plain string, optionally suffixed with ".localized"
            if (fieldData.endsWith('.localized')) {
                fieldDefinition.projectLocal = true
                fieldDefinition.name = fieldData.split('.')[0]
            } else {
                fieldDefinition.name = fieldData
            }
        }

        // Merge with the type's schema definition (schema takes lower priority than explicit values)
        if (typeFields?.[fieldDefinition.name]) {
            fieldDefinition.existsInDefinition = true
            for (const key of Object.keys(typeFields[fieldDefinition.name])) {
                if (fieldDefinition[key] === undefined) {
                    fieldDefinition[key] = typeFields[fieldDefinition.name][key]
                }
            }
        } else if (fieldDefinition.name === 'createdBy') {
            // Built-in virtual reference to the User type
            fieldDefinition.reference = true
            fieldDefinition.type = 'User'
        }

        if(fieldDefinition.name === '_id') {
            fieldDefinition.type = 'ID'
            fieldDefinition.existsInDefinition = true
        }

        if (cacheKey) {
            this._fieldDefCache[cacheKey] = fieldDefinition
        }
        return fieldDefinition
    }

    // ─── Projection helpers ───────────────────────────────────────────────────

    /**
     * Recursively builds a MongoDB projection object for a reference field
     * that exposes only the specified sub-fields.
     */
    projectByField(fieldName, fields, projectResultData) {
        for (const subField of fields) {
            if (!subField) continue

            if (subField.constructor === Object) {
                const [key] = Object.keys(subField)
                if (key) {
                    if (subField[key].$map) {
                        // Inline $map expression – use as-is
                        projectResultData[`${fieldName}.${key}`] = subField[key]
                    } else {
                        // Nested object – recurse
                        this.projectByField(`${fieldName}.${key}`, subField[key], projectResultData)
                    }
                }
            } else {
                projectResultData[`${fieldName}.${subField}`] = 1
            }
        }
    }

    // ─── Main query builder ───────────────────────────────────────────────────

    /** Builds and returns the full MongoDB aggregation pipeline (dataQuery) and a count pipeline (countQuery). */
    async query() {
        this.startTimeAggregate = Date.now()
        this.debugInfo = []
        // Fields that were added solely because a filter references them. They must
        // contribute a match condition but must NOT be projected, grouped or joined.
        this.filterOnlyFields = new Set()

        const typeDefinition = getType(this.type) || {}

        const {projectResult, includeCount, returnDocumentSize} = this.options

        const limit      = this.getLimit()
        const offset     = this.getOffset()
        const page       = this.getPage()
        const sort       = this.getSort()
        const hasSort    = Object.keys(sort).length > 0
        // Ensure the facet sort always has a stable tiebreaker on _id. With no
        // sort at all there are no ties to break, so it stays empty - otherwise
        // the tiebreaker would smuggle the sort back into the facet.
        const facetSort  = hasSort ? (sort._id ? sort : { ...sort, _id: -1 }) : sort
        // The sort that actually establishes the order of the paginated result.
        // Only the includeCount/no-limitCount branch paginates inside the facet and
        // therefore already sorts with the tiebreaker; the other two branches
        // paginate in dataQuery using sortStage, so a trailing $sort: facetSort
        // is a real reordering there and must not be dropped.
        const paginationSort = includeCount && !this.options.limitCount ? facetSort : sort
        // The $sort of those two branches: it decides which entries are on which
        // page. The same object is in dataQuery and splitQuery, the resolver adds
        // the tiebreaker to it unless an index delivers the order.
        const sortStage  = hasSort ? { $sort: sort } : null
        // $skip: 0 is a no-op stage - omit it instead of pushing it
        const skipStages = offset > 0 ? [{ $skip: offset }] : []
        const typeFields = this._getFormFieldsByType(this.type, true)
        const filters        = this.getParsedFilter(this.options.filter)
        const resultFilters  = this.getParsedFilter(this.options.resultFilter)
        const lookupFilters  = this.getParsedFilter(this.options.lookupFilter)

        let match        = Object.assign({ $and: [] }, this.options.match)
        let resultMatch  = { $and: [] }
        let lookupMatch  = { $and: [] }
        let groups       = {}
        let lookups      = []
        let projectResultData = {}

        // Apply full-text search string to the root match
        /*if (this.options.search) {
            makeAllMatchAnAndMatch(match)
            addSearchStringToMatch(this.options.search, match)
        }*/
        makeAllMatchAnAndMatch(match)

        // Run pre-query hooks (e.g. injecting tenant filters)
        const aggHook = Hook.hooks['AggregationBuilderBeforeQuery']
        if (aggHook?.length) {
            for (const hook of aggHook) {
                await hook.callback({ filters, type: this.type, db: this.db })
            }
        }

        // copy fields
        const fields = this.fields.slice(0)

        try {
            const matches = await this.createQueriesForFieldsRecursive(
                fields, projectResultData, groups, lookups,
                typeFields, filters, resultFilters, lookupFilters
            )

            if (matches.match.length > 0) {
                //console.log('xxxxxx', JSON.stringify(matches.match, null, 2))
                match.$and.push(...matches.match)
            }
            if (matches.resultMatch.length > 0) {
                resultMatch.$and.push(...matches.resultMatch)
            }
            if (matches.lookupMatch.length > 0) {
                lookupMatch.$and.push(...matches.lookupMatch)
            }
        }catch (e) {
            // without its conditions the query would return all entries
            console.error('AggregationBuilderV2: error', e)
            this.debugInfo.push({code: 'filterError', message: 'The filter could not be applied'})
            match.$and.push({_id: null})
        }

        // Always include createdBy and modifiedAt unless the caller controls the projection
        if (!projectResult) {
            if (!typeDefinition.noUserRelation && !groups.createdBy) {
                if (!this.options.noLookupFields || this.options.noLookupFields.indexOf('createdBy') < 0) {
                    this.createAndAddLookup({ type: 'User', name: 'createdBy', multi: false }, lookups, {})
                    groups.createdBy = this.createGroup({ name: 'createdBy', multi: false })
                } else {
                    groups.createdBy = { $first: '$createdBy' }
                }
            }
            groups.modifiedAt = { $first: '$modifiedAt' }
        }

        // ── Assemble the aggregation pipeline ──
        let dataQuery      = []
        let dataFacetQuery = []

        this.cleanupMatch(match)
        this.cleanupMatch(resultMatch)
        this.cleanupMatch(lookupMatch)

        const hasMatch       = Object.keys(match).length > 0
        const hasResultMatch = Object.keys(resultMatch).length > 0
        const hasLookupMatch = Object.keys(lookupMatch).length > 0

        if (hasMatch) {
            dataQuery.push({ $match: match })
        }

        // Inject optional pipeline stages after the root match
        if (this.options.afterRootMatch) {
            const stages = this.options.afterRootMatch
            dataQuery.push(...(stages.constructor === Array ? stages : [stages]))
        }

        if(this.options.skipFacetQuery){
            return { dataQuery, debugInfo: this.debugInfo }
        }

        if (hasResultMatch) {
            dataFacetQuery.push({ $match: resultMatch })
        }

        if (this.options.resultLimit) {
            dataFacetQuery.push({ $limit: this.options.resultLimit })
        }

        // Sorting and pagination – two modes depending on whether a count is needed
        if (includeCount) {
            if (this.options.limitCount) {
                // Pre-limit the dataset before the facet split
                if (hasSort) dataQuery.push(sortStage)
                dataQuery.push(...skipStages, { $limit: this.options.limitCount })
                if (!lookupFilters) {
                    // $skip: 0 was a no-op here, only $limit is needed
                    dataFacetQuery.push({ $limit: limit })
                }
            } else {
                if (hasSort) dataFacetQuery.push({ $sort: facetSort })
                if (!lookupFilters) {
                    dataFacetQuery.push(...skipStages, { $limit: limit })
                }
            }
        } else {
            if (hasSort) dataQuery.push(sortStage)
            dataQuery.push(...skipStages, { $limit: limit })
        }

        // Add any caller-provided lookups and the built-in field lookups
        if (this.options.lookups) lookups.push(...this.options.lookups)
        // Reference lookups marked as batchable run once per batch of documents
        // instead of once per document (lookupBatching.mjs). The batches leave in
        // a different order, so only when nothing depends on that order:
        //  - a sort exists: the lookups come from options.lookups, which forces
        //    the $group path below and with it the trailing $sort: facetSort
        //    (with _id tiebreaker) - the final order is fully determined;
        //  - every stage around the lookups treats documents one by one. An
        //    $unwind + $push (wrapper fields), custom group accumulators or
        //    injected before / beforeGroup / afterRootMatch stages could depend
        //    on the order of the documents or see several per _id - not batched;
        //  - more than one document can reach the lookups.
        const beforeProjectStages = this.options.beforeProject
            ? (this.options.beforeProject.constructor === Array ? this.options.beforeProject : [this.options.beforeProject])
            : []
        const canBatchLookups =
            hasSort && !!this.options.lookups && this.options.batchLookups !== false &&
            !this.options.group && !this.options.before && !this.options.beforeGroup && !this.options.afterRootMatch &&
            Object.values(groups).every(value => value && '$first' in value) &&
            onlyPerDocumentStages(lookups) && onlyPerDocumentStages(beforeProjectStages) &&
            (!!lookupFilters || limit > 1)
        const batchedLookups = canBatchLookups
            ? batchLookups(lookups, {maxIds: this.options.lookupBatchMaxIds, maxDocs: this.options.lookupBatchMaxDocs})
            : lookups
        if (batchedLookups !== lookups) {
            this.debugInfo?.push({code: 'batchLookups', message: 'reference lookups batched (lookupBatching.mjs)'})
        }
        for (const lookup of batchedLookups) dataFacetQuery.push(lookup)

        if (hasLookupMatch) {
            dataFacetQuery.push({ $match: lookupMatch })
        }

        // Inject optional stages before the $group
        if (this.options.before) {
            const stages = this.options.before
            const stageArray = stages.constructor === Array ? stages : [stages]
            for (let i = stageArray.length - 1; i >= 0; i--) {
                dataFacetQuery.unshift(stageArray[i])
            }
        }

        if (this.options.beforeGroup) {
            dataFacetQuery.push(this.options.beforeGroup)
        }

        // Re-group documents by _id after lookups have been applied.
        //
        // $group is only strictly required when a stage can emit MORE THAN ONE
        // document for the same _id. $lookup does not qualify: it adds an array
        // field, it never multiplies documents. What does qualify:
        //   - the caller provided its own group accumulators (this.options.group)
        //   - the caller injected before / beforeGroup / afterRootMatch stages
        //     (potentially $unwind)
        //   - the caller provided raw lookups (not guaranteed to be $lookup)
        //
        // Without any of those, each _id maps to exactly one input document and
        // $group is a no-op that can be expressed as a $project - saving both the
        // accumulator buffering AND the trailing $sort (see below), since $project
        // preserves document order while $group does not.
        const groupEntries = Object.entries(groups)
        // Every entry produced by createGroup() / _processRegularField() is a
        // { $first: <expr> }. Fall back to $group for anything unexpected.
        const allFirst = groupEntries.every(([, value]) => value && '$first' in value)

        const needsGroupStage =
            !!this.options.group ||
            !!this.options.before ||
            !!this.options.beforeGroup ||
            !!this.options.afterRootMatch ||
            !!this.options.lookups ||
            !allFirst ||
            // A tiebreaker was appended to the sort, so the trailing
            // $sort: facetSort is NOT a no-op and must be kept - which requires
            // the $group path (dropping $group only pays off together with it).
            facetSort !== paginationSort

        if (needsGroupStage) {
            dataFacetQuery.push({
                $group: {
                    _id: '$_id',
                    ...groups,
                    ...this.options.group
                }
            })
        } else {
            // Equivalent projection for the single-document-per-_id case.
            //
            // $ifNull on EVERY entry is deliberate and required for bit-identical
            // output, for two independent reasons:
            //   1. $first materializes a missing value as null, whereas an
            //      inclusion projection ({ field: 1 }) drops the field entirely.
            //      This matters for every sparse field and every reference whose
            //      $lookup found nothing ($arrayElemAt on [] yields missing).
            //   2. BSON key order: included fields keep their position from the
            //      input document, computed fields follow the projection spec
            //      order. Making all of them computed reproduces the $group
            //      order (_id first, then accumulators as defined).
            const projectGroup = { _id: 1 }
            for (const [key, value] of groupEntries) {
                projectGroup[key] = { $ifNull: [value.$first, null] }
            }
            dataFacetQuery.push({ $project: projectGroup })
        }

        // $sort never affects the count result, even with $skip/$limit present
        // (the number of documents passing skip/limit is order-independent).
        // Stripping it avoids an expensive blocking sort in the count pipeline.
        const countQuery = dataQuery.filter(stage => !stage.$sort)
        countQuery.push({ $count: 'count' })

        // Inject optional stages before $project
        if (this.options.beforeProject) {
            const stages = this.options.beforeProject
            const stageArray = stages.constructor === Array ? stages : [stages]
            for (let i = stageArray.length - 1; i >= 0; i--) {
                dataFacetQuery.push(stageArray[i])
            }
        }

        // Final sort within the facet result.
        // Only required when a preceding stage may have changed the document order:
        // $group does NOT preserve input order, while $match/$project/$skip/$limit/
        // $lookup do. Injected beforeProject stages are treated as potentially
        // order-changing to stay safe. Without a $group the order established by the
        // earlier $sort (in dataQuery or dataFacetQuery) is still intact, so a
        // re-sort here would be a pure no-op with cost.
        if (hasSort && (needsGroupStage || this.options.beforeProject)) {
            dataFacetQuery.push({ $sort: facetSort })
        }

        // Apply projection if requested or if document size measurement is needed
        if (projectResult || returnDocumentSize) {
            if (!projectResultData._id) projectResultData._id = 0

            if (this.options.group) {
                Object.keys(this.options.group).forEach(k => { projectResultData[k] = 1 })
            }
            if (this.options.project) {
                Object.keys(this.options.project).forEach(k => {
                    if (this.options.project[k] === null) {
                        delete projectResultData[k]
                    } else {
                        projectResultData[k] = this.options.project[k]
                    }
                })
            }
            if (returnDocumentSize) {
                projectResultData.size_bytes = { $bsonSize: '$$ROOT' }
            }

            dataFacetQuery.push({ $project: projectResultData })

            if (this.options.afterProject) {
                const stages = this.options.afterProject
                const stageArray = stages.constructor === Array ? stages : [stages]
                for (let i = stageArray.length - 1; i >= 0; i--) {
                    dataFacetQuery.push(stageArray[i])
                }
            }
        }

        // Alternative without $facet: the data pipeline and a separate count.
        //
        // The $facet count consumes EVERY match, and $facet receives full
        // documents - so a page of 10 results reads all matching documents from
        // storage (measured: 3787 blog entries = 40 MB read for 10 results).
        // A separate $count over the same root match can be answered from the
        // index alone, and the data pipeline stops after `limit` documents.
        //
        // Only offered when the result is structurally identical: nothing in the
        // facet filters or multiplies documents, and the root stages are just
        // match / sort / skip / limitCount. The resolver decides whether to use
        // it (it only pays off when an index covers the match - otherwise the
        // count has to fetch everything too and the work doubles).
        let splitQuery = null
        const rootLimit = dataQuery[dataQuery.length - 1]
        if (
            this.options.splitCount !== false &&
            includeCount && this.options.limitCount && hasMatch &&
            !hasResultMatch && !lookupFilters && !hasLookupMatch &&
            !this.options.before && !this.options.afterRootMatch && !this.options.resultLimit &&
            !this.options.$facet && !this.options.$addFields &&
            rootLimit?.$limit === this.options.limitCount &&
            dataFacetQuery[0]?.$limit === limit
        ) {
            splitQuery = {
                match,
                dataQuery: [...dataQuery.slice(0, -1), { $limit: limit }, ...dataFacetQuery.slice(1)],
                // match / skip / limitCount / $count - same semantics as the facet count
                countQuery,
                limit, offset, page
            }
        }

        // Wrap both sub-pipelines in a $facet stage to get results and count in one round-trip
        const facet = {
            $facet: {
                results: dataFacetQuery,
                ...this.options.$facet
            }
        }

        if (includeCount) {
            facet.$facet.count = [{ $count: 'count' }]
            if (hasResultMatch) facet.$facet.count.unshift({ $match: resultMatch })
        }

        dataQuery.push(facet)

        // Append pagination metadata and optionally slice results (when lookupFilters are active)
        const addFields = {
            $addFields: { limit, offset, page, ...this.options.$addFields }
        }
        if (lookupFilters) {
            addFields.$addFields.total   = { $size: '$results' }
            addFields.$addFields.results = { $slice: ['$results', offset, limit] }
        }
        dataQuery.push(addFields)

        if (this.options.debug) {
            console.log(`AggregationBuilderV2: Aggregation time for ${this.type} query ${Date.now()-this.startTimeAggregate}ms`)
        }

        return { dataQuery, countQuery, splitQuery, sortStage, debugInfo: this.debugInfo }
    }

    // ─── Field query orchestration ────────────────────────────────────────────


    /**
     * Recursively processes each field and builds the corresponding
     * $lookup, $group, $match, and $project fragments.
     */
    async createQueriesForFieldsRecursive(
        fields, projectResultData, groups, lookups,
        typeFields, filters, resultFilters, lookupFilters,
        level = 1
    ) {
        const processedFields = new Set();
        const createdFieldMatches = new Set();
        let match = [], lookupMatch = [], resultMatch = [];

        // Recursive calls (nested filter groups) only need the match conditions
        // for their group filter. Projection / group / lookups depend solely on
        // `fields` and are already fully built by the level-1 call, so rebuilding
        // them here would be pure (deduplicated) waste — including the O(n²)
        // lookup dedup scan and repeated createFieldDefinition / projection work.
        const matchOnly = level > 1;

        // 1. Initial setup for missing fields
        await this.addMissingFieldsFromFilters(filters, fields, match);

        // 2. Main field processing loop
        for (const field of fields) {
            const fieldDef = this.createFieldDefinition(field, this.type);
            const fieldName = fieldDef.name;

            if (!fieldName || processedFields.has(field)) continue;
            processedFields.add(field);

            // Filter-only fields (added via addMissingFieldsFromFilters) and every
            // field on a recursive level contribute match conditions only — no
            // projection, group or lookup.
            const filterOnly = matchOnly || this.filterOnlyFields.has(field);

            if (fieldDef.reference) {
                await this._processReferenceField(
                    fieldDef, fieldName,
                    projectResultData, match, filters, groups, lookups,
                    filterOnly
                );
            } else {
                await this._processRegularField(
                    fieldDef, fieldName, createdFieldMatches,
                    groups, match, resultMatch, lookupMatch,
                    filters, resultFilters, lookupFilters, typeFields,
                    filterOnly
                );

                // Handle field projections
                if (!filterOnly) {
                    this._applyProjection(fieldName, fieldDef, projectResultData);
                }
            }
        }


        // 2b. A free search term that is exactly an ObjectId (24 hex chars) also
        //     matches the document _id. It is OR'ed into the term's slot, so the
        //     other fields keep matching the term as text.
        this._addObjectIdRestMatches(filters, match);

        // 3. Process residual queries ($$restQuery)
        if (match.$$restQuery?.length > 0) {
            const restPart = this._buildRestQuery(match.$$restQuery);
            if (restPart) match.push(restPart);
            delete match.$$restQuery;
        }

        // 4. Handle nested filter groups (Recursive)
        if (filters?.groups?.length > 0) {
            for (const groupFilter of filters.groups) {
                const groupResult = await this.createQueriesForFieldsRecursive(
                    fields, projectResultData, groups, lookups,
                    typeFields, groupFilter, resultFilters, lookupFilters,
                    level + 1
                );

                if (!groupResult.match?.length) continue;

                // Wrap group results based on operator (AND/OR)
                const operator = `$${groupFilter.operator || 'and'}`;

                // Merge into current match level
                this._mergeMatch(match, groupResult.match, operator, filters?.operator);
                this._mergeMatch(resultMatch, groupResult.resultMatch, operator, resultFilters?.operator);
                this._mergeMatch(lookupMatch, groupResult.lookupMatch, operator, lookupFilters?.operator);
            }
        }

        // 5. Final wrap for parent OR context
        match = this.wrapWithOrIfNecessary(filters, match)
        resultMatch = this.wrapWithOrIfNecessary(resultFilters, resultMatch)
        lookupMatch = this.wrapWithOrIfNecessary(lookupFilters, lookupMatch)

        return { match, resultMatch, lookupMatch }
    }

    wrapWithOrIfNecessary(filters, match) {
        if (filters?.operator === 'or' && match.length > 1) {
            match = [{$or: match}];
        }
        return match;
    }

    /**
     * Helper: Merges group results into the main match array
     */
    _mergeMatch(match, newMatch, operator, parentOperator) {
        if(newMatch?.length === 0) return;

        const newMatchFlat = newMatch.length === 1
            ? newMatch[0]
            : { [operator]: newMatch };


        if (parentOperator === 'or') {
            if (match.length > 0 && match[0].$or) {
                match[0].$or.push(newMatchFlat);
            } else if (match.length > 0) {
                // Re-wrap existing content into $or
                const existing = [...match];
                match.length = 0;
                match.push({ $or: [...existing, newMatchFlat] });
            } else {
                match.push(newMatchFlat);
            }
        } else {
            match.push(newMatchFlat);
        }
    }

    /**
     * Helper: Processes regular (non-reference) fields.
     * When filterOnly is true, only match conditions are produced — the field is
     * neither grouped nor projected (handled by the caller).
     */
    async _processRegularField(fieldDef, fieldName, createdSet, groups, match, resM, lookM, f, resF, lookF, typeFields, filterOnly = false) {
        if (createdSet.has(fieldName)) return;
        createdSet.add(fieldName);

        if (fieldDef.dynamic?.action === 'alias' && fieldDef.dynamic.path) {
            const aliasRoot = fieldDef.dynamic.path.split('.')[0];
            if (!filterOnly) groups[aliasRoot] = { $first: `$${aliasRoot}` };
            await this.createFilterForField({ ...fieldDef, name: fieldDef.dynamic.path }, match, { filters: f });
        } else {
            if (!filterOnly && fieldName !== '_id') groups[fieldName] = { $first: `$${fieldName}` };

            if (typeFields?.[fieldName] || fieldName === '_id') {
                await this.createFilterForField(fieldDef, match, { filters: f });
                await this.createFilterForField(fieldDef, resM,  { filters: resF });
                await this.createFilterForField(fieldDef, lookM, { filters: lookF });
            }
        }
    }
    /**
     * Handles the full lookup/group/filter setup for a reference field.
     * Extracted from createQueriesForFieldsRecursive to keep that method readable.
     *
     * When filterOnly is true, no projection / group / lookup is produced — the
     * field only contributes match conditions (root $match runs before lookups,
     * so sub-field filters are resolved against the foreign collection inside
     * addFilterToMatchV2 and need no join here).
     */
    async _processReferenceField(
        fieldDefinition, fieldName,
        projectResultData, match, filters, groups, lookups,
        filterOnly = false
    ) {
        let refFields      = fieldDefinition.fields
        let projectPipeline = {}
        let usePipeline    = false

        // If no explicit sub-fields are given, derive them from the referenced type's schema
        if (!refFields) {
            if (!filterOnly) projectResultData[fieldName] = 1
            const refFieldDefinitions = this._getFormFieldsByType(fieldDefinition.type)
            if (refFieldDefinitions) {
                refFields = Object.keys(refFieldDefinitions)
            }
        }
        if (refFields) {
            for (const refField of refFields) {
                const refFieldDefinition = this.createFieldDefinition(refField, fieldDefinition.type)
                const refFieldName = refFieldDefinition.name

                if (!refFieldName) continue

                if (!filterOnly && fieldDefinition.fields) {
                    projectResultData[`${fieldName}.${refFieldName}`] = 1
                }

                if (refFieldDefinition) {
                    let localProjected = false

                    // The branch (usePipeline / localProjected) is computed
                    // UNCONDITIONALLY: localProjected feeds the `localized` flag of
                    // the sub-field filter below and must not depend on filterOnly,
                    // otherwise a group-filter on a localized+projectLocal sub-field
                    // would silently switch from single-language to all-language
                    // matching. Only the projection writes themselves are skipped
                    // for filter-only fields.
                    if (refFieldDefinition.fields && !refFieldDefinition.reference) {
                        // Nested sub-fields need a pipeline lookup
                        usePipeline = true
                        if (!filterOnly) {
                            for (const subRefField of refFieldDefinition.fields) {
                                projectPipeline[`${refFieldName}.${subRefField}`] = 1
                            }
                        }
                    } else if (refFieldDefinition.localized && refFieldDefinition.projectLocal) {
                        // Project the localized field in the current language only
                        usePipeline    = true
                        localProjected = true
                        if (!filterOnly) {
                            projectPipeline[refFieldName] = `$${refFieldName}.${this.options.lang}`
                        }
                    } else if (!filterOnly) {
                        projectPipeline[refFieldName] = 1
                    }

                    if (!refFieldDefinition.reference) {

                        await this.createFilterForField(
                            {
                                name: fieldName,
                                subQuery: { type: fieldDefinition.type, name: refFieldName },
                                reference: false,
                                type: refFieldDefinition.type,
                                localized: refFieldDefinition.localized && !localProjected
                            },
                            match,
                            { exact: true, filters }
                        )
                    }
                }
            }
        }

        // Decide whether a lookup is needed or just a direct projection.
        // Skipped entirely for filter-only fields.
        if (!filterOnly) {
            const onlyIdRequested =
                refFields?.length === 1 && refFields[0] === '_id'
            const lookupSuppressed =
                this.options.noLookupFields?.indexOf(fieldName) >= 0

            if (onlyIdRequested || lookupSuppressed) {
                projectResultData[`${fieldName}._id`] = `$${fieldName}`
                groups[fieldName] = { $first: `$${fieldName}` }
            } else {
                // A plain lookup (no pipeline) is deliberately NOT trimmed inside
                // the lookup: adding a pipeline changes the order of the joined
                // documents of a multi reference (order of the id array -> _id order).
                const lookup = this.createAndAddLookup(fieldDefinition, lookups, {
                    usePipeline,
                    // lookups that used the pipeline form before keep its exact matching
                    strictSingle: usePipeline
                })
                if (lookup?.$lookup?.pipeline) {
                    lookup.$lookup.pipeline.push({ $project: projectPipeline })
                }
                groups[fieldName] = this.createGroup(fieldDefinition)
            }
        }

        await this.createFilterForField(fieldDefinition, match, { filters })

    }

    /**
     * Helper: adds {_id: ObjectId} to the rest query slot of every free search
     * term that is a 24-char hex ObjectId string.
     */
    _addObjectIdRestMatches(filters, match) {
        const rest = filters?.rest
        if (!rest?.length) return
        for (let i = 0; i < rest.length; i++) {
            const value = rest[i]?.value
            if (typeof value !== 'string' || !/^[0-9a-fA-F]{24}$/.test(value)) continue
            if (!match.$$restQuery) match.$$restQuery = []
            if (!match.$$restQuery[i]) {
                match.$$restQuery[i] = { $: [], operator: filters.operator }
            }
            match.$$restQuery[i].$.push({ _id: new ObjectId(value) })
        }
    }

    /**
     * Helper: Builds the rest query part
     */
    _buildRestQuery(restQueries) {
        const result = { $or: [], $and: [] };
        for (const q of restQueries) {
            // Slots are indexed by term, so the array may be sparse (holes for
            // terms that no field could match). Skip empty/undefined slots.
            if (!q || !q.$?.length) continue;
            if (q.operator === 'or') {
                result.$or.push(...q.$);
            } else {
                q.$.length === 1 ? result.$and.push(...q.$) : result.$and.push({ $or: q.$ });
            }
        }


        this.cleanupMatch(result);

        // Return null if both are empty to avoid empty objects in match
        if (!Object.keys(result).length) return null;
        return result;
    }

    /**
     * Helper: Handles field projection logic
     */
    _applyProjection(fieldName, fieldDef, projection) {
        if (fieldDef.dynamic?.action === 'alias' && fieldDef.dynamic.path) {
            // the alias does not exist in the document: read the value from its path
            // (only the aliased value is returned, not the whole root object)
            projection[fieldName] = `$${fieldDef.dynamic.path}`;
        } else if (fieldDef.fields) {
            this.projectByField(fieldName, fieldDef.fields, projection);
        } else if (fieldDef.projectLocal) {
            if (fieldDef.substr) {
                const path = `$${fieldName}${fieldDef.localized ? `.${this.options.lang}` : ''}`;
                projection[fieldName] = { $substrCP: [path, ...fieldDef.substr] };
            } else if (fieldDef.localized) {
                projection[fieldName] = `$${fieldName}.${this.options.lang}`;
            }
        } else {
            projection[fieldName] = 1;
        }
    }



    // ─── Filter utilities ─────────────────────────────────────────────────────

    /**
     * Finds filter keys that reference fields not present in the current field list
     * and adds the corresponding match conditions so they are not silently ignored.
     *
     * Fields added here are flagged in this.filterOnlyFields so they are excluded
     * from projection / grouping / lookups downstream.
     */
    async addMissingFieldsFromFilters(filters, fields, match) {
        if (!filters?.parts) return

        // Pre-compute the set of field keys already present so the membership
        // check is O(1) instead of scanning `fields` for every filter part
        // (was O(parts * fields)).
        const includedKeys = new Set()
        for (const field of fields) {
            if (!field) continue
            const fieldKey = typeof field === 'string'
                ? field.split('$')[0]
                : typeof field === 'object' && !Array.isArray(field)
                    ? Object.keys(field)[0]
                    : null
            if (fieldKey) includedKeys.add(fieldKey)
        }

        for (const key of Object.keys(filters.parts)) {
            const [topLevelField] = key.split('.')

            const alreadyIncluded = includedKeys.has(key) || includedKeys.has(topLevelField)

            if (!alreadyIncluded) {

                const fieldDefinition = this.createFieldDefinition(topLevelField, this.type)
                if(topLevelField==='createdBy'){
                    if(this.options.includeUserFilter) {
                        fields.push(topLevelField)
                        includedKeys.add(topLevelField)
                        this.filterOnlyFields.add(topLevelField)
                    }
                }else if (fieldDefinition.existsInDefinition) {
                    fields.push(topLevelField)
                    includedKeys.add(topLevelField)
                    this.filterOnlyFields.add(topLevelField)
                }else{
                    this.debugInfo.push({ message: `Field ${topLevelField} doesn't exist`, level: 'warn' })
                }
            }
        }
    }

    /**
     * Collapses nesting of the SAME logical operator one or more levels deep,
     * e.g. { $and: [ { $and: [A, B] }, C ] } -> { $and: [A, B, C] }.
     *
     * Only a nested clause that consists solely of the same operator is merged.
     * A different operator ($or inside $and or vice versa) is left untouched,
     * since flattening it would change the query semantics.
     */
    flattenSameOperator(match, op) {
        if (!Array.isArray(match[op])) return
        let changed = true
        while (changed) {
            changed = false
            const flat = []
            for (const el of match[op]) {
                if (el && typeof el === 'object' && Array.isArray(el[op]) && Object.keys(el).length === 1) {
                    flat.push(...el[op])
                    changed = true
                } else {
                    flat.push(el)
                }
            }
            match[op] = flat
        }
    }

    /**
     * Merges several deep search $expr entries on the same field into one.
     *
     * Entries sitting directly in an $and are combined with AND semantics, and
     * that is precisely what createDeepSearchExpr implements for an array
     * of patterns - so the rewrite is semantically transparent. The win is per
     * document and per additional search term: the whole field is converted to
     * text once instead of N times. That matters most
     * during plan selection, where the trial phase runs this filter once per
     * candidate plan.
     */
    mergeDeepSearchExpressions(match) {
        const conditions = match?.$and
        if (!Array.isArray(conditions) || conditions.length < 2) return

        // Group by field + negation; only entries carrying the marker qualify.
        const groups = new Map()

        for (const condition of conditions) {
            const meta = condition?.[DEEP_SEARCH_META]
            if (!meta) continue

            const key = `${meta.field}\u0000${meta.negate ? 1 : 0}`
            const group = groups.get(key)
            group ? group.push(condition) : groups.set(key, [condition])
        }

        const merged = new Set()

        for (const group of groups.values()) {
            if (group.length < 2) continue

            const [target, ...rest] = group
            const meta = target[DEEP_SEARCH_META]

            for (const condition of rest) {
                meta.patterns.push(...condition[DEEP_SEARCH_META].patterns)
                merged.add(condition)
            }
            target.$expr = createDeepSearchExpr(meta)
        }

        if (merged.size > 0) {
            match.$and = conditions.filter(condition => !merged.has(condition))
        }
    }

    /** Removes empty or redundant $and/$or clauses from a match object. */
    cleanupMatch(match) {
        // Collapse same-operator nesting first ($and-in-$and, $or-in-$or). This
        // removes redundant wrappers produced during match assembly before the
        // unwrap/empty-removal steps below operate on the result.
        this.flattenSameOperator(match, '$and')
        this.flattenSameOperator(match, '$or')

        // Collapse several deep searches on the same field into a single
        // one. Must run after flattening, so all $and members sit at
        // one level, and before the unwrap steps, which may dissolve $and.
        this.mergeDeepSearchExpressions(match)

        // Unwrap single-element $or into $and
        if (match.$or?.length === 1) {
            match.$and = [...(match.$and ?? []), match.$or[0]];
            delete match.$or;
        }

        // Remove empty or missing $or
        if (!match.$or?.length) delete match.$or;

        // Unwrap a single-element $and when it's the only key.
        // The inner object must be pulled out BEFORE deleting $and: if $and[0]
        // itself carries an $and key (e.g. { $and: [ { $and: [A, B] } ] }), an
        // Object.assign-then-delete would re-insert that inner $and and then
        // immediately delete it, leaving an empty match. Looping also collapses
        // deeper nestings ({ $and: [ { $and: [ { $and: [...] } ] } ] }).
        while (match.$and?.length === 1 && Object.keys(match).length === 1) {
            const inner = match.$and[0];
            delete match.$and;
            Object.assign(match, inner);
        }

        // Remove empty $and
        if (match.$and?.length === 0) delete match.$and;
    }
}