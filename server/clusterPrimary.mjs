/**
 * Cluster primary of the client server (see server/index.mjs).
 *
 * Holds no application code, only the listening port (cluster shares it with the workers):
 * - SIGHUP:          reload - starts a new worker (loads the current code from disk). As soon as it
 *                    listens, the old worker gets "shutdown" and ends gracefully. If the new worker
 *                    does not come up, the old one keeps running.
 * - SIGTERM/SIGINT:  graceful stop of all workers, then exit
 * - the active worker dies: the primary exits too, systemd (Restart=always) starts everything again
 *
 * The result of a reload is written to local_tmp/client-reload.json (read by shell/start.sh).
 * This file is loaded only once per service start: changes to it need a "systemctl restart lunuc-client".
 */
import cluster from 'cluster'
import fs from 'fs'
import path from 'path'

// increase when the reload protocol changes (shell/start.sh only reloads a primary that knows it)
export const PRIMARY_PROTOCOL = 1

const READY_TIMEOUT_MS = 2 * 60 * 1000
// the worker itself ends after SHUTDOWN_GRACE_RELOAD_MS / _STOP_MS (60s / 5s, server.mjs), hard limit on top
const KILL_AFTER_MS = {reload: 70 * 1000, stop: 10 * 1000}
const STATE_DIR = path.join(path.resolve(), 'local_tmp')
const RELOAD_FILE = path.join(STATE_DIR, 'client-reload.json')
const PRIMARY_FILE = path.join(STATE_DIR, 'client-primary.json')

let current = null
let reloading = false
let stopping = false

// The worker accepts the connections itself from the shared socket (as without cluster). The default
// (round robin) accepts every connection in the primary and passes it to the worker via IPC: an extra
// hop per connection that brings nothing with a single worker. During a reload the kernel distributes
// between the old and the new worker until the old one closes its listener.
cluster.schedulingPolicy = cluster.SCHED_NONE

const log = (...args) => console.log('[client primary]', ...args)

const writeJson = (file, data) => {
    try {
        fs.mkdirSync(STATE_DIR, {recursive: true})
        fs.writeFileSync(file + '.tmp', JSON.stringify(data))
        fs.renameSync(file + '.tmp', file)
    } catch (e) {
        console.error('[client primary] could not write', file, e.message)
    }
}

const fork = () => {
    const worker = cluster.fork()
    worker.on('exit', (code, signal) => {
        if (worker === current && !stopping) {
            // same behaviour as before without cluster: the service ends and systemd restarts it
            console.error(`[client primary] worker ${worker.process.pid} died (code=${code}, signal=${signal}) - exit`)
            process.exit(1)
        }
    })
    return worker
}

// mode: reload (a new worker serves already) or stop
const stopWorker = (worker, mode) => {
    if (!worker || worker.isDead()) return
    try {
        worker.send({lunuc: 'shutdown', mode})
    } catch (e) {
        worker.kill()
    }
    setTimeout(() => {
        if (!worker.isDead()) {
            log(`worker ${worker.process.pid} did not end - kill`)
            worker.process.kill('SIGKILL')
        }
    }, KILL_AFTER_MS[mode]).unref()
}

const reload = () => {
    if (stopping) return
    if (reloading) {
        log('reload already running')
        return
    }
    reloading = true
    const startedAt = Date.now()
    const old = current
    const next = fork()
    log(`reload: new worker ${next.process.pid}`)

    const finish = (state, message) => {
        reloading = false
        log(`reload ${state}: ${message}`)
        writeJson(RELOAD_FILE, {state, message, startedAt, finishedAt: Date.now(), pid: process.pid, worker: current?.process.pid})
    }

    const timer = setTimeout(() => {
        next.process.kill('SIGKILL')
        finish('failed', `new worker not listening after ${READY_TIMEOUT_MS / 1000}s - old worker keeps running`)
    }, READY_TIMEOUT_MS)

    const onEarlyExit = (code, signal) => {
        clearTimeout(timer)
        if (reloading) {
            finish('failed', `new worker ended before listening (code=${code}, signal=${signal}) - old worker keeps running`)
        }
    }
    next.once('exit', onEarlyExit)

    next.once('listening', () => {
        clearTimeout(timer)
        next.removeListener('exit', onEarlyExit)
        current = next
        stopWorker(old, 'reload')
        finish('done', `worker ${next.process.pid} active after ${Date.now() - startedAt}ms, worker ${old?.process.pid} ends`)
    })
}

const stop = () => {
    if (stopping) return
    stopping = true
    log('stop: ending workers')
    const workers = Object.values(cluster.workers)
    if (!workers.length) process.exit(0)
    let open = workers.length
    workers.forEach(worker => {
        worker.once('exit', () => {
            if (--open === 0) process.exit(0)
        })
        stopWorker(worker, 'stop')
    })
}

process.on('SIGHUP', reload)
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

writeJson(PRIMARY_FILE, {pid: process.pid, protocol: PRIMARY_PROTOCOL, startedAt: Date.now()})
current = fork()
log(`started, worker ${current.process.pid}`)
