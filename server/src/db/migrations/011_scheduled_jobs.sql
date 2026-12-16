-- Generic deferred-job queue. System-level (no owner_id); per-job recipients live
-- in `payload`. Powers calendar reminders (chunk 69), task due-dates, cleanup jobs.
CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id           BIGSERIAL PRIMARY KEY,
    job_type     VARCHAR(64) NOT NULL,
    payload      JSONB NOT NULL DEFAULT '{}',
    run_at       TIMESTAMPTZ NOT NULL,
    status       VARCHAR(16) NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','running','done','failed','canceled')),
    attempts     INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    dedupe_key   VARCHAR(255),
    last_error   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Drives the claim query: WHERE status='pending' AND run_at <= NOW() ORDER BY run_at.
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
    ON scheduled_jobs(run_at) WHERE status = 'pending';

-- Idempotent scheduling: at most one *pending* job per dedupe_key. Lets chunk 69
-- re-schedule a reminder without duplicating it. Matches the ON CONFLICT predicate.
CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_jobs_dedupe
    ON scheduled_jobs(dedupe_key) WHERE status = 'pending' AND dedupe_key IS NOT NULL;
