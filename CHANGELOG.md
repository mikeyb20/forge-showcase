# Changelog

What changed in each version that was deployed to homebox, newest first. A version is named by its deploy date and tagged on the deployed commit (`vYYYY.MM.DD`, with `.1`, `.2` for a second deploy that day). Per-item detail with PR numbers is in [`docs/fixes/`](docs/fixes/); system history is in [`docs/ROADMAP.md`](docs/ROADMAP.md).

Deploy steps that a version needs (backups before migrations, new config keys) are in its PRs and in [`docs/operations.md`](docs/operations.md).

## Unreleased (merged after 6d7c8a7, waiting for the next deploy)

2 PRs (225, 226).

- **Repo (no deploy):** `scripts/showcase/export.sh` builds the scrubbed public copy for `mikeyb20/forge-showcase` (D-136); its test runs in `scripts/ci.sh`.
- **Repo:** the post-deploy leak check (gitleaks) no longer flags the fake `FORGE_TOTP_KEY` in the round 5 test.
- **Docs (PR 226):** 2026-12-15 debug pass index (E1-E17) and open items, deploy history split into versions, no trash in Forge (D-128).
- **Phone keyboard (E17):** the chat box and Send stay just above the keyboard with 3-button navigation too (third try); same for Assistant, Calculator, Login and Onboarding.
- **Phone calculator (fix round 6, lane B):** the graph turns to landscape with the formulas listed beside it; the rest of the app stays portrait (E15). New package `expo-screen-orientation`: the next APK needs a clean prebuild.
- **Phone (fix round 6, lane A; needs the next APK):** Library books with their scripts on open from the games origin, never Forge's (S-04); a note saved on another device meanwhile shows Keep mine / Load theirs (E14); the note body starts 3 lines tall (E13); a simple to-do list under More (E12).
- **Search (E9):** search ignores accents, so `cafe` finds `café` and the other way round (migration 041, `unaccent`; no box step).
- **Phone calculator 3D (fix round 6, lane B):** surfaces z = f(x, y) in 3D, drag to turn, pinch to zoom; other 3D shapes stay on the web (E16).
- **Images (S-07):** uploaded images are decoded in a separate locked-down program, `forge-image-helper`, installed beside forge-server by deploy.sh; a bad image can no longer crash Forge or reach its secrets. Thumbnails unchanged. Image fuzz target added.

## v2026.12.15.1 (6d7c8a7, deployed 2026-12-15): fix rounds 1-5

5 PRs (220-224), from the 2026-12-15 debug pass and the 2026-12-14 security audit. Migrations 039-040. Before deploying: add `FORGE_TOTP_KEY` to forge.env and run the duplicate-name check (PR 224 notes); paste `fix-plan/deploy-rounds-1-5.md`.

- **Notes (round 1, PR 221):** a note saved on two devices no longer silently loses the first save: the web says "Changed on another device" with Keep mine / Load theirs (E14; phone still to come); a to-do can't be booked on a day that has passed (E8).
- **Startup and admin (round 2, PR 220):** Forge exits and is restarted by systemd when Postgres isn't up yet at start (was: up with no API until a manual restart), `/api/health` answers 503 while the database is down (E7); admin config refuses internal and unknown keys (S-08); the admin quota shows the 50 GiB floor (T4); the admin sign-in alert only for a new address, in local time (T7).
- **Files (round 3, PR 223):** file and folder names keep accents, emoji and any script, and download with them intact (E10); deleting a user removes their files from disk (E4); share tokens kept out of the log (S-12); app may only connect to its own origin (S-13); Files page fixes for members and view-only folders (T5, T6, T9).
- **Sessions (round 4, PR 222):** two tabs no longer sign each other out on refresh (E1); sign out everywhere closes open chat sockets at once (T1); media tokens only on media routes (T2); logout ends the access token at once (E5); Secure cookie flag only from a trusted proxy (E6); sign-outs survive a restart (S-10, migration 039).
- **Sign-in (round 5, PR 224):** a stranger's wrong passwords lock only their own address, with a slow-down past 50 failures in 15 minutes on one account (S-05); two-step secrets get their own key `FORGE_TOTP_KEY`, so rotating `jwt_secret` keeps codes working, and recovery codes are HMAC'd (S-06, S-11); sign-in ignores case and spaces around the name (E2, migration 040); passwords counted in characters, 256 max, no trailing line break (E3).

## v2026.12.15 (7a5655b, deployed 2026-12-15 07:06 Toronto)

13 PRs (207-219). No migrations. Deploys A and B of the 2026-12-14 audit plan; leak check PASS.

- **Audit fixes:** child processes get a clean environment and the server isn't dumpable, only a pinned `todos.py` runs and admins approve a new version (S-01, PRs 214, 217); games on their own origin with a one-use start link, and refresh and logout refuse other pages (S-03, S-09, T10, PRs 215, 218); books with scripts on never run on Forge's origin on the web (S-04, PR 219).
- **Phone:** sign out really signs out (P6, S-02, PR 212); replay of an ended track, Library count, Home tile and a quiet 503 while a visual track is prepared (P1-P4, PR 216). Needs the next APK.
- **Box:** kiwix-serve works under the H9 sandbox (PR 207); `pg-upgrade.sh` check fix (PR 208); `check-secrets.py` fixes from its first run (PRs 209, 210).
- **Docs:** full security audit and leak hunt 2026-12-14 (S-01 to S-14, PR 213); A54 check finds (PR 211).

## v2026.12.14 (4e10ccb, deployed 2026-12-14)

29 PRs (178-206). Migrations 035-038. Before deploying: `jwt_secret` of 32 or more characters, `security_alerts_enabled=true`, then H9 and H10.

- **Accounts:** per-account lockout, 12-character passwords, even timing on failed logins; two-step login (TOTP + recovery codes) with screens on web and phone and admin reset; sign out every session; browser refresh token cookie-only; a new password ends other sessions; API tokens expire; password checks off the event loop with a per-second cap.
- **Front door:** list of allowed origins, HSTS, `/readyz` local only, profiles behind login, WebSocket token out of the URL with an Origin check and a socket that closes with its token, media-only tokens in media links, strict CSP, projects private by default.
- **Guests:** upload quota, shareable-only music, share-link limits and hashed links, admin-only server paths.
- **Audit fixes:** sandboxed user files (stored XSS), RSS limited to public addresses, image size cap, backups unreadable to other accounts, Docker image not root, phone opens only http, https and mailto links. Fuzz harnesses and a route sweep added.
- **Box:** Forge as its own sandboxed user (H9), Postgres 14 to 16 with rollback (H10), public edge kit (Pangolin) and security alerts, post-deploy leaked-key check (PR 204).
- **Game demos:** build tooling, Forge serves the builds, Play page with saves and an update banner, phone card.
- **Showcase:** project cards that lead to each project's Forge page.
- **Phone calculator (fix round 6, lane B):** the graph turns to landscape with the formulas listed beside it; the rest of the app stays portrait (E15). New package `expo-screen-orientation`: the next APK needs a clean prebuild.
- **Repo:** `scripts/ci.sh` merge gate, debt ratchet, CLAUDE.md cut down, 6 skills; decisions log, fix history with failed attempts, docs cleanup.

## v2026.12.12 (80dfd93, deployed 2026-12-12)

30 PRs (148-177). Migrations 032-034.

- **To-dos:** saved in Forge at once and synced to the automation repo in the background (local-first).
- **Layout round:** tonal buttons and shared page parts, cover tiles with saved shades, top bar and Settings tabs, menu folders saved per user, Dashboard edit mode, compact Notes, chat runs, Files/Photos/playlist/Projects layout, Calendar chips and month view, calculator side panel, phone parity.
- **Phone:** calculator layout, keyboard that keeps fields in sight, Library inside the app, Assistant tile and saved chats, New folder, graph drag.
- **Web:** calculator engine loaded only when needed (first download 1.78 MB to 327 kB), Library English search, Bookmarks from Chrome shares.
- **Server:** answers `Expect: 100-continue`, GitHub reads off the event loop, Release build without warnings, APK served at `/downloads`.
- **Deploy:** quieter `deploy.sh` that refuses a dirty tree.

## v2026.12.10 (adeaa1a, deployed 2026-12-10 06:56 Toronto, built dirty)

8 PRs (140-147). Migration 031.

- **Server:** pipelined requests answered in order; uploads streamed to disk (peak memory on 45 MB uploads 167 MB to 38 MB); RSS, GitHub widgets and repo import off the event loop (worst stall 15 s to 8 ms).
- **To-dos:** untick, one-time by default, filter chips, book from the Calendar page; changes show at once.
- **Projects:** status badge, "where it's at" and recent commits.
- **Assistant:** clearer group descriptions for the router; local-model eval results.

## v2026.12.09 (9b7f3a5, deployed 2026-12-09 11:11 Toronto, built dirty)

34 PRs (105-139). Migrations 026-030.

- **Assistant:** flat pick schema that fixed the launch break, skill groups with a router, LLM settings page, saved chats, Library/notes/theme/widgets/calculator skills, local-model picker with llama-server router mode, skill-accuracy eval.
- **Library:** page inside Forge, books stay inside Forge, book scripts off by default.
- **To-dos:** restore, undo after clear, done-today tick; push retries and timeout check.
- **Speed:** weather and rates off the event loop, thumbnails on their own worker, sendfile, prepared hot queries, file-list index, faster login (447 ms to 19 ms).
- **Security:** refresh-token reuse detection and session cleanup (migration 028), 8 MiB body cap.
- **Calculator:** play sliders, colour by a 4th value, complex surfaces, 4D shapes.
- **Layout:** Reports and Assistant chats with a picker on top; storage folder picker.

## v2026.12.08.2 (035ea75, deployed 2026-12-08 14:25 Toronto): Phase 6 launch

PRs 45-104. Migrations 022-025. The Hub v2 spec and Phase 6 (`docs/spec/`, released in `05-release.md`).

- **Hub:** report reader, note kinds and states, web inbox, one tag system, linked notes on projects, API tokens with scopes, search paging, My day column, share into the inbox from the phone.
- **Calculator:** own math engine; scientific, graphing, statistics, matrices, solver, calculus; exact math (CAS); units; statistics 2; graphing 2; differential equations; 3D graphs; finance; phone parity.
- **Assistant:** usage page, per-user Claude budgets, full-page Assistant, ten new skills.
- **Look:** centred login, brand words out, header with page name, font picker, chat look on web and phone.
- **To-dos** you can change from Forge; exchange-rates widget; add a project from GitHub by naming it.

## v2026.12.08.1 (d9fd57d, deployed 2026-12-08 08:04 Toronto)

PRs 26-47 (19 merges after b7a032d). Migrations 020-021.

- Assistant: Claude as a second model with a monthly cap, local runtime, skills, web panel and phone screen.
- Brief import from the automation repo; brand theme; dashboard widgets (exchange rate, to-dos, focus projects, weather, backup age, now playing, quick notes, clock).
- Five-tab phone navigation; guest demo kit with CC BY music; stale-socket heartbeat, `/readyz`, backup and downtime alerts.

## 2026-12-05: Forge as a service on homebox (revision not recorded)

Hosting kit (PR 31) with native systemd, clean database and nightly backups (D-89).

## Before December 2026

No versions were tagged. Built from February to June 2026 in numbered chunks, first deployed 2026-05-31 as a Docker Compose stack over Tailscale (D-84); November added themes, the music library, CI, one calendar and the offline library. See [`docs/ROADMAP.md`](docs/ROADMAP.md).
