import Util from '../../api/util/index.mjs'
import {addFilterToMatchV2} from '../../api/util/dbquery.mjs'
import {
    addFilterField, cleanPrettyFilter, getFilterOperators, toFilterCondition, withDefaultOperators
} from '../../client/util/filterOperators.mjs'

const parsePart = (filter, key) => {
    const {parts, rest} = Util.parseFilterV2(filter)
    expect(rest).toEqual([])
    return parts[key]
}

const matchOf = async (filter, key, type = 'String') => {
    const part = parsePart(filter, key), match = [], debugInfo = []
    const added = await addFilterToMatchV2({db: {_versionInt: 9}, filterKey: key, filterValue: part.value,
        filterOptions: part, type, match, debugInfo})
    return {added, condition: match[0] && match[0][key], debugInfo}
}

// labels are looked up in the translations of the app
global._app_ = Object.assign({tr: {}}, global._app_)

describe('begins with (^=) and ends with ($=)', () => {
    test('are parsed as comparators', () => {
        expect(parsePart('username^=lixs', 'username')).toEqual({value: 'lixs', comparator: '^=', inDoubleQuotes: false})
        expect(parsePart('username$=lixs', 'username').comparator).toBe('$=')
        // a regex keeps its anchor
        expect(parsePart('username=~^lixs', 'username')).toEqual({value: '^lixs', comparator: '=~', inDoubleQuotes: false})
        expect(parsePart('username~lixs$', 'username')).toEqual({value: 'lixs$', comparator: '~', inDoubleQuotes: false})
    })

    test('match only at the start / the end, case and accents do not matter', async () => {
        const begins = (await matchOf('username^=lixs', 'username')).condition
        expect(['lixs', 'Lixs AG'].every(v => begins.test(v))).toBe(true)
        expect(begins.test('my lixs')).toBe(false)
        const ends = (await matchOf('username$=müller', 'username')).condition
        expect(ends.test('Hans Mueller')).toBe(true)
        expect(ends.test('Müller Hans')).toBe(false)
    })

    test('special characters are no regex', async () => {
        const {condition} = await matchOf('username^=a.b', 'username')
        expect(condition.test('a.b@c.ch')).toBe(true)
        expect(condition.test('axb')).toBe(false)
    })

    test('no deep search on the JSON text of an object', async () => {
        const {condition, debugInfo} = await matchOf('data^=x', 'data', 'Object')
        expect(condition).toBeInstanceOf(RegExp)
        expect(debugInfo[0].code).toBe('objectFilterNeedsPathOrDeepSearch')
    })
})

describe('conditions of the filter dialog', () => {
    test('text with spaces stays one value', async () => {
        const filter = toFilterCondition('name', '^=', 'Hans Mu')
        expect(filter).toBe('name^="Hans Mu"')
        expect((await matchOf(filter, 'name')).condition.test('hans muster')).toBe(true)
    })

    test('quotes, brackets and operators in the text', () => {
        for (const value of ['say "hi" now', 'a (b)', 'a&&b', 'a || b', '[x y']) {
            expect(parsePart(toFilterCondition('name', '=', value), 'name').value).toBe(value)
        }
    })

    test('text that is already quoted or needs no quotes is not changed', () => {
        expect(toFilterCondition('name', '=', '"Hans Muster"')).toBe('name="Hans Muster"')
        expect(toFilterCondition('name', '=', 'Hans')).toBe('name=Hans')
    })

    test('exact comparison: text stays text, numbers stay numbers', async () => {
        expect((await matchOf(toFilterCondition('zip', '==', '8000'), 'zip')).condition).toEqual({$eq: '8000'})
        expect((await matchOf(toFilterCondition('price', '==', 8000), 'price', 'Int')).condition).toEqual({$eq: 8000})
        expect((await matchOf(toFilterCondition('price', '==', 8000), 'price', 'Float')).condition).toEqual({$eq: 8000})
    })
})

describe('fields of the filter dialog', () => {
    test('operators depend on the field', () => {
        expect(getFilterOperators({type: 'String'})[0]).toBe('=')
        expect(getFilterOperators({uitype: 'textarea'})).toContain('^=')
        expect(getFilterOperators({type: 'Int'})[0]).toBe('==')
        expect(getFilterOperators({type: 'Float', uitype: 'datetime'})).toEqual(['>=', '<='])
        for (const field of [{type: 'Boolean'}, {type: 'User', reference: true}, {type: 'String', enum: ['a']}, {type: 'String', uitype: 'html'}]) {
            expect(getFilterOperators(field)).toBe(null)
        }
    })

    test('only active criteria are kept', () => {
        const fields = {}
        addFilterField(fields, 'username', {name: 'username', type: 'String'})
        addFilterField(fields, 'price', {name: 'price', type: 'Float'})
        addFilterField(fields, 'lastLogin', {name: 'lastLogin', type: 'Float', uitype: 'datetime'})
        addFilterField(fields, 'blocked', {name: 'blocked', type: 'Boolean'})
        expect(Object.keys(fields)).toEqual(['__operator.username', 'username', '__operator.price', 'price',
            '__operator.lastLogin', 'lastLogin', 'blocked'])

        const values = withDefaultOperators({username: 'lixs', price: 0, lastLogin: 0, blocked: null}, fields)
        expect(values['__operator.username']).toBe('=')
        expect(cleanPrettyFilter(values, fields)).toEqual({username: 'lixs', price: 0, '__operator.price': '=='})
        values['__operator.username'] = '^='
        expect(cleanPrettyFilter(values, fields)['__operator.username']).toBe('^=')
    })
})
