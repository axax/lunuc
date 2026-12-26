/*
 * Values of the address (?s=..., #...) in templates: they must stay text. Scripts, events and input fields have the
 * original value, searches keep their quotes.
 */
import assert from 'node:assert'
import {toDataValues, restoreQuotes, withTemplateValues, toFieldValue, cleanContextParam} from '../../extensions/cms/util/addressValues.mjs'

// value in a template: inserted into the json text, the content of a loop is compiled once more
const render = (template, params) => {
    const scope = {params, hashParams: {}}
    return JSON.parse(withTemplateValues(scope, () => new Function('params', 'return `' + template + '`')(scope.params)))
}
const renderInLoop = params => JSON.parse(new Function('return `' + JSON.stringify(render('{"c":"${params.s}"}', params)) + '`')())

const ATTACKS = ['","$c":"<img src=x onerror=1>', '\\u0022,\\u0022$c\\u0022:\\u0022x', '${6*7}', '`+6*7+`', '$.loop{6*7}', '\\', '[",\\"$c\\":1,","b"]']

describe('values of the address in templates', () => {

    it('normal values stay the same, without a copy', () => {
        const params = {s: 'Zoë Müller-O\'Neill & Co', p: '3', sort: 'price@asc', small: 'UGR <19', nr: 5}
        const scope = {params, hashParams: {}}
        withTemplateValues(scope, () => assert.strictEqual(scope.params, params))
        assert.strictEqual(toDataValues(params), params)
        assert.strictEqual(toDataValues(undefined), undefined)
    })

    it('a value stays text, also in a loop', () => {
        ATTACKS.forEach(s => {
            [render('{"c":"${params.s}"}', {s}), renderInLoop({s})].forEach(element => {
                assert.deepStrictEqual(Object.keys(element), ['c'], s)
                assert.ok(!element.c.includes('42'), s)
                assert.ok(!/<[a-z]/i.test(element.c), s)
            })
        })
    })

    it('"<" is only replaced where a tag could start', () => {
        const text = s => render('{"c":"${params.s}"}', {s}).c
        assert.strictEqual(text('<19 und < 5'), '<19 und < 5')
        assert.strictEqual(text('<b>a</b><!-- <'), '＜b>a＜/b>＜!-- ＜')
    })

    it('the name of a parameter as well', () => {
        const [name] = render('["${Object.keys(params)[0]}"]', {'a","b': 1})
        assert.strictEqual(name, 'a＂,＂b')
    })

    it('lists keep their quotes (facets), but have no html', () => {
        const scope = {params: {a: '["x","<19"]', b: '["<b>"]'}}
        withTemplateValues(scope, () => assert.deepStrictEqual(scope.params, {a: '["x","<19"]', b: '["＜b>"]'}))
    })

    it('scripts and events have the original values', () => {
        const params = {s: '"a"'}, hashParams = {t: '{b}'}, scope = {params, hashParams}
        withTemplateValues(scope, () => assert.deepStrictEqual([scope.params, scope.hashParams], [{s: '＂a＂'}, {t: '｛b｝'}]))
        assert.strictEqual(scope.params, params)
        assert.strictEqual(scope.hashParams, hashParams)
        assert.throws(() => withTemplateValues(scope, () => {
            throw new Error('test')
        }))
        assert.strictEqual(scope.params, params)
    })

    it('input fields show what was typed', () => {
        const scope = {params: {s: '19" {x}'}, hashParams: {t: '"b"'}}
        withTemplateValues(scope, () => {
            assert.strictEqual(toFieldValue(scope.params.s), '19" {x}')
            assert.strictEqual(toFieldValue(scope.hashParams.t), '"b"')
            assert.strictEqual(toFieldValue('other ＂text＂'), 'other ＂text＂')
            // a component inside of the page
            withTemplateValues({params: {s: '"c"'}}, () => assert.strictEqual(toFieldValue('＂c＂'), '"c"'))
            assert.strictEqual(toFieldValue(scope.params.s), '19" {x}')
        })
        assert.strictEqual(toFieldValue('19＂ ｛x｝'), '19＂ ｛x｝')
    })
})

describe('values of the address in the data of a resolver', () => {
    it('quotes stay, a search needs them', () => {
        assert.deepStrictEqual(toDataValues({s: '"two words" 19"', t: '${1}\\', h: '<b>'}), {s: '"two words" 19"', t: '$｛1｝＼', h: '＜b>'})
    })
    it('a filter gets the quotes of a template value back', () => {
        assert.strictEqual(restoreQuotes('data.title=＂two words＂'), 'data.title="two words"')
    })
})

describe('?context=, a mail template in the browser', () => {
    const clean = context => JSON.parse(cleanContextParam({context: JSON.stringify(context)}).context)

    it('has no instructions, no code and only simple formatting', () => {
        assert.deepStrictEqual(clean({name: 'Müller', $c: 1, text: '<p>a <strong>b</strong><br/></p>'}), {name: 'Müller', text: '<p>a <strong>b</strong><br/></p>'})
        assert.deepStrictEqual(clean({a: '<b onclick=1>', b: '<script>', c: '<img src=x>', d: '${1}', e: 'x <'}), {a: '‹b onclick=1>', b: '‹script>', c: '‹img src=x>', d: '$(1)', e: 'x ‹'})
    })

    it('something else than json stays a value', () => {
        assert.strictEqual(cleanContextParam({context: 'abc'}).context, 'abc')
        const params = {s: 1}
        assert.strictEqual(cleanContextParam(params), params)
    })

    it('opener: the preview of the admin UI, nothing without it', () => {
        const opener = Object.getOwnPropertyDescriptor(global, 'window')
        global.window = {opener: {_app_: {mailPreview: {html: '<p class="x">a</p>'}}}}
        try {
            assert.strictEqual(cleanContextParam({context: 'opener'}).context, '{"html":"<p class=\\"x\\">a</p>"}')
            global.window = {opener: null}
            assert.strictEqual(cleanContextParam({context: 'opener'}).context, '')
        } finally {
            if (opener) {
                Object.defineProperty(global, 'window', opener)
            } else {
                delete global.window
            }
        }
    })
})
