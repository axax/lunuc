#!/usr/bin/env bash
#
# Install / update certbot to a version that knows "--preferred-profile" (>= 4.0).
#
#   update-certbot.sh
#
# The first way that gives a new enough version is used:
# 1. apt:  only if certbot is an apt package and the distribution offers a new enough version
# 2. snap: recommended by the certbot project, updates itself (only if snapd is installed)
# 3. pip:  virtual environment in /opt/certbot
#
# snap / pip: /usr/local/bin/certbot links to the new version. An old apt package stays installed (it comes
# after /usr/local/bin in the PATH), only its renew timer is switched over. Certificates, accounts and
# renewal settings in /etc/letsencrypt are not touched. On an error the previous link is restored.
#
# Started from the cms page system/hostrules (api/util/systemRuntime.mjs), status in local_tmp/update/status.json.

set -e

cd "$(dirname "$0")"
cd ..
ROOT_DIR=$(pwd)

MIN_MAJOR=4
LINK=/usr/local/bin/certbot
VENV_DIR=/opt/certbot

TASK=certbot
FAIL_MESSAGE="the previous certbot version stays active"
. "$ROOT_DIR/shell/lib/update-common.sh"

# certbot_version <command>: e.g. 2.9.0, empty if it can't be started
certbot_version() {
    "$1" --version 2>/dev/null | sed -n 's/^certbot \([0-9][0-9.]*\).*/\1/p' | head -n1
}

# new_enough <version>
new_enough() {
    [ -n "$1" ] && [ "${1%%.*}" -ge "$MIN_MAJOR" ]
}

finish() {
    hash -r
    TO=$(certbot_version certbot)
    write_status success 0 "$(now_utc)"
    echo "=== certbot ${FROM:-(not installed)} -> $TO ($(command -v certbot))"
    exit 0
}

FROM=$(certbot_version certbot || true)
TO=""
write_status running
echo "=== $(date) certbot update (installed: ${FROM:-none}) as $(id -un)"

if new_enough "$FROM"; then
    echo "certbot $FROM is new enough"
    finish
fi
if ! command -v apt-get >/dev/null 2>&1; then
    echo "only supported with apt (Debian / Ubuntu)"
    exit 1
fi
APT="$SUDO env DEBIAN_FRONTEND=noninteractive apt-get"

# plugins used by the existing certificates: snap / pip would not have the dns plugins of the apt packages,
# the renewal of these certificates would fail -> stop before anything is changed
AUTHENTICATORS=$($SUDO sh -c 'cat /etc/letsencrypt/renewal/*.conf 2>/dev/null' \
    | sed -n 's/^ *\(authenticator\|installer\) *= *//p' | sort -u || true)
for name in $AUTHENTICATORS; do
    case "$name" in
        webroot|standalone|manual|nginx|apache|None) ;;
        *) echo "certificates of this server use the certbot plugin '$name' - update certbot and the plugin manually"; exit 1;;
    esac
done

LINK_CHANGED=false
SNAP_INSTALLED=false

restore_link() {
    if [ "$LINK_CHANGED" = true ]; then
        $SUDO rm -f "$LINK"
        if [ -e "$LINK.bak" ] || [ -L "$LINK.bak" ]; then
            $SUDO mv -f "$LINK.bak" "$LINK"
        fi
        LINK_CHANGED=false
    fi
    hash -r
}

on_failure() {
    restore_link
}

# activate <file>: link to the new certbot, only kept if "certbot" really is the new version afterwards
activate() {
    version=$(certbot_version "$1" || true)
    if ! new_enough "$version"; then
        echo "$1: version ${version:-unknown} is not usable"
        return 1
    fi
    LINK_CHANGED=true
    if [ -e "$LINK" ] || [ -L "$LINK" ]; then
        $SUDO mv -f "$LINK" "$LINK.bak" || return 1
    fi
    $SUDO ln -s "$1" "$LINK" || return 1
    hash -r
    if ! new_enough "$(certbot_version certbot || true)"; then
        echo "$(command -v certbot) comes before $LINK in the PATH"
        restore_link
        return 1
    fi
}

echo "=== apt-get update"
$APT update -qq || echo "apt-get update reported errors"

# --- 1. apt
if dpkg-query -W -f='${db:Status-Status}' certbot 2>/dev/null | grep -qx installed; then
    CANDIDATE=$(apt-cache policy certbot | awk '/Candidate:/{print $2}')
    echo "apt package, available: ${CANDIDATE:-none}"
    if new_enough "$(printf '%s' "$CANDIDATE" | sed -n 's/^\([0-9]*:\)\{0,1\}\([0-9][0-9.]*\).*/\2/p')"; then
        echo "=== apt-get install certbot"
        if $APT install -y --only-upgrade -o Dpkg::Options::=--force-confold certbot; then
            hash -r
            if new_enough "$(certbot_version certbot || true)"; then
                finish
            fi
        fi
    fi
fi

# --- 2. snap
if command -v snap >/dev/null 2>&1; then
    echo "=== snap"
    if snap list certbot >/dev/null 2>&1; then
        $SUDO snap refresh certbot || true
    elif $SUDO snap install --classic certbot; then
        SNAP_INSTALLED=true
    fi
    if [ -x /snap/bin/certbot ] && activate /snap/bin/certbot; then
        # the snap has its own renew timer
        if systemctl is-enabled --quiet certbot.timer 2>/dev/null; then
            $SUDO systemctl disable --now certbot.timer || echo "certbot.timer could not be disabled"
        fi
        finish
    fi
    echo "snap can't be used, trying pip"
    if [ "$SNAP_INSTALLED" = true ]; then
        $SUDO snap remove certbot || true
    fi
fi

# --- 3. pip in a virtual environment
echo "=== pip ($VENV_DIR)"
PIP_PACKAGES="certbot"
APT_PACKAGES="python3 python3-venv"
case " $(echo $AUTHENTICATORS) " in *" nginx "*) PIP_PACKAGES="$PIP_PACKAGES certbot-nginx";; esac
case " $(echo $AUTHENTICATORS) " in *" apache "*)
    PIP_PACKAGES="$PIP_PACKAGES certbot-apache"
    APT_PACKAGES="$APT_PACKAGES libaugeas0";;
esac
$APT install -y $APT_PACKAGES
$SUDO python3 -m venv "$VENV_DIR"
$SUDO "$VENV_DIR/bin/pip" install --quiet --upgrade pip
$SUDO "$VENV_DIR/bin/pip" install --quiet --upgrade $PIP_PACKAGES
activate "$VENV_DIR/bin/certbot"

# the renew timer of the apt package has to use the new version, too
if systemctl cat certbot.service >/dev/null 2>&1; then
    $SUDO mkdir -p /etc/systemd/system/certbot.service.d
    printf '[Service]\nExecStart=\nExecStart=%s -q renew --no-random-sleep-on-renew\n' "$LINK" \
        | $SUDO tee /etc/systemd/system/certbot.service.d/lunuc.conf >/dev/null
    $SUDO systemctl daemon-reload
fi
finish
