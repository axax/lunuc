import {client} from '../../../client/middleware/graphql'
import {getDataVersionState, subscribeDataVersion} from '../../../client/util/dataVersion.mjs'
import {loadOpenChanges} from '../../../client/util/openChanges.mjs'

/*
 * State of the pages in the version of the data the user works in (new, changed, conflict), for the CmsPage
 * list. One query for all rows, only while such a list is shown and only in a version - never on live.
 */
const QUERY = 'query compareDataVersion($version:String!,$collection:String){compareDataVersion(version:$version,collection:$collection){_id state}}'
export const LOADING = 'loading'

const listeners = new Set()
let states = null, timer = null, newest = 0, loadCount = 0, unsubscribe = null

const emit = () => listeners.forEach(fn => fn())

const load = () => {
    timer = null
    const {version} = getDataVersionState()
    if (!version || !listeners.size) return
    const count = ++loadCount
    const done = result => {
        // only the latest answer counts
        if (count !== loadCount) return
        states = result
        emit()
    }
    // silent: the list works without it (e.g. the api was not restarted yet)
    client.query({query: QUERY, variables: {version, collection: 'CmsPage'}, fetchPolicy: 'no-cache', silent: true})
        .then(res => {
            const result = {}
            ;((res.data && res.data.compareDataVersion) || []).forEach(e => {
                if (e.state !== 'same') result[e._id] = e.state
            })
            done(result)
        })
        .catch(e => {
            console.warn('compareDataVersion', e)
            done(states || {})
        })
}

// the rows of a list ask at the same time: one query
const schedule = () => {
    if (!timer) timer = setTimeout(load, 50)
}

export const subscribePageStagingState = fn => {
    if (!listeners.size) {
        unsubscribe = subscribeDataVersion(() => {
            schedule()
            emit()
        })
        schedule()
    }
    listeners.add(fn)
    return () => {
        listeners.delete(fn)
        if (!listeners.size) unsubscribe()
    }
}

/** new, changed, conflict, null (as on live) or LOADING */
export const getPageStagingState = id => !getDataVersionState().version ? null : states ? states[id] || null : LOADING

/** a row with a newer date than all rows before: a page was saved, the states are loaded again */
export const notePageModified = modifiedAt => {
    const time = +modifiedAt || Date.parse(modifiedAt) || 0
    if (time > newest) {
        // not for the first rows shown: also count the changes in the menu again
        if (states) loadOpenChanges(true)
        newest = time
        schedule()
    }
}
