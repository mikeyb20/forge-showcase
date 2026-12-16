#!/usr/bin/env bash
# Builds the browser versions of Michael's games and puts them live for Forge
# (docs/games.md). Runs on homebox as the forge-build user, started by
# forge-games-build@nightly (3 AM timer) and forge-games-build@requests (Forge's
# admin buttons), or by hand:
#
#   build-games.sh nightly                  every game: build when its branch (or pinned ref) moved
#   build-games.sh build <slug> [--force]   build the branch head now (--force: even if built)
#   build-games.sh requests                 handle Forge's request files, then exit
#   build-games.sh make-live <slug> <commit>
#   build-games.sh rollback <slug>          back to the build that was live before
#   build-games.sh install <slug> <zip> <commit>   a build made elsewhere (install-game-build.sh)
#   build-games.sh check <folder>           run the checks on a folder only
#   build-games.sh status [<slug>]
#
# A build goes into builds/.incoming-*, is checked (files + headless browser boot),
# then renamed to builds/<commit>/. It goes live at once unless its save version
# differs from the live build's; then it waits for make-live. Going live = one
# symlink swap + one manifest rename. The newest GAMES_KEEP builds are kept
# (plus the live and waiting ones). A failed build never touches the live one.
#
# Exit: 0 ok, 1 a build or check failed, 2 usage/config error, 3 nothing to do
# (e.g. no build to roll back to), 4 another run holds the lock.
set -euo pipefail
umask 027

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
GAMES_PATH=${GAMES_PATH:-/srv/forge/games}
GAMES_CONF=${GAMES_CONF:-$HERE/games.conf}
GAMES_STATE=${GAMES_STATE:-/var/lib/forge-games}
GAMES_KEEP=${GAMES_KEEP:-3}
GAMES_JOBS=${GAMES_JOBS:-4}
GAMES_BUILD_TIMEOUT=${GAMES_BUILD_TIMEOUT:-90m}
GAMES_CHECK_TIMEOUT=${GAMES_CHECK_TIMEOUT:-60}
GAMES_MAX_MB=${GAMES_MAX_MB:-400}
GAMES_LOCK_WAIT=${GAMES_LOCK_WAIT:-7200}
EMSDK=${EMSDK:-/opt/emsdk}
# Installed copy (install-tooling.sh): the headless browser sits next to bin/.
if [[ -z ${PLAYWRIGHT_BROWSERS_PATH:-} && -d $HERE/../ms-playwright ]]; then
  export PLAYWRIGHT_BROWSERS_PATH=$HERE/../ms-playwright
fi
# The check needs node: the system one, else the one inside the Emscripten SDK.
if [[ -z ${GAMES_NODE:-} ]]; then
  GAMES_NODE=$(command -v node || true)
  if [[ -z $GAMES_NODE ]]; then
    for n in "$EMSDK"/node/*/bin/node; do [[ -x $n ]] && GAMES_NODE=$n; done
  fi
fi
GAMES_CHECK_CMD=${GAMES_CHECK_CMD:-${GAMES_NODE:-node} $HERE/check-game-build.mjs}
GAMES_SKIP_EMSDK=${GAMES_SKIP_EMSDK:-0}

STATE_PY=(python3 -I "$HERE/games_state.py")
COMMIT_RE='^[0-9a-f]{7,40}$'

say() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { echo "build-games: $*" >&2; exit "${2:-2}"; }
st() { "${STATE_PY[@]}" "$@"; }

conf_get() { st conf-get "$GAMES_CONF" "$1" "$2"; }
slug_ok() { st conf-get "$GAMES_CONF" "$1" title >/dev/null 2>&1; }

need_slug() {
  [[ -n ${1:-} ]] || die "missing game slug"
  slug_ok "$1" || die "unknown game '$1' (not in $GAMES_CONF)"
}

take_lock() {
  mkdir -p "$GAMES_STATE"
  exec 9>"$GAMES_STATE/build.lock"
  if ! flock -w "$GAMES_LOCK_WAIT" 9; then
    die "another build-games run is still going (lock $GAMES_STATE/build.lock)" 4
  fi
}

game_dirs() {
  local slug=$1
  install -d -m 2750 "$GAMES_PATH/$slug" "$GAMES_PATH/$slug/builds"
  install -d -m 750 "$GAMES_STATE/src" "$GAMES_STATE/logs/$slug"
}

# ---------- going live ----------

swap_current() {
  local slug=$1 commit=$2 tmp
  tmp="$GAMES_PATH/$slug/.current-$$"
  ln -sfn "builds/$commit" "$tmp"
  mv -Tf "$tmp" "$GAMES_PATH/$slug/current"
}

make_live() {
  local slug=$1 commit=$2 dir
  dir="$GAMES_PATH/$slug/builds/$commit"
  [[ $commit =~ $COMMIT_RE ]] || die "bad commit '$commit'"
  [[ -d $dir ]] || die "no build $commit for $slug" 3
  local problems
  if ! problems=$(st verify-files "$dir" $((GAMES_MAX_MB * 1024 * 1024))); then
    die "build $commit failed its file check: $problems" 1
  fi
  swap_current "$slug" "$commit"
  st make-live "$GAMES_CONF" "$GAMES_PATH" "$slug" "$commit"
  say "$slug: $commit is live"
}

prune() {
  local slug=$1 c
  while read -r c; do
    [[ $c =~ $COMMIT_RE ]] || continue
    rm -rf -- "${GAMES_PATH:?}/$slug/builds/$c"
    say "$slug: removed old build $c"
  done < <(st prune-list "$GAMES_CONF" "$GAMES_PATH" "$slug" "$GAMES_KEEP")
  # Leftovers from a run that was killed mid-build.
  find "$GAMES_PATH/$slug/builds" -mindepth 1 -maxdepth 1 -name '.incoming-*' -mmin +360 -exec rm -rf -- {} + 2>/dev/null || true
  # Keep the last 20 logs.
  find "$GAMES_STATE/logs/$slug" -maxdepth 1 -name '*.log' -printf '%T@ %p\n' | sort -rn | tail -n +21 | cut -d' ' -f2- | xargs -r -d '\n' rm -f --
  st refresh "$GAMES_CONF" "$GAMES_PATH" "$slug"
}

# ---------- checks ----------

# check_folder <folder> <log>: files, then a headless browser boot.
check_folder() {
  local dir=$1 log=$2 problems
  echo "== check: files" >>"$log"
  if ! problems=$(st verify-files "$dir" $((GAMES_MAX_MB * 1024 * 1024)) 2>&1); then
    echo "$problems" >>"$log"
    echo "files"
    return 1
  fi
  echo "== check: browser (waits ${GAMES_CHECK_TIMEOUT}s for '[forge-game] menu ready')" >>"$log"
  # shellcheck disable=SC2086  # GAMES_CHECK_CMD is a command line on purpose
  if ! $GAMES_CHECK_CMD "$dir" --timeout "$GAMES_CHECK_TIMEOUT" >>"$log" 2>&1; then
    echo "browser"
    return 1
  fi
  return 0
}

# ---------- one build ----------

# accept_build <slug> <commit> <incoming> <log> <built_at>: checks, manifest, rename,
# save-version gate, live. Echoes nothing; returns 1 on failure (status recorded).
accept_build() {
  local slug=$1 commit=$2 incoming=$3 log=$4 built_at=$5 step final new_sv live_sv
  if ! step=$(check_folder "$incoming" "$log"); then
    rm -rf -- "$incoming"
    st record-build "$GAMES_CONF" "$GAMES_PATH" "$slug" "$commit" 0 "check-$step" "$log"
    say "$slug: build $commit FAILED its $step check; live build unchanged (log $log)"
    return 1
  fi
  st write-manifest "$GAMES_CONF" "$slug" "$incoming" "$commit" "$built_at" >>"$log"
  final="$GAMES_PATH/$slug/builds/$commit"
  if [[ -e $final ]]; then
    # Same commit built again (--force). Swap folders; the URL is the same build.
    mv -T -- "$final" "$GAMES_PATH/$slug/builds/.old-$commit-$$"
    mv -T -- "$incoming" "$final"
    rm -rf -- "$GAMES_PATH/$slug/builds/.old-$commit-$$"
  else
    mv -T -- "$incoming" "$final"
  fi
  st record-build "$GAMES_CONF" "$GAMES_PATH" "$slug" "$commit" 1 "done" "$log"

  new_sv=$(st manifest-field "$final" save_version)
  if [[ $(st get "$GAMES_CONF" "$GAMES_PATH" "$slug" has_live) == 1 ]]; then
    live_sv=$(st get "$GAMES_CONF" "$GAMES_PATH" "$slug" live_save_version)
    if [[ $new_sv != "$live_sv" ]]; then
      st set-waiting "$GAMES_CONF" "$GAMES_PATH" "$slug" "$commit" \
        "save version changed from '${live_sv:-none}' to '${new_sv:-none}': saves from the live build won't load"
      say "$slug: build $commit is ready but WAITS for your OK: save version '${live_sv:-none}' -> '${new_sv:-none}'"
      say "$slug: make it live from Forge's Builds panel, or: build-games.sh make-live $slug $commit"
      prune "$slug"
      return 0
    fi
  fi
  make_live "$slug" "$commit"
  prune "$slug"
}

git_env() {
  local slug=$1 key
  key=$(conf_get "$slug" ssh_key)
  if [[ -n $key ]]; then
    export GIT_SSH_COMMAND="ssh -i $key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes"
  else
    unset GIT_SSH_COMMAND
  fi
}

# fetch <slug> <log>: prints the 12-char commit to build: the pinned ref= when the
# game has one (audit S-03: only a commit Michael approved), else the branch head.
fetch() {
  local slug=$1 log=$2 url branch src ref
  url=$(conf_get "$slug" git_url)
  branch=$(conf_get "$slug" branch)
  src="$GAMES_STATE/src/$slug"
  git_env "$slug"
  if [[ ! -d $src/.git ]]; then
    rm -rf -- "$src"
    git clone -q --no-checkout "$url" "$src" >>"$log" 2>&1 || return 1
  fi
  git -C "$src" remote set-url origin "$url"
  git -C "$src" fetch -q --prune origin "+refs/heads/$branch:refs/remotes/origin/$branch" >>"$log" 2>&1 || return 1
  ref=$(conf_get "$slug" ref)
  if [[ -n $ref ]]; then
    # The pin must be a commit that is on the branch (so it came through main's history).
    if ! git -C "$src" merge-base --is-ancestor "$ref" "refs/remotes/origin/$branch" >>"$log" 2>&1; then
      echo "ref=$ref is not a commit on origin/$branch" >>"$log"
      return 1
    fi
    git -C "$src" rev-parse --short=12 "$ref^{commit}"
    return 0
  fi
  git -C "$src" rev-parse --short=12 "refs/remotes/origin/$branch"
}

emsdk_env() {
  [[ $GAMES_SKIP_EMSDK == 1 ]] && return 0
  [[ -f $EMSDK/emsdk_env.sh ]] || { echo "no Emscripten SDK at $EMSDK (see docs/games.md)"; return 1; }
  set +u
  # shellcheck disable=SC1091
  EMSDK_QUIET=1 source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
  set -u
  command -v emcc >/dev/null || { echo "emcc not on PATH after sourcing $EMSDK/emsdk_env.sh"; return 1; }
}

# build_game <slug> <mode>: mode = nightly | request | force
build_game() {
  local slug=$1 mode=$2 commit log src incoming build_cmd
  game_dirs "$slug"
  log="$GAMES_STATE/logs/$slug/$(date -u +%Y%m%dT%H%M%SZ).log"
  : >"$log"
  say "$slug: fetching"
  if ! commit=$(fetch "$slug" "$log"); then
    st record-build "$GAMES_CONF" "$GAMES_PATH" "$slug" "" 0 "fetch" "$log"
    say "$slug: git fetch FAILED (log $log)"
    return 1
  fi
  local new_log
  new_log="$GAMES_STATE/logs/$slug/$commit-$(date -u +%Y%m%dT%H%M%SZ).log"
  mv -- "$log" "$new_log"; log=$new_log

  if [[ -d $GAMES_PATH/$slug/builds/$commit && $mode != force ]]; then
    say "$slug: $commit is already built; nothing to do"
    rm -f -- "$log"
    return 0
  fi
  if [[ $mode == nightly && $(st get "$GAMES_CONF" "$GAMES_PATH" "$slug" failed_commit) == "$commit" ]]; then
    say "$slug: $commit failed last time; skipping until the branch moves (or: build-games.sh build $slug)"
    rm -f -- "$log"
    return 0
  fi

  src="$GAMES_STATE/src/$slug"
  {
    echo "== $slug $commit ($(conf_get "$slug" repo) $(conf_get "$slug" branch)) $(date -u +%FT%TZ)"
    git -C "$src" checkout -q -f --detach "$commit"
    git -C "$src" clean -fdq
    if [[ -f $src/.gitmodules ]]; then git -C "$src" submodule update -q --init --recursive; fi
    git -C "$src" log -1 --format='%h %an %ad %s' --date=iso
  } >>"$log" 2>&1 || {
    st record-build "$GAMES_CONF" "$GAMES_PATH" "$slug" "$commit" 0 "checkout" "$log"
    say "$slug: checkout of $commit FAILED (log $log)"
    return 1
  }

  incoming="$GAMES_PATH/$slug/builds/.incoming-$commit-$$"
  rm -rf -- "$incoming"
  read -r -a build_cmd <<<"$(conf_get "$slug" build)"
  say "$slug: building $commit (log $log)"
  local built_at rc=0
  built_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  (
    cd "$src"
    emsdk_env
    export EM_CACHE="$GAMES_STATE/em-cache" CMAKE_BUILD_PARALLEL_LEVEL="$GAMES_JOBS" MAKEFLAGS="-j$GAMES_JOBS"
    echo "== build: ${build_cmd[*]} $incoming"
    timeout --kill-after=1m "$GAMES_BUILD_TIMEOUT" "${build_cmd[@]}" "$incoming"
  ) >>"$log" 2>&1 || rc=$?
  if ((rc != 0)); then
    rm -rf -- "$incoming"
    local why="exit $rc"
    ((rc == 124)) && why="timed out after $GAMES_BUILD_TIMEOUT"
    echo "== build FAILED ($why)" >>"$log"
    st record-build "$GAMES_CONF" "$GAMES_PATH" "$slug" "$commit" 0 "build" "$log"
    say "$slug: build $commit FAILED ($why); live build unchanged (log $log)"
    return 1
  fi
  accept_build "$slug" "$commit" "$incoming" "$log" "$built_at"
}

# ---------- requests from Forge ----------

handle_requests() {
  local f line id action slug commit at rc msg any=0
  [[ -d $GAMES_PATH/requests ]] || return 0
  shopt -s nullglob
  for f in "$GAMES_PATH"/requests/*.json; do
    any=1
    rc=0
    line=$(st parse-request "$GAMES_CONF" "$f") || rc=$?
    rm -f -- "$f"   # first, so a request that crashes us is never retried forever
    if ((rc != 0)); then
      IFS=$'\t' read -r _ slug msg <<<"$line"
      say "request $(basename "$f") refused: ${msg:-unreadable}"
      if [[ -n $slug ]] && slug_ok "$slug"; then
        st record-request "$GAMES_CONF" "$GAMES_PATH" "$slug" "$(basename "$f" .json)" "" "" "" 0 "refused: $msg"
      fi
      continue
    fi
    IFS=$'\t' read -r id action slug commit at <<<"$line"
    say "request $id: $action $slug ${commit}"
    game_dirs "$slug"
    rc=0
    case $action in
      rebuild)   msg=$(build_game "$slug" request 2>&1) || rc=$? ;;
      make-live) msg=$(make_live "$slug" "$commit" 2>&1 && prune "$slug" 2>&1) || rc=$? ;;
      rollback)  msg=$(do_rollback "$slug" 2>&1) || rc=$? ;;
    esac
    printf '%s\n' "$msg"
    msg=$(printf '%s\n' "$msg" | grep -v '^$' | tail -n 1 | sed -E 's/^[0-9:]{8} //; s/^build-games: //')
    st record-request "$GAMES_CONF" "$GAMES_PATH" "$slug" "$id" "$action" "$commit" "$at" "$((rc == 0))" "${msg:-done}"
  done
  ((any)) || say "no requests waiting"
}

do_rollback() {
  local slug=$1 target
  game_dirs "$slug"
  target=$(st rollback-target "$GAMES_CONF" "$GAMES_PATH" "$slug") || die "$slug: nothing to roll back to" 3
  make_live "$slug" "$target"
  say "$slug: rolled back to $target"
}

do_install() {
  local slug=$1 zip=$2 commit=$3 incoming log
  [[ $commit =~ $COMMIT_RE ]] || die "commit must be 7-40 lowercase hex characters, got '$commit'"
  commit=${commit:0:12}
  [[ -f $zip ]] || die "no such zip: $zip"
  command -v unzip >/dev/null || die "unzip is not installed (sudo apt install unzip)"
  game_dirs "$slug"
  log="$GAMES_STATE/logs/$slug/$commit-$(date -u +%Y%m%dT%H%M%SZ)-install.log"
  echo "== install $zip as $slug $commit" >"$log"
  incoming="$GAMES_PATH/$slug/builds/.incoming-$commit-$$"
  rm -rf -- "$incoming"; mkdir -p "$incoming"
  # -j drops folders inside the zip; a zip with one top folder still works.
  if ! unzip -q -j -o "$zip" -d "$incoming" -x '__MACOSX/*' '*/.*' '.*' >>"$log" 2>&1; then
    rm -rf -- "$incoming"
    die "could not unzip $zip (log $log)" 1
  fi
  rm -f -- "$incoming/manifest.json"
  accept_build "$slug" "$commit" "$incoming" "$log" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

show_status() {
  local slug
  for slug in "$@"; do
    [[ -f $GAMES_PATH/$slug/status.json ]] || { echo "$slug: never built"; continue; }
    python3 -I - "$GAMES_PATH/$slug/status.json" <<'EOF'
import json, sys
s = json.load(open(sys.argv[1]))
print(f"{s['slug']}: live {s.get('live') or '-'}" + (f", WAITING {s['waiting']} ({s.get('waiting_reason')})" if s.get('waiting') else ""))
lb = "ok" if s.get("ok") else f"FAILED at {s.get('step')}"
print(f"  last build {s.get('at') or '-'} {s.get('commit') or '-'}: {lb}")
for b in s.get("builds", []):
    print(f"  {'*' if b.get('live') else ' '} {b['commit']}  {b.get('built_at')}  {b.get('size_bytes', 0) / 1e6:.1f} MB  save {b.get('save_version')}")
EOF
  done
}

all_slugs() { st conf-slugs "$GAMES_CONF"; }

main() {
  [[ -f $GAMES_CONF ]] || die "no games list at $GAMES_CONF"
  st conf-slugs "$GAMES_CONF" >/dev/null || exit 2
  local cmd=${1:-} rc=0 slug slugs
  shift || true
  case $cmd in
    nightly)
      take_lock
      handle_requests || rc=1
      for slug in $(all_slugs); do ( build_game "$slug" nightly ) || rc=1; done
      ;;
    build)
      need_slug "${1:-}"
      local mode=request
      [[ ${2:-} == --force ]] && mode=force
      take_lock
      ( build_game "$1" "$mode" ) || rc=1
      ;;
    requests)
      take_lock
      handle_requests || rc=1
      ;;
    make-live)
      need_slug "${1:-}"; [[ -n ${2:-} ]] || die "usage: make-live <slug> <commit>"
      take_lock
      game_dirs "$1"
      make_live "$1" "${2:0:12}"
      prune "$1"
      ;;
    rollback)
      need_slug "${1:-}"
      take_lock
      do_rollback "$1"
      ;;
    install)
      need_slug "${1:-}"; [[ $# -eq 3 ]] || die "usage: install <slug> <zip> <commit>"
      take_lock
      ( do_install "$1" "$2" "$3" ) || rc=$?
      ;;
    check)
      [[ -d ${1:-} ]] || die "usage: check <folder>"
      local log step
      log=$(mktemp)
      if step=$(check_folder "$1" "$log"); then cat "$log"; echo "check passed"; else cat "$log"; echo "check FAILED ($step)"; rc=1; fi
      rm -f -- "$log"
      ;;
    status)
      if [[ -n ${1:-} ]]; then need_slug "$1"; show_status "$1"; else mapfile -t slugs < <(all_slugs); show_status "${slugs[@]}"; fi
      ;;
    ""|-h|--help|help)
      sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      ;;
    *) die "unknown command '$cmd' (try --help)" ;;
  esac
  return "$rc"
}

main "$@"
