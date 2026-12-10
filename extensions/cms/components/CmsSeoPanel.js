import React, {useCallback, useEffect, useRef, useState} from 'react'
import styled from '@emotion/styled'
import {alpha} from '@mui/material/styles'
import {_t} from '../../../util/i18n.mjs'

/*
 SEO & GEO tab of the editor tools (CmsPageTools).
 Lazy loaded chunk, only used in the editor. Nothing here runs for visitors or while the tab is closed:
 the analysis starts when the tab is opened (and on "check again").

 The page is loaded once in a hidden iframe without editor (?preview=true), so the values are the ones of
 the rendered page (meta tags set by JavaScript included), like a search engine that runs JavaScript or the
 prerendered page for bots sees it. The html of the server (anonymous request) is fetched as well, to show which
 tags are only there after JavaScript ran. robots.txt, sitemap.xml and llms.txt are checked live.
 The iframe is removed as soon as the analysis is done.
*/

const TITLE_RANGE = [30, 60]
const DESCRIPTION_RANGE = [70, 160]
const LOAD_TIMEOUT = 15000
const SETTLE_INTERVAL = 300
// the content of the page can come after the load event (data of the page, scripts)
const MIN_WAIT = 1200
const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'anthropic-ai', 'PerplexityBot', 'Google-Extended', 'CCBot', 'Applebot-Extended']

const t = (key, vars) => _t('CmsSeoPanel.' + key, vars)

const StyledRoot = styled('div')(({theme}) => ({
    padding: theme.spacing(1.5, 2, 3, 2),
    fontSize: '0.8125rem',
    color: theme.palette.text.primary
}))

const StyledToolbar = styled('div')(({theme}) => ({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1.5),
    marginBottom: theme.spacing(1.5),
    color: theme.palette.text.secondary,
    '& button': {
        fontFamily: 'inherit',
        fontSize: '0.75rem',
        fontWeight: 600,
        cursor: 'pointer',
        border: `1px solid ${theme.palette.divider}`,
        borderRadius: 6,
        padding: '3px 10px',
        background: theme.palette.background.default,
        color: theme.palette.text.primary,
        '&:disabled': {opacity: 0.5, cursor: 'default'}
    }
}))

const StyledGrid = styled('div')({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))',
    gap: 16,
    alignItems: 'start'
})

const StyledSection = styled('section')(({theme}) => ({
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: 8,
    padding: theme.spacing(1.5, 2),
    background: theme.palette.background.paper,
    minWidth: 0,
    '& h3': {margin: '0 0 4px 0', fontSize: '0.875rem', fontWeight: 700},
    '& > p': {margin: '0 0 10px 0', color: theme.palette.text.secondary, fontSize: '0.75rem'}
}))

const StyledRows = styled('dl')({
    display: 'grid',
    gridTemplateColumns: 'minmax(110px, max-content) 1fr',
    columnGap: 16,
    rowGap: 6,
    margin: 0,
    '& dt': {opacity: 0.7},
    '& dd': {margin: 0, overflowWrap: 'anywhere'}
})

const COLORS = {
    ok: (theme) => theme.palette.success.main,
    warn: (theme) => theme.palette.warning.main,
    bad: (theme) => theme.palette.error.main,
    info: (theme) => theme.palette.text.secondary
}

const StyledStatus = styled('span', {
    shouldForwardProp: (prop) => prop !== 'status'
})(({theme, status}) => ({
    color: COLORS[status] ? COLORS[status](theme) : 'inherit',
    fontWeight: status === 'info' ? 400 : 600
}))

const StyledHint = styled('span')(({theme}) => ({
    display: 'inline-block',
    marginLeft: 6,
    padding: '0 6px',
    borderRadius: 4,
    fontSize: '0.6875rem',
    background: alpha(theme.palette.warning.main, 0.15),
    color: theme.palette.warning.dark
}))

const StyledPre = styled('pre')(({theme}) => ({
    margin: '8px 0 0 0',
    padding: theme.spacing(1),
    maxHeight: 260,
    overflow: 'auto',
    fontFamily: '"SFMono-Regular", "Menlo", "Consolas", monospace',
    fontSize: '0.75rem',
    lineHeight: 1.5,
    whiteSpace: 'pre',
    background: theme.palette.background.default,
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: 6
}))

const StyledTypes = styled('div')({
    marginBottom: 6,
    '& b': {display: 'block'},
    '& span': {opacity: 0.7}
})

const lengthStatus = (len, [min, max]) => !len ? 'bad' : (len < min || len > max ? 'warn' : 'ok')

const metaContent = (doc, selector) => {
    const el = doc.querySelector(selector)
    return el ? (el.getAttribute('content') || '').trim() : ''
}

const absoluteUrl = (href, base) => {
    try {
        return new URL(href, base).href
    } catch (e) {
        return href
    }
}

// all JSON-LD blocks, @graph and arrays are split into single entries
const readJsonLd = (doc) => {
    const items = [], errors = []
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((script, index) => {
        try {
            const json = JSON.parse(script.textContent)
            const list = Array.isArray(json) ? json : (json && Array.isArray(json['@graph']) ? json['@graph'].map(e => ({'@context': json['@context'], ...e})) : [json])
            list.forEach(entry => entry && typeof entry === 'object' && items.push(entry))
        } catch (e) {
            errors.push({index: index + 1, message: e.message})
        }
    })
    return {items, errors}
}

// what search engines read from the document
const analyzeDocument = (doc, baseUrl) => {
    const title = (doc.title || '').trim()
    const canonicalEl = doc.querySelector('link[rel="canonical"]')
    const images = Array.from(doc.querySelectorAll('body img'))
    const og = Array.from(doc.querySelectorAll('meta[property^="og:"], meta[name^="og:"]')).map(el => ({
        key: el.getAttribute('property') || el.getAttribute('name'),
        value: el.getAttribute('content') || ''
    }))
    const twitter = Array.from(doc.querySelectorAll('meta[name^="twitter:"], meta[property^="twitter:"]')).map(el => ({
        key: el.getAttribute('name') || el.getAttribute('property'),
        value: el.getAttribute('content') || ''
    }))
    return {
        title,
        description: metaContent(doc, 'meta[name="description"]'),
        canonical: canonicalEl ? absoluteUrl(canonicalEl.getAttribute('href'), baseUrl) : '',
        robots: metaContent(doc, 'meta[name="robots"]'),
        googlebot: metaContent(doc, 'meta[name="googlebot"]'),
        lang: doc.documentElement.getAttribute('lang') || '',
        hreflang: Array.from(doc.querySelectorAll('link[rel="alternate"][hreflang]')).map(el => ({
            lang: el.getAttribute('hreflang'),
            href: absoluteUrl(el.getAttribute('href'), baseUrl)
        })),
        h1: Array.from(doc.querySelectorAll('body h1')).map(el => (el.textContent || '').trim().replace(/\s+/g, ' ')),
        imageCount: images.length,
        imagesWithoutAlt: images.filter(img => !img.hasAttribute('alt')).map(img => img.currentSrc || img.getAttribute('src') || ''),
        imagesDecorative: images.filter(img => img.getAttribute('alt') === '').length,
        og,
        twitter,
        jsonLd: readJsonLd(doc)
    }
}

// loads the page without editor in a hidden iframe and waits until the dom does not change anymore
const loadRenderedDocument = (url, control) => new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.setAttribute('tabindex', '-1')
    iframe.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:900px;border:0;visibility:hidden;pointer-events:none'

    let done = false, pollTimer
    const cleanup = () => {
        done = true
        clearTimeout(pollTimer)
        clearTimeout(timeout)
        // remove it, the page in it keeps running otherwise
        setTimeout(() => iframe.remove(), 0)
    }
    const finish = () => {
        if (done) return
        try {
            const result = analyzeDocument(iframe.contentDocument, url)
            cleanup()
            resolve(result)
        } catch (e) {
            cleanup()
            reject(e)
        }
    }
    const timeout = setTimeout(finish, LOAD_TIMEOUT)
    // tab closed or other page: stop the hidden page at once
    control.cancel = () => {
        if (!done) {
            cleanup()
            reject(new Error('cancelled'))
        }
    }

    iframe.addEventListener('load', () => {
        let lastCount = -1, stable = 0
        const loadedAt = Date.now()
        const poll = () => {
            if (done) return
            let count = 0
            try {
                count = iframe.contentDocument.getElementsByTagName('*').length
            } catch (e) {
                // other origin (redirect), nothing to read
                cleanup()
                reject(e)
                return
            }
            stable = count === lastCount ? stable + 1 : 0
            lastCount = count
            if (stable >= 3 && Date.now() - loadedAt >= MIN_WAIT) {
                finish()
            } else {
                pollTimer = setTimeout(poll, SETTLE_INTERVAL)
            }
        }
        poll()
    })
    iframe.src = url
    document.body.appendChild(iframe)
})

const fetchText = async (url, options) => {
    const response = await fetch(url, {credentials: 'omit', cache: 'no-store', redirect: 'follow', ...options})
    const text = response.ok ? await response.text() : ''
    return {status: response.status, ok: response.ok, contentType: response.headers.get('content-type') || '', text}
}

// the spa answers unknown paths with the html of the app
const isHtml = ({contentType, text}) => /html/i.test(contentType) || /^\s*</.test(text) && /<html|<!doctype html/i.test(text.substring(0, 500))

const parseRobots = (text) => {
    const groups = []
    let current = null, lastWasAgent = false
    const sitemaps = []
    text.split(/\r?\n/).forEach(rawLine => {
        const line = rawLine.replace(/#.*/, '').trim()
        const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/)
        if (!match) return
        const field = match[1].toLowerCase(), value = match[2].trim()
        if (field === 'user-agent') {
            if (!lastWasAgent || !current) {
                current = {agents: [], disallow: [], allow: []}
                groups.push(current)
            }
            current.agents.push(value.toLowerCase())
            lastWasAgent = true
            return
        }
        lastWasAgent = false
        if (field === 'sitemap') {
            sitemaps.push(value)
        } else if (current && field === 'disallow') {
            current.disallow.push(value)
        } else if (current && field === 'allow') {
            current.allow.push(value)
        }
    })
    const blocksAll = (agent) => {
        const group = groups.find(g => g.agents.includes(agent.toLowerCase())) || groups.find(g => g.agents.includes('*'))
        return !!group && group.disallow.includes('/') && !group.allow.includes('/')
    }
    return {
        sitemaps,
        blocksEverything: blocksAll('*'),
        blockedAiBots: AI_BOTS.filter(bot => blocksAll(bot))
    }
}

const checkSiteFiles = async (origin) => {
    const check = async (path) => {
        try {
            return await fetchText(origin + path)
        } catch (e) {
            return {status: 0, ok: false, text: '', error: e.message}
        }
    }
    const [robots, sitemap, llms] = await Promise.all([check('/robots.txt'), check('/sitemap.xml'), check('/llms.txt')])

    const files = {}
    files.robots = robots.ok && !isHtml(robots) ? {found: true, ...parseRobots(robots.text)} : {found: false, status: robots.status}
    if (sitemap.ok && /<(urlset|sitemapindex)\b/i.test(sitemap.text)) {
        files.sitemap = {found: true, index: /<sitemapindex\b/i.test(sitemap.text), urls: (sitemap.text.match(/<loc>/gi) || []).length}
    } else {
        files.sitemap = {found: false, status: sitemap.status}
    }
    files.llms = llms.ok && !isHtml(llms) && llms.text.trim() ? {found: true, lines: llms.text.trim().split(/\r?\n/).length} : {found: false, status: llms.status}
    return files
}

const pageUrls = () => {
    const url = new URL(window.location.href)
    url.hash = ''
    // parameters of the editor are not part of the page
    url.searchParams.delete('preview')
    url.searchParams.delete('_ts')
    const publicUrl = url.href
    url.searchParams.set('preview', 'true')
    return {publicUrl, previewUrl: url.href}
}

const Row = ({label, children}) => <><dt>{label}</dt>
    <dd>{children}</dd>
</>

const Status = ({status, children}) => <StyledStatus status={status}>{children}</StyledStatus>

const OnlyJs = ({show}) => show ? <StyledHint title={t('onlyJsHint')}>{t('onlyJs')}</StyledHint> : null

const lengthText = (len, range) => t('length', {len, min: range[0], max: range[1]})

const typesOf = (item) => [].concat(item['@type'] || '?').join(', ')

function SearchResultSection({data, server}) {
    const robots = data.robots || ''
    const noindex = /noindex/i.test(robots) || /noindex/i.test(data.googlebot)
    const missingAlt = data.imagesWithoutAlt.length
    return <StyledSection>
        <h3>{t('search.title')}</h3>
        <p>{t('search.text')}</p>
        <StyledRows>
            <Row label={t('title')}>
                {data.title ? <>{data.title} · </> : null}
                <Status status={lengthStatus(data.title.length, TITLE_RANGE)}>
                    {data.title ? lengthText(data.title.length, TITLE_RANGE) : t('missing')}
                </Status>
                <OnlyJs show={server && data.title && !server.title}/>
            </Row>
            <Row label={t('description')}>
                {data.description ? <>{data.description} · </> : null}
                <Status status={lengthStatus(data.description.length, DESCRIPTION_RANGE)}>
                    {data.description ? lengthText(data.description.length, DESCRIPTION_RANGE) : t('missing')}
                </Status>
                <OnlyJs show={server && data.description && !server.description}/>
            </Row>
            <Row label={t('canonical')}>
                {data.canonical || <Status status="warn">{t('none')}</Status>}
                <OnlyJs show={server && data.canonical && !server.canonical}/>
            </Row>
            <Row label={t('robots')}>
                {robots ? <Status status={noindex ? 'bad' : 'ok'}>{robots}</Status> :
                    <Status status="ok">{t('robotsDefault')}</Status>}
                {data.googlebot ? <div>googlebot: {data.googlebot}</div> : null}
            </Row>
            <Row label={t('language')}>
                {data.lang || <Status status="warn">{t('none')}</Status>}
            </Row>
            <Row label={t('hreflang')}>
                {data.hreflang.length ? data.hreflang.map((h, i) => <div key={i}>{h.lang} → {h.href}</div>) :
                    <Status status="info">{t('none')}</Status>}
            </Row>
            <Row label={t('h1')}>
                <Status status={data.h1.length === 1 ? 'ok' : (data.h1.length ? 'warn' : 'bad')}>{data.h1.length}</Status>
                {data.h1.map((text, i) => <div key={i} style={{opacity: 0.7}}>{text || '—'}</div>)}
            </Row>
            <Row label={t('imagesAlt')}>
                <Status status={missingAlt ? 'warn' : 'ok'}>
                    {t('imagesAltValue', {missing: missingAlt, total: data.imageCount})}
                </Status>
                {data.imagesDecorative ? <div style={{opacity: 0.7}}>{t('imagesDecorative', {count: data.imagesDecorative})}</div> : null}
                {data.imagesWithoutAlt.slice(0, 10).map((src, i) => <div key={i} style={{opacity: 0.7}}>{src}</div>)}
            </Row>
        </StyledRows>
    </StyledSection>
}

function LinkPreviewSection({data, server}) {
    const serverKeys = server ? server.og.map(e => e.key) : null
    return <StyledSection>
        <h3>{t('og.title')}</h3>
        <p>{t('og.text')}</p>
        <StyledRows>
            {['og:title', 'og:description', 'og:image'].filter(key => !data.og.some(e => e.key === key)).map(key =>
                <Row key={key} label={key}><Status status="warn">{t('missing')}</Status></Row>)}
            {data.og.map((entry, i) => <Row key={i} label={entry.key}>
                {entry.key === 'og:image' && entry.value ?
                    <div><img src={entry.value} alt="" style={{maxWidth: 240, maxHeight: 126, display: 'block', marginBottom: 4, borderRadius: 4}}/></div> : null}
                {entry.value}
                <OnlyJs show={serverKeys && !serverKeys.includes(entry.key)}/>
            </Row>)}
            {data.twitter.map((entry, i) => <Row key={'tw' + i} label={entry.key}>{entry.value}</Row>)}
        </StyledRows>
    </StyledSection>
}

function StructuredDataSection({data, server}) {
    const {items, errors} = data.jsonLd
    const [showRaw, setShowRaw] = useState(false)
    return <StyledSection>
        <h3>{t('ld.title')}</h3>
        <p>{t('ld.text')}</p>
        {!items.length && !errors.length && <Status status="warn">{t('ld.none')}</Status>}
        {items.map((item, i) => <StyledTypes key={i}>
            <b>{typesOf(item)}</b>
            <span>{Object.keys(item).filter(k => k.charAt(0) !== '@').sort().join(', ') || '—'}</span>
        </StyledTypes>)}
        {errors.map(e => <div key={e.index}><Status status="bad">{t('ld.error', {index: e.index, message: e.message})}</Status></div>)}
        {server && items.length > 0 && server.jsonLd.items.length < items.length &&
            <div><StyledHint>{t('onlyJs')}</StyledHint> {t('ld.onlyJs', {count: items.length - server.jsonLd.items.length})}</div>}
        {items.length > 0 && <StyledToolbar style={{marginTop: 8, marginBottom: 0}}>
            <button type="button" onClick={() => setShowRaw(!showRaw)}>{showRaw ? t('ld.hideRaw') : t('ld.showRaw')}</button>
        </StyledToolbar>}
        {showRaw && items.map((item, i) => <StyledPre key={i}>{JSON.stringify(item, null, 1)}</StyledPre>)}
    </StyledSection>
}

function SiteFilesSection({files, origin, canonicalOrigin}) {
    return <StyledSection>
        <h3>{t('files.title')}</h3>
        <p>{t('files.text', {origin})}</p>
        {canonicalOrigin && canonicalOrigin !== origin &&
            <p><Status status="warn">{t('files.otherOrigin', {origin: canonicalOrigin})}</Status></p>}
        {!files ? <Status status="info">{t('loading')}</Status> : <StyledRows>
            <Row label="/robots.txt">
                {files.robots.found ? <>
                    <Status status={files.robots.blocksEverything ? 'bad' : 'ok'}>
                        {files.robots.blocksEverything ? t('files.robotsBlocksAll') : t('files.found')}
                    </Status>
                    {files.robots.sitemaps.length ? files.robots.sitemaps.map((s, i) => <div key={i} style={{opacity: 0.7}}>Sitemap: {s}</div>) :
                        <div><Status status="warn">{t('files.robotsNoSitemap')}</Status></div>}
                    {files.robots.blockedAiBots.length > 0 &&
                        <div><Status status="warn">{t('files.robotsAiBlocked', {bots: files.robots.blockedAiBots.join(', ')})}</Status></div>}
                </> : <Status status="bad">{t('missing')}</Status>}
            </Row>
            <Row label="/sitemap.xml">
                {files.sitemap.found ?
                    <Status status="ok">{t(files.sitemap.index ? 'files.sitemapIndex' : 'files.sitemapUrls', {count: files.sitemap.urls})}</Status> :
                    <Status status="bad">{t('missing')}</Status>}
            </Row>
            <Row label="/llms.txt">
                {files.llms.found ? <Status status="ok">{t('files.llmsFound', {count: files.llms.lines})}</Status> :
                    <Status status="info">{t('files.llmsMissing')}</Status>}
            </Row>
        </StyledRows>}
    </StyledSection>
}

export default function CmsSeoPanel({slug}) {
    const [state, setState] = useState({loading: true})
    const runRef = useRef(0)
    const loadControlRef = useRef({})

    const run = useCallback(async () => {
        const runId = ++runRef.current
        loadControlRef.current.cancel && loadControlRef.current.cancel()
        const control = loadControlRef.current = {}
        const {publicUrl, previewUrl} = pageUrls()
        const origin = window.location.origin
        setState({loading: true})

        // all three in parallel, each one fails on its own
        const filesPromise = checkSiteFiles(origin).catch(() => null)
        const serverPromise = fetchText(publicUrl).then(res => {
            if (!res.ok || !res.text) return null
            return analyzeDocument(new DOMParser().parseFromString(res.text, 'text/html'), publicUrl)
        }).catch(() => null)

        let rendered = null, error = null
        try {
            rendered = await loadRenderedDocument(previewUrl, control)
        } catch (e) {
            error = e.message || String(e)
        }
        if (runId !== runRef.current) return

        const server = await serverPromise
        if (runId !== runRef.current) return
        setState({loading: false, rendered, server, error, origin, files: undefined, checkedAt: new Date()})

        const files = await filesPromise
        if (runId !== runRef.current) return
        setState(prev => ({...prev, files}))
    }, [])

    useEffect(() => {
        run()
        return () => {
            // a running analysis of an old page is ignored
            runRef.current++
            loadControlRef.current.cancel && loadControlRef.current.cancel()
        }
    }, [slug])

    const {loading, rendered, server, error, origin, files, checkedAt} = state
    let canonicalOrigin = null
    if (rendered && rendered.canonical) {
        try {
            canonicalOrigin = new URL(rendered.canonical).origin
        } catch (e) {
        }
    }

    return <StyledRoot>
        <StyledToolbar>
            <button type="button" disabled={loading} onClick={run}>{t('recheck')}</button>
            <span>{loading ? t('loading') : (checkedAt ? t('checkedAt', {time: checkedAt.toLocaleTimeString()}) : '')}</span>
            {!loading && server === null && <span>{t('noServerHtml')}</span>}
        </StyledToolbar>
        {error && <Status status="bad">{t('error', {message: error})}</Status>}
        {!loading && rendered && <StyledGrid>
            <SearchResultSection data={rendered} server={server}/>
            <LinkPreviewSection data={rendered} server={server}/>
            <StructuredDataSection data={rendered} server={server}/>
            <SiteFilesSection files={files} origin={origin} canonicalOrigin={canonicalOrigin}/>
        </StyledGrid>}
    </StyledRoot>
}
