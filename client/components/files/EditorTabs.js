import React, {memo, useEffect, useRef, useState} from 'react'
import CloseIcon from '@mui/icons-material/Close'
import ClearAllIcon from '@mui/icons-material/ClearAll'
import {tr, tabKey, splitPath, shortcut, HISTORY_PATH} from './util'
import {StyledTabBar} from './styles'

/*
 * Tab bar of the open files. Middle click closes a tab. A dot instead of the close button means
 * unsaved changes (status from the statusStore, see createStatusStore in ./util).
 */
// gitMark(tab): letter of gitCode -> color of the name (modified, new, ...)
// onMenu(tab, position): context menu of a tab, onCloseAll: button at the end of the bar
const EditorTabs = ({tabs, activeKey, spaces, statusStore, gitMark, onSelect, onClose, onMenu, onCloseAll}) => {
    const [, setVersion] = useState(0)
    const barRef = useRef(null)

    useEffect(() => statusStore.subscribe(() => setVersion(v => v + 1)), [statusStore])

    // the active tab is always visible
    useEffect(() => {
        const bar = barRef.current
        const active = bar && bar.querySelector('[data-active="true"]')
        if (active && active.scrollIntoView) {
            active.scrollIntoView({block: 'nearest', inline: 'nearest'})
        }
    }, [activeKey, tabs.length])

    if (!tabs.length) return null

    // same file name twice -> the folder is shown too
    const names = tabs.map(t => splitPath(t.path).name)

    return <StyledTabBar ref={barRef} role="tablist">
        {tabs.map((tab, i) => {
            const key = tabKey(tab)
            // history tab: "Verlauf · project"
            const isHistory = tab.path === HISTORY_PATH
            const {dir, name} = isHistory ? {dir: '', name: tr('history.tab') + ' · ' + (spaces.find(s => s.value === tab.space) || {name: tab.space}).name} : splitPath(tab.path)
            const space = spaces.find(s => s.value === tab.space)
            const status = statusStore.get(key)
            const dirty = status === 'unsaved' || status === 'error' || status === 'saving'
            const duplicate = names.indexOf(name) !== i || names.lastIndexOf(name) !== i
            const mark = gitMark && gitMark(tab)
            return <div key={key} role="tab" aria-selected={key === activeKey} data-active={key === activeKey}
                        title={(space ? space.name : tab.space) + ' · ' + tab.path}
                        onClick={() => onSelect(tab)}
                        onMouseDown={(e) => {
                            // middle click: close (and no autoscroll)
                            if (e.button === 1) e.preventDefault()
                        }}
                        onAuxClick={(e) => {
                            if (e.button === 1) onClose(tab)
                        }}
                        onContextMenu={(e) => {
                            if (!onMenu) return
                            e.preventDefault()
                            onMenu(tab, {left: e.clientX + 2, top: e.clientY - 6})
                        }}>
                <span data-name data-git-name={mark && mark !== 'dir' ? mark : undefined}
                      title={mark && mark !== 'dir' ? tr('git.code.' + mark) : undefined}>{name}{duplicate && dir && <small>{dir.split('/').pop()}</small>}</span>
                <button type="button" aria-label={tr('closeTab')} title={tr('closeTab')}
                        data-status={dirty ? (status === 'error' ? 'error' : 'dirty') : undefined}
                        onClick={(e) => {
                            e.stopPropagation()
                            onClose(tab)
                        }}>
                    {dirty && <span data-dot/>}
                    <CloseIcon/>
                </button>
            </div>
        })}
        {onCloseAll && <span data-close-all>
            <button type="button" aria-label={tr('closeAllTabs')} title={tr('closeAllTabs') + ' (' + shortcut('alt+shift+W') + ')'}
                    onClick={onCloseAll}><ClearAllIcon/></button>
        </span>}
    </StyledTabBar>
}

export default memo(EditorTabs)
