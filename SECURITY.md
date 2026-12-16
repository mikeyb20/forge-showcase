# Security

Forge is a personal home server that is being hardened to run on a public domain (D-101). This page says what is exposed, how it is protected, how it was checked, and how to report a problem.

## Reporting

Forge has one maintainer. Report a problem privately to Michael (the repo owner), not in a public issue. Include the route or file, the steps, and what an attacker gains. Expect an answer within a week; fixes follow the merge rule in `CLAUDE.md` and are recorded in [`docs/fixes/`](docs/fixes/).

## What is exposed

| Surface | Who can reach it today | After Gate B (public edge) |
|---|---|---|
| Web app and `/api/v1` | Tailnet members and shared guests over `tailscale serve` HTTPS | Also the public domain, through Pangolin on a VPS to Newt on homebox (`deploy/pangolin/`) |
| WebSocket `/ws` | Same | Same |
| `/kiwix` offline library | Tailnet only | Not routed publicly (audit A-3) |
| `/games/<slug>/` | Signed-in users with a games pass cookie | Same |
| `/downloads` (phone APK), `/readyz`, `/api/health` | Tailnet; `/readyz` local only | Health and downloads blocked at the edge |
| Postgres, llama-server, kiwix-serve ports | Local to homebox only | Same |

## Threat model

| Threat | Main defences | Where |
|---|---|---|
| Account takeover through stolen or guessed passwords | Argon2id (m=19 MiB, t=2, p=1), 12-character minimum, per-account lockout (5 fails, 30 s doubling to 15 min), two-step login (TOTP + recovery codes), required for admins once `two_step_required_for_admins=true`, security alerts on failed-login bursts | `server/src/auth/`, `services/SecurityAlertService` |
| Token theft | Short-lived access tokens kept in memory; refresh token in an HttpOnly Secure SameSite=Strict cookie for browsers, rotated in families with reuse detection; API tokens hashed, scoped and expiring; WebSocket token out of the URL and the socket closed when it expires; media links use a media-only token | `auth/`, `core/WebSocket.cpp`, migrations 028, 037 |
| Cross-site scripting from user files | User files served with a sandbox CSP and as downloads unless they are media; strict `script-src 'self'`; React escaping; link schemes limited to http, https, mailto | `core/Middleware.cpp`, PRs 193, 195, 197 |
| One user reading another's data | Ownership checked in services, not only controllers; route sweep calls every route as a guest and as a second member | `services/`, `tests/security/route_sweep.py` |
| Guests doing more than intended | Guest role on an allow-list (planned, D-105); guest upload quota, shareable-only media, share-link limits and hashes (migrations 036, 038) | PRs 187, 196 |
| Server-side request forgery | RSS fetches public addresses only, 4 MiB cap; the GitHub token is used only for approved repos | `services/RSSService`, PR 196 |
| Denial of service | Token-bucket rate limits (auth and general), fixed connection buffers, body caps (8 MiB, uploads streamed), image pixel cap, password checks on their own worker with a per-second cap; slow work on workers | `core/RateLimiter`, PRs 116, 143, 193, 201, 202 |
| A compromised Forge reaching the rest of the PC | Runs as its own `forge` user with a systemd sandbox (home hidden, personal drive not mounted, library read-only); backups unreadable to other accounts | `deploy/homebox/forge.service`, `scripts/hosting/isolate.sh` (H9), PR 194 |
| Malformed input crashing the parser | libFuzzer on the HTTP parser, multipart stream and WebSocket frames (20 min each, no crashes) and image decoding | `server/fuzz/`, `scripts/security/fuzz.sh` |
| A hostile image or audio file exploiting a decoder | Images are decoded only in `forge-image-helper`: empty environment, 30 s limit, no new files or sockets, no child processes, CPU and memory caps (D-135); ffmpeg and git get a clean environment and forge-server is not dumpable (S-01) | `util/ImageHelper`, `src/image_helper.cpp`, `util/Process`, PRs 214, S-07 |
| Leaked secrets | Secrets only in `/etc/forge/forge.env` on the box; production refuses a short or sample `jwt_secret`; gitleaks over all history found only false positives | `docs/server_config.md`, PR 197 |

Accepted for now: `/api/health` shows database state on the tailnet (A-27); old phone builds still send the login token in media links until `query_access_token=false` (A-12). Argon2 moved off the event loop in PR 202 (A-18).

## How it was checked

- Full audit before going public, 27 findings, with the fix PR for each: [`docs/security/audit-2026-12.md`](docs/security/audit-2026-12.md).
- Second full audit and leak hunt (2026-12-14, S-01..S-14, L-1..L-5, plan): [`docs/security/audit-2026-12-14-full.md`](docs/security/audit-2026-12-14-full.md).
- Re-run before Gate B: `tests/security/route_sweep.py`, `scripts/security/fuzz.sh`, gitleaks, `npm audit`.
- Claude's phone and web pre-test of each deploy; findings go to [`docs/fixes/open.md`](docs/fixes/open.md).

## Operating it safely

Deploy, rollback, backups, the kill switch and what to do on a bad day: [`docs/operations.md`](docs/operations.md) and [`docs/incident.md`](docs/incident.md).
