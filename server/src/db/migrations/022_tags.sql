-- Forge Hub (docs/spec/03-technical.md, "022_tags.sql", F-03, D-03): one tag
-- system for notes and projects. Tags belong to a user; names are trimmed and
-- compared without case, so tags that differ only by case become one (R-09).
-- project_tags(project_id, tag) is rebuilt on tag_id, with the copy verified
-- inside this migration. The runner sends the file as one query string, so
-- it applies all or nothing.

-- 001 made a polymorphic tags(id, name) + taggings pair that nothing used;
-- 018 dropped them when empty and kept them when not. If that old shape is
-- still here, keep its rows under a new name rather than lose or reuse them.
DO $$
BEGIN
    IF to_regclass('tags') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'tags'
          AND column_name = 'owner_id') THEN
        IF to_regclass('taggings') IS NOT NULL THEN
            ALTER TABLE taggings RENAME TO taggings_legacy_001;
        END IF;
        ALTER TABLE tags RENAME TO tags_legacy_001;
        -- Index and sequence names are per schema; free them for the new table.
        ALTER INDEX IF EXISTS tags_pkey RENAME TO tags_legacy_001_pkey;
        ALTER INDEX IF EXISTS tags_name_key RENAME TO tags_legacy_001_name_key;
        ALTER SEQUENCE IF EXISTS tags_id_seq RENAME TO tags_legacy_001_id_seq;
        RAISE NOTICE '022_tags: kept the old tags/taggings tables as *_legacy_001';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS tags (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(64) NOT NULL CHECK (length(btrim(name)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_owner_lower_name ON tags(owner_id, lower(name));

CREATE TABLE IF NOT EXISTS note_tags (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id);

DO $$
DECLARE
    expected BIGINT;
    copied BIGINT;
BEGIN
    -- Already rebuilt (re-run): nothing to copy.
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = current_schema() AND table_name = 'project_tags'
                     AND column_name = 'tag') THEN
        RETURN;
    END IF;

    -- One tag per (project owner, lower(trimmed tag)). First spelling seen
    -- wins: oldest project first, then the tag text in byte order.
    INSERT INTO tags (owner_id, name)
    SELECT DISTINCT ON (p.owner_id, lower(btrim(pt.tag))) p.owner_id, btrim(pt.tag)
    FROM project_tags pt
    JOIN projects p ON p.id = pt.project_id
    WHERE btrim(pt.tag) <> ''
    ORDER BY p.owner_id, lower(btrim(pt.tag)), p.created_at, p.id, pt.tag COLLATE "C"
    ON CONFLICT (owner_id, lower(name)) DO NOTHING;

    CREATE TABLE project_tags_new (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (project_id, tag_id)
    );
    INSERT INTO project_tags_new (project_id, tag_id)
    SELECT DISTINCT pt.project_id, t.id
    FROM project_tags pt
    JOIN projects p ON p.id = pt.project_id
    JOIN tags t ON t.owner_id = p.owner_id AND lower(t.name) = lower(btrim(pt.tag))
    WHERE btrim(pt.tag) <> '';

    SELECT count(*) INTO expected FROM (
        SELECT DISTINCT project_id, lower(btrim(tag)) FROM project_tags WHERE btrim(tag) <> ''
    ) x;
    SELECT count(*) INTO copied FROM project_tags_new;
    IF expected <> copied THEN
        RAISE EXCEPTION '022_tags: expected % project tags, copied %', expected, copied;
    END IF;

    DROP TABLE project_tags;
    ALTER TABLE project_tags_new RENAME TO project_tags;
    ALTER TABLE project_tags RENAME CONSTRAINT project_tags_new_pkey TO project_tags_pkey;
END $$;

CREATE INDEX IF NOT EXISTS idx_project_tags_tag ON project_tags(tag_id);
