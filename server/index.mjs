import cluster from 'cluster'

/*
 The client server runs as a small cluster primary plus one worker (server/clusterPrimary.mjs):
 the primary keeps the listening port, so the worker can be replaced without downtime
 (SIGHUP to the main process -> new worker with the new code, then the old one ends gracefully).
 LUNUC_CLIENT_CLUSTER=false runs the server directly in this process (as before).
 */
if (cluster.isPrimary && process.env.LUNUC_CLIENT_CLUSTER !== 'false') {
    await import('./clusterPrimary.mjs')
} else {
    // same order as before: server.mjs is evaluated before _app_ is set
    const {startJsonMonitor} = await import('../util/jsonMonitor.mjs')
    await import('./server.mjs')

    global._app_ = {start: new Date()}

    // diagnostic only, opt-in via LUNUC_JSON_MONITOR=true
    startJsonMonitor('server')
}
