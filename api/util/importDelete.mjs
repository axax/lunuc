/**
 * Deleting entries through the files: "_delete": true in meta.json (CmsPage: page.json) marks the
 * entry for deletion. The import (zip / lunuc push, System: import all dbscripts) deletes it instead
 * of updating it - only if it was not changed in the admin since the export (baseline), otherwise it
 * is a conflict and nothing happens (force: deleted anyway). Without baseline only with force.
 * Rights: the same as deleting in the admin.
 */
import {hashValue} from './exportState.mjs'

export const DELETE_MARKER = '_delete'

export const isMarkedForDeletion = (meta) => !!meta && typeof meta === 'object' && meta[DELETE_MARKER] === true

/**
 * fields whose value in the db differs from the baseline (changed in the admin since the export)
 * @param dbValues {field: value} plain json, code fields as text
 * @param base {field: hash}
 */
export const changedSinceBaseline = (dbValues, base, codeFields = []) =>
    Object.keys(base || {}).filter(field => hashValue(dbValues[field], codeFields.indexOf(field) >= 0) !== base[field])

/**
 * may an entry marked for deletion be deleted?
 * @returns {ok, text} text: reason (conflict) or note (forced)
 */
export const checkMarkedDeletion = ({dbValues, base, codeFields = [], force = false}) => {
    if (!base) {
        return force ? {ok: true, text: 'forced, no export baseline'} :
            {ok: false, text: 'conflict, marked for deletion but there is no export baseline (pull first, or force)'}
    }
    const changed = changedSinceBaseline(dbValues, base, codeFields)
    if (!changed.length) {
        return {ok: true, text: ''}
    }
    return force ? {ok: true, text: 'forced, admin changes since the export: ' + changed.join(', ')} :
        {ok: false, text: 'conflict, marked for deletion but changed in the admin since the export: ' + changed.join(', ')}
}
