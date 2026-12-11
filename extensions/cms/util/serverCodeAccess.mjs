import Util from '../../../api/util/index.mjs'
import {CAPABILITY_MANAGE_CMS_TEMPLATE, CAPABILITY_MANAGE_CMS_SERVER_CODE} from '../constants/index.mjs'

/*
 Code fields of a page (tab "Entwicklung" in the cms editor):
 - serverScript and dataResolver run on the server (require, db, eval, requests...): only users with
   manage_cms_server_code (administrator, developer - not editor)
 - script and resources (external scripts) run in the browser of every visitor and admin:
   only users with manage_cms_template (administrator, editor, developer)
 Other users can still save the page: these fields may be sent but must be unchanged. For the
 dataResolver only the translations (tr) may change and segments may be removed, as the inline
 editor does when texts are edited or elements with a data segment are deleted.
 Which pages a user may change at all is checked by GenericResolver (createdBy / ownerGroup).
 */
export const CMS_SERVER_CODE_FIELDS = ['serverScript', 'dataResolver']
export const CMS_CLIENT_CODE_FIELDS = ['script', 'resources']
export const CMS_CODE_FIELDS = [...CMS_SERVER_CODE_FIELDS, ...CMS_CLIENT_CODE_FIELDS]

const normalize = value => (value === undefined || value === null) ? '' : (typeof value === 'string' ? value : JSON.stringify(value))

const stableJson = value => {
    if (Array.isArray(value)) {
        return '[' + value.map(stableJson).join(',') + ']'
    }
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}'
    }
    return JSON.stringify(value)
}

const parseSegments = dataResolver => {
    const str = normalize(dataResolver).trim()
    if (str === '') {
        return []
    }
    let segments
    try {
        segments = JSON.parse(str)
    } catch (e) {
        return null
    }
    if (segments && segments.constructor === Object) {
        segments = [segments]
    }
    return Array.isArray(segments) ? segments : null
}

// the segments without translations, as comparable strings. A segment that only consists of
// translations (and its key) is left out
const segmentsWithoutTranslations = segments => {
    const result = []
    segments.forEach(segment => {
        if (segment && typeof segment === 'object' && !Array.isArray(segment) && segment.tr !== undefined) {
            const {tr, forceLanguage, defaultLanguage, ...rest} = segment
            const restKeys = Object.keys(rest)
            if (restKeys.length === 0 || (restKeys.length === 1 && restKeys[0] === 'key')) {
                return
            }
            result.push(stableJson(rest))
        } else {
            result.push(stableJson(segment))
        }
    })
    return result
}

/*
 true if the new dataResolver differs from the current one only in translations or removed segments
 */
export const isTranslationOnlyChange = (currentDataResolver, newDataResolver) => {
    if (normalize(currentDataResolver) === normalize(newDataResolver)) {
        return true
    }
    const newSegments = parseSegments(newDataResolver)
    if (!newSegments) {
        return false
    }
    const currentSegments = parseSegments(currentDataResolver)
    if (!currentSegments) {
        return false
    }
    const current = segmentsWithoutTranslations(currentSegments)
    const changed = segmentsWithoutTranslations(newSegments)
    // every remaining segment must exist unchanged and in the same order (segments may only be removed)
    let i = 0
    for (const segment of changed) {
        while (i < current.length && current[i] !== segment) {
            i++
        }
        if (i >= current.length) {
            return false
        }
        i++
    }
    return true
}

/*
 Throws if a user without manage_cms_template changes a code field.
 values: the fields that are saved
 loadCurrent: async function that returns the page as it is in the db (null for a new page),
 only called if a code field is sent by a user without manage_cms_template
 */
export const checkCmsCodeFieldAccess = async ({db, context, values, loadCurrent}) => {
    const sentFields = CMS_CODE_FIELDS.filter(field => values[field] !== undefined)
    if (sentFields.length === 0) {
        return
    }
    const checks = []
    if (sentFields.some(field => CMS_SERVER_CODE_FIELDS.includes(field)) &&
        !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_CMS_SERVER_CODE)) {
        checks.push(...CMS_SERVER_CODE_FIELDS)
    }
    if (sentFields.some(field => CMS_CLIENT_CODE_FIELDS.includes(field)) &&
        !await Util.userHasCapability(db, context, CAPABILITY_MANAGE_CMS_TEMPLATE)) {
        checks.push(...CMS_CLIENT_CODE_FIELDS)
    }
    const fieldsToCheck = sentFields.filter(field => checks.includes(field))
    if (fieldsToCheck.length === 0) {
        return
    }
    const current = loadCurrent ? await loadCurrent() : null
    const denied = fieldsToCheck.filter(field => {
        const currentValue = current ? current[field] : undefined
        if (field === 'dataResolver') {
            return !isTranslationOnlyChange(currentValue, values[field])
        }
        return normalize(values[field]) !== normalize(currentValue)
    })
    if (denied.length > 0) {
        const capability = denied.some(field => CMS_SERVER_CODE_FIELDS.includes(field)) ? CAPABILITY_MANAGE_CMS_SERVER_CODE : CAPABILITY_MANAGE_CMS_TEMPLATE
        throw new Error(`No permission to change ${denied.join(', ')} (needs capability ${capability})`)
    }
}
