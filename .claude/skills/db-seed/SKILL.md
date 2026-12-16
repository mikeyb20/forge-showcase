---
name: db-seed
description: Reset or seed the local DEVELOPMENT Postgres database with representative Forge data. Never the live forge_live database on homebox. Use for seed, reset or fresh-database requests.
---

# Skill: Database Seed

A workflow skill for resetting the development database to a known state with representative test data. Supports full wipe+reseed or additive-only seeding. Always confirms before destructive operations. Never runs against non-dev databases.

**Trigger:** User says "seed database", "reset database", "db seed", "fresh database", "populate test data", or similar.

---

## Workflow

### Step 1: Confirm Action and Check Safety

1. Determine mode from user request:

   | Request Pattern | Mode |
   |----------------|------|
   | "reset database", "fresh database", "wipe and seed" | **Reset** — drop all data, re-apply migrations, seed |
   | "seed database", "add test data", "populate" | **Additive** — insert seed data without dropping |

2. Verify connection string targets dev database:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "SELECT current_database(), inet_server_addr();"
   ```
   If database is not `forge` on `localhost`, **STOP** and warn the user.

3. Show current row counts:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     SELECT 'users' as table_name, count(*) FROM users
     UNION ALL SELECT 'files', count(*) FROM files
     UNION ALL SELECT 'folders', count(*) FROM folders
     UNION ALL SELECT 'channels', count(*) FROM channels
     UNION ALL SELECT 'messages', count(*) FROM messages
     UNION ALL SELECT 'activity_log', count(*) FROM activity_log
     UNION ALL SELECT 'invite_codes', count(*) FROM invite_codes
     ORDER BY table_name;
   "
   ```

4. **Wait for user confirmation** before proceeding. For Reset mode, explicitly warn: "This will DELETE ALL DATA in the dev database."

### Step 2: Reset Schema (Reset mode only)

1. Drop and recreate the public schema:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     DROP SCHEMA public CASCADE;
     CREATE SCHEMA public;
     GRANT ALL ON SCHEMA public TO forge;
   "
   ```
2. Apply all migrations (re-creates all tables):
   ```bash
   for f in $(ls server/src/db/migrations/*.sql | sort); do
     PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -f "$f"
   done
   ```
3. Record migration versions:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       name VARCHAR(255) NOT NULL,
       applied_at TIMESTAMPTZ DEFAULT NOW()
     );
   "
   # Insert version records for each migration file
   ```

### Step 3: Generate Password Hashes

Generate Argon2id hashes for seed user passwords using libsodium:
```bash
HASH=$(python3 -c "
import ctypes, ctypes.util
lib = ctypes.util.find_library('sodium')
sodium = ctypes.CDLL(lib)
sodium.sodium_init()
password = b'SeedPassword123!'
buf = ctypes.create_string_buffer(128)
sodium.crypto_pwhash_str(buf, password, len(password), 3, 268435456)
print(buf.value.decode())
")
```

### Step 4: Seed Data in Dependency Order

Insert data in this exact order to satisfy foreign key constraints. All seed usernames use the `_seed_` prefix.

**Seed Inventory:**

| Order | Table | Count | Key Data |
|-------|-------|-------|----------|
| 1 | users (admin) | 1 | `_seed_admin` / admin role / password: `SeedPassword123!` |
| 2 | invite_codes | 3 | Created by admin, one used, one expired, one valid |
| 3 | users (members) | 2 | `_seed_user1`, `_seed_user2` / member role |
| 4 | folders | 5 | Nested structure: root > docs > drafts, root > media > photos |
| 5 | files | 5 | Mix of text, image, audio across folders |
| 6 | channels | 2 | `#_seed_general`, `#_seed_random` with memberships |
| 7 | messages | 10 | Spread across channels, includes edits |
| 8 | activity_log | 5 | Mix of login, upload, channel.created events |
| 9 | message_reads | 2 | Watermark entries for read tracking (one per user per channel, not per-message) |

**Tables not in seed inventory:** `file_shares`, `folder_shares`, `file_versions`, `media_metadata` are left empty by default — populate as needed for specific testing scenarios.

**Important:** Read the latest migration files (`server/src/db/migrations/*.sql`) to confirm the current schema before generating INSERT statements. Column names and constraints may have changed since this inventory was written.

```bash
PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge <<'SEED_SQL'
-- 1. Admin user
INSERT INTO users (username, email, password_hash, display_name, role)
VALUES ('_seed_admin', '_seed_admin@forge.dev', '$HASH', 'Seed Admin', 'admin')
ON CONFLICT (username) DO NOTHING;

-- 2. Invite codes (created by admin)
INSERT INTO invite_codes (code, created_by, max_uses, use_count)
SELECT code, u.id, max_uses, use_count
FROM (VALUES
  ('SEED-VALID-001', 5, 0),
  ('SEED-USED-001', 1, 1),
  ('SEED-EXPIRED-001', 1, 0)
) AS v(code, max_uses, use_count)
CROSS JOIN users u WHERE u.username = '_seed_admin'
ON CONFLICT DO NOTHING;

-- 3. Member users
INSERT INTO users (username, email, password_hash, display_name, role)
VALUES
  ('_seed_user1', '_seed_user1@forge.dev', '$HASH', 'Seed User One', 'member'),
  ('_seed_user2', '_seed_user2@forge.dev', '$HASH', 'Seed User Two', 'member')
ON CONFLICT (username) DO NOTHING;

-- Continue with folders, files, channels, messages, activity...
SEED_SQL
```

Adapt the exact SQL to match the current schema. Read the latest migration files to confirm column names and constraints before generating INSERT statements.

### Step 5: Verify Seed Data

1. Query row counts:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     SELECT 'users' as table_name, count(*) FROM users
     UNION ALL SELECT 'files', count(*) FROM files
     UNION ALL SELECT 'folders', count(*) FROM folders
     UNION ALL SELECT 'channels', count(*) FROM channels
     UNION ALL SELECT 'messages', count(*) FROM messages
     UNION ALL SELECT 'invite_codes', count(*) FROM invite_codes
     UNION ALL SELECT 'activity_log', count(*) FROM activity_log
     ORDER BY table_name;
   "
   ```
2. Test admin login (if server is running):
   ```bash
   curl -s -X POST http://127.0.0.1:8080/api/v1/auth/login \
     -H "Content-Type: application/json" \
     -d '{"username_or_email":"_seed_admin","password":"SeedPassword123!"}' | python3 -m json.tool
   ```
3. Verify foreign key integrity:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "
     SELECT 'orphan_files' as check_name, count(*) FROM files f
       LEFT JOIN users u ON f.uploaded_by = u.id WHERE u.id IS NULL
     UNION ALL SELECT 'orphan_messages', count(*) FROM messages m
       LEFT JOIN users u ON m.user_id = u.id WHERE u.id IS NULL;
   "
   ```

### Step 6: Generate Report

```
================================================================
              DATABASE SEED REPORT
================================================================
Mode: Reset / Additive
Database: forge @ localhost
----------------------------------------------------------------
 TABLE                BEFORE    AFTER     SEEDED
----------------------------------------------------------------
 users                0         3         3
 invite_codes         0         3         3
 folders              0         5         5
 files                0         5         5
 channels             0         2         2
 messages             0         10        10
 activity_log         0         5         5
 message_reads        0         2         2
----------------------------------------------------------------
 TOTAL                0         35        35
================================================================

CREDENTIALS:
  Admin:  _seed_admin / SeedPassword123!
  User 1: _seed_user1 / SeedPassword123!
  User 2: _seed_user2 / SeedPassword123!

  Valid invite code: SEED-VALID-001

INTEGRITY:
  Orphan files:    0
  Orphan messages: 0
================================================================
```

---

## Key Rules

- **NEVER run against a non-dev database.** Always verify connection targets `localhost` / `forge` database.
- **ALWAYS confirm before destructive operations.** Reset mode deletes all data — require explicit user approval.
- **ALWAYS use `_seed_` prefix** for all seeded usernames, emails, and identifiable data.
- **ALWAYS use Argon2id** (libsodium) for password hashes — never bcrypt.
- **ALWAYS seed in dependency order** to satisfy foreign key constraints.
- **ALWAYS use `ON CONFLICT DO NOTHING`** so seed SQL is re-runnable.
- **Read current migrations** before generating INSERT statements — column names may have changed.

---

## Scope Discipline (Non-Negotiable)

- **NEVER modify application source code.** This skill only touches the database.
- **NEVER modify migration files.** Use them as-is.
- **NEVER commit or push.** Only modify database state.
- **NEVER leave partial state.** If seeding fails partway, clean up `_seed_` rows.
- **NEVER seed production-like credentials.** All passwords are known dev-only values.
- **ALWAYS show current state before and after** to help the user understand what changed.

---

## Checklist

### Pre-Seed
- [ ] Connection verified against dev database (localhost/forge)
- [ ] Current row counts displayed
- [ ] Mode determined (Reset / Additive)
- [ ] User confirmed destructive operation (Reset mode)

### Schema (Reset mode)
- [ ] Schema dropped and recreated
- [ ] All migrations applied successfully
- [ ] schema_migrations table populated

### Seeding
- [ ] Password hashes generated with Argon2id
- [ ] Current migration SQL read for column accuracy
- [ ] Data inserted in dependency order
- [ ] All INSERTs use ON CONFLICT DO NOTHING

### Verification
- [ ] Row counts match expected inventory
- [ ] No orphaned foreign key references
- [ ] Admin login works (if server available)
- [ ] Report generated with before/after counts + credentials
