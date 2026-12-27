import React from 'react'
import Box from '@mui/material/Box'
import Paper from '@mui/material/Paper'
import ButtonBase from '@mui/material/ButtonBase'
import Typography from '@mui/material/Typography'
import LinearProgress from '@mui/material/LinearProgress'
import {alpha} from '@mui/material/styles'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import FolderIcon from '@mui/icons-material/Folder'
import HomeIcon from '@mui/icons-material/Home'
import LaunchIcon from '@mui/icons-material/Launch'
import WebIcon from '@mui/icons-material/Web'
import {_t} from 'util/i18n.mjs'
import Util from '../../../client/util/index.mjs'
import {client} from '../../../client/middleware/graphql'
import {CAPABILITY_MANAGE_OTHER_USERS} from '../../../util/capabilities.mjs'
import {CmsPageStagingChip} from './CmsPageStaging'

/*
 * Folders of the CmsPage list: the slugs are paths (a/b/c).
 * - view folder: a tree that opens the folders in place (CmsPageTree)
 * - view image: tiles of one folder (folders first, then its pages) with a breadcrumb (CmsPageTiles)
 * Both load their data themselves, one query per folder (resolver cmsPageGroups). As soon as a search
 * or a filter is active the list is flat (search in all folders), view list is always flat.
 */

const CMS_PAGE_GROUPS_QUERY = `query cmsPageGroups($path:String,$_version:String){cmsPageGroups(path:$path,_version:$_version){name childrenCount hasPage pagePublic pageId pageName modifiedAt}}`

// views of the CmsPage list (see client/components/types/ViewToggleButton)
export const CMS_VIEWS = () => [
    {value: 'image', icon: 'grid', title: _t('CmsPageList.view.image')},
    {value: 'folder', icon: 'tree', title: _t('CmsPageList.view.folder')},
    {value: 'list', icon: 'view', title: _t('CmsPageList.view.list')}
]

export const getCmsView = (pageParams) => pageParams.view || 'list'

const hasPrettyFilter = (prettyFilter) => {
    try {
        return !!prettyFilter && Object.keys(JSON.parse(prettyFilter)).length > 0
    } catch (e) {
        return false
    }
}

const isSearch = (pageParams) => !!pageParams.filter || hasPrettyFilter(pageParams.prettyFilter)

// folder tree (only without search / filter, then the list is flat)
export const isTreeView = (pageParams) => getCmsView(pageParams) === 'folder' && !isSearch(pageParams)

// tiles of a folder (only without search / filter, then the tiles show the found pages)
export const isTileFolderView = (pageParams) => getCmsView(pageParams) === 'image' && !isSearch(pageParams)

// users with a slug context only see their own pages: their root is the slug context
export const getRootFolder = () => {
    if (_app_.slugContext && !Util.hasCapability({userData: _app_.user}, CAPABILITY_MANAGE_OTHER_USERS)) {
        return _app_.slugContext + '/'
    }
    return ''
}

// slug as the user sees it and as the editor url uses it (users with a slug context don't see it)
export const toRelativeSlug = (slug) => Util.hasCapability({userData: _app_.user}, CAPABILITY_MANAGE_OTHER_USERS) ?
    slug : Util.removeSlugContext('/' + slug).substring(1)

// date without time (see Util.getDateTimeFormat)
export const DATE_ONLY = {hour: undefined, minute: undefined, second: undefined}

// name of the page of an entry (json of the localized name, see resolver)
export const getEntryTitle = (entry) => {
    if (!entry.pageName) return ''
    try {
        return _t(JSON.parse(entry.pageName))
    } catch (e) {
        return entry.pageName
    }
}

// folders and pages directly in path, folders first, each by name (one entry per name)
export const fetchFolderEntries = (path, _version) => client.query({
    query: CMS_PAGE_GROUPS_QUERY,
    fetchPolicy: 'network-only',
    variables: {path, _version}
}).then(response => (response?.data?.cmsPageGroups || []).slice().sort((a, b) => {
    const folderA = a.childrenCount > 0, folderB = b.childrenCount > 0
    if (folderA !== folderB) return folderA ? -1 : 1
    return a.name.localeCompare(b.name, undefined, {sensitivity: 'base', numeric: true})
}))

// open a page in the editor (ctrl / cmd click: new tab)
export const openPageUrl = (e, url) => {
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey || (e.button !== undefined && e.button !== 0))) {
        if (e.currentTarget?.tagName !== 'A') {
            window.open(url, '_blank')
        }
        return
    }
    e?.preventDefault()
    _app_.history.push(url)
}

// actions to create a page (new, from html, from zip). slugPrefix: folder of the new page
export const getCmsAddActions = (container, {slugPrefix, callback} = {}) => {
    const open = (key) => () => {
        setTimeout(() => {
            container.setState({createEditDialog: true, createEditDialogOption: {key, slugPrefix, callback}})
        }, 0)
    }
    return [
        {name: _t('CmsPageList.tree.newPage'), icon: 'add', onClick: open()},
        {name: _t('CmsMenu.addFromHtml'), icon: 'addQueue', onClick: open('addFromHtml')},
        {name: _t('CmsMenu.addFromZip'), icon: 'folderZip', onClick: open('addFromZip')}
    ]
}

const tileSx = theme => ({
    display: 'flex', flexDirection: 'column', minWidth: 0, cursor: 'pointer',
    borderRadius: '0.75rem', overflow: 'hidden', textDecoration: 'none', color: 'inherit',
    border: '1px solid', borderColor: 'divider', bgcolor: 'background.paper',
    transition: 'border-color .15s, box-shadow .15s',
    '&:hover': {borderColor: 'primary.main', boxShadow: `0 2px 10px ${alpha(theme.palette.primary.main, 0.15)}`}
})
const thumbSx = {
    position: 'relative', aspectRatio: '3 / 2', overflow: 'hidden',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    bgcolor: 'action.hover', color: 'text.disabled',
    '& img': {width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top'}
}
const TileCaption = ({title, subtitle}) => <Box sx={{px: 1.5, py: 1, minWidth: 0}}>
    <Typography noWrap sx={{fontSize: '0.875rem', fontWeight: 600}} title={title}>{title}</Typography>
    <Typography noWrap component="div" variant="caption" color="text.secondary">{subtitle}</Typography>
</Box>

/*
 * The tiles: folders [{slug, name, count, hasPage}] and pages [{_id, slug, label, title, public, modifiedAt}]
 */
export function TileGrid({folders = [], pages, onOpenFolder, getPageUrl, renderPreview}) {
    return <Box sx={{
        display: 'grid', gap: 2, p: 2,
        gridTemplateColumns: {xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(auto-fill, minmax(190px, 1fr))'}
    }}>
        {folders.map(folder => <Box key={'folder-' + folder.slug} sx={tileSx} onClick={() => onOpenFolder(folder.slug + '/')}>
            <Box sx={theme => ({...thumbSx, bgcolor: alpha(theme.palette.primary.main, 0.08), color: 'primary.main'})}>
                <FolderIcon sx={{fontSize: 56}}/>
                {folder.hasPage &&
                    <Box component="a" href={getPageUrl(folder.slug)} title={_t('CmsPageList.folder.openPage')}
                         onClick={e => {
                             e.stopPropagation()
                             openPageUrl(e, getPageUrl(folder.slug))
                         }}
                         sx={{
                             position: 'absolute', top: 8, right: 8, display: 'flex', p: 0.5,
                             borderRadius: 1, bgcolor: 'background.paper', color: 'text.secondary',
                             '&:hover': {color: 'primary.main'}
                         }}><LaunchIcon fontSize="small"/></Box>}
            </Box>
            <TileCaption title={folder.name} subtitle={_t('CmsPageList.folder.count', {count: folder.count})}/>
        </Box>)}
        {pages.map(page => {
            const url = getPageUrl(page.slug)
            return <Box key={page._id || page.slug} component="a" href={url} onClick={e => openPageUrl(e, url)} sx={tileSx}>
                <Box sx={thumbSx}>
                    {page.public ? renderPreview(page) :
                        <Box sx={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5}}>
                            <WebIcon sx={{fontSize: 36}}/>
                            <Typography variant="caption">{_t('CmsPageList.notPublic')}</Typography>
                        </Box>}
                    <CmsPageStagingChip id={page._id} modifiedAt={page.modifiedAt}
                                        sx={{position: 'absolute', top: 8, left: 8, ml: 0}}/>
                </Box>
                <TileCaption title={page.title || page.label || '/'}
                             subtitle={(page.label || '/') + (page.modifiedAt ? ' · ' + Util.formattedDatetime(page.modifiedAt, DATE_ONLY) : '')}/>
            </Box>
        })}
    </Box>
}

export function CmsFolderBreadcrumb({root, path, onOpenFolder}) {
    const parts = path.substring(root.length).split('/').filter(p => p)
    const crumbs = [{label: _t('CmsPageList.folder.root'), icon: <HomeIcon sx={{fontSize: 18}}/>, path: root}]
    let current = root
    parts.forEach(part => {
        current += part + '/'
        crumbs.push({label: part, path: current})
    })

    const crumbSx = {
        display: 'inline-flex', alignItems: 'center', gap: 0.5, height: 30, px: 1, borderRadius: 1,
        fontSize: '0.875rem', lineHeight: 1, whiteSpace: 'nowrap'
    }
    return <Box component="nav" aria-label={_t('CmsPageList.view.folder')}
                sx={{display: 'flex', alignItems: 'center', flexWrap: 'wrap', minWidth: 0, minHeight: 30}}>
        {crumbs.map((crumb, i) => {
            const last = i === crumbs.length - 1
            return <React.Fragment key={crumb.path}>
                {i > 0 && <ChevronRightIcon sx={{fontSize: 18, color: 'text.disabled'}}/>}
                {last ?
                    <Box component="span" aria-current="page" sx={{...crumbSx, fontWeight: 600, color: 'text.primary'}}>
                        {crumb.icon}{crumb.label}</Box> :
                    <ButtonBase onClick={() => onOpenFolder(crumb.path)} sx={{
                        ...crumbSx, color: 'text.secondary', '&:hover': {bgcolor: 'action.hover', color: 'text.primary'}
                    }}>{crumb.icon}{crumb.label}</ButtonBase>}
            </React.Fragment>
        })}
    </Box>
}

/*
 * Tiles of a folder (view image without search). The next folder is loaded in the background and replaces
 * the shown one in one step (breadcrumb and tiles together), so nothing jumps in between.
 */
export class CmsPageTiles extends React.Component {

    constructor(props) {
        super(props)
        const {container} = props
        this.root = getRootFolder()
        const {cmsFolder} = container.getSettingsForType(container.pageParams.type, container.pageParams.meta)
        this.state = {
            path: null,
            entries: null,
            loadingPath: cmsFolder && cmsFolder.startsWith(this.root) ? cmsFolder : this.root
        }
    }

    componentDidMount() {
        this.mounted = true
        this.open(this.state.loadingPath)
    }

    componentWillUnmount() {
        this.mounted = false
    }

    open = (path) => {
        const {container} = this.props
        this.setState({loadingPath: path})
        fetchFolderEntries(path, container.pageParams._version).then(entries => {
            // only the last opened folder (fast clicks)
            if (!this.mounted || this.state.loadingPath !== path) return
            this.setState({path, entries, loadingPath: null})
            container.setSettingsForType(container.pageParams.type, {cmsFolder: path}, {lazy: true})
        }).catch(error => {
            console.warn('cmsPageGroups', error)
            if (this.mounted && this.state.loadingPath === path) {
                // stay in the shown folder (or the root if there is none)
                this.setState({loadingPath: null, path: this.state.path ?? this.root, entries: this.state.entries || []})
            }
        })
    }

    render() {
        const {getPageUrl, renderPreview} = this.props
        const {path, entries, loadingPath} = this.state

        const folders = [], pages = []
        if (entries) {
            entries.forEach(entry => {
                const slug = path + entry.name
                if (entry.childrenCount > 0) {
                    folders.push({slug, name: entry.name, count: entry.childrenCount, hasPage: entry.hasPage})
                } else if (entry.hasPage) {
                    pages.push({
                        _id: entry.pageId, slug, label: entry.name, title: getEntryTitle(entry),
                        public: entry.pagePublic, modifiedAt: entry.modifiedAt
                    })
                }
            })
        }
        const loading = loadingPath !== null

        return <Paper elevation={1} sx={{position: 'relative', overflow: 'hidden'}}>
            {/* the progress bar lies over the top edge: no layout shift */}
            {loading && <LinearProgress sx={{position: 'absolute', top: 0, left: 0, right: 0, height: 2, zIndex: 1}}/>}
            {path === null ? <Box sx={{minHeight: 240}}/> : <>
                <Box sx={{px: 2, pt: 1.5}}>
                    <CmsFolderBreadcrumb root={this.root} path={path} onOpenFolder={this.open}/>
                </Box>
                <Box sx={{opacity: loading ? 0.5 : 1, transition: 'opacity .15s', pointerEvents: loading ? 'none' : 'auto'}}>
                    {folders.length + pages.length === 0 ?
                        <Typography sx={{p: 4, color: 'text.secondary', textAlign: 'center'}}>{_t('TypesContainer.noEntries')}</Typography> :
                        <TileGrid folders={folders} pages={pages} onOpenFolder={this.open}
                                  getPageUrl={getPageUrl} renderPreview={renderPreview}/>}
                </Box>
            </>}
        </Paper>
    }
}
