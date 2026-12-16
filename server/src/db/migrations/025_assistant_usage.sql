-- 025: one row per assistant request (F-32 AC-134, D-43).
--
-- Written by AssistantService on the event loop, from the same per-request record the
-- Claude spend ledger is charged from, for Claude and local requests alike (local cost 0).
-- No question text and no answer text is stored.
--
-- requests and rolled_up exist for the NF-15 roll-up: rows older than 400 days become one
-- row per day, provider, model, skill and outcome (user_id NULL, requests = how many,
-- duration_ms = their summed duration). A fresh row is one request.
CREATE TABLE IF NOT EXISTS assistant_usage (
    id            BIGSERIAL PRIMARY KEY,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
    provider      VARCHAR(16) NOT NULL CHECK (provider IN ('claude', 'local')),
    model         VARCHAR(100) NOT NULL DEFAULT '',
    skill         VARCHAR(64) NOT NULL DEFAULT '',
    input_tokens  BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cost_usd      NUMERIC(10, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
    duration_ms   BIGINT NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
    ok            BOOLEAN NOT NULL,
    requests      INTEGER NOT NULL DEFAULT 1 CHECK (requests >= 1),
    rolled_up     BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_assistant_usage_created
    ON assistant_usage (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assistant_usage_user
    ON assistant_usage (user_id, created_at DESC);
