-- server/src/db/migrations/002_chunked_uploads.sql
--
-- Forge — Chunked upload sessions table
-- Enables resumable multi-part file uploads

CREATE TABLE IF NOT EXISTS chunked_uploads (
    id VARCHAR(32) PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename VARCHAR(255) NOT NULL,
    mime_type VARCHAR(128),
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    total_size BIGINT NOT NULL,
    chunk_size INTEGER NOT NULL,
    total_chunks INTEGER NOT NULL,
    received_chunks INTEGER[] NOT NULL DEFAULT '{}',
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chunked_uploads_owner ON chunked_uploads(owner_id);
CREATE INDEX IF NOT EXISTS idx_chunked_uploads_expires ON chunked_uploads(expires_at) WHERE status = 'active';

-- Record migration
INSERT INTO schema_migrations (version, name) VALUES (2, '002_chunked_uploads') ON CONFLICT (version) DO NOTHING;
