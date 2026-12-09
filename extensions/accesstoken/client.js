import Hook from 'util/hook.cjs'
import config from 'gen/config-client'
import {lazy} from 'client/components/Async'
import {CLI_LOGIN_PATH} from './constants.mjs'

const {ADMIN_BASE_URL} = config
const CliLoginContainer = lazy(() => import(/* webpackChunkName: "admin" */ './containers/CliLoginContainer'))

export default () => {
    // "lunuc login" of the cli. Under /profile: reachable for every logged in user, also without
    // access_admin_page. Not private: the container keeps port and state through the login itself.
    Hook.on('Routes', ({routes}) => {
        routes.push({exact: true, path: ADMIN_BASE_URL + '/profile' + CLI_LOGIN_PATH, layout: 'base', component: CliLoginContainer})
    })
}
