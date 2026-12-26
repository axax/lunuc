/*
 * Values from the request (params, props, referer) are inserted into the JSON text of a data
 * resolver segment. They must not be able to add or override keys - "d" and "$if" are executed
 * as code by the type resolver.
 */
import assert from 'node:assert'
import {templateSegment, findSegmentStructureChange, compileCached} from '../../extensions/cms/util/dataResolverCore.mjs'

const run = (raw, params) => templateSegment(JSON.parse(JSON.stringify(raw)), {
    scope: {params, props: {}, page: {slug: 'x'}}, resolvedData: {}, context: {}, editmode: false, dynamic: false
})

describe('data resolver injection', () => {

    it('normal values are inserted', () => {
        const seg = run({t: 'GenericData', d: ['data'], p: '${params.page || 1}'}, {page: '3'})
        assert.strictEqual(seg.p, '3')
        assert.strictEqual(seg.t, 'GenericData')
    })

    it('a quoted value can not add keys', () => {
        assert.throws(() => run({t: 'GenericData', p: '${params.page || 1}'},
            {page: '1","d":"(()=>{throw new Error(process.env.HOME)})()","x":"'}), /Invalid parameters/)
    })

    it('a quoted value can not override existing keys', () => {
        assert.throws(() => run({t: 'GenericData', d: ['data'], restriction: {type: 'user'}, p: '${params.page || 1}'},
            {page: '1","t":"User","d":["password"],"restriction":null,"x":"'}), /Invalid parameters/)
    })

    it('an unquoted (###) value can not add keys', () => {
        assert.throws(() => run({t: 'GenericData', l: '###${params.l}###'},
            {l: '1,"$if":"process.exit()"'}), /Invalid parameters/)
    })

    it('an unquoted (###) value may become an object or array', () => {
        const seg = run({t: 'GenericData', f: '###${params.f}###'}, {f: '{"a":1}'})
        assert.deepStrictEqual(seg.f, {a: 1})
    })

    it('templated keys are allowed', () => {
        assert.strictEqual(findSegmentStructureChange(
            {t: 'x', "${a?'before':'#'}": [1]}, {t: 'x', before: [1]}), null)
        assert.ok(findSegmentStructureChange(
            {t: 'x', "${a?'before':'#'}": [1]}, {t: 'x', before: [1], d: 'code'}))
    })

    it('two templated keys with the same result leave no room for an own key', () => {
        const raw = {t: 'x', "${params.a?'before':'#'}": 1, "${params.b?'after':'#'}": 2, l: '${params.l || 5}'}
        assert.deepStrictEqual(Object.keys(run(raw, {})), ['t', '#', 'l'])
        assert.deepStrictEqual(Object.keys(run(raw, {a: 1})), ['t', 'before', '#', 'l'])
        assert.throws(() => run(raw, {l: '2","$if":"process.exit()'}), /Invalid parameters/)
        assert.throws(() => run(raw, {a: 1, l: '2","after":"1'}), /Invalid parameters/)
    })

    it('the value of a templated key can not be replaced', () => {
        const raw = {t: 'x', "${params.a?'before':'#'}": [{$match: {a: 1}}], l: '${params.l || 5}'}
        assert.deepStrictEqual(run(raw, {a: 1}).before, [{$match: {a: 1}}])
        assert.throws(() => run(raw, {a: 1, l: '2","before":[{"$match":{}}],"l":"2'}), /Invalid parameters/)
        assert.throws(() => run({t: 'x', "${params.a?'before':'#'}": '###${params.p}###'}, {a: 1, p: '[{"$lookup":{"from":"User"}}]'}), /Invalid parameters/)
    })

    it('a computed key is allowed', () => {
        assert.strictEqual(run({t: 'x', 'name_${params.lang}': 1}, {lang: 'de'}).name_de, 1)
        assert.strictEqual(run({t: 'x', '${params.key}': 1, "${params.b?'after':'#'}": 2}, {key: 'k'}).k, 1)
    })

    it('an inserted object can not read other collections or run code in the database', () => {
        const raw = {t: 'GenericData', afterRootMatch: '###${params.p}###'}
        assert.deepStrictEqual(run(raw, {p: '[{"$match":{"data.a":1}}]'}).afterRootMatch, [{$match: {'data.a': 1}}])
        assert.throws(() => run(raw, {p: '[{"$lookup":{"from":"User","as":"x"}}]'}), /Invalid parameters/)
        assert.throws(() => run(raw, {p: '[{"$project":{"a":{"\\u0024function":{}}}}]'}), /Invalid parameters/)
        assert.throws(() => run({t: 'x', before: [{$match: {}}, '###${params.p}###']}, {p: '{"$match":{}},{"$unionWith":"User"}'}), /Invalid parameters/)
        // written in the page itself
        const lookup = [{$lookup: {from: 'Media', as: 'x'}}, {$limit: '###${params.l || 5}###'}]
        assert.deepStrictEqual(run({t: 'x', before: lookup}, {}).before, [lookup[0], {$limit: 5}])
    })

    it('a value in the data of a page can not become code or html of its template', () => {
        const s = '19" <b>${1}`'
        const raw = {data: {s: '###${JSON.stringify(params.s)}###'}}
        assert.strictEqual(run(raw, {s: '19" and <20'}).data.s, '19" and <20')
        assert.strictEqual(run(raw, {s}).data.s, '19" ＜b>$｛1｝｀')
        assert.strictEqual(run({tr: raw.data}, {s}).tr.s, '19" ＜b>$｛1｝｀')
        // a list gets the original value
        assert.strictEqual(run({t: 'x', custom: raw.data.s}, {s}).custom, s)
    })

    it('static strings with backslashes are not reported', () => {
        assert.strictEqual(findSegmentStructureChange({f: 'a!~/x\\\\sy/'}, {f: 'a!~/x\\sy/'}), null)
    })
})

describe('inserted values in filters', () => {
    const NO_RESULT = '_id==000000000000000000000000'
    const filter = (f, params) => run({t: 'GenericData', f}, params).f

    it('normal values are not changed', () => {
        const f = 'definition.name==Event && data.type==${params.a} && data.status==approved'
        for (const a of ['talk', 'talk show', '"talk show"', '[talk,show]', 'talk (new)', 'a=b', '']) {
            assert.strictEqual(filter(f, {a}), f.replace('${params.a}', a))
        }
    })

    it('a value can add conditions but no alternatives', () => {
        const f = 'definition.name==Event && data.type==${params.a}'
        assert.strictEqual(filter(f, {a: 'talk data.year==2026 (data.a==1 || data.b==1)'}), 'definition.name==Event && data.type==talk data.year==2026 (data.a==1 || data.b==1)')
        assert.strictEqual(filter(f, {a: 'talk || _id!=1'}), NO_RESULT)
        assert.strictEqual(filter(f, {a: 'talk) || (_id!=1'}), NO_RESULT)
        // also not in a group of the page, or put together from two values
        assert.strictEqual(filter('(data.public==true || data.owner=="${params.a}") && data.x==1', {a: 'x" || data.y!="1'}), NO_RESULT)
        assert.strictEqual(filter('data.a==1 && data.b==${params.a}${params.b}', {a: 'x |', b: '| _id!=1'}), 'data.a==1 && data.b==x  _id!=1')
    })

    it('a value can not remove the conditions after it', () => {
        const f = 'data.type==${params.a} && data.status==approved && data.owner==${params.b}'
        assert.strictEqual(filter(f, {a: 'x data.y!="1', b: 'me'}), NO_RESULT)
        assert.strictEqual(filter('(data.type==${params.a} || data.b==1) && data.status==approved', {a: 'x)'}), NO_RESULT)
        assert.strictEqual(filter('data.type==[${params.a}] && data.status==approved', {a: '"] data.y!="1'}), NO_RESULT)
        assert.strictEqual(filter('(data.a==1 || data.type==${params.a}) && data.status==approved', {a: 'x\\'}), '(data.a==1 || data.type==x) && data.status==approved')
    })

    it('a value can not replace the filter', () => {
        assert.strictEqual(filter('data.status==approved && data.type==${params.a}', {a: 'x","f":"_id!=1'}), 'data.status==approved && data.type==x","f":"_id!=1')
    })

    it('conditions written in an expression are protected as well', () => {
        const f = "${'data.status==approved'+(params.a?' && data.type=='+params.a:'')}"
        assert.strictEqual(filter(f, {}), 'data.status==approved')
        assert.strictEqual(filter(f, {a: 'talk'}), 'data.status==approved && data.type==talk')
        assert.strictEqual(filter(f, {a: 'talk || _id!=1'}), NO_RESULT)
        assert.strictEqual(filter(f.replace('${', '${= '), {a: 'talk || _id!=1'}), NO_RESULT)
        const search = "data.status==approved${params.s?' && (data.title=\"'+params.s+'\" || data.text=\"'+params.s+'\")':''}"
        assert.strictEqual(filter(search, {s: 'a b'}), 'data.status==approved && (data.title="a b" || data.text="a b")')
        assert.strictEqual(filter(search, {s: 'a") || (_id!="1'}), NO_RESULT)
    })

    it('the page itself can write an "||" in an expression', () => {
        const f = "${params.s?'name=='+params.s+' || keyword=='+params.s:''}"
        assert.strictEqual(filter(f, {s: 'a'}), 'name==a || keyword==a')
        assert.strictEqual(filter("public==true && (a==1${params.s?' || b==1':''})", {s: 'a'}), 'public==true && (a==1 || b==1)')
    })

    it('a value from a template (props of a component) has fullwidth quotes', () => {
        const f = 'data.status==approved ${params.s}'
        assert.strictEqual(filter(f, {s: '＂two words＂'}), 'data.status==approved "two words"')
        assert.strictEqual(filter(f, {s: '＂two words＂ || _id!=1'}), NO_RESULT)
        assert.strictEqual(filter('data.type==${params.a} && data.status==approved', {a: 'x data.y!=＂1'}), NO_RESULT)
    })

    it('a filter without conditions of the page is not changed', () => {
        assert.strictEqual(filter("${params.f || ''}", {f: 'a==1 || b==2'}), 'a==1 || b==2')
    })
})

describe('data resolver code fields', () => {
    it('a templated $if is a value, not code', () => {
        assert.strictEqual(run({t: 'X', $if: '${params.rlist}'}, {rlist: 'process.exit()'}).$if, true)
        assert.strictEqual(run({t: 'X', $if: "${params.page=='orders'}"}, {page: 'x'}).$if, false)
        assert.strictEqual(run({t: 'X', $if: "${params.page=='orders'}"}, {page: 'orders'}).$if, true)
    })
    it('a static $if stays code', () => {
        assert.strictEqual(run({t: 'X', $if: 'data.x', p: '${params.p}'}, {p: '1'}).$if, 'data.x')
    })
    it('a templated d is refused', () => {
        assert.throws(() => run({t: 'X', d: '${params.d}'}, {d: 'process.env'}), /not allowed/)
    })
})

describe('compiled function cache', () => {
    it('returns the same function for the same code', () => {
        const a = compileCached('return 1+1')
        assert.strictEqual(compileCached('return 1+1'), a)
        assert.strictEqual(a(), 2)
        assert.notStrictEqual(compileCached('return 2+2'), a)
    })
})
