#!/usr/bin/env bash
# Line coverage for every suite, in one table. Slow (a separate instrumented server build), so it is
# not part of the merge gate: run it when docs/STATUS.md "Coverage" needs a fresh number, or before
# deciding a layer is under- or over-tested (docs/testing.md, "How we know it is enough").
#
#   scripts/coverage.sh            server + JS
#   scripts/coverage.sh --server   server only (gcc --coverage build in server/build-cov, gcovr)
#   scripts/coverage.sh --web      JS workspaces only (vitest --coverage, v8)
#
# Needs: Postgres as for scripts/ci.sh (docs/BUILD.md "Postgres"), gcovr (pip install gcovr),
# node_modules installed. Output: one line per suite, plus full reports in $FORGE_COV_DIR
# (default /tmp/forge-coverage).
set -uo pipefail
REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"
OUT=${FORGE_COV_DIR:-/tmp/forge-coverage}; mkdir -p "$OUT"
RUN_SERVER=1 RUN_WEB=1
case ${1:-} in --server) RUN_WEB=0 ;; --web) RUN_SERVER=0 ;; "") ;; *) echo "unknown option: $1" >&2; exit 2 ;; esac
LINES=()

if [ "$RUN_SERVER" = 1 ]; then
  command -v gcovr >/dev/null || { echo "gcovr not found: pip install gcovr" >&2; exit 2; }
  GEN=(); command -v ninja >/dev/null && GEN=(-G Ninja)
  B=server/build-cov
  [ -f "$B/CMakeCache.txt" ] || cmake -S server -B "$B" "${GEN[@]}" -DCMAKE_BUILD_TYPE=Debug \
      -DCMAKE_CXX_FLAGS="--coverage -O0" -DCMAKE_EXE_LINKER_FLAGS="--coverage" > "$OUT/server-cmake.log"
  cmake --build "$B" -j "$(nproc)" > "$OUT/server-build.log" 2>&1 || { echo "server build failed: $OUT/server-build.log"; exit 1; }
  find "$B" -name '*.gcda' -delete
  # Tests assume a migrated schema: start the instrumented server once (as scripts/ci.sh does).
  tmp=$OUT/server-run; mkdir -p "$tmp/storage"
  sed -e "s#^storage_path=.*#storage_path=$tmp/storage#" -e "s#^log_file=.*#log_file=$tmp/forge-server.log#" \
      server/config/server.conf > "$tmp/server.conf"
  (cd "$B" && ./forge-server --config "$tmp/server.conf" --port 18090) & pid=$!
  for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:18090/api/health 2>/dev/null | grep -q connected && break; sleep 1; done
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  (cd "$B" && ./forge-tests) > "$OUT/server-tests.log" 2>&1
  tail -3 "$OUT/server-tests.log"
  # _deps (Catch2, json) has no source gcovr can resolve; leave it out.
  sum=$(gcovr -r server --object-directory "$B" --exclude-directories "$B/_deps" --filter 'server/src/' \
      --gcov-ignore-errors=no_working_dir_found -j 4 --txt "$OUT/server.txt" \
      --json-summary "$OUT/server.json" --print-summary 2>"$OUT/gcovr.log" | grep -E '^lines:')
  LINES+=("server  ${sum:-n/a (see $OUT/gcovr.log)}")
fi

if [ "$RUN_WEB" = 1 ]; then
  # The v8 provider is not a repo dependency (adding it re-resolves Expo's Babel packages in the
  # lockfile). Install it into node_modules only, matching the installed vitest.
  # Instrumented runs are slower, so timing-bound tests get a longer timeout here.
  if [ ! -d node_modules/@vitest/coverage-v8 ]; then
    npm install --no-save "@vitest/coverage-v8@$(node -p "require('vitest/package.json').version")" > "$OUT/npm-coverage.log" 2>&1
  fi
  for ws in packages/forge-sdk packages/forge-sdk-react frontend mobile; do
    name=$(basename "$ws")
    (cd "$ws" && npx vitest run --coverage --coverage.provider=v8 --coverage.reporter=json-summary \
        --coverage.reporter=text-summary --coverage.reportsDirectory="$OUT/$name" \
        --coverage.include='src/**/*.{ts,tsx,js,jsx}' --coverage.exclude='**/*.test.*' \
        --coverage.exclude='**/__tests__/**' --coverage.exclude='**/__fixtures__/**' \
        --testTimeout=30000 \
        > "$OUT/$name.log" 2>&1)
    pct=$(python3 -c "import json;print(json.load(open('$OUT/$name/coverage-summary.json'))['total']['lines']['pct'])" 2>/dev/null || echo "n/a (see $OUT/$name.log)")
    LINES+=("$name  lines: $pct%")
  done
fi

{ echo "scripts/coverage.sh @ $(git rev-parse --short HEAD) ($(date -u +%Y-%m-%d))"; printf '%s\n' "${LINES[@]}"; } | tee "$OUT/summary.txt"
