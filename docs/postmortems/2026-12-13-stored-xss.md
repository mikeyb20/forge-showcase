# 2026-12-13: Uploaded HTML could take over an account

Severity: high. Found by the pre-public security audit (lane L6) on main 787f6c0; Forge was tailnet-only, and there is no sign it was used. Fixed in PR 193, merged 2026-12-14 00:31 UTC.

## The chain
1. A member uploads `x.html` (or an SVG with a script).
2. `/api/v1/media/:id/stream` served it inline as `text/html`; the MIME check let HTML and SVG through.
3. The site CSP allowed inline script, so the file ran as Forge in the victim's browser.
4. The link carried the attacker's own `?token=`, so it opened without the victim's login.
5. The script called `/auth/refresh` and read a new refresh token from the JSON body: a 7-day takeover.

Confirmed live against a throwaway server (headers and body).

## Why it was possible
Each link was a reasonable choice alone: inline streaming for media, `?token=` so `<audio>` and `<img>` tags can authenticate, the refresh token in the body for the phone app, `unsafe-inline` for a theme script. Nobody had looked at them together as an attacker would.

## Fix
- PR 193: anything that is not media is served as a download, with a sandbox CSP on every user-file response.
- Then each other link: refresh token cookie-only for browsers (A-2, PR 200), media-only tokens in media links (A-12, PR 190), strict `script-src 'self'` (PR 197).

## What changed
- A full audit runs before going public, with a route sweep that calls every route as a guest and as a second member, and parser fuzzing (`tests/security/`, `server/fuzz/`). Both are re-run before Gate B.
- The findings and their fix PRs are kept in [`../security/audit-2026-12.md`](../security/audit-2026-12.md); the threat model is in [`../../SECURITY.md`](../../SECURITY.md).
