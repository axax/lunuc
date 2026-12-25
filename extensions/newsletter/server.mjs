import Hook from '../../util/hook.cjs'
import schemaGen from './gensrc/schema.mjs'
import resolverGen from './gensrc/resolver.mjs'
import schema from './schema/index.mjs'
import resolver from './resolver/index.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {ObjectId} from 'mongodb'
import {CAPABILITY_SEND_NEWSLETTER} from './constants/index.mjs'
import {WRITE_ACCESS_HOOK} from '../../api/util/writeAccess.mjs'
import Util from '../../api/util/index.mjs'
import {checkListAccess} from './util/listAccess.mjs'

// Hook to add mongodb resolver
Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolver(db), resolverGen(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schemaGen)
    schemas.push(schema)
})

// Hook to add or modify user roles
Hook.on('createUserRoles', ({userRoles}) => {
    userRoles.forEach(userRole => {
        if (['administrator', 'editor', 'developer', 'author'].indexOf(userRole.name) >= 0) {
            console.log(`Add capabilities "${CAPABILITY_SEND_NEWSLETTER}" for user role "${userRole.name}"`)
            userRole.capabilities.push(CAPABILITY_SEND_NEWSLETTER)
        }
    })
})

// A started mailing is sent by a cronjob with the rights of an administrator: who may send it, and to which lists, is
// checked when it is saved. The same for a subscriber, otherwise anybody could add addresses to the lists of others
Hook.on(WRITE_ACCESS_HOOK, async ({db, context, typeName, data, _id}) => {
    if (typeName !== 'NewsletterMailing' && typeName !== 'NewsletterSubscriber') {
        return
    }
    await Util.checkIfUserHasCapability(db, context, CAPABILITY_SEND_NEWSLETTER)
    if (data.list) {
        const entry = _id && await db.collection(typeName).findOne({_id: new ObjectId(_id)}, {projection: {list: 1}})
        await checkListAccess({db, context, lists: data.list, known: entry?.list})
    }
})

// Hook to add mongodb schema
Hook.on('NewUserCreated', async ({meta, email, insertResult, db, language}) => {
    if (insertResult.insertedId) {
        if (meta && meta.newsletter) {
            const user = (await db.collection('User').findOne({email}))

            // insert or update
            const data = {
                email, list: (meta.newsletterList ? meta.newsletterList.reduce((o, id) => {
                    o.push(new ObjectId(id));
                    return o
                }, []) : []), confirmed: false, state: 'optin'
            }

            if (meta.newsletterLocation) {
                data.location = meta.newsletterLocation
            }

            if (user && user._id) {
                data.account = user._id
            }

            if( language ){
                data.language = language
            }

            const insertResult = await db.collection('NewsletterSubscriber').insertOne(data)
        }
    }
})

// One-click unsubscribe (RFC 8058) for the List-Unsubscribe header of newsletters
// POST (mail client, body "List-Unsubscribe=One-Click") -> unsubscribe directly, no page/js involved
// GET (older clients, people opening the link) -> redirect to the unsubscribe page
Hook.on('appready', ({db, app}) => {
    app.all('/graphql/newsletter/unsubscribe', async (req, res) => {
        const {email, token, mailing, page} = req.query || {}

        if (typeof email !== 'string' || typeof token !== 'string' || !email || !token) {
            res.status(400).type('text/plain').send('Invalid unsubscribe link')
            return
        }

        if (req.method === 'GET' || req.method === 'HEAD') {
            const params = new URLSearchParams({email, token})
            if (typeof mailing === 'string' && mailing) {
                params.set('mailing', mailing)
            }
            // only relative paths on the same host (no "//host" or "/\host" -> no open redirect)
            const target = typeof page === 'string' && /^\/(?![\/\\])[^?#\s]*$/.test(page) ? page : '/core/unsubscribe-newsletter'
            res.redirect(302, `${target}?${params.toString()}`)
            return
        }

        if (req.method !== 'POST') {
            res.status(405).type('text/plain').send('Method not allowed')
            return
        }

        try {
            await resolver(db).Query.unsubscribeNewsletter({
                email,
                token,
                mailing: typeof mailing === 'string' && ObjectId.isValid(mailing) ? mailing : undefined
            }, {context: {}})
            console.log(`newsletter: one-click unsubscribe for ${email}`)
            res.status(200).type('text/plain').send('Unsubscribed')
        } catch (e) {
            console.error('newsletter: one-click unsubscribe failed', e)
            res.status(500).type('text/plain').send('Error')
        }
    })
})

Hook.on('UserConfirmed', async ({context,db, user}) => {
    if (user && user.meta && user.meta.newsletter) {
        // also confirm newsletter
        resolver(db).Query.confirmNewsletter({email: user.email, location: user.meta.newsletterLocation}, {context})
    }
})

