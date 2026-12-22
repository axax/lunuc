import React from 'react'
import {SimpleDialog} from 'ui/admin'
import styled from '@emotion/styled'
import {tr, shortcut} from './util'

/*
 * overview of the keyboard shortcuts of the file browser (button ⌨ or "?").
 * Editor shortcuts come from CodeMirror (client/components/codemirror6/basicSetup.js).
 */
export const SHORTCUT_GROUPS = [
    {key: 'general', items: [
        ['mod+P', 'quickOpen'],
        ['mod+shift+F', 'searchContent'],
        ['alt+W', 'closeTab'],
        ['alt+shift+W', 'closeAllTabs'],
        ['ctrl+alt+right', 'nextTab'],
        ['ctrl+alt+left', 'previousTab'],
        ['ctrl+`', 'toggleTerminal'],
        ['ctrl+alt+H', 'openHistory'],
        ['?', 'showShortcuts']
    ]},
    {key: 'editor', items: [
        ['mod+S', 'save'],
        ['mod+F', 'find'],
        ['alt+mod+G', 'goToLine'],
        ['mod+D', 'selectNext'],
        ['mod+/', 'toggleComment'],
        ['alt+up', 'moveLine'],
        ['shift+alt+up', 'copyLine'],
        ['alt+mod+L', 'formatCode'],
        ['mod+Z', 'undo'],
        ['shift+mod+Z', 'redo']
    ]},
    {key: 'git', items: [
        ['F7', 'nextChange'],
        ['shift+F7', 'previousChange'],
        ['F8', 'nextChangedFile'],
        ['shift+F8', 'previousChangedFile'],
        ['mod+enter', 'commit'],
        ['shift+mod+enter', 'commitPush']
    ]},
    {key: 'list', items: [
        ['enter', 'searchInFiles'],
        ['up+down', 'moveCursor'],
        ['left+right', 'toggleFolder'],
        ['enter', 'openEntry'],
        ['Space', 'toggleSelectionKey'],
        ['F2', 'renameEntry'],
        ['mod+click', 'toggleSelection'],
        ['shift+click', 'selectRange'],
        ['Backspace', 'deleteSelected'],
        ['Esc', 'clearSelection']
    ]}
]

const StyledGroups = styled('div')(({theme}) => ({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))',
    gap: '1.5rem',
    '& h4': {margin: '0 0 0.5rem', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: theme.palette.text.secondary},
    '& [data-row]': {display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.25rem 0', fontSize: '0.875rem'},
    '& [data-row] > span': {flex: 1},
    '& kbd': {
        fontFamily: 'inherit', fontSize: '0.75rem', padding: '0.125rem 0.375rem', borderRadius: '4px', whiteSpace: 'nowrap',
        border: `1px solid ${theme.palette.divider}`, background: theme.palette.action.hover
    }
}))

const ShortcutsDialog = ({onClose}) => <SimpleDialog open fullWidth maxWidth="md" title={tr('shortcuts.title')}
                                                     onClose={onClose}
                                                     actions={[{key: 'close', label: tr('shortcuts.close'), type: 'primary'}]}>
    <StyledGroups>
        {SHORTCUT_GROUPS.map(group => <div key={group.key}>
            <h4>{tr('shortcuts.' + group.key)}</h4>
            {group.items.map(([keys, label]) => <div data-row key={label}>
                <span>{tr('shortcuts.' + label)}</span>
                <kbd>{shortcut(keys)}</kbd>
            </div>)}
        </div>)}
    </StyledGroups>
</SimpleDialog>

export default ShortcutsDialog
