#!/usr/bin/env bash
# The merge gate. Runs the same checks as .github/workflows/{server,web,e2e}.yml, because
# GitHub Actions jobs on this account never start (billing). Run it in the cloud session
# or on homebox before merging, and paste the summary block into the PR.
#
#   scripts/ci.sh            server + web + debt ratchet
#   scripts/ci.sh --e2e      also the browser smoke (needs Chrome; see docs/BUILD.md)
#   scripts/ci.sh --server   only the server job       scripts/ci.sh --web   only the web job
#
# Safe to run twice: it builds in server/build (incremental), writes logs under
# ${FORGE_CI_DIR:-/tmp/forge-ci}, and never touches git state or uncommitted files.
# Needs: Postgres on localhost with role forge/forge_dev_password and db forge
# (server/config/server.conf), Node 22, cmake, the apt packages in docs/BUILD.md.
set -uo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"
RUN_SERVER=1 RUN_WEB=1 RUN_E2E=0
for a in "$@"; do
  case $a in
    --e2e) RUN_E2E=1 ;;
    --server) RUN_WEB=0 ;;
    --web) RUN_SERVER=0 ;;
    -h|--help) sed -n 2,13p "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

REV=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . 2>/dev/null || echo -dirty)
LOGDIR=${FORGE_CI_DIR:-/tmp/forge-ci}/$REV
mkdir -p "$LOGDIR"
RESULTS=()
FAILED=0

step() {  # step <name> <command...>; output goes to $LOGDIR/<name>.log
  local name=$1; shift
  local t0=$SECONDS
  if "$@" > "$LOGDIR/$name.log" 2>&1; then
    RESULTS+=("PASS  $name ($((SECONDS - t0))s)")
  else
    RESULTS+=("FAIL  $name ($((SECONDS - t0))s)  log: $LOGDIR/$name.log")
    FAILED=1
    tail -n 25 "$LOGDIR/$name.log" | sed "s/^/  [$name] /"
  fi
}

GEN=(); command -v ninja >/dev/null && GEN=(-G Ninja)
LAUNCH=(); command -v ccache >/dev/null && LAUNCH=(-DCMAKE_CXX_COMPILER_LAUNCHER=ccache)

server_build() {
  if [ ! -f server/build/CMakeCache.txt ]; then
    cmake -S server -B server/build "${GEN[@]}" -DCMAKE_BUILD_TYPE=Debug "${LAUNCH[@]}" || return 1
  fi
  cmake --build server/build -j "$(nproc)"
}

server_migrate() {  # tests assume the schema exists; migrations run at server start
  local tmp=$LOGDIR/server-run; mkdir -p "$tmp/storage"
  sed -e "s#^storage_path=.*#storage_path=$tmp/storage#" \
      -e "s#^log_file=.*#log_file=$tmp/forge-server.log#" \
      server/config/server.conf > "$tmp/ci-server.conf"
  (cd server/build && ./forge-server --config "$tmp/ci-server.conf" --port 18080) &
  local pid=$! ok=0
  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:18080/api/health | grep -q '"database":"connected"'; then ok=1; break; fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  [ "$ok" = 1 ] || { echo "forge-server did not report database connected on :18080"; return 1; }
}

server_tests() {  # DB tests SKIP (and look green) when Postgres is down, so any skip fails
  (cd server/build && ./forge-tests) | tee "$LOGDIR/forge-tests.out"
  local rc=${PIPESTATUS[0]}
  [ "$rc" = 0 ] || return "$rc"
  if grep -qE '[0-9]+ skipped' "$LOGDIR/forge-tests.out"; then echo "tests were skipped (database unreachable?)"; return 1; fi
}

npm_install() {  # npm ci only when node_modules is missing or older than the lockfile
  if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then npm ci; else echo "node_modules up to date"; fi
}

if [ "$RUN_SERVER" = 1 ]; then
  if ! pg_isready -h 127.0.0.1 -q 2>/dev/null; then
    RESULTS+=("FAIL  postgres  not reachable on 127.0.0.1:5432 (docs/BUILD.md, 'Postgres')"); FAILED=1
  else
    # The suite starts many test servers, each with its own pool; at Postgres's default of 100
    # connections later DB tests fail or SKIP (seen 2026-12-13 at 1118 cases).
    maxc=$(PGPASSWORD=forge_dev_password psql -h 127.0.0.1 -U forge -d forge -tAc 'show max_connections' 2>/dev/null || echo 0)
    if [ "${maxc:-0}" -lt 200 ]; then
      RESULTS+=("WARN  postgres  max_connections=$maxc; server tests need >= 200 (docs/BUILD.md, 'Postgres')")
    fi
    step server-build server_build
    [ "$FAILED" = 0 ] && step server-migrate server_migrate
    [ "$FAILED" = 0 ] && step server-tests server_tests
  fi
fi

if [ "$RUN_WEB" = 1 ]; then
  step npm-install npm_install
  step npm-test npm test
  step sdk-typecheck bash -c 'npm -w packages/forge-sdk run typecheck && npm -w packages/forge-sdk-react run typecheck'
  step frontend-lint npm -w frontend run lint
  step frontend-build npm -w frontend run build
  step mobile-tsc bash -c 'cd mobile && npx tsc --noEmit'
fi

step debt-ratchet bash scripts/debt-ratchet.sh
step showcase-export bash scripts/showcase/test-export.sh

if [ "$RUN_E2E" = 1 ]; then
  step e2e bash scripts/e2e-smoke.sh "$LOGDIR"
fi

{
  echo "scripts/ci.sh @ $REV ($(date -u +%Y-%m-%dT%H:%MZ), $(uname -n))"
  printf '%s\n' "${RESULTS[@]}"
  if [ -f "$LOGDIR/forge-tests.out" ]; then grep -E '^(All tests passed|test cases:)' "$LOGDIR/forge-tests.out" | tail -1 | sed 's/^/server: /'; fi
  [ "$FAILED" = 0 ] && echo "RESULT: PASS" || echo "RESULT: FAIL"
} | tee "$LOGDIR/summary.txt"
exit "$FAILED"
