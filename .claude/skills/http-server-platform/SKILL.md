---
name: http-server-platform
description: Forge architecture reference: server layers, where code goes, how to add an endpoint, WebSocket message, table or page, and deep reference docs per subsystem. Use when you need to know where something lives or how a subsystem works.
---

# Forge architecture reference

C++20 HTTP/WebSocket server on raw POSIX sockets (epoll, no framework) + Postgres (libpq), serving a React/Vite web app, an Expo Android app, and the shared TypeScript SDK `@forge/sdk`. The rules in `CLAUDE.md` always apply; this file only says where things live.

## Where code goes

| Layer | Location | Job |
|---|---|---|
| Core | `server/src/core/` | Sockets, HTTP parser, router, middleware, WebSocket, static files. No business logic. Routes are registered in `AppContext.cpp`. |
| Controllers | `server/src/api/` | HTTP in/out and input validation; map errors with `mapServiceError()` (`core/Middleware.h`). |
| Services | `server/src/services/` | Business logic; return `SvcResult<T>` with `ServiceError` factories (`util/ServiceError.h`). No HTTP. |
| Auth | `server/src/auth/` | JWT, Argon2 (libsodium), refresh rotation, API tokens. |
| Database | `server/src/db/` | Pool, queries, migrations in `db/migrations/NNN_name.sql` (applied at server start). |
| Utilities | `server/src/util/` | JSON, crypto, file utils, logging, constants (`FILE_CHUNK_SIZE`). |
| Tests | `server/tests/` | Catch2, `test_<area>.cpp`; helpers in `http_test_helpers.h`. |
| SDK | `packages/forge-sdk/src/` | `api/` (one module per area, snake_case `Raw*` → camelCase mappers), `types/`, `ws/validation.ts`. Shared by web and phone. |
| React glue | `packages/forge-sdk-react/` | Providers and hooks over the SDK. |
| Web | `frontend/src/` | `pages/` (lazy in `App.tsx`), `components/`, nav in `components/layout/navItems.ts`. |
| Phone | `mobile/` | Expo app on the same SDK. |
| Hosting | `scripts/hosting/`, `deploy/` | `deploy.sh`, watchdog, systemd units for homebox. |

## Adding things (copy a neighbour, don't write from memory)

- **REST endpoint:** service method (`SvcResult<T>`) → controller method → route in `core/AppContext.cpp` with auth middleware if it mutates → SDK function in `packages/forge-sdk/src/api/` with a test → UI. List endpoints take a cursor. Update `docs/api_reference.md`.
- **WebSocket message:** server dispatch in `core/WebSocket.cpp` (validate type and fields, check channel membership) → validator in `packages/forge-sdk/src/ws/validation.ts` → client handler. Add a REST fallback for the same state. Update `docs/websocket_protocol.md`.
- **Table:** next-numbered migration (skill `db-migrate`), SDK type in `packages/forge-sdk/src/types/`, parameterized queries only.
- **Page:** `frontend/src/pages/XPage.tsx`, lazy route inside the `AuthenticatedLayout` group in `App.tsx`, nav entry in `navItems.ts`. Tokens and layout rules: `docs/ui_design_guide.md`.
- **Whole new feature area:** skill `new-feature`.

## Deeper references

The files in `reference/` were written as the original design; the code wins where they differ.

| Doc | Read when working on |
|---|---|
| [architecture.md](reference/architecture.md) | Directory layout, naming, concurrency model |
| [tcp-http.md](reference/tcp-http.md) | Connections, HTTP parsing, responses, compression, static files |
| [router-middleware.md](reference/router-middleware.md) | Routes, middleware chain |
| [authentication.md](reference/authentication.md) | Login, JWT, invites, refresh |
| [file-management.md](reference/file-management.md) | Uploads, downloads, chunked transfers, folders |
| [media-streaming.md](reference/media-streaming.md) | Range requests, metadata, playlists |
| [websocket.md](reference/websocket.md) | Framing, upgrade, message protocol |
| [chat-notifications.md](reference/chat-notifications.md) | Chat, typing, notifications, activity |
| [database.md](reference/database.md) | Pool, query patterns, early schema |
| [frontend.md](reference/frontend.md) | Components, state, theming |
| [build-system.md](reference/build-system.md) | CMake, dependencies |
| [testing.md](reference/testing.md) | Test patterns, load testing |

Current repo docs: `docs/overview.md` (system tour), `docs/api_reference.md`, `docs/websocket_protocol.md`, `docs/error_handling.md`, `docs/server_config.md`, `docs/ui_design_guide.md`, `docs/assistant.md`, `docs/storage-layout.md`, `docs/hosting-homebox.md`.

## Rules beyond CLAUDE.md

- Never size a buffer from Content-Length or file size; connection buffers are fixed, large bodies go through `StreamSource`/`FileStream`.
- Check ownership in the service layer, not only the controller.
- Access tokens live in memory only; refresh tokens only in HttpOnly Secure SameSite=Strict cookies.
- Client→server WebSocket frames must be masked; reject unmasked frames.
- Resolve file paths and check they stay under the storage root (symlinks included).
- Content-Range is inclusive: `bytes 0-499/1000` is 500 bytes. Don't compress already-compressed MIME types.
- RAII for file descriptors and pooled DB connections. Timeouts: idle HTTP 60 s; WebSocket ping every 30 s, close after 10 s without pong.
- Long or blocking work (RSS, GitHub, ffmpeg, LLM calls) never runs on the event loop thread.
- A handler that must wait on such work before it can answer uses `offLoop<R>(ctx, worker, loop, work, then)` (`core/OffLoop.h`). `work` runs on a `BackgroundWorker` and must not touch the DB. The request is parked (`Deferrer::hold`), and `then` runs back on the loop with the context rebuilt and answers it. With no Server polling `AppContext::loopQueue` (in-process router tests), both run inline. Code that reads `ctx.responseStatus` after calling a handler uses `whenAnswered(ctx, fn)`. Password checks work this way (audit A-18).
