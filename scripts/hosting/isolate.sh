#!/usr/bin/env bash
# H9: move Forge on homebox off the desktop user into its own sandboxed system user
# (docs/hosting-homebox.md, "H9. Keep Forge away from the rest of the PC").
#
#   scripts/hosting/isolate.sh check            read-only: what apply would change, and blockers
#   sudo scripts/hosting/isolate.sh apply       backup, switch users + sandboxed units, restart, verify
#   sudo scripts/hosting/isolate.sh rollback    put back the old units, owners and server.conf
#   sudo scripts/hosting/isolate.sh firewall    block incoming connections except Tailscale and the home LAN
#   sudo scripts/hosting/isolate.sh firewall-off
#   scripts/hosting/isolate.sh score            systemd's exposure score for each Forge unit
#
# Run from the forge checkout on homebox (~/forge-main), after deploying a release that has
# this script (deploy.sh then also installs /opt/forge/bin/backup.sh). apply is safe to run twice.
# If Forge doesn't come back healthy, apply rolls itself back.
# Test hooks: FORGE_ETC (/etc/forge), UNIT_DIR (/etc/systemd/system), FORGE_HEALTH_URL.
set -uo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
ETC=${FORGE_ETC:-/etc/forge}
UNIT_DIR=${UNIT_DIR:-/etc/systemd/system}
STATE=/var/lib/forge-h9
HEALTH_URL=${FORGE_HEALTH_URL:-http://127.0.0.1:8080/api/health}
DESKTOP_USER=${FORGE_DESKTOP_USER:-homebox}
UNITS=(forge forge-backup kiwix-serve forge-llm)
# Paths whose owner/mode apply changes (recorded first so rollback can put them back).
OWNED_PATHS=(/srv/forge/storage /srv/forge/downloads /srv/forge/games /var/lib/forge /var/log/forge
             /var/backups/forge "$ETC/automation_ed25519" "$ETC/automation_ed25519.pub")

say()  { printf '[isolate] %s\n' "$*"; }
pass() { say "PASS  $*"; }
warn() { say "WARN  $*"; warns=$((warns + 1)); }
block(){ say "BLOCK $*"; blocks=$((blocks + 1)); }
info() { say "INFO  $*"; }
warns=0; blocks=0

need_root() { [[ $EUID -eq 0 ]] || { echo "[isolate] run this with sudo" >&2; exit 2; }; }
unit_installed() { [[ -f $UNIT_DIR/$1.service ]]; }
conf_value() { sed -n "s/^$1=//p" "$ETC/server.conf" 2>/dev/null | tail -n 1; }

# ------------------------------------------------------------------------------------------
check() {
  say "checking $(hostname) at $(date -Is)"
  local sv; sv=$(systemctl --version 2>/dev/null | awk 'NR==1{print $2}')
  if [[ -z $sv ]]; then block "systemd not found"
  elif (( sv < 247 )); then block "systemd $sv is too old for this sandbox (needs 247+)"
  else pass "systemd $sv"; fi
  info "OS: $(. /etc/os-release 2>/dev/null; echo "${PRETTY_NAME:-unknown}")"
  if command -v pg_lsclusters >/dev/null; then
    info "Postgres clusters: $(pg_lsclusters -h 2>/dev/null | awk '{printf "%s/%s(%s) ", $1, $2, $4}')"
  else
    info "Postgres: $(psql -V 2>/dev/null || echo 'psql not found')"
  fi

  # Current state of the units.
  local u cur
  for u in "${UNITS[@]}"; do
    if unit_installed "$u"; then
      cur=$(sed -n 's/^User=//p;s/^DynamicUser=yes/(dynamic)/p' "$UNIT_DIR/$u.service" | head -n 1)
      info "$u.service installed, runs as: ${cur:-root}"
    else
      info "$u.service not installed (skipped)"
    fi
  done
  unit_installed forge || block "forge.service is not installed in $UNIT_DIR (do H1 first)"
  if id forge >/dev/null 2>&1; then pass "user forge exists ($(id forge))"; else info "user forge will be created"; fi

  # Forge must not need anything in /home once ProtectHome=yes.
  if grep -nE '^[a-z_]+=.*/home/' "$ETC/server.conf" 2>/dev/null; then
    block "server.conf points into /home (lines above); move those files first"
  else
    pass "server.conf has no paths in /home"
  fi
  if [[ -r $ETC/forge.env ]] && grep -qE '/home/' "$ETC/forge.env"; then
    block "forge.env mentions /home"
  fi

  # Paths Forge needs.
  local p
  for p in "${OWNED_PATHS[@]}"; do
    if [[ -e $p ]]; then info "$(stat -c '%U:%G %a' "$p") $p"; else info "missing (ok) $p"; fi
  done
  [[ -d /srv/forge/storage ]] || block "/srv/forge/storage missing"
  [[ -x /opt/forge/bin/backup.sh ]] && pass "/opt/forge/bin/backup.sh installed" \
    || info "/opt/forge/bin/backup.sh missing: apply installs it from this checkout"

  # The library: Forge (folder browser) and kiwix read it as users other than the drive owner.
  local lib; lib=$(readlink -f /srv/library 2>/dev/null || true)
  if [[ -n $lib && -d $lib ]]; then
    info "library: /srv/library -> $lib"
    if [[ $lib != /mnt/storage/library && $lib != /srv/* ]]; then
      warn "library is at $lib; the units bind /mnt/storage/library only. Edit BindReadOnlyPaths first"
    fi
    if sudo -n -u nobody test -r "$lib" -a -x "$lib" 2>/dev/null; then
      pass "library readable by other users"
    elif [[ $EUID -ne 0 ]] && ! sudo -n true 2>/dev/null; then
      info "can't test library permissions without sudo; run: sudo $0 check"
    else
      block "library not readable by other users (NTFS mount options?): $(findmnt -no OPTIONS -T "$lib")"
    fi
  else
    info "no /srv/library (library steps skipped)"
  fi
  if findmnt -n /mnt/storage >/dev/null 2>&1; then
    info "/mnt/storage: $(findmnt -no FSTYPE,OPTIONS /mnt/storage)"
  fi

  local roots; roots=$(conf_value storage_browse_roots)
  info "storage_browse_roots=$roots"
  [[ $roots == *forge-backup* ]] && info "apply removes /mnt/storage/forge-backup from storage_browse_roots"

  # Network listeners not on localhost (what the firewall step would affect).
  if command -v ss >/dev/null; then
    info "listening on more than localhost:"
    ss -tulnH 2>/dev/null | awk '$5 !~ /^(127\.|\[::1\]|::1)/ {print "          " $1, $5}' | sort -u
  fi
  command -v ufw >/dev/null && info "ufw: $(ufw status 2>/dev/null | head -n 1 || echo 'needs sudo to read')"

  echo
  if (( blocks )); then say "RESULT: $blocks blocker(s), $warns warning(s). Fix the BLOCK lines before apply."; return 1; fi
  say "RESULT: ready for apply ($warns warning(s))."
}

# ------------------------------------------------------------------------------------------
record_state() {
  mkdir -p "$STATE" && chmod 700 "$STATE"
  local u p
  for u in "${UNITS[@]}"; do
    if unit_installed "$u" && [[ ! -e $STATE/$u.service ]]; then cp -p "$UNIT_DIR/$u.service" "$STATE/$u.service"; fi
  done
  [[ -e $STATE/server.conf ]] || cp -p "$ETC/server.conf" "$STATE/server.conf"
  if [[ ! -e $STATE/owners.txt ]]; then
    for p in "${OWNED_PATHS[@]}"; do
      [[ -e $p ]] && find "$p" -xdev -printf '%u:%g %m %p\n'
    done >"$STATE/owners.txt"
  fi
}

restore_owners() {
  [[ -f $STATE/owners.txt ]] || return 0
  local owner mode path
  while read -r owner mode path; do
    [[ -e $path ]] || continue
    chown -h "$owner" "$path" && chmod "$mode" "$path" 2>/dev/null
  done <"$STATE/owners.txt"
}

wait_healthy() {
  local i
  for i in $(seq 1 30); do
    curl -fs -o /dev/null "$HEALTH_URL" && return 0
    sleep 1
  done
  return 1
}

apply() {
  need_root
  check || { say "apply stopped: fix the blockers first"; exit 1; }
  echo
  say "1/7 backup with the current setup"
  systemctl start forge-backup.service || { say "FAIL backup failed; nothing changed"; exit 1; }
  pass "backup done"

  say "2/7 saving the current units, owners and server.conf to $STATE (for rollback)"
  record_state && pass "saved"

  say "3/7 user forge"
  if ! id forge >/dev/null 2>&1; then
    useradd --system --user-group --home-dir /var/lib/forge --no-create-home --shell /usr/sbin/nologin \
      --comment "Forge server" forge || { say "FAIL useradd"; exit 1; }
  fi
  pass "$(id forge)"

  say "4/7 owners and modes"
  chown -R forge:forge /srv/forge/storage && chmod 750 /srv/forge/storage
  mkdir -p /var/lib/forge /var/log/forge
  chown -R forge:forge /var/lib/forge /var/log/forge && chmod 750 /var/lib/forge /var/log/forge
  local k
  for k in "$ETC/automation_ed25519" "$ETC/automation_ed25519.pub"; do
    [[ -e $k ]] && chown forge:forge "$k"
  done
  [[ -e $ETC/automation_ed25519 ]] && chmod 600 "$ETC/automation_ed25519"
  # Only Forge (group) and root read the config; other accounts on the box don't (check-secrets.py).
  [[ -e $ETC/server.conf ]] && chown root:forge "$ETC/server.conf" && chmod 640 "$ETC/server.conf"
  if [[ -d /srv/forge/games ]]; then
    # Owner stays forge-build (it writes the builds); Forge reads through the group.
    chgrp -R forge /srv/forge/games
  fi
  if [[ -d /srv/forge/downloads ]]; then
    # The desktop user still copies APKs in; new files take the forge group (setgid).
    chgrp -R forge /srv/forge/downloads && chmod 2775 /srv/forge/downloads && chmod -R g+rX /srv/forge/downloads
  fi
  mkdir -p /var/backups/forge
  chown -R root:root /var/backups/forge && chmod 711 /var/backups/forge
  local d
  for d in /var/backups/forge/restic /var/backups/forge/staging; do [[ -d $d ]] && chmod 700 "$d"; done
  [[ -f /var/backups/forge/last-success ]] && chmod 644 /var/backups/forge/last-success
  # Dumps written before audit A-4 were world-readable.
  [[ -d /var/backups/forge/staging ]] && find /var/backups/forge/staging -type f -exec chmod 600 {} +
  pass "owners set"

  say "5/7 server.conf: backups out of the Assistant's folder browser"
  sed -i -E '/^storage_browse_roots=/{s#,?/mnt/storage/forge-backup/?##g;s#=,#=#}' "$ETC/server.conf"
  info "$(grep '^storage_browse_roots=' "$ETC/server.conf" || echo 'storage_browse_roots not set')"

  say "6/7 sandboxed units"
  mkdir -p /opt/forge/bin
  [[ -x /opt/forge/bin/backup.sh ]] || install -m 755 -o root -g root "$REPO/scripts/backup.sh" /opt/forge/bin/backup.sh
  install -m 644 "$REPO/deploy/homebox/forge.service" "$UNIT_DIR/forge.service"
  install -m 644 "$REPO/deploy/homebox/forge-backup.service" "$UNIT_DIR/forge-backup.service"
  unit_installed kiwix-serve && install -m 644 "$REPO/deploy/offline/kiwix-serve.service" "$UNIT_DIR/kiwix-serve.service"
  unit_installed forge-llm && install -m 644 "$REPO/deploy/assistant/forge-llm.service" "$UNIT_DIR/forge-llm.service"
  systemctl daemon-reload
  systemctl restart forge
  if ! wait_healthy; then
    say "FAIL Forge didn't come back healthy as user forge; rolling back"
    journalctl -u forge -n 30 --no-pager | sed 's/^/    /'
    rollback
    exit 1
  fi
  pass "Forge healthy as $(systemctl show -p User --value forge)"
  local u
  for u in kiwix-serve forge-llm; do
    if unit_installed "$u" && systemctl is-enabled --quiet "$u" 2>/dev/null; then
      systemctl restart "$u"; sleep 3
      if systemctl is-active --quiet "$u"; then pass "$u running"; else warn "$u failed: sudo journalctl -u $u -n 30"; fi
    fi
  done

  say "7/7 backup with the new setup"
  if systemctl start forge-backup.service; then pass "backup done as the sandboxed root service"
  else warn "backup failed under the new unit: sudo journalctl -u forge-backup -n 40"; fi
  echo
  score
  echo
  say "DONE. Undo everything with: sudo $0 rollback"
}

rollback() {
  need_root
  [[ -d $STATE ]] || { say "nothing to roll back ($STATE missing)"; return 1; }
  local u
  for u in "${UNITS[@]}"; do
    [[ -f $STATE/$u.service ]] && cp -p "$STATE/$u.service" "$UNIT_DIR/$u.service"
  done
  [[ -f $STATE/server.conf ]] && cp -p "$STATE/server.conf" "$ETC/server.conf"
  restore_owners
  systemctl daemon-reload
  systemctl restart forge
  for u in kiwix-serve forge-llm; do
    systemctl is-enabled --quiet "$u" 2>/dev/null && systemctl restart "$u"
  done
  if wait_healthy; then pass "rolled back; Forge healthy as $(systemctl show -p User --value forge)"
  else say "FAIL Forge not healthy after rollback: sudo journalctl -u forge -n 50"; fi
  # Keep $STATE so a second rollback still works; apply reuses the saved originals.
}

score() {
  local u
  for u in "${UNITS[@]}"; do
    unit_installed "$u" || continue
    printf '[isolate] score %-13s %s\n' "$u" \
      "$(systemd-analyze security "$u.service" 2>/dev/null | tail -n 1 | sed 's/.*exposure level for [^:]*: //')"
  done
}

firewall() {
  need_root
  command -v ufw >/dev/null || { say "ufw not installed: sudo apt install ufw"; exit 1; }
  local lan; lan=$(ip -4 route show scope link 2>/dev/null | awk '$1 ~ /\// && $0 !~ /tailscale|docker|virbr|br-/ {print $1; exit}')
  [[ -n $lan ]] || { say "couldn't find the home LAN subnet; nothing changed"; exit 1; }
  say "allowing: everything on tailscale0, and the home LAN $lan; denying other incoming"
  ufw default deny incoming && ufw default allow outgoing &&
  ufw allow in on tailscale0 && ufw allow from "$lan" &&
  ufw --force enable && ufw status verbose
}

case ${1:-} in
  check) check ;;
  apply) apply ;;
  rollback) rollback ;;
  score) score ;;
  firewall) firewall ;;
  firewall-off) need_root; ufw disable ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
