-- 004: Runtime configuration key-value store
CREATE TABLE IF NOT EXISTS runtime_config (
    key VARCHAR(128) PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by INTEGER REFERENCES users(id)
);

INSERT INTO schema_migrations (version, name)
VALUES (4, '004_runtime_config')
ON CONFLICT (version) DO NOTHING;
