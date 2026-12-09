/**
 * Baseline for "import only what has changed".
 *
 * Every export writes <dir>/.export-state.json with a hash per entry and field of the value
 * that was written. An import compares three values per field:
 *
 *   file   - the value in the file now
 *   db     - the value in the database now
 *   base   - the value at the time of the last export (or import)
 *
 *   file == db             -> nothing to do
 *   file == base           -> the file was not touched, the db is newer -> keep the db
 *   file != base, db == base -> only the file was changed -> import
 *   file != base, db != base -> both were changed -> conflict, nothing is written
 *                               (with force: the file wins, reported as forced)
 *
 * So an import never overwrites a change that was made in the admin after the export,
 * unless force is set.
 */
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

export const EXPORT_STATE_FILE = '.export-state.json'
const STATE_VERSION = 1

export const hashString = (str) => crypto.createHash('sha1').update(str, 'utf8').digest('hex')

/**
 * @param isCode code fields are stored as text, null and '' are the same
 */
export const normalizeValue = (value, isCode) => {
    if (isCode) {
        if (value === null || value === undefined) {
            return ''
        }
        return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    }
    return JSON.stringify(value === undefined ? null : value)
}

export const hashValue = (value, isCode) => hashString(normalizeValue(value, isCode))

export const readExportState = (root) => {
    const file = path.join(root, EXPORT_STATE_FILE)
    try {
        if (fs.existsSync(file)) {
            const state = JSON.parse(fs.readFileSync(file, 'utf8'))
            if (state && state.items) {
                return state
            }
        }
    } catch (e) {
        console.warn(`invalid ${file}: ${e.message}`)
    }
    return {version: STATE_VERSION, items: {}}
}

export const writeExportState = (root, state) => {
    fs.mkdirSync(root, {recursive: true})
    state.version = STATE_VERSION
    state.updatedAt = new Date().toISOString()
    fs.writeFileSync(path.join(root, EXPORT_STATE_FILE), JSON.stringify(state, null, 1) + '\n', 'utf8')
}

/**
 * hashes of all fields of an entry
 * @param values {field: value} - plain json values (ids as {$oid}), code fields as text
 */
export const hashFields = (values, codeFields = []) => {
    const hashes = {}
    Object.keys(values).forEach(field => {
        hashes[field] = hashValue(values[field], codeFields.indexOf(field) >= 0)
    })
    return hashes
}


// ─── baseline in zips (export / import as files, api/util/typeFiles.mjs) ─────────────────────

/**
 * In a zip the baseline is a visible file at the root of every type folder:
 * - zipToFiles drops hidden files, so ".export-state.json" would never reach the import
 * - the name differs from the directory state of the dbscripts cronjobs: unzipping a partial
 *   export into ./dbscripts must not replace the baseline of the entries that were not exported
 */
export const ZIP_EXPORT_STATE_FILE = '_export-state.json'

const ZIP_STATE_NOTE = 'Baseline for the conflict check of the import: hashes of the values at export time. ' +
    'Do not edit or delete this file, otherwise changes made in the admin since the export can be overwritten.'

/**
 * @param items {_id: {fields: {field: hash}, ...}}
 * @returns {path, content}
 */
export const createZipExportStateFile = (type, items) => ({
    path: ZIP_EXPORT_STATE_FILE,
    content: JSON.stringify({
        _note: ZIP_STATE_NOTE,
        version: STATE_VERSION,
        type,
        exportedAt: new Date().toISOString(),
        items
    }, null, 1) + '\n'
})

const isValidZipState = (state) => state && typeof state === 'object' && state.items &&
    typeof state.items === 'object' && !Array.isArray(state.items) &&
    Object.keys(state.items).every(id => {
        const item = state.items[id]
        return item && typeof item === 'object' && item.fields && typeof item.fields === 'object' &&
            Object.keys(item.fields).every(field => typeof item.fields[field] === 'string')
    })

/**
 * takes the baseline out of the files of an import (zip of one type folder). The state file
 * closest to the root counts (the zip may have a top folder).
 * The state comes from the uploader: a forged state can only switch off the conflict check of
 * the uploader's own import, the rights are checked by the import as before.
 * @returns {files: files without state files, baseline: {_id: {fields}} | null, warning: String | null}
 */
export const takeZipExportState = (files, {type} = {}) => {
    const isStateFile = f => f.path === ZIP_EXPORT_STATE_FILE || f.path.endsWith('/' + ZIP_EXPORT_STATE_FILE)
    const stateFiles = files.filter(isStateFile).sort((a, b) => a.path.split('/').length - b.path.split('/').length)
    const rest = files.filter(f => !isStateFile(f))
    if (!stateFiles.length) {
        return {files: rest, baseline: null, warning: null}
    }
    let state
    try {
        state = JSON.parse(stateFiles[0].content)
    } catch (e) {
        return {files: rest, baseline: null, warning: `${stateFiles[0].path}: invalid JSON, conflict check not possible`}
    }
    if (!isValidZipState(state)) {
        return {files: rest, baseline: null, warning: `${stateFiles[0].path}: invalid format, conflict check not possible`}
    }
    if (type && state.type && state.type !== type) {
        return {files: rest, baseline: null, warning: `${stateFiles[0].path}: belongs to ${state.type}, not ${type} - conflict check not possible`}
    }
    return {files: rest, baseline: state.items, warning: null}
}

export const NO_BASELINE_WARNING = `no ${ZIP_EXPORT_STATE_FILE} in the zip (older export or file removed): ` +
    'no conflict check, changes made in the admin since the export are overwritten'

/**
 * takeZipExportState plus the warning for the import result (also when the zip has no baseline)
 * @returns {files, baseline, warnings: [String]}
 */
export const takeZipBaseline = (files, {type} = {}) => {
    const {files: rest, baseline, warning} = takeZipExportState(files, {type})
    return {files: rest, baseline, warnings: warning ? [warning] : baseline ? [] : [NO_BASELINE_WARNING]}
}

/**
 * @param fileValues {field: value} from the files
 * @param dbValues {field: value} current values in the db (plain json, code fields as text)
 * @param base {field: hash} from the export state
 * @param force on a conflict the file wins: the field is in changed and forced, not in conflicts
 * @returns {changed: {field: value}, conflicts: [field], forced: [field], base: {field: hash}}
 *          base is the new baseline for the fields that are equal now
 */
export const threeWayDiff = ({fileValues, dbValues, base, codeFields = [], force = false}) => {
    const changed = {}, conflicts = [], forced = [], newBase = {...base}
    Object.keys(fileValues).forEach(field => {
        const isCode = codeFields.indexOf(field) >= 0
        const fileHash = hashValue(fileValues[field], isCode)
        const dbHash = hashValue(dbValues[field], isCode)
        // a field without baseline did not exist at export time
        const baseHash = base[field] !== undefined ? base[field] : hashValue(null, isCode)

        if (fileHash === dbHash) {
            newBase[field] = fileHash
        } else if (fileHash === baseHash) {
            // file untouched, db changed later -> keep db
        } else if (dbHash === baseHash) {
            changed[field] = fileValues[field]
            newBase[field] = fileHash
        } else if (force) {
            changed[field] = fileValues[field]
            forced.push(field)
            newBase[field] = fileHash
        } else {
            conflicts.push(field)
        }
    })
    return {changed, conflicts, forced, base: newBase}
}
