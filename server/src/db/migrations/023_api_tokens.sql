-- 023: API tokens with scopes (Forge Hub F-08, D-04, D-17, D-20).
--
-- A token belongs to one user. Only the SHA-256 hex of the secret is stored
-- (AC-31); the secret itself is shown once, on create, and never kept.
-- token_prefix ("forge_pat_" plus the first characters of the random part) is
-- what the list and the logs show. last_used_at is written at most once a
-- minute per token. Revoking sets revoked_at; the row stays so the list can
-- show it and the name stays taken.
--
-- Scopes are a subset of the Phase 1 list (03-technical.md, Interfaces).
-- Forward-only, new table only: safe on the live database.
CREATE TABLE IF NOT EXISTS api_tokens (
    id            SERIAL PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          VARCHAR(64) NOT NULL CHECK (char_length(btrim(name)) >= 1),
    token_hash    CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    token_prefix  VARCHAR(16) NOT NULL,
    scopes        TEXT[] NOT NULL
                  CHECK (cardinality(scopes) >= 1
                         AND scopes <@ ARRAY['notes:read', 'inbox:write']::TEXT[]),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at  TIMESTAMPTZ,
    revoked_at    TIMESTAMPTZ,
    CONSTRAINT api_tokens_user_name_key UNIQUE (user_id, name)
);

-- The token list: own tokens, newest first, keyset on id.
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens (user_id, id DESC);
