import {client} from '../middleware/graphql'
import {getDataVersionState} from './dataVersion.mjs'

/*
 * Changes of the versions of the data (staging) that are not live yet, for the menu and the banner of the admin.
 * The server only counts the entries the user may see. One small query (counts, no documents) after the admin is
 * shown, again at most every MIN_AGE while navigating, or with force after a change.
 */
const VERSIONS_QUERY = 'query dataVersions{dataVersions{name total}}'
const MIN_AGE = 30000

const listeners = new Set()
let versions = [], loadedAt = 0, loading = false, again = false

export const subscribeOpenChanges = fn => {
    listeners.add(fn)
    return () => listeners.delete(fn)
}

/** [{name, total}] - the same array until something changes */
export const getOpenChanges = () => versions

/** number of changes: of the version worked in, on live of all versions */
export const getOpenChangesCount = () => {
    const {version} = getDataVersionState()
    return versions.reduce((sum, v) => !version || v.name === version ? sum + v.total : sum, 0)
}

export const setOpenChanges = list => {
    loadedAt = Date.now()
    if (JSON.stringify(list) === JSON.stringify(versions)) return
    versions = list
    listeners.forEach(fn => fn())
}

export const loadOpenChanges = force => {
    if (loading) {
        // changed while the counts were read: read them once more
        again = again || !!force
        return
    }
    if (!force && Date.now() - loadedAt < MIN_AGE) return
    loading = true
    const done = () => {
        loadedAt = Date.now()
        loading = false
        if (again) {
            again = false
            loadOpenChanges(true)
        }
    }
    client.query({query: VERSIONS_QUERY, fetchPolicy: 'no-cache', silent: true})
        .then(res => setOpenChanges(((res.data && res.data.dataVersions) || []).map(({name, total}) => ({name, total}))))
        .catch(e => console.warn('dataVersions', e))
        .then(done)
}
