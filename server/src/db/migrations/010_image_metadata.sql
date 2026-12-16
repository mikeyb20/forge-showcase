-- Image metadata: dimensions, thumbnail path, and hand-parsed EXIF capture data.
CREATE TABLE IF NOT EXISTS image_metadata (
    id            SERIAL PRIMARY KEY,
    file_id       INTEGER UNIQUE NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    width         INTEGER,
    height        INTEGER,
    thumb_path    VARCHAR(512),
    orientation   SMALLINT NOT NULL DEFAULT 1,
    taken_at      TIMESTAMP,                 -- EXIF DateTimeOriginal (no timezone in EXIF)
    camera_make   VARCHAR(128),
    camera_model  VARCHAR(128),
    extracted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_image_metadata_file ON image_metadata(file_id);

-- Migrate existing hack rows (media_metadata.codec='thumbnail') into the clean table.
INSERT INTO image_metadata (file_id, thumb_path)
SELECT file_id, cover_art_path FROM media_metadata WHERE codec = 'thumbnail'
ON CONFLICT (file_id) DO NOTHING;
DELETE FROM media_metadata WHERE codec = 'thumbnail';
