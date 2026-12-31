/**
 * Available updates of the npm packages in /admin/system -> tab "Update".
 *
 * Uses the same tool as the update itself (script "ncu" in package.json, started by shell/start.sh -m npm),
 * so the list shows exactly what the update would write to package.json.
 */
import fs from 'fs'
import path from 'path'
import {exec} from './systemUpdate.mjs'
import {isBreakingUpdate} from '../../util/version.mjs'

const PACKAGE_FILE = path.join(path.resolve(), 'package.json')
const CACHE_MS = 60 * 60 * 1000
const TIMEOUT_MS = 90000

let cached = null

const checkPackages = async () => {
    const {dependencies, devDependencies, optionalDependencies} = JSON.parse(fs.readFileSync(PACKAGE_FILE, 'utf8'))
    const ranges = {...optionalDependencies, ...devDependencies, ...dependencies}
    // not --silent, it would hide the reason of an error: npm prints the name of the script before the json
    const output = await exec('npm', ['run', 'ncu', '--', '--jsonUpgraded'], {timeout: TIMEOUT_MS})
    const upgraded = JSON.parse(output.slice(output.search(/^{/m)))
    return {
        total: Object.keys(ranges).length,
        updates: Object.entries(upgraded)
            .map(([name, to]) => ({name, from: ranges[name] || '', to, breaking: isBreakingUpdate(ranges[name], to)}))
            .sort((a, b) => b.breaking - a.breaking || a.name.localeCompare(b.name))
    }
}

/** cached until package.json changes, at most CACHE_MS. Parallel calls share one check, errors are not cached */
export const getSystemPackagesInfo = async ({fetch}) => {
    try {
        const {mtimeMs} = fs.statSync(PACKAGE_FILE)
        if (fetch || !cached || cached.mtimeMs !== mtimeMs || Date.now() - cached.time > CACHE_MS) {
            cached = {mtimeMs, time: Date.now(), promise: checkPackages()}
        }
        const current = cached
        try {
            return {...await current.promise, checkedAt: current.time}
        } catch (e) {
            if (cached === current) cached = null
            throw e
        }
    } catch (e) {
        return {total: null, updates: [], checkedAt: null, fetchError: e.message}
    }
}
