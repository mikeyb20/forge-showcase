# server/

The Forge server: C++20, raw POSIX sockets with epoll, PostgreSQL through libpq. One process, one event-loop thread for requests, worker threads for slow work ([`../ARCHITECTURE.md`](../ARCHITECTURE.md)).

## Map

| Path | What lives there | Start at |
|---|---|---|
| `src/main.cpp` | Loads config, builds the app, runs the server | |
| `src/core/` | Sockets, HTTP parser, router, middleware, WebSocket, static files, rate limiter. No business logic | `AppContext.cpp` wires every service and registers every route; `Server.cpp` is the event loop |
| `src/api/` | Controllers: HTTP in and out, input checks, `mapServiceError()` | The controller named after the area (`FileController`, `NoteController`, ...) |
| `src/services/` | Business logic. Returns `SvcResult<T>`; never sees HTTP | The service named after the area |
| `src/services/assistant/` | Assistant: skill registry and groups, router, Claude and local-model clients, spend ledger | `SkillRegistry.cpp`, `SkillGroups.cpp` |
| `src/auth/` | Password hashing, JWT, refresh families, API tokens, lockout, two-step login | `AuthService.cpp`, `AuthMiddleware.cpp` |
| `src/db/` | Connection pool, prepared statements, migration runner | `Database.h`; migrations in `db/migrations/NNN_name.sql` |
| `src/util/` | JSON, config, logging, crypto, file and multipart helpers, `BackgroundWorker`, `ServiceError` | `ServiceError.h`, `Constants.h` |
| `tests/` | Catch2 tests, one `test_<area>.cpp` per area (88 files) against a real Postgres | `http_test_helpers.h` |
| `fuzz/` | libFuzzer targets for the parsers | `../scripts/security/fuzz.sh` |
| `config/` | Dev `server.conf` | Keys: [`../docs/server_config.md`](../docs/server_config.md) |
| `third_party/` | Vendored libraries (not ours; not counted in debt) | |

## Adding things

Copy the nearest existing feature. Endpoint: service method, controller method, route in `core/AppContext.cpp` (auth middleware if it changes data), SDK function, then UI. Table: next free migration number (`ls src/db/migrations`). Details: skill `http-server-platform` and `new-feature`.

## Build and test

`scripts/test.sh server "[tag]"` while fixing; `scripts/ci.sh --server` before a PR. Traps (Postgres connections, fresh DB, start folder): [`../docs/fixes/attempts.md`](../docs/fixes/attempts.md#test-traps-not-fixes-but-they-waste-the-same-time).
