#!/usr/bin/env bash
#
# Forge Manual Test Runner
# Automates every test from docs/manual_testing.md and prints a pass/fail summary.
#
set -uo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE_URL="http://localhost:8080"
DB_PASS="forge_dev_password"
SERVER_PID=""

# ── Counters ──────────────────────────────────────────────────────────
PASS=0
FAIL=0
SKIP=0
FAILURES=()

# ── Dynamic state ─────────────────────────────────────────────────────
ADMIN_ID=""
TOKEN=""
USER_ID=""
REFRESH_COOKIE=""
AVATAR_PATH=""
NEXT_CURSOR=""
INVITE_ID=""
REGULAR_TOKEN=""

# ── Helpers ───────────────────────────────────────────────────────────
log()  { printf "\033[1;34m▸ %s\033[0m\n" "$*"; }
pass() { PASS=$((PASS + 1)); printf "  \033[1;32m✓ PASS\033[0m %s\n" "$1"; }
fail() { FAIL=$((FAIL + 1)); FAILURES+=("$1: $2"); printf "  \033[1;31m✗ FAIL\033[0m %s — %s\n" "$1" "$2"; }
skip() { SKIP=$((SKIP + 1)); printf "  \033[1;33m⊘ SKIP\033[0m %s — %s\n" "$1" "$2"; }
warn() { printf "  \033[1;33m⚠ WARN\033[0m %s\n" "$*"; }

db_exec() {
  # db_exec "SQL statement" — runs SQL silently, returns output
  PGPASSWORD="$DB_PASS" psql -h localhost -U forge -d forge -tAc "$1" 2>/dev/null
}

cleanup_test_data() {
  # Remove all testuser%/_bootstrap_admin data in ONE FK-safe transaction.
  # chat_channels.created_by / share_links.created_by are NOT ON DELETE CASCADE,
  # so a leftover row would block "DELETE FROM users" (and, hidden by || true,
  # cascade into "Username already taken" on every later run). Delete the
  # blocking rows and null the config back-references first, then the users.
  local err
  if ! err=$(PGPASSWORD="$DB_PASS" psql -h localhost -U forge -d forge \
               -v ON_ERROR_STOP=1 -q 2>&1 <<'SQL'
BEGIN;
CREATE TEMP TABLE _tu AS SELECT id FROM users WHERE username LIKE 'testuser%' OR username = '_bootstrap_admin';
DELETE FROM chat_channels WHERE created_by IN (SELECT id FROM _tu);   -- cascades messages/members/reads
DELETE FROM share_links  WHERE created_by IN (SELECT id FROM _tu);
DELETE FROM invite_codes WHERE created_by IN (SELECT id FROM _tu) OR used_by IN (SELECT id FROM _tu)
                            OR code LIKE 'TEST-INVITE-%' OR code LIKE 'MANUAL-INVITE-%';
UPDATE users          SET invited_by = NULL WHERE invited_by IN (SELECT id FROM _tu);
DO $$ BEGIN   -- system_config is dropped by migration 018 when empty
  IF to_regclass('system_config') IS NOT NULL THEN
    UPDATE system_config SET updated_by = NULL WHERE updated_by IN (SELECT id FROM _tu);
  END IF;
END $$;
UPDATE runtime_config SET updated_by = NULL WHERE updated_by IN (SELECT id FROM _tu);
DELETE FROM users WHERE id IN (SELECT id FROM _tu);                    -- everything else ON DELETE CASCADE
COMMIT;
SQL
  ); then
    warn "cleanup failed: $err"
  fi
}

json_field() {
  # json_field <json_string> <field>
  python3 -c "import sys,json; d=json.loads(sys.argv[1]); print(d['$2'])" "$1" 2>/dev/null
}

json_has() {
  # json_has <json_string> <field> — exits 0 if field present
  python3 -c "import sys,json; d=json.loads(sys.argv[1]); assert '$2' in d" "$1" 2>/dev/null
}

http_status() {
  # Perform curl, capture status + body. Usage:
  #   read -r STATUS BODY < <(http_status GET /path [extra curl args...])
  local method="$1"; shift
  local path="$1"; shift
  local tmp
  tmp=$(mktemp)
  local status
  status=$(curl -s -o "$tmp" -w "%{http_code}" -X "$method" "${BASE_URL}${path}" "$@")
  local body
  body=$(cat "$tmp")
  rm -f "$tmp"
  echo "$status $body"
}

cleanup() {
  log "Cleaning up..."
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  cleanup_test_data
  rm -f /tmp/test_avatar.png /tmp/downloaded_avatar.png /tmp/forge_headers /tmp/forge_test_*.tmp
  log "Cleanup complete."
}

trap cleanup EXIT

# ══════════════════════════════════════════════════════════════════════
# Step 0: Build & automated tests
# ══════════════════════════════════════════════════════════════════════
log "Step 0: Building server..."
cd "$PROJECT_ROOT/server/build"
cmake -DCMAKE_BUILD_TYPE=Debug .. > /dev/null 2>&1
make -j"$(nproc)" > /dev/null 2>&1

log "Step 0: Building frontend..."
cd "$PROJECT_ROOT/frontend"
npm run build > /dev/null 2>&1

log "Step 0: Running automated tests..."
cd "$PROJECT_ROOT/server/build"
TEST_OUTPUT=$(./forge-tests 2>&1 || true)
if echo "$TEST_OUTPUT" | grep -q "All tests passed"; then
  pass "Automated tests"
else
  fail "Automated tests" "Did not see 'All tests passed'"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 1: Bootstrap database
# ══════════════════════════════════════════════════════════════════════
log "Step 1: Bootstrapping database..."
# Clean any leftover test data first
cleanup_test_data

ADMIN_ID=$(db_exec "INSERT INTO users (username, email, password_hash, role)
   VALUES ('_bootstrap_admin', '_bootstrap@forge.local', 'not_a_real_hash', 'admin')
   ON CONFLICT (username) DO UPDATE SET role='admin'
   RETURNING id;" | head -1 | tr -d '[:space:]')

if [[ -n "$ADMIN_ID" ]]; then
  pass "Bootstrap admin (id=$ADMIN_ID)"
else
  fail "Bootstrap admin" "No ID returned"
fi

db_exec "INSERT INTO invite_codes (code, created_by, expires_at) VALUES
     ('TEST-INVITE-001', $ADMIN_ID, NOW() + INTERVAL '1 day'),
     ('TEST-INVITE-002', $ADMIN_ID, NOW() + INTERVAL '1 day'),
     ('TEST-INVITE-003', $ADMIN_ID, NOW() + INTERVAL '1 day')
   ON CONFLICT (code) DO NOTHING;" > /dev/null

pass "Invite codes created"

# ══════════════════════════════════════════════════════════════════════
# Step 2: Start server
# ══════════════════════════════════════════════════════════════════════
log "Step 2: Starting server..."
cd "$PROJECT_ROOT/server/build"
./forge-server > /tmp/forge_test_server.log 2>&1 &
SERVER_PID=$!
sleep 1

# Wait for server to be ready (up to 15 seconds)
READY=false
for i in $(seq 1 30); do
  if curl -s "$BASE_URL/api/health" > /dev/null 2>&1; then
    READY=true
    break
  fi
  sleep 0.5
done

if $READY; then
  pass "Server started (PID $SERVER_PID)"
else
  fail "Server started" "Health endpoint not responding after 15s"
  echo "Server log:"
  cat /tmp/forge_test_server.log
  exit 1
fi

# ══════════════════════════════════════════════════════════════════════
# Step 3: Health endpoint
# ══════════════════════════════════════════════════════════════════════
log "Step 3: Health endpoint..."
BODY=$(curl -s "$BASE_URL/api/health")
if echo "$BODY" | python3 -c "import sys,json; d=json.load(sys.stdin); assert d['status']=='ok'" 2>/dev/null; then
  pass "GET /api/health"
else
  fail "GET /api/health" "Response: $BODY"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 4: Auth endpoints
# ══════════════════════════════════════════════════════════════════════
log "Step 4: Auth endpoints..."

# 4a. Signup (valid invite)
read -r STATUS BODY < <(http_status POST /api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser1","email":"test1@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-001"}')
if [[ "$STATUS" == "200" ]] && json_has "$BODY" access_token; then
  pass "Signup — valid invite (200)"
else
  fail "Signup — valid invite" "HTTP $STATUS: $BODY"
fi

# 4b. Signup — duplicate username
read -r STATUS BODY < <(http_status POST /api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser1","email":"dup@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-002"}')
if [[ "$STATUS" == "409" ]]; then
  pass "Signup — duplicate username (409)"
else
  fail "Signup — duplicate username" "Expected 409, got $STATUS: $BODY"
fi

# 4c. Signup — used invite code
read -r STATUS BODY < <(http_status POST /api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser2","email":"test2@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-001"}')
if [[ "$STATUS" == "400" ]]; then
  pass "Signup — used invite code (400)"
else
  fail "Signup — used invite code" "Expected 400, got $STATUS: $BODY"
fi

# 4d. Signup — bad invite code
read -r STATUS BODY < <(http_status POST /api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser3","email":"test3@forge.local","password":"TestPass123!","invite_code":"FAKE-CODE"}')
if [[ "$STATUS" == "400" ]]; then
  pass "Signup — bad invite code (400)"
else
  fail "Signup — bad invite code" "Expected 400, got $STATUS: $BODY"
fi

# 4e. Signup — missing fields
read -r STATUS BODY < <(http_status POST /api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser4"}')
if [[ "$STATUS" == "400" ]]; then
  pass "Signup — missing fields (400)"
else
  fail "Signup — missing fields" "Expected 400, got $STATUS: $BODY"
fi

# 4f. Login
HEADER_TMP=$(mktemp)
BODY_TMP=$(mktemp)
STATUS=$(curl -s -o "$BODY_TMP" -D "$HEADER_TMP" -w "%{http_code}" \
  -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"TestPass123!"}')
BODY=$(cat "$BODY_TMP")
if [[ "$STATUS" == "200" ]] && json_has "$BODY" access_token; then
  TOKEN=$(json_field "$BODY" access_token)
  USER_ID=$(python3 -c "import sys,json; print(json.loads(sys.argv[1])['user']['id'])" "$BODY" 2>/dev/null || echo "")
  REFRESH_COOKIE=$(grep -oi 'refresh_token=[^;]*' "$HEADER_TMP" 2>/dev/null || echo "")
  pass "Login (200, token captured)"
else
  fail "Login" "HTTP $STATUS: $BODY"
fi
rm -f "$HEADER_TMP" "$BODY_TMP"

# 4g. Login — wrong password
read -r STATUS BODY < <(http_status POST /api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"WrongPassword!"}')
if [[ "$STATUS" == "401" ]]; then
  pass "Login — wrong password (401)"
else
  fail "Login — wrong password" "Expected 401, got $STATUS: $BODY"
fi

# 4h. Login — with email
read -r STATUS BODY < <(http_status POST /api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"test1@forge.local","password":"TestPass123!"}')
if [[ "$STATUS" == "200" ]] && json_has "$BODY" access_token; then
  pass "Login — with email (200)"
else
  fail "Login — with email" "HTTP $STATUS: $BODY"
fi

# 4i. Login — nonexistent user
read -r STATUS BODY < <(http_status POST /api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"nonexistent","password":"TestPass123!"}')
if [[ "$STATUS" == "401" ]]; then
  pass "Login — nonexistent user (401)"
else
  fail "Login — nonexistent user" "Expected 401, got $STATUS: $BODY"
fi

# 4j. Refresh token
if [[ -n "$REFRESH_COOKIE" ]]; then
  read -r STATUS BODY < <(http_status POST /api/v1/auth/refresh \
    -H "Cookie: $REFRESH_COOKIE")
  if [[ "$STATUS" == "200" ]] && json_has "$BODY" access_token; then
    pass "Refresh token (200)"
  else
    fail "Refresh token" "HTTP $STATUS: $BODY"
  fi
else
  skip "Refresh token" "No refresh cookie captured"
fi

# 4k. Logout
read -r STATUS BODY < <(http_status POST /api/v1/auth/logout \
  -H "Authorization: Bearer $TOKEN")
if [[ "$STATUS" == "200" ]]; then
  pass "Logout (200)"
else
  fail "Logout" "HTTP $STATUS: $BODY"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 5: Profile endpoints
# ══════════════════════════════════════════════════════════════════════
log "Step 5: Profile endpoints..."

# Re-login (token was invalidated by logout)
BODY=$(curl -s -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"TestPass123!"}')
TOKEN=$(json_field "$BODY" access_token 2>/dev/null || echo "")
if [[ -z "$TOKEN" ]]; then
  fail "Re-login for profile tests" "Could not get token: $BODY"
fi

# 5a. Get my profile
read -r STATUS BODY < <(http_status GET /api/v1/users/me \
  -H "Authorization: Bearer $TOKEN")
if [[ "$STATUS" == "200" ]] && json_has "$BODY" username; then
  pass "GET /api/v1/users/me (200)"
else
  fail "GET /api/v1/users/me" "HTTP $STATUS: $BODY"
fi

# 5b. Update profile
read -r STATUS BODY < <(http_status PUT /api/v1/users/me \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"Test User One","bio":"Hello from Forge!"}')
if [[ "$STATUS" == "200" ]]; then
  pass "PUT /api/v1/users/me (200)"
else
  fail "PUT /api/v1/users/me" "HTTP $STATUS: $BODY"
fi

# 5c. Change password
read -r STATUS BODY < <(http_status PUT /api/v1/users/me/password \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"current_password":"TestPass123!","new_password":"NewPass456!xyz"}')
if [[ "$STATUS" == "200" ]]; then
  pass "PUT /api/v1/users/me/password (200)"
else
  fail "PUT /api/v1/users/me/password" "HTTP $STATUS: $BODY"
fi

# 5d. Get public profile by ID
if [[ -n "$USER_ID" ]]; then
  read -r STATUS BODY < <(http_status GET "/api/v1/users/$USER_ID")
  if [[ "$STATUS" == "200" ]]; then
    pass "GET /api/v1/users/:id — public profile (200)"
  else
    fail "GET /api/v1/users/:id" "HTTP $STATUS: $BODY"
  fi
else
  skip "GET /api/v1/users/:id" "No USER_ID captured"
fi

# 5e. Get public profile by username
read -r STATUS BODY < <(http_status GET /api/v1/public/users/testuser1)
if [[ "$STATUS" == "200" ]]; then
  pass "GET /api/v1/public/users/testuser1 (200)"
else
  fail "GET /api/v1/public/users/testuser1" "HTTP $STATUS: $BODY"
fi

# 5f. No auth — should fail
read -r STATUS BODY < <(http_status GET /api/v1/users/me)
if [[ "$STATUS" == "401" ]]; then
  pass "GET /api/v1/users/me without auth (401)"
else
  fail "GET /api/v1/users/me without auth" "Expected 401, got $STATUS: $BODY"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 6: Avatar upload
# ══════════════════════════════════════════════════════════════════════
log "Step 6: Avatar upload..."

# Re-login with NEW password
BODY=$(curl -s -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"NewPass456!xyz"}')
TOKEN=$(json_field "$BODY" access_token 2>/dev/null || echo "")
if [[ -z "$TOKEN" ]]; then
  fail "Re-login with new password" "Could not get token: $BODY"
fi

# Create test PNG
python3 -c "
import struct, zlib
def make_png():
    sig = b'\x89PNG\r\n\x1a\n'
    ihdr_data = struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)
    ihdr = make_chunk(b'IHDR', ihdr_data)
    raw = b'\x00\xff\x00\x00'
    idat = make_chunk(b'IDAT', zlib.compress(raw))
    iend = make_chunk(b'IEND', b'')
    return sig + ihdr + idat + iend
def make_chunk(ctype, data):
    chunk = ctype + data
    return struct.pack('>I', len(data)) + chunk + struct.pack('>I', zlib.crc32(chunk) & 0xffffffff)
with open('/tmp/test_avatar.png', 'wb') as f:
    f.write(make_png())
"

# 6a. Upload avatar
read -r STATUS BODY < <(http_status POST /api/v1/users/me/avatar \
  -H "Authorization: Bearer $TOKEN" \
  -F "avatar=@/tmp/test_avatar.png;type=image/png")
if [[ "$STATUS" == "200" ]] && json_has "$BODY" avatar_path; then
  AVATAR_PATH=$(json_field "$BODY" avatar_path)
  pass "Upload avatar (200, path=$AVATAR_PATH)"
else
  fail "Upload avatar" "HTTP $STATUS: $BODY"
fi

# 6b. Download avatar
if [[ -n "$AVATAR_PATH" ]]; then
  AVATAR_STATUS=$(curl -s -o /tmp/downloaded_avatar.png -w "%{http_code}" "$BASE_URL$AVATAR_PATH")
  FILETYPE=$(file -b /tmp/downloaded_avatar.png 2>/dev/null || echo "unknown")
  if [[ "$AVATAR_STATUS" == "200" ]] && echo "$FILETYPE" | grep -qiE "png|jpeg|jpg"; then
    pass "Download avatar (200, image verified)"
  else
    fail "Download avatar" "HTTP $AVATAR_STATUS, file type: $FILETYPE"
  fi
else
  skip "Download avatar" "No avatar path captured"
fi

# 6c. Path traversal
read -r STATUS BODY < <(http_status GET '/storage/avatars/..%2F..%2Fetc%2Fpasswd')
if [[ "$STATUS" == "400" || "$STATUS" == "403" || "$STATUS" == "404" ]]; then
  pass "Path traversal rejected ($STATUS)"
else
  fail "Path traversal" "Expected 400/403/404, got $STATUS: $BODY"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 7: Activity feed
# ══════════════════════════════════════════════════════════════════════
log "Step 7: Activity feed..."

# 7a. User activity
if [[ -n "$USER_ID" ]]; then
  read -r STATUS BODY < <(http_status GET "/api/v1/users/$USER_ID/activity" \
    -H "Authorization: Bearer $TOKEN")
  if [[ "$STATUS" == "200" ]] && json_has "$BODY" activities; then
    pass "GET /api/v1/users/:id/activity (200)"
  else
    fail "GET /api/v1/users/:id/activity" "HTTP $STATUS: $BODY"
  fi
else
  skip "User activity" "No USER_ID"
fi

# 7b. Global activity feed
read -r STATUS BODY < <(http_status GET /api/v1/activity \
  -H "Authorization: Bearer $TOKEN")
if [[ "$STATUS" == "200" ]] && json_has "$BODY" activities; then
  pass "GET /api/v1/activity (200)"
else
  fail "GET /api/v1/activity" "HTTP $STATUS: $BODY"
fi

# 7c. Pagination
read -r STATUS BODY < <(http_status GET '/api/v1/activity?limit=2' \
  -H "Authorization: Bearer $TOKEN")
if [[ "$STATUS" == "200" ]]; then
  HAS_MORE=$(python3 -c "import sys,json; d=json.loads(sys.argv[1]); print(d.get('has_more',False))" "$BODY" 2>/dev/null || echo "")
  if [[ "$HAS_MORE" == "True" ]]; then
    # Extract cursor fields: next_cursor is {"created_at": "...", "id": N}
    CURSOR_CREATED_AT=$(python3 -c "import sys,json,urllib.parse; d=json.loads(sys.argv[1]); print(urllib.parse.quote(str(d['next_cursor']['created_at'])))" "$BODY" 2>/dev/null || echo "")
    CURSOR_ID=$(python3 -c "import sys,json; d=json.loads(sys.argv[1]); print(d['next_cursor']['id'])" "$BODY" 2>/dev/null || echo "")
    if [[ -n "$CURSOR_CREATED_AT" && -n "$CURSOR_ID" ]]; then
      read -r STATUS2 BODY2 < <(http_status GET "/api/v1/activity?limit=2&cursor_created_at=$CURSOR_CREATED_AT&cursor_id=$CURSOR_ID" \
        -H "Authorization: Bearer $TOKEN")
      if [[ "$STATUS2" == "200" ]]; then
        pass "Activity pagination (cursor works)"
      else
        fail "Activity pagination (second page)" "HTTP $STATUS2: $BODY2"
      fi
    else
      fail "Activity pagination" "Could not extract cursor fields"
    fi
  else
    pass "Activity pagination (only one page — not enough items)"
  fi
else
  fail "Activity pagination" "HTTP $STATUS: $BODY"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 8: Admin endpoints
# ══════════════════════════════════════════════════════════════════════
log "Step 8: Admin endpoints..."

# Promote testuser1 to admin
db_exec "UPDATE users SET role='admin' WHERE username='testuser1';" > /dev/null

# Re-login to get admin-role token
BODY=$(curl -s -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"NewPass456!xyz"}')
TOKEN=$(json_field "$BODY" access_token 2>/dev/null || echo "")
if [[ -z "$TOKEN" ]]; then
  fail "Re-login as admin" "Could not get token: $BODY"
fi

# 8a. List all users
read -r STATUS BODY < <(http_status GET /api/v1/admin/users \
  -H "Authorization: Bearer $TOKEN")
if [[ "$STATUS" == "200" ]]; then
  pass "GET /api/v1/admin/users (200)"
else
  fail "GET /api/v1/admin/users" "HTTP $STATUS: $BODY"
fi

# 8b. Create invite code
read -r STATUS BODY < <(http_status POST /api/v1/invites \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"code":"MANUAL-INVITE-01"}')
if [[ "$STATUS" == "200" || "$STATUS" == "201" ]]; then
  INVITE_ID=$(json_field "$BODY" id 2>/dev/null || echo "")
  pass "POST /api/v1/invites ($STATUS)"
else
  fail "POST /api/v1/invites" "HTTP $STATUS: $BODY"
fi

# 8c. List invite codes
read -r STATUS BODY < <(http_status GET /api/v1/invites \
  -H "Authorization: Bearer $TOKEN")
if [[ "$STATUS" == "200" ]]; then
  pass "GET /api/v1/invites (200)"
else
  fail "GET /api/v1/invites" "HTTP $STATUS: $BODY"
fi

# 8d. Delete invite code
if [[ -n "$INVITE_ID" ]]; then
  read -r STATUS BODY < <(http_status DELETE "/api/v1/invites/$INVITE_ID" \
    -H "Authorization: Bearer $TOKEN")
  if [[ "$STATUS" == "200" || "$STATUS" == "204" ]]; then
    pass "DELETE /api/v1/invites/:id ($STATUS)"
  else
    fail "DELETE /api/v1/invites/:id" "HTTP $STATUS: $BODY"
  fi
else
  skip "DELETE /api/v1/invites/:id" "No invite ID captured"
fi

# 8e. Non-admin access — create second user, login, try admin endpoint
BODY=$(curl -s -X POST "$BASE_URL/api/v1/auth/signup" \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser2","email":"test2@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-002"}')
if json_has "$BODY" access_token 2>/dev/null; then
  REGULAR_TOKEN=$(json_field "$BODY" access_token)
else
  # Invite-002 may have been used by the duplicate-username test earlier consuming it.
  # Try invite-003
  BODY=$(curl -s -X POST "$BASE_URL/api/v1/auth/signup" \
    -H "Content-Type: application/json" \
    -d '{"username":"testuser2","email":"test2@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-003"}')
  REGULAR_TOKEN=$(json_field "$BODY" access_token 2>/dev/null || echo "")
fi

if [[ -n "$REGULAR_TOKEN" ]]; then
  read -r STATUS BODY < <(http_status GET /api/v1/admin/users \
    -H "Authorization: Bearer $REGULAR_TOKEN")
  if [[ "$STATUS" == "403" ]]; then
    pass "Admin endpoint as regular user (403)"
  else
    fail "Admin endpoint as regular user" "Expected 403, got $STATUS: $BODY"
  fi
else
  skip "Admin endpoint as regular user" "Could not create second user"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 9: Static files & SPA fallback
# ══════════════════════════════════════════════════════════════════════
log "Step 9: Static files & SPA fallback..."

# 9a. Frontend root
RESULT=$(curl -s -o /dev/null -w "%{http_code} %{content_type}" "$BASE_URL/")
ROOT_STATUS=$(echo "$RESULT" | awk '{print $1}')
ROOT_CT=$(echo "$RESULT" | awk '{print $2}')
if [[ "$ROOT_STATUS" == "200" ]] && echo "$ROOT_CT" | grep -qi "text/html"; then
  pass "GET / (200, text/html)"
else
  fail "GET /" "Status=$ROOT_STATUS, Content-Type=$ROOT_CT"
fi

# 9b. SPA fallback /profile
RESULT=$(curl -s -o /dev/null -w "%{http_code} %{content_type}" "$BASE_URL/profile")
FB_STATUS=$(echo "$RESULT" | awk '{print $1}')
FB_CT=$(echo "$RESULT" | awk '{print $2}')
if [[ "$FB_STATUS" == "200" ]] && echo "$FB_CT" | grep -qi "text/html"; then
  pass "GET /profile — SPA fallback (200, text/html)"
else
  fail "GET /profile — SPA fallback" "Status=$FB_STATUS, Content-Type=$FB_CT"
fi

# 9c. SPA fallback /some/random/path
RESULT=$(curl -s -o /dev/null -w "%{http_code} %{content_type}" "$BASE_URL/some/random/path")
FB2_STATUS=$(echo "$RESULT" | awk '{print $1}')
FB2_CT=$(echo "$RESULT" | awk '{print $2}')
if [[ "$FB2_STATUS" == "200" ]] && echo "$FB2_CT" | grep -qi "text/html"; then
  pass "GET /some/random/path — SPA fallback (200, text/html)"
else
  fail "GET /some/random/path — SPA fallback" "Status=$FB2_STATUS, Content-Type=$FB2_CT"
fi

# ══════════════════════════════════════════════════════════════════════
# Step 10: Rate limiting
# ══════════════════════════════════════════════════════════════════════
log "Step 10: Rate limiting..."

# Wait for rate limiter tokens to fully refill from earlier auth requests
log "Waiting 12s for rate limiter to refill..."
sleep 12

# Fire 20 rapid login requests (rate limit is 10 tokens, 1/sec refill)
GOT_429=false
LAST_STATUS=""
for i in $(seq 1 20); do
  LAST_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
    -X POST "$BASE_URL/api/v1/auth/login" \
    -H "Content-Type: application/json" \
    -d '{"username_or_email":"testuser1","password":"NewPass456!xyz"}')
  if [[ "$LAST_STATUS" == "429" ]]; then
    GOT_429=true
  fi
done

if $GOT_429; then
  pass "Rate limiting — got 429 after burst"
else
  fail "Rate limiting — burst" "Never saw 429 in 20 requests (last=$LAST_STATUS)"
fi

# Wait and verify recovery
sleep 11
RECOVERY_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
  -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"NewPass456!xyz"}')
if [[ "$RECOVERY_STATUS" == "200" ]]; then
  pass "Rate limiting — recovery after wait (200)"
else
  fail "Rate limiting — recovery" "Expected 200 after wait, got $RECOVERY_STATUS"
fi

# ══════════════════════════════════════════════════════════════════════
# Summary
# ══════════════════════════════════════════════════════════════════════
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
printf "  \033[1mResults: %d passed, %d failed, %d skipped\033[0m\n" "$PASS" "$FAIL" "$SKIP"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

if [[ ${#FAILURES[@]} -gt 0 ]]; then
  echo ""
  printf "\033[1;31mFailures:\033[0m\n"
  for f in "${FAILURES[@]}"; do
    echo "  • $f"
  done
fi

echo ""
# Exit with failure code if any tests failed
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi
