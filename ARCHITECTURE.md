# Architecture

Forge is one C++20 server process with a PostgreSQL database, a React web app and an Android phone app that share one TypeScript SDK. It runs on Michael's home PC (homebox) and is reached over Tailscale; a public edge (Pangolin on a VPS) is planned behind a go/no-go (D-101). This page is the two-minute map. The long tour is [`docs/overview.md`](docs/overview.md); why things are this way is in [`docs/decisions.md`](docs/decisions.md) and [`docs/adr/`](docs/adr/).

## The parts

```mermaid
flowchart LR
  subgraph Clients
    W["Web app<br/>React + Vite<br/>frontend/"]
    P["Phone app<br/>Expo, Android<br/>mobile/"]
    SDK["@forge/sdk + sdk-react<br/>packages/"]
    W --- SDK
    P --- SDK
  end
  subgraph homebox
    TS["tailscale serve<br/>HTTPS :443"]
    F["forge-server<br/>C++20, one event loop<br/>server/"]
    PG[("PostgreSQL<br/>forge_live")]
    ST[("Storage<br/>/srv/forge/storage")]
    K["kiwix-serve<br/>offline library"]
    L["llama-server<br/>local models"]
  end
  subgraph Outside
    GH["GitHub<br/>automation repo, projects"]
    AN["Claude API"]
    EX["Expo push, weather,<br/>rates, RSS"]
  end
  SDK -->|"REST /api/v1 + WebSocket /ws"| TS --> F
  TS -->|/kiwix| K
  F --> PG
  F --> ST
  F -->|workers| GH
  F -->|assistant workers| AN
  F -->|assistant workers| L
  F -->|workers| EX
```

## How a request flows

```mermaid
sequenceDiagram
  participant C as Client (SDK)
  participant S as Server (epoll loop)
  participant M as Middleware
  participant R as Router
  participant Ctl as Controller
  participant Svc as Service
  participant DB as Postgres
  C->>S: HTTP request
  S->>S: HttpParser (fixed buffers, pipelining)
  S->>M: security headers, CORS, rate limit, auth (JWT / API token)
  M->>R: matched route (registered in AppContext.cpp)
  R->>Ctl: validate input
  Ctl->>Svc: call, gets SvcResult<T>
  Svc->>DB: parameterized / prepared SQL
  DB-->>Svc: rows
  Svc-->>Ctl: value or ServiceError
  Ctl-->>S: JSON, or mapServiceError() status
  S-->>C: response (gzip, ETag, sendfile for files)
```

Large uploads stream to disk in 64 KB chunks and downloads go out with `sendfile`, so file size never decides memory use.

## Threads

| Thread | Does | Never does |
|---|---|---|
| Event loop (`core/Server.cpp`) | Every HTTP and WebSocket request, including its Postgres queries | Network calls, ffmpeg, LLM calls, anything that can wait seconds |
| `upstream` worker (`util/BackgroundWorker`) | GitHub, weather, exchange rates, RSS; results go to caches the loop reads | Touch the database |
| `images` worker | Thumbnails and EXIF | |
| `passwords` worker | Argon2 checks for login, signup and password changes; the request is parked and answered back on the loop (`core/OffLoop.h`, `core/LoopQueue`) | |
| Scheduler (`services/SchedulerService`) | Timed jobs from `scheduled_jobs`: reminders, brief import, session cleanup, security alerts | |
| To-do sync (`services/TodoSyncService`) | Batches to-do changes to the automation repo and pulls it back | |
| Assistant workers | Claude or local-model calls; the client polls for the answer | |
| Visual track worker | ffmpeg analysis for the phone's music visualizer | |

Rule: anything slow goes to a worker; the request is parked and answered when the work is done, or answers "fetching" / 202 with a job id. One known exception is tracked: avatar decode.

## Where code lives

| Folder | What | Start at |
|---|---|---|
| [`server/`](server/README.md) | C++ server, migrations, Catch2 tests | `server/src/main.cpp`, `server/src/core/AppContext.cpp` (routes) |
| [`packages/`](packages/README.md) | `@forge/sdk` (API client, types, WebSocket validation, math engine) and `@forge/sdk-react` (providers, hooks) | `packages/forge-sdk/src/index.ts` |
| [`frontend/`](frontend/README.md) | Web app | `frontend/src/App.tsx` (lazy routes) |
| [`mobile/`](mobile/README.md) | Phone app | `mobile/App.tsx`, `mobile/src/navigation/` |
| [`scripts/`](scripts/README.md) | Gate, tests, bench, deploy, hosting, security tools | `scripts/ci.sh` |
| [`deploy/`](deploy/README.md) | systemd units and config for homebox, Pangolin edge kit, games, Docker (old) | `deploy/homebox/` |
| `e2e/`, `tests/` | Browser smoke, pytest end-to-end, security route sweep | `e2e/smoke/core.mjs` |
| [`docs/`](docs/README.md) | Every doc, with an index | `docs/README.md` |

## Rules that shape the code

From [`CLAUDE.md`](CLAUDE.md): services return `SvcResult<T>` and never touch HTTP; controllers map errors with `mapServiceError()`; SQL is always parameterized; every mutating route needs auth; every WebSocket message is validated on both ends; list endpoints use cursors; file paths are sanitized and stay under the storage root. `scripts/debt-ratchet.sh` stops these from sliding.
