-- Drop tables from 001_initial_schema that no code has ever read or written:
-- system_config (superseded by runtime_config in 004), tags/taggings
-- (project tags live in project_tags) and idempotency_keys (never wired up).
--
-- Data safety: a table is dropped only if it is empty. A table that holds
-- rows is kept and reported with a NOTICE, so nothing is ever lost. Each
-- table is locked before it is counted so no row can slip in between the
-- count and the drop. No CASCADE: an unexpected dependent object makes the
-- migration fail loudly instead of silently dropping it.
--
-- taggings is checked before tags because taggings.tag_id references tags.
DO $$
DECLARE
    t TEXT;
    n BIGINT;
BEGIN
    FOREACH t IN ARRAY ARRAY['taggings', 'tags', 'system_config', 'idempotency_keys'] LOOP
        IF to_regclass(quote_ident(t)) IS NULL THEN
            CONTINUE;
        END IF;
        EXECUTE format('LOCK TABLE %I IN ACCESS EXCLUSIVE MODE', t);
        EXECUTE format('SELECT count(*) FROM %I', t) INTO n;
        IF n = 0 THEN
            EXECUTE format('DROP TABLE %I', t);
        ELSE
            RAISE NOTICE 'Keeping table %: it has % row(s)', t, n;
        END IF;
    END LOOP;
END $$;
