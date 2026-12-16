#!/usr/bin/env bash
# Build Forge from this checkout and install it into /opt/forge (docs/hosting-homebox.md).
#   scripts/hosting/deploy.sh                 build + install; restarts forge.service if it is running
#   scripts/hosting/deploy.sh --allow-dirty   build even with uncommitted changes (revision gets -dirty)
#   SKIP_BUILD=1 scripts/hosting/deploy.sh    install what is already built
# /opt/forge holds: bin/forge-server, bin/forge-image-helper (S-07: decodes uploaded images
# outside the server), bin/watchdog.sh (H7), bin/backup.sh (H9: the copy the
# root backup service runs), migrations/, frontend/ (the built web app), REVISION.
# Run as your normal user; it asks for sudo only to install and restart.
#
# Output (fix list 49): one PASS / WARN / FAIL line per step and a summary at the end. Everything
# the steps print goes to a log file: /var/log/forge/deploy-<rev>.log, or ~/forge-deploy-logs/
# when /var/log/forge isn't writable (FORGE_DEPLOY_LOG_DIR overrides both).
# Test hooks: FORGE_PREFIX (install dir), FORGE_HEALTH_URL, FORGE_HEALTH_TRIES.
set -uo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
PREFIX=${FORGE_PREFIX:-/opt/forge}
BUILD=$REPO/server/build-release
HEALTH_URL=${FORGE_HEALTH_URL:-http://127.0.0.1:8080/api/health}
HEALTH_TRIES=${FORGE_HEALTH_TRIES:-30}
# The web build needs only these workspaces; the phone app's Expo tooling (most of the
# 1,179 packages and every npm deprecation warning) is left out.
WEB_WORKSPACES=(-w frontend -w packages/forge-sdk -w packages/forge-sdk-react --include-workspace-root)

allow_dirty=0
for arg in "$@"; do
  case $arg in
    --allow-dirty) allow_dirty=1 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "[deploy] unknown option: $arg (see --help)" >&2; exit 2 ;;
  esac
done

export NPM_CONFIG_UPDATE_NOTIFIER=false
SUDO=sudo
[[ $EUID -eq 0 ]] && SUDO=

rev=$(git -C "$REPO" rev-parse --short HEAD)
dirty=$(git -C "$REPO" status --porcelain --untracked-files=no)
[[ -n $dirty ]] && rev="$rev-dirty"

pick_log_dir() {
  local d
  for d in ${FORGE_DEPLOY_LOG_DIR:-} /var/log/forge "$HOME/forge-deploy-logs"; do
    [[ -z $d ]] && continue
    mkdir -p "$d" 2>/dev/null || continue
    [[ -w $d ]] && { echo "$d"; return; }
  done
  echo "${TMPDIR:-/tmp}"
}
LOG="$(pick_log_dir)/deploy-$rev-$(date +%Y%m%d-%H%M%S).log"
: >"$LOG" || { echo "[deploy] can't write a log file ($LOG)" >&2; exit 1; }
echo "deploy of $rev from $REPO into $PREFIX, $(date -Is)" >>"$LOG"

warnings=()
installed=0
say() { printf '[deploy] %s\n' "$*"; }
pass() { say "PASS  $1"; }
warn() { say "WARN  $1"; warnings+=("$1"); }

finish_fail() {
  say "FAIL  $1"
  echo
  say "Deploy FAILED at: $1"
  if (( installed )); then
    say "Roll back: $SUDO rm -rf $PREFIX && $SUDO mv $PREFIX.prev $PREFIX && $SUDO systemctl restart forge" | sed 's/  */ /g'
  else
    say "Nothing was installed; the running release is unchanged."
  fi
  say "Last lines of the log:"
  tail -n 15 "$LOG" | sed 's/^/    /'
  say "Full log: $LOG"
  exit 1
}

# run <label> <command...>: command output goes to the log only.
run() {
  local label=$1; shift
  { echo; echo "=== $label: $*"; } >>"$LOG"
  "$@" >>"$LOG" 2>&1
}

# Count warning lines a step printed (marker: line where the step started in the log).
count_warnings() {
  local from=$1 pattern=$2
  tail -n +"$from" "$LOG" | grep -Eic -- "$pattern" || true
}
log_lines() { wc -l <"$LOG"; }

# --- 1. Checkout -----------------------------------------------------------------------------
if [[ -n $dirty ]]; then
  { echo "uncommitted changes:"; echo "$dirty"; } >>"$LOG"
  if (( allow_dirty )); then
    warn "checkout $rev has uncommitted changes (built anyway: --allow-dirty)"
  else
    say "FAIL  checkout has uncommitted changes:"
    echo "$dirty" | sed 's/^/    /'
    say "Commit or undo them (git -C $REPO checkout -- <file>), or rerun with --allow-dirty."
    say "Nothing was installed; the running release is unchanged."
    exit 1
  fi
else
  pass "checkout $rev is clean"
fi

# --- 2-4. Build ------------------------------------------------------------------------------
if [[ -z ${SKIP_BUILD:-} ]]; then
  start=$(( $(log_lines) + 1 ))
  run "server configure" cmake -S "$REPO/server" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release \
    && run "server build" cmake --build "$BUILD" --target forge-server forge-image-helper -j"$(nproc)" \
    || finish_fail "server build (Release)"
  # Compiler warnings are code-quality notes, not deploy problems: counted, not raised.
  n=$(count_warnings "$start" 'warning:')
  if (( n )); then pass "server build (Release; $n compiler warning(s) in the log)"; else pass "server build (Release)"; fi

  start=$(( $(log_lines) + 1 ))
  ( cd "$REPO" && run "web packages" \
      npm ci "${WEB_WORKSPACES[@]}" --no-audit --no-fund --loglevel=warn ) \
    || finish_fail "web packages (npm ci)"
  n=$(count_warnings "$start" '^npm warn')
  if (( n )); then warn "web packages: $n npm warning(s), see log"; else pass "web packages (npm ci, web app only)"; fi

  start=$(( $(log_lines) + 1 ))
  ( cd "$REPO" && run "web app" npm run build -w frontend ) \
    || finish_fail "web app build"
  n=$(count_warnings "$start" '^\(!\)|^npm warn|warning')
  if (( n )); then warn "web app build: $n warning line(s), see log"; else pass "web app build"; fi
else
  pass "build skipped (SKIP_BUILD), installing what is already built"
fi
[[ -x $BUILD/forge-server && -x $BUILD/forge-image-helper && -f $REPO/frontend/dist/index.html ]] \
  || finish_fail "build output missing ($BUILD/forge-server, forge-image-helper or frontend/dist)"

# --- 5. Install ------------------------------------------------------------------------------
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
install_release() {
  mkdir -p "$stage/bin" &&
  cp "$BUILD/forge-server" "$stage/bin/" &&
  cp "$BUILD/forge-image-helper" "$stage/bin/" &&
  install -m 755 "$REPO/scripts/hosting/watchdog.sh" "$stage/bin/watchdog.sh" &&
  install -m 755 "$REPO/scripts/backup.sh" "$stage/bin/backup.sh" &&
  cp -r "$REPO/server/src/db/migrations" "$stage/migrations" &&
  cp -r "$REPO/frontend/dist" "$stage/frontend" &&
  echo "$rev $(date -Is)" >"$stage/REVISION" &&
  # Swap in one step; keep the previous release for a quick rollback.
  $SUDO rm -rf "$PREFIX.new" &&
  $SUDO cp -r "$stage" "$PREFIX.new" &&
  $SUDO chown -R root:root "$PREFIX.new" &&
  $SUDO chmod -R a+rX "$PREFIX.new" &&
  if [[ -d $PREFIX ]]; then $SUDO rm -rf "$PREFIX.prev" && $SUDO mv "$PREFIX" "$PREFIX.prev"; fi &&
  $SUDO mv "$PREFIX.new" "$PREFIX"
}
had_release=0; [[ -d $PREFIX ]] && had_release=1
run "install" install_release || { [[ -d $PREFIX.prev && ! -d $PREFIX ]] && installed=1; finish_fail "install into $PREFIX"; }
installed=1
if (( had_release )); then
  pass "installed $(cat "$PREFIX/REVISION") into $PREFIX (previous release in $PREFIX.prev)"
else
  pass "installed $(cat "$PREFIX/REVISION") into $PREFIX (first install, no previous release)"
fi

# S-07: forge-server makes every thumbnail through this program; without it photos, covers
# and avatars get none. Check it starts and locks its limits before the restart.
limits=$(env -i "$PREFIX/bin/forge-image-helper" limits 2>&1)
{ echo; echo "=== image helper: $PREFIX/bin/forge-image-helper limits"; echo "$limits"; } >>"$LOG"
if grep -qx 'open_files=3/3' <<<"$limits"; then
  pass "image helper runs with its limits ($PREFIX/bin/forge-image-helper)"
else
  finish_fail "image helper ($PREFIX/bin/forge-image-helper limits)"
fi

# --- 6. Restart and health -------------------------------------------------------------------
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet forge 2>/dev/null; then
  run "restart" $SUDO systemctl restart forge || finish_fail "restart forge.service"
  up=0
  for _ in $(seq 1 "$HEALTH_TRIES"); do
    # -fs: no "Connection refused" noise while the server starts.
    if curl -fs -m 2 "$HEALTH_URL" 2>/dev/null | grep -q '"database":"connected"'; then up=1; break; fi
    sleep 1
  done
  (( up )) || finish_fail "Forge did not come back within ${HEALTH_TRIES}s ($HEALTH_URL)"
  pass "forge restarted, health OK (database connected)"
else
  warn "forge.service is not running, so it was not restarted"
fi

# --- Summary ---------------------------------------------------------------------------------
echo
if (( ${#warnings[@]} )); then
  say "Deployed $rev with ${#warnings[@]} warning(s):"
  for w in "${warnings[@]}"; do say "  - $w"; done
else
  say "Deployed $rev. No warnings."
fi
say "Log: $LOG"
