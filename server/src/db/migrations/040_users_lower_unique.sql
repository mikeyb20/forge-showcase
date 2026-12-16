-- 040: usernames and emails are unique ignoring case (fix round 5, E2).
--
-- Sign-in now trims the typed name and matches lower(username) / lower(email), and
-- sign-up and email changes refuse a name that differs from another account's only in
-- case. These indexes make that a rule the database keeps, and serve the lookups.
--
-- If two accounts already clash (e.g. "Bob" and "bob"), this migration stops with an
-- error naming the clash and changes nothing: the whole file runs as one transaction,
-- and the check runs before either index. Fix the clash (rename one account), then
-- start Forge again. Read-only check to run first:
--   SELECT 'username' AS field, lower(username) AS value, count(*) FROM users
--     GROUP BY 2 HAVING count(*) > 1
--   UNION ALL
--   SELECT 'email', lower(email), count(*) FROM users GROUP BY 2 HAVING count(*) > 1;

DO $$
DECLARE
    clash TEXT;
BEGIN
    SELECT string_agg(v, ', ') INTO clash FROM (
        SELECT 'username ' || lower(username) AS v FROM users
            GROUP BY lower(username) HAVING count(*) > 1
        UNION ALL
        SELECT 'email ' || lower(email) FROM users
            GROUP BY lower(email) HAVING count(*) > 1
    ) d;
    IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'migration 040: accounts differ only in letter case (%); rename one of each pair, then start Forge again', clash;
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (lower(email));
