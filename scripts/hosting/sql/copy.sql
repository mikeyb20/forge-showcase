-- Copy step of scripts/hosting/clean-import.sh. The cleaned old data sits in schema
-- "old"; "public" was just built from scratch by the current migrations. Copies
-- every table the new schema has, column by column, then checks every foreign key
-- and drops "old". One transaction: any failure leaves nothing half-copied.
-- Must run as a superuser (session_replication_role).
\set ON_ERROR_STOP on
\pset footer off
BEGIN;
CREATE TEMP TABLE copy_report (table_name text, old_rows bigint, copied bigint, note text) ON COMMIT DROP;

SET LOCAL session_replication_role = replica;  -- no FK checks or triggers while copying

DO $$
DECLARE
  -- Runtime state the new server rebuilds itself; in-progress uploads are dropped.
  skip text[] := ARRAY['schema_migrations', 'scheduled_jobs', 'chunked_uploads'];
  t record;
  cols text;
  dropped_cols text;
  old_n bigint;
  n bigint;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    -- Rows the fresh migrations seeded (defaults) are replaced by the old values.
    EXECUTE format('DELETE FROM public.%I', t.tablename);
    IF t.tablename = ANY (skip) THEN
      INSERT INTO copy_report VALUES (t.tablename, NULL, 0, 'runtime state, not copied');
      CONTINUE;
    END IF;
    IF to_regclass(format('old.%I', t.tablename)) IS NULL THEN
      INSERT INTO copy_report VALUES (t.tablename, NULL, 0, 'new table, nothing to copy');
      CONTINUE;
    END IF;
    SELECT string_agg(quote_ident(c.column_name), ', ' ORDER BY c.ordinal_position) INTO cols
    FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.table_name = t.tablename AND c.is_generated = 'NEVER'
      AND EXISTS (SELECT 1 FROM information_schema.columns o
                  WHERE o.table_schema = 'old' AND o.table_name = t.tablename
                    AND o.column_name = c.column_name);
    SELECT string_agg(o.column_name, ', ') INTO dropped_cols
    FROM information_schema.columns o
    WHERE o.table_schema = 'old' AND o.table_name = t.tablename
      AND NOT EXISTS (SELECT 1 FROM information_schema.columns c
                      WHERE c.table_schema = 'public' AND c.table_name = t.tablename
                        AND c.column_name = o.column_name);
    EXECUTE format('SELECT count(*) FROM old.%I', t.tablename) INTO old_n;
    EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM old.%I',
                   t.tablename, cols, cols, t.tablename);
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO copy_report VALUES (t.tablename, old_n, n,
      CASE WHEN dropped_cols IS NOT NULL THEN 'old-only columns left behind: ' || dropped_cols END);
  END LOOP;

  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'old'
           AND tablename NOT IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
    EXECUTE format('SELECT count(*) FROM old.%I', t.tablename) INTO old_n;
    INSERT INTO copy_report VALUES (t.tablename, old_n, 0, 'table no longer in the schema, left behind');
  END LOOP;
END $$;

SET LOCAL session_replication_role = origin;

-- Sequences continue after the copied ids.
DO $$
DECLARE s record; mx bigint;
BEGIN
  FOR s IN
    SELECT c.table_name, c.column_name, pg_get_serial_sequence(format('public.%I', c.table_name), c.column_name) AS seq
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND pg_get_serial_sequence(format('public.%I', c.table_name), c.column_name) IS NOT NULL
  LOOP
    EXECUTE format('SELECT max(%I) FROM public.%I', s.column_name, s.table_name) INTO mx;
    IF mx IS NULL THEN
      PERFORM setval(s.seq, 1, false);
    ELSE
      PERFORM setval(s.seq, mx, true);
    END IF;
  END LOOP;
END $$;

-- Every foreign key must hold, since the copy ran without checks.
DO $$
DECLARE fk record; bad bigint; total bigint := 0;
BEGIN
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass AS tbl, a.attname AS col,
           c.confrelid::regclass AS ref, ra.attname AS refcol
    FROM pg_constraint c
    JOIN pg_namespace ns ON ns.oid = c.connamespace AND ns.nspname = 'public'
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = c.confkey[1]
    WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1
  LOOP
    EXECUTE format('SELECT count(*) FROM %s t WHERE t.%I IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM %s r WHERE r.%I = t.%I)',
                   fk.tbl, fk.col, fk.ref, fk.refcol, fk.col) INTO bad;
    IF bad > 0 THEN
      RAISE WARNING 'broken reference %: % rows in %.% point at missing %', fk.conname, bad, fk.tbl, fk.col, fk.ref;
      total := total + bad;
    END IF;
  END LOOP;
  IF total > 0 THEN
    RAISE EXCEPTION '% broken references; nothing was copied', total;
  END IF;
END $$;

\echo
\echo '== Copied into the new database'
SELECT table_name, old_rows, copied,
       CASE WHEN note LIKE 'table no longer%' THEN 'left behind' WHEN old_rows IS NOT NULL AND old_rows <> copied THEN 'MISMATCH' ELSE 'ok' END AS status,
       coalesce(note, '') AS note
FROM copy_report ORDER BY table_name;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM copy_report WHERE old_rows IS NOT NULL AND old_rows <> copied
             AND note NOT LIKE 'table no longer%') THEN
    RAISE EXCEPTION 'row counts differ; nothing was copied';
  END IF;
END $$;

SET LOCAL client_min_messages = warning;
DROP SCHEMA old CASCADE;
COMMIT;
