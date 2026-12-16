-- 003_dashboard_enhancements.sql
-- Add cached_content, UNIQUE constraint, and indexes for dashboard widgets

-- Add cached_content column to rss_feeds
ALTER TABLE rss_feeds ADD COLUMN IF NOT EXISTS cached_content JSONB DEFAULT '[]';

-- Add UNIQUE constraint (idempotent: check first)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rss_feeds_user_id_url_key') THEN
    ALTER TABLE rss_feeds ADD CONSTRAINT rss_feeds_user_id_url_key UNIQUE (user_id, url);
  END IF;
END $$;

-- Indexes
CREATE INDEX IF NOT EXISTS idx_rss_feeds_user ON rss_feeds(user_id);
CREATE INDEX IF NOT EXISTS idx_calendar_events_time ON calendar_events(start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_calendar_events_creator ON calendar_events(created_by);

-- Record migration
INSERT INTO schema_migrations (version, name) VALUES (3, '003_dashboard_enhancements') ON CONFLICT (version) DO NOTHING;
