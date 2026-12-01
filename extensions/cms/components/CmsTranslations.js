import React, {useEffect, useMemo, useRef, useState} from 'react'
import styled from '@emotion/styled'
import {Button, IconButton, TextField, Tooltip, CircularProgress, SimpleSwitch, SimpleDialog} from 'ui/admin'
import TranslateIcon from '@mui/icons-material/Translate'
import DeleteIcon from '@mui/icons-material/Delete'
import AddIcon from '@mui/icons-material/Add'
import config from 'gen/config-client'
import Util from '../../../client/util/index.mjs'
import {translateText} from '../../../client/util/translate.mjs'
import {_t} from '../../../util/i18n.mjs'

/*
 * Table of the translations of a page (the tr block of the data resolver): a row per key, a column per language.
 * Missing translations are marked, a text can be translated automatically from the default language.
 *
 * Values are stored as the inline editor stores them (escapeForJson twice, see writeTranslation in
 * JsonDomHelper), only edited cells are written - untouched values stay exactly as they are.
 */

const {LANGUAGES, DEFAULT_LANGUAGE} = config

// one level of escapeForJson back (it produces json string escapes)
const unescapeOnce = (str) => {
    if (typeof str !== 'string' || str.indexOf('\\') < 0) {
        return str
    }
    try {
        return JSON.parse('"' + str + '"')
    } catch (e) {
        return str
    }
}
const toDisplay = (stored) => {
    if (stored === undefined || stored === null) {
        return ''
    }
    if (typeof stored !== 'string') {
        return JSON.stringify(stored)
    }
    return unescapeOnce(unescapeOnce(stored))
}
const toStored = (text) => Util.escapeForJson(Util.escapeForJson(text))

const isMissing = (tr, lang, key) => !tr[lang] || tr[lang][key] === undefined || tr[lang][key] === null || tr[lang][key] === ''

// the segment with the translations, the same one the editor writes to (first segment with tr)
const findTrSegment = (json) => json.find(segment => segment && segment.constructor === Object && segment.tr && segment.tr.constructor === Object)

/*
 * value: a data resolver (array of segments, the first one with tr is used) or an object {tr: {...}}
 * (global translations, a data resolver segment as well). emptyAs: what an empty value is
 */
const parse = (value, emptyAs) => {
    if (!value || !value.trim()) {
        return {json: emptyAs === 'object' ? {} : []}
    }
    try {
        const json = JSON.parse(value)
        return {json: json && (Array.isArray(json) || json.constructor === Object) ? json : null}
    } catch (e) {
        return {json: null, error: e.message}
    }
}

// the object holding the translations (lang -> key -> text), create: add it if it does not exist
export const getTrHolder = (json, create) => {
    if (Array.isArray(json)) {
        let segment = findTrSegment(json)
        if (!segment && create) {
            segment = {tr: {}}
            json.push(segment)
        }
        return segment || null
    }
    if (json && json.constructor === Object) {
        if ((!json.tr || json.tr.constructor !== Object) && create) {
            json.tr = {}
        }
        return json.tr && json.tr.constructor === Object ? json : null
    }
    return null
}

export {toDisplay, toStored, parse as parseTranslations}

const StyledRoot = styled('div')(({theme}) => ({
    fontSize: '0.8125rem',
    '.tr-toolbar': {
        display: 'flex',
        flexWrap: 'wrap',
        gap: theme.spacing(1),
        alignItems: 'center',
        marginBottom: theme.spacing(1)
    },
    '.tr-scroll': {
        overflow: 'auto',
        maxHeight: 'calc(100vh - 340px)',
        border: '1px solid ' + theme.palette.divider,
        borderRadius: 4
    },
    table: {
        borderCollapse: 'collapse',
        width: '100%',
        minWidth: 200 + LANGUAGES.length * 220
    },
    'th, td': {
        borderBottom: '1px solid ' + theme.palette.divider,
        padding: '4px 6px',
        verticalAlign: 'top',
        textAlign: 'left'
    },
    th: {
        position: 'sticky',
        top: 0,
        zIndex: 1,
        background: theme.palette.background.paper,
        fontWeight: 600,
        whiteSpace: 'nowrap'
    },
    'th:first-of-type, td.tr-key': {
        width: 200,
        minWidth: 140
    },
    'td.tr-key': {
        fontFamily: 'monospace',
        fontSize: '0.75rem',
        overflowWrap: 'anywhere',
        color: theme.palette.text.secondary,
        paddingTop: 8
    },
    'td.tr-missing': {
        background: theme.palette.mode === 'dark' ? 'rgba(255,167,38,0.12)' : 'rgba(255,167,38,0.16)'
    },
    textarea: {
        width: '100%',
        minWidth: 180,
        minHeight: 30,
        boxSizing: 'border-box',
        resize: 'vertical',
        font: 'inherit',
        color: 'inherit',
        background: 'transparent',
        border: '1px solid transparent',
        borderRadius: 3,
        padding: '2px 4px',
        '&:hover': {borderColor: theme.palette.divider},
        '&:focus': {borderColor: theme.palette.primary.main, outline: 'none', background: theme.palette.background.paper}
    },
    '.tr-actions': {
        whiteSpace: 'nowrap',
        width: 1
    },
    '.tr-count': {
        fontWeight: 400,
        marginLeft: 4,
        color: theme.palette.warning.main
    },
    '.tr-hint': {
        color: theme.palette.text.secondary,
        margin: theme.spacing(1, 0)
    }
}))

const rowsFor = (text) => Math.min(6, Math.max(1, (text.match(/\n/g) || []).length + 1, Math.ceil(text.length / 40)))

// rows rendered at once (more on demand): hundreds of rows with a textarea per language are slow to mount
const PAGE_SIZE = 150

/*
 * one cell. The text being typed is local state of the cell: a key stroke re-renders only this cell,
 * not the whole table. Written on blur
 */
const Cell = React.memo(function Cell({lang, trKey, stored, missing, onCommit}) {
    const [draft, setDraft] = useState(null)
    const value = draft !== null ? draft : toDisplay(stored)
    return <td className={missing ? 'tr-missing' : ''}>
        <textarea value={value}
                  rows={rowsFor(value)}
                  lang={lang}
                  onChange={e => setDraft(e.target.value)}
                  onBlur={() => {
                      if (draft !== null) {
                          if (draft !== toDisplay(stored)) {
                              onCommit(lang, trKey, draft)
                          }
                          setDraft(null)
                      }
                  }}/>
    </td>
})

// a row is only rendered again when one of its texts or its busy state changed (callbacks are stable)
const Row = React.memo(function Row({trKey, values, busy, canTranslate, onCommit, onTranslate, onDelete}) {
    return <tr>
        <td className="tr-key">{trKey}</td>
        {LANGUAGES.map((lang, i) => <Cell key={lang} lang={lang} trKey={trKey} stored={values[i]}
                                          missing={values[i] === undefined || values[i] === null || values[i] === ''}
                                          onCommit={onCommit}/>)}
        <td className="tr-actions">
            {LANGUAGES.length > 1 && <Tooltip title={_t('CmsTranslations.translateRow')}>
                <span><IconButton size="small" disabled={busy || !canTranslate}
                                  onClick={e => onTranslate(trKey, e.altKey)}>
                    {busy ? <CircularProgress size={16}/> : <TranslateIcon fontSize="small"/>}
                </IconButton></span>
            </Tooltip>}
            <Tooltip title={_t('CmsTranslations.delete')}>
                <IconButton size="small" onClick={() => onDelete(trKey)}><DeleteIcon fontSize="small"/></IconButton>
            </Tooltip>
        </td>
    </tr>
}, (prev, next) => prev.trKey === next.trKey && prev.busy === next.busy && prev.canTranslate === next.canTranslate &&
    prev.values.length === next.values.length && prev.values.every((v, i) => v === next.values[i]))

export default function CmsTranslations({value: dataResolver, onChange, emptyAs = 'array'}) {
    const [search, setSearch] = useState('')
    const [onlyMissing, setOnlyMissing] = useState(false)
    const [newKey, setNewKey] = useState('')
    const [busy, setBusy] = useState({})
    const [deleteKey, setDeleteKey] = useState(null)
    const [limit, setLimit] = useState(PAGE_SIZE)

    // latest value sent with onChange: several changes in a row (e.g. translating all) build on each other
    // even if the new data resolver has not come back as prop yet
    const sourceRef = useRef(dataResolver)
    useEffect(() => {
        sourceRef.current = dataResolver
    }, [dataResolver])

    const {json, error} = useMemo(() => parse(dataResolver, emptyAs), [dataResolver, emptyAs])
    const segment = json ? getTrHolder(json) : null
    const tr = (segment && segment.tr) || {}
    // current translations for async code (translating), the closure of a render would be old
    const trRef = useRef(tr)
    trRef.current = tr

    const keys = useMemo(() => {
        const list = [], seen = {}
        const languages = [DEFAULT_LANGUAGE, ...Object.keys(tr).filter(lang => lang !== DEFAULT_LANGUAGE)]
        languages.forEach(lang => {
            if (tr[lang] && tr[lang].constructor === Object) {
                Object.keys(tr[lang]).forEach(key => {
                    if (!seen[key]) {
                        seen[key] = true
                        list.push(key)
                    }
                })
            }
        })
        return list
    }, [tr])

    // applies changes (lang -> key -> stored value, null = delete) in one onChange
    const commit = (mutate, instantSave) => {
        const parsed = parse(sourceRef.current, emptyAs).json
        if (!parsed) {
            return
        }
        mutate(getTrHolder(parsed, true).tr)
        const str = JSON.stringify(parsed, null, 2)
        sourceRef.current = str
        onChange(str, instantSave)
    }
    const commitValues = (changes, instantSave) => {
        if (changes.length === 0) return
        commit(t => {
            changes.forEach(({lang, key, value}) => {
                if (!t[lang] || t[lang].constructor !== Object) {
                    t[lang] = {}
                }
                t[lang][key] = value
            })
        }, instantSave)
    }

    // translations of one row (stored form, translateText returns it escaped already)
    const translateKey = async (key, override) => {
        const current = trRef.current
        const source = toDisplay(current[DEFAULT_LANGUAGE] && current[DEFAULT_LANGUAGE][key])
        const changes = []
        if (!source) {
            return changes
        }
        for (const lang of LANGUAGES) {
            if (lang !== DEFAULT_LANGUAGE && (override || isMissing(current, lang, key))) {
                const res = await translateText({text: source, toIso: lang, fromIso: DEFAULT_LANGUAGE})
                if (res && res.text) {
                    changes.push({lang, key, value: res.text})
                }
            }
        }
        return changes
    }

    const setKeysBusy = (list, on) => setBusy(b => {
        const n = {...b}
        list.forEach(key => {
            if (on) n[key] = true
            else delete n[key]
        })
        return n
    })

    // stable callbacks for the memoized rows: they call the functions of the latest render
    const handlers = useRef({})
    handlers.current = {
        commitCell: (lang, key, text) => commitValues([{lang, key, value: toStored(text)}]),
        translateRow: async (key, override) => {
            setKeysBusy([key], true)
            try {
                commitValues(await translateKey(key, override))
            } finally {
                setKeysBusy([key], false)
            }
        },
        askDelete: (key) => setDeleteKey(key)
    }
    const onCommit = useRef((...args) => handlers.current.commitCell(...args)).current
    const onTranslate = useRef((...args) => handlers.current.translateRow(...args)).current
    const onDelete = useRef((...args) => handlers.current.askDelete(...args)).current

    const missingKeys = useMemo(() => keys.filter(key => LANGUAGES.some(lang => isMissing(tr, lang, key))), [keys, tr])

    if (!json) {
        return <StyledRoot><div className="tr-hint">{_t('CmsTranslations.invalidJson', {error: error || ''})}</div></StyledRoot>
    }

    // all missing: translated row by row, written in batches (not one save and re-render per text)
    const translateAllMissing = async () => {
        const todo = missingKeys.filter(key => !isMissing(trRef.current, DEFAULT_LANGUAGE, key))
        const BATCH = 10
        for (let i = 0; i < todo.length; i += BATCH) {
            const part = todo.slice(i, i + BATCH)
            setKeysBusy(part, true)
            try {
                const changes = []
                for (const key of part) {
                    changes.push(...await translateKey(key, false))
                }
                commitValues(changes)
            } finally {
                setKeysBusy(part, false)
            }
        }
    }

    const addKey = () => {
        const key = newKey.trim()
        if (!key || keys.indexOf(key) >= 0) {
            return
        }
        commitValues([{lang: DEFAULT_LANGUAGE, key, value: ''}], true)
        setNewKey('')
    }

    const removeKey = (key) => {
        commit(t => {
            Object.keys(t).forEach(lang => {
                if (t[lang] && t[lang].constructor === Object) {
                    delete t[lang][key]
                }
            })
        }, true)
    }

    const needle = search.trim().toLowerCase()
    const missingSet = new Set(missingKeys)
    const visibleKeys = keys.filter(key => {
        if (onlyMissing && !missingSet.has(key)) {
            return false
        }
        if (!needle) {
            return true
        }
        return key.toLowerCase().includes(needle) ||
            LANGUAGES.some(lang => toDisplay(tr[lang] && tr[lang][key]).toLowerCase().includes(needle))
    })
    const shownKeys = visibleKeys.length > limit ? visibleKeys.slice(0, limit) : visibleKeys

    const missingPerLang = {}
    LANGUAGES.forEach(lang => {
        missingPerLang[lang] = keys.filter(key => isMissing(tr, lang, key)).length
    })

    return <StyledRoot>
        {deleteKey !== null && <SimpleDialog open={true} maxWidth="xs" fullWidth={true}
                                             title={_t('CmsTranslations.delete')}
                                             actions={[{key: 'cancel', label: _t('core.cancel'), type: 'secondary'},
                                                 {key: 'delete', label: _t('core.delete'), type: 'primary'}]}
                                             onClose={e => {
                                                 if (e && e.key === 'delete') {
                                                     removeKey(deleteKey)
                                                 }
                                                 setDeleteKey(null)
                                             }}>
            {_t('CmsTranslations.confirmDelete', {key: deleteKey})}
        </SimpleDialog>}
        <div className="tr-toolbar">
            <TextField size="small" value={search} placeholder={_t('CmsTranslations.search')}
                       onChange={e => {
                           setSearch(e.target.value)
                           setLimit(PAGE_SIZE)
                       }} sx={{flex: '0 1 320px'}}/>
            <SimpleSwitch label={_t('CmsTranslations.onlyMissing', {count: missingKeys.length})}
                          checked={onlyMissing} onChange={() => {
                setOnlyMissing(!onlyMissing)
                setLimit(PAGE_SIZE)
            }}/>
            {missingKeys.length > 0 && LANGUAGES.length > 1 &&
            <Button size="small" variant="outlined" startIcon={<TranslateIcon/>} disabled={Object.keys(busy).length > 0}
                    onClick={translateAllMissing}>{_t('CmsTranslations.translateMissing')}</Button>}
        </div>
        {segment && segment.forceLanguage &&
        <div className="tr-hint">{_t('CmsTranslations.forceLanguage', {lang: segment.forceLanguage})}</div>}
        {keys.length === 0 ? <div className="tr-hint">{_t('CmsTranslations.empty')}</div> :
            <div className="tr-scroll">
                <table>
                    <thead>
                    <tr>
                        <th>{_t('CmsTranslations.key')}</th>
                        {LANGUAGES.map(lang => <th key={lang}>{lang}{missingPerLang[lang] > 0 &&
                        <span className="tr-count">({missingPerLang[lang]})</span>}</th>)}
                        <th className="tr-actions"/>
                    </tr>
                    </thead>
                    <tbody>
                    {shownKeys.map(key => <Row key={key} trKey={key}
                                               values={LANGUAGES.map(lang => tr[lang] ? tr[lang][key] : undefined)}
                                               busy={!!busy[key]}
                                               canTranslate={!isMissing(tr, DEFAULT_LANGUAGE, key)}
                                               onCommit={onCommit} onTranslate={onTranslate} onDelete={onDelete}/>)}
                    </tbody>
                </table>
                {visibleKeys.length > shownKeys.length &&
                <div style={{padding: 8, textAlign: 'center'}}>
                    <Button size="small" onClick={() => setLimit(limit + PAGE_SIZE)}>
                        {_t('CmsTranslations.showMore', {count: visibleKeys.length - shownKeys.length})}
                    </Button>
                </div>}
            </div>}
        <div className="tr-toolbar" style={{marginTop: 8}}>
            <TextField size="small" value={newKey} placeholder={_t('CmsTranslations.newKey')}
                       onChange={e => setNewKey(e.target.value)}
                       onKeyDown={e => {
                           if (e.key === 'Enter') {
                               addKey()
                           }
                       }} sx={{flex: '0 1 320px'}}/>
            <Button size="small" startIcon={<AddIcon/>} disabled={!newKey.trim() || keys.indexOf(newKey.trim()) >= 0}
                    onClick={addKey}>{_t('CmsTranslations.add')}</Button>
        </div>
    </StyledRoot>
}
