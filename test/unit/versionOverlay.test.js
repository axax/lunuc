/**
 * api/util/versionOverlay.mjs against a real MongoDB (npm test starts one, MONGO_URL)
 */
import {MongoClient, ObjectId} from 'mongodb'
import Cache from '../../util/cache.mjs'
import {
    installVersionOverlay, setVersionedCollections, runWithVersion, runLive, getCurrentVersion, versionCollectionName,
    runRequestContext, getVersionContext, VersionOverlayError, setDefaultVersionContext, versionKey, assertLiveWritable,
    setRuntimeFieldsProvider, versionEntry, mergeVersionEntry, documentHash,
    compareVersion, applyVersion, resetVersion, listVersions, versionEntryIds
} from '../../api/util/versionOverlay.mjs'

const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27018'
const V = 'staging'

let client, db
const live = () => db.collection('Page')
const raw = () => db.collection(versionCollectionName('Page', V))
const inVersion = fn => runWithVersion(V, fn)
const ids = docs => docs.map(d => d.title).sort()

beforeAll(async () => {
    installVersionOverlay()
    setVersionedCollections(['Page', 'Media'])
    client = await MongoClient.connect(MONGO_URL)
    db = client.db('lunuc_versionOverlay_test')
})

afterAll(async () => {
    await db.dropDatabase()
    await client.close()
})

beforeEach(async () => {
    await db.dropDatabase()
    await live().createIndex({slug: 1}, {unique: true})
    await live().insertMany([
        {_id: new ObjectId('000000000000000000000001'), slug: 'a', title: 'A', n: 1, tags: ['x']},
        {_id: new ObjectId('000000000000000000000002'), slug: 'b', title: 'B', n: 2, tags: ['y']},
        {_id: new ObjectId('000000000000000000000003'), slug: 'c', title: 'C', n: 3, tags: ['x', 'z']}
    ])
    await db.collection('Media').insertOne({_id: new ObjectId('0000000000000000000000a1'), name: 'logo'})
})

const id = n => new ObjectId('00000000000000000000000' + n)

describe('versionOverlay', () => {
    it('keeps the version in async code', async () => {
        await inVersion(async () => {
            await new Promise(r => setTimeout(r, 5))
            expect(getCurrentVersion()).toBe(V)
            await runLive(async () => expect(getCurrentVersion()).toBe(undefined))
        })
        expect(getCurrentVersion()).toBe(undefined)
    })

    it('reads live through an empty version', async () => {
        await inVersion(async () => {
            expect(ids(await live().find({}).toArray())).toEqual(['A', 'B', 'C'])
            expect((await live().findOne({slug: 'b'})).title).toBe('B')
            expect(await live().countDocuments({})).toBe(3)
        })
    })

    it('copies on write: live stays unchanged', async () => {
        await inVersion(async () => {
            const r = await live().updateOne({slug: 'a'}, {$set: {title: 'A2'}})
            expect(r.matchedCount).toBe(1)
            expect(r.modifiedCount).toBe(1)
            expect((await live().findOne({_id: id(1)})).title).toBe('A2')
            expect(ids(await live().find({}).toArray())).toEqual(['A2', 'B', 'C'])
        })
        expect((await live().findOne({_id: id(1)})).title).toBe('A')
        const copy = await raw().findOne({_id: id(1)})
        expect(copy.title).toBe('A2')
        expect(typeof copy._v.hash).toBe('string')
        expect(await raw().countDocuments({})).toBe(1)
    })

    it('never returns the version marker', async () => {
        await inVersion(async () => {
            await live().updateOne({slug: 'a'}, {$set: {title: 'A2'}})
            expect((await live().findOne({_id: id(1)}))._v).toBe(undefined)
            expect((await live().findOne({slug: 'a'}))._v).toBe(undefined)
            expect((await live().find({}).toArray()).some(d => d._v)).toBe(false)
        })
    })

    it('creates in the version only', async () => {
        let newId
        await inVersion(async () => {
            newId = (await live().insertOne({slug: 'd', title: 'D', n: 4})).insertedId
            expect(ids(await live().find({}).toArray())).toEqual(['A', 'B', 'C', 'D'])
        })
        expect(await live().findOne({_id: newId})).toBe(null)
        expect((await raw().findOne({_id: newId}))._v.hash).toBe(null)
    })

    it('deletes with a tombstone, a new entry without a trace', async () => {
        await inVersion(async () => {
            const newId = (await live().insertOne({slug: 'd', title: 'D'})).insertedId
            expect((await live().deleteOne({slug: 'b'})).deletedCount).toBe(1)
            expect((await live().deleteOne({_id: newId})).deletedCount).toBe(1)
            expect(ids(await live().find({}).toArray())).toEqual(['A', 'C'])
            expect(await live().findOne({_id: id(2)})).toBe(null)
            expect(await live().countDocuments({})).toBe(2)
        })
        expect(await live().countDocuments({})).toBe(3)
        expect(await raw().countDocuments({})).toBe(1)
        expect((await raw().findOne({_id: id(2)}))._v.deleted).toBe(true)
    })

    it('find: sort / skip / limit / project in any order', async () => {
        await inVersion(async () => {
            await live().updateOne({slug: 'c'}, {$set: {n: 0}})
            const docs = await live().find({}).limit(2).project({title: 1}).sort({n: 1}).skip(1).toArray()
            expect(docs.map(d => d.title)).toEqual(['A', 'B'])
            expect(docs[0].n).toBe(undefined)
            const viaOptions = await live().find({n: {$gte: 1}}, {sort: {n: -1}, limit: 1}).toArray()
            expect(viaOptions[0].title).toBe('B')
            const all = []
            for await (const doc of live().find({}).sort('n')) all.push(doc.title)
            expect(all).toEqual(['C', 'A', 'B'])
        })
    })

    it('distinct and count over the view', async () => {
        await inVersion(async () => {
            await live().updateOne({slug: 'a'}, {$set: {tags: ['w']}})
            expect((await live().distinct('tags')).sort()).toEqual(['w', 'x', 'y', 'z'])
            expect(await live().countDocuments({tags: 'x'})).toBe(1)
        })
    })

    it('updateMany over live and version entries', async () => {
        await inVersion(async () => {
            await live().insertOne({slug: 'd', title: 'D', n: 5})
            const r = await live().updateMany({n: {$gte: 2}}, {$inc: {n: 10}})
            expect(r.matchedCount).toBe(3)
            expect((await live().find({n: {$gte: 10}}).sort({n: 1}).toArray()).map(d => d.n)).toEqual([12, 13, 15])
        })
        expect((await live().find({n: {$gte: 10}}).toArray()).length).toBe(0)
    })

    it('unique indexes of live apply to the view', async () => {
        await inVersion(async () => {
            await expect(live().insertOne({slug: 'a', title: 'dup'})).rejects.toThrow('E11000')
            await expect(live().updateOne({slug: 'b'}, {$set: {slug: 'c'}})).rejects.toThrow('E11000')
            // the failed update is rolled back in the version
            expect((await live().findOne({_id: id(2)})).slug).toBe('b')
            // a slug freed in the version can be used again
            await live().deleteOne({slug: 'c'})
            await live().insertOne({slug: 'c', title: 'C2'})
            expect((await live().findOne({slug: 'c'})).title).toBe('C2')
        })
    })

    it('upsert creates in the version', async () => {
        await inVersion(async () => {
            const r = await live().updateOne({slug: 'e'}, {$set: {title: 'E'}}, {upsert: true})
            expect(r.upsertedCount).toBe(1)
            expect((await live().findOne({slug: 'e'})).title).toBe('E')
        })
        expect(await live().findOne({slug: 'e'})).toBe(null)
    })

    it('findOneAndUpdate / findOneAndDelete / replaceOne', async () => {
        await inVersion(async () => {
            const after = await live().findOneAndUpdate({slug: 'a'}, {$set: {title: 'A3'}}, {returnDocument: 'after'})
            expect(after.title).toBe('A3')
            const before = await live().findOneAndUpdate({slug: 'a'}, {$set: {title: 'A4'}})
            expect(before.title).toBe('A3')
            expect((await live().findOneAndDelete({slug: 'b'})).title).toBe('B')
            await live().replaceOne({slug: 'c'}, {slug: 'c', title: 'C9'})
            expect(await live().findOne({slug: 'b'})).toBe(null)
            expect((await live().findOne({slug: 'c'})).title).toBe('C9')
        })
        expect((await raw().findOne({_id: id(3)}))._v.hash).not.toBe(null)
    })

    it('bulkWrite', async () => {
        await inVersion(async () => {
            const r = await live().bulkWrite([
                {insertOne: {document: {slug: 'f', title: 'F'}}},
                {updateOne: {filter: {slug: 'a'}, update: {$set: {title: 'A5'}}}},
                {deleteOne: {filter: {slug: 'b'}}}
            ])
            expect([r.insertedCount, r.modifiedCount, r.deletedCount]).toEqual([1, 1, 1])
            expect(ids(await live().find({}).toArray())).toEqual(['A5', 'C', 'F'])
        })
    })

    it('$lookup into a versioned collection sees the version', async () => {
        await live().updateOne({slug: 'a'}, {$set: {media: new ObjectId('0000000000000000000000a1')}})
        await inVersion(async () => {
            await db.collection('Media').updateOne({name: 'logo'}, {$set: {name: 'logo2'}})
            const [page] = await live().aggregate([
                {$match: {slug: 'a'}},
                {$lookup: {from: 'Media', localField: 'media', foreignField: '_id', as: 'm'}}
            ]).toArray()
            expect(page.m.map(m => m.name)).toEqual(['logo2'])
            const [facet] = await live().aggregate([
                {$facet: {x: [{$match: {slug: 'a'}}, {$lookup: {from: 'Media', localField: 'media', foreignField: '_id', as: 'm'}}]}}
            ]).toArray()
            expect(facet.x[0].m[0].name).toBe('logo2')
        })
        const [livePage] = await live().aggregate([
            {$match: {slug: 'a'}},
            {$lookup: {from: 'Media', localField: 'media', foreignField: '_id', as: 'm'}}
        ]).toArray()
        expect(livePage.m[0].name).toBe('logo')
    })

    it('throws instead of reaching live', async () => {
        await inVersion(async () => {
            await expect(live().aggregate([{$match: {}}, {$out: 'x'}]).toArray()).rejects.toThrow('not supported')
            await expect(live().aggregate([{$text: {$search: 'a'}}]).toArray()).rejects.toThrow('not supported')
            await expect(live().drop()).rejects.toThrow('not supported')
            expect(() => live().initializeOrderedBulkOp()).toThrow('not supported')
        })
        expect(await live().countDocuments({})).toBe(3)
    })

    it('runLive writes live inside a version', async () => {
        await inVersion(() => runLive(() => live().updateOne({slug: 'a'}, {$set: {title: 'LIVE'}})))
        expect((await live().findOne({slug: 'a'})).title).toBe('LIVE')
        expect(await raw().countDocuments({})).toBe(0)
    })

    it('separates the cache of a version', async () => {
        Cache.set('cmsPage-x', 'live')
        await inVersion(async () => {
            expect(Cache.get('cmsPage-x')).toBe(undefined)
            Cache.set('cmsPage-x', 'staging')
        })
        expect(Cache.get('cmsPage-x')).toBe('live')
        Cache.clearStartWith('cmsPage-')
        await inVersion(async () => expect(Cache.get('cmsPage-x')).toBe(undefined))
    })

    it('explains the pipeline of a version (slow query analysis)', async () => {
        await inVersion(async () => {
            await live().updateOne({slug: 'a'}, {$set: {title: 'A2'}})
            expect(typeof await live().aggregate([{$match: {slug: 'a'}}]).explain('queryPlanner')).toBe('object')
        })
    })

    it('a collection that is not versioned is live in a version', async () => {
        await inVersion(() => db.collection('User').insertOne({name: 'u'}))
        expect(await db.collection('User').countDocuments({})).toBe(1)
    })

    describe('apply to live', () => {
        const prepare = () => inVersion(async () => {
            await live().updateOne({slug: 'a'}, {$set: {title: 'A2'}})
            await live().deleteOne({slug: 'b'})
            await live().insertOne({slug: 'd', title: 'D'})
        })

        it('compares the version with live', async () => {
            await prepare()
            const states = (await compareVersion(db, 'Page', V)).map(e => e.state).sort()
            expect(states).toEqual(['changed', 'deleted', 'new'])
            expect(await listVersions(db)).toEqual({staging: {Page: 3}})
        })

        it('applies everything and empties the version', async () => {
            await prepare()
            const r = await applyVersion(db, 'Page', V)
            expect(r.applied.length).toBe(3)
            expect(ids(await live().find({}).toArray())).toEqual(['A2', 'C', 'D'])
            expect(await raw().countDocuments({})).toBe(0)
            expect((await live().findOne({slug: 'a'}))._v).toBe(undefined)
        })

        it('an entry changed back is the same (the order of the fields does not count)', async () => {
            await inVersion(async () => {
                await live().updateOne({slug: 'a'}, {$set: {title: 'A2'}})
                await live().updateOne({slug: 'a'}, {$set: {title: 'A'}})
            })
            expect((await compareVersion(db, 'Page', V)).map(e => e.state)).toEqual(['same'])
        })

        it('keeps conflicts (live changed meanwhile) unless forced', async () => {
            await prepare()
            await live().updateOne({slug: 'a'}, {$set: {title: 'A-live'}})
            const r = await applyVersion(db, 'Page', V)
            expect(r.conflicts.map(c => c.reason)).toEqual(['changed live meanwhile'])
            expect((await live().findOne({slug: 'a'})).title).toBe('A-live')
            expect(await raw().countDocuments({})).toBe(1)
            await applyVersion(db, 'Page', V, {force: true})
            expect((await live().findOne({slug: 'a'})).title).toBe('A2')
        })

        it('applies only the chosen entries, resets the rest', async () => {
            await prepare()
            await applyVersion(db, 'Page', V, {ids: [id(1)]})
            expect((await live().findOne({slug: 'a'})).title).toBe('A2')
            expect(await live().findOne({slug: 'd'})).toBe(null)
            expect((await resetVersion(db, 'Page', V)).length).toBe(2)
            await inVersion(async () => expect(ids(await live().find({}).toArray())).toEqual(['A2', 'B', 'C']))
        })
    })

    it('merges with fields that are already decided (keepVersion)', async () => {
        await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'A\nstaging'}}))
        await live().updateOne({slug: 'a'}, {$set: {title: 'A\nlive', n: 7}})
        expect((await mergeVersionEntry(db, 'Page', V, id(1))).written).toBe(false)
        const r = await mergeVersionEntry(db, 'Page', V, id(1), {keepVersion: ['title']})
        expect([r.written, r.state, r.conflicts]).toEqual([true, 'changed', []])
        const {doc} = await versionEntry(db, 'Page', V, id(1))
        expect([doc.title, doc.n]).toEqual(['A\nstaging', 7])
    })

    it('compares with live also in a request of the version (admin on the staging host)', async () => {
        await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'A\nstaging'}}))
        expect((await inVersion(() => versionEntry(db, 'Page', V, id(1)))).state).toBe('changed')
        await live().updateOne({slug: 'a'}, {$set: {n: 7}})
        const entry = await inVersion(() => versionEntry(db, 'Page', V, id(1)))
        expect([entry.state, entry.live.title, entry.live.n]).toEqual(['conflict', 'A', 7])
        const r = await inVersion(() => mergeVersionEntry(db, 'Page', V, id(1)))
        expect([r.written, r.fromLive, r.state]).toEqual([true, ['n'], 'changed'])
        expect((await live().findOne({_id: id(1)})).title).toBe('A')
    })

    describe('fields with runtime state (e.g. CronJob.lastRunAt)', () => {
        beforeAll(() => setRuntimeFieldsProvider(name => name === 'Page' ? ['lastRunAt'] : []))
        afterAll(() => setRuntimeFieldsProvider(() => []))
        const state = async () => (await compareVersion(db, 'Page', V)).map(e => e.state)
        const run = at => live().updateOne({slug: 'a'}, {$set: {lastRunAt: at}})

        it('a run on live is no conflict, apply keeps the value of live', async () => {
            await run(1)
            await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'A2'}}))
            await run(2)
            expect(await state()).toEqual(['changed'])
            expect((await applyVersion(db, 'Page', V)).applied.length).toBe(1)
            const doc = await live().findOne({slug: 'a'})
            expect([doc.title, doc.lastRunAt]).toEqual(['A2', 2])
        })

        it('a first run on live and a deleted entry are no conflict', async () => {
            await inVersion(() => live().deleteOne({slug: 'a'}))
            await run(1)
            expect(await state()).toEqual(['deleted'])
        })

        it('only the runtime state differs: same', async () => {
            await inVersion(() => live().updateOne({slug: 'a'}, {$set: {lastRunAt: 5}}))
            expect(await state()).toEqual(['same'])
        })

        it('a real change on live stays a conflict and merges without the runtime state', async () => {
            await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'A2', lastRunAt: 5}}))
            await live().updateOne({slug: 'a'}, {$set: {n: 9, lastRunAt: 6}})
            expect(await state()).toEqual(['conflict'])
            const r = await mergeVersionEntry(db, 'Page', V, id(1))
            expect([r.fromLive, r.conflicts, r.state]).toEqual([['n'], [], 'changed'])
            expect((await versionEntry(db, 'Page', V, id(1))).doc.title).toBe('A2')
        })

        it('accepts the hash of the whole document (entries copied before)', async () => {
            await run(1)
            await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'A2'}}))
            await raw().updateOne({_id: id(1)}, {$set: {'_v.hash': documentHash(await live().findOne({slug: 'a'}))}})
            expect(await state()).toEqual(['changed'])
        })
    })

    it('ignores unique indexes containing _id (always unique)', async () => {
        // Media: a versioned collection whose indexes are not cached yet
        const media = () => db.collection('Media')
        await media().createIndex({public: 1, slug: 1, _id: -1}, {unique: true})
        await media().insertOne({public: true, slug: 'm', title: 'M'})
        await inVersion(() => media().updateOne({slug: 'm'}, {$set: {title: 'with index'}}))
        expect((await inVersion(() => media().findOne({slug: 'm'}))).title).toBe('with index')
        await expect(inVersion(() => media().insertOne({public: true, slug: 'm'}))).resolves.toBeDefined()
    })

    it('lists only versions of the overlay, not full copies', async () => {
        await db.collection('Page_1797169281524_old').insertOne({slug: 'copy'})
        await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'listed'}}))
        const versions = await listVersions(db)
        expect(Object.keys(versions).includes('1797169281524_old')).toBe(false)
        expect(versions[V].Page > 0).toBe(true)
        await db.collection('Page_1797169281524_old').drop()
    })

    it('returns the result metadata of findOneAnd* like mongodb (pipeline update of GenericResolver)', async () => {
        const r = await inVersion(() => live().findOneAndUpdate({slug: 'a'}, [{$set: {title: 'pipeline'}}],
            {returnDocument: 'before', projection: {title: 1}, includeResultMetadata: true}))
        expect(r.lastErrorObject.n).toBe(1)
        expect(r.lastErrorObject.updatedExisting).toBe(true)
        expect((await inVersion(() => live().findOne({slug: 'a'}))).title).toBe('pipeline')
        const none = await inVersion(() => live().findOneAndUpdate({slug: 'none'}, {$set: {title: 'x'}}, {includeResultMetadata: true}))
        expect(none.lastErrorObject.n).toBe(0)
        const del = await inVersion(() => live().findOneAndDelete({slug: 'a'}, {includeResultMetadata: true}))
        expect(del.lastErrorObject.n).toBe(1)
    })

    it('reports the discarded entries (created ones and the document of the version)', async () => {
        await inVersion(() => live().insertOne({slug: 'only-staging', title: 'S'}))
        await inVersion(() => live().updateOne({slug: 'a'}, {$set: {title: 'changed'}}))
        const removed = await resetVersion(db, 'Page', V)
        expect(removed.length).toBe(2)
        expect(removed.find(r => r.doc.slug === 'only-staging').created).toBe(true)
        expect(removed.find(r => r.doc.slug === 'a').created).toBe(false)
        expect(removed.every(r => r.doc._v === undefined)).toBe(true)
    })

    it('lists the ids of entries that exist in versions (not the deleted ones)', async () => {
        const {insertedId} = await inVersion(() => live().insertOne({slug: 'new-in-version', title: 'N'}))
        await inVersion(() => live().deleteOne({slug: 'b'}))
        const found = (await versionEntryIds(db, 'Page')).map(String)
        expect(found.includes(String(insertedId))).toBe(true)
        expect(found.length).toBe(1)
        expect((await versionEntryIds(db, 'Page', {_id: {$in: []}})).length).toBe(0)
        await resetVersion(db, 'Page', V)
    })

    it('runs a worker thread in the context of its request (default context)', async () => {
        try {
            setDefaultVersionContext({version: V})
            expect(getCurrentVersion()).toBe(V)
            await live().updateOne({slug: 'a'}, {$set: {title: 'worker'}})
            expect(await raw().countDocuments({})).toBe(1)
            // a request context wins
            await runLive(async () => expect(getCurrentVersion()).toBe(undefined))
        } finally {
            setDefaultVersionContext(undefined)
        }
        expect(getCurrentVersion()).toBe(undefined)
        expect((await live().findOne({slug: 'a'})).title).not.toBe('worker')
    })

    it('separates keys of running loads per version and checks protected live early', async () => {
        expect(versionKey('k')).toBe('k')
        expect(await inVersion(async () => versionKey('k'))).toBe('k|@' + V)
        expect(() => runRequestContext({liveReadOnly: true}, () => assertLiveWritable('Page'))).toThrow(VersionOverlayError)
        expect(() => runRequestContext({liveReadOnly: true, version: V}, () => assertLiveWritable('Page'))).not.toThrow()
        expect(() => runRequestContext({liveReadOnly: true}, () => assertLiveWritable('Other'))).not.toThrow()
    })

    it('removes a cache key only in the namespaces of the versions', async () => {
        Cache.set('nsKey', 'live')
        await inVersion(async () => Cache.set('nsKey', 'staging'))
        Cache.removeFromNamespaces(['nsKey'])
        expect(Cache.get('nsKey')).toBe('live')
        expect(await inVersion(async () => Cache.get('nsKey'))).toBe(undefined)
    })

    describe('protected live', () => {
        const protectedLive = fn => runRequestContext({liveReadOnly: true}, fn)

        it('rejects writes to versioned collections on live, reads work', async () => {
            await expect(protectedLive(() => live().updateOne({slug: 'a'}, {$set: {title: 'x'}}))).rejects.toBeInstanceOf(VersionOverlayError)
            await expect(protectedLive(() => live().insertOne({slug: 'p'}))).rejects.toBeInstanceOf(VersionOverlayError)
            expect(() => protectedLive(() => live().initializeOrderedBulkOp())).toThrow(VersionOverlayError)
            expect(() => protectedLive(() => live().aggregate([{$match: {}}, {$out: 'x'}]))).toThrow(VersionOverlayError)
            expect(await protectedLive(() => live().findOne({slug: 'a'}))).not.toBe(null)
        })

        it('allows writes in a version and to collections that are not versioned', async () => {
            await protectedLive(() => runWithVersion(V, () => live().updateOne({slug: 'a'}, {$set: {title: 'VER'}})))
            expect((await live().findOne({slug: 'a'})).title).not.toBe('VER')
            await protectedLive(() => db.collection('Other').insertOne({a: 1}))
        })

        it('keeps the protection in runLive and passes it on', async () => {
            await expect(protectedLive(() => runWithVersion(V, () => runLive(() => live().deleteOne({slug: 'a'}))))).rejects.toBeInstanceOf(VersionOverlayError)
            expect(await protectedLive(() => runWithVersion(V, () => getVersionContext()))).toEqual({version: V, liveReadOnly: true})
        })
    })
})
