// client/middleware/graphql.js (loaded by the type definitions) needs it already at import
global._app_ = global._app_ || {}
const AggregationBuilder = require('../../api/resolver/generic/AggregationBuilderV2.mjs').default
const {addFilterToMatchV2} = require('../../api/util/dbquery.mjs')

const deepSearch = async (match, filterValue, comparator = '~~', filterKey = 'data') =>
    addFilterToMatchV2({db: {_versionInt: 9}, filterKey, filterValue, type: 'Object', filterOptions: {comparator}, match})

// the two ways of the condition: MongoDB converts the value itself, JavaScript for values it can't convert
const parts = condition => {
    const {vars, in: {$cond: [couldNotConvert, fallback, native]}} = condition.$expr.$let
    return {input: vars.text.$convert.input, couldNotConvert, fallback: fallback.$function.args, native: native.$and}
}

describe('deep search', () => {
    it('searches the text of the field and only falls back to JavaScript if it can not be converted', async () => {
        const match = []
        await deepSearch(match, 'x.y')
        const {input, couldNotConvert, fallback, native} = parts(match[0])
        expect(input).toBe('$data')
        expect(couldNotConvert).toEqual({$eq: ['$$text', false]})
        expect(fallback).toEqual(['$data', {$literal: ['x\\.y']}])
        expect(native).toEqual([{$regexMatch: {input: '$$text', regex: {$literal: 'x\\.y'}, options: 'i'}}])
    })

    it('negated: a document without a value does not match', async () => {
        const match = []
        await deepSearch(match, 'xy', '!~~')
        const {native} = parts(match[0])
        expect(native[0]).toEqual({$ne: ['$$text', null]})
        expect(native[1].$not[0].$regexMatch.regex).toEqual({$literal: 'xy'})
    })

    it('terms that MongoDB refuses (very long, null byte) are found nowhere', async () => {
        const match = []
        await deepSearch(match, 'x'.repeat(5001))
        await deepSearch(match, 'x\0y')
        await deepSearch(match, 'x'.repeat(5000))
        expect(match.map(condition => Object.keys(condition.$expr)[0])).toEqual(['$literal', '$literal', '$let'])
        expect(match[0]).toEqual({$expr: {$literal: false}})
        // also if only one of several terms is refused
        const merged = {$and: match.slice(1)}
        Object.create(AggregationBuilder.prototype).cleanupMatch(merged)
        expect(merged.$expr).toEqual({$literal: false})
    })

    it('negated: a term that MongoDB refuses excludes nothing', async () => {
        const $and = []
        await deepSearch($and, 'x\0y', '!~~')
        await deepSearch($and, 'xy', '!~~')
        const match = {$and}
        Object.create(AggregationBuilder.prototype).cleanupMatch(match)
        const {fallback, native} = parts(match)
        expect(fallback[1].$literal).toEqual(['xy'])
        expect(native.length).toBe(2)
    })

    it('several terms on one field become one condition, negated ones and other fields stay separate', async () => {
        const $and = []
        await deepSearch($and, 'xy')
        await deepSearch($and, 'z', '!~~')
        await deepSearch($and, 'w')
        await deepSearch($and, 'xy', '~~', 'meta')
        const match = {$and}
        Object.create(AggregationBuilder.prototype).cleanupMatch(match)
        expect(match.$and.length).toBe(3)
        const {fallback, native} = parts(match.$and[0])
        expect(fallback[1].$literal).toEqual(['xy', 'w'])
        expect(native.map(condition => condition.$regexMatch.regex.$literal)).toEqual(['xy', 'w'])
    })
})
