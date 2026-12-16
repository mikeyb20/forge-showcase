-- 036: guest limits (public-Forge hardening, lane L4).
--
-- 1. files.guest_shareable: an admin marked this file as fine to share with people who are
--    not admins (CC-licensed or Michael's own media). A non-admin reaches someone else's
--    audio or video (shared folder, shared playlist, chat attachment) only when it is set,
--    and a public share link to audio or video needs it too. Default off: nothing that is
--    shared today becomes visible to guests by this migration.
-- 2. Storage quota for non-admins: 2 GiB (was 50 GiB for everyone). New accounts get the new
--    default; existing non-admin accounts still on the old 50 GiB default are lowered. Nothing
--    is deleted: an account already over 2 GiB keeps its files and just can't add more.
--    Admins keep their quota (and the server never counts an admin's below 50 GiB).
--
-- Additive plus one UPDATE on users.storage_quota_bytes; safe on the live database.

ALTER TABLE files ADD COLUMN IF NOT EXISTS guest_shareable BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE users ALTER COLUMN storage_quota_bytes SET DEFAULT 2147483648;

UPDATE users
   SET storage_quota_bytes = 2147483648
 WHERE role <> 'admin'
   AND storage_quota_bytes = 53687091200;
