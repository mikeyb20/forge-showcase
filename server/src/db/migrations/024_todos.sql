-- 024: per-user to-do lists (F-27 AC-116, D-42).
--
-- Every user except the automation owner keeps their to-dos here. The
-- automation owner's list is state/todos.json in the automation repo, changed
-- only through scripts/todos.py (D-41), so that user has no rows here.
--
-- Same lifecycle as todos.py: done on a reusable item (once = false) records
-- done_at + done_count and puts it back to open; a once item closes as done.
-- Forward-only, new table only: safe on the live database.
CREATE TABLE IF NOT EXISTS todos (
    id          SERIAL PRIMARY KEY,
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text        TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
    status      VARCHAR(16) NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'done', 'dropped')),
    once        BOOLEAN NOT NULL DEFAULT FALSE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    done_at     TIMESTAMPTZ,
    done_count  INTEGER NOT NULL DEFAULT 0 CHECK (done_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_todos_owner_status
    ON todos (owner_id, status, created_at DESC, id DESC);
