# Forge

## Purpose
Michael's self-hosted home platform: a C++20 HTTP/WebSocket server (raw sockets, Postgres) serving a React web app, an Expo Android app and the shared `@forge/sdk`.
Live on homebox over Tailscale only; no cloud hosting.

## Commands (all scripts are safe to run twice)
- Merge gate (CI): `scripts/ci.sh` (add `--e2e` for the browser smoke). GitHub Actions never starts on this account, so this script is the gate; paste its summary into the PR.
- Tests while fixing: `scripts/test.sh server "[tag]"` or `scripts/test.sh web frontend`.
- Dev servers: `scripts/dev.sh` (C++ on :8080 + Vite on :3000).
- Run latest main without touching your checkout: `scripts/run-main.sh`.
- Deploy to homebox (Michael runs it there): `scripts/hosting/deploy.sh`.
- After a deploy, leaked-key check: `sudo python3 scripts/security/check-secrets.py --guest <user>` (`tests/security/README.md`).
- Debt counts: `scripts/debt-ratchet.sh`. Repo numbers: `python3 scripts/repo-metrics.py --gh`.
- Fresh container setup and traps: `docs/BUILD.md`.

## Rules
- Never buffer uploaded files in memory. Stream to disk in fixed 64 KB chunks (`FILE_CHUNK_SIZE`).
- Always use parameterized SQL. Never concatenate user input into SQL.
- All mutating API endpoints require authentication.
- Validate every WebSocket message before processing. Web and phone use the validators in `packages/forge-sdk/src/ws/validation.ts`; never blind-cast `Record<string, unknown>`.
- Services return `SvcResult<T>` with `ServiceError::notFound/forbidden/badRequest/conflict/badGateway/internal` (`server/src/util/ServiceError.h`); controllers map errors with `mapServiceError()` (`server/src/core/Middleware.h`).
- Sanitize file paths: reject `..` and null bytes, stay under the storage root.
- Content-Length and Content-Range byte arithmetic must be exact.
- List endpoints use cursor-based pagination.
- Frontend state from WebSocket needs a REST fallback.
- Blocking work (network calls, ffmpeg, LLM) never runs on the event-loop thread.
- Never delete or replace a theme; only add new ones (D-37).
- `scripts/debt-ratchet.sh` counts never rise without a reason in the PR; lower `debt-limits.txt` when you lower a count.
- Search for an existing helper before writing a new one; copy the nearest existing feature's shape.

## Workflow
- Features: one cloud Claude Code session per feature, on a `claude/` branch, one PR per session; `scripts/ci.sh` must pass before merge.
- Bugs: one local Code-tab session in this repo root. Write a failing test or repro script first, then fix.
- Mechanical tasks (build, launch, sync, measure, deploy) are scripts in `scripts/`, never Claude sessions. Add a script when a task repeats.
- Decisions live in the repo (`docs/decisions.md`, this file, `docs/`), not in chats. A new decision gets a row there in the PR that acts on it.
- Before a fix, read `docs/fixes/attempts.md` for that area. A fix that is reverted, needs a follow-up PR or measures no gain gets a row there in the PR that finds out.

## Pointers
- `docs/STATUS.md`: what's live, test baselines, open debt, repo metrics baseline.
- `docs/BUILD.md`: build, test and run how-tos. Testing detail: `docs/testing.md`.
- `docs/decisions.md`: every decision, append-only. `docs/fixes/`: open list, shipped fixes by month, failed attempts. Debt: `docs/debt.md`.
- `docs/spec/`: the Hub v2 and Phase 6 spec (F, AC, M, Q IDs; `open-questions.md` for gaps).
- `docs/overview.md`: system tour. `docs/api_reference.md`, `docs/websocket_protocol.md`, `docs/hosting-homebox.md`.
- Skill `http-server-platform`: where code lives and how to add an endpoint, message, table or page.
