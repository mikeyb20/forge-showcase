#!/usr/bin/env bash
# Forge watchdog, box side (docs/hosting-homebox.md, H7). Runs outside Forge, so it
# can still alert when Forge (or its database) is down. Pushes straight to Expo.
#   watchdog.sh [check]       poll /readyz; alert on the 2nd failure in a row, remind
#                             every 6 h while down, one "back up" on recovery
#   watchdog.sh backup-failed OnFailure= of forge-backup.service; at most one per 6 h
#   watchdog.sh test          send "Forge watchdog test" to every admin device
# systemd: forge-watchdog.timer / forge-watchdog.service / forge-alert-backup.service
# in deploy/homebox. deploy.sh installs this script as /opt/forge/bin/watchdog.sh.
#
# Config from the environment (systemd: EnvironmentFile=/etc/forge/forge.env; a manual
# `sudo watchdog.sh ...` reads FORGE_DB_PASSWORD and FORGE_EXPO_TOKEN from that file):
#   FORGE_DB_PASSWORD        password of the database role (required to read tokens)
#   FORGE_EXPO_TOKEN         Expo access token, sent as Authorization: Bearer (optional)
#   FORGE_BACKUP_DB / FORGE_BACKUP_DB_USER / FORGE_BACKUP_DB_HOST
#                            database, role and host (default forge_live / forge_live /
#                            127.0.0.1; same names as scripts/backup.sh)
#   FORGE_READYZ_URL         default http://127.0.0.1:8080/readyz
#   STATE_DIR                default /var/lib/forge-watchdog (systemd StateDirectory=)
#   FORGE_WATCHDOG_REMIND_SECS  reminder interval while down, default 21600 (6 h); 0 = off
#
# Exit status: 0 when healthy, when down (the alert is the signal, not the unit state),
# and when a check-mode push could not be sent (logged; retried on the next run).
# Non-zero on a script error, and in `test` / `backup-failed` when no push was accepted.
set -euo pipefail

STATE_DIR=${STATE_DIR:-/var/lib/forge-watchdog}
READYZ_URL=${FORGE_READYZ_URL:-http://127.0.0.1:8080/readyz}
EXPO_URL=${FORGE_EXPO_URL:-https://exp.host/--/api/v2/push/send}
ENV_FILE=${FORGE_ENV_FILE:-/etc/forge/forge.env}
DB_NAME=${FORGE_BACKUP_DB:-forge_live}
DB_USER=${FORGE_BACKUP_DB_USER:-forge_live}
DB_HOST=${FORGE_BACKUP_DB_HOST:-127.0.0.1}
REMIND_SECS=${FORGE_WATCHDOG_REMIND_SECS:-21600}
BACKUP_DEDUPE_SECS=21600
BODY_MAX=178
STATE_FILE=$STATE_DIR/state
TOKEN_CACHE=$STATE_DIR/admin-tokens
BACKUP_STAMP=$STATE_DIR/backup-alerted-at
# Parameterless: no user input reaches this query.
TOKEN_SQL="SELECT DISTINCT t.token FROM device_tokens t JOIN users u ON u.id = t.user_id WHERE u.role = 'admin' AND t.provider = 'expo' ORDER BY t.token"

say() { echo "[watchdog] $*"; }
die() { echo "[watchdog] ERROR: $*" >&2; exit 1; }
now() { date +%s; }

for tool in curl psql python3 flock; do
  command -v "$tool" >/dev/null || die "$tool not found"
done

# A manual `sudo watchdog.sh test` has no EnvironmentFile; read the two keys we need.
# Parsed, not sourced, so nothing in the file is ever executed.
load_env_file() {
  [[ -r $ENV_FILE ]] || return 0
  local key val
  while IFS='=' read -r key val; do
    case "$key" in
      FORGE_DB_PASSWORD|FORGE_EXPO_TOKEN)
        if [[ -z ${!key:-} ]]; then
          val=${val%\"}; val=${val#\"}; val=${val%\'}; val=${val#\'}
          printf -v "$key" '%s' "$val"; export "${key?}"
        fi ;;
    esac
  done < "$ENV_FILE"
}
load_env_file

umask 077
mkdir -p "$STATE_DIR"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# One run at a time (the timer and a manual run can overlap).
exec 9>"$STATE_DIR/lock"
flock -w 60 9 || die "another watchdog run holds $STATE_DIR/lock"

# Strip newlines/control characters and cut to the push body limit.
oneline() { tr '\n\t\r' '   ' | tr -s ' ' | tr -cd '[:print:]' | sed 's/^ *//; s/ *$//' | cut -c "1-${1:-$BODY_MAX}"; }

human_duration() {
  local s=$1 h m
  h=$((s / 3600)); m=$(((s % 3600) / 60))
  if ((h > 0)); then echo "${h}h ${m}m"; else echo "${m}m"; fi
}

# ---- admin tokens: database first, cache as fallback ----

# Query the database; on success refresh the cache when the token set changed.
# Never replaces a non-empty cache with an empty result.
refresh_tokens_from_db() {
  if ! PGPASSWORD=${FORGE_DB_PASSWORD:-} PGCONNECT_TIMEOUT=5 \
      psql -X -At -v ON_ERROR_STOP=1 "host=$DB_HOST dbname=$DB_NAME user=$DB_USER" \
      -c "$TOKEN_SQL" > "$WORK/tokens.db" 2> "$WORK/psql.err"; then
    DB_ERROR=$(oneline 120 < "$WORK/psql.err")
    return 1
  fi
  sed -i '/^[[:space:]]*$/d' "$WORK/tokens.db"
  if [[ ! -s $WORK/tokens.db ]]; then
    say "database has no admin Expo tokens; keeping the cache as it is"
    return 0
  fi
  if [[ ! -f $TOKEN_CACHE ]] || ! cmp -s "$WORK/tokens.db" "$TOKEN_CACHE"; then
    cp "$WORK/tokens.db" "$TOKEN_CACHE.tmp" && mv "$TOKEN_CACHE.tmp" "$TOKEN_CACHE"
    say "token cache updated ($(wc -l < "$TOKEN_CACHE") admin token(s))"
  fi
}

# Writes the tokens to use into $WORK/tokens; returns 1 when there are none.
load_tokens() {
  DB_ERROR=""
  if refresh_tokens_from_db; then
    if [[ -s $WORK/tokens.db ]]; then
      cp "$WORK/tokens.db" "$WORK/tokens"
      say "$(wc -l < "$WORK/tokens") admin token(s) from the database"
      return 0
    fi
  else
    say "database unreachable ($DB_ERROR); using the token cache"
  fi
  if [[ -s $TOKEN_CACHE ]]; then
    cp "$TOKEN_CACHE" "$WORK/tokens"
    say "$(wc -l < "$WORK/tokens") admin token(s) from the cache"
    return 0
  fi
  say "no admin push tokens (database and cache both empty); cannot alert"
  return 1
}

# ---- Expo ----

# push TITLE BODY: one POST per 100 tokens, a JSON array of messages like
# ExpoPushProvider::dispatchBatch. Returns 0 when Expo accepted at least one message.
push() {
  local title=$1 body
  body=$(printf '%s' "$2" | oneline)
  load_tokens || return 1
  say "sending \"$title\": $body"
  rm -f "$WORK"/payload.*
  python3 -I - "$WORK/tokens" "$WORK/payload" "$title" "$body" <<'PY' || return 1
import json, sys
tokens_path, prefix, title, body = sys.argv[1:5]
with open(tokens_path) as f:
    tokens = [t.strip() for t in f if t.strip()]
for n, i in enumerate(range(0, len(tokens), 100)):
    batch = [{"to": t, "title": title, "body": body, "data": {"type": "forge_watchdog"},
              "sound": "default", "priority": "high"} for t in tokens[i:i + 100]]
    with open("%s.%03d" % (prefix, n), "w") as out:
        json.dump(batch, out)
PY
  local accepted=0 payload code auth=()
  # The token goes through a 600 file in the private work dir, never the command
  # line (ps would show it). printf is a builtin, so it never appears in ps either.
  if [[ -n ${FORGE_EXPO_TOKEN:-} ]]; then
    printf 'Authorization: Bearer %s\n' "$FORGE_EXPO_TOKEN" > "$WORK/auth.header"
    auth=(-H @"$WORK/auth.header")
  else
    say "FORGE_EXPO_TOKEN not set; sending without an access token"
  fi
  for payload in "$WORK"/payload.*; do
    if ! code=$(curl -q -sS --max-time 20 -o "$WORK/expo.out" -w '%{http_code}' \
        -H 'Content-Type: application/json' -H 'Accept: application/json' "${auth[@]}" \
        --data-binary @"$payload" "$EXPO_URL" 2> "$WORK/expo.err"); then
      say "push failed: $(oneline 160 < "$WORK/expo.err")"
      continue
    fi
    if [[ $code != 200 ]]; then
      say "push failed: Expo HTTP $code $(oneline 160 < "$WORK/expo.out")"
      continue
    fi
    # Per-message tickets: count ok, log errors (e.g. DeviceNotRegistered).
    # Exits 3 when Expo rejected every message.
    if python3 -I - "$WORK/expo.out" <<'PY'; then accepted=1; fi
import json, sys
try:
    data = json.load(open(sys.argv[1])).get("data", [])
except Exception as e:
    print("[watchdog] Expo answered 200 but not JSON: %s" % e); sys.exit(0)
ok = sum(1 for t in data if isinstance(t, dict) and t.get("status") == "ok")
print("[watchdog] Expo accepted %d of %d message(s)" % (ok, len(data)))
for t in data:
    if isinstance(t, dict) and t.get("status") == "error":
        print("[watchdog] Expo ticket error: %s %s" % ((t.get("details") or {}).get("error", ""), t.get("message", "")))
sys.exit(0 if ok or not data else 3)
PY
  done
  ((accepted)) || { say "no push was accepted"; return 1; }
}

# ---- state (key=value, parsed, written atomically) ----

load_state() {
  FAILS=0; SINCE=0; ALERTED=0; LAST_ALERT=0; LAST_ERROR=""
  [[ -f $STATE_FILE ]] || return 0
  local key val
  while IFS='=' read -r key val; do
    case "$key" in
      fails) [[ $val =~ ^[0-9]+$ ]] && FAILS=$val ;;
      since) [[ $val =~ ^[0-9]+$ ]] && SINCE=$val ;;
      alerted) [[ $val =~ ^[01]$ ]] && ALERTED=$val ;;
      last_alert) [[ $val =~ ^[0-9]+$ ]] && LAST_ALERT=$val ;;
      last_error) LAST_ERROR=$val ;;
    esac
  done < "$STATE_FILE"
}

save_state() {
  printf 'fails=%s\nsince=%s\nalerted=%s\nlast_alert=%s\nlast_error=%s\n' \
    "$FAILS" "$SINCE" "$ALERTED" "$LAST_ALERT" "$LAST_ERROR" > "$STATE_FILE.tmp"
  mv "$STATE_FILE.tmp" "$STATE_FILE"
}

# Sets READY_ERROR to a short reason and returns 1 when Forge is not ready.
probe_readyz() {
  local code rc=0
  READY_ERROR=""
  code=$(curl -q -sS --max-time 10 -o "$WORK/readyz.out" -w '%{http_code}' "$READYZ_URL" 2> "$WORK/readyz.err") || rc=$?
  if ((rc != 0)); then
    READY_ERROR=$(oneline 140 < "$WORK/readyz.err")
    [[ -n $READY_ERROR ]] || READY_ERROR="curl exit $rc"
    return 1
  fi
  local verdict
  verdict=$(python3 -I - "$WORK/readyz.out" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print("unparseable"); sys.exit(0)
if not isinstance(d, dict):
    print("unparseable")
elif d.get("status") == "ready":
    print("ready")
else:
    f = d.get("failed")
    print("failed: " + ", ".join(str(x) for x in f) if isinstance(f, list) and f else "status " + str(d.get("status")))
PY
)
  if [[ $code == 200 && $verdict == ready ]]; then return 0; fi
  if [[ $verdict == unparseable ]]; then
    verdict="body: $(oneline 80 < "$WORK/readyz.out")"
  fi
  READY_ERROR="HTTP $code, $verdict"
  return 1
}

# ---- modes ----

mode_check() {
  load_state
  local t; t=$(now)
  if probe_readyz; then
    say "ready"
    if ((ALERTED)); then
      local dur; dur=$(human_duration $((t - SINCE)))
      if push "Forge is back up" "Forge on $(hostname) is ready again after $dur down (since $(date -d "@$SINCE" '+%a %H:%M'))."; then
        FAILS=0; SINCE=0; ALERTED=0; LAST_ALERT=0; LAST_ERROR=""; save_state
        say "outage over after $dur; state reset"
      else
        # Keep the outage state so the next healthy run sends "back up" again.
        say "could not send the recovery push; will retry next run"
      fi
    else
      if ((FAILS > 0)); then say "recovered after $FAILS failed check(s), no alert had been sent"; fi
      FAILS=0; SINCE=0; ALERTED=0; LAST_ALERT=0; LAST_ERROR=""; save_state
      refresh_tokens_from_db || say "token refresh failed: $DB_ERROR"
    fi
    return 0
  fi

  FAILS=$((FAILS + 1))
  ((SINCE > 0)) || SINCE=$t
  LAST_ERROR=$READY_ERROR
  save_state   # count the failure before trying to send anything
  say "not ready (failure $FAILS in a row): $READY_ERROR"

  if ((FAILS >= 2 && ! ALERTED)); then
    if push "Forge is down" "$READY_ERROR (since $(date -d "@$SINCE" '+%H:%M'))"; then
      ALERTED=1; LAST_ALERT=$t; save_state
    else
      say "could not send the down alert; will retry next run"
    fi
  elif ((ALERTED && REMIND_SECS > 0 && t - LAST_ALERT >= REMIND_SECS)); then
    if push "Forge is still down" "Down $(human_duration $((t - SINCE))): $READY_ERROR"; then
      LAST_ALERT=$t; save_state
    fi
  fi
  return 0
}

mode_backup_failed() {
  local t last=0; t=$(now)
  [[ -f $BACKUP_STAMP ]] && last=$(head -c 20 "$BACKUP_STAMP" | tr -cd '0-9')
  last=${last:-0}
  if ((t - last < BACKUP_DEDUPE_SECS)); then
    say "backup failed again; already alerted $(human_duration $((t - last))) ago, not sending"
    return 0
  fi
  local lines=""
  if command -v journalctl >/dev/null; then
    lines=$(journalctl -u forge-backup --since -2h -n 5 -o cat --no-pager 2>/dev/null | tr '\n' '|' | sed 's/|$//; s/|/ | /g') || lines=""
  fi
  [[ -n $lines ]] || lines="no journal lines; see journalctl -u forge-backup"
  if push "Forge backup failed" "$lines"; then
    echo "$t" > "$BACKUP_STAMP"
    return 0
  fi
  return 1
}

mode_test() {
  push "Forge watchdog test" "Test push from the watchdog on $(hostname) at $(date '+%a %H:%M'). If you see this, alerts work."
}

case "${1:-check}" in
  check) mode_check ;;
  backup-failed) mode_backup_failed ;;
  test) mode_test ;;
  *) die "usage: $0 [check|backup-failed|test]" ;;
esac
