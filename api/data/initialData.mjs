import Util from '../util/index.mjs'
import {
    CAPABILITY_VIEW_APP,
    CAPABILITY_ACCESS_ADMIN_PAGE,
    CAPABILITY_MANAGE_TYPES,
    CAPABILITY_MANAGE_KEYVALUES,
    CAPABILITY_MANAGE_OTHER_USERS,
    CAPABILITY_MANAGE_SAME_GROUP,
    CAPABILITY_MANAGE_COLLECTION,
    CAPABILITY_MANAGE_BACKUPS,
    CAPABILITY_MANAGE_USER_ROLE,
    CAPABILITY_MANAGE_USER_GROUP,
    CAPABILITY_RUN_COMMAND,
    CAPABILITY_RUN_SCRIPT,
    CAPABILITY_BULK_EDIT_SCRIPT,
    CAPABILITY_SET_INITIAL_PASSWORD,
    CAPABILITY_BULK_EDIT, CAPABILITY_EXTRA_OPTIONS, CAPABILITY_ADMIN_OPTIONS, CAPABILITY_EXPORT_IMPORT_DATA, CAPABILITY_PUBLISH_STAGING,
    CAPABILITY_VIEW_STAGING
} from '../../util/capabilities.mjs'
import {ObjectId} from 'mongodb'
import crypto from 'crypto'
import path from 'path'
import config from '../../gensrc/config.mjs'
import fs from 'fs'
import zipper from 'zip-local'
import Hook from '../../util/hook.cjs'
import Cache from '../../util/cache.mjs'
import {execSync} from 'child_process'
import {MONGO_URL} from '../database.mjs'
import {createAllIndexes} from '../index/indexes.mjs'
const {UPLOAD_DIR} = config

// capabilities of old versions that no longer exist, still stored in the roles of older installations
const OBSOLETE_CAPABILITIES = ['manage_subscribers', 'read_everything']

// https://github.com/apollographql/apollo-server/issues/1633
ObjectId.prototype.valueOf = function () {
    return this.toString()
}

export const createAllInitialData = async (db) => {
    console.log(`Inserting initial data if necessary... ${new Date() - _app_.start}ms`)

    //const stats = await db.stats()
    const collectionNames = await db.listCollections({}, { nameOnly: true }).toArray()
    console.log(`Number of collections in db ${collectionNames.length} ${new Date() - _app_.start}ms`)

    if (collectionNames.length === 0) {
        console.log('Db is completely empty...')

        const dbFile = path.join(path.resolve(), './api/data/initialDb.gz')

        try {
            execSync(
                `mongorestore --nsInclude=lunuc_backup.* --nsFrom="lunuc_backup.*" --nsTo="lunuc.*" --noIndexRestore --uri="${MONGO_URL}" --drop --gzip --archive="${dbFile}"`,
                { stdio: 'inherit' } // pipes stdout+stderr directly to the parent process
            );
            console.log('Restore completed successfully');
        } catch (err) {
            console.error('Restore failed:', err.message);
        }

        await createAllIndexes(db)
    }


    await createUsers(db)

    createUploads()
}


export const createUploads = () => {
    const upload_dir = path.join(path.resolve(), UPLOAD_DIR)
    if (Util.ensureDirectoryExistence(upload_dir, true)) {
        fs.readdir(upload_dir, (err, files) => {
            if (!err && files) {
                const filterdFiles = files.filter(e => e !== '.DS_Store')
                if (filterdFiles.length === 0) {
                    const uploadsZip = path.join(__dirname, './uploads.gz')
                    if (fs.existsSync(uploadsZip)) {
                        console.log('Create upload files...')
                        zipper.sync.unzip(uploadsZip).save(upload_dir)
                    }
                }
            }
        })
    }

}


export const createUserRoles = async (db) => {
    console.log(`Creating or updating user roles... ${new Date() - _app_.start}ms`)

    const userRoles = [
        {
            prettyName: {de: 'Administrator', en: 'Administrator'},
            name: 'administrator',
            capabilities: [CAPABILITY_VIEW_APP, CAPABILITY_MANAGE_USER_ROLE, CAPABILITY_MANAGE_USER_GROUP,
                CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_MANAGE_TYPES, CAPABILITY_MANAGE_SAME_GROUP,
                CAPABILITY_MANAGE_KEYVALUES, CAPABILITY_MANAGE_COLLECTION,
                CAPABILITY_BULK_EDIT_SCRIPT, CAPABILITY_BULK_EDIT, CAPABILITY_SET_INITIAL_PASSWORD,
                CAPABILITY_MANAGE_OTHER_USERS,
                CAPABILITY_MANAGE_BACKUPS, CAPABILITY_RUN_COMMAND, CAPABILITY_RUN_SCRIPT, CAPABILITY_EXTRA_OPTIONS, CAPABILITY_ADMIN_OPTIONS, CAPABILITY_EXPORT_IMPORT_DATA,
                CAPABILITY_PUBLISH_STAGING, CAPABILITY_VIEW_STAGING]
        },
        {
            prettyName: {de: 'Editor', en: 'Editor'},
            name: 'editor',
            capabilities: [CAPABILITY_BULK_EDIT, CAPABILITY_VIEW_APP, CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_MANAGE_COLLECTION, CAPABILITY_MANAGE_SAME_GROUP, CAPABILITY_SET_INITIAL_PASSWORD, CAPABILITY_EXTRA_OPTIONS, CAPABILITY_MANAGE_USER_GROUP, CAPABILITY_EXPORT_IMPORT_DATA, CAPABILITY_VIEW_STAGING]
        },
        {
            // developer: everything an editor may do, plus the server code of cms pages (serverScript,
            // dataResolver; capabilities in extensions/cms/server.mjs). Like the editor without
            // manage_other_users: only own pages and pages of the own user groups
            prettyName: {de: 'Entwickler', en: 'Developer'},
            name: 'developer',
            capabilities: [CAPABILITY_BULK_EDIT, CAPABILITY_VIEW_APP, CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_MANAGE_COLLECTION, CAPABILITY_MANAGE_SAME_GROUP, CAPABILITY_SET_INITIAL_PASSWORD, CAPABILITY_EXTRA_OPTIONS, CAPABILITY_MANAGE_USER_GROUP, CAPABILITY_EXPORT_IMPORT_DATA, CAPABILITY_VIEW_STAGING]
        },
        {
            prettyName: {de: 'Author', en: 'Author'},
            name: 'author',
            capabilities: [CAPABILITY_BULK_EDIT, CAPABILITY_VIEW_APP, CAPABILITY_ACCESS_ADMIN_PAGE, CAPABILITY_MANAGE_SAME_GROUP, CAPABILITY_SET_INITIAL_PASSWORD, CAPABILITY_MANAGE_USER_GROUP, CAPABILITY_EXPORT_IMPORT_DATA, CAPABILITY_VIEW_STAGING]
        },
        {
            prettyName: {de: 'Contributor', en: 'Contributor'},
            name: 'contributor',
            // view_staging: e.g. a customer who reviews staging without access to the admin
            capabilities: [CAPABILITY_VIEW_APP, CAPABILITY_VIEW_STAGING]
        },
        {
            prettyName: {de: 'Abonnent', en: 'Subscriber'},
            name: 'subscriber',
            capabilities: [CAPABILITY_VIEW_APP]
        }
    ]

    Hook.call('createUserRoles', {userRoles, db})

    const userRoleCollection = await db.collection('UserRole')

    for (const userRole of userRoles) {
        await userRoleCollection.updateOne(
            {name: userRole.name},
            {
                $set: {prettyName: userRole.prettyName},
                $addToSet: {
                    capabilities: {
                        $each: userRole.capabilities
                    }
                }
            },
            {
                upsert: true
            }
        )
    }

    // the updates above only add capabilities
    const {modifiedCount} = await userRoleCollection.updateMany(
        {capabilities: {$in: OBSOLETE_CAPABILITIES}},
        {$pull: {capabilities: {$in: OBSOLETE_CAPABILITIES}}}
    )
    if (modifiedCount > 0) {
        // nobody waits for this function at startup: a request may already have loaded a role
        Cache.clearStartWith('UserRole')
    }
}

const DEFAULT_PASSWORD = 'password'
const randomPassword = () => crypto.randomBytes(18).toString('base64url')

/*
 The user "anonymous" stands for all visitors that are not logged in. Nobody may log in
 as this user (auth.createToken refuses it as well), so its password is replaced by a random
 one if it is still the old default "password" (installations restored from initialDb.gz).
 For admin only a warning is written - changing the password is up to the owner.
 */
export const secureDefaultUsers = async (db) => {
    const userCollection = db.collection('User')

    const anonymousUser = await userCollection.findOne({username: 'anonymous'})
    if (anonymousUser && anonymousUser.password &&
        await Util.compareWithHashedPasswordAsync(DEFAULT_PASSWORD, anonymousUser.password)) {
        await userCollection.updateOne({_id: anonymousUser._id}, {
            $set: {password: await Util.hashPasswordAsync(randomPassword())}
        })
        console.warn('SECURITY: the user "anonymous" had the default password - replaced by a random password')
    }

    const adminUser = await userCollection.findOne({username: 'admin'})
    if (adminUser && adminUser.password &&
        await Util.compareWithHashedPasswordAsync(DEFAULT_PASSWORD, adminUser.password)) {
        const line = '!'.repeat(80)
        console.warn(`${line}\nSECURITY WARNING: the user "admin" still has the default password "${DEFAULT_PASSWORD}".\nAnyone can log in as administrator - change the password immediately!\n${line}`)
    }
}

export const createUsers = async (db) => {


    const userCollection = db.collection('User')

    if (await userCollection.estimatedDocumentCount() === 0) {

        await createUserRoles(db)

        console.log(`Create users... ${new Date() - _app_.start}ms`)

        /* insert admin user */
        await userCollection.updateOne({
            username: 'admin'
        }, {
            $set: {
                role: (await db.collection('UserRole').findOne({name: 'administrator'}))._id,
                emailConfirmed: true,
                requestNewPassword: false,
                email: 'info@lunuc.com',
                username: 'admin',
                password: await Util.hashPasswordAsync(DEFAULT_PASSWORD)
            }
        }, {upsert: true})

        /* insert anonymous user */
        await userCollection.updateOne({
            username: 'anonymous'
        }, {
            $set: {
                role: (await db.collection('UserRole').findOne({name: 'subscriber'}))._id,
                emailConfirmed: true,
                requestNewPassword: false,
                email: '',
                username: 'anonymous',
                password: await Util.hashPasswordAsync(randomPassword())
            }
        }, {upsert: true})
    }else{
        // without await
        createUserRoles(db)
    }

    try {
        await secureDefaultUsers(db)
    } catch (e) {
        console.error('secureDefaultUsers failed', e.message)
    }
}
