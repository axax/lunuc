import React, {memo} from 'react'
import {tr, splitPath, formatAgo, tabKey} from './util'
import {StyledRows, StyledSearchRow, StyledEmpty} from './styles'
import styled from '@emotion/styled'

const StyledSection = styled('div')(({theme}) => ({
    padding: '0.75rem 0.75rem 0.25rem',
    fontSize: '0.75rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: theme.palette.text.secondary
}))

/*
 * recently edited (saved) and recently opened files of all spaces.
 * Used as tab "Recent" of the list and in the editor panel while no file is open.
 */
const RecentPanel = ({edited, opened, spaces, activeKey, onOpen}) => {
    // files of spaces that no longer exist (e.g. project folder removed) are not shown
    const known = (r) => spaces.length === 0 || spaces.some(s => s.value === r.space)
    const spaceName = (value) => {
        const s = spaces.find(x => x.value === value)
        return s ? s.name : value
    }
    const editedHere = edited.filter(known)
    const editedKeys = new Set(editedHere.map(tabKey))
    // opened files that are in the edited list already are not repeated
    const openedHere = opened.filter(r => known(r) && !editedKeys.has(tabKey(r)))

    const row = (r, time) => {
        const {dir, name} = splitPath(r.path)
        return <StyledSearchRow key={tabKey(r)} data-selected={tabKey(r) === activeKey}
                                title={spaceName(r.space) + ' · ' + r.path}
                                onClick={() => onOpen(r)}>
            <div data-text>
                <div>{name}</div>
                <small>{[time && formatAgo(time), spaceName(r.space), dir || '/'].filter(x => x).join(' · ')}</small>
            </div>
        </StyledSearchRow>
    }

    if (!editedHere.length && !openedHere.length) {
        return <StyledRows><StyledEmpty>{tr('noRecent')}</StyledEmpty></StyledRows>
    }
    return <StyledRows>
        {editedHere.length > 0 && <StyledSection>{tr('recentlyEdited')}</StyledSection>}
        {editedHere.map(r => row(r, r.time))}
        {openedHere.length > 0 && <StyledSection>{tr('recent')}</StyledSection>}
        {openedHere.map(r => row(r))}
    </StyledRows>
}

export default memo(RecentPanel)
