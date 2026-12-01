import React from 'react'
import {styled, alpha} from '@mui/material/styles'
import TextField from '@mui/material/TextField'
import Switch from '@mui/material/Switch'
import FormControlLabel from '@mui/material/FormControlLabel'
import LinearProgress from '@mui/material/LinearProgress'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import UploadFileIcon from '@mui/icons-material/UploadFile'
import PhotoLibraryIcon from '@mui/icons-material/PhotoLibrary'
import LanguageIcon from '@mui/icons-material/Language'
import NotesIcon from '@mui/icons-material/Notes'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined'
import CloseIcon from '@mui/icons-material/Close'
import {SimpleDialog} from 'ui/admin'
import {_t} from '../../../util/i18n.mjs'
import {openTypePickerWindow} from '../../../client/util/picker'

/**
 * "Inhalt hinzufügen" in the element palette of the cms editor: converts a document (Word, PDF, Pages, Excel, HTML,
 * Markdown/Text, pictures) - uploaded or chosen from the media library -, a web page, pasted text or a text written
 * by the AI (Api system/llm) into elements of the template
 * (server: Api system/content2json -> api/util/contentToJson.mjs).
 *
 * props:
 * - hasContent: there is already content (the user chooses: append or replace)
 * - pageTitle: title of the page, context for the AI
 * - onApply(elements, mode)  mode 'append' | 'replace'
 */

const API = '/lunucapi/system/content2json'
const LLM_API = '/lunucapi/system/llm'
const ACCEPT = '.docx,.doc,.pdf,.pages,.numbers,.odt,.ods,.rtf,.xlsx,.xlsm,.xls,.csv,.html,.htm,.md,.txt,image/*'

const SOURCES = [
    {key: 'file', icon: UploadFileIcon},
    {key: 'media', icon: PhotoLibraryIcon},
    {key: 'url', icon: LanguageIcon},
    {key: 'text', icon: NotesIcon},
    {key: 'ai', icon: AutoAwesomeIcon}
]

// same look as the template picker / the search field of the element palette
const StyledButton = styled('button')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    width: '100%',
    boxSizing: 'border-box',
    margin: '0 0 8px 0',
    padding: '6px 8px',
    borderRadius: '8px',
    border: `1px dashed ${theme.palette.divider}`,
    background: 'transparent',
    color: theme.palette.text.secondary,
    font: 'inherit',
    fontSize: '0.8rem',
    textAlign: 'left',
    cursor: 'pointer',
    transition: 'border-color .15s, color .15s, background-color .15s',
    '&:hover, &:focus-visible': {
        borderColor: theme.palette.primary.main,
        color: theme.palette.text.primary,
        backgroundColor: theme.palette.action.hover,
        outline: 'none'
    },
    '& .label': {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& svg': {fontSize: 18, flexShrink: 0, color: theme.palette.primary.main}
}))

// the sources as cards: icon, name, one line description
const StyledSources = styled('div')(({theme}) => ({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(118px, 1fr))',
    gap: 8,
    marginBottom: 16
}))
const StyledSource = styled('button', {shouldForwardProp: p => p !== 'selected'})(({theme, selected}) => ({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 4,
    padding: '10px 12px',
    borderRadius: 10,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    color: theme.palette.text.primary,
    border: `1px solid ${selected ? theme.palette.primary.main : theme.palette.divider}`,
    background: selected ? alpha(theme.palette.primary.main, 0.08) : 'transparent',
    boxShadow: selected ? `0 0 0 3px ${alpha(theme.palette.primary.main, 0.15)}` : 'none',
    transition: 'border-color .15s, background-color .15s, box-shadow .15s',
    '&:hover, &:focus-visible': {borderColor: theme.palette.primary.main, outline: 'none'},
    '& .src-icon': {
        width: 30, height: 30, borderRadius: 8, display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: theme.palette.primary.main, background: alpha(theme.palette.primary.main, 0.1)
    },
    '& .src-icon svg': {fontSize: 18},
    '& .src-name': {fontWeight: 600, fontSize: '0.85rem'},
    '& .src-desc': {fontSize: '0.72rem', color: theme.palette.text.secondary, lineHeight: 1.3}
}))

const StyledDrop = styled('label', {shouldForwardProp: p => p !== 'active'})(({theme, active}) => ({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    boxSizing: 'border-box',
    padding: '28px 16px',
    border: `2px dashed ${active ? theme.palette.primary.main : theme.palette.divider}`,
    borderRadius: 12,
    textAlign: 'center',
    cursor: 'pointer',
    font: 'inherit',
    color: theme.palette.text.secondary,
    fontSize: '0.9rem',
    background: active ? alpha(theme.palette.primary.main, 0.06) : 'transparent',
    transition: 'border-color .15s, background-color .15s',
    '&:hover': {borderColor: theme.palette.primary.main},
    '& input': {display: 'none'},
    '& .drop-icon': {fontSize: 36, color: theme.palette.primary.main, opacity: 0.8},
    '& strong': {color: theme.palette.text.primary},
    '& .drop-formats': {fontSize: '0.72rem', maxWidth: 420}
}))

const StyledFileList = styled('ul')(({theme}) => ({
    listStyle: 'none',
    padding: 0,
    margin: '10px 0 0',
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    '& li': {
        display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.85rem', padding: '4px 4px 4px 10px',
        borderRadius: 8, border: `1px solid ${theme.palette.divider}`
    },
    '& li svg.file': {fontSize: 18, color: theme.palette.text.secondary},
    '& .name': {flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& .size': {fontSize: '0.72rem', color: theme.palette.text.secondary}
}))

const StyledOptions = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px 16px',
    marginTop: 16,
    paddingTop: 12,
    borderTop: `1px solid ${theme.palette.divider}`
}))

const formatSize = (bytes) => bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'

const upload = (files, onProgress) => new Promise((resolve, reject) => {
    const form = new FormData()
    files.forEach(f => form.append('file', f))
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/graphql/upload')
    xhr.withCredentials = true
    xhr.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total)
    xhr.onload = () => {
        let json = {}
        try {
            json = JSON.parse(xhr.responseText)
        } catch (e) {
        }
        if (json.status !== 'success' || !json.fileIds || !json.fileIds.length) {
            reject(new Error(json.message || ('HTTP ' + xhr.status)))
        } else {
            resolve(json.fileIds.map(String))
        }
    }
    xhr.onerror = () => reject(new Error(_t('CmsContentImport.connectionError')))
    xhr.send(form)
})

const convert = async (body) => {
    const res = await fetch(API, {
        method: 'POST', credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body)
    })
    let json
    try {
        json = await res.json()
    } catch (e) {
        throw new Error('HTTP ' + res.status)
    }
    if (json.error || json.status === 'error') throw new Error(json.error || json.message)
    return json
}

// the answer of the AI: without reasoning (<think>, also an unfinished one while it streams), status tags of the
// endpoint (<ping/>, <model_hint/> ...) and code fences around it
const cleanAiText = (text) => text
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/<\/?[a-z_]+(\s[^>]*)?\/?>/gi, (tag) => /^<\/?(br|b|strong|em|i|u|p|ul|ol|li|h[1-6]|a)\b/i.test(tag) ? tag : '')
    .replace(/^\s*```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/, '')
    .replace(/^\s+/, '')

export default function CmsContentImport({hasContent, onApply, pageTitle}) {
    const [open, setOpen] = React.useState(false)
    const [tab, setTab] = React.useState('file')
    const [files, setFiles] = React.useState([])
    // chosen from the media library (type picker window): [{_id, name}]
    const [medias, setMedias] = React.useState([])
    const [url, setUrl] = React.useState('')
    const [text, setText] = React.useState('')
    const [prompt, setPrompt] = React.useState('')
    // text written by the AI (editable before it is inserted)
    const [aiText, setAiText] = React.useState('')
    const [aiRunning, setAiRunning] = React.useState(false)
    const aiAbort = React.useRef(null)
    const [mode, setMode] = React.useState('append')
    // per source: from the media library no new media by default (the files are there already)
    const [importImagesBySource, setImportImagesBySource] = React.useState({file: true, media: false, url: true})
    const importImages = !!importImagesBySource[tab]
    const setImportImages = (value) => setImportImagesBySource(current => ({...current, [tab]: value}))
    const [busy, setBusy] = React.useState(false)
    const [progress, setProgress] = React.useState(null)
    const [message, setMessage] = React.useState(null)
    const [dragOver, setDragOver] = React.useState(false)

    const reset = () => {
        setFiles([])
        setMedias([])
        setUrl('')
        setText('')
        setPrompt('')
        setAiText('')
        setMessage(null)
        setProgress(null)
    }

    const close = () => {
        if (aiAbort.current) aiAbort.current.abort()
        setOpen(false)
        reset()
    }

    // the AI writes the text (streamed, shown while it is written), it is converted like pasted text
    const generate = async () => {
        if (!prompt.trim()) return
        setMessage(null)
        setAiText('')
        setAiRunning(true)
        const controller = new AbortController()
        aiAbort.current = controller
        const lang = _app_.lang
        const contextInstructions = `You write content for a web page${pageTitle ? ' with the title "' + pageTitle + '"' : ''}. ` +
            `Write in the language "${lang}". Answer only with the content as Markdown: headings with ##, short paragraphs, ` +
            `lists with -, **bold** where useful. No code fences, no introduction, no explanation, no questions.`
        try {
            // default model of the endpoint (LLMGlobalData.DEFAULT_MODEL), no reasoning (faster, the text is short),
            // no status tags in the stream
            const res = await fetch(`${LLM_API}?stream=true&thinking=false&uiTags=false&contextInstructions=${encodeURIComponent(contextInstructions)}&content=${encodeURIComponent(prompt.trim())}`,
                {credentials: 'include', signal: controller.signal})
            if (!res.ok || !res.body) throw new Error('HTTP ' + res.status)
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let answer = ''
            while (true) {
                const chunk = await reader.read()
                if (chunk.done) break
                answer += decoder.decode(chunk.value, {stream: true})
                setAiText(cleanAiText(answer))
            }
            if (!answer.trim()) throw new Error(_t('CmsContentImport.aiEmpty'))
        } catch (e) {
            if (e.name !== 'AbortError') setMessage({type: 'error', text: _t('CmsContentImport.aiError', {message: e.message})})
        } finally {
            aiAbort.current = null
            setAiRunning(false)
        }
    }

    const run = async () => {
        setBusy(true)
        setMessage(null)
        try {
            let results = []
            if (tab === 'file') {
                if (!files.length) throw new Error(_t('CmsContentImport.noFile'))
                setProgress(0)
                const ids = await upload(files, p => setProgress(p))
                setProgress(null)
                // one after the other, in the order of the chosen files
                // uploaded only for the import: removed after the conversion
                for (const mediaId of ids) {
                    results.push(await convert({mediaId, importImages, removeSource: true}))
                }
            } else if (tab === 'media') {
                if (!medias.length) throw new Error(_t('CmsContentImport.noMedia'))
                // already in the media library: no upload, one after the other in the chosen order
                // the media stays (a picture is used directly, no copy)
                for (const media of medias) {
                    results.push(await convert({mediaId: media._id, importImages, keepSource: true}))
                }
            } else if (tab === 'url') {
                if (!/^https?:\/\//i.test(url.trim())) throw new Error(_t('CmsContentImport.invalidUrl'))
                results.push(await convert({url: url.trim(), importImages}))
            } else {
                const source = tab === 'ai' ? aiText : text
                if (!source.trim()) throw new Error(_t(tab === 'ai' ? 'CmsContentImport.aiNoText' : 'CmsContentImport.noText'))
                // pasted html (e.g. from a web page) or plain text / markdown
                results.push(await convert(/<[a-z][\s\S]*>/i.test(source) ? {html: source, importImages} : {text: source}))
            }
            const elements = results.reduce((all, r) => all.concat(r.elements || []), [])
            const warnings = results.reduce((all, r) => all.concat(r.warnings || []), [])
            if (!elements.length) throw new Error(_t('CmsContentImport.empty'))
            onApply(elements, hasContent ? mode : 'replace')
            if (warnings.length) {
                setMessage({type: 'warning', text: warnings.join('\n')})
            } else {
                close()
            }
        } catch (e) {
            setMessage({type: 'error', text: e.message})
        } finally {
            setBusy(false)
            setProgress(null)
        }
    }

    const addFiles = list => {
        const added = Array.from(list || [])
        // added to the chosen ones, each file only once
        setFiles(current => current.concat(added.filter(f => !current.some(c => c.name === f.name && c.size === f.size))))
    }

    const canRun = !busy && !aiRunning && (
        tab === 'file' ? files.length > 0 :
            tab === 'media' ? medias.length > 0 :
                tab === 'url' ? !!url.trim() :
                    tab === 'text' ? !!text.trim() : !!aiText.trim())

    const examples = [_t('CmsContentImport.aiExample1'), _t('CmsContentImport.aiExample2'), _t('CmsContentImport.aiExample3')]

    return <>
        <StyledButton type="button" onClick={() => setOpen(true)}>
            <UploadFileIcon/>
            <span className="label">{_t('CmsContentImport.button')}</span>
        </StyledButton>

        {open && <SimpleDialog open={open}
                               fullWidth
                               maxWidth="md"
                               title={_t('CmsContentImport.title')}
                               onClose={(action) => {
                                   if (action && action.key === 'import') {
                                       run()
                                       return
                                   }
                                   if (!busy) close()
                               }}
                               actions={[
                                   {key: 'cancel', label: _t('core.cancel'), disabled: busy},
                                   {
                                       key: 'import', type: 'primary', variant: 'contained', disabled: !canRun,
                                       label: _t(tab === 'ai' || tab === 'text' ? 'CmsContentImport.insert' : 'CmsContentImport.import')
                                   }
                               ]}>

            {/* 1. where the content comes from */}
            <StyledSources role="tablist">
                {SOURCES.map(({key, icon: Icon}) => <StyledSource key={key} type="button" role="tab"
                                                                  aria-selected={tab === key}
                                                                  selected={tab === key}
                                                                  disabled={busy}
                                                                  onClick={() => {
                                                                      setTab(key)
                                                                      setMessage(null)
                                                                  }}>
                    <span className="src-icon"><Icon/></span>
                    <span className="src-name">{_t('CmsContentImport.source.' + key)}</span>
                    <span className="src-desc">{_t('CmsContentImport.source.' + key + 'Desc')}</span>
                </StyledSource>)}
            </StyledSources>

            {/* 2. the source */}
            {tab === 'file' && <>
                <StyledDrop active={dragOver ? 1 : 0}
                            onDragOver={e => {
                                e.preventDefault()
                                setDragOver(true)
                            }}
                            onDragLeave={() => setDragOver(false)}
                            onDrop={e => {
                                e.preventDefault()
                                setDragOver(false)
                                addFiles(e.dataTransfer.files)
                            }}>
                    <input type="file" multiple accept={ACCEPT} onChange={e => {
                        addFiles(e.target.files)
                        e.target.value = ''
                    }}/>
                    <UploadFileIcon className="drop-icon"/>
                    <strong>{_t('CmsContentImport.drop')}</strong>
                    <span className="drop-formats">{_t('CmsContentImport.formats')}</span>
                </StyledDrop>
                {files.length > 0 && <StyledFileList>
                    {files.map((f, i) => <li key={f.name + i}>
                        <InsertDriveFileOutlinedIcon className="file"/>
                        <span className="name">{f.name}</span>
                        <span className="size">{formatSize(f.size)}</span>
                        <IconButton size="small" aria-label={_t('CmsContentImport.removeMedia')} disabled={busy}
                                    onClick={() => setFiles(current => current.filter((c, j) => j !== i))}><CloseIcon fontSize="small"/></IconButton>
                    </li>)}
                </StyledFileList>}
            </>}

            {tab === 'media' && <>
                <StyledDrop as="button" type="button" onClick={() => {
                    openTypePickerWindow({
                        type: 'Media',
                        multi: true,
                        label: _t('CmsContentImport.pickMedia'),
                        onSelect: rawValue => {
                            const picked = (Array.isArray(rawValue) ? rawValue : [rawValue])
                                .filter(m => m && m._id).map(m => ({_id: String(m._id), name: m.name || String(m._id)}))
                            // added to the chosen ones, each media only once
                            setMedias(current => current.concat(picked.filter(m => !current.some(c => c._id === m._id))))
                        }
                    })
                }}>
                    <PhotoLibraryIcon className="drop-icon"/>
                    <strong>{_t('CmsContentImport.pickMedia')}</strong>
                    <span className="drop-formats">{_t('CmsContentImport.formats')}</span>
                </StyledDrop>
                {medias.length > 0 && <StyledFileList>
                    {medias.map(m => <li key={m._id}>
                        <InsertDriveFileOutlinedIcon className="file"/>
                        <span className="name">{m.name}</span>
                        <IconButton size="small" aria-label={_t('CmsContentImport.removeMedia')} disabled={busy}
                                    onClick={() => setMedias(current => current.filter(c => c._id !== m._id))}><CloseIcon fontSize="small"/></IconButton>
                    </li>)}
                </StyledFileList>}
            </>}

            {tab === 'url' && <TextField fullWidth
                                         autoFocus
                                         label={_t('CmsContentImport.url')}
                                         placeholder="https://"
                                         value={url}
                                         onChange={e => setUrl(e.target.value)}
                                         onKeyDown={e => e.key === 'Enter' && canRun && run()}
                                         helperText={_t('CmsContentImport.urlHelp')}/>}

            {tab === 'text' && <TextField fullWidth
                                          autoFocus
                                          multiline
                                          minRows={8}
                                          maxRows={18}
                                          label={_t('CmsContentImport.text')}
                                          value={text}
                                          onChange={e => setText(e.target.value)}
                                          helperText={_t('CmsContentImport.textHelp')}/>}

            {tab === 'ai' && <>
                <TextField fullWidth
                           autoFocus
                           multiline
                           minRows={2}
                           maxRows={6}
                           label={_t('CmsContentImport.aiPrompt')}
                           placeholder={_t('CmsContentImport.aiPlaceholder')}
                           value={prompt}
                           disabled={aiRunning}
                           onChange={e => setPrompt(e.target.value)}
                           onKeyDown={e => {
                               if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) generate()
                           }}/>
                <div style={{display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 8}}>
                    {!prompt && examples.map(example => <Button key={example} size="small" variant="outlined"
                                                                sx={{textTransform: 'none', borderRadius: 4, py: 0.25}}
                                                                onClick={() => setPrompt(example)}>{example}</Button>)}
                    <span style={{flex: 1}}/>
                    {aiRunning ?
                        <Button size="small" onClick={() => aiAbort.current && aiAbort.current.abort()}>{_t('CmsContentImport.aiStop')}</Button> :
                        <Button size="small" variant="contained" startIcon={<AutoAwesomeIcon/>} disabled={!prompt.trim() || busy}
                                onClick={generate}>{_t(aiText ? 'CmsContentImport.aiRegenerate' : 'CmsContentImport.aiGenerate')}</Button>}
                </div>
                {aiRunning && !aiText && <LinearProgress sx={{mt: 2}}/>}
                {(aiText || aiRunning) && <TextField fullWidth
                                                     multiline
                                                     minRows={6}
                                                     maxRows={16}
                                                     sx={{mt: 2}}
                                                     label={_t('CmsContentImport.aiResult')}
                                                     value={aiText}
                                                     disabled={aiRunning}
                                                     onChange={e => setAiText(e.target.value)}
                                                     helperText={aiRunning ? _t('CmsContentImport.aiWriting') : _t('CmsContentImport.aiResultHelp')}/>}
            </>}

            {/* 3. options */}
            {(hasContent || tab === 'file' || tab === 'media' || tab === 'url') && <StyledOptions>
                {hasContent && <ToggleButtonGroup size="small" exclusive value={mode} disabled={busy}
                                                  onChange={(e, v) => v && setMode(v)}>
                    <ToggleButton value="append" sx={{textTransform: 'none', px: 1.5}}>{_t('CmsContentImport.append')}</ToggleButton>
                    <ToggleButton value="replace" sx={{textTransform: 'none', px: 1.5}}>{_t('CmsContentImport.replace')}</ToggleButton>
                </ToggleButtonGroup>}
                {(tab === 'file' || tab === 'media' || tab === 'url') &&
                    <FormControlLabel sx={{m: 0}}
                                      control={<Switch size="small" checked={importImages} disabled={busy}
                                                       onChange={e => setImportImages(e.target.checked)}/>}
                                      label={<span style={{fontSize: '0.875rem'}}>{_t(tab === 'media' ? 'CmsContentImport.importImagesMedia' : 'CmsContentImport.importImages')}</span>}/>}
            </StyledOptions>}

            {busy && <div style={{marginTop: 16}}>
                <LinearProgress variant={progress !== null ? 'determinate' : 'indeterminate'}
                                value={progress !== null ? progress * 100 : undefined}/>
                <div style={{fontSize: '0.8rem', marginTop: 6, opacity: 0.8}}>
                    {progress !== null ? _t('CmsContentImport.uploading') : _t('CmsContentImport.converting')}
                </div>
            </div>}
            {message && <Alert severity={message.type === 'error' ? 'error' : 'warning'} sx={{mt: 2, whiteSpace: 'pre-wrap'}}>
                {message.type === 'warning' ? _t('CmsContentImport.doneWithWarnings') + '\n' : ''}{message.text}
            </Alert>}
        </SimpleDialog>}
    </>
}

/**
 * adds the elements to a template (json string): into the children of the root container
 * (e.g. [{"t":"#div","c":[...]}] or the default template {"p":{"id":"page"},"c":[]}), or replaces its children
 */
export const addElementsToTemplate = (template, elements, mode = 'append') => {
    let json = null
    try {
        json = template && template.trim() ? JSON.parse(template) : null
    } catch (e) {
        json = null
    }
    const root = Array.isArray(json) ? (json.length === 1 && json[0] && typeof json[0] === 'object' && !json[0].$for ? json[0] : null) : json
    if (!json || (Array.isArray(json) && !root)) {
        if (Array.isArray(json) && mode === 'append') {
            return JSON.stringify(json.concat(elements), null, 2)
        }
        return JSON.stringify([{t: '#div', c: elements}], null, 2)
    }
    let children = root.c
    if (children === undefined || children === null || children === '') children = []
    else if (!Array.isArray(children)) children = [children]
    root.c = mode === 'replace' ? elements : children.concat(elements)
    return JSON.stringify(json, null, 2)
}
