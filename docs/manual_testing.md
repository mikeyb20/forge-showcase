# Forge Manual Testing Guide

## Prerequisites

1. PostgreSQL running on localhost:5432
2. Database `forge` accessible by user `forge` (password: `forge_dev_password`)
3. Server built: `cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc)`
4. Frontend built: `cd frontend && npm run build`

## Known Issues Found During Testing

### 1. jwt_secret must be set in server.conf
The server starts but auth is silently disabled if `jwt_secret` is empty. All auth routes return 404.
- **Fix:** Set a value in `server/config/server.conf`: `jwt_secret=dev-testing-secret-key-change-in-production-32chars!`
- **Symptom:** Server logs `Auth service initialization failed, auth endpoints disabled` with `jwt_secret must be configured`

### 2. Migration SQL was not idempotent
`CREATE INDEX` and `CREATE TRIGGER` statements lacked `IF NOT EXISTS`, causing server crash on restart if the schema already existed but `schema_migrations` tracking was empty.
- **Fix:** Already applied — all indexes now use `IF NOT EXISTS`, triggers use `DROP IF EXISTS` + `CREATE`

### 3. Rate limiter 429 — not a server bug
When the rate limiter blocks a request (10 max tokens, 1 refill/sec) the server returns a correct 429 with a valid JSON body (`{"error":"Too Many Requests"}`) and a `Retry-After` header. The misleading "Invalid JSON body" only appears in *test scripts* that ignore the status code and try to parse the body as a success payload. Not a server-side defect — have scripts check the status first. Wait 10+ seconds between bursts of auth endpoint tests.
- **Config:** `auth_rate_limit_max=10`, `auth_rate_limit_refill=1` (tokens/sec)

### 4. Chicken-and-egg: invite codes require existing user
Signup requires an invite code, but invite codes have a `created_by` FK to users. Bootstrap a seed user directly in the DB (see below).

### 5. Netcat vs curl body parsing — RESOLVED
Previously reported: raw TCP requests via netcat intermittently failed with "Invalid JSON body". On investigation the `HttpParser` correctly holds state across feeds — `parseBody` appends and `bodyBytesRemaining_` persists — so a body arriving in a later `recv()` after the headers complete is assembled correctly. Proven by the regression test `HttpParser assembles a body that arrives after the headers` in `test_http_parser.cpp`. Any remaining netcat flakiness is a client-side artifact (mis-counted `Content-Length` or no body sent).

---

## Step 0: Run Automated Tests

```bash
cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc) && ./forge-tests
```

Expected: `All tests passed (2152 assertions in 567 test cases)`
The LeakSanitizer errors from OpenSSL are expected and suppressed (`ASAN_OPTIONS=detect_leaks=0`).

---

## Step 1: Bootstrap Database

Signup requires an invite code, which requires an existing user. Seed the database:

```bash
PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
INSERT INTO users (username, email, password_hash, role)
VALUES ('_bootstrap_admin', '_bootstrap@forge.local', 'not_a_real_hash', 'admin')
ON CONFLICT (username) DO NOTHING
RETURNING id;
"
```

Note the returned `id` (e.g., 1569) and use it below:

```bash
PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
INSERT INTO invite_codes (code, created_by, expires_at) VALUES
  ('TEST-INVITE-001', <ADMIN_ID>, NOW() + INTERVAL '1 day'),
  ('TEST-INVITE-002', <ADMIN_ID>, NOW() + INTERVAL '1 day'),
  ('TEST-INVITE-003', <ADMIN_ID>, NOW() + INTERVAL '1 day')
ON CONFLICT (code) DO NOTHING;
"
```

---

## Step 2: Start Server

```bash
cd server/build && ./forge-server
```

Verify startup logs show:
- `Database pool initialized` (10 connections)
- `Migrations complete`
- `Server listening` on 127.0.0.1:8080

No `auth endpoints disabled` warning should appear.

---

## Step 3: Test Health Endpoint

```bash
curl -s http://localhost:8080/api/health
```

Expected: `{"status":"ok","message":"Server is running","database":"connected"}`

---

## Step 4: Test Auth Endpoints

### Signup (uses invite code)

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser1","email":"test1@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-001"}'
```

Expected: 200 with `{"access_token":"...","user":{...}}`

### Signup — duplicate username (should fail)

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser1","email":"dup@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-002"}'
```

Expected: 409 `{"error":"Username already taken"}`

### Signup — used invite code (should fail)

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser2","email":"test2@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-001"}'
```

Expected: 400 `{"error":"Invalid or expired invite code"}`

### Signup — bad invite code (should fail)

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser3","email":"test3@forge.local","password":"TestPass123!","invite_code":"FAKE-CODE"}'
```

Expected: 400 `{"error":"Invalid or expired invite code"}`

### Signup — missing fields (should fail)

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser4"}'
```

Expected: 400 `{"error":"Missing required fields: email, password, invite_code"}`

### Login

```bash
curl -s -D /tmp/forge_headers -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"TestPass123!"}'
```

Expected: 200 with `{"access_token":"...","user":{...}}`
Headers should include `Set-Cookie: refresh_token=...`

Save the token:
```bash
TOKEN=$(curl -s -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"TestPass123!"}' | \
  python3 -c "import sys,json; print(json.loads(sys.stdin.read())['access_token'])")
echo $TOKEN
```

### Login — wrong password

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"WrongPassword!"}'
```

Expected: 401 `{"error":"Invalid credentials"}`

### Login — with email

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"test1@forge.local","password":"TestPass123!"}'
```

Expected: 200 with access token

### Login — non-existent user

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"nonexistent","password":"TestPass123!"}'
```

Expected: 401 `{"error":"Invalid credentials"}`

### Refresh Token

Extract the refresh cookie from login headers first:
```bash
COOKIE=$(grep -oi 'refresh_token=[^;]*' /tmp/forge_headers)
curl -s -X POST http://localhost:8080/api/v1/auth/refresh \
  -H "Cookie: $COOKIE"
```

Expected: 200 with new access token + new Set-Cookie

### Logout

```bash
curl -s -X POST http://localhost:8080/api/v1/auth/logout \
  -H "Authorization: Bearer $TOKEN"
```

Expected: 200 `{"message":"Logged out"}`

---

## Step 5: Test Profile Endpoints

Login first and save `$TOKEN` (see above).

### Get My Profile

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/users/me
```

Expected: 200 with user object (id, username, email, bio, avatar_path, etc.)

### Update My Profile

```bash
curl -s -X PUT http://localhost:8080/api/v1/users/me \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"display_name":"Test User One","bio":"Hello from Forge!"}'
```

Expected: 200 with updated user object

### Change Password

```bash
curl -s -X PUT http://localhost:8080/api/v1/users/me/password \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"current_password":"TestPass123!","new_password":"NewPass456!"}'
```

Expected: 200 `{"message":"Password changed"}`

### Get Public Profile by ID

```bash
curl -s http://localhost:8080/api/v1/users/<USER_ID>
```

Expected: 200 with public user fields (no email, no storage info)

### Get Public Profile by Username

```bash
curl -s http://localhost:8080/api/v1/public/users/testuser1
```

Expected: 200 with public user fields

### No Auth — should fail

```bash
curl -s http://localhost:8080/api/v1/users/me
```

Expected: 401 `{"error":"..."}`

---

## Step 6: Test Avatar Upload

```bash
# Create a small test image (1x1 red pixel PNG)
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

curl -s -X POST http://localhost:8080/api/v1/users/me/avatar \
  -H "Authorization: Bearer $TOKEN" \
  -F "avatar=@/tmp/test_avatar.png;type=image/png"
```

Expected: 200 with `{"avatar_path":"/storage/avatars/..."}`

### Serve Avatar

```bash
# Use the avatar_path from the response above
curl -s -o /tmp/downloaded_avatar.png http://localhost:8080/storage/avatars/<FILENAME>
file /tmp/downloaded_avatar.png
```

Expected: PNG image file

### Path Traversal — should fail

```bash
curl -s http://localhost:8080/storage/avatars/..%2F..%2Fetc%2Fpasswd
```

Expected: 400 or 403

---

## Step 7: Test Activity Feed

### User Activity

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8080/api/v1/users/<USER_ID>/activity"
```

Expected: 200 with `{"items":[...],"next_cursor":...}` — should include signup and login activities

### Activity Feed (role-scoped)

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/v1/activity
```

Expected: 200 with activity items — only the caller's own for a member token, all users' for an admin token

### Pagination

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8080/api/v1/activity?limit=2"
```

Then use `next_cursor` value:
```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://localhost:8080/api/v1/activity?limit=2&cursor=<NEXT_CURSOR>"
```

---

## Step 8: Test Admin Endpoints

The bootstrap admin can't login (fake password hash), so promote testuser1:

```bash
PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
UPDATE users SET role='admin' WHERE username='testuser1';
"
```

Then re-login to get a new token with admin role:
```bash
TOKEN=$(curl -s -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"TestPass123!"}' | \
  python3 -c "import sys,json; print(json.loads(sys.stdin.read())['access_token'])")
```

### List All Users (Admin Only)

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/admin/users
```

Expected: 200 with array of users

### Create Invite Code

```bash
curl -s -X POST http://localhost:8080/api/v1/invites \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"code":"MANUAL-INVITE-01"}'
```

Expected: 200/201 with invite code object

### List Invite Codes

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/invites
```

Expected: 200 with array of invite codes

### Delete Invite Code

```bash
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/v1/invites/<INVITE_ID>
```

Expected: 200/204

### Non-Admin — should fail

Login as a regular user and try:
```bash
curl -s -H "Authorization: Bearer $REGULAR_TOKEN" http://localhost:8080/api/v1/admin/users
```

Expected: 403

---

## Step 9: Test Static Files & SPA Fallback

### Frontend Root

```bash
curl -s -o /dev/null -w "%{http_code} %{content_type}" http://localhost:8080/
```

Expected: `200 text/html` (serves index.html)

### Unknown Route — SPA Fallback

```bash
curl -s -o /dev/null -w "%{http_code} %{content_type}" http://localhost:8080/profile
curl -s -o /dev/null -w "%{http_code} %{content_type}" http://localhost:8080/some/random/path
```

Expected: `200 text/html` for both (SPA fallback)

### Static Assets

```bash
curl -s -o /dev/null -w "%{http_code}" http://localhost:8080/assets/index.css
```

Expected: 200 (if frontend is built) or 404

---

## Step 10: Test Rate Limiting

```bash
# Fire 15 rapid requests — the last few should get 429
for i in $(seq 1 15); do
  STATUS=$(curl -s -o /dev/null -w "%{http_code}" -X POST http://localhost:8080/api/v1/auth/login \
    -H "Content-Type: application/json" \
    -d '{"username_or_email":"testuser1","password":"TestPass123!"}')
  echo "Request $i: HTTP $STATUS"
done
```

Expected: First ~10 return 200, then 429 "Too Many Requests"

Wait 10 seconds and verify recovery:
```bash
sleep 10
curl -s -w " HTTP:%{http_code}" -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"testuser1","password":"TestPass123!"}'
```

Expected: 200 again

---

## Step 11: Test Folder Sharing & Permissions

Create a second user for sharing tests:

```bash
TOKEN2=$(curl -s -X POST http://localhost:8080/api/v1/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser2","email":"test2@forge.local","password":"TestPass123!","invite_code":"TEST-INVITE-002"}' | \
  python3 -c "import sys,json; print(json.loads(sys.stdin.read())['access_token'])")
echo $TOKEN2
```

### Create a folder and share it

```bash
# Create folder as testuser1
FOLDER=$(curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Shared Docs"}' http://localhost:8080/api/v1/folders)
echo $FOLDER
FOLDER_ID=$(echo $FOLDER | python3 -c "import sys,json; print(json.loads(sys.stdin.read())['id'])")

# Share with testuser2 (edit permission)
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"user_id\":$(echo $TOKEN2 | python3 -c "import sys,json,base64; print(json.loads(base64.urlsafe_b64decode(sys.stdin.read().split('.')[1]+'=='))['sub'])"),\"permission\":\"edit\"}" \
  http://localhost:8080/api/v1/folders/$FOLDER_ID/share
```

Expected: 200 with `{"id":...,"folder_id":...,"user_id":...,"username":"testuser2","permission_level":"edit"}`

### Verify shared folder appears for testuser2

```bash
curl -s -H "Authorization: Bearer $TOKEN2" http://localhost:8080/api/v1/folders
```

Expected: Response includes `"shared"` array containing the shared folder with `"permission_level":"edit"`

### List shares on folder

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/folders/$FOLDER_ID/shares
```

Expected: `{"owner_id":...,"owner_username":"testuser1","shares":[{"user_id":...,"username":"testuser2","permission_level":"edit"}]}`

### Update permission

```bash
curl -s -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"user_id\":...,\"permission\":\"view\"}" \
  http://localhost:8080/api/v1/folders/$FOLDER_ID/permissions
```

Expected: Updated permission record with `"permission_level":"view"`

### Remove share

```bash
curl -s -X DELETE -H "Authorization: Bearer $TOKEN" \
  http://localhost:8080/api/v1/folders/$FOLDER_ID/share/<USER2_ID>
```

Expected: 200

### Non-admin cannot share (should fail)

```bash
# Re-share with edit permission first, then try to share from testuser2
curl -s -X POST -H "Authorization: Bearer $TOKEN2" -H "Content-Type: application/json" \
  -d '{"user_id":999,"permission":"view"}' \
  http://localhost:8080/api/v1/folders/$FOLDER_ID/share
```

Expected: 403 (edit permission doesn't allow sharing — need admin)

### User search

```bash
curl -s -H "Authorization: Bearer $TOKEN" "http://localhost:8080/api/v1/users/search?q=test"
```

Expected: Array of matching users (excludes self)

---

## Step 12: Test File Versioning

### Upload same filename twice to create version chain

```bash
echo "version 1" > /tmp/test_versioned.txt
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  -F "file=@/tmp/test_versioned.txt" -F "folder_id=$FOLDER_ID" \
  http://localhost:8080/api/v1/files/upload
# Note the file ID

echo "version 2" > /tmp/test_versioned.txt
curl -s -X POST -H "Authorization: Bearer $TOKEN" \
  -F "file=@/tmp/test_versioned.txt" -F "folder_id=$FOLDER_ID" \
  http://localhost:8080/api/v1/files/upload
# Note the second file ID — should have parent_version_id set
```

Expected: Second upload returns a file record with `"parent_version_id"` pointing to the first file's id

### View version history

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/files/<FILE2_ID>/versions
```

Expected: `{"versions":[...]}` — 2 entries, newest first, one marked `"is_current":true`

### Restore previous version

```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/files/<FILE1_ID>/restore
```

Expected: 201 with new file record (restored version becomes new head)

### Verify version history now shows 3 entries

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/files/<RESTORED_ID>/versions
```

Expected: 3 versions — the restored copy is now current

---

## Step 13: Test WebSocket Presence

Requires two browser sessions with different users (or two browsers).

### Verify presence on connect

1. Log in as User A in browser 1, open `/chat`
2. Log in as User B in browser 2, open `/chat`, join the same channel
3. In either browser, open the member panel (people icon in channel header)
4. Both users should show **green dots** (online)

### Verify presence on disconnect

1. Close User B's browser tab
2. In User A's member panel, User B's dot should turn **grey** within ~30 seconds

### Verify presence on reconnect

1. Reopen User B's browser to `/chat`
2. User A should see User B's dot turn **green** again

### How it works

- The client sends `presence:request` in the WebSocket `onopen` handler
- The server responds with `presence:list` containing all online users
- As a fallback, the server also sends `presence:list` on the first `presence:heartbeat`
- The frontend's `PresenceContext` registers handlers on mount (stable, never torn down by connection state changes) and clears the map on disconnect

---

## Cleanup

```bash
PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
-- Delete in dependency order
DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM notification_preferences WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM messages WHERE sender_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM channel_members WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM chat_channels WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM playlist_tracks WHERE playlist_id IN (SELECT p.id FROM playlists p JOIN users u ON p.owner_id = u.id WHERE u.username LIKE 'testuser%');
DELETE FROM playlists WHERE owner_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM project_files WHERE project_id IN (SELECT p.id FROM projects p JOIN users u ON p.owner_id = u.id WHERE u.username LIKE 'testuser%');
DELETE FROM project_tags WHERE project_id IN (SELECT p.id FROM projects p JOIN users u ON p.owner_id = u.id WHERE u.username LIKE 'testuser%');
DELETE FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM media_metadata WHERE file_id IN (SELECT f.id FROM files f JOIN users u ON f.owner_id = u.id WHERE u.username LIKE 'testuser%');
DELETE FROM folder_permissions WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM widget_configs WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM events WHERE owner_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM rss_feeds WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%' OR username = '_bootstrap_admin');
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'testuser%');
DELETE FROM invite_codes WHERE code LIKE 'TEST-INVITE-%' OR code LIKE 'MANUAL-INVITE-%';
DELETE FROM users WHERE username LIKE 'testuser%' OR username = '_bootstrap_admin';
"
pkill -f forge-server
```

---

## Open Bugs to Investigate

| # | Bug | Severity | Status |
|---|-----|----------|--------|
| 1 | Netcat/raw TCP requests intermittently fail with "Invalid JSON body" while curl succeeds. | P1 | **Resolved** — parser assembles bodies arriving in a later `recv()`; regression test added (`test_http_parser.cpp`) |
| 2 | Rate limiter exhaustion returns misleading error — the 429 status code is correct but gets obscured when testing via scripts that don't check status codes | P2 | **Not a bug** — server returns valid JSON 429 + `Retry-After`; a test-script issue |
| 3 | `jwt_secret` being empty causes silent auth degradation (no routes registered) | P2 | **Resolved** — `validateStartupConfig()` now treats an empty `jwt_secret` as fatal (process exits non-zero) |

## Endpoint Summary (97 REST endpoints + 12 WebSocket message types)

For the authoritative per-endpoint reference see [`docs/api_reference.md`](api_reference.md).

### Health & Static
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/health | No | Health check |
| GET | / (non-API paths) | No | SPA fallback (serves index.html) |

### Auth (rate limited)
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/v1/auth/signup | No | Register with invite code |
| POST | /api/v1/auth/login | No | Login (username_or_email + password) |
| POST | /api/v1/auth/refresh | No | Refresh access token (cookie) |
| POST | /api/v1/auth/logout | Yes | Logout and invalidate session |

### Users & Profiles
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/v1/users/me | Yes | Get own profile |
| PUT | /api/v1/users/me | Yes | Update own profile |
| PUT | /api/v1/users/me/password | Yes | Change password |
| POST | /api/v1/users/me/avatar | Yes | Upload avatar |
| GET | /api/v1/users/search | Yes | Search users by name |
| GET | /api/v1/users/:id | No | Get user by ID |
| GET | /api/v1/users/:id/activity | Yes | Get user activity |
| GET | /api/v1/public/users/:username | No | Get public profile |

### Files
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/v1/files/upload | Yes | Upload file (multipart) |
| POST | /api/v1/files/upload/init | Yes | Init chunked upload |
| POST | /api/v1/files/upload/chunk | Yes | Upload chunk |
| POST | /api/v1/files/upload/complete | Yes | Complete chunked upload |
| GET | /api/v1/files/upload/status/:id | Yes | Check upload status |
| GET | /api/v1/files | Yes | List files |
| GET | /api/v1/files/:id | Yes | Get file metadata |
| GET | /api/v1/files/:id/download | Yes | Download file (supports Range) |
| PATCH | /api/v1/files/:id | Yes | Update file metadata |
| DELETE | /api/v1/files/:id | Yes | Delete file |
| GET | /api/v1/files/:id/versions | Yes | Get version history |
| POST | /api/v1/files/:id/restore | Yes | Restore previous version |
| POST | /api/v1/files/:id/share | Yes | Create share link |
| GET | /api/v1/files/shared/:token | No | Access shared file |

### Folders
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/v1/folders | Yes | Create folder |
| GET | /api/v1/folders | Yes | List folders |
| GET | /api/v1/folders/:id | Yes | Get folder |
| PUT | /api/v1/folders/:id | Yes | Update folder |
| DELETE | /api/v1/folders/:id | Yes | Delete folder |
| POST | /api/v1/folders/:id/share | Yes | Share folder |
| PUT | /api/v1/folders/:id/permissions | Yes | Update share permission |
| DELETE | /api/v1/folders/:id/share/:uid | Yes | Remove share |
| GET | /api/v1/folders/:id/shares | Yes | List shares on folder |

### Media
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/v1/media/:id/stream | Yes | Stream media inline |
| GET | /api/v1/media/:id/metadata | Yes | Get media metadata |
| GET | /api/v1/media/:id/cover | Yes | Get cover art |

### Playlists
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/v1/playlists | Yes | Create playlist |
| GET | /api/v1/playlists | Yes | List playlists |
| GET | /api/v1/playlists/:id | Yes | Get playlist |
| PUT | /api/v1/playlists/:id | Yes | Update playlist |
| DELETE | /api/v1/playlists/:id | Yes | Delete playlist |
| POST | /api/v1/playlists/:id/tracks | Yes | Add track |
| DELETE | /api/v1/playlists/:id/tracks/:fid | Yes | Remove track |

### Chat
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/v1/chat/channels | Yes | Create channel |
| GET | /api/v1/chat/channels | Yes | List channels |
| GET | /api/v1/chat/channels/:id | Yes | Get channel |
| POST | /api/v1/chat/channels/:id/members | Yes | Add member |
| DELETE | /api/v1/chat/channels/:id/members/:uid | Yes | Remove member |
| GET | /api/v1/chat/channels/:id/messages | Yes | List messages |
| POST | /api/v1/chat/channels/:id/messages | Yes | Send message |
| PUT | /api/v1/chat/channels/:id/messages/:mid | Yes | Edit message |
| DELETE | /api/v1/chat/channels/:id/messages/:mid | Yes | Delete message |
| POST | /api/v1/chat/channels/:id/read | Yes | Mark read |

### Notifications
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/v1/notifications | Yes | List notifications |
| GET | /api/v1/notifications/count | Yes | Get unread count |
| GET | /api/v1/notifications/preferences | Yes | Get preferences |
| PUT | /api/v1/notifications/preferences | Yes | Update preferences |
| PUT | /api/v1/notifications/read-all | Yes | Mark all read |
| PUT | /api/v1/notifications/:id/read | Yes | Mark one read |

### Projects
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/v1/projects | Yes | Create project |
| GET | /api/v1/projects | Yes | List projects |
| GET | /api/v1/projects/:id | Yes | Get project |
| PUT | /api/v1/projects/:id | Yes | Update project |
| DELETE | /api/v1/projects/:id | Yes | Delete project |
| PUT | /api/v1/projects/:id/featured | Yes | Toggle featured |
| POST | /api/v1/projects/:id/cover | Yes | Upload cover image |
| GET | /api/v1/projects/:id/cover | No | Get cover image |
| POST | /api/v1/projects/:id/files | Yes | Attach file |
| GET | /api/v1/projects/:id/readme | Yes | Fetch GitHub README |
| GET | /api/v1/projects/:id/repo-stats | Yes | Fetch GitHub stats |

### Dashboard & Widgets
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/v1/widgets | Yes | Get widget layout |
| PUT | /api/v1/widgets | Yes | Save widget layout |
| GET | /api/v1/weather | Yes | Get weather data |
| GET | /api/v1/rss | Yes | Get RSS feeds |
| POST | /api/v1/rss | Yes | Add RSS feed |
| DELETE | /api/v1/rss/:id | Yes | Remove RSS feed |
| GET | /api/v1/calendar | Yes | List calendar events |
| POST | /api/v1/calendar | Yes | Create calendar event |
| PUT | /api/v1/calendar/:id | Yes | Update calendar event |
| DELETE | /api/v1/calendar/:id | Yes | Delete calendar event |

### Admin
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/v1/admin/users | Admin | List all users |
| PUT | /api/v1/admin/users/:id | Admin | Update user |
| DELETE | /api/v1/admin/users/:id | Admin | Delete user |
| GET | /api/v1/admin/config | Admin | Get system config |
| PUT | /api/v1/admin/config | Admin | Update system config |
| GET | /api/v1/admin/stats | Admin | Get system stats |
| POST | /api/v1/invites | Admin | Create invite code |
| GET | /api/v1/invites | Admin | List invite codes |
| DELETE | /api/v1/invites/:id | Admin | Delete invite code |

### Activity & Search
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /api/v1/activity | Yes | Activity feed (member: own; admin: all users) |
| GET | /api/v1/search | Yes | Full-text search |

### WebSocket
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | /ws (Sec-WebSocket-Protocol: forge.v1, forge.auth.<jwt>) | Yes (subprotocol; old ?token= while ws_query_token=true) | WebSocket upgrade |
