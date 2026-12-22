import React from 'react'
import Hook from 'util/hook.cjs'
import config from 'gen/config-client'

const {ADMIN_BASE_URL} = config
import {
    CAPABILITY_VIEW_CMS_EDITOR,
    CAPABILITY_MANAGE_CMS_PAGES,
    CAPABILITY_MANAGE_CMS_TEMPLATE,
    CAPABILITY_MANAGE_CMS_CONTENT, CAPABILITY_MANAGE_CMS_ELEMENTS, CAPABILITY_CMS_PAGE_FILES
} from './constants/index.mjs'
import {lazy} from 'client/components/Async'
import CmsViewContainer from './containers/CmsViewContainer'
import JsonDom from './components/JsonDom'
import {render} from 'react-dom'
import {removePrettyUrlPart} from './util/cmsView.mjs'

const TypesContainer = lazy(() => import(/* webpackChunkName: "admin" */ '../../client/containers/TypesContainer'))

// only for previews (JsonDomIFrame) of pages that use admin components
const PreviewLayout = lazy(() => import(/* webpackChunkName: "admin" */ './components/PreviewLayout'), {asyncKey: 'PreviewLayout'})

// Extend Util to use in template
/*Util.xx = () => {
    return 'yy'
}*/


export default () => {

    if(!_app_.JsonDom){
        _app_.JsonDom = {}
    }
    // templates can check for the component (e.g. the Jahresbericht falls back to the plain content on
    // systems where the client was built without it)
    _app_.JsonDom.hasGenericDataContent = true

    // adminComponents: the page uses components of the admin (loaded before the page is rendered)
    _app_.JsonDom.render = ({adminComponents, ...props}) =>{
        const content = <JsonDom {...props}/>
        render(
            adminComponents ? <PreviewLayout>{content}</PreviewLayout> : content,
            document.body
        )
    }

    // Hook to add user capabilities
    Hook.on('userCapabilities', ({capabilities}) => {
        capabilities.push(CAPABILITY_VIEW_CMS_EDITOR, CAPABILITY_MANAGE_CMS_PAGES, CAPABILITY_MANAGE_CMS_TEMPLATE, CAPABILITY_MANAGE_CMS_CONTENT, CAPABILITY_MANAGE_CMS_ELEMENTS, CAPABILITY_CMS_PAGE_FILES)
    })

    // own error page of the site (hostrule.page404, see server/util/file.mjs and client/components/routing/Routes.js)
    Hook.on('Render404', ({result, location, history}) => {
        if (_app_.page404) {
            // own key: otherwise React reuses this instance for the next page (same component type at
            // the same place) and keeps showing the 404 page after a click on a link
            result.component = <CmsViewContainer key="page404" slug={_app_.page404} location={location} history={history}
                                                 user={_app_.user} editMode={false}/>
        }
    })

    // add routes
    Hook.on('Routes', ({routes, container}) => {
        routes.push({
            private: true,
            exact: true,
            path: ADMIN_BASE_URL + '/cms/:page*',
            layout:'base',
            keyValues: ['TypesContainerSettings'],
            component: (p) => {
                _app_._cmsLastSearch = decodeURI(p.location.search)
                return <TypesContainer baseUrl={ADMIN_BASE_URL + "/cms/"} fixType="CmsPage"
                                       title="Inhaltseiten" {...p} />
            }
        })
        routes.push({
            // match everything but paths that start with ADMIN_BASE_URL
            exact: false, path: '/:slug*', render: ({match, location, history, route}) => {
                Hook.call('CMSSlug', {match})

                let slug = match.params.slug || ''
                if(slug){
                    try {
                        slug = decodeURI(slug)
                    }catch (e){
                        console.warn(e)
                    }
                }

                const cmsViewProps = {location,history,user:_app_.user}
                let viewKey
                if(slug.startsWith('[admin]')){
                    slug=slug.substring(8)
                    // every app in the admin is a page of its own (app flyout): new page = new elements.
                    // Without the key react reuses the root element of the last page - with the elements a
                    // page script created itself (e.g. system/pdf_edit) but without its style
                    viewKey = removePrettyUrlPart(slug)
                    cmsViewProps.editMode = false
                    route.layout='base'
                    route.layoutProps= {contentStyle:{padding:0}}
                } else {
                    delete route.layout
                    delete route.layoutProps
                }
                slug = removePrettyUrlPart(slug)

                if (slug.split('/')[0] !== container.adminBaseUrlPlain) {
                    cmsViewProps.slug=slug
                    return <CmsViewContainer key={viewKey} {...cmsViewProps}/>
                }

                return null
            }
        })
    }, 99)
}
