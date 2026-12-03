#!/bin/sh
#
# Update lunuc: git pull, npm install, build and restart the services.
#
#   start.sh [-m update|rebuild|restart] -r all|api|client|none [-f]
#
#   -m  mode (default: update)
#       update   git pull, npm install, build, restart
#       rebuild  only build the current checkout (no git, no npm install) and restart
#       restart  only restart the services (-r none is not allowed)
#   -f  force: local changes and local commits are overwritten with the tracking branch
#       (git reset --hard). Changes are saved with "git stash" first, "git stash list" shows them.
#       Untracked and ignored files (dbscripts, uploads, local_tmp, ...) are not touched.
#
# Works with and without sudo:
#   sudo /opt/lunuc/shell/start.sh -r all
#   /opt/lunuc/shell/start.sh -r all       (sudo is only used for systemctl, if not root)
#   sh /opt/lunuc/shell/start.sh -r all    (works even without the executable bit)
#
# Aborts on the first error, the services are then NOT restarted (the old build keeps running).
# Writes local_tmp/update/status.json, shown in /admin/system -> Update (see shell/lib/update-common.sh).

set -e

MODE=update
RESTART=none
FORCE=false
while getopts m:r:f flag
do
    case "${flag}" in
        m) MODE=${OPTARG};;
        r) RESTART=${OPTARG};;
        f) FORCE=true;;
        *) echo "usage: $0 [-m update|rebuild|restart] [-r all|api|client|none] [-f]"; exit 2;;
    esac
done

case "$MODE" in
    update|rebuild|restart) ;;
    *) echo "invalid mode: $MODE (update|rebuild|restart)"; exit 2;;
esac

case "$RESTART" in
    all|api|client|none) ;;
    *) echo "invalid restart option: $RESTART (all|api|client|none)"; exit 2;;
esac

if [ "$MODE" = "restart" ] && [ "$RESTART" = "none" ]; then
    echo "mode restart needs -r all|api|client"; exit 2
fi
if [ "$MODE" != "update" ]; then
    # force only concerns git
    FORCE=false
fi

cd "$(dirname "$0")"
cd ..
ROOT_DIR=$(pwd)

# shown as task in /admin/system -> Update
TASK=$MODE
if [ "$MODE" = "restart" ]; then
    FAIL_MESSAGE="restart failed"
else
    FAIL_MESSAGE="services were not restarted"
fi
. "$ROOT_DIR/shell/lib/update-common.sh"

# git refuses repos owned by another user ("dubious ownership"), e.g. when run as root
GIT="git -c safe.directory=$ROOT_DIR"

FROM=$($GIT rev-parse --short HEAD 2>/dev/null || echo "")
TO=""
if [ "$MODE" != "update" ]; then
    # no git: the checkout stays as it is
    TO=$FROM
fi

write_status running

echo "=== $(date) $MODE lunuc in $ROOT_DIR as $(id -un), restart: $RESTART, force: $FORCE"

if [ "$MODE" != "update" ]; then
    echo "=== no git pull ($MODE), checkout: $FROM"
elif [ "$FORCE" = true ]; then
    echo "=== git fetch + reset --hard (force)"
    $GIT fetch
    if [ -n "$($GIT status --porcelain --untracked-files=no)" ]; then
        # keep the local changes recoverable: git stash list / git stash show -p
        $GIT stash push -m "lunuc update $STARTED_AT (force)"
    fi
    $GIT reset --hard '@{u}'
else
    echo "=== git pull"
    $GIT pull --ff-only
fi
if [ "$MODE" = "update" ]; then
    TO=$($GIT rev-parse --short HEAD)
    write_status running
    echo "version: $FROM -> $TO"

    echo "=== npm install"
    npm install --legacy-peer-deps

    echo "=== npm run postinstall"
    npm run postinstall
fi

if [ "$MODE" != "restart" ]; then
    echo "=== npm run build"
    npm run build

    # compile the api code into the babel cache now, while the old api is still running
    # -> the restart doesn't have to (api/util/babelRegister.cjs)
    echo "=== babel cache"
    BABEL_ENV=api node api/util/babelRegister.cjs warm || echo "babel cache could not be prepared - the api compiles on start"
fi

# status before the restart: if this script runs inside lunuc-api it gets killed by the restart
write_status restarting 0 "$(now_utc)"

echo "=== restart $RESTART"

# The client runs as cluster primary + worker (server/clusterPrimary.mjs). A reload (SIGHUP) replaces the
# worker without downtime. Only possible if the running primary knows the reload protocol and its own code
# did not change with this update - otherwise a normal restart.
# Mode restart always restarts for real (that is what the admin asked for, e.g. a hanging primary).
CLIENT_PRIMARY_FILE="$ROOT_DIR/local_tmp/client-primary.json"
CLIENT_RELOAD_FILE="$ROOT_DIR/local_tmp/client-reload.json"
CLIENT_RELOAD_TIMEOUT=150

# pid of the running cluster primary. Not the MainPID of the unit: that is shell/start-client.sh
# (-> npm -> node). Only valid if the process belongs to lunuc-client.service.
CLIENT_PRIMARY_PID=""
client_can_reload() {
    [ "$MODE" != "restart" ] || return 1
    systemctl is-active --quiet lunuc-client || return 1
    [ -f "$CLIENT_PRIMARY_FILE" ] || return 1
    CLIENT_PRIMARY_PID=$(node -e '
        const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
        if (p.protocol === 1 && Number.isInteger(p.pid)) console.log(p.pid)
    ' "$CLIENT_PRIMARY_FILE" 2>/dev/null)
    [ -n "$CLIENT_PRIMARY_PID" ] || return 1
    grep -q "lunuc-client.service" "/proc/$CLIENT_PRIMARY_PID/cgroup" 2>/dev/null || return 1
    [ -n "$FROM" ] || return 1
    $GIT diff --quiet "$FROM" HEAD -- server/index.mjs server/clusterPrimary.mjs || return 1
    if [ "$MODE" = "rebuild" ]; then
        # rebuild of a checkout with local changes: the primary code may differ from the running one
        $GIT diff --quiet HEAD -- server/index.mjs server/clusterPrimary.mjs || return 1
    fi
}

reload_client() {
    rm -f "$CLIENT_RELOAD_FILE"
    $SUDO kill -HUP "$CLIENT_PRIMARY_PID"
    i=0
    while [ $i -lt $CLIENT_RELOAD_TIMEOUT ]; do
        if [ -f "$CLIENT_RELOAD_FILE" ]; then
            state=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).state)' "$CLIENT_RELOAD_FILE" 2>/dev/null)
            node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).message)' "$CLIENT_RELOAD_FILE" 2>/dev/null
            if [ "$state" = "done" ]; then
                return 0
            fi
            FAIL_MESSAGE="new client did not start, the old client keeps running, the api was not restarted"
            return 1
        fi
        sleep 1
        i=$((i + 1))
    done
    echo "no answer of the client primary after ${CLIENT_RELOAD_TIMEOUT}s"
    FAIL_MESSAGE="client reload timed out, the api was not restarted"
    return 1
}

if [ "$RESTART" = "all" ] || [ "$RESTART" = "client" ]
then
    if client_can_reload; then
        echo "reload lunuc-client (without downtime)"
        reload_client
    else
        echo "restart lunuc-client"
        $SUDO systemctl restart lunuc-client
    fi
fi

if [ "$RESTART" = "all" ] || [ "$RESTART" = "api" ]
then
    # the client waits for the api during its restart (server/util/apiProxy.mjs), no 502 for visitors
    $SUDO systemctl restart lunuc-api
fi

write_status success 0 "$(now_utc)"
echo "=== $MODE finished"
