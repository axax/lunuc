/*
 * All conditions of a filter count. If one gets lost the list returns more than it should: the filter of a
 * page ("definition==X && data.status==approved") is also what keeps other entries private.
 */
global._app_ = Object.assign({tr: {}}, global._app_)
const AggregationBuilder = require('../../api/resolver/generic/AggregationBuilderV2.mjs').default
const Util = require('../../api/util/index.mjs').default

const A = '5e4fbe03ab93213d20c8e894', B = '5da321373f7fcaf725a2f3da'

const getMatch = async (field, filter) => {
    const match = [], builder = Object.assign(Object.create(AggregationBuilder.prototype), {db: {_versionInt: 9}, debugInfo: []})
    await builder.createFilterForField(field, match, {filters: Util.parseFilterV2(filter)})
    return match
}

describe('conditions on the same field', () => {
    const definition = {name: 'definition', type: 'GenericDataDefinition', reference: true}

    it('reference: "field" and "field._id"', async () => {
        const ids = match => match.map(m => String(m.definition.$eq || m.definition))
        expect(ids(await getMatch(definition, `definition._id==${A}`))).toEqual([A])
        expect(ids(await getMatch(definition, `definition._id==${A} && definition==${B}`)).sort()).toEqual([B, A])
    })

    it('reference: a boolean is an invalid id, not an error', async () => {
        expect((await getMatch(definition, `definition==${A} && definition==true`)).length).toBe(1)
    })

    it('object: the field itself and its sub fields', async () => {
        const keys = (await getMatch({name: 'data', type: 'Object'}, 'data.status==approved && data!=x')).map(m => Object.keys(m)[0])
        expect(keys).toContain('data.status')
        expect(keys.length).toBe(2)
    })
})

describe('a filter that can not be applied', () => {
    it('returns nothing instead of everything', async () => {
        const builder = new AggregationBuilder('Unknown', ['_id'], {filter: 'a==1', limit: 1}, {_versionInt: 9})
        builder.createQueriesForFieldsRecursive = async () => {
            throw new Error('test')
        }
        const error = console.error
        console.error = () => {}
        try {
            const {dataQuery, debugInfo} = await builder.query()
            expect(JSON.stringify(dataQuery[0])).toContain('{"_id":null}')
            expect(debugInfo[0].code).toBe('filterError')
        } finally {
            console.error = error
        }
    })
})
