-- Clean step of scripts/hosting/clean-import.sh. Runs inside the import DB on the
-- restored old data (public schema, already migrated to the current schema).
-- psql variables:
--   drop_users   comma-separated usernames to remove with all their data
--   old_storage  storage_path on the old box (paths are rewritten from this prefix)
--   new_storage  storage_path on this box
--   finish       COMMIT (real run) or ROLLBACK (practice run)
\set ON_ERROR_STOP on
\pset footer off
BEGIN;

SELECT set_config('import.drop_users', :'drop_users', true),
       set_config('import.old_storage', rtrim(:'old_storage', '/'), true),
       set_config('import.new_storage', rtrim(:'new_storage', '/'), true) \gset

CREATE TEMP TABLE import_report (step text, detail text, n bigint) ON COMMIT DROP;

\echo
\echo '== Users in the old database'
SELECT u.id, u.username, u.role, u.created_at::date AS created,
       (SELECT count(*) FROM files f WHERE f.owner_id = u.id) AS files,
       (SELECT count(*) FROM notes n WHERE n.owner_id = u.id) AS notes,
       (SELECT count(*) FROM messages m WHERE m.sender_id = u.id) AS messages,
       CASE WHEN u.username = ANY (string_to_array(current_setting('import.drop_users'), ','))
            THEN 'DROP' ELSE 'keep' END AS action
FROM users u ORDER BY u.id;

-- ---------------------------------------------------------------------------
-- 1. Demo and test accounts, with everything they own.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE drop_user_ids ON COMMIT DROP AS
SELECT id, username FROM users
WHERE username = ANY (string_to_array(current_setting('import.drop_users'), ','));

DO $$
DECLARE
  wanted text[] := string_to_array(current_setting('import.drop_users'), ',');
  missing text[];
  fk record;
  n bigint;
BEGIN
  SELECT array_agg(w) INTO missing FROM unnest(wanted) w
  WHERE w <> '' AND NOT EXISTS (SELECT 1 FROM users WHERE username = w);
  IF missing IS NOT NULL THEN
    RAISE NOTICE 'not in the old database (nothing to drop): %', array_to_string(missing, ', ');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id NOT IN (SELECT id FROM drop_user_ids)) THEN
    RAISE EXCEPTION 'every user would be dropped; check the drop list';
  END IF;

  -- References to users that do not cascade: clear them (nullable) or remove the
  -- row (NOT NULL, e.g. an invite created by a demo user).
  FOR fk IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col, a.attnotnull AS notnull
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass
      AND array_length(c.conkey, 1) = 1 AND c.confdeltype NOT IN ('c', 'n')
  LOOP
    IF fk.notnull THEN
      EXECUTE format('DELETE FROM %s WHERE %I IN (SELECT id FROM drop_user_ids)', fk.tbl, fk.col);
    ELSE
      EXECUTE format('UPDATE %s SET %I = NULL WHERE %I IN (SELECT id FROM drop_user_ids)',
                     fk.tbl, fk.col, fk.col);
    END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      INSERT INTO import_report VALUES ('drop users',
        format('%s.%s %s', fk.tbl, fk.col, CASE WHEN fk.notnull THEN 'rows deleted' ELSE 'cleared' END), n);
    END IF;
  END LOOP;

  DELETE FROM users WHERE id IN (SELECT id FROM drop_user_ids);
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO import_report VALUES ('drop users', 'users removed (their files, notes, chat, events cascade)', n);
END $$;

-- ---------------------------------------------------------------------------
-- 2. Files uploaded more than once: same owner + same SHA-256. Keep the oldest.
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE dup_files ON COMMIT DROP AS
SELECT f.id AS dup_id, k.keep_id, f.owner_id, f.size_bytes
FROM files f
JOIN (SELECT owner_id, content_hash, min(id) AS keep_id
      FROM files WHERE coalesce(content_hash, '') <> ''
      GROUP BY owner_id, content_hash HAVING count(*) > 1) k
  USING (owner_id, content_hash)
WHERE f.id <> k.keep_id;

\echo
\echo '== Duplicate files (the copy marked keep stays; the others are merged into it)'
SELECT u.username AS owner, f.id, f.filename, coalesce(fo.name, '(root)') AS folder,
       pg_size_pretty(f.size_bytes) AS size, f.created_at::date AS uploaded,
       CASE WHEN d.dup_id IS NULL THEN 'keep' ELSE 'merge into ' || d.keep_id END AS action
FROM files f
JOIN users u ON u.id = f.owner_id
LEFT JOIN folders fo ON fo.id = f.folder_id
LEFT JOIN dup_files d ON d.dup_id = f.id
WHERE f.id IN (SELECT dup_id FROM dup_files UNION SELECT keep_id FROM dup_files)
ORDER BY u.username, f.content_hash, f.id;

DO $$
DECLARE
  fk record;
  r record;
  moved bigint;
  removed bigint;
BEGIN
  -- Point everything that used a duplicate (playlists, projects, chat attachments,
  -- share links, versions...) at the kept copy. Where that would break a
  -- uniqueness rule (the keeper already has that row), drop the duplicate's row.
  FOR fk IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'files'::regclass AND array_length(c.conkey, 1) = 1
  LOOP
    moved := 0; removed := 0;
    FOR r IN EXECUTE format(
        'SELECT t.ctid AS tid, d.keep_id FROM %s t JOIN dup_files d ON d.dup_id = t.%I', fk.tbl, fk.col)
    LOOP
      BEGIN
        EXECUTE format('UPDATE %s SET %I = $1 WHERE ctid = $2', fk.tbl, fk.col) USING r.keep_id, r.tid;
        moved := moved + 1;
      EXCEPTION WHEN unique_violation THEN
        EXECUTE format('DELETE FROM %s WHERE ctid = $1', fk.tbl) USING r.tid;
        removed := removed + 1;
      END;
    END LOOP;
    IF moved + removed > 0 THEN
      INSERT INTO import_report VALUES ('merge duplicates',
        format('%s.%s: %s moved to the kept copy, %s dropped (kept copy already had one)',
               fk.tbl, fk.col, moved, removed), moved + removed);
    END IF;
  END LOOP;

  UPDATE files SET parent_version_id = NULL WHERE parent_version_id = id;

  -- No unique rule stops a playlist or project from now listing the kept copy twice
  -- (the app refuses it with 409): keep the first entry.
  DELETE FROM playlist_tracks t USING playlist_tracks e
  WHERE t.playlist_id = e.playlist_id AND t.file_id = e.file_id
    AND (t.position, t.id) > (e.position, e.id);
  GET DIAGNOSTICS removed = ROW_COUNT;
  IF removed > 0 THEN
    INSERT INTO import_report VALUES ('merge duplicates', 'playlist entries now listing the same song twice, extra removed', removed);
  END IF;
  DELETE FROM project_files t USING project_files e
  WHERE t.project_id = e.project_id AND t.file_id = e.file_id AND t.id > e.id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  IF removed > 0 THEN
    INSERT INTO import_report VALUES ('merge duplicates', 'project files listed twice, extra removed', removed);
  END IF;

  UPDATE users u SET storage_used_bytes = greatest(0, u.storage_used_bytes - s.bytes)
  FROM (SELECT owner_id, sum(size_bytes) AS bytes FROM dup_files GROUP BY owner_id) s
  WHERE u.id = s.owner_id;

  DELETE FROM files WHERE id IN (SELECT dup_id FROM dup_files);
  GET DIAGNOSTICS removed = ROW_COUNT;
  INSERT INTO import_report VALUES ('merge duplicates', 'duplicate file rows removed', removed);
END $$;

-- ---------------------------------------------------------------------------
-- 3. Stored paths: old storage_path prefix -> this box's storage_path.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  old_p text := current_setting('import.old_storage');
  new_p text := current_setting('import.new_storage');
  c record;
  n bigint;
BEGIN
  IF old_p = new_p THEN RETURN; END IF;
  FOR c IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name LIKE '%path'
      AND data_type IN ('character varying', 'text')
  LOOP
    EXECUTE format('UPDATE public.%I SET %I = $2 || substr(%I, length($1) + 1) WHERE %I LIKE $3',
                   c.table_name, c.column_name, c.column_name, c.column_name)
      USING old_p, new_p, replace(replace(old_p, '_', '\_'), '%', '\%') || '/%';
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN
      INSERT INTO import_report VALUES ('rewrite paths', format('%s.%s', c.table_name, c.column_name), n);
    END IF;
  END LOOP;
END $$;

\echo
\echo '== What changes'
SELECT step, detail, n AS rows FROM import_report;

\echo
\echo '== Paths that do not start with the new storage folder (should be empty)'
SELECT 'files.filepath' AS col, filepath AS path FROM files
WHERE filepath NOT LIKE current_setting('import.new_storage') || '/%';

\echo
\echo '== Rows kept per table'
SELECT table_name, rows FROM (
  SELECT table_name,
         (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name),
                                              false, true, '')))[1]::text::bigint AS rows
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE') t
WHERE rows > 0 ORDER BY table_name;

:finish;
