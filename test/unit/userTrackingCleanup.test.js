/**
 * deleteOldBotEntries (extensions/usertracking/rollup.mjs) against a real MongoDB (npm test starts one, MONGO_URL)
 */
import {MongoClient, ObjectId} from 'mongodb'
import {deleteOldBotEntries, dateKey} from '../../extensions/usertracking/rollup.mjs'

const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27018'
const anonymous = new ObjectId(), user = new ObjectId()

let client, db
const options = {retentionDays: 90, pauseMs: 0, log: () => {}}

const dayAgo = n => {
    const d = new Date()
    d.setHours(12, 0, 0, 0)
    d.setDate(d.getDate() - n)
    return {_id: ObjectId.createFromTime(d.getTime() / 1000), year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate()}
}
const names = async () => (await db.collection('UserTracking').find({}).toArray()).map(e => e.name).sort()

beforeAll(async () => {
    client = await MongoClient.connect(MONGO_URL)
    db = client.db('lunuc_userTrackingCleanup_test')
})

afterAll(async () => {
    await db.dropDatabase()
    await client.close()
})

beforeEach(async () => {
    await db.dropDatabase()
    await db.collection('User').insertMany([{_id: anonymous, username: 'anonymous'}, {_id: user, username: 'simon'}])
    // the index of build.json
    await db.collection('UserTracking').createIndex({year: 1, month: 1, day: 1})
    const entry = (daysAgo, name, fields) => {
        const {_id, ...day} = dayAgo(daysAgo)
        return {...day, name, host: 'www.example.ch', path: '/', event: 'visit', createdBy: anonymous, ...fields,
            _id: new ObjectId(_id.toHexString().slice(0, 8) + new ObjectId().toHexString().slice(8))}
    }
    await db.collection('UserTracking').insertMany([
        entry(91, 'old bot', {isBot: true}),
        entry(91, 'old bot without user', {isBot: true, createdBy: null}),
        entry(91, 'old bot 404', {isBot: true, event: '404'}),
        entry(91, 'old visitor', {isBot: false}),
        entry(91, 'old user taken for a bot', {isBot: true, createdBy: user}),
        entry(91, 'old LunucTV', {isBot: true, event: 'proxy'}),
        entry(90, 'bot', {isBot: true})
    ])
})

describe('old bot entries of UserTracking', () => {

    it('only counts by default', async () => {
        const before = await names()
        expect(await deleteOldBotEntries(db, options)).toEqual({entries: 5, days: 1, remaining: 0})
        expect(await names()).toEqual(before)
    })

    it('deletes only bots older than retentionDays, the daily totals keep their number', async () => {
        expect(await deleteOldBotEntries(db, {...options, dryRun: false})).toEqual({entries: 3, days: 1, remaining: 0})
        expect(await names()).toEqual(['bot', 'old LunucTV', 'old user taken for a bot', 'old visitor'])
        expect((await db.collection('UserTrackingDaily').findOne({date: dateKey(dayAgo(91)), host: '*'})).botViews).toBe(5)

        // the day is done: not counted again from the remaining entries
        expect(await deleteOldBotEntries(db, {...options, dryRun: false})).toEqual({entries: 0, days: 0, remaining: 0})
        expect((await db.collection('UserTrackingDaily').findOne({date: dateKey(dayAgo(91)), host: '*'})).botViews).toBe(5)
    })

    it('reads only the entries of each day, also with an old index on isBot', async () => {
        const coll = db.collection('UserTracking')
        await coll.createIndex({isBot: 1})
        await coll.insertMany([100, 99, 98].flatMap(n => Array.from({length: 400}, (_, i) => {
            const {_id, ...day} = dayAgo(n)
            return {...day, isBot: i % 2 === 0, event: 'visit', host: 'www.example.ch', path: '/', createdBy: anonymous,
                _id: new ObjectId(_id.toHexString().slice(0, 8) + new ObjectId().toHexString().slice(8))}
        })))
        await db.command({profile: 2})
        await deleteOldBotEntries(db, {...options, dryRun: false})
        await db.command({profile: 0})
        const plans = await db.collection('system.profile').find({ns: coll.namespace, op: 'query', 'command.filter.isBot': true}).toArray()
        expect(plans.length).toBeGreaterThan(3)
        expect([...new Set(plans.map(p => p.planSummary))]).toEqual(['IXSCAN { year: 1, month: 1, day: 1 }'])
    })

    it('refuses to delete young entries', async () => {
        await expect(deleteOldBotEntries(db, {...options, retentionDays: 0, dryRun: false})).rejects.toThrow('at least 30')
        await expect(deleteOldBotEntries(db, {...options, retentionDays: undefined, dryRun: false})).rejects.toThrow('at least 30')
        expect(await names()).toHaveLength(7)
    })
})
