-- 028: refresh-token lookups by index, and reuse detection by session family.
--
-- refresh_token_hash: every refresh and logout looks a session up by this column, which had
--   no index (001). A unique index makes the lookup an index probe and rules out two rows with
--   the same hash (SHA-256 of 64 random bytes, so no real collisions exist).
-- family_id: one id per login. Each refresh rotates to a new row in the same family.
-- rotated_at: set when a row's token is swapped for a new one. The row is kept until its own
--   expires_at, so a rotated-out token that comes back can be recognised. Outside a short
--   grace window (two tabs refreshing at once) that means the token was copied, and the whole
--   family is revoked (RFC 9700, refresh token protection).
-- Expired rows are deleted daily by the "session_cleanup" scheduler job.
-- Forward-only, additive: existing rows each become their own family.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS family_id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_refresh_hash ON sessions(refresh_token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_family ON sessions(family_id);
