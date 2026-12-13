import Hook from '../../util/hook.cjs'
import schemaGen from './gensrc/schema.mjs'
import resolverGen from './gensrc/resolver.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import Util from '../../api/util/index.mjs'
import fs from 'fs'
import path from 'path'
import {createRequireForScript} from '../../util/require.mjs'
import {getCurrentVersion, runRequestContext, versionCollectionName, listVersions} from '../../api/util/versionOverlay.mjs'

const GENSRC_PATH = path.join(path.resolve(), './extensions/hook/gensrc')

const registeredHook = []

// hooks of the versions of the data (staging): version -> Set of the ids of the hooks that the version
// changed, created or deleted. A live hook in that set doesn't run in the version - its version runs instead
const versionOverrides = new Map()

const compileHook = (db, entry, name, key, version) => {
    const requireContext = createRequireForScript(import.meta.url)
    const fun = new Function(`

            ${requireContext.script}

            const data = (async () => {
                try{
                    ${entry.script}
                }catch(error){
                    this.resolve({error})
                }
            })()
            this.resolve({data})`)

    const hookId = entry._id.toString()

    Hook.on(`${name}.${key}`, async (args) => {
        const current = getCurrentVersion()
        if (version ? current !== version : (current && versionOverrides.get(current)?.has(hookId))) {
            return
        }
        const result = await new Promise(resolve => {
            fun.call({resolve, require: requireContext.require, Util, ...args})
        })
        if (result.error) {
            console.error(result.error)
            Hook.call('HookError', {db, entry, error: result.error})
        } else if (result.data && result.data.constructor === Promise) {
            // if result is a promise wait for it be finished
            await result.data
        }
        return result
    })

    registeredHook.push({name, key, version, fun})
}

const registerEntry = (db, entry, version) => {
    if (entry.execfilter && !Util.execFilter(entry.execfilter)) return
    console.log(`register hook ${entry.name} (${entry.hook})${version ? ' in version ' + version : ''}`)
    try {
        compileHook(db, entry, entry.hook, version ? `${entry._id}@${version}` : entry._id.toString(), version)
    } catch (e) {
        console.error(e)
        Hook.call('HookError', {db, entry, error: e})
    }
}

// the hooks of one version: only what the version changed or created, the rest runs from live
const registerVersion = async (db, version) => {
    unregister(version)
    const entries = await db.collection(versionCollectionName('Hook', version)).find({}).toArray()
    if (!entries.length) {
        versionOverrides.delete(version)
        return
    }
    versionOverrides.set(version, new Set(entries.map(entry => entry._id.toString())))
    for (const entry of entries) {
        // frontend hooks are built into the client bundle: only the ones of live
        if (entry.active && !entry._v?.deleted && entry.hook !== 'Frontend' && entry.hook !== 'FrontendAdmin') {
            registerEntry(db, entry, version)
        }
    }
}

const registerLive = async (db) => {
    unregister(null)
    const results = (await db.collection('Hook').find({active: true}).toArray())
    let frontEndHooks = '/* this file is generated */\nimport Hook from \'../../../util/hook.cjs\'\n\n'
    let frontEndAdminHooks = frontEndHooks
    for (const entry of results) {
        if (entry.hook === 'Frontend' || entry.hook === 'FrontendAdmin') {
            if (!entry.execfilter || Util.execFilter(entry.execfilter)) {
                console.log(`register hook ${entry.name} (${entry.hook})`)
                if (entry.hook === 'Frontend') {
                    frontEndHooks += entry.script + '\n\n'
                } else {
                    frontEndAdminHooks += entry.script + '\n\n'
                }
            }
        } else {
            registerEntry(db, entry)
        }
    }
    fs.writeFile(GENSRC_PATH + '/frontendhook.js', frontEndHooks, function (err) {
        if (err) {
            return console.log(err)
        }
    })
    fs.writeFile(GENSRC_PATH + '/frontendAdminHook.js', frontEndAdminHooks, function (err) {
        if (err) {
            return console.log(err)
        }
    })
}

const register = (db) => runRequestContext({}, async () => {
    await registerLive(db)
    for (const version of Object.keys(await listVersions(db))) {
        await registerVersion(db, version)
    }
})

// version null = the hooks of live
const unregister = (version) => {
    for (let i = registeredHook.length - 1; i >= 0; i--) {
        const entry = registeredHook[i]
        if ((entry.version || null) === version) {
            Hook.remove(entry.name, entry.key)
            delete entry.fun
            registeredHook.splice(i, 1)
        }
    }
}

// Hook to add mongodb resolver
Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolverGen(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schemaGen)
})


// Hook when db is ready
Hook.on('dbready', ({db}) => {
    register(db)
})

// Hook when the type Hook has changed: in a version of the data (staging) only the hooks of that version
// are registered again, they run for requests in the version (live doesn't change before it is applied)
Hook.on(['typeUpdated_Hook', 'typeCreated_Hook', 'typeDeleted_Hook', 'typeCloned_Hook'], ({db}) => {
    const version = getCurrentVersion()
    runRequestContext({}, () => version ? registerVersion(db, version) : registerLive(db))
})
Hook.on('dataVersionApplied', ({db, applied}) => {
    if (applied.some(entry => entry.collection === 'Hook')) {
        register(db)
    }
})
Hook.on('dataVersionReset', ({db, version, collections}) => {
    if (!collections || collections.includes('Hook')) {
        runRequestContext({}, () => registerVersion(db, version))
    }
})
