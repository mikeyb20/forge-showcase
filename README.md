# Forge

A self-hosted home platform built from raw sockets up: a C++20 HTTP/WebSocket server with PostgreSQL, a React web app and an Android app (Expo) that share one TypeScript SDK. It runs on a PC at home and serves files, music and video, notes, chat, to-dos, a graphing calculator, an offline library and an AI assistant to a small invite-only group.

> **This is a read-only snapshot.** Development happens in a private repository; this copy is regenerated from it (`main` @ `5969395`, 2026-12-16). Host names, paths and operational runbooks for the live machine are replaced or left out, so some links in `docs/` point at files that are not here.

![Forge's Projects page in the web app, dark theme](media/projects-page.png)

<!-- Demo video: add the link here once it is recorded. -->

## Start here (a 10-minute read)

If you only open five files, open these, in this order:

| # | File | What to look for |
|---|---|---|
| 1 | [`server/src/core/HttpParser.cpp`](server/src/core/HttpParser.cpp) | An incremental HTTP/1.1 parser fed straight from the socket: bytes after one request are kept as the start of the next (pipelining), and multipart bodies stream to disk in 64 KB chunks instead of being held in memory. |
| 2 | [`server/src/core/OffLoop.h`](server/src/core/OffLoop.h) and [`server/src/util/BackgroundWorker.cpp`](server/src/util/BackgroundWorker.cpp) | How slow work (Argon2, network calls, ffmpeg, LLM calls) leaves the single epoll thread: the request is parked, the work runs on a worker, and the answer is posted back to the loop. |
| 3 | [`server/tests/test_off_loop.cpp`](server/tests/test_off_loop.cpp) | The tests that hold that design to account, including a pipelined request queued behind a parked login that must still be answered in order. Tests run against a real Postgres. |
| 4 | [`docs/adr/0002-one-event-loop-plus-workers.md`](docs/adr/0002-one-event-loop-plus-workers.md) | Why one event loop plus workers instead of a thread per connection, the trade-off it accepts, and the measured result (worst stall 15 s down to 8 ms). |
| 5 | [`docs/postmortems/2026-12-13-stored-xss.md`](docs/postmortems/2026-12-13-stored-xss.md) | A real five-step account-takeover chain found by a pre-launch audit, how each link of it was fixed, and what changed in the process afterwards. |

## What is in it

| Part | What it is | Where |
|---|---|---|
| Server | C++20, one epoll event loop plus worker threads, HTTP/1.1 parser with pipelining, WebSocket, JWT + Argon2 auth with two-step login, streamed uploads, Range requests, Postgres via libpq | [`server/`](server/) |
| Web app | React + TypeScript + Vite + Tailwind, themes, music player with a visualizer, notes, calendar, calculator with 2D/3D graphs | [`frontend/`](frontend/) |
| Phone app | Expo / React Native for Android, push notifications, lock-screen audio | [`mobile/`](mobile/) |
| SDK | `@forge/sdk` (platform-neutral API client, WebSocket validation, maths engine) and `@forge/sdk-react` (hooks) shared by both apps | [`packages/`](packages/) |
| Hosting | Deploy script, watchdog, box isolation, a public-edge kit (Pangolin + CrowdSec on a VPS) behind a go/no-go | [`scripts/hosting/`](scripts/hosting/), [`deploy/`](deploy/) |

## Architecture

The two-minute map with diagrams is [ARCHITECTURE.md](ARCHITECTURE.md). Why it is built this way: [docs/adr/](docs/adr/) (own HTTP server, one event loop plus workers, local-first to-dos, assistant skill routing, public edge) and the dated decision log [docs/decisions.md](docs/decisions.md). The long tour is [docs/overview.md](docs/overview.md).

```mermaid
flowchart LR
  W["Web app (React)"] --- SDK["@forge/sdk"]
  P["Phone app (Expo)"] --- SDK
  SDK -->|"REST /api/v1 + WebSocket"| F["forge-server<br/>C++20, epoll"]
  F --> PG[("PostgreSQL")]
  F --> ST[("File storage")]
  F -->|worker threads| X["GitHub, RSS, weather,<br/>Claude API, local LLM"]
```

## Hard problems worth reading

- **HTTP on raw sockets.** The parser keeps leftover bytes as the start of the next request (pipelining) and streams multipart uploads to disk in fixed 64 KB chunks, so file size never decides memory use: `server/src/core/HttpParser.*`, `server/src/core/Server.cpp`.
- **Range requests.** Seeking in songs and videos with exact `Content-Range` arithmetic, 206/416 answers and `sendfile`: `server/src/core/Middleware.*`, the media controllers.
- **Nothing slow on the event loop.** Network calls, Argon2, ffmpeg and LLM calls run on workers; the request is parked and answered back on the loop: `server/src/util/BackgroundWorker.*`, `server/src/core/OffLoop.h`.
- **Two-way to-do sync** with a repo Forge does not own: batches of changes, newest change wins per item, no change applied twice ([docs/adr/0003-local-first-todos.md](docs/adr/0003-local-first-todos.md)).
- **Security work in the open:** postmortems such as a stored-XSS chain ([docs/postmortems/](docs/postmortems/)), a fuzzed parser and a gitleaks config ([`.gitleaks.toml`](.gitleaks.toml)).

## Tests

Counts from the merge gate on 2026-12-15 ([docs/STATUS.md](docs/STATUS.md) has the current numbers and coverage):

| Suite | Tests |
|---|---|
| Server (Catch2, against a real Postgres) | 1,245 cases / 11,617 assertions |
| `@forge/sdk` | 1,263 |
| `@forge/sdk-react` | 127 |
| Web app | 744 |
| Phone app | 523 |

Run everything with `scripts/ci.sh` (server build and tests, web tests, lint, typecheck, debt ratchet; `--e2e` adds a browser smoke test). Every acceptance criterion in the spec is traced to a test in [docs/testing/ac-trace.md](docs/testing/ac-trace.md). Build and setup: [DEVELOPING.md](DEVELOPING.md) and [docs/BUILD.md](docs/BUILD.md).

## How this was built

Forge was built by directing AI coding agents (Claude Code): I decide what to build, approve specs and plans, run every command on the live machine and test on a phone; the agents write the code, tests and docs, one feature per branch and pull request, behind a merge gate, a debt ratchet and a decision log. The full account, including what went wrong with that way of working: [docs/how-this-was-built.md](docs/how-this-was-built.md).

## Reading the docs

The docs and tests use short IDs so every claim can be traced:

| ID | Means | Where it lives |
|---|---|---|
| `D-` | A decision, with its date and reason | [docs/decisions.md](docs/decisions.md) |
| `F-`, `AC-` | A feature, and an acceptance criterion it must meet; tests are named after the AC they prove | [docs/spec/](docs/spec/), [docs/testing/ac-trace.md](docs/testing/ac-trace.md) |
| `M-` | A milestone sized for one build session | docs/spec |
| `A-` | An approach that was tried and failed, kept so it isn't retried | referenced from decisions |
| `S-`, `E-` | A security-audit finding, a debug-pass finding | referenced from decisions and postmortems |

Words like "lane" (one of several parallel build sessions) and "fix round" (a batch of fixes planned together) come from [how this was built](docs/how-this-was-built.md).

## Author

Built by Michael Blachford ([mikeyb20](https://github.com/mikeyb20) on GitHub).

<!-- More contact links (LinkedIn, email, site) go here. -->

## License

No license is granted: all rights reserved. Forge is a personal project, not a product; you are welcome to read the code, but please ask before reusing it.
