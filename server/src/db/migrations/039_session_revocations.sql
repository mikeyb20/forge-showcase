-- 039: sign-outs survive a restart (audit S-10, fix round 4; E5).
--
-- "Sign out everywhere" (and a new password) refuses access tokens issued before it, and
-- signing out of one login refuses that login's access tokens (they carry its refresh
-- family id). Until now both lived only in memory, so a restart let the old tokens work
-- again for the rest of their life. The server loads the unexpired rows at start and
-- deletes rows past expires_at (the longest life of a token they can still refuse).
--   kind 'user':   subject = user id, '0' = every user; revoked_at_ms = sign-out time
--   kind 'family': subject = sessions.family_id of the login that signed out
-- Login lockouts stay in memory (decision D-120).

CREATE TABLE IF NOT EXISTS session_revocations (
    kind TEXT NOT NULL CHECK (kind IN ('user', 'family')),
    subject TEXT NOT NULL,
    revoked_at_ms BIGINT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (kind, subject)
);

CREATE INDEX IF NOT EXISTS idx_session_revocations_expires ON session_revocations (expires_at);
