-- Full-text search over personal notes (title + body_md), mirroring the
-- projects two-field weighted pattern from migration 001.
ALTER TABLE notes ADD COLUMN IF NOT EXISTS search_vector tsvector;

CREATE INDEX IF NOT EXISTS idx_notes_search ON notes USING GIN(search_vector);

CREATE OR REPLACE FUNCTION notes_search_update() RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector := to_tsvector('english',
        COALESCE(NEW.title, '') || ' ' ||
        COALESCE(NEW.body_md, ''));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS notes_search_trigger ON notes;
CREATE TRIGGER notes_search_trigger
    BEFORE INSERT OR UPDATE ON notes
    FOR EACH ROW EXECUTE FUNCTION notes_search_update();

-- Backfill existing rows by firing the BEFORE UPDATE trigger.
UPDATE notes SET title = title;
