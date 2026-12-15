import {ObjectId} from 'mongodb'
import {getImportKey, importKeyMatch, importKeyLabel} from '../../api/util/importKey.mjs'

describe('import key', () => {

    it('takes importKey of the type, as array or string', () => {
        expect(getImportKey({name: 'Api', importKey: ['slug']})).toEqual(['slug'])
        expect(getImportKey({name: 'Api', importKey: 'slug'})).toEqual(['slug'])
        expect(getImportKey({name: 'Hook', importKey: ['hook', 'name']})).toEqual(['hook', 'name'])
    })

    it('falls back to the fields of a unique index', () => {
        const cronJob = {
            name: 'CronJob',
            indexes: [
                {fields: {name: 1}},
                {fields: {key: 1}, options: {unique: true, partialFilterExpression: {key: {$gt: ''}}}}
            ]
        }
        expect(getImportKey(cronJob)).toEqual(['key'])
    })

    it('is empty without importKey and unique index', () => {
        expect(getImportKey({name: 'Post', indexes: [{fields: {title: 1}}]})).toEqual([])
        expect(getImportKey(undefined)).toEqual([])
    })

    it('builds the match only when every value is there', () => {
        expect(importKeyMatch(['slug'], {slug: 'product/menu', name: 'x'})).toEqual({slug: 'product/menu'})
        expect(importKeyMatch(['slug'], {name: 'x'})).toBe(null)
        expect(importKeyMatch(['slug'], {slug: ''})).toBe(null)
        expect(importKeyMatch([], {slug: 'a'})).toBe(null)
        expect(importKeyMatch(['hook', 'name'], {hook: 'typeUpdated_Api', name: ''})).toBe(null)
    })

    it('turns plain json ids into ObjectIds', () => {
        const id = new ObjectId()
        const match = importKeyMatch(['bot', 'name'], {bot: {$oid: id.toString()}, name: 'start'})
        expect(match.bot instanceof ObjectId).toBe(true)
        expect(match.bot.toString()).toBe(id.toString())
        expect(importKeyLabel(['bot', 'name'], {bot: {$oid: id.toString()}, name: 'start'}))
            .toBe('bot {"$oid":"' + id.toString() + '"}, name "start"')
    })
})
