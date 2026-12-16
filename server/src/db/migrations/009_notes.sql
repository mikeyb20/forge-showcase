-- Personal markdown notes. Private to the owner; deleted with the user.
CREATE TABLE IF NOT EXISTS notes (
    id          SERIAL PRIMARY KEY,
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       VARCHAR(255) NOT NULL,
    body_md     TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Covers the owner-scoped keyset list: WHERE owner_id = $1 ORDER BY created_at DESC, id DESC.
CREATE INDEX IF NOT EXISTS idx_notes_owner_created
    ON notes(owner_id, created_at DESC, id DESC);
