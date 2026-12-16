#!/usr/bin/env bash
#
# tail-http.sh — stream the Forge server JSON request log as one compact,
# scannable line per event. Built for Claude's Monitor tool: every stdout line
# is a single discrete, fully-flushed event (no buffering anywhere).
#
# Emits:
#   - HTTP request lines (from LoggingMiddleware, category "http")
#   - any ERROR / WARN from any category
# Everything else (DEBUG / non-http INFO) is ignored. Non-JSON lines are skipped.
#
# See docs: server log shape is Middleware.cpp (context.{request_id,method,path,
# status,duration_ms,client_ip,user_id}) + Logger.cpp (timestamp/level/category/
# message/context, one JSON object per line).
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

log()  { printf '%s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat >&2 <<'EOF'
Usage: tail-http.sh [--file <path>] [--events-only] [--errors-only] [--user <id>] [--from-start]

Streams the Forge server JSON log as one compact line per event.

Options:
  --file <path>    Log file to follow.
                   Default: <repo>/server/build/forge-server.log
  --events-only    Only /api/v1/events* HTTP lines (plus ERROR/WARN).
  --errors-only    Only HTTP lines with status >= 400 (plus ERROR/WARN).
  --user <id>      Only HTTP lines for that user_id (ERROR/WARN still shown).
  --from-start     Read the whole file first, then follow (default: tail end).
  -h, --help       Show this help.

Flags compose. ERROR/WARN diagnostics from any category are always shown.

Output:
  EVT  ! 14:05:01.123 POST 400    8ms /api/v1/events u=12 rid=ab12cd34ef56…
  HTTP   14:05:02.001 GET  200    3ms /api/v1/auth/me u=12 rid=…
  ERROR [db] connection reset {"detail":"…"}

  col 1  EVT  = path starts /api/v1/events, else HTTP
  col 2  !    = status >= 400
EOF
}

FILE="$REPO_ROOT/server/build/forge-server.log"
EVENTS_ONLY=""
ERRORS_ONLY=""
USER_FILTER=""
FROM_START=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --file)         [[ $# -ge 2 ]] || die "--file needs a path"; FILE="$2"; shift 2 ;;
    --file=*)       FILE="${1#*=}"; shift ;;
    --events-only)  EVENTS_ONLY="1"; shift ;;
    --errors-only)  ERRORS_ONLY="1"; shift ;;
    --user)         [[ $# -ge 2 ]] || die "--user needs an id"; USER_FILTER="$2"; shift 2 ;;
    --user=*)       USER_FILTER="${1#*=}"; shift ;;
    --from-start)   FROM_START="1"; shift ;;
    -h|--help)      usage; exit 0 ;;
    *)              die "unknown argument: $1 (try --help)" ;;
  esac
done

command -v jq >/dev/null 2>&1 || die "jq not found on PATH (needed to parse the JSON log)"

if [[ ! -f "$FILE" ]]; then
  die "log file not found: $FILE
hint: start the dev server first (./scripts/dev.sh); the log path is
'log_file' in server/config/server.conf (default -> server/build/forge-server.log)."
fi

# jq filter: -R raw input so a garbage line is skipped by fromjson? // empty
# rather than killing the pipe. Output is raw text, unbuffered, line by line.
read -r -d '' FILTER <<'JQ' || true
def ljust($n): . as $s | ($n - ($s|length)) as $p | if $p > 0 then $s + (" " * $p) else $s end;
def rjust($n): . as $s | ($n - ($s|length)) as $p | if $p > 0 then (" " * $p) + $s else $s end;
fromjson? // empty
| . as $e
| ($e.context // {}) as $c
| if ($e.category == "http") and ($c | has("status")) then
    ($c.path // "")   as $path
  | ($c.status // 0)  as $status
  | ($c.user_id)      as $uid
  | (if ($path | startswith("/api/v1/events")) then "EVT " else "HTTP" end) as $tag
  | (if $status >= 400 then "!" else " " end) as $mark
  | (if $EVENTS_ONLY == "1" then ($path | startswith("/api/v1/events")) else true end) as $passEvt
  | (if $ERRORS_ONLY == "1" then ($status >= 400) else true end)                        as $passErr
  | (if $USER_FILTER != ""  then (($uid // -1) | tostring) == $USER_FILTER else true end) as $passUsr
  | if ($passEvt and $passErr and $passUsr) then
      $tag + " " + $mark + " "
      + ($e.timestamp // "" | .[11:23])
      + " " + (($c.method // "?") | ljust(4))
      + " " + ($status | tostring)
      + " " + ((($c.duration_ms // 0) | floor | tostring) + "ms" | rjust(6))
      + " " + $path
      + " u=" + (if $uid == null then "-" else ($uid | tostring) end)
      + " rid=" + (($c.request_id // "") | .[0:12] + (if length > 12 then "…" else "" end))
    else empty end
  elif ($e.level == "ERROR") or ($e.level == "WARN") then
    ($e.level // "?") + " [" + ($e.category // "?") + "] " + ($e.message // "")
    + (if ($e.context // null) != null and ($e.context | length) > 0
       then " " + ($e.context | tojson) else "" end)
  else empty end
JQ

if [[ -n "$FROM_START" ]]; then
  TAIL_ARGS=(-n +1 -F)
else
  TAIL_ARGS=(-n0 -F)
fi

tail "${TAIL_ARGS[@]}" "$FILE" | jq -rR --unbuffered \
  --arg EVENTS_ONLY "$EVENTS_ONLY" \
  --arg ERRORS_ONLY "$ERRORS_ONLY" \
  --arg USER_FILTER "$USER_FILTER" \
  "$FILTER"
