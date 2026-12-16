-- 037: API tokens expire (public-Forge lane L3, audit A-22).
--
-- New tokens get expires_at = created + 1..365 days (default 90), chosen when
-- the token is made. A token past expires_at is refused like a revoked one.
-- Tokens made before this migration keep expires_at NULL (no expiry) so the
-- scripts that use them keep working; the Settings list marks them so they can
-- be replaced with an expiring one.
-- Forward-only, one nullable column: safe on the live database.
ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
