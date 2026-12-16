-- Forge Hub (docs/spec/03-technical.md, "020_note_kinds.sql"): every kept item
-- is a row in notes with a kind and a state (D-02). Imported automation output
-- carries its source file and blob SHA so the import is idempotent (D-21).
-- Additive only: existing rows become kind 'note', state 'filed' (AC-01).
ALTER TABLE notes ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'note';
ALTER TABLE notes ADD COLUMN IF NOT EXISTS state VARCHAR(16) NOT NULL DEFAULT 'filed';
ALTER TABLE notes ADD COLUMN IF NOT EXISTS url TEXT;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS source VARCHAR(64);
ALTER TABLE notes ADD COLUMN IF NOT EXISTS project_id INTEGER
    REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE notes ADD COLUMN IF NOT EXISTS external_key VARCHAR(255);
ALTER TABLE notes ADD COLUMN IF NOT EXISTS external_rev VARCHAR(64);

ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_kind_check;
ALTER TABLE notes ADD CONSTRAINT notes_kind_check
    CHECK (kind IN ('note', 'idea', 'bookmark', 'howto', 'config', 'report'));
ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_state_check;
ALTER TABLE notes ADD CONSTRAINT notes_state_check
    CHECK (state IN ('inbox', 'filed', 'archived'));
ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_url_length_check;
ALTER TABLE notes ADD CONSTRAINT notes_url_length_check
    CHECK (url IS NULL OR length(url) <= 2048);

CREATE INDEX IF NOT EXISTS idx_notes_owner_state_created
    ON notes(owner_id, state, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notes_owner_kind_created
    ON notes(owner_id, kind, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_notes_project ON notes(project_id);
-- One row per imported file per owner; the importer upserts on this.
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_owner_external_key
    ON notes(owner_id, external_key) WHERE external_key IS NOT NULL;
