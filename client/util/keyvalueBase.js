import {NO_SESSION_KEY_VALUES} from 'client/constants/index.mjs'
import {parseOrElse} from './json.mjs'

// The part of keyvalue.js that is needed in the main bundle (keyvalue.js also exports all of it). Code of the main
// bundle must import from here, otherwise the hooks and setKeyValue land in main.bundle.js

export const QUERY_KEY_VALUES = 'query keyValues($keys:[String],$global:Boolean){keyValues(keys:$keys,global:$global){limit offset total results{key value status createdBy{_id username}}}}'
export const QUERY_SET_KEY_VALUE = 'mutation setKeyValue($key:String!,$value:String){setKeyValue(key:$key,value:$value){key value status createdBy{_id username}}}'
export const QUERY_KEY_VALUES_GLOBAL = 'query keyValueGlobals($keys:[String]){keyValueGlobals(keys:$keys){limit offset total results{key value status}}}'
export const QUERY_SET_KEY_VALUE_GLOBAL = 'mutation setKeyValueGlobal($key:String!,$value:String){setKeyValueGlobal(key:$key,value:$value){key value status}}'

// variables of the keyValues query of the BaseLayout. Also used to preload it (Routes.js), so both have the same cache key
export const getBaseLayoutVariables = (user) => {
    const getKeys = o => ((o && o.setting) || []).map(k => 'BaseLayoutSettings-' + k._id)
    const roleKeys = getKeys(user && user.role)
    const variables = {keys: getKeys(user).concat(roleKeys, 'BaseLayoutSettings')}
    if (roleKeys.length > 0) {
        variables.global = true
    }
    return variables
}

export const getKeyValueFromLS = (key) => {
    const kv = getKeyValuesFromLS()

    return parseOrElse(kv[key])
}

export const getKeyValuesFromLS = () => {
    const kvServer = getValuesFromLocalStorageAsJson(NO_SESSION_KEY_VALUES + '_SERVER'),
        kvClient = getValuesFromLocalStorageAsJson(NO_SESSION_KEY_VALUES)
    return Object.assign({}, kvClient, kvServer)
}

export const setKeyValueToLS = ({key, value, server}) => {
    if (!_app_.noStorage) {
        const localStorageKey = NO_SESSION_KEY_VALUES + (server ? '_SERVER' : '')

        const kv = getValuesFromLocalStorageAsJson(localStorageKey)
        kv[key] = value

        localStorage.setItem(localStorageKey, JSON.stringify(kv))
    }
}

const getValuesFromLocalStorageAsJson = (localStorageKey) => {
    let json = {}
    if (!_app_.noStorage) {
        const kv = localStorage.getItem(localStorageKey)
        if (kv) {
            json = parseOrElse(kv,{})
        }
    }

    return json
}
