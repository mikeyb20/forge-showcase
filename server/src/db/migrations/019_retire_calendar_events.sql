-- Retire the dashboard widget's calendar_events table (001). The calendar now
-- lives only in `events` (012): owner-only, local wall-clock + IANA timezone.
-- Every calendar_events row is copied into events, then the old table is
-- dropped. Sharing (is_shared) and color have no home in events and are
-- dropped with the table.
--
-- Mapping, per row (same shape EventService::createEvent writes):
--   owner_id    = created_by
--   title       = title (an empty title becomes 'Untitled'; the API needs 1+ chars)
--   description = description, NULL -> ''
--   timezone    = 'UTC'; start_local = start_time at UTC, to the second
--   end_local   = end_time at UTC, to the second; NULL or before start -> start
--                 (events requires end_local >= start_local)
--   all_day     = false, rrule = NULL
--   start_utc   = start_local AT TIME ZONE timezone (the derived column)
--
-- Data safety: the table is locked before it is counted so no row can slip in
-- between the copy and the drop. The table is dropped only if the number of
-- rows inserted equals the source count; otherwise RAISE EXCEPTION rolls the
-- whole migration back (no copies, table untouched) and the server refuses to
-- start until someone looks. No CASCADE: an unexpected dependent object makes
-- the migration fail loudly instead of silently dropping it. If
-- calendar_events does not exist (fresh install, or already retired), this is
-- a no-op.
DO $$
DECLARE
    source_count BIGINT;
    copied_count BIGINT;
BEGIN
    IF to_regclass('calendar_events') IS NULL THEN
        RETURN;
    END IF;

    LOCK TABLE calendar_events IN ACCESS EXCLUSIVE MODE;
    SELECT count(*) INTO source_count FROM calendar_events;

    INSERT INTO events (owner_id, title, description, start_local, end_local,
                        timezone, all_day, rrule, start_utc)
    SELECT c.created_by,
           COALESCE(NULLIF(c.title, ''), 'Untitled'),
           COALESCE(c.description, ''),
           t.start_local,
           GREATEST(COALESCE(date_trunc('second', c.end_time AT TIME ZONE 'UTC'), t.start_local),
                    t.start_local),
           'UTC',
           FALSE,
           NULL,
           t.start_local AT TIME ZONE 'UTC'
    FROM calendar_events c
    CROSS JOIN LATERAL (
        SELECT date_trunc('second', c.start_time AT TIME ZONE 'UTC') AS start_local
    ) t
    ORDER BY c.id;
    GET DIAGNOSTICS copied_count = ROW_COUNT;

    IF copied_count <> source_count THEN
        RAISE EXCEPTION 'calendar_events retirement aborted: copied % of % row(s); nothing was changed',
            copied_count, source_count;
    END IF;

    DROP TABLE calendar_events;
    RAISE NOTICE 'Moved % calendar_events row(s) into events and dropped calendar_events',
        copied_count;
END $$;
