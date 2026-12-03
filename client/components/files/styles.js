import styled from '@emotion/styled'
import {Tabs} from 'ui/admin'
import ResizeHandle from '../ResizeHandle'

// letters of gitCode (client/components/files/util.js), used in the list and the git panel
export const gitMarkStyles = (theme) => ({
    '& [data-git]': {
        marginLeft: '0.5rem', fontSize: '0.6875rem', fontWeight: 700, fontFamily: 'monospace',
        color: theme.palette.warning.main
    },
    '& [data-git="dir"]': {fontSize: '0.5rem', verticalAlign: 'middle', opacity: 0.8},
    '& [data-git="A"], & [data-git="U"]': {color: theme.palette.success.main},
    '& [data-git="D"], & [data-git="C"]': {color: theme.palette.error.main},
    '& [data-git="R"]': {color: theme.palette.info.main}
})

// toolbar above the panels (like IntelliJ): project switcher, branch, buttons on the right
export const StyledSpaces = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    marginBottom: '0.75rem',
    minHeight: '2.25rem',
    '& > [data-spacer]': {flex: 1},
    '& [data-project], & [data-branch]': {
        display: 'inline-flex', alignItems: 'center', gap: '0.5rem', minWidth: 0, maxWidth: '20rem',
        border: 0, background: 'none', color: theme.palette.text.primary, font: 'inherit', fontSize: '0.875rem',
        fontWeight: 600, cursor: 'pointer', padding: '0.25rem 0.25rem 0.25rem 0.5rem', borderRadius: '6px'
    },
    '& [data-project]:hover, & [data-branch]:hover': {background: theme.palette.action.hover},
    '& [data-project] > span:not([data-project-icon]), & [data-branch] > span': {overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-project] > svg, & [data-branch] > svg': {fontSize: '1.125rem', color: theme.palette.text.secondary, flexShrink: 0},
    '& [data-branch]': {fontWeight: 500},
    '& [data-branch] > svg:first-of-type': {fontSize: '1rem'},
    '& [data-project-icon]': {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '5px', color: '#fff',
        fontWeight: 700, flexShrink: 0
    }
}))

export const StyledLayout = styled('div')(({theme}) => ({
    display: 'grid',
    // width of the list: css variable set by the drag handle (no render while dragging)
    gridTemplateColumns: 'var(--files-list-width, 22rem) 0.75rem minmax(0, 1fr)',
    height: 'calc(100vh - 15rem)',
    minHeight: '32rem',
    // only the spaces above it (blank layout, e.g. in a LunucOS window)
    '&[data-fill="true"]': {height: 'calc(100vh - 4.5rem)', minHeight: '20rem'},
    // own page (/admin/files): down to the bottom of the window. 9.25rem = app bar, padding of the page,
    // spaces row and a gap of 0.75rem. The negative margin takes the rest of the page padding (no scrollbar)
    '&[data-page="true"]': {height: 'calc(100dvh - 9.25rem)', marginBottom: '-0.75rem'},
    '& .MuiChip-root': {margin: 0},
    [theme.breakpoints.down('md')]: {
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: '1.5rem',
        height: 'auto',
        '& > [data-resizer]': {display: 'none'},
        '&[data-has-file="true"] > [data-panel="list"]': {display: 'none'},
        '&[data-has-file="false"] > [data-panel="editor"]': {display: 'none'},
        '& [data-terminal], & [data-terminal-resizer]': {display: 'none'},
        '& > [data-panel]': {height: 'calc(100vh - 13rem)'},
        '&[data-page="true"]': {height: 'auto'},
        '&[data-page="true"] > [data-panel]': {height: 'calc(100dvh - 9.25rem)'}
    }
}))

export const StyledPanel = styled('div')(({theme}) => ({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    minWidth: 0,
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: '12px',
    background: theme.palette.background.paper,
    overflow: 'hidden'
}))

export const StyledToolbar = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    padding: '0.5rem 0.5rem 0.5rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    minHeight: '3rem'
}))

export const StyledBreadcrumb = styled('div')(({theme}) => ({
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    fontSize: '0.875rem',
    '& button': {
        border: 0,
        background: 'none',
        color: theme.palette.primary.main,
        cursor: 'pointer',
        padding: '0.125rem 0.25rem',
        borderRadius: '4px',
        font: 'inherit',
        maxWidth: '12rem',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
    },
    '& button:hover': {background: theme.palette.action.hover},
    '& button:last-of-type': {color: theme.palette.text.primary, fontWeight: 600},
    '& span': {color: theme.palette.text.disabled}
}))

export const GRID_COLUMNS = 'minmax(0, 1fr) 4.5rem 4.75rem 2rem'

export const StyledHeader = styled('div')(({theme}) => ({
    display: 'grid',
    gridTemplateColumns: GRID_COLUMNS,
    alignItems: 'center',
    padding: '0.25rem 0.25rem 0.25rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    fontSize: '0.75rem',
    color: theme.palette.text.secondary,
    '& button': {
        display: 'flex',
        alignItems: 'center',
        gap: '0.125rem',
        border: 0,
        background: 'none',
        color: 'inherit',
        font: 'inherit',
        cursor: 'pointer',
        padding: 0
    },
    '& button:nth-of-type(n+2)': {justifySelf: 'end'},
    '& svg': {fontSize: '0.875rem'}
}))

export const StyledRows = styled('div')(({theme}) => ({
    flex: 1,
    overflow: 'auto',
    minHeight: 0,
    // files dragged over the empty part of the list: they go to the root of the list
    '&[data-drop-root="true"]': {boxShadow: `inset 0 0 0 2px ${theme.palette.primary.main}`}
}))

export const StyledRow = styled('div')(({theme}) => ({
    display: 'grid',
    gridTemplateColumns: GRID_COLUMNS,
    alignItems: 'center',
    minHeight: '2.25rem',
    padding: '0 0.25rem 0 0.75rem',
    cursor: 'pointer',
    userSelect: 'none',
    '&:hover': {background: theme.palette.action.hover},
    '&[data-selected="true"]': {background: theme.palette.action.selected},
    '&[data-checked="true"]': {background: theme.palette.action.selected, boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}`},
    // folder under the pointer while dragging files (upload / move)
    '&[data-drop="true"]': {background: theme.palette.action.selected, boxShadow: `inset 0 0 0 2px ${theme.palette.primary.main}`, borderRadius: '4px'},
    '& > [data-name]': {display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0},
    '& > [data-name] svg': {fontSize: '1.125rem', flexShrink: 0, color: theme.palette.text.secondary},
    // tree: arrow of a folder (rotated when open), placeholder of the same width for files
    '& > [data-name] [data-chevron]': {width: '1rem', flexShrink: 0, marginRight: '-0.375rem', transition: 'transform .12s ease'},
    '& > [data-name] svg[data-chevron]': {fontSize: '1rem', color: theme.palette.text.disabled},
    '& > [data-name] svg[data-open="true"]': {transform: 'rotate(90deg)'},
    '& > [data-name] svg[data-dir]': {color: theme.palette.primary.main},
    // the icon becomes a checkbox on hover / while selecting
    '& [data-check]': {display: 'flex', flexShrink: 0, borderRadius: '4px'},
    '& [data-check] > svg:last-of-type': {display: 'none'},
    '&:hover [data-check] > svg:first-of-type, [data-selecting="true"] > & [data-check] > svg:first-of-type': {display: 'none'},
    '&:hover [data-check] > svg:last-of-type, [data-selecting="true"] > & [data-check] > svg:last-of-type': {display: 'block'},
    '& [data-check] > svg[data-on]': {color: theme.palette.primary.main},
    '& [data-text]': {minWidth: 0, lineHeight: 1.2},
    '& [data-text] > div': {overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.875rem'},
    '& [data-text] > small': {
        display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        fontSize: '0.75rem', color: theme.palette.text.secondary
    },
    '& small[data-broken]': {color: theme.palette.error.main},
    ...gitMarkStyles(theme),
    '& > [data-meta]': {
        justifySelf: 'end', fontSize: '0.75rem', color: theme.palette.text.secondary,
        fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap'
    },
    '& > [data-more]': {opacity: 0.4},
    '&:hover > [data-more], & > [data-more]:focus-visible': {opacity: 1}
}))

export const StyledSelectionBar = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    padding: '0.25rem 0.5rem 0.25rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    background: theme.palette.action.selected,
    fontSize: '0.875rem',
    '& > span': {flex: 1, fontWeight: 600}
}))

export const StyledDeleteList = styled('ul')(({theme}) => ({
    margin: '0.75rem 0 0',
    paddingLeft: '1.25rem',
    fontSize: '0.875rem',
    color: theme.palette.text.secondary,
    wordBreak: 'break-all'
}))

export const StyledSearchRow = styled(StyledRow)(() => ({
    gridTemplateColumns: 'minmax(0, 1fr)',
    padding: '0.375rem 0.75rem'
}))

export const StyledEmpty = styled('div')(({theme}) => ({
    padding: '2rem 1rem',
    textAlign: 'center',
    color: theme.palette.text.secondary,
    fontSize: '0.875rem'
}))

export const StyledDropOverlay = styled('div')(({theme}) => ({
    position: 'absolute',
    inset: 0,
    zIndex: 5,
    padding: '1rem',
    background: theme.palette.background.paper,
    display: 'flex',
    flexDirection: 'column',
    '& > div:last-of-type': {flex: 1}
}))

export const StyledEditorHeader = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    padding: '0.5rem 0.5rem 0.5rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    flexWrap: 'wrap',
    '& [data-title]': {flex: 1, minWidth: '10rem'},
    '& [data-title] > div': {fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-title] > small': {
        display: 'block', color: theme.palette.text.secondary, fontSize: '0.75rem',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left'
    },
    '& [data-info]': {display: 'flex', alignItems: 'center', gap: '0.375rem', flexWrap: 'wrap'},
    '& [data-actions]': {display: 'flex', alignItems: 'center'},
    '& [data-back]': {display: 'none', [theme.breakpoints.down('md')]: {display: 'inline-flex'}}
}))

export const StyledStatus = styled('span')(({theme}) => ({
    fontSize: '0.75rem',
    whiteSpace: 'nowrap',
    color: theme.palette.text.secondary,
    '&[data-status="unsaved"]': {color: theme.palette.warning.main},
    '&[data-status="error"]': {color: theme.palette.error.main},
    '&[data-status="saved"]': {color: theme.palette.success.main}
}))

export const StyledEditorBody = styled('div')(({theme}) => ({
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
    '& > [data-message]': {padding: '1.5rem'},
    // labels above the two columns of the diff (CodeMirrorWrapper)
    '& [data-merge-labels]': {
        position: 'sticky', top: 0, zIndex: 3, background: theme.palette.background.paper,
        borderBottom: `1px solid ${theme.palette.divider}`, fontSize: '0.75rem', color: theme.palette.text.secondary
    },
    '& [data-merge-labels] > div': {padding: '0.25rem 0.75rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    // revert arrows between the columns
    '& .cm-merge-revert button': {
        border: 0, background: 'none', cursor: 'pointer', padding: '0 0.25rem', borderRadius: '4px',
        color: theme.palette.text.secondary, fontSize: '1rem', lineHeight: 1.2
    },
    '& .cm-merge-revert button:hover': {color: theme.palette.primary.main, background: theme.palette.action.hover}
}))

export const StyledSystemdBar = styled('div')(({theme}) => ({
    display: 'flex',
    gap: '0.5rem',
    padding: '0.5rem 0.75rem',
    borderBottom: `1px solid ${theme.palette.divider}`
}))

export const StyledTabs = styled(Tabs)(({theme}) => ({
    minHeight: '2.5rem',
    borderBottom: `1px solid ${theme.palette.divider}`,
    '& .MuiTab-root': {minHeight: '2.5rem', padding: '0.5rem', textTransform: 'none', fontSize: '0.875rem'}
}))

// column between list and editor with the drag handle (width of the list)
export const StyledResizer = styled('div')(({theme}) => ({
    position: 'relative',
    // the whole gap can be grabbed, the bar itself is thin
    '& > div': {left: 0, right: 0, width: 'auto', touchAction: 'none', backgroundColor: 'transparent'},
    '& > div::after': {
        content: '""', position: 'absolute', top: 0, bottom: 0, left: 'calc(50% - 1px)', width: 2, borderRadius: 1,
        transition: 'background-color .15s ease'
    },
    '& > div:hover, & > div.dragging': {backgroundColor: 'transparent'},
    '& > div:hover::after, & > div.dragging::after': {backgroundColor: theme.palette.primary.main}
}))
export {ResizeHandle}

// right column: editor panel and (optional) terminal below it, height of the terminal: css variable
export const StyledEditorColumn = styled('div')(() => ({
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    minWidth: 0,
    '& > [data-editor]': {flex: 1, minHeight: 0},
    '& > [data-terminal]': {height: 'var(--files-terminal-height, 280px)', flexShrink: 0}
}))

// horizontal drag handle between editor and terminal
export const StyledTerminalResizer = styled('div')(({theme}) => ({
    position: 'relative',
    height: '0.75rem',
    flexShrink: 0,
    cursor: 'ns-resize',
    touchAction: 'none',
    '&::after': {
        content: '""', position: 'absolute', left: 0, right: 0, top: 'calc(50% - 1px)', height: 2, borderRadius: 1,
        transition: 'background-color .15s ease'
    },
    '&:hover::after, &.dragging::after': {backgroundColor: theme.palette.primary.main}
}))

// one editor of a tab inside the editor panel (inactive tabs stay mounted, hidden)
export const StyledPane = styled('div')(() => ({
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    '&[data-active="false"]': {display: 'none'}
}))

export const StyledTabBar = styled('div')(({theme}) => ({
    display: 'flex',
    overflowX: 'auto',
    flexShrink: 0,
    borderBottom: `1px solid ${theme.palette.divider}`,
    background: theme.palette.action.hover,
    scrollbarWidth: 'thin',
    '& > div': {
        display: 'flex',
        alignItems: 'center',
        gap: '0.25rem',
        flexShrink: 0,
        maxWidth: '14rem',
        padding: '0 0.25rem 0 0.75rem',
        height: '2.25rem',
        fontSize: '0.8125rem',
        cursor: 'pointer',
        userSelect: 'none',
        color: theme.palette.text.secondary,
        borderRight: `1px solid ${theme.palette.divider}`,
        borderBottom: '2px solid transparent'
    },
    '& > div:hover': {color: theme.palette.text.primary},
    '& > div[data-active="true"]': {
        color: theme.palette.text.primary,
        background: theme.palette.background.paper,
        borderBottomColor: theme.palette.primary.main
    },
    '& [data-name]': {overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'},
    '& [data-name] small': {marginLeft: '0.375rem', color: theme.palette.text.disabled},
    // git status of the file: color of the name
    '& [data-git-name="M"]': {color: theme.palette.warning.main},
    '& [data-git-name="A"], & [data-git-name="U"]': {color: theme.palette.success.main},
    '& [data-git-name="R"]': {color: theme.palette.info.main},
    '& [data-git-name="C"]': {color: theme.palette.error.main},
    // close button; shows a dot while the file has unsaved changes
    '& button': {
        display: 'flex', alignItems: 'center', justifyContent: 'center', width: '1.25rem', height: '1.25rem',
        border: 0, padding: 0, borderRadius: '4px', background: 'none', color: 'inherit', cursor: 'pointer', flexShrink: 0
    },
    '& button:hover': {background: theme.palette.action.selected},
    '& button svg': {fontSize: '0.875rem'},
    '& button [data-dot]': {width: '0.5rem', height: '0.5rem', borderRadius: '50%', background: theme.palette.text.secondary},
    '& button[data-status="error"] [data-dot]': {background: theme.palette.error.main},
    '& > div:not(:hover) button[data-status] svg, & > div:hover button[data-status] [data-dot]': {display: 'none'},
    // button "close all" at the end of the bar, always visible
    '& > [data-close-all]': {
        position: 'sticky', right: 0, marginLeft: 'auto', flexShrink: 0, padding: '0 0.375rem', border: 0,
        display: 'flex', alignItems: 'center', color: theme.palette.text.secondary,
        background: theme.palette.background.paper, borderLeft: `1px solid ${theme.palette.divider}`, cursor: 'default'
    },
    // close button of inactive tabs only on hover
    '& > div:not(:hover):not([data-active="true"]) button:not([data-status]):not(:focus-visible)': {opacity: 0}
}))
