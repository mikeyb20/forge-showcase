#!/usr/bin/env bash
# Browser smoke test (same steps as .github/workflows/e2e.yml): starts a throwaway Debug
# forge-server that serves frontend/dist on its own port, runs e2e/smoke/core.mjs against
# it, then checks the server log for sanitizer reports. Called by `scripts/ci.sh --e2e`.
#
#   scripts/e2e-smoke.sh [workdir]
# Env: FORGE_E2E_PORT (default 18081, so it never clashes with a live forge.service on 8080),
#      FORGE_CHROME (default: first of /opt/pw-browsers/chromium, google-chrome, chromium).
# Needs server/build/forge-server and frontend/dist (scripts/ci.sh builds both), ffmpeg,
# and the dev Postgres. Safe to run twice; stops only the server it started.
set -uo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
WORK=${1:-/tmp/forge-e2e}
PORT=${FORGE_E2E_PORT:-18081}
GAMES_PORT=$((PORT + 1))
mkdir -p "$WORK/storage" "$WORK/smoke" "$WORK/games"

if [ -z "${FORGE_CHROME:-}" ]; then
  for c in /opt/pw-browsers/chromium /usr/bin/google-chrome /usr/bin/chromium; do
    [ -e "$c" ] && { FORGE_CHROME=$c; break; }
  done
fi
[ -d "${FORGE_CHROME:-}" ] && FORGE_CHROME=$(find "$FORGE_CHROME" -name chrome -type f | head -1)
[ -x "${FORGE_CHROME:-}" ] || { echo "no Chrome found; set FORGE_CHROME"; exit 1; }
[ -x "$REPO/server/build/forge-server" ] || { echo "server/build/forge-server missing (run scripts/ci.sh --server)"; exit 1; }
[ -f "$REPO/frontend/dist/index.html" ] || { echo "frontend/dist missing (npm -w frontend run build)"; exit 1; }
if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then echo "port $PORT is already in use"; exit 1; fi

[ -d "$REPO/e2e/node_modules" ] || npm --prefix "$REPO/e2e" ci

export FORGE_BASE=http://127.0.0.1:$PORT FORGE_USER=_seed_admin FORGE_PASS='SeedPassword123!' FORGE_CHROME
export SMOKE_DIR=$WORK/smoke
# Games on their own origin (audit S-03), as on homebox.
export FORGE_GAMES_PATH=$WORK/games FORGE_GAMES_ORIGIN=http://127.0.0.1:$GAMES_PORT
sed -e "s#^storage_path=.*#storage_path=$WORK/storage#" \
    -e "s#^log_file=.*#log_file=$SMOKE_DIR/forge-server.log#" \
    "$REPO/server/config/server.conf" > "$WORK/e2e.conf"
cat >> "$WORK/e2e.conf" <<CONF
frontend_dist_path=$REPO/frontend/dist
bootstrap_admin_username=$FORGE_USER
bootstrap_admin_email=seed@example.invalid
bootstrap_admin_password=$FORGE_PASS
# One browser loads every page in a few seconds from one IP; the default general limiter
# answers 429 partway through. This throwaway server only, never the live config.
general_rate_limit_max=100000
general_rate_limit_refill=10000
games_path=$FORGE_GAMES_PATH
games_listen_port=$GAMES_PORT
games_origin=$FORGE_GAMES_ORIGIN
allowed_origins=$FORGE_BASE
CONF

(cd "$REPO/server/build" && exec ./forge-server --config "$WORK/e2e.conf" --port "$PORT") \
  > "$SMOKE_DIR/forge-server.stdout.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null; wait $PID 2>/dev/null' EXIT

for _ in $(seq 1 30); do curl -fsS "$FORGE_BASE/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "$FORGE_BASE/api/health" >/dev/null || { echo "forge-server did not become healthy"; tail -20 "$SMOKE_DIR/forge-server.stdout.log"; exit 1; }

node "$REPO/e2e/smoke/core.mjs"; rc=$?
if grep -qE "ERROR: (AddressSanitizer|LeakSanitizer)|runtime error:" "$SMOKE_DIR"/forge-server*.log 2>/dev/null; then
  echo "sanitizer report in $SMOKE_DIR"; rc=1
fi
exit $rc
