/*
 * Paging of the genericResolver against a real MongoDB (npm test starts one, MONGO_URL): all pages together are the
 * list in one piece, also if many entries have the same sort value.
 */
global._app_ = Object.assign({tr: {}}, global._app_)
const {MongoClient, ObjectId} = require('mongodb')
const GenericResolver = require('../../api/resolver/generic/genericResolver.mjs').default
const {clearIndexCache} = require('../../api/util/queryHint.mjs')

const definition = new ObjectId(), other = new ObjectId()
let client, db

beforeAll(async () => {
    client = await MongoClient.connect(process.env.MONGO_URL || 'mongodb://localhost:27018')
    db = client.db('lunuc_listPaging_test')
    db._versionInt = parseInt((await db.admin().serverInfo()).version)
    await db.dropDatabase()
    const col = db.collection('GenericData')
    await col.createIndex({definition: 1, 'data.$**': 1})
    await col.createIndex({definition: 1, _id: 1}, {unique: true})
    await col.createIndex({modifiedAt: 1})
    // 5 dates, 3 states, all entries of an import with the same modifiedAt. Not inserted in the order of the values
    await col.insertMany(Array.from({length: 300}, (_, i) => ({
        definition: i % 5 ? definition : other,
        modifiedAt: i % 5 ? 1 : 1 + i,
        data: {date: (i * 7) % 5, status: ['draft', 'public', 'archive'][(i * 11) % 3], title: 'Entry ' + i}
    })))
    clearIndexCache()
})

afterAll(async () => {
    await db.dropDatabase()
    await client.close()
    clearIndexCache()
})

const load = async options => (await GenericResolver.entities(db, {context: {lang: 'de'}}, 'GenericData',
    ['_id', 'modifiedAt', {data: ['date', 'status']}], {projectResult: true, postConvert: false, ...options})).results

describe('pages of a list', () => {
    const own = {definition}, dates = {definition, 'data.date': {$gte: 1}}
    const lists = [
        ['a field', {match: own, sort: 'data.date desc'}],
        ['a filtered field', {match: {...own, 'data.status': 'public'}, sort: 'data.date asc'}],
        ['the change date', {match: own, sort: 'modifiedAt desc'}],
        ['the language of the reader', {match: own, sort: '$data.status asc'}],
        ['a range and another condition', {match: {...dates, 'data.status': 'public'}, sort: 'data.date desc'}],
        ['a range', {match: dates, sort: 'data.date desc'}],
        ['the change date of all types', {match: {}, sort: 'modifiedAt desc'}]
    ]
    for (const [name, options] of lists) {
        for (const includeCount of [true, false]) {
            it(`sorted by ${name}, ${includeCount ? 'with' : 'without'} total`, async () => {
                const all = (await load({...options, includeCount, limit: 1000})).map(e => String(e._id)), pages = []
                expect(all.length).toBeGreaterThan(50)
                for (let page = 1; page <= Math.ceil(all.length / 10); page++) {
                    pages.push(...(await load({...options, includeCount, limit: 10, page})).map(e => String(e._id)))
                }
                expect(pages).toEqual(all)
            })
        }
    }
})
