import Util from '../../../client/util/index.mjs'
import {CAPABILITY_VIEW_CMS_EDITOR} from '../constants/index.mjs'
import {NO_SESSION_KEY_VALUES} from '../../../client/constants/index.mjs'
import config from '../../../gensrc/config-client.js'
import {isTrue} from '../../../client/util/json.mjs'

//map with slugs that are url sensitive
export const urlSensitivMap = {}

// the key prefix to store the settings in the keyvalue store
export const settingKeyPrefix = 'CmsViewContainerSettings'

// the graphql query is also need to access and update the cache when data arrive from a subscription
const CMS_PAGE_QUERY_BASE =`query cmsPage($slug:String!,$query:String,$meta:String,$props:String,$nosession:String,$editmode:Boolean,$inEditor:Boolean,$dynamic:Boolean,$_version:String){cmsPage(slug:$slug,query:$query,meta:$meta,props:$props,nosession:$nosession,inEditor:$inEditor,editmode:$editmode,dynamic:$dynamic,_version:$_version){`
// fields of a page that change with the url (query) / data; without template script style resources
const CMS_PAGE_DATA_FIELDS = `slug realSlug urlSensitiv keyword{__typename ${config.LANGUAGES.join(' ')}} description{__typename ${config.LANGUAGES.join(' ')}} resolvedData html meta pageExtensions subscriptions publicEdit disableRendering ssrStyle uniqueStyle alwaysLoadAssets parseResolvedData, fetchPolicy includes modifiedAt`
const CMS_PAGE_QUERY = `${CMS_PAGE_QUERY_BASE}${CMS_PAGE_DATA_FIELDS} template script resources style}}`
// an embedded component already loaded with the same variables (only another url query): template, script, style and
// resources are not loaded again, they are taken from the loaded page (see cmsPartial in withCms.js)
export const CMS_PAGE_QUERY_PARTIAL = `${CMS_PAGE_QUERY_BASE}${CMS_PAGE_DATA_FIELDS}}}`

const CMS_PAGE_QUERY_FULL = `${CMS_PAGE_QUERY.substring(0,CMS_PAGE_QUERY.length-2)} editable name{__typename ${config.LANGUAGES.join(' ')}} serverScript manual dataResolver ssr public online loadPageOptions compress _id createdBy{_id username} status}}`


export const getCmsPageQuery = (props, state)=>{
    if(state && state.refetchOptions && state.refetchOptions.extendData){
        return CMS_PAGE_QUERY_BASE+'resolvedData}}'
    }
    return props.dynamic && !isTrue(props.forceInlineEditor)?CMS_PAGE_QUERY:CMS_PAGE_QUERY_FULL
}

// opened as installed app (home screen, dock, "Als App installieren"): the page without editor.
// Checked once, then only changed by the media query event: Chrome, Edge and Brave move the open tab
// into the app window after the installation (no reload) -> reload once, so the editor is gone
let installedApp
const isInstalledApp = () => {
    if (installedApp === undefined) {
        const query = window.matchMedia && window.matchMedia('(display-mode: standalone)')
        installedApp = !!((query && query.matches) || window.navigator.standalone)
        if (query && query.addEventListener) {
            query.addEventListener('change', (e) => {
                const wasInstalledApp = installedApp
                installedApp = e.matches
                if (installedApp && !wasInstalledApp && Util.hasCapability(_app_.user, CAPABILITY_VIEW_CMS_EDITOR)) {
                    window.location.reload()
                }
            })
        }
    }
    return installedApp
}

export const isPreview = () => {
    const params = new URLSearchParams(window.location.search)
    return params.get('preview') || isInstalledApp()
}

export const isEditMode = (props) => {
    const {dynamic, cmsPage, forceEditMode} = props

    /*
    forceEditMode enables editing of GenericData within a dynamically added CMS component.
    forceInlineEditor allows editing of the template inside a dynamically added CMS component.
    cmsPage.publicEdit is set on the page itself and allows editing of the template inside a dynamically added CMS component.
     */

    if(isTrue(props.forceInlineEditor) && props.inEditor){
        return true
    }

    // forceEditMode also counts before the page is loaded: the first request of an included component
    // must already be made in edit mode (data resolver with editmode, e.g. drafts for editors)
    if (!cmsPage && isTrue(forceEditMode) && Util.hasCapability(_app_.user, CAPABILITY_VIEW_CMS_EDITOR) && !isPreview()) {
        return true
    }

    if(cmsPage) {
        // with cmsPage
        if(isTrue(forceEditMode) || cmsPage.publicEdit) {
            return true
        } else if (!cmsPage.editable) {
            return false
        }
    }

    return (!dynamic && Util.hasCapability(_app_.user, CAPABILITY_VIEW_CMS_EDITOR)) && !isPreview() && props.editMode !== false
}

export const getSlugVersion = (slug) => {
    const ret = {}
    if (slug.indexOf('@') === 0) {
        const pos = slug.indexOf('/')
        ret.slug = pos >= 0 ? slug.substring(pos + 1) : ''
        ret._version = pos >= 0 ? slug.substring(1, pos) : slug.substring(1)

    } else {
        ret.slug = slug
    }

    return ret
}


export const getGqlVariables = props => {
    const {slug, urlSensitiv, dynamic, _props, inEditor} = props,
        variables = {
            inEditor,
            dynamic: !!dynamic,
            ...getSlugVersion(slug)
        }

    if (_props && _props.$) {
        variables.props = JSON.stringify(_props.$)
    }

    if (isEditMode(props)) {
        variables.editmode = true
    }

    // add settings from local storage if user is not logged in
    if (!_app_.user.isAuthenticated) {
        const kv = !_app_.noStorage && localStorage.getItem(NO_SESSION_KEY_VALUES + '_SERVER')
        if (kv) {
            variables.nosession = kv
        }
    }
    // add query if page is url sensitiv
    if ( ['full',true].indexOf(urlSensitiv)>=0 || (!dynamic && urlSensitiv === undefined && ['full',true,undefined].indexOf(urlSensitivMap[slug])>=0)) {
        const q = window.location.search.substring(1)
        if (q)
            variables.query = q
    }

    return variables
}


export const removePrettyUrlPart = (slug) => {
    const pos = slug.indexOf('/' + config.PRETTYURL_SEPERATOR + '/')
    if (pos >= 0) {
        slug = slug.substring(0, pos)
    } else if (slug.startsWith(config.PRETTYURL_SEPERATOR + '/')) {
        slug = ''
    }

    if (slug.endsWith('/')) {
        slug = slug.substring(0, slug.length - 1)
    }
    return slug
}
