#!/usr/bin/env bash
# Fast test loop for bug sessions (failing test first, then fix). Incremental Debug build.
#
#   scripts/test.sh                      server tests + all JS workspaces
#   scripts/test.sh server ["<filter>"]  forge-tests, optional Catch2 filter, e.g. "[todos]"
#   scripts/test.sh web [workspace]      npm test, optionally one workspace, e.g. frontend
#
# Safe to run twice; never touches git state. The full merge gate is scripts/ci.sh.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO"
what=${1:-all}; shift || true

run_server() {
  if [ ! -f server/build/CMakeCache.txt ]; then
    gen=(); command -v ninja >/dev/null && gen=(-G Ninja)
    cmake -S server -B server/build "${gen[@]}" -DCMAKE_BUILD_TYPE=Debug
  fi
  cmake --build server/build -j "$(nproc)" --target forge-tests
  (cd server/build && ./forge-tests "$@")
}

run_web() {
  [ -d node_modules ] || npm ci
  if [ $# -gt 0 ]; then npm -w "$1" test; else npm test; fi
}

case $what in
  server) run_server "$@" ;;
  web) run_web "$@" ;;
  all) run_server; run_web ;;
  *) sed -n 2,8p "$0"; exit 2 ;;
esac
