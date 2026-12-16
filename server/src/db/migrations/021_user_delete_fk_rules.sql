-- 020: let an admin delete any user.
--
-- Seven foreign keys to users(id) were created without an ON DELETE rule, so
-- DELETE FROM users failed (500) for anyone who signed up with an invite,
-- created an invite or share link, created a chat channel, invited someone,
-- or changed runtime config.
--
-- Columns that only record "who did this" become NULL when that user is
-- deleted. Rows that belong to the user (their invite codes and share links)
-- go with them, as the user's files and sessions already do.
--
-- Each existing FK on the column is found by catalog lookup rather than by
-- its default name, so a database where a constraint was renamed still ends
-- up with exactly one FK per column.
DO $$
DECLARE
    spec TEXT[];
    c    RECORD;
BEGIN
    FOREACH spec SLICE 1 IN ARRAY ARRAY[
        ['users',          'invited_by', 'SET NULL'],
        ['invite_codes',   'used_by',    'SET NULL'],
        ['invite_codes',   'created_by', 'CASCADE'],
        ['chat_channels',  'created_by', 'SET NULL'],
        ['share_links',    'created_by', 'CASCADE'],
        ['runtime_config', 'updated_by', 'SET NULL']
    ] LOOP
        IF to_regclass(quote_ident(spec[1])) IS NULL THEN
            CONTINUE;
        END IF;
        FOR c IN
            SELECT con.conname
            FROM pg_constraint con
            JOIN pg_attribute att
              ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
            WHERE con.contype = 'f'
              AND con.conrelid = to_regclass(quote_ident(spec[1]))
              AND con.confrelid = to_regclass('users')
              AND array_length(con.conkey, 1) = 1
              AND att.attname = spec[2]
        LOOP
            EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', spec[1], c.conname);
        END LOOP;
        EXECUTE format(
            'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES users(id) ON DELETE %s',
            spec[1], spec[1] || '_' || spec[2] || '_fkey', spec[2], spec[3]);
    END LOOP;
END $$;
