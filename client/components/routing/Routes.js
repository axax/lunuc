import React from 'react'
import Hook from 'util/hook.cjs'
import config from 'gen/config-client'

const {ADMIN_BASE_URL} = config
import {lazy} from 'client/components/Async'
import {
    CAPABILITY_ACCESS_ADMIN_PAGE
} from 'util/capabilitiesMain.mjs'
import {scrollByHash} from '../../../extensions/cms/util/urlUtil'
import {RouteHistory} from '../../util/route'
import Util from '../../util/index.mjs'
import {client} from '../../middleware/graphql'
import {QUERY_KEY_VALUES, getBaseLayoutVariables} from '../../util/keyvalueBase'

const loadBaseLayout = () => import(/* webpackChunkName: "admin" */ '../../components/layout/BaseLayout')
const BaseLayout = lazy(loadBaseLayout, {asyncKey: 'BaseLayout'})

// containers with a chunk of their own: names of the functions in adminContainers.js
const loadAdminContainer = name => import(/* webpackChunkName: "admin" */ './adminContainers').then(module => module[name]())
const ADMIN_CONTAINERS = {
    '/system': 'loadSystem',
    '/backup': 'loadSystem',
    '/files': 'loadFiles',
    '/filesblank': 'loadFiles',
    '/staging': 'loadStaging'
}

// start to load the admin chunk while the user data is still loading (UserDataContainer.js)
export const preloadAdminChunk = () => {
    const path = location.pathname + '/', adminPath = _app_.contextPath + ADMIN_BASE_URL + '/'
    if (path.indexOf(adminPath) === 0) {
        const container = ADMIN_CONTAINERS['/' + path.substring(adminPath.length).split('/')[0]]
        const load = container ? loadAdminContainer(container) : loadBaseLayout()
        load.catch(() => {
            // Async.js loads it again (with retries) when the layout is rendered
        })
    }
}

// load the key values of a route while the admin chunk is still loading, instead of one after the other
// once the components are mounted. route.keyValues: keys that the component of the route requests with withKeyValues
const preloadKeyValues = (route, hasBaseLayout) => {
    const preload = variables => client.preload({query: QUERY_KEY_VALUES, variables})
    // not during the render: a request changes the state of the app (network status)
    Promise.resolve().then(() => {
        if (hasBaseLayout) {
            preload(getBaseLayoutVariables(_app_.user))
        }
        if (route.keyValues) {
            preload({keys: route.keyValues})
        }
    })
}

const BlankLayout = lazy(() => import(/* webpackChunkName: "admin" */ '../../components/layout/BlankLayout'), {asyncKey: 'BlankLayout'})

const LoginContainer = lazy(() => import(/* webpackChunkName: "adminLogin" */ '../../containers/LoginContainer'))
const SignUpContainer = lazy(() => import(/* webpackChunkName: "admin" */ '../../containers/SignUpContainer'))
const UserProfileContainer = lazy(() => import(/* webpackChunkName: "admin" */ '../../containers/UserProfileContainer'), {asyncKey: 'UserProfileContainer'})
const SystemContainer = lazy(() => loadAdminContainer('loadSystem'), {asyncKey: 'SystemContainer'})
const FilesContainer = lazy(() => loadAdminContainer('loadFiles'), {asyncKey: 'FilesContainer'})
const TypesContainer = lazy(() => import(/* webpackChunkName: "admin" */ '../../containers/TypesContainer'), {asyncKey: 'TypesContainer'})
const StagingContainer = lazy(() => loadAdminContainer('loadStaging'), {asyncKey: 'StagingContainer'})
const HomeContainer = lazy(() => import(/* webpackChunkName: "admin" */ '../../containers/HomeContainer'), {asyncKey: 'HomeContainer'})
// only used on the logout route, which renders the async BlankLayout (admin chunk) anyway
const LogoutContainer = lazy(() => import(/* webpackChunkName: "admin" */ '../../containers/LogoutContainer'))
const ErrorPage = lazy(() => import(/* webpackChunkName: "errorPage" */ '../../components/layout/ErrorPage'))

// parts of the admin that every logged in user can open, also without access_admin_page
const FREE_ADMIN_PATHS = ['/login', '/profile', '/types', '/logout']

class Routes extends React.Component {

    adminBaseUrlPlain = ADMIN_BASE_URL.slice(1)

    routes = [
        {exact: true, private: true, path: ADMIN_BASE_URL + '/', component: HomeContainer, layout: BaseLayout},
        {exact: true, private: true, path: ADMIN_BASE_URL + '/home/:name*', component: HomeContainer, layout: BaseLayout},
        {path: ADMIN_BASE_URL + '/login', component: LoginContainer, layout: BlankLayout},
        {path: ADMIN_BASE_URL + '/logout', component: LogoutContainer, layout: BlankLayout},
        {path: ADMIN_BASE_URL + '/signup', component: SignUpContainer, layout: BlankLayout},
        {exact: true, private: true, path: ADMIN_BASE_URL + '/typesblank/:type*', component: TypesContainer, keyValues: ['TypesContainerSettings'],
            layout: BlankLayout, layoutProps: {style:{margin:'1rem'}}},
        {exact: true, private: true, path: ADMIN_BASE_URL + '/types/:type*', component: TypesContainer, layout: BaseLayout,
            keyValues: ['TypesContainerSettings']},
        {private: true, path: ADMIN_BASE_URL + '/profile', component: UserProfileContainer, layout: BaseLayout},
        {private: true, path: ADMIN_BASE_URL + '/system', component: SystemContainer, layout: BaseLayout},
        // the backups are a tab of the system page now (/system/backup), the old url still works
        {private: true, path: ADMIN_BASE_URL + '/backup', component: SystemContainer, layout: BaseLayout},
        {private: true, path: ADMIN_BASE_URL + '/files', component: FilesContainer, layout: BaseLayout},
        // changes of the versions of the data (staging) - look at, apply, discard
        {private: true, path: ADMIN_BASE_URL + '/staging', component: StagingContainer, layout: BaseLayout},
        // without the admin layout, filling the window (e.g. app "IDE" of LunucOS in an iframe)
        {private: true, path: ADMIN_BASE_URL + '/filesblank', layout: BlankLayout, layoutProps: {style: {margin: '0.75rem'}},
            render: ({match, location, history}) => <FilesContainer match={match} location={location} history={history} embedded fill/>}
    ]

    constructor(props) {
        super(props)
        _app_.history = new RouteHistory()
        Hook.call('Routes', {routes: this.routes, container: this})
        this.routes.sort((a, b) => b.path.length - a.path.length)
        scrollByHash(location.href, {scrollStep:100000})
        _app_.history.listen(()=>{
            this.forceUpdate()
        })
    }


    render() {
        const user = _app_.user
        const capabilities = (user.role && user.role.capabilities) || []
        if(_app_.redirect404 === location.pathname || (_app_.show404 && (!_app_.show404Path || _app_.show404Path === location.pathname))){
            // a site can have its own error page (hostrule.page404, rendered by the cms extension)
            const result = {}
            Hook.call('Render404', {result, location, history: _app_.history})
            if (result.component) {
                return result.component
            }
            return <ErrorPage />
        }
        const refPath = location.pathname + '/'
        let hasUnauthorized = false

        for(let i = 0; i < this.routes.length;i++){
            const route = this.routes[i],
                path = route.path

            if (!user.isAuthenticated ||
                !path.startsWith(ADMIN_BASE_URL) ||
                FREE_ADMIN_PATHS.some(freePath => path.startsWith(ADMIN_BASE_URL + freePath)) ||
                capabilities.indexOf(CAPABILITY_ACCESS_ADMIN_PAGE) >= 0) {

                const colonPos = path.indexOf(':')

                let startPath=_app_.contextPath, patternPath
                if (colonPos >= 0) {
                    startPath += path.substring(0, colonPos)
                    patternPath = path.substring(colonPos)
                } else {
                    startPath += path
                }


                if( refPath.indexOf(startPath)===0 ){

                    if(!patternPath && route.exact && Util.removeTrailingSlash(location.pathname)!==Util.removeTrailingSlash(startPath)){
                        continue
                    }

                    let newLocation
                    try {
                        newLocation = Object.assign({}, location)
                    }catch(e){
                        newLocation = location
                    }

                    const match = {params:{}}
                    if(patternPath){
                        // dirty implementation.... works only for one parameter
                        const refPatternPath = location.pathname.substring(startPath.length)
                        patternPath.split('/').forEach(p=>{
                            p = p.substring(1)
                            if(p.endsWith('*')){
                                p = p.substring(0,p.length-1)
                                match.params[p] = refPatternPath
                            }
                        })
                    }

                    if( route.private && !user.isAuthenticated){
                        console.log('redirect to login page')
                        _app_.history.replace(config.ADMIN_BASE_URL + '/login?forward='+location.pathname)
                        this.forceUpdate()
                        return null
                    }

                    let comp
                    if(route.render){
                        comp = route.render({match, location: newLocation, history: _app_.history, route})
                    }
                    if(route.component) {
                        comp = <route.component match={match}
                                                location={newLocation}
                                                history={_app_.history}></route.component>
                    }

                    if(comp){
                        const Layout = route.layout === 'base' ? BaseLayout : route.layout
                        if (user.isAuthenticated && (route.keyValues || Layout === BaseLayout)) {
                            preloadKeyValues(route, Layout === BaseLayout)
                        }
                        if(Layout){
                            return <Layout {...route.layoutProps}>{comp}</Layout>
                        }
                        return comp
                    }
                }
            } else {
                hasUnauthorized = true
            }
        }
        if(hasUnauthorized) {
            // own key: otherwise react reuses the instance (and the state) of the 404 page below
            return <ErrorPage key="401" code="401" title="Unauthorized" background="#f4a742"/>
        }
        return <ErrorPage />
    }
}

export default Routes
