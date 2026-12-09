import {
    ZIP_EXPORT_STATE_FILE, createZipExportStateFile, takeZipExportState, hashFields, threeWayDiff
} from '../../api/util/exportState.mjs'

// one entry as the files show it: attributes as plain json, code as text
const exported = {name: 'Job', active: true, script: 'console.log(1)'}
const CODE = ['script']
const baselineFor = (values) => {
    const file = createZipExportStateFile('CronJob', {abc: {fields: hashFields(values, CODE)}})
    return takeZipExportState([file], {type: 'CronJob'}).baseline.abc.fields
}

describe('zip export state', () => {

    it('round trips the baseline and removes the state file from the files', () => {
        const state = createZipExportStateFile('CronJob', {abc: {fields: hashFields(exported, CODE)}})
        const files = [{path: 'Job/meta.json', content: '{}'}, {...state, path: 'root/' + ZIP_EXPORT_STATE_FILE}]
        const {files: rest, baseline, warning} = takeZipExportState(files, {type: 'CronJob'})
        expect(warning).toBe(null)
        expect(rest.map(f => f.path)).toEqual(['Job/meta.json'])
        expect(Object.keys(baseline)).toEqual(['abc'])
    })

    it('has no baseline and no warning without a state file', () => {
        const {baseline, warning, files} = takeZipExportState([{path: 'Job/meta.json', content: '{}'}])
        expect(baseline).toBe(null)
        expect(warning).toBe(null)
        expect(files.length).toBe(1)
    })

    it('ignores invalid or foreign state files with a warning', () => {
        expect(takeZipExportState([{path: ZIP_EXPORT_STATE_FILE, content: '{'}]).warning).toMatch(/invalid JSON/)
        expect(takeZipExportState([{path: ZIP_EXPORT_STATE_FILE, content: '{"items":{"a":{"fields":{"x":1}}}}'}]).warning).toMatch(/invalid format/)
        const pages = createZipExportStateFile('CmsPage', {})
        expect(takeZipExportState([pages], {type: 'CronJob'}).warning).toMatch(/belongs to CmsPage/)
    })

    it('imports a field changed only in the zip', () => {
        const base = baselineFor(exported)
        const diff = threeWayDiff({fileValues: {...exported, script: 'console.log(2)'}, dbValues: exported, base, codeFields: CODE})
        expect(Object.keys(diff.changed)).toEqual(['script'])
        expect(diff.conflicts).toEqual([])
    })

    it('keeps a field changed only in the admin', () => {
        const base = baselineFor(exported)
        const diff = threeWayDiff({fileValues: exported, dbValues: {...exported, active: false}, base, codeFields: CODE})
        expect(diff.changed).toEqual({})
        expect(diff.conflicts).toEqual([])
    })

    it('reports a field changed in both as conflict, force lets the zip win', () => {
        const base = baselineFor(exported)
        const args = {fileValues: {...exported, script: 'zip'}, dbValues: {...exported, script: 'admin', active: false}, base, codeFields: CODE}
        const diff = threeWayDiff(args)
        expect(diff.changed).toEqual({})
        expect(diff.conflicts).toEqual(['script'])
        const forced = threeWayDiff({...args, force: true})
        expect(forced.changed).toEqual({script: 'zip'})
        expect(forced.forced).toEqual(['script'])
    })
})
