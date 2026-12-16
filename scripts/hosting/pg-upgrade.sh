#!/usr/bin/env bash
# H10: upgrade homebox's Postgres 14 (end of life 2026-11-12) to 16, the version Forge's
# tests run on (docs/hosting-homebox.md, "H10. Upgrade Postgres").
#
#   scripts/hosting/pg-upgrade.sh check            read-only: clusters, versions, disk space, blockers
#   sudo scripts/hosting/pg-upgrade.sh run         backup, stop Forge, copy-upgrade 14 -> 16, start, verify
#   sudo scripts/hosting/pg-upgrade.sh rollback    back to the untouched 14 cluster (loses changes made since run)
#   sudo scripts/hosting/pg-upgrade.sh cleanup     after a week of good backups: drop the old 14 cluster
#
# Uses Debian/Ubuntu's postgresql-common (pg_upgradecluster -m upgrade, copy mode). The old 14
# cluster stays on disk, stopped, on port 5433, so rollback is quick. The new cluster takes
# port 5432 and every setting, role, password and database (forge_live and any others).
# Env: FROM (14), TO (16), FORGE_HEALTH_URL.
set -uo pipefail

FROM=${FROM:-14}
TO=${TO:-16}
CLUSTER=main
HEALTH_URL=${FORGE_HEALTH_URL:-http://127.0.0.1:8080/api/health}

say()  { printf '[pg-upgrade] %s\n' "$*"; }
pass() { say "PASS  $*"; }
warn() { say "WARN  $*"; }
block(){ say "BLOCK $*"; blocks=$((blocks + 1)); }
info() { say "INFO  $*"; }
blocks=0
need_root() { [[ $EUID -eq 0 ]] || { echo "[pg-upgrade] run this with sudo" >&2; exit 2; }; }
has_cluster() { pg_lsclusters -h 2>/dev/null | awk -v v="$1" -v c="$CLUSTER" '$1==v && $2==c {f=1} END {exit !f}'; }
cluster_field() { pg_lsclusters -h 2>/dev/null | awk -v v="$1" -v c="$CLUSTER" -v n="$2" '$1==v && $2==c {print $n}'; }

wait_healthy() {
  local i
  for i in $(seq 1 30); do curl -fs -o /dev/null "$HEALTH_URL" && return 0; sleep 1; done
  return 1
}

check() {
  info "OS: $(. /etc/os-release 2>/dev/null; echo "${PRETTY_NAME:-unknown} (${VERSION_CODENAME:-?}, based on ${UBUNTU_CODENAME:-?})")"
  command -v pg_lsclusters >/dev/null || { block "postgresql-common not installed (no pg_lsclusters)"; echo; return 1; }
  info "clusters:"; pg_lsclusters | sed 's/^/          /'
  if has_cluster "$TO"; then
    if has_cluster "$FROM"; then info "both $FROM and $TO exist: run already happened (rollback or cleanup next)"
    else pass "already on $TO"; fi
    return 0
  fi
  has_cluster "$FROM" || block "no $FROM/$CLUSTER cluster to upgrade"
  [[ $(cluster_field "$FROM" 4) == online ]] || warn "$FROM/$CLUSTER is not running (run starts it for the upgrade)"
  [[ $(cluster_field "$FROM" 3) == 5432 ]] || warn "$FROM/$CLUSTER is on port $(cluster_field "$FROM" 3), not 5432"

  if [[ -x /usr/lib/postgresql/$TO/bin/postgres ]]; then
    pass "postgresql-$TO installed"
  # Read the candidate into a variable first: with pipefail, `apt-cache policy | grep -q` fails when
  # grep exits early and apt-cache gets SIGPIPE on a long version table (homebox, 2026-12-14).
  elif cand=$(apt-cache policy "postgresql-$TO" 2>/dev/null | sed -n 's/^ *Candidate: *//p') \
       && [[ $cand =~ ^[0-9] ]]; then
    pass "postgresql-$TO available from apt ($cand)"
  else
    block "postgresql-$TO isn't available from your apt sources: add the PostgreSQL apt repo first (H10 step 1)"
  fi

  local datadir need free
  datadir=$(cluster_field "$FROM" 6)
  if [[ -n $datadir ]] && sudo -n true 2>/dev/null; then
    need=$(sudo du -sk "$datadir" 2>/dev/null | awk '{print $1}')
    free=$(df -Pk /var/lib/postgresql | awk 'NR==2 {print $4}')
    info "data: $(( need / 1024 )) MB in $datadir; free on /var/lib/postgresql: $(( free / 1024 )) MB"
    (( free > need * 2 )) && pass "enough disk for a copy upgrade" || block "need at least twice the data size free"
  else
    info "run with sudo to check disk space"
  fi
  if sudo -n true 2>/dev/null; then
    local ext
    ext=$(sudo -u postgres psql -XAtp "$(cluster_field "$FROM" 3)" -c \
      "SELECT string_agg(datname, ' ') FROM pg_database WHERE datallowconn AND NOT datistemplate" 2>/dev/null)
    info "databases: ${ext:-?}"
  fi
  echo
  if (( blocks )); then say "RESULT: $blocks blocker(s). Fix the BLOCK lines first."; return 1; fi
  say "RESULT: ready for run."
}

run() {
  need_root
  check || { say "run stopped: fix the blockers first"; exit 1; }
  has_cluster "$TO" && { say "already upgraded; nothing to do"; exit 0; }
  echo
  say "1/6 install postgresql-$TO"
  [[ -x /usr/lib/postgresql/$TO/bin/postgres ]] || DEBIAN_FRONTEND=noninteractive apt-get install -y "postgresql-$TO" \
    || { say "FAIL apt install; nothing changed"; exit 1; }
  # Installing a new major makes an empty $TO/main on port 5433 on some setups; pg_upgradecluster needs it gone.
  if has_cluster "$TO"; then
    local n; n=$(sudo -u postgres psql -XAtp "$(cluster_field "$TO" 3)" -c "SELECT count(*) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres'" 2>/dev/null || echo 1)
    [[ $n == 0 ]] || { say "FAIL $TO/$CLUSTER exists and has databases; stopping"; exit 1; }
    pg_dropcluster --stop "$TO" "$CLUSTER" && info "dropped the empty $TO/$CLUSTER the package made"
  fi
  pass "postgresql-$TO installed"

  say "2/6 backup on $FROM"
  systemctl start forge-backup.service || { say "FAIL backup failed; nothing changed"; exit 1; }
  pass "backup done"

  say "3/6 stop Forge and its timers"
  systemctl stop forge-watchdog.timer 2>/dev/null
  systemctl stop forge
  pass "Forge stopped"

  say "4/6 upgrade $FROM -> $TO (copy mode; the old cluster stays for rollback)"
  if ! pg_upgradecluster -v "$TO" -m upgrade "$FROM" "$CLUSTER"; then
    say "FAIL pg_upgradecluster; starting Forge again on $FROM"
    pg_ctlcluster "$FROM" "$CLUSTER" start 2>/dev/null
    systemctl start forge; systemctl start forge-watchdog.timer 2>/dev/null
    exit 1
  fi
  pass "upgraded: $(pg_lsclusters -h | awk '{printf "%s/%s port %s %s; ", $1, $2, $3, $4}')"
  [[ $(cluster_field "$TO" 3) == 5432 ]] || warn "new cluster is not on 5432: Forge's db_connection uses port 5432"
  # Keep the old cluster off so nothing writes to it by mistake.
  pg_ctlcluster "$FROM" "$CLUSTER" stop 2>/dev/null
  systemctl disable "postgresql@$FROM-$CLUSTER" 2>/dev/null

  say "5/6 start Forge on $TO"
  systemctl start forge
  if ! wait_healthy; then
    say "FAIL Forge not healthy on $TO; rolling back"
    journalctl -u forge -n 30 --no-pager | sed 's/^/    /'
    rollback; exit 1
  fi
  systemctl start forge-watchdog.timer 2>/dev/null
  pass "Forge healthy; server: $(sudo -u postgres psql -XAtp 5432 -c 'SHOW server_version')"
  sudo -u postgres vacuumdb --all --analyze-in-stages -p 5432 >/dev/null 2>&1 && pass "statistics rebuilt (analyze)"

  say "6/6 backup on $TO"
  if systemctl start forge-backup.service; then pass "backup done"
  else warn "backup failed on $TO: sudo journalctl -u forge-backup -n 40"; fi
  echo
  say "DONE. Keep the old cluster a week, then: sudo $0 cleanup   (undo before that: sudo $0 rollback)"
}

rollback() {
  need_root
  has_cluster "$FROM" || { say "no $FROM cluster left to go back to"; return 1; }
  say "going back to $FROM (changes made on $TO since the upgrade are lost)"
  systemctl stop forge
  has_cluster "$TO" && pg_dropcluster --stop "$TO" "$CLUSTER"
  local conf=/etc/postgresql/$FROM/$CLUSTER/postgresql.conf
  sed -i -E 's/^port *= *[0-9]+/port = 5432/' "$conf"
  systemctl enable "postgresql@$FROM-$CLUSTER" 2>/dev/null
  pg_ctlcluster "$FROM" "$CLUSTER" start
  systemctl start forge
  if wait_healthy; then pass "back on $FROM; Forge healthy"; else say "FAIL Forge not healthy: sudo journalctl -u forge -n 50"; fi
  systemctl start forge-watchdog.timer 2>/dev/null
}

cleanup() {
  need_root
  has_cluster "$TO" || { say "not upgraded yet; nothing to clean"; exit 1; }
  [[ $(cluster_field "$TO" 4) == online ]] || { say "$TO/$CLUSTER is not running; stopping"; exit 1; }
  if has_cluster "$FROM"; then pg_dropcluster --stop "$FROM" "$CLUSTER" && pass "dropped the old $FROM cluster"; fi
  DEBIAN_FRONTEND=noninteractive apt-get remove -y "postgresql-$FROM" "postgresql-client-$FROM" >/dev/null 2>&1 \
    && pass "removed postgresql-$FROM packages"
  pg_lsclusters
}

case ${1:-} in
  check) check ;;
  run) run ;;
  rollback) rollback ;;
  cleanup) cleanup ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
