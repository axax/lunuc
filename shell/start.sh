#!/bin/sh
#
# Update lunuc: git pull, npm install, build and restart the services.
#
#   start.sh [-m update|rebuild|restart|npm] -r all|api|client|none [-f] [-t latest|semver]
#
#   -m  mode (default: update)
#       update   git pull, npm install, build, restart
#       rebuild  only build the current checkout (no git, no npm install) and restart
#       restart  only restart the services (-r none is not allowed)
#       npm      update the npm packages in package.json (npm run ncu -- -u), npm install, build, restart (no git).
#                On an error package.json, package-lock.json, node_modules and the build are rolled back.
#   -t  only for npm (default: latest)
#       latest   newest version of every package, including major versions
#       semver   only versions that match the range in package.json (^1.2.0 -> 1.x)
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
TARGET=latest
while getopts m:r:t:f flag
do
    case "${flag}" in
        m) MODE=${OPTARG};;
        r) RESTART=${OPTARG};;
        t) TARGET=${OPTARG};;
        f) FORCE=true;;
        *) echo "usage: $0 [-m update|rebuild|restart|npm] [-r all|api|client|none] [-f] [-t latest|semver]"; exit 2;;
    esac
done

case "$MODE" in
    update|rebuild|restart|npm) ;;
    *) echo "invalid mode: $MODE (update|rebuild|restart|npm)"; exit 2;;
esac

case "$TARGET" in
    latest|semver) ;;
    *) echo "invalid target: $TARGET (latest|semver)"; exit 2;;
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

# --- mode npm: how far the update got, on_failure (update-common.sh) takes back exactly these steps
NPM_BACKUP_DIR="$STATUS_DIR/npm-backup"
NPM_FILES_CHANGED=false
NPM_INSTALLED=false
NPM_BUILT=false
NPM_RESTARTED=false

npm_install() {
    echo "=== npm install"
    npm install --legacy-peer-deps
}

on_failure() {
    [ "$NPM_FILES_CHANGED" = true ] || return 0
    echo ""
    echo "=== rollback: package.json"
    # package-lock.json is not in git, without the backup the old versions would be lost
    cp "$NPM_BACKUP_DIR/package.json" package.json
    if [ -f "$NPM_BACKUP_DIR/package-lock.json" ]; then
        cp "$NPM_BACKUP_DIR/package-lock.json" package-lock.json
    else
        rm -f package-lock.json
    fi
    FAIL_MESSAGE="the previous npm packages were restored"
    if [ "$NPM_INSTALLED" = true ]; then
        npm_install || FAIL_MESSAGE="rollback failed, run npm install --legacy-peer-deps by hand"
    fi
    if [ "$NPM_BUILT" = true ]; then
        echo "=== rollback: npm run build"
        npm run build || FAIL_MESSAGE="rollback failed, the previous packages could not be built"
    fi
    if [ "$NPM_RESTARTED" = true ]; then
        # reload_client sets its own message
        message=$FAIL_MESSAGE
        echo "=== rollback: restart $RESTART"
        restart_services
        FAIL_MESSAGE=$message
    fi
}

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

    npm_install

    echo "=== npm run postinstall"
    npm run postinstall
fi

if [ "$MODE" = "npm" ]; then
    echo "=== npm-check-updates -u (target: $TARGET)"
    rm -rf "$NPM_BACKUP_DIR"
    mkdir -p "$NPM_BACKUP_DIR"
    cp package.json "$NPM_BACKUP_DIR/"
    if [ -f package-lock.json ]; then
        cp package-lock.json "$NPM_BACKUP_DIR/"
    fi
    NPM_FILES_CHANGED=true
    npm run ncu -- -u -t "$TARGET"
    if cmp -s package.json "$NPM_BACKUP_DIR/package.json"; then
        write_status success 0 "$(now_utc)"
        echo "=== all npm packages are up to date, nothing to do"
        exit 0
    fi
    NPM_INSTALLED=true
    npm_install
    NPM_BUILT=true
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
    if [ "$MODE" != "update" ]; then
        # build of a checkout with local changes: the primary code may differ from the running one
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

# macOS: the services are launchd daemons (static/install.sh -> /Library/LaunchDaemons/com.lunuc.<name>.plist)
# with UserName = the installing user and KeepAlive. "launchctl kickstart" in the system domain needs root,
# but the user may stop its own process: launchd starts it again right away. No sudo needed.
LAUNCHD_WAIT=60

launchd_pid() {
    pid=$(launchctl print "system/com.lunuc.$1" 2>/dev/null | awk '$1 == "pid" && $2 == "=" {print $3; exit}')
    if [ -z "$pid" ]; then
        # fallback: the job process is "npm run <name>", started by launchd (ppid 1) as this user
        pid=$(pgrep -P 1 -u "$(id -u)" -f "npm run $1( |\$)" 2>/dev/null | head -n 1)
    fi
    echo "$pid"
}

restart_launchd_service() {
    name=$1
    label="com.lunuc.$name"
    if [ "$(id -u)" -eq 0 ]; then
        launchctl kickstart -k "system/$label"
        return
    fi
    old=$(launchd_pid "$name")
    if [ -z "$old" ]; then
        echo "$label is not running - start it once with: sudo launchctl kickstart -k system/$label"
        return 1
    fi
    echo "stop $label (pid $old), launchd starts it again"
    # launchd jobs run in their own process group, the group also contains node below npm
    kill -TERM -- "-$old" 2>/dev/null || kill -TERM "$old"
    i=0
    while [ $i -lt $LAUNCHD_WAIT ]; do
        sleep 1
        new=$(launchd_pid "$name")
        if [ -n "$new" ] && [ "$new" != "$old" ]; then
            echo "$label is running again (pid $new)"
            return 0
        fi
        i=$((i + 1))
    done
    echo "$label was not started again within ${LAUNCHD_WAIT}s (see logs/$name.log)"
    return 1
}

# restart_service api|client
restart_service() {
    if [ "$(uname -s)" = "Darwin" ] && [ -f "/Library/LaunchDaemons/com.lunuc.$1.plist" ]; then
        restart_launchd_service "$1"
    elif command -v systemctl >/dev/null 2>&1; then
        $SUDO systemctl restart "lunuc-$1"
    else
        echo "no service manager for lunuc-$1 (neither systemd nor launchd autostart)"
        return 1
    fi
}

# The api logs uncaught errors and does not exit (api/index.cjs): with an incompatible package the process
# may stay alive without ever listening, so the port counts and not the state of the service.
# Port: script "api" in package.json
API_READY_TIMEOUT=120
wait_for_api() {
    node -e '
        const net = require("net"), [host, timeout] = process.argv.slice(1), end = Date.now() + timeout * 1000
        const attempt = () => {
            const socket = net.connect(3000, host, () => process.exit(0))
            socket.on("error", () => Date.now() > end ? process.exit(1) : setTimeout(attempt, 1000))
        }
        attempt()
    ' "${LUNUC_API_BIND_HOST:-127.0.0.1}" "$API_READY_TIMEOUT" || {
        echo "lunuc-api does not listen on port 3000 after ${API_READY_TIMEOUT}s"
        return 1
    }
    echo "lunuc-api is listening"
}

restart_services() {
    if [ "$RESTART" = "all" ] || [ "$RESTART" = "client" ]; then
        if client_can_reload; then
            echo "reload lunuc-client (without downtime)"
            reload_client
        else
            echo "restart lunuc-client"
            restart_service client
        fi
    fi

    if [ "$RESTART" = "all" ] || [ "$RESTART" = "api" ]; then
        # the client waits for the api during its restart (server/util/apiProxy.mjs), no 502 for visitors
        restart_service api
    fi
}

if [ "$MODE" = "npm" ] && [ "$RESTART" != "none" ]; then
    NPM_RESTARTED=true
fi
restart_services
if [ "$MODE" = "npm" ] && { [ "$RESTART" = "all" ] || [ "$RESTART" = "api" ]; }; then
    wait_for_api
fi

write_status success 0 "$(now_utc)"
echo "=== $MODE finished"
