-- Soft-delete (archive) chat channels instead of hard-deleting them.
-- A non-null archived_at marks the channel as gone; every read query filters
-- those rows out. See PLAN-channel-archive.md for the full design.
ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
