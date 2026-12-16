# Roadmap

Where Forge came from and where it is going, one row per system. Built from git history (first commit 2026-02-08; 530 commits and 38 migrations on main by 2026-12-14) and [`decisions.md`](decisions.md). Not per-PR detail: for that, see [`../CHANGELOG.md`](../CHANGELOG.md) and [`fixes/`](fixes/).

Rule: a PR that adds a system or reworks one adds or updates its row here.

## Timeline

```mermaid
timeline
    title Forge, 2026
    Feb : Server core on raw sockets : Postgres pool + migrations : Auth (Argon2, JWT)
    Mar : Files, uploads, ranges : Chat over WebSocket : Music + video : Projects, widgets, search : Security headers + rate limits
    Apr : Shared SDK extracted : Expo phone app scaffold : Phone chat, files, push
    May : Phone music : Docker Compose deploy over Tailscale (live)
    Jun : Design system : Calculator, Notes, Photos : Scheduler, events, reminders, calendar : Chat attachments, share-in, PDF
    Nov : Themes + music library : CI + e2e smoke : One calendar : Offline library : Native systemd on homebox
    Dec : Hub (briefs, inbox, tags, API tokens) : Assistant on Claude + local models : Graphing calculator : Local-first to-dos : Layout rework : Public-site hardening, 2FA, guests : Game demos
```

## Systems: when built, when reworked

| System | First built | Reworked | Now |
|---|---|---|---|
| HTTP server core (epoll, parser, router, middleware) | 2026-02 (chunks 1-6) | 2026-03 gzip + caching; 2026-12 pipelined requests, streamed uploads, workers for slow upstream calls and password checks | Live |
| Database (libpq pool, migrations) | 2026-02 (chunks 7-8) | 2026-12 prepared hot queries; 2026-12 Postgres 14 to 16 on the box (D-106) | 38 migrations |
| Accounts and auth | 2026-02 (chunks 9-12: Argon2, JWT, invites) | 2026-12 refresh-token families (028), lockout + 12-char passwords, two-step login (035), browser refresh token cookie-only, API token expiry (037) | Live |
| Files (upload, download, folders, sharing, versions) | 2026-03 (chunks 17-21) | 2026-11 upload cap; 2026-12 streamed uploads, sendfile, share-link hashes (038), guest quotas (036) | Live |
| Real-time (WebSocket, chat, presence, notifications) | 2026-03 (chunks 26-29) | 2026-04 delivery fixes; 2026-06 attachments; 2026-12 token out of URL, Origin check, socket closes with its token | Live |
| Media (streaming, audio/video players, playlists) | 2026-03 (chunks 22-25) | 2026-11 music library, Forge Deck visualizer, seamless playback | Live |
| Projects, GitHub, widgets, dashboard | 2026-03 (chunks 30-34) | 2026-12 widgets off the event loop; real projects page; showcase cards (D-104) | Live |
| Shared SDK (`@forge/sdk`, `@forge/sdk-react`) | 2026-04 (chunks 38-46) | Grows with every feature; invariants grep-gate | Live |
| Phone app (Expo, Android) | 2026-04 (chunks 47-57) | 2026-05 audio engine to expo-audio; 2026-06 fix pass M1-M6; 2026-12 layout parity, keyboard, HTTPS-only release | Live (APK) |
| Deployment | 2026-05 Docker Compose over Tailscale (D-84) | 2026-11 native systemd on homebox (D-89); 2026-12 sandboxed `forge` user (H9), watchdog, deploy.sh checks | Live on homebox |
| Design system and themes | 2026-06 (chunks 58-60) | 2026-11 three themes; 2026-12 brand theme, fonts, tonal buttons, cover tiles (033), menu folders (034) | Live |
| Calculator | 2026-06 (chunk 61) | 2026-12 own math engine: CAS, units, statistics, ODEs, 3D, 4D, finance (F-39, F-41) | Live (3D/4D web only) |
| Notes and hub (inbox, reports, tags, bookmarks) | 2026-06 (chunks 62-63, 75) | 2026-12 one item store with kinds (020), tags (022), brief import from the automation repo | Live |
| Photos | 2026-06 (chunks 64-66) | 2026-12 thumbnails on their own worker | Live |
| Scheduler, events, reminders, calendar | 2026-06 (chunks 67-70) | 2026-11 one calendar (019) | Live |
| Offline library (Kiwix) | 2026-11 (D-87) | 2026-12 Library page inside Forge, phone reader, book scripts off | Live |
| To-dos | 2026-12 (024, automation repo) | 2026-12 bookings (031); local-first with batch sync (032, D-98) | Live |
| Assistant | 2026-12 (Claude, 025) | 2026-12 skill groups + router (026, D-94), saved chats (027), local models (D-97) | Live |
| Game demos | 2026-12 (D-103) | | Merged; setup on the box pending |
| Security programme | 2026-03 headers + rate limits (chunk 36) | 2026-12 audit A-1 to A-27, fuzzing, route sweep, security alerts, edge kit (D-101) | See [`../SECURITY.md`](../SECURITY.md) |
| Merge gate and tests | 2026-11 GitHub Actions (failed to run, A-02) | 2026-12 `scripts/ci.sh` + debt ratchet (D-100) | Live |

## Ahead

In order. Each step has a gate that must pass before the next.

| Step | What | Gate |
|---|---|---|
| 1 | Deploy main to homebox, then H9 isolation and H10 Postgres 16 | Health ok, backups run |
| 2 | Check every new system on phone and web; new APK | Pass list in the deploy test guide |
| 3 | Guest role and QR invites (D-105, 3 PRs, migration 039) | Steps 1-2 done (D-102) |
| 4 | Pre-test findings T1-T10 and the rest of [`fixes/open.md`](fixes/open.md) | Michael's go per item |
| 5 | Public edge: VPS + Pangolin (Gate B) | Michael's go/no-go; phases 1-4 and 6 done (D-101) |
| 6 | Debt rows in [`debt.md`](debt.md) | One per session |
| Later | arcane_industry in the browser (fix 80 lane E); calculator past 4D (fix 23); Assistant reads the family calendar (fix 5, Phase 7); a dedicated home box with Forge in a VM (D-106) | |
