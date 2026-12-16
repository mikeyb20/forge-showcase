#!/usr/bin/env bash
# Outage drill, box side. Run on the Forge box while the router's WAN cable is out.
# Prints PASS/FAIL per check and never changes anything. See docs/offline.md.
set -uo pipefail

LIBRARY_ROOT=${LIBRARY_ROOT:-/srv/library}
FORGE_URL=${FORGE_URL:-http://127.0.0.1:8080}
KIWIX_URL=${KIWIX_URL:-http://127.0.0.1:8090/kiwix}
fails=0
check() { local name=$1; shift; if "$@" >/dev/null 2>&1; then echo "PASS  $name"; else echo "FAIL  $name"; fails=$((fails + 1)); fi; }

echo "== $(date -Is) on $(hostname)"
check "internet is really down (1.1.1.1 unreachable)"   bash -c '! ping -c1 -W2 1.1.1.1'
check "forge.service active"                             systemctl is-active --quiet forge
check "postgresql active"                                systemctl is-active --quiet postgresql
check "Forge /api/health answers"                        curl -fsS -m5 "$FORGE_URL/api/health"
check "tailscaled active"                                systemctl is-active --quiet tailscaled
check "tailscale reports a running backend"              bash -c 'tailscale status --json | grep -q "\"BackendState\": *\"Running\""'
check "tailscale serve still configured"                 bash -c 'tailscale serve status | grep -q .'
check "kiwix-serve answers (skip if not installed yet)"  curl -fsS -m5 "$KIWIX_URL/"
check "library checksums OK"                             bash -c "cd '$LIBRARY_ROOT' && sha256sum --quiet -c SHA256SUMS"
# 93600 s = 26 h, the same limit as BACKUP_STALE_HOURS in frontend/src/components/dashboard/backupStatus.ts
check "local backup ran in the last 26 h"                bash -c 'f=/var/backups/forge/last-success; [ -f "$f" ] && [ $(( $(date +%s) - $(date -d "$(cat $f)" +%s) )) -lt 93600 ]'
echo "== $fails failed"
tailscale status 2>/dev/null | head -20
exit $(( fails > 0 ))
