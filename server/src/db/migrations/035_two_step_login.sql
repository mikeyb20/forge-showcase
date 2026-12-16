-- 035: two-step login (public-Forge plan, lane L3 PR2).
--
-- users.totp_secret_enc  the authenticator-app secret, encrypted with a key derived from
--                        jwt_secret (crypto_secretbox; base64 of nonce || ciphertext).
--                        Set by setup; two-step is ON only once totp_enabled_at is set.
-- users.totp_enabled_at  when the user confirmed a first code. NULL = off (or setup pending).
-- users.totp_last_step   last 30-second step accepted, so a code can't be used twice.
-- user_recovery_codes    one-time codes shown once at enable; only SHA-256 hashes kept.
--
-- Additive only (new nullable columns + one table): safe on the live database.

ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_recovery_codes (
    id          SERIAL PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash   TEXT NOT NULL,
    used_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON user_recovery_codes(user_id);
