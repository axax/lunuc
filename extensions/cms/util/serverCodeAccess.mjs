import {ObjectId} from 'mongodb'
import Util from '../../../api/util/index.mjs'
import Hook from '../../../util/hook.cjs'
import {WRITE_ACCESS_HOOK} from '../../../api/util/writeAccess.mjs'
import {CAPABILITY_MANAGE_CMS_TEMPLATE, CAPABILITY_MANAGE_CMS_SERVER_CODE} from '../constants/index.mjs'
import {DEFAULT_DATA_RESOLVER, DEFAULT_SCRIPT, DEFAULT_STYLE} from '../constants/cmsDefaults.mjs'
import {checkSiteAccess} from './siteAccess.mjs'

/*
 Code fields of a page (tab "Entwicklung" in the cms editor):
 - serverScript and dataResolver run on the server (require, db, eval, requests...): only users with
   manage_cms_server_code (administrator, developer - not editor)
 - script and resources (external scripts) run in the browser of every visitor and admin, style can
   contain ${} code too: only users with manage_cms_template (administrator, editor, developer)
 - ssr: the server renders template, script and style of the page in node on every request - they are
   server code then: only users with manage_cms_server_code turn ssr on or change these fields of a page
   with ssr (turning it off: everybody)
 Other users can still save the page: these fields may be sent but must be unchanged. For the
 dataResolver only the translations (tr) may change and segments may be removed, as the inline
 editor does when texts are edited or elements with a data segment are deleted.
 Which pages a user may change at all is checked by GenericResolver (createdBy / ownerGroup).
 The check runs in GenericResolver for every write of a page (hook WRITE_ACCESS_HOOK, see
 api/util/writeAccess.mjs): admin, MCP / AI agents, cli / ZIP import and clone follow the same rules.
 */
export const CMS_SERVER_CODE_FIELDS = ['serverScript', 'dataResolver']
export const CMS_CLIENT_CODE_FIELDS = ['script', 'resources', 'style']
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

// the code fields of a page in the db (to check whether a user without the capability changes them)
export const loadCmsPageCodeFields = (db, _id) => async () => {
    if (!_id || !ObjectId.isValid(String(_id))) {
        return null
    }
    const projection = {ssr: 1, template: 1}
    CMS_CODE_FIELDS.forEach(field => projection[field] = 1)
    return await db.collection('CmsPage').findOne({_id: new ObjectId(String(_id))}, {projection})
}

// values of a new page that nobody wrote: empty or the defaults of a new page (createCmsPage)
const isDefaultValue = (field, value) => {
    const str = normalize(value).trim()
    return str === '' ||
        (field === 'dataResolver' && str === normalize(DEFAULT_DATA_RESOLVER).trim()) ||
        (field === 'script' && str === normalize(DEFAULT_SCRIPT).trim()) ||
        (field === 'style' && str === normalize(DEFAULT_STYLE).trim())
}

// rendered in node on the server for a page with ssr
const SSR_RENDERED_FIELDS = ['template', 'script', 'style']

/*
 A user without manage_cms_server_code may not turn ssr on (true now, not before) and may not change
 template, script or style of a page with ssr. loadCurrent: async () => the page in the db (none: new page)
 */
const checkSsrAccess = async ({db, context, data, loadCurrent}) => {
    // nothing to check: no ssr or rendered field sent, or the user may change server code anyway
    if (!data.ssr && !SSR_RENDERED_FIELDS.some(field => data[field] !== undefined)) return
    if (await Util.userHasCapability(db, context, CAPABILITY_MANAGE_CMS_SERVER_CODE)) return
    const current = (loadCurrent && await loadCurrent()) || {}
    const turnedOn = !!data.ssr && !current.ssr
    const ssrAfter = data.ssr !== undefined ? !!data.ssr : !!current.ssr
    const changed = ssrAfter ? SSR_RENDERED_FIELDS.filter(field =>
        data[field] !== undefined && normalize(data[field]) !== normalize(current[field])) : []
    if (!turnedOn && changed.length === 0) return
    throw new Error(turnedOn ?
        `No permission to turn on ssr (needs capability ${CAPABILITY_MANAGE_CMS_SERVER_CODE})` :
        `No permission to change ${changed.join(', ')} of a page with ssr - it runs on the server (needs capability ${CAPABILITY_MANAGE_CMS_SERVER_CODE})`)
}

/*
 Every create, update and clone of a CmsPage (hook WRITE_ACCESS_HOOK, api/util/writeAccess.mjs): new
 page - only code fields that differ from the defaults are checked; change / clone - compared with the
 page in the db. A new slug has to be in a site of the user (siteAccess.mjs)
 */
export const registerCmsPageWriteCheck = () => Hook.on(WRITE_ACCESS_HOOK, async ({db, context, typeName, data, _id, operation}) => {
    if (typeName !== 'CmsPage' || !data) return
    await checkSiteAccess({db, context, slug: data.slug, _id: operation === 'update' ? _id : undefined})
    if (operation === 'create') {
        const values = {}
        CMS_CODE_FIELDS.forEach(field => {
            if (data[field] !== undefined && !isDefaultValue(field, data[field])) values[field] = data[field]
        })
        await checkCmsCodeFieldAccess({db, context, values})
        await checkSsrAccess({db, context, data})
        return
    }
    // read at most once for both checks
    const load = loadCmsPageCodeFields(db, _id)
    let current
    const loadCurrent = async () => current !== undefined ? current : (current = await load())
    await checkCmsCodeFieldAccess({db, context, values: data, loadCurrent})
    await checkSsrAccess({db, context, data, loadCurrent})
})
