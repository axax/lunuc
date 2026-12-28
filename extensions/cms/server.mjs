import {ObjectId} from 'mongodb'
import genSchema from './gensrc/schema.mjs'
import schema from './schema/index.mjs'
import resolver from './resolver/index.mjs'
import Hook from '../../util/hook.cjs'
import Cache from '../../util/cache.mjs'
import {deepMergeToFirst} from '../../util/deepMerge.mjs'
import {
    CAPABILITY_VIEW_CMS_EDITOR,
    CAPABILITY_MANAGE_CMS_PAGES,
    CAPABILITY_MANAGE_CMS_CONTENT,
    CAPABILITY_MANAGE_CMS_TEMPLATE, CAPABILITY_MANAGE_CMS_ELEMENTS, CAPABILITY_CMS_PAGE_FILES,
    CAPABILITY_MANAGE_CMS_SERVER_CODE
} from './constants/index.mjs'
import {addVersionedTrigger} from '../../api/subscription.mjs'
import {getCurrentVersion} from '../../api/util/versionOverlay.mjs'
import {cleanMailContext} from '../../util/mailContext.mjs'
import renderReact from './renderReact.mjs'
import {renderIsolated, compareIsolated, logIsolatedResult} from './util/isolatedRender.mjs'
import {removeTemplateErrors} from './util/templateError.mjs'
import {getHostFromHeaders} from '../../util/host.mjs'
import {getCmsPage, getCmsPageCacheClearKeys} from './util/cmsPage.mjs'
import {resolveData} from './util/dataResolver.mjs'
import {registerTypeFiles} from '../../api/util/typeFiles.mjs'
import {cmsPageTypeFilesHandler} from './util/cmsPageFilesServer.mjs'
import {migratePageExtensions} from './util/migratePageExtensions.mjs'
import {normalizePageExtensions} from './util/pageExtensions.mjs'
import {registerCmsPageWriteCheck} from './util/serverCodeAccess.mjs'
import {PAGE_APP_MANIFEST_PATH, PAGE_APPS_PATH, getPageApp, createPageAppManifest} from './util/pageApp.mjs'

// pages are part of the export / import of all data (/admin/system)
registerTypeFiles('CmsPage', cmsPageTypeFilesHandler)

// code fields of a page: the same rights for every way of writing (admin, MCP / AI, cli import, clone)
registerCmsPageWriteCheck()

const PORT = (process.env.PORT || 3000)

// a version of the data (staging) was applied to live or discarded: the cached pages are outdated
// (rare, so the whole page cache - all namespaces)
const clearPageCacheOf = collections => {
    if (collections.includes('CmsPage')) {
        Cache.clearStartWith('cmsPage-')
    }
}
// a page changed in a version of the data (staging) is not announced to the editors of live
addVersionedTrigger('cmsPageChanged')

// staging overview (admin): links to a page live and in the version (/@version/slug)
Hook.on('dataVersionEntries', ({version, collection, entries}) => {
    if (collection !== 'CmsPage') return
    entries.forEach(entry => {
        const slug = (entry.doc || entry.live || {}).slug
        if (typeof slug !== 'string') return
        if (entry.live) entry.url = '/' + slug
        if (entry.doc) entry.previewUrl = '/@' + version + '/' + slug
    })
})

Hook.on('dataVersionApplied', ({applied}) => clearPageCacheOf(applied.map(a => a.collection)))
Hook.on('dataVersionReset', ({collections}) => clearPageCacheOf(collections))

// Hook to add mongodb resolver
// imported pages (Types > CmsPage > Import): the cached versions are outdated
Hook.on('SystemAfterCollectionImport', ({collection}) => {
    if (collection === 'CmsPage') {
        Cache.clearStartWith('cmsPage-')
    }
})

// a page was written (editor, an AI over MCP, a script, import) or deleted: the cached versions are outdated.
// The other servers with the same database notice it a bit later (util/cachedPageCheck.mjs)
const clearCachedPages = slugs => Cache.clearStartWith(slugs.flatMap(slug =>
    getCmsPageCacheClearKeys({_version: getCurrentVersion(), slug})))

Hook.on(['typeCreated_CmsPage', 'typeCloned_CmsPage', 'typeUpdated_CmsPage'], async ({db, result: {_id, slug}}) => {
    if (slug === undefined) {
        // an update only contains the written fields
        const page = await db.collection('CmsPage').findOne({_id: new ObjectId(_id)}, {projection: {slug: 1}}).catch(() => null)
        slug = page ? page.slug : undefined
    }
    if (slug !== undefined) {
        clearCachedPages([slug])
    }
})
Hook.on('typeDeleted_CmsPage', ({deletedDocuments}) => clearCachedPages(deletedDocuments.map(page => page.slug)))

// PageExtensions-<slug> (KeyValueGlobal) -> field pageExtensions of the page. Only finds something once
Hook.on('dbready', ({db}) => {
    migratePageExtensions(db).catch(e => console.error('migratePageExtensions', e))
})

// the same for every way of writing (editor, MCP / AI, import)
Hook.on(['typeBeforeCreate', 'typeBeforeUpdate'], ({type, data}) => {
    if (type === 'CmsPage') {
        normalizePageExtensions(data)
    }
})

// manifest of a page with app settings ("Als App installieren" in the editor), see util/pageApp.mjs.
// Only the app values (name, icon, color) are returned
Hook.on('appready', ({app, db}) => {
    if (!app) {
        return
    }
    app.get(PAGE_APP_MANIFEST_PATH, async (req, res) => {
        const slug = typeof req.query.slug === 'string' ? req.query.slug : ''
        if (slug.length > 500) {
            res.status(400).end()
            return
        }
        try {
            const page = await db.collection('CmsPage').findOne({slug}, {projection: {'pageExtensions.pwa': 1}})
            const pwa = page && getPageApp(page.pageExtensions)
            if (!pwa) {
                res.status(404).end()
                return
            }
            res.set({
                'Content-Type': 'application/manifest+json; charset=utf-8',
                'Cache-Control': 'no-cache'
            })
            res.send(JSON.stringify(createPageAppManifest(pwa, slug)))
        } catch (error) {
            console.error('page app manifest', error)
            res.status(500).end()
        }
    })
    // {slug: pwa} of all pages with app settings, for the html of the web server. Few entries
    app.get(PAGE_APPS_PATH, async (req, res) => {
        try {
            // the html of editors waits for this list: $gt '' uses the sparse index on pageExtensions.pwa.name
            // (build.json), only the pages with an app are read
            const pages = await db.collection('CmsPage').find(
                {'pageExtensions.pwa.name': {$gt: ''}},
                {projection: {slug: 1, 'pageExtensions.pwa': 1}}).toArray()
            const pageApps = {}
            for (const page of pages) {
                pageApps[page.slug || ''] = page.pageExtensions.pwa
            }
            res.set({'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache'})
            res.send(JSON.stringify(pageApps))
        } catch (error) {
            console.error('page apps', error)
            res.status(500).end()
        }
    })
})

// the web server preloads the page data also for logged in users, but not in the editor (other data,
// edit mode) -> it must know from the token whether the user sees the editor (server/util/file.mjs)
Hook.on('tokenPayload', ({payload, user}) => {
    const capabilities = user.role && user.role.capabilities
    payload.cmsEditor = !!(capabilities && capabilities.indexOf(CAPABILITY_VIEW_CMS_EDITOR) >= 0)
})

Hook.on('resolver', ({db, resolvers}) => {
    deepMergeToFirst(resolvers, resolver(db))
})

// Hook to add mongodb schema
Hook.on('schema', ({schemas}) => {
    schemas.push(schema)
    schemas.push(genSchema)
})

// Hook to add or modify user roles
Hook.on('createUserRoles', ({userRoles}) => {
    userRoles.forEach(userRole => {
        if (['administrator', 'editor', 'developer'].indexOf(userRole.name) >= 0) {
            console.log(`Add capabilities ${CAPABILITY_VIEW_CMS_EDITOR}, ${CAPABILITY_MANAGE_CMS_PAGES},${CAPABILITY_MANAGE_CMS_TEMPLATE} and ${CAPABILITY_MANAGE_CMS_CONTENT} for user role "${userRole.name}"`)
            userRole.capabilities.push(CAPABILITY_VIEW_CMS_EDITOR, CAPABILITY_MANAGE_CMS_PAGES, CAPABILITY_MANAGE_CMS_CONTENT, CAPABILITY_MANAGE_CMS_TEMPLATE, CAPABILITY_MANAGE_CMS_ELEMENTS, CAPABILITY_CMS_PAGE_FILES)
            if (userRole.name !== 'editor') {
                // serverScript / dataResolver: administrator and developer (only on the pages they may edit:
                // without manage_other_users the developer only changes own pages and pages of his groups)
                userRole.capabilities.push(CAPABILITY_MANAGE_CMS_SERVER_CODE)
            }
        }else if( userRole.name === 'author'){
            console.log(`Add capability ${CAPABILITY_VIEW_CMS_EDITOR}, ${CAPABILITY_MANAGE_CMS_CONTENT} and ${CAPABILITY_MANAGE_CMS_PAGES} for user role "${userRole.name}"`)
            // export / import as files (ZIP), e.g. to edit pages with an AI assistant
            userRole.capabilities.push(CAPABILITY_VIEW_CMS_EDITOR, CAPABILITY_MANAGE_CMS_CONTENT, CAPABILITY_MANAGE_CMS_PAGES, CAPABILITY_MANAGE_CMS_ELEMENTS, CAPABILITY_CMS_PAGE_FILES)
        }else if( userRole.name === 'contributor'){
            console.log(`Add capability ${CAPABILITY_VIEW_CMS_EDITOR}, ${CAPABILITY_MANAGE_CMS_CONTENT} for user role "${userRole.name}"`)
            userRole.capabilities.push(CAPABILITY_VIEW_CMS_EDITOR, CAPABILITY_MANAGE_CMS_CONTENT)
        }
    })
})


/*
 Mail templates (sendMail with slug): every editor can change them and every visitor can trigger them, so
 their code should not run in the server process. LUNUC_ISOLATED_MAIL_RENDER:
   off            renderReact in node only
   shadow (default) renderReact in node is sent; the isolated chrome renders as well and the difference is
                  logged ("isolatedRender <slug>: identical / DIFFERENT") - to check before switching on
   on             only the isolated chrome (util/isolatedRender.mjs), no fallback to node
 renderInfo.renderer tells sendMail which one was used (mail header X-Lunuc-Renderer)

 The error text of a page is never sent: if the template itself or its layout fails, the renderer throws (sendMail:
 no mail, Log entry). If only an included element fails, the mail is sent without it (e.g. the mail of an order must
 not get lost) and the error is logged.
 */
const ISOLATED_MAIL_RENDER = process.env.LUNUC_ISOLATED_MAIL_RENDER || 'shadow'

Hook.on('cmsTemplateRenderer', async ({db, context, body, slug, recipient, subject, req, renderInfo = {}}) => {
    let cmsPages = await getCmsPage({db, context, slug, checkHostrules: false, ignorePublicState: true})
    if (!cmsPages.results || cmsPages.results.length === 0) {
        throw new Error(`Template ${slug} doesn't exist`)
    }
    let mailContext = {}
    if( body ) {
        if(body.constructor === Object){
            mailContext = body
        }else {
            try {
                // JSON text = data, often of a visitor. Elements and code: only in an object of server code (above)
                mailContext = cleanMailContext(JSON.parse(body))
            } catch (e) {
                throw new Error(`Error in body: ${e.message}`)
                mailContext = {}
            }
        }
    }
    const scope = {page: {slug, lang: context.lang}, props: {context:mailContext}}
    const {template, script, dataResolver, style} = cmsPages.results[0]
    const {resolvedData} = await resolveData({db, context, req, dataResolver, scope})
    if (resolvedData.error) {
        // the page would only show this error. " -> scope=..." is cut off: data of the mail, e.g. tokens
        throw new Error(`Error in template: ${slug}: dataResolver: ${String(resolvedData.error).split(' -> scope=')[0]}`)
    }

    const toMailHtml = (html) => {
        const {html: mailHtml, errors, empty} = removeTemplateErrors(html)
        if (empty) {
            throw new Error(errors.join(', '))
        }
        if (errors.length > 0) {
            Hook.call('OnMailError', {
                db, context, error: new Error(`Mail is sent without the failed element: ${errors.join(', ')}`), location: 'sendMail',
                meta: {slug, to: String(recipient), subject, incomplete: true}
            })
        }
        return mailHtml
    }

    const renderProps = {req, template, script, style, slug, mailContext, resolvedData, context}
    if (ISOLATED_MAIL_RENDER === 'on') {
        renderInfo.renderer = 'chrome'
        try {
            return toMailHtml(await renderIsolated(renderProps))
        } catch (e) {
            throw new Error(`Error in template: ${e.message}`)
        }
    }
    renderInfo.renderer = 'node'
    let html, mailHtml
    try {
        html = await renderReact(renderProps)
        mailHtml = toMailHtml(html)
    } catch (e) {
        throw new Error(`Error in template: ${e.message}`)
    }
    if (ISOLATED_MAIL_RENDER === 'shadow') {
        // not awaited: the mail doesn't wait for it
        const host = getHostFromHeaders(req && req.headers) || ''
        renderIsolated(renderProps)
            .then(isolatedHtml => {
                const result = compareIsolated(slug, html, isolatedHtml)
                if (result.identical) return
                return logIsolatedResult(db, {
                    type: 'mailRenderDifferent', slug, host,
                    message: `Mail template ${slug}: isolated rendering DIFFERENT at char ${result.at}`,
                    meta: result
                })
            })
            .catch(e => {
                console.warn(`isolatedRender ${slug}: FAILED ${e.message}`)
                return logIsolatedResult(db, {
                    type: 'mailRenderFailed', slug, host,
                    message: `Mail template ${slug}: isolated rendering FAILED: ${e.message}`,
                    meta: {error: e.message}
                })
            })
    }
    return mailHtml
    return body

})
