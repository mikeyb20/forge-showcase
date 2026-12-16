---
name: db-migrate
description: Create, apply and verify a Forge Postgres migration in server/src/db/migrations/ (next NNN number, idempotent SQL, schema_migrations check). Use when a change needs a schema change or the user asks for a migration.
---

# Skill: Database Migration

A workflow skill for creating, applying, and verifying database migrations. Scaffolds new migration files with correct versioning and idempotent SQL, applies pending migrations, and verifies schema state. Encodes hard-won lessons about migration safety.

**Trigger:** User says "create migration", "new migration", "db migrate", "run migrations", "migration status", or similar.

---

## Workflow

### Step 1: Determine Action

Classify the user's request:

| Request Pattern | Action |
|----------------|--------|
| "create migration", "new migration for X" | **Scaffold** a new migration file |
| "run migrations", "apply migrations" | **Apply** pending migrations |
| "migration status", "what migrations exist" | **Status** check only |

If ambiguous, ask the user which action they want.

### Step 2: Scan Current State

1. List existing migration files:
   ```bash
   ls -1 server/src/db/migrations/*.sql
   ```
2. Extract the highest version number from filenames (pattern: `NNN_description.sql`).
3. Query applied migrations via psql:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c \
     "SELECT version, name, applied_at FROM schema_migrations ORDER BY version;"
   ```
4. Identify: highest file version, highest applied version, any pending (file exists but not in `schema_migrations`).
5. Announce current state: "**N migrations on disk, M applied.** Pending: [list or none]."

### Step 3: Scaffold New Migration (if action = Scaffold)

1. Compute next version: `highest_file_version + 1`, zero-padded to 3 digits.
2. Derive filename from user's description: `NNN_snake_case_description.sql` (e.g., `003_add_notifications_table.sql`).
3. Generate idempotent SQL using the **Idempotency Decision Table** below.
4. Write the file to `server/src/db/migrations/NNN_description.sql`.
5. Present the generated SQL to the user for review before proceeding.

**Idempotency Decision Table:**

| DDL Operation | Idempotent Pattern |
|--------------|-------------------|
| CREATE TABLE | `CREATE TABLE IF NOT EXISTS name (...)` |
| CREATE INDEX | `CREATE INDEX IF NOT EXISTS name ON ...` |
| ALTER TABLE ADD COLUMN | Wrap in DO block: `DO $$ BEGIN ALTER TABLE ... ADD COLUMN ...; EXCEPTION WHEN duplicate_column THEN NULL; END $$;` |
| CREATE TRIGGER | `DROP TRIGGER IF EXISTS name ON table; CREATE TRIGGER ...` |
| CREATE TYPE / ENUM | `DO $$ BEGIN CREATE TYPE ...; EXCEPTION WHEN duplicate_object THEN NULL; END $$;` |
| INSERT seed data | `INSERT INTO ... ON CONFLICT DO NOTHING` |
| DROP TABLE/INDEX | `DROP TABLE IF EXISTS ...` / `DROP INDEX IF EXISTS ...` |

### Step 4: Validate Migration SQL

Before applying, check the migration file for:

1. **Idempotency:** Every DDL statement uses an idempotent pattern from the table above.
2. **No destructive operations without confirmation:** `DROP TABLE`, `DROP COLUMN`, `TRUNCATE` require explicit user approval.
3. **Transaction safety:** Migrations run as a single `executeRaw()` call — ensure statements work within an implicit transaction.
4. **Naming conventions:** Tables are `snake_case`, indexes are `idx_table_column`, triggers are `trg_table_action`.
5. **Foreign keys:** Reference existing tables. Check that referenced tables exist in prior migrations.

Report any violations and ask the user to confirm or fix.

### Step 5: Apply Migrations

1. **Option A — Via server startup:** Build and run the server, which calls `Migrations::runPending()` automatically:
   ```bash
   cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc)
   ```
2. **Option B — Via psql directly:** For applying without a full server start:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -f server/src/db/migrations/NNN_description.sql
   # Then record in schema_migrations:
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c \
     "INSERT INTO schema_migrations (version, name) VALUES (NNN, 'NNN_description.sql') ON CONFLICT DO NOTHING;"
   ```
3. Default to Option A (build + server startup) unless user requests direct psql application.

### Step 6: Verify

1. Query `schema_migrations` to confirm the new version appears:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c \
     "SELECT version, name, applied_at FROM schema_migrations ORDER BY version;"
   ```
2. Verify the new tables/columns exist:
   ```bash
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "\dt"
   # For specific table details:
   PGPASSWORD=forge_dev_password psql -h localhost -U forge -d forge -c "\d table_name"
   ```
3. Build the server and run tests:
   ```bash
   cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc) && ./forge-tests
   ```
4. If any verification fails, report the failure and do NOT mark as complete.

### Step 7: Generate Report

```
================================================================
              MIGRATION REPORT
================================================================
Action: Scaffold / Apply / Status
Migration: NNN_description.sql
Version: NNN
----------------------------------------------------------------
 CHECK                     STATUS
----------------------------------------------------------------
 Idempotency               PASS/FAIL [details]
 Applied to DB             PASS/FAIL/SKIP
 schema_migrations entry   PASS/FAIL/SKIP
 Tables/columns exist      PASS/FAIL/SKIP
 Server build              PASS/FAIL
 Tests pass                PASS/FAIL
----------------------------------------------------------------
 OVERALL: PASS/FAIL
================================================================
```

---

## Key Rules

- **NEVER modify an existing migration file.** Migrations are immutable once created. To change schema, create a new migration.
- **ALWAYS zero-pad version numbers to 3 digits** (001, 002, ..., 010, ..., 100).
- **ALWAYS enforce idempotency patterns.** Every migration must be safe to run multiple times.
- **ALWAYS verify after applying.** Query `schema_migrations` and check table existence.
- **NEVER apply migrations against a non-dev database.** Verify the connection string points to `localhost` / `forge` database.
- **Migration filenames use snake_case** with the pattern `NNN_descriptive_name.sql`.

---

## Scope Discipline (Non-Negotiable)

- **NEVER modify existing migration files.** Only create new ones.
- **NEVER modify application source code** unless the user explicitly asks for it as part of the migration task.
- **NEVER drop tables or columns without explicit user confirmation.**
- **ALWAYS present generated SQL for review** before writing to disk.
- **ALWAYS run tests after applying migrations** to catch regressions.

---

## Checklist

### Pre-Migration
- [ ] Current migration state scanned (files + schema_migrations)
- [ ] Action determined (scaffold / apply / status)
- [ ] User confirmed destructive operations (if any)

### Scaffold (if applicable)
- [ ] Next version number computed correctly
- [ ] Filename follows `NNN_snake_case.sql` pattern
- [ ] All DDL uses idempotent patterns
- [ ] SQL presented to user for review

### Apply (if applicable)
- [ ] Migration applied successfully
- [ ] `schema_migrations` entry confirmed
- [ ] New tables/columns verified via psql

### Verification
- [ ] Server builds cleanly
- [ ] All tests pass
- [ ] Report generated with all checks
