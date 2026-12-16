-- Which revision of the MP3 duration estimator produced duration_seconds.
-- 0 = the original first-frame bitrate guess, which ignored Xing/Info/VBRI
-- headers and read low-bitrate LAME/ffmpeg files at roughly half their length.
-- 1 = frame-count based estimate. Rows below the current revision are
-- recomputed once at server startup (MediaService::backfillMp3Durations).
ALTER TABLE media_metadata ADD COLUMN IF NOT EXISTS duration_rev SMALLINT NOT NULL DEFAULT 0;
