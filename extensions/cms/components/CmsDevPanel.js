import React from 'react'
import styled from '@emotion/styled'
import Dialog from '@mui/material/Dialog'
import Tooltip from '@mui/material/Tooltip'
import OpenInFullIcon from '@mui/icons-material/OpenInFull'
import CloseFullscreenIcon from '@mui/icons-material/CloseFullscreen'
import SearchIcon from '@mui/icons-material/Search'
import {getIconByKey} from '../../../client/components/ui/impl/material/icon'
import {_t} from '../../../util/i18n.mjs'
import {seperateFiles} from '../../../client/components/codemirror6/fileSeperation'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '')
export const DEV_PANEL_MOD_LABEL = isMac ? '⌥' : 'Alt+'
const SEARCH_LABEL = isMac ? '⇧⌘F' : 'Ctrl+Shift+F'
const MAX_SEARCH_RESULTS = 300

// width of the soft edge that shows that there are more tabs
const TAB_FADE = 24

// estimated width of the tab bar with all labels (12px monospace, padding and icon of a tab, actions on the right)
const getFullTabsWidth = (files) => files.reduce((sum, file) => sum + file.label.length * 7.3 + 47, 70)

const isEmptyFile = (file) => {
    const value = file.getText && file.getText()
    if (!value) {
        return true
    }
    if (typeof value !== 'string') {
        return typeof value === 'object' && Object.keys(value).length === 0
    }
    // long texts are not checked (this runs on every render)
    return value.length < 20 && /^(\{\s*}|\[\s*]|null)?$/.test(value.trim())
}

const StyledRoot = styled('div')(({theme}) => ({
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 auto',
    minHeight: 0,
    borderTop: '1px solid ' + theme.palette.divider
}))

const StyledTabBar = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'stretch',
    flex: '0 0 auto',
    containerType: 'inline-size',
    background: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)',
    borderBottom: '1px solid ' + theme.palette.divider
}))

// too narrow for all labels: only the selected tab keeps its label, the others show their icon
// data-fade-start / data-fade-end are set in updateTabFade
const StyledTabs = styled('div')(({fullWidth}) => ({
    display: 'flex',
    flex: '1 1 auto',
    minWidth: 0,
    overflowX: 'auto',
    scrollbarWidth: 'thin',
    '--fade-start': '0px',
    '--fade-end': '0px',
    '&[data-fade-start]': {'--fade-start': TAB_FADE + 'px'},
    '&[data-fade-end]': {'--fade-end': TAB_FADE + 'px'},
    '&[data-fade-start], &[data-fade-end]': {
        maskImage: 'linear-gradient(to right, transparent, #000 var(--fade-start), #000 calc(100% - var(--fade-end)), transparent)'
    },
    [`@container (max-width: ${Math.ceil(fullWidth)}px)`]: {
        '[aria-selected="false"] > span': {display: 'none'}
    }
}))

const StyledTab = styled('button')(({theme, active, empty}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    flex: '0 0 auto',
    padding: '7px 12px 6px',
    border: 'none',
    borderRight: '1px solid ' + theme.palette.divider,
    borderBottom: '2px solid ' + (active ? theme.palette.primary.main : 'transparent'),
    background: active ? theme.palette.background.paper : 'transparent',
    color: active ? theme.palette.text.primary : theme.palette.text.secondary,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: '12px',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    '&:hover': {
        color: theme.palette.text.primary
    },
    '&:focus-visible': {
        outline: '2px solid ' + theme.palette.primary.main,
        outlineOffset: '-2px'
    },
    svg: {
        fontSize: '16px',
        opacity: active ? 1 : 0.7
    },
    // file without content
    '& > svg, & > span': empty && !active ? {opacity: 0.4} : {}
}))

const StyledActions = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    flex: '0 0 auto',
    borderLeft: '1px solid ' + theme.palette.divider
}))

const StyledAction = styled('button')(({theme, active}) => ({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '34px',
    height: '100%',
    border: 'none',
    background: active ? theme.palette.action.selected : 'transparent',
    color: theme.palette.text.secondary,
    cursor: 'pointer',
    '&:hover': {
        color: theme.palette.text.primary,
        background: theme.palette.action.hover
    },
    svg: {
        fontSize: '17px'
    }
}))

// the resize handle of the drawer (ResizeHandle, 6px) lies on the right edge: the scrollbars of the editors
// stay left of it (padding in the background color of the editor, so there is no visible gap)
const StyledContent = styled('div')(({theme}) => ({
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'auto',
    position: 'relative',
    paddingRight: '6px',
    background: theme.palette.mode === 'dark' ? theme.palette.background.paper : '#ffffff'
}))

const StyledQuickInput = styled('input')(({theme}) => ({
    width: '100%',
    boxSizing: 'border-box',
    padding: '12px 14px',
    border: 'none',
    borderBottom: '1px solid ' + theme.palette.divider,
    outline: 'none',
    background: 'transparent',
    color: theme.palette.text.primary,
    fontSize: '15px'
}))

const StyledQuickItem = styled('div')(({theme, active}) => ({
    display: 'flex',
    alignItems: 'baseline',
    gap: '10px',
    padding: '3px 14px 3px 22px',
    cursor: 'pointer',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: '12px',
    background: active ? theme.palette.action.selected : 'transparent'
}))

const StyledSearchGroup = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 14px 3px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: '12px',
    fontWeight: 600,
    color: theme.palette.text.primary,
    svg: {
        fontSize: '16px',
        opacity: 0.8
    }
}))

const StyledLineNr = styled('span')(({theme}) => ({
    flex: '0 0 auto',
    minWidth: '28px',
    textAlign: 'right',
    color: theme.palette.text.secondary
}))

const StyledSnippet = styled('span')({
    whiteSpace: 'pre',
    overflow: 'hidden',
    textOverflow: 'ellipsis'
})

const StyledMark = styled('mark')(({theme}) => ({
    background: theme.palette.mode === 'dark' ? 'rgba(255, 200, 0, 0.35)' : 'rgba(255, 200, 0, 0.55)',
    color: 'inherit',
    borderRadius: '2px'
}))

const StyledSearchInfo = styled('div')(({theme}) => ({
    padding: '10px 14px',
    fontSize: '13px',
    color: theme.palette.text.secondary
}))

// overflow hidden: the resize handle below the code editor (bottom: -5px) would make the content
// a few pixels too high and add a second scrollbar next to the one of the editor
// (clip, not hidden: a hidden overflow can still be scrolled by focus / scrollIntoView, which pushed the file split
// tabs out of view)
const PANE_STYLE = {overflow: 'hidden', overflowY: 'clip', overflowX: 'clip'}
const PANE_STYLE_HIDDEN = {display: 'none'}

// smallest height of the editor when it is fitted into the panel
const MIN_EDITOR_HEIGHT = 200

/**
 * Development tab of the page editor laid out like an IDE: one tab per file of the page
 * (same names as in dbscripts/cmspages/<slug>/), only the selected file is visible and its code editor
 * takes the whole height of the sidebar.
 *
 * Files that were opened once stay mounted (hidden): the editors keep their own value and save with a delay,
 * unmounting them while a change is pending could show an old value on the next open.
 */
class CmsDevPanel extends React.Component {

    constructor(props) {
        super(props)
        this.contentRef = React.createRef()
        this.tabsRef = React.createRef()
        this.searchInputRef = React.createRef()
        this.state = {
            mounted: {[this.getActiveKey(props)]: true},
            searchQuery: '',
            searchIndex: 0
        }
    }

    static getDerivedStateFromProps(props, state) {
        const files = props.files
        let active = props.activeFile
        if (!files.some(f => f.key === active)) {
            active = files[0] && files[0].key
        }
        if (active && !state.mounted[active]) {
            return {mounted: Object.assign({}, state.mounted, {[active]: true})}
        }
        return null
    }

    getActiveKey(props = this.props) {
        const {files, activeFile} = props
        return files.some(f => f.key === activeFile) ? activeFile : (files[0] && files[0].key)
    }

    componentDidMount() {
        if (typeof ResizeObserver !== 'undefined' && this.contentRef.current) {
            this._resizeObserver = new ResizeObserver(entries => {
                if (entries.some(entry => entry.target === this.tabsRef.current)) {
                    this.showActiveTab()
                }
                this.scheduleFit()
            })
            this._resizeObserver.observe(this.tabsRef.current)
            this._resizeObserver.observe(this.contentRef.current)
            Array.prototype.forEach.call(this.contentRef.current.children, el => this._resizeObserver.observe(el))
        }
        // the code editor is loaded asynchronously: fit it as soon as it is in the dom
        if (typeof MutationObserver !== 'undefined' && this.contentRef.current) {
            this._mutationObserver = new MutationObserver(mutations => {
                // typing changes the dom inside the editor all the time: that never changes the layout
                for (let i = 0; i < mutations.length; i++) {
                    const target = mutations[i].target
                    if (!(target.closest && target.closest('.cm-editor'))) {
                        this.scheduleFit()
                        return
                    }
                }
            })
            this._mutationObserver.observe(this.contentRef.current, {childList: true, subtree: true})
        }
        window.addEventListener('resize', this.scheduleFit)
        this.scheduleFit()
    }

    componentDidUpdate(prevProps) {
        if (this._resizeObserver && this.contentRef.current) {
            Array.prototype.forEach.call(this.contentRef.current.children, el => this._resizeObserver.observe(el))
        }
        if (this.getActiveKey(prevProps) !== this.getActiveKey()) {
            this.showActiveTab()
            this.scheduleFit()
            // also when the file was changed with a shortcut
            this.focusEditor()
        }
    }

    componentWillUnmount() {
        if (this._resizeObserver) {
            this._resizeObserver.disconnect()
        }
        if (this._mutationObserver) {
            this._mutationObserver.disconnect()
        }
        window.removeEventListener('resize', this.scheduleFit)
        clearTimeout(this._fitTimeout)
        clearTimeout(this._focusTimeout)
        clearTimeout(this._openTimeout)
    }

    // scrolls the selected tab into view (e.g. after Alt+7), only the tab bar and never a parent
    showActiveTab() {
        const tabs = this.tabsRef.current
        const tab = tabs && tabs.querySelector('[aria-selected="true"]')
        if (!tab) {
            return
        }
        const outer = tabs.getBoundingClientRect(), inner = tab.getBoundingClientRect()
        const before = inner.left - outer.left - TAB_FADE, after = inner.right - outer.right + TAB_FADE
        if (before < 0) {
            tabs.scrollLeft += before
        } else if (after > 0) {
            tabs.scrollLeft += Math.min(after, before)
        }
        this.updateTabFade()
    }

    // directly on the element: scrolling must not render the panel
    updateTabFade = () => {
        const tabs = this.tabsRef.current
        if (tabs) {
            tabs.toggleAttribute('data-fade-start', tabs.scrollLeft > 1)
            tabs.toggleAttribute('data-fade-end', tabs.scrollWidth - tabs.clientWidth - tabs.scrollLeft > 1)
        }
    }

    scheduleFit = () => {
        clearTimeout(this._fitTimeout)
        this._fitTimeout = setTimeout(this.fitEditor, 30)
    }

    /*
     * The code editor has a fixed height (30rem by default). Here it gets the free space of the panel:
     * new height = current height + (visible height of the panel - height of its content)
     */
    fitEditor = () => {
        const content = this.contentRef.current
        if (!content) {
            return
        }
        const pane = content.querySelector('[data-dev-file-active="true"]')
        if (!pane) {
            return
        }
        const editors = pane.querySelectorAll('.cm-editor')
        let editor = null
        for (let i = 0; i < editors.length; i++) {
            if (editors[i].offsetParent !== null) {
                editor = editors[i]
                break
            }
        }
        if (!editor) {
            return
        }
        const slack = content.clientHeight - pane.offsetHeight
        if (Math.abs(slack) < 2) {
            return
        }
        const current = editor.getBoundingClientRect().height
        const newHeight = Math.max(MIN_EDITOR_HEIGHT, Math.floor(current + slack))
        if (Math.abs(newHeight - current) >= 2) {
            editor.style.height = newHeight + 'px'
        }
    }

    focusEditor() {
        clearTimeout(this._focusTimeout)
        this._focusTimeout = setTimeout(() => {
            const content = this.contentRef.current
            const el = content && content.querySelector('[data-dev-file-active="true"] .cm-content')
            if (el && el.focus) {
                // no scrolling of the panes (it would hide the file split tabs above the editor)
                el.focus({preventScroll: true})
            }
        }, 60)
    }

    selectFile(key) {
        if (this.props.onSelect) {
            this.props.onSelect(key)
        }
    }

    /*
     * Content search over all files. A file with splits (//!#name) is searched per split, so a hit
     * can open the right split. A hit is identified by its occurrence (nth) within the file / split,
     * that also works when the editor formats the text differently (e.g. the json of the template).
     */
    getSearchResults() {
        const query = this.state.searchQuery
        const results = []
        if (!query || query.length < 2) {
            return results
        }
        const q = query.toLowerCase()
        this.props.files.forEach(file => {
            if (!file.getText || results.length >= MAX_SEARCH_RESULTS) {
                return
            }
            let text = file.getText()
            if (text && typeof text !== 'string') {
                text = JSON.stringify(text, null, 2)
            }
            if (!text) {
                return
            }
            let parts = file.splits ? seperateFiles(text) : []
            if (parts.length === 0) {
                parts = [{filename: null, content: text}]
            }
            parts.forEach((part, splitIndex) => {
                const lines = part.content.split('\n')
                let nth = 0
                for (let lineNr = 0; lineNr < lines.length && results.length < MAX_SEARCH_RESULTS; lineNr++) {
                    const lower = lines[lineNr].toLowerCase()
                    let pos = lower.indexOf(q)
                    while (pos >= 0 && results.length < MAX_SEARCH_RESULTS) {
                        results.push({
                            file, split: part.filename, splitIndex: part.filename !== null ? splitIndex : -1,
                            nth, line: lineNr + 1, pos, text: lines[lineNr]
                        })
                        nth++
                        pos = lower.indexOf(q, pos + q.length)
                    }
                }
            })
        })
        return results
    }

    closeSearch = () => {
        this.setState({searchIndex: 0})
        if (this.props.onQuickOpenClose) {
            this.props.onQuickOpenClose()
        }
    }

    openResult(result) {
        this.closeSearch()
        this.selectFile(result.file.key)
        // wait until the file (and split) is visible, then select the hit in its code editor
        const query = this.state.searchQuery
        let tries = 0
        const step = () => {
            tries++
            const content = this.contentRef.current
            const pane = content && content.querySelector('[data-dev-file-active="true"]')
            const editorDom = pane && pane.querySelector('.cm-editor')
            if (!editorDom) {
                if (tries < 40) {
                    this._openTimeout = setTimeout(step, 50)
                }
                return
            }
            if (result.splitIndex >= 0) {
                // tabs of the file splits (CodeEditor): first child of the editor root
                const root = editorDom.parentElement && editorDom.parentElement.parentElement
                const links = root && root.firstElementChild ? root.firstElementChild.querySelectorAll('a') : []
                const link = links[result.splitIndex]
                if (link && link.textContent === result.split && !this._splitClicked) {
                    this._splitClicked = true
                    link.click()
                    // the editor is created again for the split
                    this._openTimeout = setTimeout(step, 80)
                    return
                }
            }
            this._splitClicked = false
            import(/* webpackChunkName: "codeeditor" */ '@codemirror/view').then(({EditorView}) => {
                const view = EditorView.findFromDOM(editorDom)
                if (!view) {
                    return
                }
                const doc = view.state.doc.toString(), lower = doc.toLowerCase(), q = query.toLowerCase()
                let from = -1, idx = lower.indexOf(q), n = 0
                while (idx >= 0) {
                    if (n === result.nth) {
                        from = idx
                        break
                    }
                    n++
                    idx = lower.indexOf(q, idx + q.length)
                }
                if (from < 0) {
                    from = lower.indexOf(q)
                }
                if (from < 0) {
                    return
                }
                view.dispatch({
                    selection: {anchor: from, head: from + q.length},
                    effects: EditorView.scrollIntoView(from, {y: 'center'})
                })
                view.focus()
            })
        }
        this._splitClicked = false
        clearTimeout(this._openTimeout)
        this._openTimeout = setTimeout(step, 50)
    }

    handleSearchKeyDown = (e) => {
        const results = this.getSearchResults()
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const dir = e.key === 'ArrowDown' ? 1 : -1
            const searchIndex = (this.state.searchIndex + dir + results.length) % Math.max(results.length, 1)
            this.setState({searchIndex}, () => {
                const el = document.querySelector(`[data-dev-search-result="${searchIndex}"]`)
                if (el && el.scrollIntoView) {
                    el.scrollIntoView({block: 'nearest'})
                }
            })
        } else if (e.key === 'Enter') {
            e.preventDefault()
            const result = results[this.state.searchIndex] || results[0]
            if (result) {
                this.openResult(result)
            }
        }
    }

    renderHighlighted(result, query) {
        let text = result.text, pos = result.pos
        // long lines: only the part around the hit
        if (pos > 40) {
            text = '…' + text.substring(pos - 30)
            pos = 31
        }
        return <>
            {text.substring(0, pos)}
            <StyledMark>{text.substring(pos, pos + query.length)}</StyledMark>
            {text.substring(pos + query.length, pos + query.length + 120)}
        </>
    }

    renderSearch() {
        const results = this.getSearchResults()
        const {searchIndex, searchQuery} = this.state
        const focusInput = () => {
            const input = this.searchInputRef.current
            if (input) {
                input.focus()
                input.select()
            }
        }
        let lastGroup = null
        return <Dialog open={true} onClose={this.closeSearch} maxWidth="sm" fullWidth disableAutoFocus
                       disableRestoreFocus
                       TransitionProps={{onEnter: focusInput, onEntered: focusInput}}
                       PaperProps={{style: {alignSelf: 'flex-start', marginTop: '10vh', maxHeight: '75vh'}}}>
            <StyledQuickInput autoFocus ref={this.searchInputRef} value={searchQuery}
                              placeholder={_t('CmsDevPanel.searchPlaceholder')}
                              onKeyDown={this.handleSearchKeyDown}
                              onChange={e => this.setState({searchQuery: e.target.value, searchIndex: 0})}/>
            <div style={{padding: '4px 0', overflow: 'auto'}}>
                {searchQuery.length >= 2 && results.length === 0 &&
                    <StyledSearchInfo>{_t('CmsDevPanel.noResults')}</StyledSearchInfo>}
                {results.map((result, i) => {
                    const group = result.file.key + '/' + (result.split || '')
                    const showGroup = group !== lastGroup
                    lastGroup = group
                    const Icon = showGroup && getIconByKey(result.file.icon)
                    return <React.Fragment key={i}>
                        {showGroup && <StyledSearchGroup>
                            {Icon && <Icon/>}{result.file.label}{result.split ? ' › ' + result.split : ''}
                        </StyledSearchGroup>}
                        <StyledQuickItem active={i === searchIndex} data-dev-search-result={i}
                                         onMouseEnter={() => this.setState({searchIndex: i})}
                                         onClick={() => this.openResult(result)}>
                            <StyledLineNr>{result.line}</StyledLineNr>
                            <StyledSnippet>{this.renderHighlighted(result, searchQuery)}</StyledSnippet>
                        </StyledQuickItem>
                    </React.Fragment>
                })}
                {results.length >= MAX_SEARCH_RESULTS &&
                    <StyledSearchInfo>{_t('CmsDevPanel.moreResults', {max: MAX_SEARCH_RESULTS})}</StyledSearchInfo>}
            </div>
        </Dialog>
    }

    render() {
        const {files, wide, onToggleWide, quickOpen} = this.props
        const {mounted} = this.state
        const active = this.getActiveKey()

        return <StyledRoot data-dev-panel="true">
            <StyledTabBar>
                <StyledTabs role="tablist" ref={this.tabsRef} fullWidth={getFullTabsWidth(files)}
                            onScroll={this.updateTabFade}>
                    {files.map((file, i) => {
                        const Icon = getIconByKey(file.icon)
                        const empty = isEmptyFile(file)
                        // on top: the tooltip must not cover the first lines of the code
                        return <Tooltip key={file.key} placement="top" enterDelay={600}
                                        title={file.label + (empty ? ` – ${_t('CmsDevPanel.empty')}` : '') +
                                            (i < 9 ? ` (${DEV_PANEL_MOD_LABEL}${i + 1})` : '')}>
                            <StyledTab role="tab" type="button" active={file.key === active} empty={empty}
                                       aria-selected={file.key === active}
                                       onClick={() => this.selectFile(file.key)}>
                                {Icon && <Icon/>}<span>{file.label}</span>
                            </StyledTab>
                        </Tooltip>
                    })}
                </StyledTabs>
                <StyledActions>
                    <Tooltip placement="bottom" title={`${_t('CmsDevPanel.search')} (${SEARCH_LABEL})`}>
                        <StyledAction type="button" onClick={this.props.onQuickOpen}><SearchIcon/></StyledAction>
                    </Tooltip>
                    {onToggleWide && <Tooltip placement="bottom"
                                              title={_t(wide ? 'CmsDevPanel.narrow' : 'CmsDevPanel.wide')}>
                        <StyledAction type="button" active={wide} onClick={onToggleWide}>
                            {wide ? <CloseFullscreenIcon/> : <OpenInFullIcon/>}
                        </StyledAction>
                    </Tooltip>}
                </StyledActions>
            </StyledTabBar>
            <StyledContent ref={this.contentRef}>
                {files.map(file => mounted[file.key] &&
                    <div key={file.key} id={file.id} role="tabpanel"
                         data-dev-file-active={file.key === active ? 'true' : 'false'}
                         style={file.key === active ? PANE_STYLE : PANE_STYLE_HIDDEN}>
                        {file.render()}
                    </div>)}
            </StyledContent>
            {quickOpen && this.renderSearch()}
        </StyledRoot>
    }
}

export default CmsDevPanel
