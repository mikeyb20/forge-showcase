-- Device push tokens. One user may have many tokens (multiple devices /
-- reinstalls). UNIQUE(user_id, token) lets us upsert on re-register.
-- Tokens are deleted via ON DELETE CASCADE when the user is removed,
-- and individually pruned when Expo reports DeviceNotRegistered.
CREATE TABLE IF NOT EXISTS device_tokens (
    id          SERIAL PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token       VARCHAR(255) NOT NULL,
    provider    VARCHAR(8) NOT NULL CHECK (provider IN ('expo','fcm','apns')),
    platform    VARCHAR(8) NOT NULL CHECK (platform IN ('android','ios')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, token)
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user
    ON device_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user_provider
    ON device_tokens(user_id, provider);
