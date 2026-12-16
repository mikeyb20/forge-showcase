-- 005: Add is_public to chat_channels for public channel discovery
ALTER TABLE chat_channels ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE;
