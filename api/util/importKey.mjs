/**
 * Import key: the fields that identify an entry when it is imported from files without a usable _id
 * (meta.json without _id, or with an _id that is not in the database - e.g. a meta.json that was
 * written again without the _id the first import had written back). Instead of creating a second
 * entry with the same values, the import updates the existing one.
 *
 * Declared per type in its build.json:
 *
 *   {"name": "Api", "importKey": ["slug"], ...}
 *
 * Without importKey the fields of the first unique index of the type are used
 * ("indexes": [{"fields": {"key": 1}, "options": {"unique": true}}]). Without either, such files
 * always create a new entry (as before).
 *
 * CmsPage has its own import and always matches pages by slug.
 */
import {fromPlainJson, toPlainJson} from './plainJson.mjs'

/**
 * @param typeDefinition the type as in build.json (getType(name))
 * @returns [field] - empty if the type has no import key
 */
export const getImportKey = (typeDefinition) => {
    if (!typeDefinition) {
        return []
    }
    if (Array.isArray(typeDefinition.importKey)) {
        return typeDefinition.importKey.filter(field => typeof field === 'string' && field)
    }
    if (typeof typeDefinition.importKey === 'string' && typeDefinition.importKey) {
        return [typeDefinition.importKey]
    }
    const unique = (typeDefinition.indexes || []).find(index => index && index.fields && index.options && index.options.unique)
    return unique ? Object.keys(unique.fields) : []
}

const isEmpty = value => value === undefined || value === null || value === ''

/**
 * mongo match for the import key of an entry
 * @param keyFields result of getImportKey
 * @param values attributes of the entry as in the files (plain json, ids as {"$oid": ...})
 * @returns {field: value} or null if the type has no key or one of the values is missing
 */
export const importKeyMatch = (keyFields, values) => {
    if (!keyFields || !keyFields.length || !values) {
        return null
    }
    const match = {}
    for (const field of keyFields) {
        const value = fromPlainJson(values[field])
        if (isEmpty(value)) {
            return null
        }
        match[field] = value
    }
    return match
}

/**
 * readable description of the key, e.g. 'slug "product/menu"'
 */
export const importKeyLabel = (keyFields, values) =>
    keyFields.map(field => field + ' ' + JSON.stringify(toPlainJson(fromPlainJson(values[field])))).join(', ')
