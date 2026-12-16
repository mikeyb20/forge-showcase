#!/usr/bin/env bash
#
# mobile-observe.sh — read-only observation of the Forge Android app over adb.
# Streams logcat, grabs screenshots, dumps the view hierarchy, and toggles the
# accessibility knobs (bold text + large font) used in the verification sweep.
#
# Claude never drives the phone; it only listens, screenshots, and records.
# Screenshots land in the tracked .design-audit/ using the mNN- naming scheme.
#
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DESIGN_AUDIT="$REPO_ROOT/.design-audit"
SCRATCH="${FORGE_SCRATCH:-/tmp}"
APP_ID="app.forge.mobile"

log()  { printf 'MOB %s\n' "$*" >&2; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat >&2 <<'EOF'
Usage: mobile-observe.sh <subcommand> [args]

Connection:
  connect <ip:port>        adb connect, then list devices (-l)
  pair <ip:port>           adb pair (pairing-code prompt passes through)

Observation:
  logcat [--session <name>]        stream RN JS + native crashes, prefixed "MOB "
                                   (--session also tees to .design-audit/logcat-<name>.log)
  shot <label>                     screencap -> .design-audit/mNN-<label>.png (prints path)
  watch [--interval <sec>=8] [--session <name>]
                                   periodic shots + background logcat (Ctrl-C to stop)
  dump                             uiautomator dump + pull + a text/bounds summary

Accessibility (verification knobs):
  a11y-on                  font_weight_adjustment 300 + font_scale 1.3
  a11y-off                 font_weight_adjustment 0   + font_scale 1.0
  a11y-status              print both current values

Danger:
  reset-app --yes          pm clear app.forge.mobile (wipes server URL + login)

  -h, --help               this help
EOF
}

# ── adb / device guards ───────────────────────────────────────────────
need_adb() {
  if ! command -v adb >/dev/null 2>&1; then
    printf 'error: adb not found on PATH.\n' >&2
    printf 'install it with: sudo apt install android-tools-adb\n' >&2
    exit 2
  fi
}

need_device() {
  # A ready device shows a line "<serial>\tdevice" in `adb devices`.
  if ! adb devices 2>/dev/null | awk 'NR>1 && $2=="device"{found=1} END{exit found?0:1}'; then
    printf 'error: no authorized device connected.\n' >&2
    printf '%s\n' "$(adb devices 2>&1)" >&2
    printf 'hint: mobile-observe.sh connect <ip:port>  (or check USB / wireless debugging)\n' >&2
    exit 3
  fi
}

# ── screenshot numbering ──────────────────────────────────────────────
# Next mNN = max(highest existing +1, 13). m01..m12 are pre-existing on the
# device host, so the first fresh shot here starts at 13.
next_shot_num() {
  local highest=0 n f base
  shopt -s nullglob
  for f in "$DESIGN_AUDIT"/m[0-9][0-9]-*.png; do
    base="$(basename "$f")"
    n=$((10#${base:1:2}))
    (( n > highest )) && highest=$n
  done
  shopt -u nullglob
  local next=$(( highest + 1 ))
  (( next < 13 )) && next=13
  printf '%02d' "$next"
}

capture_shot() {  # capture_shot <label> -> echoes the saved path
  local label="$1" nn path
  [[ -n "$label" ]] || die "shot needs a <label>"
  mkdir -p "$DESIGN_AUDIT"
  nn="$(next_shot_num)"
  path="$DESIGN_AUDIT/m${nn}-${label}.png"
  adb exec-out screencap -p > "$path"
  if [[ ! -s "$path" ]]; then
    rm -f "$path"
    die "screencap produced no data (device screen locked?)"
  fi
  printf '%s\n' "$path"
}

# ── logcat streaming ──────────────────────────────────────────────────
stream_logcat() {  # stream_logcat [session]
  local session="${1:-}" logfile=""
  adb logcat -c 2>/dev/null || true
  if [[ -n "$session" ]]; then
    mkdir -p "$DESIGN_AUDIT"
    logfile="$DESIGN_AUDIT/logcat-${session}.log"
  fi
  if [[ -n "$logfile" ]]; then
    stdbuf -oL adb logcat -v time ReactNativeJS:V AndroidRuntime:E '*:S' 2>&1 \
      | stdbuf -oL sed -u 's/^/MOB /' | tee -a "$logfile"
  else
    stdbuf -oL adb logcat -v time ReactNativeJS:V AndroidRuntime:E '*:S' 2>&1 \
      | stdbuf -oL sed -u 's/^/MOB /'
  fi
}

# ── subcommands ───────────────────────────────────────────────────────
cmd_connect() {
  need_adb
  [[ $# -ge 1 ]] || die "connect needs <ip:port>"
  adb connect "$1"
  adb devices -l
}

cmd_pair() {
  need_adb
  [[ $# -ge 1 ]] || die "pair needs <ip:port>"
  adb pair "$1"   # interactive pairing-code prompt passes through
}

cmd_logcat() {
  local session=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --session) [[ $# -ge 2 ]] || die "--session needs a name"; session="$2"; shift 2 ;;
      --session=*) session="${1#*=}"; shift ;;
      *) die "logcat: unknown argument: $1" ;;
    esac
  done
  need_adb; need_device
  stream_logcat "$session"
}

cmd_shot() {
  need_adb; need_device
  capture_shot "${1:-}"
}

cmd_watch() {
  local interval=8 session="watch"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --interval) [[ $# -ge 2 ]] || die "--interval needs seconds"; interval="$2"; shift 2 ;;
      --interval=*) interval="${1#*=}"; shift ;;
      --session) [[ $# -ge 2 ]] || die "--session needs a name"; session="$2"; shift 2 ;;
      --session=*) session="${1#*=}"; shift ;;
      *) die "watch: unknown argument: $1" ;;
    esac
  done
  need_adb; need_device

  stream_logcat "$session" &
  local logcat_pid=$!
  # shellcheck disable=SC2064
  trap "kill $logcat_pid 2>/dev/null || true" EXIT INT TERM

  log "watch: interval=${interval}s session=${session} (Ctrl-C to stop)"
  local tick=0 path
  while true; do
    tick=$(( tick + 1 ))
    if path="$(capture_shot "${session}-${tick}")"; then
      printf 'SHOT %s\n' "$path"
    fi
    sleep "$interval"
  done
}

cmd_dump() {
  need_adb; need_device
  local ts xml
  ts="$(date +%Y%m%d-%H%M%S)"
  xml="$SCRATCH/ui-${ts}.xml"
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null
  adb pull /sdcard/ui.xml "$xml" >/dev/null
  printf '%s\n' "$xml"
  echo "--- text / content-desc + bounds ---"
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$xml" <<'PY'
import re, sys
data = open(sys.argv[1], encoding="utf-8", errors="replace").read()
def attr(tag, name):
    m = re.search(name + r'="([^"]*)"', tag)
    return m.group(1) if m else ""
for m in re.finditer(r'<node\b[^>]*>', data):
    tag = m.group(0)
    text = attr(tag, "text")
    desc = attr(tag, "content-desc")
    bounds = attr(tag, "bounds")
    if text or desc:
        print(f"{bounds:>22}  text={text!r}  desc={desc!r}")
PY
  else
    # Fallback: crude grep/sed extraction (bounds + text/content-desc)
    grep -o '<node[^>]*>' "$xml" \
      | grep -E 'text="[^"]|content-desc="[^"]' \
      | sed -E 's/.*(text="[^"]*").*(content-desc="[^"]*").*(bounds="[^"]*").*/\3  \1  \2/'
  fi
}

cmd_a11y_on() {
  need_adb; need_device
  adb shell settings put secure font_weight_adjustment 300
  adb shell settings put system font_scale 1.3
  log "a11y-on: font_weight_adjustment=300 font_scale=1.3"
}

cmd_a11y_off() {
  need_adb; need_device
  adb shell settings put secure font_weight_adjustment 0
  adb shell settings put system font_scale 1.0
  log "a11y-off: font_weight_adjustment=0 font_scale=1.0"
}

cmd_a11y_status() {
  need_adb; need_device
  printf 'font_weight_adjustment=%s\n' "$(adb shell settings get secure font_weight_adjustment | tr -d '\r')"
  printf 'font_scale=%s\n'             "$(adb shell settings get system font_scale | tr -d '\r')"
}

cmd_reset_app() {
  need_adb; need_device
  if [[ "${1:-}" != "--yes" ]]; then
    warn "reset-app runs 'pm clear $APP_ID' — this WIPES the app's stored"
    warn "server URL and login. Re-run with --yes to confirm."
    exit 1
  fi
  adb shell pm clear "$APP_ID"
  log "reset-app: cleared $APP_ID (server URL + login wiped)"
}

# ── dispatch ──────────────────────────────────────────────────────────
[[ $# -ge 1 ]] || { usage; exit 1; }
sub="$1"; shift || true
case "$sub" in
  connect)     cmd_connect "$@" ;;
  pair)        cmd_pair "$@" ;;
  logcat)      cmd_logcat "$@" ;;
  shot)        cmd_shot "$@" ;;
  watch)       cmd_watch "$@" ;;
  dump)        cmd_dump "$@" ;;
  a11y-on)     cmd_a11y_on "$@" ;;
  a11y-off)    cmd_a11y_off "$@" ;;
  a11y-status) cmd_a11y_status "$@" ;;
  reset-app)   cmd_reset_app "$@" ;;
  -h|--help|help) usage; exit 0 ;;
  *)           printf 'error: unknown subcommand: %s\n\n' "$sub" >&2; usage; exit 1 ;;
esac
