# Forge

A full-stack platform built from scratch: a C++ HTTP/WebSocket server on raw TCP sockets, with a React single-page application *and* a React Native (Expo) Android app sharing a platform-neutral TypeScript SDK. Designed as a personal hub for a small invite-only group — combining user profiles, file sharing, media playback, project showcases, real-time chat, and a customizable dashboard, plus mobile-only push notifications and lock-screen audio controls.

## Architecture

```
React SPA (Vite + TS + Tailwind)     React Native app (Expo SDK 54, prebuilt)
        │ HTTP/REST   │ WebSocket          │ HTTP/REST   │ WebSocket   │ Expo push
        ▼             ▼                    ▼             ▼             ▼
                C++ HTTP Server (epoll, from raw sockets)
                ├── HTTP Parser / Response Builder
                ├── Router + Middleware Pipeline
                ├── Auth (JWT + Argon2, refresh-token rotation, body+cookie)
                ├── File Storage + Media Streaming (range, chunked upload)
                ├── WebSocket (chat, presence, notifications, stats)
                ├── PushService (Expo provider; FCM/APNs stubs)
                └── PostgreSQL (via libpq)

`@forge/sdk` (platform-neutral TypeScript) + `@forge/sdk-react` (hooks/providers)
   shared by web frontend and the React Native mobile app.
```

## Prerequisites

- **g++** 11+ (C++20 support)
- **CMake** 3.16+
- **Node.js** 20+ and npm
- **PostgreSQL** 14+
- **System libraries:** libpq-dev, libsodium-dev, zlib1g-dev, libcurl4-openssl-dev
- **ffmpeg** (runtime): decodes songs once to build the phone visualizer data (`ffmpeg_path` in server.conf)

Install on Debian/Ubuntu:

```bash
sudo apt install -y build-essential cmake pkg-config \
  libpq-dev libsodium-dev zlib1g-dev libcurl4-openssl-dev \
  postgresql postgresql-contrib nodejs npm ffmpeg
```

## Quick Start

```bash
# First-time setup: checks deps, creates DB, builds everything
./scripts/setup.sh

# Start development (C++ server on :8080, Vite dev server on :3000)
./scripts/dev.sh
```

## Build Commands

```bash
# Build server
cd server/build && cmake -DCMAKE_BUILD_TYPE=Debug .. && make -j$(nproc)

# Run server
cd server/build && ./forge-server

# Run tests
cd server/build && ./forge-tests

# Build frontend
cd frontend && npm run build

# Frontend dev server (with HMR, proxies API to :8080)
cd frontend && npm run dev
```

## Project Structure

```
forge/
├── server/                     # C++ HTTP server
│   ├── CMakeLists.txt
│   ├── src/
│   │   ├── main.cpp
│   │   ├── core/               # Server, Connection, HttpParser, HttpResponse, Router, Middleware, WebSocket, AppContext
│   │   ├── auth/               # AuthService, AuthMiddleware
│   │   ├── api/                # Controllers (User, File, Media, Chat, Project, Dashboard, Invite, Notification, Device, Activity)
│   │   ├── services/           # Business logic (File, Media, Chat, Notification, Push, Project, GitHub, Search, RSS, Weather, SystemStats)
│   │   ├── db/                 # Database pool, Migrations, SQL migration files
│   │   └── util/               # Config, Logger, Json, Crypto, FileUtil, HttpClient
│   ├── tests/
│   ├── config/server.conf
│   └── storage/                # Uploaded files (gitignored)
├── packages/
│   ├── forge-sdk/              # @forge/sdk — platform-neutral TS (types, ApiClient, WSClient, AuthStore, queue/cache engines, chunked upload, adapter interfaces)
│   └── forge-sdk-react/        # @forge/sdk-react — hooks/providers (Auth, WebSocket, Chat, Presence, Player)
├── frontend/                   # React SPA (Vite, TS, Tailwind)
│   ├── src/
│   │   ├── adapters/           # WebStorage/Upload/Download/Player adapters
│   │   ├── components/         # UI components by feature
│   │   ├── context/            # React contexts (thin wrappers over @forge/sdk-react)
│   │   ├── hooks/              # Custom hooks
│   │   └── pages/              # Route-level pages
│   └── vite.config.ts
├── mobile/                     # Expo SDK 54 prebuilt RN app
│   ├── android/                # Real Gradle project (expo prebuild output)
│   ├── src/
│   │   ├── adapters/           # RN Storage/Upload/Download/Push/Player adapters
│   │   ├── audio/              # expo-audio: ExpoAudioPlayerAdapter + persistence
│   │   ├── navigation/         # Root tabs + stacks
│   │   ├── screens/            # Onboarding, Auth, Chat, Files, Music, Notifications
│   │   └── state/              # Pure logic (deeplink, queueOrder, playerLabels, …)
│   └── app.json
├── docs/                       # Detailed project documentation
├── scripts/                    # setup.sh, dev.sh, check-sdk-invariants.sh
└── CLAUDE.md                   # AI assistant instructions
```

## Status

Live on Michael's home server (homebox) over Tailscale since 2026-12-05; being hardened for a public domain ([`SECURITY.md`](SECURITY.md)). About 189,000 lines of code, 70,000 of them tests; 38 migrations. What's deployed and the current test counts: [`docs/STATUS.md`](docs/STATUS.md). Versions: [`CHANGELOG.md`](CHANGELOG.md). History and what's next: [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Documentation

Start with [`ARCHITECTURE.md`](ARCHITECTURE.md), then the index in [`docs/README.md`](docs/README.md), which lists every doc and whether it is live or a record. Each top folder has a README with its map: [`server/`](server/README.md), [`packages/`](packages/README.md), [`frontend/`](frontend/README.md), [`mobile/`](mobile/README.md), [`scripts/`](scripts/README.md), [`deploy/`](deploy/README.md).

- [docs/decisions.md](docs/decisions.md) and [docs/adr/](docs/adr/README.md): why things are the way they are
- [docs/fixes/](docs/fixes/README.md): open fixes, shipped fixes, failed attempts
- [docs/how-this-was-built.md](docs/how-this-was-built.md): how the work is done with Claude Code, and its controls
