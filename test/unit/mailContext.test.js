/*
 * Values of a visitor in a mail template: rendered in the server process, so they must never become code or elements.
 */
import assert from 'node:assert'
import {ObjectId} from 'mongodb'
import {cleanMailContext} from '../../util/mailContext.mjs'

// the two passes of a template: values are inserted into the json text, the content of a loop is compiled once more
const compile = (template, context) => JSON.parse(new Function('context', 'return `' + template + '`')(context))
const renderInLoop = context => {
    const element = compile('{"c":"${context.name}"}', context)
    return JSON.parse(new Function('return `' + JSON.stringify(element) + '`')())
}

describe('cleanMailContext', () => {

    it('keeps normal values', () => {
        const id = new ObjectId(), date = new Date()
        const data = {
            name: 'Zoë Müller-O\'Neill', price: 'US$ 5.00', nr: 3, ok: true, empty: null, id, date,
            url: 'https://test.invalid/confirm?token=a1&location=x', 'E-Mail': 'a@test.invalid', Grösse: 'M',
            cart: {nrs: ['16A.0420'], quantities: [1]}
        }
        const result = cleanMailContext(data)
        assert.deepStrictEqual(result, data)
        assert.strictEqual(result.id, id)
        assert.strictEqual(result.date, date)
    })

    it('replaces the characters of a template', () => {
        assert.strictEqual(cleanMailContext('19" `a` ${b} c\\d'), '19” \'a\' $(b) c/d')
    })

    it('html of an editor keeps its links and styles', () => {
        assert.strictEqual(cleanMailContext('<p style="color:red">A "B"</p><a href="https://test.invalid/?a=1&amp;b=2" style="font-family:\'Arial\'">x</a>'),
            '<p style=\'color:red\'>A ”B”</p><a href=\'https://test.invalid/?a=1&amp;b=2\' style=\'font-family:&#39;Arial&#39;\'>x</a>')
        assert.strictEqual(cleanMailContext('3 < 5 "x" > 2'), '3 < 5 ”x” > 2')
        // nothing of a template gets through inside of a tag
        assert.ok(!/["\\`{}]/.test(cleanMailContext('<a b="x"},{"$for":{"d":"[1]"}},{"c":"${1}`\\">y</a><a "')))
    })

    it('a value stays text, also in a loop', () => {
        const values = ['x"},{"$for":{"d":"[1]","c":{}}},{"c":"', '${6*7}', '`+(6*7)+`', '\\', '\\"}', '$.loop{6*7}']
        values.forEach(name => {
            const element = renderInLoop(cleanMailContext({name}))
            assert.deepStrictEqual(Object.keys(element), ['c'])
            assert.ok(!element.c.includes('42'), name)
        })
    })

    it('removes instructions of a template', () => {
        const template = {t: 'Cms', $c: '<b>', $for: {d: '[1]'}, p: {slug: 'x', $: {id: 1}}, c: 'text'}
        assert.deepStrictEqual(cleanMailContext({template}), {template: {p: {slug: 'x'}, c: 'text'}})
        assert.deepStrictEqual(cleanMailContext({'a=1': 1, '[b]': 1, 'c}=x': 1, d: 1}), {d: 1})
    })

    it('own property constructor or __proto__ is no way around it', () => {
        const data = cleanMailContext(JSON.parse('{"a":{"constructor":1,"$c":"${1}"},"__proto__":{"$c":"${1}"},"b":["${1}"]}'))
        assert.deepStrictEqual(data, {a: {constructor: 1}, b: ['$(1)']})
        assert.strictEqual(data.$c, undefined)
    })
})
