/*
 * replacePlaceholders executes its template. The values (also their names, e.g. fields of a form) must not be executed.
 */
import assert from 'node:assert'
import {replacePlaceholders} from '../../util/placeholders.mjs'

describe('replacePlaceholders', () => {
    const app = global._app_
    beforeEach(() => {
        global._app_ = {}
    })
    afterEach(() => {
        global._app_ = app
        delete global.executed
    })

    it('inserts values', () => {
        assert.strictEqual(replacePlaceholders('Hallo ${name}, ${grösse}', {name: 'Zoë', grösse: 'M'}), 'Hallo Zoë, M')
        assert.strictEqual(replacePlaceholders('$.item{item.a}', {item: {a: 1}}, 'item'), '1')
        assert.strictEqual(replacePlaceholders('Hallo ${name}', {name: '${1+1}`'}), 'Hallo ${1+1}`')
    })

    it('never executes the names of the values', () => {
        const names = ['a=global.executed=1', '[global.executed=1]:b', 'a}=global.executed=1,{b']
        names.forEach(name => {
            assert.strictEqual(replacePlaceholders('Hallo ${name}', {name: 'x', [name]: 1}), 'Hallo x', name)
            assert.strictEqual(global.executed, undefined, name)
        })
    })

    it('ignores names that are no variables', () => {
        assert.strictEqual(replacePlaceholders('Hallo ${name}', {name: 'x', 'my field': 1, 'E-Mail': 'a'}), 'Hallo x')
    })

    it('a text as context changes nothing', () => {
        assert.strictEqual(replacePlaceholders('5$ ${global.executed=1}', '<p>html</p>'), '5$ ${global.executed=1}')
        assert.strictEqual(global.executed, undefined)
    })
})
