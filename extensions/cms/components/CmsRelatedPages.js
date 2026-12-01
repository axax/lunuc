import {Query} from '../../../client/middleware/graphql'
import React from 'react'
import {Box, Pagination, Stack} from 'ui/admin'
import {alpha} from '@mui/material/styles'
import LockOutlinedIcon from '@mui/icons-material/LockOutlined'
import {_t} from '../../../util/i18n.mjs'
import {relativeTime} from '../util/revisionUtil'
import SidebarSearch from './SidebarSearch'

/*
 * Pages of the same site (same first part of the slug): search (name, slug), sorted by slug,
 * the current page is marked. Thumbnails are loaded lazily, pages that are not public get no screenshot.
 */

const LIMIT = 12

// for the regex filter of the api: special characters escaped, spaces match anything
const toFilterRegex = (str) => str.trim().replace(/[.*+?^${}()|[\]\\=&]/g, '.').replace(/\s+/g, '.*')

// "Streule + Alder AG - Energieberatung" -> "Energieberatung" (the site name is in front of every page)
const shortName = (name) => {
    const i = name.indexOf(' - ')
    return i > 0 && i < name.length - 3 ? name.substring(i + 3) : name
}

const Thumbnail = React.memo(function Thumbnail({page}) {
    const [failed, setFailed] = React.useState(false)
    const box = {
        width: 56, height: 36, flexShrink: 0, borderRadius: 0.5, overflow: 'hidden',
        border: '1px solid', borderColor: 'divider', bgcolor: 'action.hover',
        display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'text.disabled'
    }
    if (!page.public) {
        return <Box sx={box} title={_t('CmsRelatedPages.notPublic')}><LockOutlinedIcon sx={{fontSize: 16}}/></Box>
    }
    if (failed) {
        return <Box sx={box}/>
    }
    const src = `/lunucapi/generate/png?url=/${page.slug}${encodeURI('?preview=true')}&width=1200&height=800&rwidth=120&rheight=80&cache=true&cacheExpire=${new Date(page.modifiedAt).getTime()}`
    return <Box sx={box}>
        <img src={src} loading="lazy" alt="" width={56} height={36} onError={() => setFailed(true)}
             style={{width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top'}}/>
    </Box>
})

export default function CmsRelatedPages(props) {
    const {_version, cmsPage, slug, history} = props

    const [page, setPage] = React.useState(1)
    const [search, setSearch] = React.useState('')
    const [query, setQuery] = React.useState('')
    // the last result stays visible while the next one is loading (no "Loading..." flicker)
    const lastData = React.useRef(null)

    React.useEffect(() => {
        const t = setTimeout(() => {
            setQuery(search)
            setPage(1)
        }, 250)
        return () => clearTimeout(t)
    }, [search])

    if (!cmsPage) {
        return null
    }

    const site = cmsPage.realSlug.split('/')[0]
    let filter = `(slug=~^${site}$ || slug=~^${site}/)`
    const term = toFilterRegex(query)
    if (term) {
        filter += ` && (name.${_app_.lang}=~${term} || slug=~${term})`
    }

    return <Box sx={{px: 1, pb: 1}}>
        <SidebarSearch value={search} onChange={setSearch} sx={{mb: 1}}
                       placeholder={_t('CmsRelatedPages.search')}/>
        <Query
            query={`query cmsPages($filter:String,$limit:Int,$page:Int,$sort:String,$_version:String){cmsPages(filter:$filter,limit:$limit,page:$page,sort:$sort,_version:$_version){total results{slug public modifiedAt name{${_app_.lang}}}}}`}
            fetchPolicy="cache-and-network"
            variables={{_version, limit: LIMIT, page, sort: 'slug asc', filter}}>
            {({loading, error, data}) => {
                if (error) return <Box sx={{fontSize: '0.8125rem', color: 'error.main'}}>{error.message}</Box>
                if (data && data.cmsPages) {
                    lastData.current = data
                }
                const shown = (data && data.cmsPages) ? data : lastData.current
                if (!shown) {
                    return <Box sx={{fontSize: '0.8125rem', color: 'text.secondary', px: 1}}>{_t('CmsRelatedPages.loading')}</Box>
                }
                const {results, total} = shown.cmsPages
                if (results.length === 0) {
                    return <Box sx={{fontSize: '0.8125rem', color: 'text.secondary', px: 1}}>
                        {query ? _t('CmsRelatedPages.noMatch') : _t('CmsViewEditorContainer.noRelatedPages')}
                    </Box>
                }
                const pageCount = Math.ceil(total / LIMIT)
                return <>
                    <Box sx={{opacity: loading ? 0.6 : 1, transition: 'opacity 150ms'}}>
                        {results.map(p => {
                            const isCurrent = p.slug === slug
                            const name = (p.name && p.name[_app_.lang]) || ''
                            const relSlug = p.slug === site ? '/' : p.slug.substring(site.length + 1)
                            return <Box key={p.slug}
                                        role="button" tabIndex={0}
                                        title={name + '\n/' + p.slug}
                                        onClick={() => !isCurrent && history.push(`/${p.slug}`)}
                                        onKeyDown={e => e.key === 'Enter' && !isCurrent && history.push(`/${p.slug}`)}
                                        sx={theme => ({
                                            display: 'flex', alignItems: 'center', gap: 1.25, px: 1, py: 0.625,
                                            borderRadius: 1, cursor: isCurrent ? 'default' : 'pointer',
                                            bgcolor: isCurrent ? alpha(theme.palette.primary.main, 0.12) : 'transparent',
                                            '&:hover': {bgcolor: isCurrent ? alpha(theme.palette.primary.main, 0.12) : 'action.hover'}
                                        })}>
                                <Thumbnail page={p}/>
                                <Box sx={{minWidth: 0, flex: 1, lineHeight: 1.35}}>
                                    <Box sx={{
                                        fontSize: '0.8125rem', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap', color: isCurrent ? 'primary.main' : 'text.primary'
                                    }}>{shortName(name) || relSlug}</Box>
                                    <Box sx={{
                                        fontSize: '0.75rem', color: 'text.secondary', display: 'flex', gap: 0.75,
                                        whiteSpace: 'nowrap', overflow: 'hidden'
                                    }}>
                                        <Box component="span" sx={{overflow: 'hidden', textOverflow: 'ellipsis'}}>{relSlug}</Box>
                                        {isCurrent ?
                                            <Box component="span" sx={{ml: 'auto', flexShrink: 0, color: 'primary.main'}}>{_t('CmsRelatedPages.current')}</Box> :
                                            p.modifiedAt && <Box component="span" sx={{ml: 'auto', flexShrink: 0, opacity: 0.8}}>{relativeTime(p.modifiedAt)}</Box>}
                                    </Box>
                                </Box>
                            </Box>
                        })}
                    </Box>
                    {pageCount > 1 && <Stack alignItems="center" sx={{mt: 1}}>
                        <Pagination size="small" siblingCount={0} page={page}
                                    onChange={(e, p) => setPage(p)}
                                    count={pageCount}/>
                    </Stack>}
                </>
            }}
        </Query>
    </Box>
}
