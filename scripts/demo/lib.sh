# Shared helpers for scripts/demo/seed-guest.sh and remove-guest.sh. Sourced, not run.
# Callers set TAG (log prefix) and WORK (a private temp dir) before calling anything here.
# Secrets stay out of argv: passwords go to python through the environment and to curl
# on stdin, and access tokens go to curl as a header file (-H @file).
# shellcheck shell=bash
# shellcheck disable=SC2034  # STATE_FILE, GUEST_ROLE etc. are read by the callers

FORGE_URL=${FORGE_URL:-http://127.0.0.1:8080}
FORGE_URL=${FORGE_URL%/}
API_BASE=$FORGE_URL/api/v1
STATE_FILE=${FORGE_DEMO_STATE:-$HOME/.forge-demo-guest.json}
GUEST_USER=${GUEST_USERNAME:-guest}

say() { echo "[$TAG] $*"; }
warn() { echo "[$TAG] WARNING: $*" >&2; }
die() { echo "[$TAG] $*" >&2; exit 1; }

need_tools() {
  local t
  for t in "$@"; do command -v "$t" >/dev/null || die "missing tool: $t"; done
}

# jget FILE EXPR: print a value from a JSON file. EXPR is a dotted path (user.id,
# items.0.name); lists and objects print as JSON, null/missing prints nothing.
jget() {
  python3 -I - "$1" "$2" <<'PY'
import json, sys
v = json.load(open(sys.argv[1], encoding="utf-8"))
for k in sys.argv[2].split("."):
    if isinstance(v, list):
        v = v[int(k)] if k.lstrip("-").isdigit() and -len(v) <= int(k) < len(v) else None
    elif isinstance(v, dict):
        v = v.get(k)
    else:
        v = None
    if v is None:
        break
if v is None:
    sys.exit(0)
print(json.dumps(v) if isinstance(v, (list, dict)) else str(v).lower() if isinstance(v, bool) else v)
PY
}

# json_obj KEY VALUE ...: print a JSON object. A VALUE starting with ':' is raw JSON
# (':true', ':[1,2]', ':7'); anything else is a string. Never pass secrets this way.
json_obj() {
  python3 -I -c '
import json, sys
a = sys.argv[1:]
print(json.dumps({a[i]: json.loads(a[i + 1][1:]) if a[i + 1].startswith(":") else a[i + 1]
                  for i in range(0, len(a), 2)}))' "$@"
}

# Bearer header files, one per identity, so tokens never show in argv.
set_token() {  # NAME TOKEN
  ( umask 077; printf 'Authorization: Bearer %s\n' "$2" > "$WORK/auth.$1" )
}

# api AS METHOD PATH [curl args...]: call the Forge API as AS (admin, guest, or none).
# The body goes to $WORK/resp.json and the status to $HTTP. On a non-2xx answer it prints
# the server's error body and returns 1. Body data: use --data-binary @file or @- (stdin).
HTTP=000
api() {
  local who=$1 method=$2 path=$3
  shift 3
  local -a auth=()
  [[ $who != none ]] && auth=(-H "@$WORK/auth.$who")
  HTTP=$(curl -sS --fail-with-body -m 120 -X "$method" "${auth[@]}" \
           -o "$WORK/resp.json" -w '%{http_code}' "$@" "$API_BASE$path" 2>"$WORK/curl.err") || {
    local rc=$? why
    [[ -z $HTTP ]] && HTTP=000
    # A 4xx/5xx answer: show the server's error body. No answer: show curl's own error.
    if [[ $HTTP == 000 ]]; then why=$(tr '\n' ' ' < "$WORK/curl.err"); else why=$(head -c 600 "$WORK/resp.json" 2>/dev/null); fi
    echo "[$TAG] $method $path failed (HTTP $HTTP, curl exit $rc): $why" >&2
    return 1
  }
}

# api_json AS METHOD PATH JSON: same, with a JSON body.
api_json() {
  local who=$1 method=$2 path=$3 body=$4
  api "$who" "$method" "$path" -H 'Content-Type: application/json' --data-binary @- <<<"$body"
}

# login NAME USER PASSWORD_VAR: log in and keep the token as identity NAME. The password
# is read from the variable named PASSWORD_VAR, so it is never in argv.
login() {
  local name=$1 user=$2 pwvar=$3
  api none POST /auth/login -H 'Content-Type: application/json' --data-binary @- <<<"$(
    LOGIN_USER=$user LOGIN_PASS=${!pwvar} python3 -I -c '
import json, os
print(json.dumps({"username_or_email": os.environ["LOGIN_USER"], "password": os.environ["LOGIN_PASS"]}))')" || return 1
  set_token "$name" "$(jget "$WORK/resp.json" access_token)"
  LOGIN_ID=$(jget "$WORK/resp.json" user.id)
  LOGIN_ROLE=$(jget "$WORK/resp.json" user.role)
}

# paginate AS PATH LISTKEY STYLE: print every item of a cursor-paginated list, one JSON per
# line, to stdout. STYLE says how the next page is asked for:
#   pair    ?cursor_created_at=..&cursor_id=..  from next_cursor_created_at/next_cursor_id
#           or from next_cursor:{created_at,id} (admin users, invites, files, tracks)
#   cursor  ?cursor=<next_cursor>  (notes, projects)
paginate() {
  local who=$1 path=$2 key=$3 style=$4 q next sep='?'
  [[ $path == *'?'* ]] && sep='&'
  q="${sep}limit=100"
  while :; do
    api "$who" GET "$path$q" || return 1
    next=$(python3 -I - "$WORK/resp.json" "$key" "$style" <<'PY'
import json, sys, urllib.parse
d = json.load(open(sys.argv[1], encoding="utf-8"))
key, style = sys.argv[2], sys.argv[3]
items = d if isinstance(d, list) else d.get(key) or []
with open(sys.argv[1] + ".items", "w", encoding="utf-8") as f:
    for it in items:
        f.write(json.dumps(it) + "\n")
if isinstance(d, list) or not d.get("has_more"):
    sys.exit(0)
q = urllib.parse.quote
if style == "cursor":
    print("cursor=" + q(str(d["next_cursor"]), safe=""))
else:
    nc = d.get("next_cursor") if isinstance(d.get("next_cursor"), dict) else {}
    ca = d.get("next_cursor_created_at") or nc.get("created_at")
    ci = d.get("next_cursor_id") or nc.get("id")
    print("cursor_created_at=%s&cursor_id=%s" % (q(str(ca), safe=""), ci))
PY
) || return 1
    cat "$WORK/resp.json.items"
    [[ -z $next ]] && break
    q="${sep}limit=100&$next"
  done
}

# Find the guest account as admin. Sets GUEST_ID (empty if none) and GUEST_ROLE.
find_guest() {
  local rows
  rows=$(paginate admin "/admin/users?search=$GUEST_USER" items pair) || return 1
  GUEST_ID=$(python3 -I -c '
import json, sys
for line in sys.stdin:
    if not line.strip(): continue
    u = json.loads(line)
    if u.get("username") == sys.argv[1]:
        print(u["id"], u.get("role", "")); break' "$GUEST_USER" <<<"$rows")
  GUEST_ROLE=${GUEST_ID#* }
  GUEST_ID=${GUEST_ID%% *}
}

# ask_secret VAR PROMPT: fill VAR from the terminal without echo, unless already set.
ask_secret() {
  local var=$1 prompt=$2 v
  [[ -n ${!var:-} ]] && return 0
  [[ -t 0 ]] || die "$var is not set and there is no terminal to ask on"
  read -rsp "$prompt" v
  echo
  printf -v "$var" '%s' "$v"
}

ask_value() {
  local var=$1 prompt=$2 v
  [[ -n ${!var:-} ]] && return 0
  [[ -t 0 ]] || die "$var is not set and there is no terminal to ask on"
  read -rp "$prompt" v
  printf -v "$var" '%s' "$v"
}

admin_login() {
  ask_value FORGE_ADMIN_USER "Forge admin username: "
  ask_secret FORGE_ADMIN_PASS "Password for $FORGE_ADMIN_USER: "
  say "logging in to $FORGE_URL as $FORGE_ADMIN_USER"
  login admin "$FORGE_ADMIN_USER" FORGE_ADMIN_PASS || die "admin login failed"
  [[ $LOGIN_ROLE == admin ]] || die "$FORGE_ADMIN_USER is not an admin (role: $LOGIN_ROLE)"
  ADMIN_ID=$LOGIN_ID
  say "  logged in (user id $ADMIN_ID, admin)"
}
