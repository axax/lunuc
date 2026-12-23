/*
 Three way merge of an entry of a version of the data (staging) with live: base = the live document when the
 entry was copied into the version (versionOverlay.mjs, _v.base), live = live now, version = the version now.

 Per field:
   live == version                -> nothing to do
   only the version changed it    -> version
   only live changed it           -> live
   both changed it                -> merged if possible:
       JSON (object, array, or text that is JSON like template / dataResolver): key by key, arrays of the
       same length item by item; otherwise line by line on the formatted JSON
       other text (script, style ...): line by line (diff3)
     what can't be merged is a conflict of this field (the caller decides: version or live)
 Pure functions, no db.
*/
import {mergeParts} from '../../client/util/lineDiff.mjs'

const SKIP_FIELDS = ['_id', '_v']

const stable = value => JSON.stringify(value === undefined ? null : sortKeys(value))
const sortKeys = value => {
    if (Array.isArray(value)) return value.map(sortKeys)
    if (value && typeof value === 'object' && value.constructor === Object) {
        const out = {}
        Object.keys(value).sort().forEach(k => out[k] = sortKeys(value[k]))
        return out
    }
    // ObjectId, Date ...: their json form
    return value && typeof value === 'object' && typeof value.toJSON === 'function' ? value.toJSON() : value
}
const same = (a, b) => stable(a) === stable(b)
const isPlainObject = v => !!v && typeof v === 'object' && v.constructor === Object

class MergeConflict extends Error {}
const CONFLICT = path => {
    throw new MergeConflict(path || '/')
}

// ─── lines (diff3) ────────────────────────────────────────────────────────────────────────────────

/**
 * merges two changed versions of a text line by line
 * @returns the merged text, throws MergeConflict if both changed the same (or neighbouring) lines differently
 */
export const mergeLines = (base, a, b) => {
    const parts = mergeParts(base, a, b)
    const conflict = parts.find(p => p.conflict)
    if (conflict) CONFLICT('line ' + (conflict.start + 1))
    return parts.flatMap(p => p.lines).join('\n')
}

// ─── json ─────────────────────────────────────────────────────────────────────────────────────────

/** three way merge of json values (objects key by key, arrays of the same length item by item) */
export const mergeJson = (base, a, b, path = '') => {
    if (same(a, b)) return a
    if (same(base, a)) return b
    if (same(base, b)) return a
    if (isPlainObject(a) && isPlainObject(b)) {
        const baseObj = isPlainObject(base) ? base : {}
        const out = {}
        // keep the order of the version (b), new keys of a after it
        const keys = [...Object.keys(b), ...Object.keys(a).filter(k => !(k in b))]
        keys.forEach(k => {
            const v = mergeJson(baseObj[k], a[k], b[k], path + '/' + k)
            if (v !== undefined) out[k] = v
        })
        // keys removed on one side and unchanged on the other are gone (not in keys or merged to undefined)
        return out
    }
    if (Array.isArray(a) && Array.isArray(b) && Array.isArray(base) && a.length === b.length && b.length === base.length) {
        return b.map((item, i) => mergeJson(base[i], a[i], item, path + '/' + i))
    }
    CONFLICT(path)
}

const parseJson = text => {
    if (typeof text !== 'string') return undefined
    const t = text.trim()
    if (!t || (t[0] !== '{' && t[0] !== '[')) return undefined
    try {
        return JSON.parse(t)
    } catch (e) {
        return undefined
    }
}

// the json text in the style of the version (one line or formatted)
const formatLike = (value, sample) => typeof sample === 'string' && sample.indexOf('\n') >= 0 ?
    JSON.stringify(value, null, 2) : JSON.stringify(value)

/**
 * merges one field changed on both sides
 * @returns merged value, throws MergeConflict
 */
export const mergeField = (base, live, version) => {
    if (typeof base === 'string' && typeof live === 'string' && typeof version === 'string') {
        const jb = parseJson(base), jl = parseJson(live), jv = parseJson(version)
        if (jb !== undefined && jl !== undefined && jv !== undefined) {
            try {
                return formatLike(mergeJson(jb, jl, jv), version)
            } catch (e) {
                if (!(e instanceof MergeConflict)) throw e
                // e.g. arrays of different lengths: line by line on the formatted json, valid json only
                const merged = mergeLines(JSON.stringify(jb, null, 2), JSON.stringify(jl, null, 2), JSON.stringify(jv, null, 2))
                const parsed = parseJson(merged)
                if (parsed === undefined) CONFLICT('json')
                return formatLike(parsed, version)
            }
        }
        return mergeLines(base, live, version)
    }
    if ((isPlainObject(live) || Array.isArray(live)) && (isPlainObject(version) || Array.isArray(version))) {
        return mergeJson(base, live, version)
    }
    CONFLICT()
}

/**
 * merges the documents of an entry
 * @returns {doc, fromLive: [fields taken from live], merged: [fields merged from both], conflicts: [fields]}
 *          doc: the merged document - fields with a conflict keep the version
 */
export const mergeDocuments = (base, live, version) => {
    const doc = {...version}
    const fromLive = [], merged = [], conflicts = []
    const fields = [...new Set([...Object.keys(base || {}), ...Object.keys(live || {}), ...Object.keys(version || {})])]
        .filter(f => SKIP_FIELDS.indexOf(f) < 0)
    fields.forEach(f => {
        const b = base ? base[f] : undefined, l = live ? live[f] : undefined, v = version ? version[f] : undefined
        if (same(l, v)) return
        if (same(b, l)) return // only the version changed it
        if (same(b, v)) {
            // only live changed it
            if (l === undefined) delete doc[f]
            else doc[f] = l
            fromLive.push(f)
            return
        }
        if (f === 'modifiedAt') {
            // both saved: the newer time
            doc[f] = Math.max(Number(l) || 0, Number(v) || 0) || v
            return
        }
        try {
            const value = mergeField(b, l, v)
            if (value === undefined) delete doc[f]
            else doc[f] = value
            merged.push(f)
        } catch (e) {
            if (!(e instanceof MergeConflict)) throw e
            conflicts.push(f)
        }
    })
    return {doc, fromLive, merged, conflicts}
}
