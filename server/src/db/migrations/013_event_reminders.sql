-- Per-event reminders. offset_minutes = how long BEFORE the (next) occurrence start to fire.
-- Multiple reminders per event (e.g. 10 and 1440). Deleted with the event (FK cascade).
-- Scheduling itself lives in scheduled_jobs (chunk 67); the handler is defensive so a deleted
-- event/reminder simply no-ops when its pending tick fires.
CREATE TABLE IF NOT EXISTS event_reminders (
    id             SERIAL PRIMARY KEY,
    event_id       INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    offset_minutes INTEGER NOT NULL CHECK (offset_minutes >= 0 AND offset_minutes <= 40320), -- <= 28 days
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (event_id, offset_minutes)
);
CREATE INDEX IF NOT EXISTS idx_event_reminders_event ON event_reminders(event_id);
