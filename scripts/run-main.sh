#!/usr/bin/env bash
# Build and run the latest origin/main locally, without touching your current checkout.
#
#   scripts/run-main.sh            fetch main, build, serve web app + API on :8088
#   scripts/run-main.sh --no-fetch use the main already fetched
# Env: FORGE_MAIN_DIR (worktree, default <repo>/../forge-main-run), FORGE_RUN_PORT (8088).
#
# - Uses a separate git worktree, so your branch, stash and uncommitted files are untouched.
# - Refuses to update that worktree if it has uncommitted changes (it never discards work).
# - Safe to run twice: builds are incremental; refuses if the port is already serving.
# - Talks to the dev database in server/config/server.conf, never the live forge_live DB.
# This is for looking at main. Deploying to homebox is scripts/hosting/deploy.sh.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DIR=${FORGE_MAIN_DIR:-$(dirname "$REPO")/forge-main-run}
PORT=${FORGE_RUN_PORT:-8088}
FETCH=1; [ "${1:-}" = "--no-fetch" ] && FETCH=0

if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  echo "Something is already serving on :$PORT (a previous run?). Stop it or set FORGE_RUN_PORT."; exit 1
fi

[ "$FETCH" = 1 ] && git -C "$REPO" fetch -q origin main
if [ ! -e "$DIR/.git" ]; then
  git -C "$REPO" worktree add --detach "$DIR" origin/main
else
  if [ -n "$(git -C "$DIR" status --porcelain --untracked-files=no)" ]; then
    echo "$DIR has uncommitted changes; not updating it. Commit, stash or remove them first."; exit 1
  fi
  git -C "$DIR" checkout -q --detach origin/main
fi
echo "main at $(git -C "$DIR" log -1 --format='%h %s')"

cd "$DIR"
if [ ! -f server/build/CMakeCache.txt ]; then
  gen=(); command -v ninja >/dev/null && gen=(-G Ninja)
  cmake -S server -B server/build "${gen[@]}" -DCMAKE_BUILD_TYPE=Debug
fi
cmake --build server/build -j "$(nproc)" --target forge-server
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then npm ci; fi
npm -w frontend run build

RUN=$DIR-data; mkdir -p "$RUN/storage"
sed -e "s#^storage_path=.*#storage_path=$RUN/storage#" \
    -e "s#^log_file=.*#log_file=$RUN/forge-server.log#" server/config/server.conf > "$RUN/server.conf"
echo "frontend_dist_path=$DIR/frontend/dist" >> "$RUN/server.conf"
echo "Serving main on http://127.0.0.1:$PORT  (log: $RUN/forge-server.log, Ctrl+C stops)"
cd server/build && exec ./forge-server --config "$RUN/server.conf" --port "$PORT"
