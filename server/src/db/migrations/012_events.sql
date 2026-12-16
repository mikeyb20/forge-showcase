-- Calendar events vertical (distinct from the dashboard `calendar_events` widget table).
-- Owner-scoped & private. Recurrence is stored as an RRULE string and expanded on read.
-- Canonical time-of-record is the local wall-clock (start_local/end_local) + IANA timezone;
-- start_utc is a DERIVED column (computed at write via AT TIME ZONE) used for ordering/keyset.
CREATE TABLE IF NOT EXISTS events (
    id           SERIAL PRIMARY KEY,
    owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        VARCHAR(255) NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    start_local  TIMESTAMP NOT NULL,                 -- wall-clock in `timezone`, no offset
    end_local    TIMESTAMP NOT NULL,                 -- wall-clock; CHECK end >= start
    timezone     TEXT NOT NULL DEFAULT 'UTC',        -- IANA name (validated against pg_timezone_names)
    all_day      BOOLEAN NOT NULL DEFAULT FALSE,
    rrule        TEXT,                               -- NULL => single (non-recurring) event
    start_utc    TIMESTAMPTZ NOT NULL,               -- = start_local AT TIME ZONE timezone
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT events_end_after_start CHECK (end_local >= start_local)
);

-- Drives owner-scoped chronological list + keyset cursor (start_utc, id), and the
-- instances-window prefilter (owner_id, start_utc < to).
CREATE INDEX IF NOT EXISTS idx_events_owner_start ON events(owner_id, start_utc, id);
