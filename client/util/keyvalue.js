import {NO_SESSION_KEY_VALUES} from 'client/constants/index.mjs'
import {useMemo} from 'react'
import {client, useQuery} from '../middleware/graphql'
import {parseOrElse} from './json.mjs'

export const QUERY_KEY_VALUES = 'query keyValues($keys:[String],$global:Boolean){keyValues(keys:$keys,global:$global){limit offset total results{key value status createdBy{_id username}}}}'
export const QUERY_SET_KEY_VALUE = 'mutation setKeyValue($key:String!,$value:String){setKeyValue(key:$key,value:$value){key value status createdBy{_id username}}}'
export const QUERY_KEY_VALUES_GLOBAL = 'query keyValueGlobals($keys:[String]){keyValueGlobals(keys:$keys){limit offset total results{key value status}}}'
export const QUERY_SET_KEY_VALUE_GLOBAL = 'mutation setKeyValueGlobal($key:String!,$value:String){setKeyValueGlobal(key:$key,value:$value){key value status}}'

export const useKeyValues = (keys, options, keyName = 'keyValues') => {
    const {data, loading} = useQuery(keyName === 'keyValues' ? QUERY_KEY_VALUES : QUERY_KEY_VALUES_GLOBAL, {variables: {keys,...options}})
    // parsed once per result instead of on every render - and the same object as long as the
    // result is the same, so callers can use it as useMemo dependency
    const enhancedData = useMemo(() => {
        const result = {}
        if (data) {
            const keyData = data[keyName]
            if (keyData && keyData.results) {
                for (const i in keyData.results) {
                    const o = keyData.results[i]

                    result[o.key] = parseOrElse(o.value)
                }
            }
        }
        return result
    }, [data, keyName])
    return {loading, data: enhancedData}
}

export const useKeyValuesGlobal = (keys, options) => {
    return useKeyValues(keys,options, 'keyValueGlobals')
}

// sets the value of key in an already cached keyValues query (nothing if the query is not cached).
// New objects instead of mutating the cached ones, so components holding the old data see a change
const updateCachedKeyValue = ({query, keyName, queryVariables, key, value}) => {
    const existingData = client.readQuery({query, variables: queryVariables})
    if (existingData && existingData[keyName] && existingData[keyName].results) {
        const results = existingData[keyName].results.slice(0)
        const index = results.findIndex(item => item.key == key)
        if (index >= 0) {
            results[index] = {...results[index], value}
        } else {
            results.push({key, value})
        }
        client.writeQuery({
            query,
            variables: queryVariables,
            data: {...existingData, [keyName]: {...existingData[keyName], results}}
        })
    }
}

/**
 * cacheVariables: variables of further cached keyValues queries that contain the key
 * (e.g. a useKeyValues with several keys) - they are updated in place instead of
 * clearing the whole keyValues cache with clearCache
 */
export const setKeyValue = ({key, value, clearCache, global, cacheVariables}) => {

    const variables = {
        key,
        value: value && value.constructor !== String ? JSON.stringify(value) : value
    }

    const query = global?QUERY_KEY_VALUES_GLOBAL:QUERY_KEY_VALUES
    const keyName = global?'keyValueGlobals':'keyValues'

    if(clearCache){
        client.clearCacheStartsWith(query)
    }else {
        // if there is a exact match update the value
        updateCachedKeyValue({query, keyName, queryVariables: {keys: [key]}, key, value: variables.value})
        if (cacheVariables) {
            cacheVariables.forEach(queryVariables => {
                updateCachedKeyValue({query, keyName, queryVariables, key, value: variables.value})
            })
        }
    }

    return client.mutate({
        mutation: global?QUERY_SET_KEY_VALUE_GLOBAL:QUERY_SET_KEY_VALUE,
        variables
    })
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
