-- 034: per-user UI preferences (fix list 59, layout lane L3).
--
-- One JSON value per user and key, so a user's layout choices follow them to every browser.
-- The first key is 'nav_menu': the left menu's folders and the order of the pages in them
-- ({"folders": [{"id", "name", "items": [path, ...]}]}). The server only accepts keys it
-- knows (UiPrefsService) and checks each value's shape before it is saved here.
--
-- Additive only (one new table): safe on the live database.

CREATE TABLE IF NOT EXISTS user_ui_prefs (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key         TEXT NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
    value       JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);
