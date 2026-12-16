---
name: validate-change
description: Prove a Forge server change works in the running app: build, start forge-server from server/build, hit the changed endpoints with curl and check responses and logs. Use after a server change, before opening the PR.
---

# Skill: Validate Change

A functional validation workflow that verifies changes *actually work* by starting the server, making real HTTP requests with `curl`, and checking results. Builds, runs existing tests, then performs ephemeral smoke tests against a live server instance. Cleans up all artifacts unconditionally. Never modifies implementation or test files.

**Trigger:** User says "validate changes", "validate change", "test that this works", "smoke test", "functionally test this", or similar.

---

## Workflow

### Step 1: Cleanup + Identify Changes

1. **Stale cleanup** (idempotent — safe if nothing exists):
   ```bash
   # Kill any leftover server on validation port
   lsof -ti:18950 | xargs -r kill -9 2>/dev/null
   # Delete leftover DB data
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c \
     "DO \$\$ DECLARE r RECORD; BEGIN FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP EXECUTE 'DELETE FROM ' || quote_ident(r.tablename) || ' WHERE username LIKE ''_valtest%'' OR email LIKE ''_valtest%'''; END LOOP; END \$\$;" 2>/dev/null
   # Remove temp files
   rm -rf /tmp/forge_validate_*
   ```
2. Run `git diff --name-only` and `git diff --cached --name-only` to collect all changed files.
3. Classify each changed file into categories:

   | Category | Path Pattern |
   |----------|-------------|
   | API Endpoint | `server/src/api/` or `AppContext.cpp` |
   | Service | `server/src/services/` |
   | Core | `server/src/core/` |
   | Database | `server/src/db/` or `*.sql` |
   | Frontend | `frontend/src/` |
   | Utility | `server/src/util/` |
   | Test | `server/tests/` |
   | Build | `CMakeLists.txt`, `package.json`, config files |

4. Announce: "**Validating: [scope description].** Changed files: [list]. Categories: [list]."
5. If there are no changes, report "Nothing to validate — working tree is clean" and STOP.

### Step 2: Infer Intent

1. Read `git diff` (full content, not just names) to understand what the code does.
2. For each category of change, extract specifics:

   | Change Type | What to Extract |
   |-------------|----------------|
   | Route in `AppContext.cpp` | HTTP method, path, middleware chain, handler name |
   | Controller method | Input parameters, expected response shape, error cases |
   | Service method | Parameters, return type, DB queries used, error conditions |
   | Core infrastructure | What subsystem is affected (routing, middleware, server lifecycle) |
   | Database migration | Tables/columns added or modified, constraints |

3. Produce a numbered **Intent Summary**:
   ```
   Intent Summary:
   1. POST /api/v1/files/upload — accepts multipart file, stores to disk, returns file metadata
   2. GET /api/v1/files/:id — returns file metadata by ID, 404 if not found
   3. DELETE /api/v1/files/:id — removes file record and disk file, requires auth
   ```
   Each item is a behavior that should work. These drive the smoke test plan.

### Step 3: Build + Run Existing Tests

1. Build the server:
   ```bash
   cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc) 2>&1
   ```
   Non-zero exit code = immediate **FAIL**. Stop and report.

2. Run existing tests:
   ```bash
   cd server/build && ./forge-tests 2>&1
   ```
   Non-zero exit code = immediate **FAIL**. Stop and report.

3. If frontend files changed:
   ```bash
   cd frontend && npx tsc --noEmit 2>&1
   cd frontend && npm run build 2>&1
   ```
   Either failing = immediate **FAIL**. Stop and report.

4. Record: `build_status`, `test_status` (with pass/fail counts), `frontend_typecheck_status`, `frontend_build_status`.

### Step 4: Generate Smoke Test Plan

Based on the Intent Summary from Step 2, generate targeted test scenarios. Use this decision table:

| Category | Triggered When | Tests to Generate |
|----------|---------------|-------------------|
| **A: API Endpoints** | `server/src/api/` or `AppContext.cpp` changed | Happy-path request, auth rejection (401 without token), validation rejection (400 with bad input) |
| **B: Data Flow** | Both service + controller changed for same entity | Create→Fetch round-trip, Update→Fetch, Delete→Fetch-404 |
| **C: Service Logic** | Only `server/src/services/` changed | Exercise the endpoint that calls the changed service |
| **D: Core Infra** | `server/src/core/` changed | Health check, route matching still works, middleware effects visible |
| **E: Frontend** | `frontend/src/` changed | Type-check + build only (already covered in Step 3) — no curl tests |

Present the plan as a numbered list:
```
Smoke Test Plan:
[#1] POST /api/v1/files/upload — happy path (Category A)
[#2] POST /api/v1/files/upload — no auth token → 401 (Category A)
[#3] POST /api/v1/files/upload — empty body → 400 (Category A)
[#4] GET /api/v1/files/:id — fetch uploaded file → 200 (Category B)
[#5] DELETE /api/v1/files/:id — remove → 200, then GET → 404 (Category B)
```

### Step 5: Execute Smoke Tests

#### 5a: Server Setup

1. **Server config:** The server resolves its config path as `--config <path>` flag → `FORGE_CONFIG` env var → the dev default `../config/server.conf` (relative to its CWD, `server/build/`). It also accepts `--port <n>` (and a bare positional port as a legacy override). See `server/src/main.cpp:10-34`. For an isolated validate instance, point `--config` at a throwaway conf or just override the port.

2. **Create temp directories:**
   ```bash
   mkdir -p /tmp/forge_validate_dist /tmp/forge_validate_storage
   echo '<html><body>validate</body></html>' > /tmp/forge_validate_dist/index.html
   ```

3. **Seed test data** via psql (all usernames/emails prefixed with `_valtest_`). Use Argon2id hashes (libsodium) for passwords — **not bcrypt**:
   ```bash
   # Generate Argon2id hash for a known password
   HASH=$(python3 -c "
   import ctypes, ctypes.util
   lib = ctypes.util.find_library('sodium')
   sodium = ctypes.CDLL(lib)
   sodium.sodium_init()
   password = b'TestPassword123!'
   buf = ctypes.create_string_buffer(128)
   sodium.crypto_pwhash_str(buf, password, len(password), 3, 268435456)
   print(buf.value.decode())
   ")
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     INSERT INTO users (username, email, password_hash, display_name)
     VALUES ('_valtest_user1', '_valtest_user1@test.com', '$HASH', 'Valtest User 1')
     ON CONFLICT (username) DO NOTHING;
   "
   ```
   Adapt seed data based on what the smoke tests need (e.g., seed files, projects, invite codes).

4. **Start server in background** (must run from `server/build/`):
   ```bash
   (cd /home/forge/code/forge/server/build && ./forge-server 18950 > /tmp/forge_validate_server.log 2>&1) &
   SERVER_PID=$!
   ```

5. **Wait for connectivity** (max 5 seconds). Health endpoint is at `/api/health` (not `/api/v1/health`):
   ```bash
   for i in $(seq 1 10); do
     curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:18950/api/health | grep -q 200 && break
     sleep 0.5
   done
   ```
   If health check never succeeds, record **FAIL** for all smoke tests and proceed to cleanup.

#### 5b: Execute Tests with `curl`

For each test in the plan, execute using `curl`:

```bash
# Standard pattern — capture status and body separately
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST http://127.0.0.1:18950/api/v1/endpoint \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"key": "value"}')
BODY=$(echo "$RESPONSE" | head -n -1)
STATUS=$(echo "$RESPONSE" | tail -n 1)
```

For each test, record:
- HTTP status code
- Response body (first 2000 characters)
- Relevant response headers (if checking Content-Type, Location, etc.)
- PASS/FAIL against expected outcome

#### 5c: Cleanup (Non-Negotiable — Runs Even on Failure)

**This section must run regardless of any earlier failures.** Wrap execution in a pattern that guarantees cleanup:

1. **Kill server process:**
   ```bash
   kill $SERVER_PID 2>/dev/null; sleep 0.5; kill -9 $SERVER_PID 2>/dev/null
   # Also kill by port in case PID was lost
   lsof -ti:18950 | xargs -r kill -9 2>/dev/null
   ```

2. **Delete DB test data:**
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     DO \$\$ DECLARE r RECORD; BEGIN
       FOR r IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
         EXECUTE 'DELETE FROM ' || quote_ident(r.tablename) ||
           ' WHERE username LIKE ''_valtest%'' OR email LIKE ''_valtest%''';
       END LOOP;
     END \$\$;
   "
   ```
   If test data was inserted into tables without username/email columns, issue targeted DELETE statements for those rows too (use known IDs or `_valtest_` prefixed values).

3. **Remove temp files:**
   ```bash
   rm -rf /tmp/forge_validate_*
   ```

### Step 6: Generate Report

Produce a structured report in this exact format:

```
================================================================
              VALIDATION REPORT
================================================================
Scope: [description from Step 1]
Changed files: [comma-separated list]
Intent: [count] behaviors identified
----------------------------------------------------------------
 CHECK                     STATUS    DETAILS
----------------------------------------------------------------
 Build                     PASS/FAIL
 Existing Tests            PASS/FAIL [passed/total]
 Frontend Type-check       PASS/FAIL/SKIP
 Frontend Build            PASS/FAIL/SKIP
 Smoke Tests               PASS/FAIL [passed/total]
----------------------------------------------------------------
 OVERALL: PASS/FAIL
================================================================

SMOKE TEST RESULTS:

[#1] PASS | POST /api/v1/files/upload (happy path)
  Expected: 201 with id, filename fields
  Actual: 201 ✓

[#2] FAIL | GET /api/v1/files/999 (not found)
  Expected: 404
  Actual: 500, body: {"error":"Internal server error"}
  → FileController.cpp:72 — missing try/catch on stoi

...

FAILURES:
  [#2] FileController.cpp:72 — missing try/catch on stoi
================================================================
```

**Decision logic:**
- Any single FAIL check → OVERALL FAIL
- All checks PASS → OVERALL PASS
- Every PASS includes evidence (status code, body excerpt)
- Every FAIL includes: expected vs actual, and file:line when identifiable from error messages or stack traces

---

## Smoke Test Recipes

Reusable patterns for common scenarios. Use these as building blocks when constructing smoke tests.

### Auth Flow (required for most tests)

```bash
# Seed user is already in DB from Step 5a with a known Argon2id password hash.
# Login to get a token. Use short field values to avoid body-parsing length issues.
LOGIN_RESP=$(curl -s -w "\n%{http_code}" -X POST http://127.0.0.1:18950/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username_or_email":"_valtest_user1","password":"TestPassword123!"}')
LOGIN_BODY=$(echo "$LOGIN_RESP" | head -n -1)
LOGIN_STATUS=$(echo "$LOGIN_RESP" | tail -n 1)
TOKEN=$(echo "$LOGIN_BODY" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

# Fallback: generate a JWT directly if login is unavailable
TOKEN=$(python3 -c "
import hmac, hashlib, base64, json, time
h = base64.urlsafe_b64encode(json.dumps({'alg':'HS256','typ':'JWT'}).encode()).rstrip(b'=')
p = base64.urlsafe_b64encode(json.dumps({'sub':<user_id>,'role':'member','exp':int(time.time())+3600,'iat':int(time.time())}).encode()).rstrip(b'=')
s = hmac.new(b'dev-testing-secret-key-change-in-production-32chars!',h+b'.'+p,hashlib.sha256).digest()
print((h+b'.'+p+b'.'+base64.urlsafe_b64encode(s).rstrip(b'=')).decode())
")
```

**Preferred approach:** Seed a user with a known Argon2id password hash (use libsodium via python3), then use the login endpoint to get a token. Only fall back to manual JWT generation if login is not available.

**Known issue:** The HTTP body parser has a length threshold (~100 bytes). For larger JSON payloads, consider using shorter field values or `--data-binary @file`.

### File Upload

```bash
# Create a test file
echo "validate test content" > /tmp/forge_validate_testfile.txt

# Upload with auth
UPLOAD_RESP=$(curl -s -w "\n%{http_code}" -X POST http://127.0.0.1:18950/api/v1/files/upload \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@/tmp/forge_validate_testfile.txt")
```

### Multipart with Content-Type

```bash
# Create a small test image (1x1 PNG)
printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82' > /tmp/forge_validate_test.png

curl -s -w "\n%{http_code}" -X POST http://127.0.0.1:18950/api/v1/users/me/avatar \
  -H "Authorization: Bearer $TOKEN" \
  -F "avatar=@/tmp/forge_validate_test.png;type=image/png"
```

### Cursor-Based Pagination

```bash
# Fetch page 1
PAGE1=$(curl -s http://127.0.0.1:18950/api/v1/some-list?limit=2 \
  -H "Authorization: Bearer $TOKEN")
CURSOR=$(echo "$PAGE1" | python3 -c "import sys,json; print(json.load(sys.stdin).get('next_cursor',''))")

# Fetch page 2
PAGE2=$(curl -s "http://127.0.0.1:18950/api/v1/some-list?limit=2&cursor=$CURSOR" \
  -H "Authorization: Bearer $TOKEN")
```

### JSON Response Validation

```bash
# Extract and check specific fields
echo "$BODY" | python3 -c "
import sys, json
data = json.load(sys.stdin)
assert 'id' in data, 'missing id field'
assert data.get('filename') == 'testfile.txt', f'unexpected filename: {data.get(\"filename\")}'
print('PASS')
" 2>&1
```

---

## Scope Discipline (Non-Negotiable)

- **NEVER modify implementation files.** This skill only validates — it does not fix.
- **NEVER modify existing test files.** Smoke tests are ephemeral curl commands, not permanent tests.
- **NEVER commit or push.** Only report findings.
- **NEVER leave artifacts behind.** Cleanup runs unconditionally — temp files, DB rows, server process.
- **NEVER skip cleanup.** Even if every test passes, cleanup must run. Even if the build fails, stale cleanup at start must run.
- **ALWAYS use `_valtest_` prefix** for seeded data to avoid collision with existing data or other test prefixes (`_authtest_`, `_proftest_`, etc.).
- **ALWAYS use port 18950** to avoid conflicts with dev server (8080) and integration tests (18923–18931).
- **ALWAYS start the server from `server/build/`** — it loads config from `../config/server.conf` relative to CWD.
- **Health endpoint is `/api/health`** — not `/api/v1/health`.
- **Passwords use Argon2id** (libsodium) — not bcrypt. Generate hashes via python3 `ctypes` + libsodium.
- **Every PASS/FAIL includes evidence** — status code, body excerpt, or error message.
- **Failures include file:line** when identifiable from error output, stack traces, or code inspection.

---

## Checklist

### Pre-Validation
- [ ] Stale cleanup completed (port, DB, temp files)
- [ ] Changed files identified and classified
- [ ] Scope announced to user

### Intent & Planning
- [ ] Git diff content read and analyzed
- [ ] Intent Summary produced with numbered behaviors
- [ ] Smoke Test Plan generated with test categories

### Build & Existing Tests
- [ ] Server builds cleanly (exit code 0)
- [ ] All existing tests pass (exit code 0)
- [ ] Frontend type-check passes (if applicable)
- [ ] Frontend build succeeds (if applicable)

### Smoke Test Execution
- [ ] Temp config written to `/tmp/forge_validate_change_server.conf`
- [ ] Temp directories created
- [ ] Test data seeded with `_valtest_` prefix
- [ ] Server started on port 18950
- [ ] Health check confirmed connectivity
- [ ] All smoke tests executed with curl
- [ ] Each test has recorded: status code, body, PASS/FAIL

### Cleanup (Non-Negotiable)
- [ ] Server process killed
- [ ] DB test data deleted (`_valtest_` rows)
- [ ] Temp files removed (`/tmp/forge_validate_*`)

### Report
- [ ] Structured report generated in exact format
- [ ] Every finding has evidence (status, body excerpt)
- [ ] Failures include file:line when identifiable
- [ ] OVERALL status correctly reflects all check statuses
