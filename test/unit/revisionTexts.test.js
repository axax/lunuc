import {diffTexts} from '../../extensions/cms/util/revisionTexts.mjs'

describe('revisionTexts', () => {

    it('an inserted element is new, the following ones are not renamed', () => {
        expect(diffTexts(
            ['Title', 'Renew anyway', 'Close'],
            ['Title', 'Renew anyway', 'Update certbot', 'Create certificate', 'Close']
        )).toEqual({changes: [{to: 'Update certbot'}, {to: 'Create certificate'}], moved: false})
    })

    it('finds changed and removed texts', () => {
        expect(diffTexts(['a', 'Open at 8', 'c'], ['a', 'Open at 9', 'c'])).toEqual(
            {changes: [{from: 'Open at 8', to: 'Open at 9'}], moved: false})
        expect(diffTexts(['a', 'b', 'c'], ['a', 'c'])).toEqual({changes: [{from: 'b'}], moved: false})
    })

    it('pairs a changed text with the similar one next to new texts', () => {
        expect(diffTexts(['x', 'Open at 8', 'y'], ['x', 'New', 'Open at 9', 'y']).changes).toEqual(
            [{to: 'New'}, {from: 'Open at 8', to: 'Open at 9'}])
    })

    it('a moved text is no change', () => {
        expect(diffTexts(['a', 'b', 'c'], ['b', 'c', 'a'])).toEqual({changes: [], moved: true})
    })

    it('empty and equal lists', () => {
        expect(diffTexts([], [])).toEqual({changes: [], moved: false})
        expect(diffTexts([], ['a'])).toEqual({changes: [{to: 'a'}], moved: false})
        expect(diffTexts(['a'], [])).toEqual({changes: [{from: 'a'}], moved: false})
        expect(diffTexts(['a'], ['a'])).toEqual({changes: [], moved: false})
    })
})
