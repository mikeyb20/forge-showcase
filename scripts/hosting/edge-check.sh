#!/usr/bin/env bash
# Check public Forge from OUTSIDE (deploy/pangolin/README.md, steps 5 and 7; docs/incident.md).
# Run it from a machine that is NOT on your tailnet (laptop on a phone hotspot, or a Claude
# cloud session), after every change to the Pangolin rules and after each Forge deploy:
#   scripts/hosting/edge-check.sh https://forge.example.com
#
# How it tells the edge from Forge: Forge puts an X-Request-Id header on every answer, and
# Pangolin/Traefik do not. A path the blueprint blocks must be answered WITHOUT one (it never
# reached Forge). Each blocked path is also tried with tricks (case, //, /./, %2F, a trailing
# slash, ?x) that sometimes slip past path rules; whatever answer comes back, it must not be
# from Forge.
# Exit status: 0 = every check passed, 1 = at least one FAIL, 2 = usage error.
set -uo pipefail

BASE=${1:-}
[[ $BASE =~ ^https?://[^/]+$ ]] || { echo "usage: $0 https://forge.example.com" >&2; exit 2; }
HOST=${BASE#*://}
CURL=(curl -sS --max-time 15 --path-as-is -o /dev/null -D -)

fails=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; fails=$((fails + 1)); }
skip() { printf 'SKIP  %s\n' "$*"; }

# headers <path> -> response headers (lower-cased names), empty on a network error
headers() { "${CURL[@]}" "$BASE$1" 2>/dev/null | tr -d '\r' | sed -E 's/^([^:]+):/\L\1:/'; }
status_of() { awk 'NR==1{print $2}' <<<"$1"; }
from_forge() { grep -q '^x-request-id:' <<<"$1"; }

# ── 1. Forge (and its privacy page) answers on the public name ──
for p in / /privacy.html; do
    h=$(headers "$p")
    if [[ -z $h ]]; then fail "$p: no answer"; continue; fi
    s=$(status_of "$h")
    if [[ $s == 200 ]] && from_forge "$h"; then pass "$p: 200 from Forge"
    else fail "$p: expected 200 from Forge, got $s$(from_forge "$h" || echo ' (not Forge)')"; fi
done

# ── 2. TLS, redirect, HSTS ──────────────────────────────────────
if [[ $BASE == https://* ]]; then
    if curl -sS --max-time 15 -o /dev/null "$BASE/" 2>/dev/null; then pass "certificate is valid for $HOST"
    else fail "certificate check failed for $HOST"; fi
    h=$(curl -sS --max-time 15 -o /dev/null -D - "http://$HOST/" 2>/dev/null | tr -d '\r')
    if [[ $(status_of "$h") =~ ^30[178]$ ]] && grep -qi "^location: https://$HOST" <<<"$h"; then
        pass "http:// redirects to https://"
    else fail "http:// does not redirect to https:// (got $(status_of "$h"))"; fi
    h=$(headers /)
    if grep -qi '^strict-transport-security: .*max-age=[1-9]' <<<"$h"; then pass "HSTS header set"
    else fail "no Strict-Transport-Security header on /"; fi
    if curl -sS --max-time 15 --tls-max 1.1 -o /dev/null "$BASE/" 2>/dev/null; then
        fail "TLS 1.1 or older is accepted"
    else pass "TLS 1.1 and older refused"; fi
else
    skip "TLS, redirect and HSTS checks (not https)"
fi

# ── 3. Tailnet-only paths are blocked at the edge ───────────────
blocked=(
    /api/v1/admin /api/v1/admin/users /api/v1/admin/users/1 /api/v1/admin/config
    /api/v1/invites /api/v1/invites/1 /api/v1/tokens /api/v1/tokens/1
    /api/v1/assistant/settings /api/v1/assistant/storage-map /assistant /assistant/usage
    /library /library/x /kiwix /kiwix/x /downloads /downloads/forge-latest.apk /readyz /api/health
)
variants() {
    local p=$1
    printf '%s\n' "$p" "$p/" "$p?x=1" "/$p" "/.$p" "${p^^}"
    # Encode the last slash: /api/v1/admin%2Fusers
    [[ ${p%/*} != "" ]] && printf '%s\n' "${p%/*}%2F${p##*/}"
}
for p in "${blocked[@]}"; do
    bad=""
    while IFS= read -r v; do
        h=$(headers "$v")
        [[ -z $h ]] && continue
        if from_forge "$h"; then bad+=" $v=$(status_of "$h")"; fi
    done < <(variants "$p")
    if [[ -z $bad ]]; then pass "$p blocked at the edge"
    else fail "$p reached Forge:$bad"; fi
done

# The one invite path signup needs stays open (Forge answers; 4xx for a bad code is fine).
h=$(headers /api/v1/invites/validate)
if from_forge "$h"; then pass "/api/v1/invites/validate reaches Forge"
else fail "/api/v1/invites/validate is blocked (signup with a code would break)"; fi

# ── 4. Nothing else listens on the public address ───────────────
if [[ $BASE == https://* ]]; then
    for port in 22 2019 3000 3001 3002 5432 8080 8090 9090; do
        if timeout 5 bash -c "exec 3<>/dev/tcp/$HOST/$port" 2>/dev/null; then
            fail "port $port is open on $HOST"
        else pass "port $port closed"; fi
    done
else
    skip "port checks (not https)"
fi

echo
if [[ $fails -eq 0 ]]; then echo "edge-check: all checks passed"; exit 0; fi
echo "edge-check: $fails check(s) failed"; exit 1
