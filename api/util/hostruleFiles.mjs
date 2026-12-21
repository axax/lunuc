/*
 Hostrules as files: export / import (admin > System > Export / Import, lunuc pull / push).
 Registered in api/util/typeFiles.mjs as type "Hostrule", folder "hostrules".

 hostrules/<domain>/meta.json  {"_id": "<domain>", "redirects": {...}, "llms": {...}, ...}
   - one folder per domain the user has rights on (api/util/hostruleAccess.mjs), subdomains too
   - only the fields of HOSTRULE_FILE_KEYS (also for administrators): never paths, certificates, proxies,
     html head, slug context - those stay in system/hostrules
   - every field is in the file, null = not set (a subdomain then inherits the value of the main domain)
 hostrules/_export-state.json   baseline of the export (hashes per field), conflict check of the import

 The import writes through saveHostrule (api/util/hostruleEdit.mjs): same rights and validation as the admin
 page, one history entry per changed domain (one batchId per import). Domains can't be created or deleted.
*/
import {ObjectId} from 'mongodb'
import {getHostRules} from '../../util/hostrules.mjs'
import {
    accessibleHostrules, allowsHostrule, findHostruleExact, normalizeHostruleKey, CAPABILITY_MANAGE_HOSTRULE
} from './hostruleAccess.mjs'
import {HOSTRULE_FILE_KEYS, prepareHostruleValues, readHostruleFile, saveHostrule, storedHostruleValues} from './hostruleEdit.mjs'
import {createZipExportStateFile, hashFields, threeWayDiff} from './exportState.mjs'

export const HOSTRULE_FILES_TYPE = 'Hostrule'
export const HOSTRULE_FILES_FOLDER = 'hostrules'
const META_FILE = 'meta.json'

const README = `# Hostrules

One folder per domain, \`meta.json\` holds the settings of the domain you may change:

- \`_id\`: the domain (do not change, it identifies the entry)
- \`redirects\`: \`{"/old": "/new"}\`, \`regexRedirects\`: \`{"^/blog/(.*)": "/news/{1}"}\` or \`{"pattern": {"url": "...", "statusCode": 302}}\`
- \`sitemap\`: \`{"disabled": false, "exclude": ["/path", "/path/*"], "include": ["/fixed/url"]}\`
- \`robots\`: \`{"disallowAll": false, "allow": [], "disallow": [], "extra": ["User-agent: GPTBot", "Disallow: /"], "sitemap": true}\`
- \`llms\`: text of /llms.txt \`{"name", "summary", "description", "pages": [{"path", "title", "description"}], "agents", "note"}\`
- \`ssrQueryWhitelist\`, \`sslCertProfile\`, link preview \`metaTitle\`, \`metaDescription\`, \`metaImage\`, \`metaAuto\`, \`author\`, \`defaultLanguage\`, \`languages\`, \`detectLang\`

\`null\` = not set (default; a subdomain inherits the value of its main domain). The changes are live right
after the import (hostrules have no staging) and every change is in the history of the domain
(system/hostrules, tab history) where it can be undone. New domains and other settings: system/hostrules.
`

// domains of the export: own rule or subdomain, never general
const exportKeys = (access) => {
    if (!access.all) {
        return access.keys
    }
    const rules = getHostRules(false) || {}
    const keys = []
    Object.keys(rules).forEach(domain => {
        if (domain === 'general') return
        keys.push(domain)
        const subDomains = rules[domain] && rules[domain].subDomains
        if (subDomains) {
            Object.keys(subDomains).forEach(sub => keys.push(sub))
        }
    })
    return keys
}

const exportFiles = async ({db, context, ids}) => {
    const access = await accessibleHostrules(db, context)
    let keys = exportKeys(access)
    if (ids && ids.length) {
        const wanted = ids.map(normalizeHostruleKey)
        keys = keys.filter(key => wanted.indexOf(key) >= 0)
    }
    const hostrules = getHostRules(false)
    const files = [], stateItems = {}
    // a main domain and its subdomains share a file: read every file once
    const fileCache = new Map()
    for (const key of keys.sort()) {
        // exact lookup first: no file read for entries of the user that don't exist
        if (!findHostruleExact(key, hostrules)) continue
        let ruleData
        try {
            ruleData = await readHostruleFile(key, {fileCache})
        } catch (e) {
            continue
        }
        const values = storedHostruleValues(ruleData.ruleInFile, HOSTRULE_FILE_KEYS)
        files.push({path: `${key}/${META_FILE}`, content: JSON.stringify({_id: key, ...values}, null, 2) + '\n'})
        stateItems[key] = {fields: hashFields(values)}
    }
    if (files.length) {
        files.push({path: 'README.md', content: README})
        files.push(createZipExportStateFile(HOSTRULE_FILES_TYPE, stateItems))
    }
    return files
}

const importFiles = async ({db, context, files, dryRun, baseline, force}) => {
    const result = {created: 0, updated: 0, deleted: 0, unchanged: 0, skipped: 0, conflicts: 0, names: [], errors: [], warnings: []}
    const access = await accessibleHostrules(db, context)
    // all history entries of this import together
    const batchId = new ObjectId().toString()
    const metaFiles = files.filter(f => f.path.split('/').length === 2 && f.path.endsWith('/' + META_FILE))
    if (!metaFiles.length) {
        result.errors.push(`no ${META_FILE} found`)
        return result
    }
    for (const file of metaFiles) {
        const folder = file.path.substring(0, file.path.indexOf('/'))
        let label = folder
        try {
            let meta
            try {
                meta = JSON.parse(typeof file.content === 'string' ? file.content : file.content.toString('utf8'))
            } catch (e) {
                throw new Error(`invalid JSON in ${META_FILE}`)
            }
            if (!meta || meta.constructor !== Object) {
                throw new Error(`invalid ${META_FILE}`)
            }
            const key = normalizeHostruleKey(meta._id || folder)
            if (key !== normalizeHostruleKey(folder)) {
                throw new Error(`_id "${meta._id}" does not match the folder, skipped`)
            }
            if (meta._delete === true) {
                throw new Error('deleting a domain is not possible here (system/hostrules)')
            }
            // unknown domain and domain of somebody else: the same answer (no list of the domains of the server)
            if (!allowsHostrule(access, key) || !findHostruleExact(key)) {
                throw new Error('no permission or unknown domain, skipped')
            }
            const values = {}
            Object.keys(meta).forEach(field => {
                if (field === '_id') return
                if (HOSTRULE_FILE_KEYS.indexOf(field) < 0) {
                    result.errors.push(`${label}: attribute "${field}" is not allowed, ignored`)
                    return
                }
                values[field] = meta[field] === undefined ? null : meta[field]
            })
            // compare the values as they would be stored (normalized), otherwise e.g. llms without the empty
            // fields would always count as changed and as conflict
            const prepared = await prepareHostruleValues(values, {isAdmin: access.all})
            if (prepared.error) {
                throw new Error(prepared.error)
            }
            const normalized = prepared.values
            Object.keys(values).forEach(field => {
                values[field] = normalized[field] === undefined ? null : normalized[field]
            })
            const ruleData = await readHostruleFile(key)
            const current = storedHostruleValues(ruleData.ruleInFile, Object.keys(values))
            const itemState = baseline && baseline[key]
            let changed, conflicts = [], forced = []
            if (itemState) {
                const diff = threeWayDiff({fileValues: values, dbValues: current, base: itemState.fields, force})
                changed = Object.keys(diff.changed)
                conflicts = diff.conflicts
                forced = diff.forced
            } else {
                changed = Object.keys(values).filter(field => JSON.stringify(values[field]) !== JSON.stringify(current[field]))
            }
            if (conflicts.length) {
                result.conflicts++
                result.names.push(label + ': conflict, changed in the zip and in the admin since the export: ' + conflicts.join(', '))
            }
            if (!changed.length) {
                if (!conflicts.length) result.unchanged++
                continue
            }
            const toSave = {}
            changed.forEach(field => toSave[field] = values[field])
            const saved = await saveHostrule({db, context, hostruleKey: key, hostrule: toSave, dryRun, batchId})
            if (!saved.success) {
                throw new Error(saved.message)
            }
            if (!saved.keys.length) {
                // equal after normalizing (e.g. spaces)
                result.unchanged++
                continue
            }
            result.updated++
            result.names.push(label + ': ' + saved.keys.join(', ') +
                (forced.length ? ' (forced, admin changes overwritten: ' + forced.join(', ') + ')' : ''))
        } catch (e) {
            result.errors.push(`${label}: ${e.message}`)
        }
    }
    return result
}

export const hostruleFilesHandler = {
    capability: CAPABILITY_MANAGE_HOSTRULE,
    folder: HOSTRULE_FILES_FOLDER,
    // not a type of the types list
    perType: false,
    supportsBaseline: true,
    exportFiles,
    importFiles,
    // name of an entry in the import result (= the folder)
    entryName: (metaFile) => metaFile.path.split('/')[0]
}
