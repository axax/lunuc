import React from 'react'
import Box from '@mui/material/Box'
import Paper from '@mui/material/Paper'
import Collapse from '@mui/material/Collapse'
import IconButton from '@mui/material/IconButton'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import CircularProgress from '@mui/material/CircularProgress'
import {alpha} from '@mui/material/styles'
import {_t} from 'util/i18n.mjs'
import Util from '../../../client/util/index.mjs'
import {client} from '../../../client/middleware/graphql'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import FolderIcon from '@mui/icons-material/Folder'
import FolderOpenIcon from '@mui/icons-material/FolderOpen'
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined'
import LaunchIcon from '@mui/icons-material/Launch'
import AddIcon from '@mui/icons-material/Add'
import SimpleMenu from '../../../client/components/ui/impl/material/SimpleMenu'
import {fetchFolderEntries, getRootFolder, getCmsAddActions, toRelativeSlug, getEntryTitle, openPageUrl, DATE_ONLY} from './CmsFolderView'
import {CmsPageStagingChip} from './CmsPageStaging'

/*
 * Folder view of the CmsPage list as a tree (like the list view of the finder): folders open in place,
 * each level is loaded when it is opened (cmsPageGroups returns the folders and pages of a level).
 * Nothing else reloads, so the list stays calm. The open folders are kept in the type settings.
 */

const ROW_HEIGHT = 40, INDENT = 22

const GRID_COLUMNS = {xs: 'minmax(0, 1fr) 72px', md: 'minmax(0, 1.3fr) minmax(0, 1.5fr) 110px 72px'}
const hideOnSmall = {display: {xs: 'none', md: 'block'}}

export default class CmsPageTree extends React.Component {

    constructor(props) {
        super(props)
        const {container} = props
        const settings = container.getSettingsForType(container.pageParams.type, container.pageParams.meta)
        this.root = getRootFolder()
        this.state = {
            // path -> sorted entries of the folder (undefined: not loaded yet)
            entries: {},
            loading: {},
            expanded: new Set((settings.cmsExpanded || []).filter(path => path.startsWith(this.root)))
        }
    }

    componentDidMount() {
        this.mounted = true
        this.load(this.root)
        this.state.expanded.forEach(path => this.load(path))
    }

    componentWillUnmount() {
        this.mounted = false
    }

    load(path) {
        const {container} = this.props
        this.setState(state => ({loading: {...state.loading, [path]: true}}))
        fetchFolderEntries(path, container.pageParams._version).then(items => {
            if (!this.mounted) return
            this.setState(state => ({
                entries: {...state.entries, [path]: items},
                loading: {...state.loading, [path]: false}
            }))
        }).catch(error => {
            console.warn('cmsPageGroups', error)
            if (this.mounted) {
                this.setState(state => ({loading: {...state.loading, [path]: false}}))
            }
        })
    }

    // after a change: load the visible levels again (the old entries stay until the new ones are there)
    refresh = () => {
        Object.keys(this.state.entries).forEach(path => {
            if (path === this.root || this.state.expanded.has(path)) {
                this.load(path)
            }
        })
    }

    toggle(path) {
        const expanded = new Set(this.state.expanded)
        if (expanded.has(path)) {
            expanded.delete(path)
        } else {
            expanded.add(path)
            if (!this.state.entries[path]) {
                this.load(path)
            }
        }
        this.setState({expanded})
        const {container} = this.props
        container.setSettingsForType(container.pageParams.type, {cmsExpanded: [...expanded]}, {lazy: true})
    }

    openPage(e, slug) {
        openPageUrl(e, this.props.getPageUrl(slug))
    }

    // settings of the page in the edit dialog of the list
    editPage(pageId) {
        const {container} = this.props
        const type = container.pageParams.type
        const queries = container.getTypeQueriesFiltered(type, {loadAll: false})
        client.query({
            query: queries.query,
            fetchPolicy: 'network-only',
            variables: {filter: '_id=' + pageId, limit: 1, page: 1, _version: container.pageParams._version}
        }).then(response => {
            const item = response?.data?.[container.getStoreKey(type)]?.results?.[0]
            if (item) {
                container.handleEditDataClick({...item}, {callback: this.refresh})
            }
        })
    }

    deletePage(pageId) {
        this.props.container.handleDeleteDataClick([{_id: pageId}], {callback: this.refresh})
    }

    renderActions(entry, slug, isFolder) {
        const {container} = this.props
        const menu = []
        if (isFolder) {
            menu.push(...getCmsAddActions(container, {slugPrefix: toRelativeSlug(slug + '/'), callback: this.refresh}))
        }
        if (entry.hasPage) {
            menu.push({
                divider: menu.length > 0,
                name: _t('CmsPageList.tree.settings'), icon: 'edit',
                onClick: () => this.editPage(entry.pageId)
            }, {
                name: _t('TypesContainer.deleteEntry'), icon: 'delete',
                onClick: () => this.deletePage(entry.pageId)
            })
        }
        return <Box className="cmsTreeActions" sx={{display: 'flex', justifyContent: 'flex-end', alignItems: 'center'}}
                    onClick={e => e.stopPropagation()}>
            {entry.hasPage && <Tooltip title={_t('CmsPageList.folder.openPage')}>
                <IconButton size="small" onClick={e => this.openPage(e, slug)}><LaunchIcon fontSize="small"/></IconButton>
            </Tooltip>}
            {menu.length > 0 && <SimpleMenu mini items={menu}/>}
        </Box>
    }

    renderLevel(path, depth) {
        const items = this.state.entries[path]
        if (!items) return null
        if (items.length === 0 && depth === 0) {
            return <Typography sx={{p: 3, color: 'text.secondary', textAlign: 'center'}}>{_t('TypesContainer.noEntries')}</Typography>
        }
        return items.map(entry => this.renderEntry(entry, path, depth))
    }

    renderEntry(entry, path, depth) {
        const slug = path + entry.name
        const folderPath = slug + '/'
        const isFolder = entry.childrenCount > 0
        const expanded = isFolder && this.state.expanded.has(folderPath)
        const loading = isFolder && this.state.loading[folderPath] && !this.state.entries[folderPath]
        const EntryFolderIcon = expanded ? FolderOpenIcon : FolderIcon
        const title = getEntryTitle(entry)

        return <React.Fragment key={'entry:' + slug}>
            <Box role="treeitem" aria-expanded={isFolder ? expanded : undefined}
                 onClick={e => isFolder ? this.toggle(folderPath) : this.openPage(e, slug)}
                 sx={{
                     display: 'grid', gridTemplateColumns: GRID_COLUMNS, alignItems: 'center', columnGap: 2,
                     height: ROW_HEIGHT, pr: 1, cursor: 'pointer', userSelect: 'none',
                     borderBottom: '1px solid', borderColor: 'divider',
                     '&:hover': {bgcolor: 'action.hover'},
                     '& .cmsTreeActions': {opacity: 0, transition: 'opacity .1s'},
                     '&:hover .cmsTreeActions, & .cmsTreeActions:focus-within': {opacity: 1},
                     '@media (hover: none)': {'& .cmsTreeActions': {opacity: 1}}
                 }}>
                <Box sx={{display: 'flex', alignItems: 'center', minWidth: 0, pl: `${8 + depth * INDENT}px`}}>
                    <Box sx={{width: 24, height: 24, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'text.secondary'}}>
                        {loading ? <CircularProgress size={14}/> :
                            isFolder && <ChevronRightIcon sx={{
                                fontSize: 20, transition: 'transform .15s',
                                transform: expanded ? 'rotate(90deg)' : 'none'
                            }}/>}
                    </Box>
                    {isFolder ?
                        <EntryFolderIcon sx={{fontSize: 20, mx: 0.75, flexShrink: 0, color: 'primary.main'}}/> :
                        <ArticleOutlinedIcon sx={{fontSize: 18, mx: 0.875, flexShrink: 0, color: entry.pagePublic ? 'text.secondary' : 'text.disabled'}}
                                  titleAccess={entry.pagePublic ? undefined : _t('CmsPageList.notPublic')}/>}
                    <Typography noWrap component="span" sx={{fontSize: '0.875rem', fontWeight: isFolder ? 600 : 400}} title={slug}>
                        {entry.name || '/'}
                    </Typography>
                    {entry.hasPage && <CmsPageStagingChip id={entry.pageId} modifiedAt={entry.modifiedAt}/>}
                    {isFolder && <Box component="span" title={_t('CmsPageList.folder.count', {count: entry.childrenCount})} sx={{
                        ml: 1, px: 0.75, minWidth: 20, height: 18, borderRadius: 9, flexShrink: 0,
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        bgcolor: 'action.selected', color: 'text.secondary',
                        fontSize: '0.6875rem', fontWeight: 600, lineHeight: 1, fontVariantNumeric: 'tabular-nums'
                    }}>{entry.childrenCount}</Box>}
                </Box>
                <Typography noWrap component="span" sx={{...hideOnSmall, fontSize: '0.875rem'}} title={title || undefined}>
                    {title}
                </Typography>
                <Typography noWrap component="span" sx={{...hideOnSmall, fontSize: '0.8125rem', color: 'text.secondary'}}>
                    {entry.hasPage && entry.modifiedAt ? Util.formattedDatetime(entry.modifiedAt, DATE_ONLY) : ''}
                </Typography>
                {this.renderActions(entry, slug, isFolder)}
            </Box>
            {isFolder && <Collapse in={expanded && !!this.state.entries[folderPath]} timeout={150} unmountOnExit>
                {this.renderLevel(folderPath, depth + 1)}
            </Collapse>}
        </React.Fragment>
    }

    render() {
        const {container} = this.props
        const addActions = getCmsAddActions(container, {slugPrefix: toRelativeSlug(this.root), callback: this.refresh})
        const loadingRoot = this.state.loading[this.root] && !this.state.entries[this.root]

        return <Paper elevation={1} role="tree" sx={{overflow: 'hidden'}}>
            <Box sx={theme => ({
                display: 'grid', gridTemplateColumns: GRID_COLUMNS, alignItems: 'center', columnGap: 2,
                height: 48, pl: '16px', pr: 1, borderBottom: '1px solid', borderColor: 'divider',
                bgcolor: alpha(theme.palette.text.primary, 0.02),
                '& > span': {fontSize: '0.75rem', fontWeight: 600, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'text.secondary'}
            })}>
                <span style={{paddingLeft: 24}}>{_t('CmsPageList.tree.name')}</span>
                <Box component="span" sx={hideOnSmall}>{_t('CmsPageList.tree.title')}</Box>
                <Box component="span" sx={hideOnSmall}>{_t('CmsPageList.tree.modified')}</Box>
                <Box sx={{display: 'flex', justifyContent: 'flex-end', alignItems: 'center'}}>
                    <Tooltip title={addActions[0].name}>
                        <IconButton size="small" color="primary" onClick={addActions[0].onClick}><AddIcon fontSize="small"/></IconButton>
                    </Tooltip>
                    <SimpleMenu mini items={[...addActions.slice(1), {
                        divider: true, name: _t('TypesContainer.refresh'), icon: 'refresh', onClick: this.refresh
                    }]}/>
                </Box>
            </Box>
            {loadingRoot ? <Box sx={{display: 'flex', justifyContent: 'center', p: 3}}><CircularProgress size={24}/></Box> :
                this.renderLevel(this.root, 0)}
        </Paper>
    }
}
