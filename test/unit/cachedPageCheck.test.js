import {checkCachedPage, markPageAsChecked} from '../../extensions/cms/util/cachedPageCheck.mjs'

const ID = 'a'.repeat(24)
const cachedPage = (modifiedAt = 5) => ({results: [{_id: ID, slug: 'home', modifiedAt}]})

describe('cached cms pages are compared with the database', () => {
    let now, queries, current, outdated
    const db = {
        collection: () => ({
            findOne: async () => {
                queries++
                if (current instanceof Error) throw current
                return current
            }
        })
    }
    // the check is not awaited by the request
    const check = async (cmsPages) => {
        checkCachedPage(db, cmsPages, page => outdated.push(page.slug))
        await new Promise(resolve => setTimeout(resolve, 0))
    }

    beforeEach(() => {
        now = 1000000
        queries = 0
        current = {_id: ID, modifiedAt: 5}
        outdated = []
        jest.spyOn(Date, 'now').mockImplementation(() => now)
    })

    afterEach(() => jest.restoreAllMocks())

    it('at most once a minute', async () => {
        const cmsPages = cachedPage()
        markPageAsChecked(cmsPages)
        await check(cmsPages)
        now += 59000
        await check(cmsPages)
        expect(queries).toBe(0)

        now += 2000
        await check(cmsPages)
        await check(cmsPages)
        expect(queries).toBe(1)
        expect(outdated).toEqual([])
    })

    it('reports a changed or deleted page', async () => {
        await check(cachedPage(4))
        expect(outdated).toEqual(['home'])

        current = null
        await check(cachedPage())
        expect(outdated).toEqual(['home', 'home'])
    })

    it('keeps a page without modifiedAt, and every page if the database does not answer', async () => {
        current = {_id: ID}
        await check(cachedPage(null))

        jest.spyOn(console, 'warn').mockImplementation(() => {})
        current = new Error('no connection')
        await check(cachedPage())
        expect(queries).toBe(2)
        expect(outdated).toEqual([])
    })

    it('ignores a cached "not found"', async () => {
        await check({results: []})
        await check({})
        expect(queries).toBe(0)
    })
})
