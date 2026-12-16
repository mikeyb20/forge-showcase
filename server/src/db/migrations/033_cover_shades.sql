-- 033: saved cover shades (fix list 54, layout lane L2).
--
-- Anything without a real image (a project, album, playlist or folder) gets a placeholder
-- cover: the hat art, the item's initials and one of 12 brand shades (packages/forge-sdk
-- src/design/covers.ts holds the colours). The shade is picked once, the least-used one for
-- that owner and type, and saved here so it never changes on its own; the user can repick it.
--
-- item_key is the SDK's coverKey: the item's id for projects, playlists and folders, and a
-- hash of artist + album for albums (albums have no table of their own). Rows are not tied
-- to the items by foreign key for that reason; a row left by a deleted item only nudges
-- which shade is least used.
--
-- Additive only (one new table): safe on the live database.

CREATE TABLE IF NOT EXISTS cover_shades (
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_type   TEXT NOT NULL CHECK (item_type IN ('project', 'album', 'playlist', 'folder')),
    item_key    TEXT NOT NULL CHECK (item_key ~ '^[A-Za-z0-9_.:-]{1,64}$'),
    shade       SMALLINT NOT NULL CHECK (shade BETWEEN 0 AND 11),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, item_type, item_key)
);
