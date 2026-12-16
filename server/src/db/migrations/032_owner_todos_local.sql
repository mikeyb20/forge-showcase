-- 032: the automation owner's to-dos live in Forge too (fix list 41, Michael's option 3).
--
-- Until now the owner's list was only state/todos.json in the automation repo, and every
-- change was a git fetch + todos.py + commit + push (~2.5 s), so fast ticks queued up and
-- flashed back. Now the owner's items are rows in `todos` like everyone else's: a change
-- is one SQL statement, works while GitHub is down, and records a row in todo_sync_ops in
-- the same statement. TodoSyncService sends those as one `todos.py apply` batch (one
-- commit) and reads state/todos.json back, so the Personal Automation chat and the 8:15 PM
-- rollover still reach Forge. The rows are filled by the first sync after this migration
-- (the database can't read the repo), with todos.py's ids kept in repo_id.
--
-- Additive only (new column, new tables): safe on the live database. Back up first anyway.

-- todos.py's id ("t12") of an owner row; NULL for everyone else's rows and for an owner
-- row added in Forge that hasn't been sent yet.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS repo_id VARCHAR(32);
CREATE UNIQUE INDEX IF NOT EXISTS idx_todos_owner_repo_id
    ON todos (owner_id, repo_id) WHERE repo_id IS NOT NULL;

-- Changes made in Forge and not yet in the repo, oldest first. op_key is sent as todos.py
-- apply's op_id, so a batch sent twice (a push that may have landed) never counts twice.
CREATE TABLE IF NOT EXISTS todo_sync_ops (
    id          BIGSERIAL PRIMARY KEY,
    op_key      VARCHAR(40) NOT NULL UNIQUE
                DEFAULT md5(random()::text || clock_timestamp()::text),
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    todo_id     INTEGER NOT NULL REFERENCES todos(id) ON DELETE CASCADE,
    verb        VARCHAR(16) NOT NULL
                CHECK (verb IN ('add', 'done', 'drop', 'restore', 'undone', 'schedule', 'unschedule')),
    args        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_todo_sync_ops_owner ON todo_sync_ops (owner_id, id);
CREATE INDEX IF NOT EXISTS idx_todo_sync_ops_todo ON todo_sync_ops (todo_id);

-- One row per owner: when the repo's list was first read in, the last good sync, the
-- last failure (plain words, shown under the list) and the repo's artifact_url.
CREATE TABLE IF NOT EXISTS todo_sync_state (
    owner_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    imported_at   TIMESTAMPTZ,
    synced_at     TIMESTAMPTZ,
    last_error    TEXT,
    error_at      TIMESTAMPTZ,
    artifact_url  TEXT
);
