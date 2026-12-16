#!/usr/bin/env bash
# Take public Forge off the internet in seconds; the tailnet (ts.net) keeps working
# (docs/incident.md, deploy/pangolin/README.md). Run on homebox:
#   sudo scripts/hosting/kill-switch.sh off                stop Newt and keep it off across reboots
#   sudo scripts/hosting/kill-switch.sh off --logout-all   also sign every account out of Forge
#   sudo scripts/hosting/kill-switch.sh on                 public again
#   scripts/hosting/kill-switch.sh status                  is the public path up?
#
# "off" stops and masks newt.service, the only way public traffic reaches the box, so guests
# get Pangolin's "no healthy target" page. Forge itself, tailscale serve and the phone app on
# the tailnet are untouched. If homebox itself is the problem, use the VPS-side switch in
# docs/incident.md instead.
# --logout-all deletes every row of Forge's sessions table (refresh tokens): everyone,
# you included, must sign in again. Access tokens already issued stay valid for up to
# jwt_access_ttl_seconds (15 min on homebox).
#
# Config: FORGE_ENV_FILE (default /etc/forge/forge.env, for FORGE_DB_PASSWORD),
# FORGE_BACKUP_DB / FORGE_BACKUP_DB_USER / FORGE_BACKUP_DB_HOST (same defaults as watchdog.sh),
# NEWT_UNIT (default newt.service).
set -euo pipefail

UNIT=${NEWT_UNIT:-newt.service}
ENV_FILE=${FORGE_ENV_FILE:-/etc/forge/forge.env}
DB_NAME=${FORGE_BACKUP_DB:-forge_live}
DB_USER=${FORGE_BACKUP_DB_USER:-forge_live}
DB_HOST=${FORGE_BACKUP_DB_HOST:-127.0.0.1}

usage() { sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
need_root() { [[ $EUID -eq 0 ]] || { echo "kill-switch: run with sudo" >&2; exit 2; }; }

status() {
    local active enabled
    active=$(systemctl is-active "$UNIT" 2>/dev/null || true)
    enabled=$(systemctl is-enabled "$UNIT" 2>/dev/null || true)
    echo "newt: $active ($enabled)"
    if [[ $active == active ]]; then echo "public Forge: ON"; else echo "public Forge: OFF"; fi
}

logout_all() {
    # Parsed, not sourced, so nothing in the env file runs (same as watchdog.sh).
    local key val pw=${FORGE_DB_PASSWORD:-}
    if [[ -z $pw && -r $ENV_FILE ]]; then
        while IFS='=' read -r key val; do
            if [[ $key == FORGE_DB_PASSWORD ]]; then
                val=${val%\"}; val=${val#\"}; val=${val%\'}; val=${val#\'}
                pw=$val
            fi
        done < "$ENV_FILE"
    fi
    local n
    n=$(PGPASSWORD=$pw PGCONNECT_TIMEOUT=5 psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" \
            -v ON_ERROR_STOP=1 -qtAc "WITH d AS (DELETE FROM sessions RETURNING 1) SELECT count(*) FROM d")
    echo "signed out: $n session(s) deleted"
}

cmd=${1:-}
case $cmd in
    off)
        need_root
        logout=0
        [[ ${2:-} == --logout-all ]] && logout=1
        [[ -n ${2:-} && $logout -eq 0 ]] && usage
        systemctl stop "$UNIT" || true
        systemctl mask "$UNIT" >/dev/null
        [[ $logout -eq 1 ]] && logout_all
        logger -t forge-kill-switch "public Forge OFF (logout_all=$logout) by ${SUDO_USER:-root}" || true
        status
        ;;
    on)
        need_root
        systemctl unmask "$UNIT" >/dev/null
        systemctl enable --now "$UNIT" >/dev/null
        logger -t forge-kill-switch "public Forge ON by ${SUDO_USER:-root}" || true
        sleep 3
        status
        ;;
    status) status ;;
    *) usage ;;
esac
