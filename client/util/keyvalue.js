import {useMemo} from 'react'
import {client, useQuery} from '../middleware/graphql'
import {parseOrElse} from './json.mjs'
import {
    QUERY_KEY_VALUES,
    QUERY_SET_KEY_VALUE,
    QUERY_KEY_VALUES_GLOBAL,
    QUERY_SET_KEY_VALUE_GLOBAL
} from './keyvalueBase'

export {
    QUERY_KEY_VALUES,
    QUERY_SET_KEY_VALUE,
    QUERY_KEY_VALUES_GLOBAL,
    QUERY_SET_KEY_VALUE_GLOBAL
}
export {getKeyValueFromLS, getKeyValuesFromLS, setKeyValueToLS} from './keyvalueBase'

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
