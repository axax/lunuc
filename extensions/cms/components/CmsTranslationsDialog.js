import React, {useMemo, useRef, useState} from 'react'
import FileDownloadIcon from '@mui/icons-material/FileDownload'
import FileUploadIcon from '@mui/icons-material/FileUpload'
import {SimpleDialog, Tabs, Tab, Button, SimpleSwitch} from 'ui/admin'
import config from 'gen/config-client'
import CmsTranslations, {getTrHolder, parseTranslations} from './CmsTranslations'
import Async from '../../../client/components/Async'
import {useKeyValuesGlobal, setKeyValue} from '../../../client/util/keyvalue'
import {csvToJson, toCsv} from '../../../util/csv.mjs'
import {downloadAs} from '../../../client/util/download'
import {_t} from '../../../util/i18n.mjs'

const CodeEditor = (props) => <Async {...props}
                                     load={() => import(/* webpackChunkName: "codeeditor" */ '../../../client/components/CodeEditor')}/>

const {LANGUAGES} = config

// tr of a value (data resolver or {tr}) as csv: key + one column per language (stored form, as before)
const exportCsv = (value, emptyAs, filename) => {
    const {json} = parseTranslations(value, emptyAs)
    const holder = json && getTrHolder(json)
    const tr = (holder && holder.tr) || {}
    const keys = []
    Object.keys(tr).forEach(lang => Object.keys(tr[lang] || {}).forEach(key => {
        if (keys.indexOf(key) < 0) keys.push(key)
    }))
    const rows = keys.map(key => {
        const row = {key}
        LANGUAGES.forEach(lang => {
            row[lang] = tr[lang] && tr[lang][key] ? tr[lang][key] : ''
        })
        return row
    })
    downloadAs('﻿' + toCsv(rows, {header: ['key', ...LANGUAGES], quoteAll: true}), filename)
}

// csv rows merged into the tr of a value: existing keys are overwritten, others stay
const importCsv = (value, emptyAs, content) => {
    const rows = csvToJson(content)
    if (!rows || rows.length === 0) {
        return null
    }
    const {json} = parseTranslations(value, emptyAs)
    if (!json) {
        return null
    }
    const tr = getTrHolder(json, true).tr
    rows.forEach(row => {
        if (!row.key) return
        LANGUAGES.forEach(lang => {
            if (row[lang]) {
                if (!tr[lang] || tr[lang].constructor !== Object) {
                    tr[lang] = {}
                }
                tr[lang][row.key] = row[lang]
            }
        })
    })
    return JSON.stringify(json, null, 2)
}

// export and import side by side (compact, no drop area)
const CsvTools = ({value, emptyAs, filename, onImport}) => {
    const inputRef = useRef(null)
    return <div style={{display: 'flex', gap: 8, alignItems: 'center'}}>
        <Button size="small" startIcon={<FileDownloadIcon/>}
                onClick={() => exportCsv(value, emptyAs, filename)}>{_t('CmsViewEditorContainer.exportCsv')}</Button>
        <Button size="small" startIcon={<FileUploadIcon/>}
                onClick={() => inputRef.current && inputRef.current.click()}>{_t('CmsViewEditorContainer.importCsv')}</Button>
        <input ref={inputRef} type="file" accept=".csv,text/csv" style={{display: 'none'}}
               onChange={e => {
                   const file = e.target.files && e.target.files[0]
                   e.target.value = ''
                   if (!file) return
                   const reader = new FileReader()
                   reader.onload = () => {
                       const result = importCsv(value, emptyAs, String(reader.result || ''))
                       if (result) {
                           onImport(result)
                       }
                   }
                   reader.readAsText(file)
               }}/>
    </div>
}

// raw json, saved when the editor loses the focus (only valid json)
const RawJsonEditor = ({identifier, value, onSave}) => <CodeEditor identifier={identifier} type="json" lineNumbers
                                                                   onBlur={(e, str) => {
                                                                       if (str === value) return
                                                                       try {
                                                                           JSON.parse(str)
                                                                       } catch (err) {
                                                                           // invalid json is not saved
                                                                           return
                                                                       }
                                                                       onSave(str)
                                                                   }}>{value}</CodeEditor>

const Toolbar = ({raw, setRaw, children}) => <div style={{display: 'flex', alignItems: 'center', gap: 16, marginBottom: 8}}>
    <SimpleSwitch label={_t('CmsTranslations.rawJson')} checked={raw} onChange={() => setRaw(!raw)}/>
    {children}
</div>

/* translations of the page: tr of the data resolver. As json only the tr block is shown (lang -> key -> text) */
const PageTranslations = ({dataResolver, onDataResolverChange, slug, raw, setRaw}) => {
    const trJson = useMemo(() => {
        if (!raw) return ''
        const {json} = parseTranslations(dataResolver, 'array')
        const holder = json && getTrHolder(json)
        return JSON.stringify((holder && holder.tr) || {}, null, 2)
    }, [raw, dataResolver])

    return <>
        <Toolbar raw={raw} setRaw={setRaw}>
            <div style={{marginLeft: 'auto'}}>
                <CsvTools value={dataResolver} emptyAs="array" filename={(slug || 'page').replace(/\//g, '_') + '-translations.csv'}
                          onImport={(str) => onDataResolverChange(str, true)}/>
            </div>
        </Toolbar>
        {raw ?
            <RawJsonEditor identifier={'pageTranslations-' + slug} value={trJson}
                           onSave={(str) => {
                               const tr = JSON.parse(str)
                               const {json} = parseTranslations(dataResolver, 'array')
                               if (!json || !tr || tr.constructor !== Object) return
                               getTrHolder(json, true).tr = tr
                               onDataResolverChange(JSON.stringify(json, null, 2), true)
                           }}/> :
            <CmsTranslations value={dataResolver} onChange={onDataResolverChange}/>}
    </>
}

/* translations stored in KeyValueGlobal (GlobalTranslations-<site>), included with resolveFrom.
   As json the whole value is shown (it can contain more than the tr block) */
const GlobalTranslations = ({globalKey, raw, setRaw}) => {
    const keyValues = useKeyValuesGlobal([globalKey], {})
    const [saving, setSaving] = useState(false)
    const loaded = keyValues.data[globalKey]
    const value = useMemo(() => loaded === undefined || loaded === null ? '' :
        (typeof loaded === 'string' ? loaded : JSON.stringify(loaded, null, 2)), [loaded])

    const save = (str) => {
        setSaving(true)
        setKeyValue({key: globalKey, value: str, global: true}).finally(() => setSaving(false))
    }

    if (keyValues.loading) {
        return <div style={{padding: 16}}>{_t('CmsTranslations.loading')}</div>
    }
    return <>
        <Toolbar raw={raw} setRaw={setRaw}>
            <code style={{opacity: 0.7}}>{globalKey}</code>
            {saving && <span style={{opacity: 0.7}}>{_t('CmsTranslations.saving')}</span>}
            <div style={{marginLeft: 'auto'}}>
                <CsvTools value={value} emptyAs="object" filename={globalKey + '.csv'} onImport={save}/>
            </div>
        </Toolbar>
        {raw ?
            <RawJsonEditor identifier={'globalTranslations-' + globalKey} value={value} onSave={save}/> :
            <CmsTranslations value={value} emptyAs="object" onChange={save}/>}
    </>
}

/**
 * translations of the page (tr in the data resolver) and the global ones of the site in one dialog
 */
export default function CmsTranslationsDialog({tab, onTabChange, onClose, dataResolver, onDataResolverChange, slug}) {
    const site = (slug || '').split('/')[0]
    const globalKey = 'GlobalTranslations-' + site
    // table or json, the same for both tabs
    const [raw, setRaw] = useState(false)

    return <SimpleDialog open={true} fullWidth={true} maxWidth="xl"
                         title={_t('CmsViewEditorContainer.translations')}
                         actions={[{key: 'close', label: _t('CmsTranslations.close'), type: 'primary'}]}
                         onClose={onClose}>
        <Tabs value={tab === 'global' ? 1 : 0} onChange={(e, v) => onTabChange(v === 1 ? 'global' : 'page')}
              sx={{mb: 2, borderBottom: 1, borderColor: 'divider'}}>
            <Tab label={_t('CmsTranslations.tabPage')}/>
            <Tab label={_t('CmsTranslations.tabGlobal', {site})}/>
        </Tabs>
        {tab === 'global' ?
            <GlobalTranslations globalKey={globalKey} raw={raw} setRaw={setRaw}/> :
            <PageTranslations dataResolver={dataResolver} onDataResolverChange={onDataResolverChange}
                              slug={slug} raw={raw} setRaw={setRaw}/>}
    </SimpleDialog>
}
