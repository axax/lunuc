import {matchExpr} from '../../client/util/json.mjs'

// matchExpr returns true if the item does NOT match (filter semantics)
const passes = (expr, value) => !matchExpr(expr, {value})

describe('matchExpr', () => {

    it('compares numbers', () => {
        expect(passes('value.f>=830', {f: 900})).toBe(true)
        expect(passes('value.f>=830', {f: '900'})).toBe(true)
        expect(passes('value.f>830', {f: 830})).toBe(false)
        expect(passes('value.f<=862', {f: 900})).toBe(false)
        expect(passes('value.f>=830', {})).toBe(false)
    })

    it('matches an array if one element matches', () => {
        expect(passes('value.f>=830', {f: [500, 900]})).toBe(true)
        expect(passes('value.f>=830', {f: [500, 600]})).toBe(false)
        expect(passes('value.f<=862', {f: [830, 1200]})).toBe(true)
    })

    it('between: value or one element in the range, open bounds', () => {
        expect(passes('value.f between 830,862', {f: 845})).toBe(true)
        expect(passes('value.f between 830,862', {f: '850'})).toBe(true)
        expect(passes('value.f between 830,862', {f: [500, 840]})).toBe(true)
        expect(passes('value.f between 830,862', {f: [500, 1200]})).toBe(false)
        expect(passes('value.f between 830,', {f: [1200]})).toBe(true)
        expect(passes('value.f between ,862', {f: [1200]})).toBe(false)
        expect(passes('value.f between 830,862', {f: null})).toBe(false)
        expect(passes('value.f between 830,862', {})).toBe(false)
    })

    it('keeps in / ==', () => {
        expect(passes('value.f in ["a"]', {f: ['a', 'b']})).toBe(true)
        expect(passes('value.f==x', {f: 'x'})).toBe(true)
    })
})
