import {isMarkedForDeletion, changedSinceBaseline, checkMarkedDeletion} from '../../api/util/importDelete.mjs'
import {hashFields} from '../../api/util/exportState.mjs'

const CODE = ['script']
const exported = {name: 'Menu', slug: 'product/menu', active: true, script: 'return 1'}
const base = hashFields(exported, CODE)

describe('delete marker', () => {

    it('only "_delete": true marks an entry', () => {
        expect(isMarkedForDeletion({_delete: true})).toBe(true)
        expect(isMarkedForDeletion({_delete: 'true'})).toBe(false)
        expect(isMarkedForDeletion({})).toBe(false)
        expect(isMarkedForDeletion(null)).toBe(false)
    })

    it('deletes an entry that is unchanged since the export', () => {
        expect(changedSinceBaseline(exported, base, CODE)).toEqual([])
        expect(checkMarkedDeletion({dbValues: exported, base, codeFields: CODE}).ok).toBe(true)
    })

    it('is a conflict when the entry was changed in the admin', () => {
        const dbValues = {...exported, script: 'return 2'}
        expect(changedSinceBaseline(dbValues, base, CODE)).toEqual(['script'])
        const check = checkMarkedDeletion({dbValues, base, codeFields: CODE})
        expect(check.ok).toBe(false)
        expect(/^conflict/.test(check.text)).toBe(true)
        const forced = checkMarkedDeletion({dbValues, base, codeFields: CODE, force: true})
        expect(forced.ok).toBe(true)
        expect(forced.text).toBe('forced, admin changes since the export: script')
    })

    it('needs force without baseline', () => {
        expect(checkMarkedDeletion({dbValues: exported, base: null}).ok).toBe(false)
        expect(checkMarkedDeletion({dbValues: exported, base: null, force: true}).ok).toBe(true)
    })
})
