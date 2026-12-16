-- Showcase fields: lets the public site group projects into areas, show a
-- lifecycle status, and order them by hand.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS area VARCHAR(64);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS status VARCHAR(16);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_status_check;
ALTER TABLE projects ADD CONSTRAINT projects_status_check
    CHECK (status IS NULL OR status IN ('active', 'shipped', 'paused', 'retired'));
CREATE INDEX IF NOT EXISTS idx_projects_owner_public_order
    ON projects(owner_id, sort_order, id) WHERE is_public = true;
