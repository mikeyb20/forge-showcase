#!/usr/bin/env bash
# pass() always succeeds, so `test && pass || fail` is a safe if/else here.
# shellcheck disable=SC2015
# Self-contained test for scripts/hosting/watchdog.sh. Puts stub curl, psql and
# journalctl first on PATH, runs the watchdog through an outage and the other
# modes, and checks the Expo payloads it would have sent. Needs bash, python3, flock.
#   scripts/hosting/test-watchdog.sh
set -euo pipefail

WATCHDOG=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/watchdog.sh
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/state" "$T/pushes"
fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

# ---- stubs ----
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
# Stub curl: readyz answers per $STUB/readyz; Expo POSTs are recorded in $STUB/pushes.
out=/dev/stdout; data=""; url=""; headers=()
while (($#)); do
  case "$1" in
    -o) out=$2; shift ;;
    -w|--max-time) shift ;;
    -H) headers+=("$2"); shift ;;
    --data-binary) data=${2#@}; shift ;;
    -*) ;;
    *) url=$1 ;;
  esac
  shift
done
case "$url" in
  */readyz)
    case "$(cat "$STUB/readyz")" in
      ready) printf '{"status":"ready"}' > "$out"; printf 200 ;;
      503)   printf '{"status":"not_ready","failed":["db","migrations"]}' > "$out"; printf 503 ;;
      conn)  echo "curl: (7) Failed to connect to 127.0.0.1 port 8080: Connection refused" >&2; exit 7 ;;
    esac ;;
  https://exp.host/*)
    n=$(find "$STUB/pushes" -name '*.json' | wc -l)
    cp "$data" "$STUB/pushes/$(printf %03d "$n").json"
    for h in "${headers[@]}"; do
      if [[ $h == @* ]]; then cat "${h#@}"; else echo "$h"; fi
    done > "$STUB/pushes/$(printf %03d "$n").headers"
    python3 -I -c 'import json,sys; n=len(json.load(open(sys.argv[1]))); print(json.dumps({"data":[{"status":"ok","id":"t%d"%i} for i in range(n)]}))' "$data" > "$out"
    printf 200 ;;
  *) echo "stub curl: unexpected url $url" >&2; exit 2 ;;
esac
EOF
cat > "$T/bin/psql" <<'EOF'
#!/usr/bin/env bash
# Stub psql: prints $STUB/db_tokens when $STUB/db is "up", else fails like a down server.
echo "${PGPASSWORD:-<unset>}" > "$STUB/psql.pgpassword"
if [[ $(cat "$STUB/db") == up ]]; then cat "$STUB/db_tokens"; exit 0; fi
echo 'psql: error: connection to server at "127.0.0.1", port 5432 failed: Connection refused' >&2
exit 2
EOF
cat > "$T/bin/journalctl" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "[backup] dumping database" "[backup] repo: /var/backups/forge/restic" \
  "Fatal: unable to open repository" "forge-backup.service: Main process exited, code=exited, status=1/FAILURE"
EOF
chmod +x "$T/bin/"*

export STUB=$T PATH="$T/bin:$PATH" STATE_DIR=$T/state FORGE_ENV_FILE=/nonexistent \
  FORGE_DB_PASSWORD=dbpw-test FORGE_EXPO_TOKEN=expo-test-token
printf 'ExponentPushToken[admin-phone]\nExponentPushToken[admin-tablet]\n' > "$T/db_tokens"

run() { # run MODE: run the watchdog, keep its log, fail the test on a non-zero exit
  echo "---- watchdog $1 (readyz=$(cat "$T/readyz"), db=$(cat "$T/db"))"
  if ! "$WATCHDOG" "$1" > "$T/last.log" 2>&1; then fail "watchdog $1 exited non-zero"; fi
  sed 's/^/      /' "$T/last.log"
}
push_count() { find "$T/pushes" -name '*.json' | wc -l; }
expect_pushes() { # expect_pushes N LABEL
  local got; got=$(push_count)
  if [[ $got == "$1" ]]; then pass "$2 (pushes so far: $got)"; else fail "$2: expected $1 pushes so far, got $got"; fi
}
last_push() { find "$T/pushes" -name '*.json' | sort | tail -1; }
check_last_push() { # check_last_push TITLE LABEL: title, both tokens, body length, auth header
  local f; f=$(last_push)
  if python3 -I - "$f" "$1" <<'PY'
import json, sys
msgs = json.load(open(sys.argv[1]))
assert isinstance(msgs, list), "payload is not an array"
assert sorted(m["to"] for m in msgs) == ["ExponentPushToken[admin-phone]", "ExponentPushToken[admin-tablet]"], msgs
for m in msgs:
    assert m["title"] == sys.argv[2], m["title"]
    assert 0 < len(m["body"]) <= 180, len(m["body"])
    assert m["priority"] == "high" and m["sound"] == "default"
print("      payload: %s | %s" % (msgs[0]["title"], msgs[0]["body"]))
PY
  then pass "$2: \"$1\" to both admin tokens"; else fail "$2: payload check failed"; fi
  if grep -qx 'Authorization: Bearer expo-test-token' "${f%.json}.headers"; then pass "$2: Expo token sent as a header"
  else fail "$2: Authorization header missing"; fi
}

# ---- scenarios ----
echo up > "$T/db"

echo ready > "$T/readyz"; run check
expect_pushes 0 "healthy: no push"
[[ -s $T/state/admin-tokens ]] && pass "healthy: token cache written" || fail "healthy: token cache missing"
[[ $(cat "$T/psql.pgpassword") == dbpw-test ]] && pass "psql gets PGPASSWORD from FORGE_DB_PASSWORD" || fail "PGPASSWORD not passed"
touch -d '2 days ago' "$T/state/admin-tokens"
run check
[[ -n $(find "$T/state/admin-tokens" -mtime +1) ]] \
  && pass "healthy again: cache not rewritten when tokens are unchanged" || fail "cache rewritten without a change"

echo 503 > "$T/readyz"; run check
expect_pushes 0 "1st failure: no push"

# The DB goes down with Forge: tokens must come from the cache.
echo conn > "$T/readyz"; echo down > "$T/db"; run check
expect_pushes 1 "2nd failure: exactly one push"
check_last_push "Forge is down" "2nd failure"
grep -q "from the cache" "$T/last.log" && pass "DB down during the outage: tokens came from the cache" || fail "tokens did not come from the cache"
grep -q 'Connection refused' <(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[0]["body"])' "$(last_push)") \
  && pass "down push names the curl error" || fail "down push lacks the curl error"

run check
expect_pushes 1 "3rd failure: no push"

# Reminder: pretend the alert went out 6 h ago.
sed -i "s/^last_alert=.*/last_alert=$(( $(date +%s) - 21600 ))/" "$T/state/state"
run check
expect_pushes 2 "still down 6 h after the alert: one reminder"
check_last_push "Forge is still down" "reminder"
run check
expect_pushes 2 "right after the reminder: no push"

echo ready > "$T/readyz"; echo up > "$T/db"; run check
expect_pushes 3 "recovery: exactly one push"
check_last_push "Forge is back up" "recovery"
grep -q '^fails=0' "$T/state/state" && grep -q '^alerted=0' "$T/state/state" && pass "recovery: state reset" || fail "state not reset"
run check
expect_pushes 3 "healthy after recovery: no push"

# A single blip never alerts.
echo 503 > "$T/readyz"; run check
echo ready > "$T/readyz"; run check
expect_pushes 3 "one failure then healthy: no push"

# Expo unreachable on the 2nd failure: no crash, not marked alerted, retried next run.
mv "$T/bin/curl" "$T/curl.real"
cat > "$T/bin/curl" <<'EOF'
#!/usr/bin/env bash
for a; do [[ $a == https://exp.host/* ]] && { echo "curl: (6) Could not resolve host: exp.host" >&2; exit 6; }; done
exec "$STUB/curl.real" "$@"
EOF
chmod +x "$T/bin/curl"
echo 503 > "$T/readyz"; run check; run check
grep -q '^alerted=0' "$T/state/state" && grep -q '^fails=2' "$T/state/state" \
  && pass "push failure: exit 0, outage not marked alerted" || fail "push failure changed state wrongly"
mv "$T/curl.real" "$T/bin/curl"
run check
expect_pushes 4 "push works again: the down alert goes out on the next run"
echo ready > "$T/readyz"; run check
expect_pushes 5 "and its recovery push"

run backup-failed
expect_pushes 6 "backup-failed: one push"
check_last_push "Forge backup failed" "backup-failed"
run backup-failed
expect_pushes 6 "backup-failed again within 6 h: no push"

run test
expect_pushes 7 "test mode: one push"
check_last_push "Forge watchdog test" "test mode"

echo
if ((fails)); then echo "== $fails FAILED"; exit 1; fi
echo "== all passed"
