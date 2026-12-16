-- 038: share links keep only a hash of their token (audit A-19, lane L4).
--
-- share_links.token held the link's secret as sent in the URL, so anyone who could read the
-- table (a backup, a DB dump) could download every shared file. From now on it holds the
-- SHA-256 of the token (64 hex characters, the same width), and the server hashes the token in
-- each request before looking it up. Existing links keep working: their tokens are hashed here.
-- Runs once (schema_migrations), so a token is never hashed twice.

UPDATE share_links SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex');
