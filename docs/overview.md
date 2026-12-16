# Custom HTTP Server & Personal Web Platform

> **Status snapshot (2026-05-31): the platform is built, shipped to mobile, and LIVE.** Server + web complete; tests green at **680 cases / 2643 assertions** (JS: SDK 304, sdk-react 52, frontend 36, mobile 244; baseline re-verified 2026-08-23 — see [`regression-test-2026-08-23.md`](archive/regression-test-2026-08-23.md)). 122 REST endpoints + WebSocket. The React Native app (Expo SDK 54) is feature-complete for onboarding, auth, chat, files, music, notifications, push, **and Settings/Profile**, verified on a real device (Samsung Galaxy A54). Recent tracks, all merged to `main`: **Track 1** — mobile music UX + audio engine migrated from `react-native-track-player` to **`expo-audio`** (RN 0.81 New-Arch compat); **Track 2** — mobile Settings/Profile; **Track 3** — deployment hardening (CLI/env config path, `${VAR}` interpolation, X-Forwarded-For/Proto, first-admin bootstrap) + a **Docker Compose** stack. **Forge is now deployed and reachable over the internet via Tailscale** (`tailscale serve` HTTPS → the Compose stack), with real data. **Track 4** (superapp + shared design system) is next — see [`roadmap-track-4-superapp.md`](archive/roadmap-track-4-superapp.md). Deployment runbook: [`../deploy/README.md`](../deploy/README.md). Post-implementation improvements: [`improvement_plan.md`](debt.md).
>
> Canonical API reference: [`api_reference.md`](api_reference.md). Canonical config reference: [`server_config.md`](server_config.md).

## Project Overview

A full-stack web platform built from the ground up: a C++ HTTP/WebSocket server written from raw TCP sockets, serving a React single-page application. The server handles REST API requests, WebSocket connections, static file serving, and multi-GB media streaming. The application is a personal hub for a small invite-only group — combining user profiles, file sharing, media playback, project showcases, real-time chat, and a customizable dashboard.

The educational value spans two distinct axes:
1. **Networking & systems programming** — Parsing HTTP from raw bytes, connection management, concurrency, memory-efficient streaming, WebSocket framing. The bugs here are subtle: slow clients, partial reads, malformed requests, connection leaks under load.
2. **Application architecture** — Auth flows, permission models, real-time state synchronization, file versioning, media streaming protocols. The complexity here is in design decisions and edge cases, not code volume.

---

## Architecture Overview

```
┌────────────────────────────────┐   ┌────────────────────────────────┐
│       Web SPA (React/Vite)      │   │ Mobile (Expo SDK 54, prebuilt) │
│  dashboard, profiles, files,    │   │ onboarding, auth, chat, files, │
│  media, chat, projects, admin   │   │ music, notifications           │
└────┬──────────────┬─────────────┘   └────┬──────────────┬────────────┘
     │ HTTP/REST    │ WebSocket            │ HTTP/REST    │ WebSocket
     │              │                      │              │
     │       ┌──────┴──────────────────────┴──────┐       │
     │       │       @forge/sdk + sdk-react       │       │
     │       │  (types, ApiClient, WSClient,      │       │
     │       │   AuthStore, queue/cache engines,  │       │
     │       │   chunked upload, adapter ifaces)  │       │
     │       └────────────────────────────────────┘       │
     ▼                                                    ▼
┌─────────────────────────────────────────────────────────────────────┐
│              C++ HTTP Server (from scratch)                          │
│                                                                      │
│  ┌─────────┐ ┌──────────┐ ┌───────────┐ ┌──────────┐ ┌────────────┐│
│  │TCP Layer│ │HTTP Parser│ │  Router   │ │WebSocket │ │PushService ││
│  │(epoll/  │ │(request/ │ │(REST API  │ │ Frame    │ │(Expo; FCM/ ││
│  │ kqueue) │ │ response)│ │ dispatch) │ │ Handler  │ │ APNs stubs)││
│  └─────────┘ └──────────┘ └───────────┘ └──────────┘ └────────────┘│
│                                                                      │
│  ┌──────────┐ ┌──────────┐ ┌───────────────────────────────────────┐│
│  │  Auth    │ │  File    │ │  Media Streaming                       ││
│  │ (JWT +   │ │ Storage  │ │  (range requests, chunked transfer)    ││
│  │ refresh) │ │ Manager  │ │                                        ││
│  └──────────┘ └──────────┘ └───────────────────────────────────────┘│
│                                                                      │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │           PostgreSQL (via libpq) — schema migrations 001–007      ││
│  └──────────────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────────────┘

Mobile push: Expo provider posts to `exp.host`, with batching/retry and
DeviceNotRegistered pruning. PushService is invoked only when the
WebSocket presence map says the recipient is currently offline.
```

---

## Technology Stack

| Layer | Technology |
|---|---|
| Server | C++ (C++20), raw POSIX sockets |
| Event loop | epoll (Linux) or kqueue (macOS) |
| Database | PostgreSQL via libpq |
| Web frontend | React 19 + Vite 7 + TypeScript ~5.9 |
| Mobile app | Expo SDK 54 (prebuilt Android), React Native 0.81, react-native-track-player |
| Shared TS | `@forge/sdk` (platform-neutral) + `@forge/sdk-react` (hooks/providers) |
| Styling | Tailwind CSS 4 (web), dark-first design |
| Media | HTML5 `<audio>` / `<video>` (web); `react-native-track-player` foreground service (mobile) |
| Push | Expo push (server → exp.host); APNs/FCM stubs in place |
| Build | CMake for C++ server, npm workspaces for TS (frontend, mobile, packages/*) |
| Hosting | Local machine / home server |

---

## Core Server Components

### TCP Connection Layer

- Raw socket creation, bind, listen, accept
- Non-blocking I/O with epoll (Linux) or kqueue (macOS)
- Connection pool management with configurable max connections
- Read/write buffering for partial sends and receives
- Graceful connection shutdown and timeout handling
- Keep-alive connection reuse (HTTP/1.1 default)

### HTTP Parser

- Parse request line: method, URI, HTTP version
- Header parsing with case-insensitive field names
- Body handling: Content-Length and chunked Transfer-Encoding
- URL decoding and query string parsing
- Multipart form data parsing (for file uploads)
- Request size limits and malformed request rejection

### Router

- Method-based routing (GET, POST, PUT, DELETE, PATCH)
- Path parameter extraction (`/api/users/:id`)
- Middleware chain (auth check, logging, CORS, rate limiting)
- Static file serving with MIME type detection
- SPA fallback (serve index.html for unmatched routes)

### HTTP Response Builder

- Status code and reason phrase
- Header management (Content-Type, Content-Length, Set-Cookie, etc.)
- Chunked transfer encoding for streaming responses
- Gzip/deflate compression (via zlib)
- Range request support (206 Partial Content) for media streaming
- CORS headers for cross-origin requests

### WebSocket Handler

- HTTP upgrade handshake (101 Switching Protocols)
- WebSocket frame parsing (opcode, masking, payload length, fragmentation)
- Ping/pong heartbeat for connection health
- Per-connection and broadcast message dispatch
- Channel/room abstraction for chat and notifications
- Binary frame support for potential future use

> **See also:** [websocket_protocol.md](websocket_protocol.md) for the full WebSocket protocol specification (all message types, fields, and directions).

---

## Application Features

### 1. Authentication & User Management

**Signup / Invite Flow:**
- Admin generates invite codes (single-use, expiration date)
- New user signs up with invite code, username, email, password
- Password hashing with Argon2 or bcrypt
- Email validation (format only — no email server needed for local deployment)

**Login / Session Management:**
- JWT-based authentication (access token + refresh token)
- Access token: short-lived (15 min), sent in Authorization header
- Refresh token: long-lived (7 days), stored in HttpOnly cookie
- Token refresh endpoint for seamless session extension
- Logout invalidates refresh token server-side

**User Roles:**
- Admin: full control, can invite users, manage permissions, view system stats
- Member: standard access, can upload files, create shares, use media player
- Guest: view-only access to shared content (stretch goal)

### 2. User Profiles

**Profile Data:**
- Display name, username, avatar (uploaded image with resize/crop)
- Text bio (markdown-rendered)
- Join date, last active timestamp
- Links (GitHub, website, social)

**Activity Feed:**
- Chronological list of user actions: file uploads, shares, project additions, messages
- Filterable by action type
- Paginated with infinite scroll

**Public Portfolio Page:**
- Customizable public-facing profile
- Selected projects showcased (see Project Showcase below)
- Shareable URL: `/u/{username}`

**Settings & Preferences:**
- Change password, update email
- Avatar upload
- Theme preference (dark/light, synced to frontend)
- Notification preferences (which events trigger WebSocket notifications)
- Privacy settings (activity visibility)

### 3. File Management System

**Upload / Download:**
- Multipart upload with progress tracking (frontend progress bar via XHR)
- Chunked upload for large files (multi-GB): client sends file in chunks, server reassembles
- Resumable uploads: if connection drops, client resumes from last confirmed chunk
- Download via standard HTTP with Content-Disposition header
- Direct download links (authenticated) and shareable links (token-based, expiring)

**File Storage:**
- Files stored on local filesystem in structured directory: `storage/{user_id}/{year}/{month}/`
- Metadata in PostgreSQL: filename, size, MIME type, hash (SHA-256), upload date, owner
- Deduplication by content hash (same file uploaded twice = one copy on disk)
- Thumbnail generation for images (via stb_image or similar)

**Shared Folders:**
- Users create folders and invite others with permission levels:
  - **View**: browse and download
  - **Edit**: upload, rename, move files within the folder
  - **Admin**: manage folder members, delete files, manage sub-folders
- Nested folder structure with breadcrumb navigation
- Folder-level activity log

**File Versioning:**
- Each upload to an existing filename creates a new version
- Version history: list all versions with timestamp, size, uploader
- Restore previous version (copies old version as new head)
- Configurable version retention (keep last N versions, or all)
- Diff view for text files (stretch goal)

### 4. Media Player

**Audio Playback:**
- Supported formats: MP3, FLAC, OGG, WAV, AAC
- Server-side: range request serving for seeking without full download
- Frontend: custom audio player component with waveform visualization (Web Audio API)
- Metadata extraction: ID3 tags (title, artist, album, cover art) parsed server-side and stored in DB
- Gapless playback between tracks (preload next track)

**Video Playback:**
- Supported formats: MP4 (H.264), WebM
- Range request streaming: video plays immediately, seeks without buffering entire file
- Adaptive quality (stretch goal — would require server-side transcoding)
- Fullscreen, picture-in-picture support via HTML5 video API
- Subtitle/caption support (.srt/.vtt files associated with video)

**Playlist System:**
- Create, edit, delete playlists
- Add files from file manager to playlist
- Drag-and-drop reordering
- Shared playlists (linked to permission system)
- Queue system: "play next" and "add to queue" independent of playlists
- Shuffle, repeat (all/one/off), crossfade between tracks

**Now Playing:**
- Persistent player bar at bottom of UI (doesn't interrupt navigation)
- Current track info, progress bar, volume control
- WebSocket broadcast: other users can see what you're listening to (optional, privacy toggle)

### 5. Project Showcase

**Project Entries:**
- Title, description (markdown), tags/categories
- Cover image or screenshot gallery
- Associated files: screenshots, videos, downloadable builds/binaries
- GitHub repository link
- README rendering: fetch and render README.md from linked GitHub repo (server-side fetch, cached)
- Live demo: iframe embedding for web-based projects (sandboxed)
- Creation date, last updated

**Display:**
- Grid/card layout on portfolio page
- Individual project detail page with full description, media gallery, downloads
- Filter by tag, sort by date
- Featured/pinned projects

### 6. Dashboard Home Page

**Widget System:**
- Grid-based layout with draggable, resizable widgets
- User-configurable: choose which widgets to display, arrange positions
- Widget state persisted per-user in database

**Built-in Widgets:**

| Widget | Data Source | Update Frequency |
|---|---|---|
| Weather | External API (Open-Meteo, no key) | Server-side fetch, cached 30 min |
| News / RSS | Configurable RSS feed URLs, parsed server-side | Server-side fetch, cached 1 hour |
| System Stats | Server CPU, memory, disk, uptime (from `/proc` on Linux) | Real-time via WebSocket, 5s interval |
| Recent Activity | Aggregated activity feed across all users | Real-time via WebSocket |
| Calendar / Events | User-created events stored in DB | Static fetch, WebSocket for new events |

**Weather Widget:**
- Current conditions, temperature, forecast
- Location configurable per user
- Server proxies API calls (keeps API key server-side)

**News / RSS Widget:**
- Users add RSS feed URLs in settings
- Server fetches, parses, and caches feeds
- Display: title, source, timestamp, link
- Mark as read functionality

**System Stats Widget:**
- Server hardware metrics: CPU usage, memory usage, disk usage, network throughput
- Server application metrics: active connections, requests/sec, WebSocket clients, uptime
- Historical graphs (last hour, last 24 hours) using in-memory ring buffer
- Real-time updates pushed via WebSocket

**Activity Widget:**
- Feed of the viewer's own actions; admins see a combined feed of all users' actions
- Filterable by user and action type
- Real-time updates via WebSocket

**Calendar Widget:**
- Monthly/weekly/daily views
- Create, edit, delete events
- Private to each user (events table; sharing was dropped)

### 7. Real-Time Chat

**Messaging System:**
- Direct messages (1-to-1)
- Group channels (persistent rooms)
- General channel (all users)
- WebSocket-based real-time delivery

**Message Features:**
- Text messages with markdown rendering
- File attachments (integrates with file manager)
- Link previews (server-side URL metadata fetch, Open Graph tags)
- Message editing and deletion
- Read receipts / typing indicators
- Message history with infinite scroll pagination

**Notifications:**
- WebSocket-delivered real-time notifications for:
  - New messages (with sender and preview)
  - File shared with you
  - New user joined (admin only)
  - System events (server restart, etc.)
- Notification preferences per event type
- Notification badge counts on nav items
- Toast/popup notifications in UI

### 8. Theming

- Dark and light theme with system-preference detection
- Toggle in UI header, preference saved per user
- CSS custom properties for theme values
- Smooth transition animation on toggle
- Consistent theming across all components including media player

- Since Phase 6 (2026-12-08): four palettes (Navy & Copper is the default; palettes are only ever added), five fonts (Inter, OpenDyslexic, Atkinson Hyperlegible, Lexend, device font) picked per device, all from `packages/forge-sdk/src/design/tokens.ts`

### 9. Hub: notes, inbox, tags, tokens (Forge v2, Dec 2026)

Spec: `docs/spec/` (Stages 0 to 5; the release record is `docs/spec/05-release.md`).

- Notes have a kind (note, idea, bookmark, how-to, config, report), a state (inbox, filed, archived), an optional link and project. Phone shares, web capture, the quick-notes widget and API tokens drop items into the **Inbox**; triage files or archives them.
- One tag system for notes and projects (per owner, case-insensitive); tag filters on web and phone; search filters notes by kind, state, tag and project with cursor paging.
- Automation briefs from the `automation` repo's `outputs/` are imported as report notes and read in a reading layout; "Today's brief" card on web and phone.
- Personal API tokens (`notes:read`, `inbox:write`) let Claude on homebox read notes and add to the inbox (`docs/claude-access.md`).

### 10. Phase 6 additions (Dec 2026)

Spec: `docs/spec/phase-6-next-version.md`.

- Look: centred login, brand art without brand words, header with the page name, chat grouped like a chat app (web and phone), users table, note cards, activity date ranges, "My day" column at 1536 px and wider.
- To-dos for every user (table `todos`); the automation owner's rows are synced both ways with the automation repo's `state/todos.json` in the background (`TodoSyncService`, one `scripts/todos.py apply` batch per sync, fix list 41).
- Exchange rates widget (Bank of Canada Valet, many currencies); add a project from GitHub by naming one repo.
- Calculator: own math engine in `packages/forge-sdk/src/math` (scientific, graphing on web and phone, statistics, matrices, solver, calculus, complex, exact math and symbolic integrals; more steps in progress).
- Assistant: full-page mode, per-user Claude budgets (admin 150 USD, others 10 USD, total 200 USD a month), usage page and widget, and skills for music, to-dos, rates, calculate, today's brief, projects and storage.

### 11. Fixes after launch (Dec 2026)

Built and merged fix-list items (PRs 111 to 117: Library links and script switch, to-do restore, LLM settings and skill routing, saved Assistant chats, calculator and other Assistant skills, bug audit) are recorded in `docs/fixes-2026-12.md`.

---

> **See also:** [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) for the full SQL migration implementing this schema, and [archive/architectural_concerns.md](archive/architectural_concerns.md) for schema-related concerns (storage quotas, full-text search columns).

## Database Schema (PostgreSQL)

```sql
-- Core
users (id, username, email, password_hash, display_name, bio, avatar_path,
       role, theme_pref, created_at, last_active, invited_by)
invite_codes (id, code, created_by, used_by, expires_at, created_at)
sessions (id, user_id, refresh_token_hash, expires_at, created_at)

-- Files
files (id, owner_id, filename, filepath, mime_type, size_bytes,
       content_hash, parent_version_id, created_at)
folders (id, owner_id, name, parent_folder_id, created_at)
folder_permissions (id, folder_id, user_id, permission_level)
file_folder_map (file_id, folder_id)

-- Media
media_metadata (id, file_id, title, artist, album, duration_seconds, 
                cover_art_path, codec, bitrate, extracted_at)
playlists (id, owner_id, name, is_shared, created_at, updated_at)
playlist_tracks (id, playlist_id, file_id, position)

-- Projects
projects (id, owner_id, title, description_md, cover_image_path,
          github_url, demo_url, is_featured, created_at, updated_at)
project_tags (project_id, tag)
project_files (id, project_id, file_id, file_type, display_order)
-- file_type: screenshot, video, binary, other

-- Dashboard
widget_configs (id, user_id, widget_type, position_x, position_y, 
                width, height, config_json)
rss_feeds (id, user_id, url, title, last_fetched)
-- (calendar events live in `events`/`event_reminders`, migrations 012-013;
--  the original calendar_events table was retired in 019)

-- Chat
chat_channels (id, name, type, created_by, created_at)
-- type: direct, group, general
channel_members (channel_id, user_id, joined_at)
messages (id, channel_id, sender_id, content, attachment_file_id,
          edited_at, deleted_at, created_at)
message_reads (channel_id, user_id, last_read_message_id)

-- Activity
activity_log (id, user_id, action_type, target_type, target_id, 
              metadata_json, created_at)
-- action_type: file_upload, file_share, project_create, message_send, etc.

-- Notifications
notifications (id, user_id, type, title, body, target_url, 
               is_read, created_at)
notification_preferences (user_id, event_type, enabled)
```

Hub and Phase 6 migrations (`server/src/db/migrations/`): 020 note kinds, states, link, source, project; 021 user delete rules; 022 per-owner tags and note tags (project tags moved onto them); 023 API tokens (hashed); 024 to-dos; 025 assistant usage.

---

## API Design (REST + WebSocket)

### REST Endpoints

```
Auth:
  POST   /api/auth/signup          — Register with invite code
  POST   /api/auth/login           — Login, receive JWT
  POST   /api/auth/refresh         — Refresh access token
  POST   /api/auth/logout          — Invalidate refresh token

Users:
  GET    /api/users/me             — Current user profile
  PUT    /api/users/me             — Update profile
  POST   /api/users/me/avatar      — Upload avatar
  GET    /api/users/:id            — View user profile
  GET    /api/users/:id/activity   — User activity feed

Invites (admin):
  POST   /api/invites              — Generate invite code
  GET    /api/invites              — List invite codes
  DELETE /api/invites/:id          — Revoke invite

Files:
  POST   /api/files/upload         — Upload file (multipart)
  POST   /api/files/upload/chunk   — Upload chunk (resumable)
  GET    /api/files/:id            — File metadata
  GET    /api/files/:id/download   — Download file (supports Range header)
  GET    /api/files/:id/versions   — Version history
  POST   /api/files/:id/restore    — Restore previous version
  DELETE /api/files/:id            — Delete file

Folders:
  POST   /api/folders              — Create folder
  GET    /api/folders/:id          — List folder contents
  PUT    /api/folders/:id          — Rename/move folder
  DELETE /api/folders/:id          — Delete folder
  POST   /api/folders/:id/share    — Share folder with user
  PUT    /api/folders/:id/permissions — Update user permissions

Media:
  GET    /api/media/:id/stream     — Stream media (range requests)
  GET    /api/media/:id/metadata   — Audio/video metadata + tags
  GET    /api/media/:id/cover      — Cover art / thumbnail image
  GET    /api/playlists            — List user playlists
  POST   /api/playlists            — Create playlist
  PUT    /api/playlists/:id        — Update playlist
  DELETE /api/playlists/:id        — Delete playlist
  POST   /api/playlists/:id/tracks — Add track to playlist
  DELETE /api/playlists/:id/tracks/:trackId — Remove track

Projects:
  GET    /api/projects             — List projects (filterable)
  POST   /api/projects             — Create project
  GET    /api/projects/:id         — Project detail
  PUT    /api/projects/:id         — Update project
  DELETE /api/projects/:id         — Delete project
  GET    /api/projects/:id/readme  — Fetch and render GitHub README

Dashboard:
  GET    /api/dashboard/widgets    — Get user widget layout
  PUT    /api/dashboard/widgets    — Save widget layout
  GET    /api/dashboard/weather    — Proxied weather data
  GET    /api/dashboard/rss        — Aggregated RSS feeds
  GET    /api/dashboard/stats      — Current system stats snapshot
  GET    /api/calendar/events      — List events
  POST   /api/calendar/events      — Create event

Chat:
  GET    /api/chat/channels        — List user's channels
  POST   /api/chat/channels        — Create channel
  GET    /api/chat/channels/:id    — Channel detail with members
  PUT    /api/chat/channels/:id    — Update channel (rename)
  DELETE /api/chat/channels/:id    — Delete channel
  GET    /api/chat/channels/:id/messages — Message history (paginated)
  POST   /api/chat/channels/:id/messages — Send message (fallback, prefer WS)
  PUT    /api/chat/channels/:id/messages/:msgId — Edit message
  DELETE /api/chat/channels/:id/messages/:msgId — Delete message
  POST   /api/chat/channels/:id/join    — Join channel
  POST   /api/chat/channels/:id/leave   — Leave channel
  GET    /api/chat/channels/:id/members — List members
  POST   /api/chat/channels/:id/read    — Mark messages read

Public:
  GET    /u/:username              — Public portfolio page (serves SPA)
```

> **See also:** [archive/api_specification.md](archive/api_specification.md) for the full REST API specification with request/response schemas and error codes.

### WebSocket Protocol

Single WebSocket connection per client at `/ws`, authenticated via JWT in initial handshake.

```json
// Client → Server
{"type": "chat:send", "channel": "ch_123", "content": "Hello!"}
{"type": "chat:typing", "channel": "ch_123"}
{"type": "chat:read", "channel": "ch_123", "message_id": "msg_456"}
{"type": "presence:heartbeat"}

// Server → Client
{"type": "chat:message", "channel": "ch_123", "sender": "user_1", "content": "Hello!", "id": "msg_789"}
{"type": "chat:typing", "channel": "ch_123", "user": "user_1"}
{"type": "notification", "title": "New file shared", "body": "Michael shared 'design.png'", "url": "/files/..."}
{"type": "stats:update", "cpu": 23.5, "memory": 61.2, "connections": 4}
{"type": "activity:new", "user": "user_1", "action": "file_upload", "target": "report.pdf"}
{"type": "presence:update", "user": "user_1", "status": "online"}
```

> **See also:** [websocket_protocol.md](websocket_protocol.md) for the full WebSocket protocol specification including connection lifecycle, reconnection, and rate limiting.

---

> **See also:** [archive/learning_roadmap.md](archive/learning_roadmap.md) for study prerequisites mapped to each phase below.

## Phase Breakdown

### Phase 1: TCP Server Foundation (Days 1–3)
**Goal:** Accept TCP connections, read bytes, send bytes back.

- Create socket, bind to port, listen
- Implement event loop with epoll (Linux) or kqueue (macOS)
- Accept connections, read data into per-connection buffers
- Handle partial reads/writes (non-blocking I/O)
- Echo server: send received bytes back to client
- Connection timeout: close idle connections after configurable period
- **Milestone:** `telnet localhost 8080` — type text, see it echoed back

**Key debugging:** Connections that hang, partial reads that split mid-line, buffer overflows on large inputs.

### Phase 2: HTTP Parser (Days 3–6)
**Goal:** Parse raw bytes into structured HTTP requests, send proper HTTP responses.

- Parse request line: `GET /path HTTP/1.1\r\n`
- Parse headers into key-value map (case-insensitive keys)
- Handle Content-Length body reading
- Build HTTP response: status line, headers, body
- Serve a hardcoded HTML page
- Serve static files from a directory with correct MIME types
- Handle 404, 400 (malformed), 405 (method not allowed)
- **Milestone:** Open `http://localhost:8080` in a browser, see a webpage

**Key debugging:** `\r\n` vs `\n` inconsistencies, header parsing edge cases, MIME type detection, partial request reads that split across multiple recv() calls.

### Phase 3: Router & Middleware (Days 6–8)
**Goal:** Clean request routing with middleware pipeline.

- Path matching with parameter extraction (`/api/users/:id`)
- Method-based dispatch
- Middleware chain: each middleware can modify request/response or short-circuit
- Implement: request logging, CORS headers, request timing
- JSON request body parsing and response serialization
- SPA fallback: unmatched routes serve index.html
- **Milestone:** Multiple API endpoints returning JSON, static file serving, SPA routing all working

### Phase 4: Database & Auth (Days 8–13)
**Goal:** PostgreSQL integration, user registration, JWT authentication.

- Integrate libpq for PostgreSQL connection
- Connection pooling (maintain N persistent connections)
- Schema migration system (versioned SQL files, run on startup)
- Implement password hashing (Argon2 via libsodium, or bcrypt)
- JWT creation and validation (HS256, using a C++ JWT library or manual implementation)
- Signup endpoint: validate invite code, hash password, create user
- Login endpoint: verify password, issue access + refresh tokens
- Auth middleware: extract and validate JWT from Authorization header
- Refresh endpoint: issue new access token from valid refresh token
- **Milestone:** Register a user, log in, access a protected endpoint, get rejected without token

**Key debugging:** Token expiration edge cases, refresh token rotation, concurrent requests with expiring tokens.

### Phase 5: React Frontend Setup (Days 13–16)
**Goal:** React SPA communicating with the C++ API.

- Vite project setup with React and Tailwind CSS
- Build output served by C++ server as static files
- API client module with JWT handling (attach to requests, auto-refresh on 401)
- Auth pages: login, signup (with invite code field)
- App shell: navigation bar, routing (React Router), auth state
- Dark/light theme toggle using CSS custom properties and Tailwind's dark mode
- Mobile-responsive layout (hamburger nav, responsive grid)
- **Milestone:** Full auth flow working through the custom server — signup, login, see a dashboard skeleton

### Phase 6: User Profiles (Days 16–20)
**Goal:** Complete profile system with avatars and activity.

- Profile page: display name, bio (markdown rendered), avatar, links
- Profile edit page: update bio, links, display name
- Avatar upload: multipart form handling in C++ server, image stored on disk, path in DB
- Avatar resize/crop (server-side using stb_image_resize or similar)
- Activity feed: log user actions to activity_log table, paginated API endpoint
- Activity feed component with infinite scroll
- Public portfolio page at `/u/{username}` (accessible without auth)
- User settings page: password change, email update, theme preference, notification prefs
- **Milestone:** Complete profile pages, avatars displaying, activity feed populating

### Phase 7: File Management (Days 20–28)
**Goal:** Upload, download, organize, share, and version files.

- **Upload pipeline:**
  - Simple upload: multipart form data parsed as it arrives, the file part streamed to a temp file in 64 KB writes (no whole-body buffer)
  - Chunked upload: client sends file in 5MB chunks, server reassembles
  - Resumable upload: server tracks received chunks, client queries progress on reconnect
  - Progress tracking: frontend shows upload percentage
  - SHA-256 hash computation on upload for deduplication
- **Download pipeline:**
  - Content-Disposition header for filename
  - Range request support (for media streaming and download resumption)
  - Authenticated download URLs
  - Shareable links: token-based URLs with optional expiration
- **Folder system:**
  - CRUD operations on folders, nested structure
  - File browser UI: grid/list view, breadcrumb navigation
  - Drag-and-drop file organization
  - Share folder with users, assign permission levels
  - Permission checks on all file/folder operations
- **Versioning:**
  - New upload to existing path creates new version
  - Version history panel in file detail view
  - Restore previous version
- **Milestone:** Upload a 2GB video, download it, share a folder with another user who can browse and download

**Key debugging:** Chunked upload reassembly, partial uploads on connection drop, range request byte arithmetic, permission inheritance in nested folders, deduplication edge cases.

### Phase 8: Media Player (Days 28–36)
**Goal:** Stream audio and video with playlist management.

- **Server-side:**
  - Range request handling optimized for streaming (proper 206 responses)
  - Media metadata extraction: parse ID3 tags (audio), container metadata (video)
  - Store metadata in DB, serve via API
  - Thumbnail/cover art extraction and caching
- **Frontend audio player:**
  - Persistent player bar (bottom of page, survives navigation)
  - Play/pause, seek, volume, progress bar
  - Waveform visualization (Web Audio API + canvas)
  - Album art display from extracted metadata
  - Keyboard shortcuts (space = play/pause, arrows = seek)
- **Frontend video player:**
  - Custom controls over HTML5 video element
  - Fullscreen, picture-in-picture
  - Subtitle rendering (.vtt support)
- **Playlist system:**
  - Create, edit, reorder (drag-and-drop), delete playlists
  - Queue: separate from playlist, "play next" / "add to queue"
  - Shuffle, repeat modes (off, all, one)
  - Crossfade between audio tracks (Web Audio API gain nodes)
- **Now playing broadcast:**
  - WebSocket message broadcasting current track
  - Optional: other users see what you're playing on your profile
- **Milestone:** Stream a FLAC album with gapless playback, watch a video with seeking, manage playlists

**Key debugging:** Range request arithmetic for seeking (off-by-one on byte ranges), audio gapless crossfade timing, large video seeking performance, memory management when streaming multi-GB files (must not buffer entire file in server memory).

### Phase 9: WebSocket Layer & Chat (Days 36–42)
**Goal:** Real-time communication — chat, notifications, live updates.

- **WebSocket implementation:**
  - HTTP upgrade handshake
  - Frame parsing: opcodes (text, binary, ping, pong, close), masking, fragmentation
  - Ping/pong heartbeat (server sends ping every 30s, close connection on missed pong)
  - Per-connection message queue for backpressure
- **Chat system:**
  - Channel management: create direct message, group channel, general channel
  - Message persistence in PostgreSQL
  - Real-time delivery via WebSocket
  - Message history: paginated REST endpoint for scrollback
  - Typing indicators (WebSocket broadcast to channel members)
  - Read receipts (track last read message per user per channel)
  - Message editing and deletion (soft delete)
  - File attachments: reference files from file manager
  - Link preview: server fetches Open Graph metadata, returns preview card data
- **Notifications:**
  - Server-side notification generation on events (file shared, new message, etc.)
  - WebSocket delivery to connected clients
  - Notification preferences: per-event-type enable/disable
  - Unread badge counts pushed via WebSocket
  - Toast notifications in frontend UI
- **Presence:**
  - Track online/offline status via WebSocket connection state
  - Last seen timestamp updated on disconnect
  - Presence list visible in chat sidebar
- **Milestone:** Real-time chat with another user, see typing indicators, receive notifications when files are shared, see who's online

**Key debugging:** WebSocket frame masking (client-to-server must be masked), connection state management when client disconnects ungracefully, message ordering under concurrent sends, notification deduplication.

### Phase 10: Project Showcase (Days 42–47)
**Goal:** Portfolio pages displaying completed projects.

- **Project CRUD:**
  - Create/edit project: title, markdown description, tags, GitHub URL, demo URL
  - Cover image upload (reuses file upload pipeline)
  - Screenshot gallery: upload multiple images, reorder
  - Video attachment for demo recordings
  - Binary/build file attachment with download links
- **GitHub integration:**
  - Server-side fetch of README.md from GitHub API (authenticated if private repos)
  - Markdown rendering in frontend
  - Cache README with configurable TTL
  - Display repo stats (stars, language, last commit) from GitHub API
- **Live demos:**
  - Iframe embedding for web-based projects
  - Sandboxed via iframe sandbox attribute
  - Configurable iframe dimensions
- **Portfolio display:**
  - Card grid layout with cover images
  - Filter by tag, sort by date or featured status
  - Pin/feature projects
  - Individual project detail page
  - Integration with public profile page (`/u/{username}`)
- **Milestone:** Portfolio page showing multiple projects with README rendering, screenshot galleries, and a live demo iframe

### Phase 11: Dashboard & Widgets (Days 47–54)
**Goal:** Customizable home page with live data widgets.

- **Widget framework:**
  - Grid layout system (CSS Grid or a React grid library)
  - Drag-and-drop positioning and resizing
  - Widget state persistence: position, size, config stored per-user
  - Widget add/remove panel
- **Weather widget:**
  - Server-side proxy to the Open-Meteo API (geocoding + forecast, no key)
  - Cache responses (30 min TTL)
  - Display: current temp, conditions, 5-day forecast
  - Location configurable in user settings
- **News / RSS widget:**
  - Users configure RSS feed URLs in settings
  - Server-side feed fetching, parsing (XML), and caching
  - Display: headline, source, timestamp, link
  - Mark as read
- **System stats widget:**
  - Server reads from /proc (Linux): CPU usage, memory, disk, network
  - Application metrics: connection count, request rate, WebSocket clients, uptime
  - Push updates via WebSocket (5s interval)
  - Historical graph: ring buffer of last 1 hour / 24 hours, rendered as sparkline charts
- **Activity widget:**
  - Aggregated feed from all users
  - Real-time updates via WebSocket
  - Filterable by user and event type
- **Calendar widget:**
  - Month/week/day view toggle
  - Create, edit, delete events
  - Private to each user (sharing and colours were dropped in migration 019)
  - Click-to-create on date
- **Milestone:** Personalized dashboard with live system stats, weather, news feeds, and activity — all updating in real time

### Phase 12: Performance, Security & Polish (Days 54–62)
**Goal:** Harden the server, optimize for real-world usage.

- **Performance:**
  - Response compression (gzip/deflate via zlib)
  - Static file caching: ETag and If-None-Match (304 Not Modified)
  - Database query optimization: add indices, analyze slow queries
  - Connection pool tuning
  - Load testing: use wrk or ab to find bottleneck at 100 / 1,000 / 10,000 concurrent connections
  - Memory profiling: ensure multi-GB file streaming doesn't consume proportional server memory
- **Security:**
  - Input validation and sanitization on all endpoints
  - SQL injection prevention (parameterized queries only)
  - XSS prevention: sanitize markdown output, Content-Security-Policy headers
  - Rate limiting: per-IP and per-user request limits
  - File upload validation: MIME type checking, size limits, path traversal prevention
  - HTTPS support (TLS via OpenSSL) or reverse proxy behind nginx for TLS termination
- **Reliability:**
  - Graceful shutdown: finish in-flight requests, close connections cleanly
  - Signal handling (SIGTERM, SIGINT)
  - Structured logging (JSON logs with request ID, timing, status)
  - Error recovery: individual request failures don't crash the server
- **Milestone:** Server handles 1,000+ concurrent connections, survives malformed inputs, logs are useful for debugging

---

> **See also:** [archive/architectural_concerns.md](archive/architectural_concerns.md) for logging, monitoring, and observability architecture decisions.

## Debugging & Observability Toolkit

Build these into the server early:

- **Request logger middleware** — Log every request: method, path, status, response time, client IP
- **Connection tracker** — Live count of open TCP connections, WebSocket connections
- **Slow query log** — Log database queries exceeding a threshold
- **Memory monitor** — Track allocations for file streaming, connection buffers
- **WebSocket frame inspector** — Debug log for WS frame types, sizes, masking
- **System stats endpoint** — `/api/debug/stats` returning server internals (auth-protected)
- **Load test scripts** — wrk / ab scripts for benchmarking common endpoints

---

> **See also:** [archive/architectural_concerns.md](archive/architectural_concerns.md) for error handling architecture and defensive coding patterns.

## Common Bugs and What They Look Like

| Symptom | Likely Cause |
|---|---|
| Browser shows partial page then hangs | Content-Length header doesn't match actual body size |
| Large file upload fails at ~1GB | Server buffering entire file in memory instead of streaming to disk |
| Video seeking jumps to wrong position | Range request byte offset calculation is off-by-one |
| WebSocket messages arrive corrupted | Frame masking not applied/removed correctly |
| Server crashes under load | File descriptor leak (connections not closed), or OOM from buffer growth |
| Chat messages arrive out of order | No sequence numbering, relying on arrival order over WebSocket |
| Auth works then randomly fails | JWT clock skew, or refresh token race condition with concurrent requests |
| Second user can't see shared folder | Permission check queries wrong table or wrong join |
| Dashboard freezes browser tab | System stats WebSocket sending too frequently, React re-rendering entire tree |
| Gzip response garbles in browser | Compression applied to already-compressed content (images, videos) |
| Static files stale after rebuild | ETag/cache headers too aggressive, browser serving old bundle |

---

> **See also:** [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) for step-by-step creation of this directory structure with all stub files.

## Directory Structure

```
project-root/
├── server/                     # C++ HTTP server
│   ├── CMakeLists.txt
│   ├── src/
│   │   ├── main.cpp
│   │   ├── core/
│   │   │   ├── Server.cpp/h          # TCP listener, event loop
│   │   │   ├── Connection.cpp/h      # Per-connection state and buffers
│   │   │   ├── HttpParser.cpp/h      # Request parsing
│   │   │   ├── HttpResponse.cpp/h    # Response building
│   │   │   ├── Router.cpp/h          # Route matching and dispatch
│   │   │   ├── Middleware.cpp/h      # Middleware chain
│   │   │   └── WebSocket.cpp/h       # WS handshake, framing, dispatch
│   │   ├── auth/
│   │   │   ├── AuthService.cpp/h     # JWT, password hashing, sessions
│   │   │   └── AuthMiddleware.cpp/h  # Token validation middleware
│   │   ├── api/
│   │   │   ├── UserController.cpp/h
│   │   │   ├── FileController.cpp/h
│   │   │   ├── MediaController.cpp/h
│   │   │   ├── ChatController.cpp/h
│   │   │   ├── ProjectController.cpp/h
│   │   │   ├── DashboardController.cpp/h
│   │   │   └── InviteController.cpp/h
│   │   ├── services/
│   │   │   ├── FileService.cpp/h     # Upload, download, versioning logic
│   │   │   ├── MediaService.cpp/h    # Metadata extraction, streaming
│   │   │   ├── ChatService.cpp/h     # Message persistence, channel mgmt
│   │   │   ├── NotificationService.cpp/h
│   │   │   ├── RSSService.cpp/h      # Feed fetching and parsing
│   │   │   ├── WeatherService.cpp/h  # API proxy with caching
│   │   │   └── SystemStatsService.cpp/h
│   │   ├── db/
│   │   │   ├── Database.cpp/h        # PostgreSQL connection pool
│   │   │   ├── Migrations.cpp/h      # Schema migration runner
│   │   │   └── migrations/           # Versioned .sql files
│   │   └── util/
│   │       ├── Json.cpp/h            # JSON parse/serialize
│   │       ├── Crypto.cpp/h          # Hashing, JWT, token generation
│   │       ├── FileUtil.cpp/h        # MIME detection, path handling
│   │       └── Logger.cpp/h          # Structured logging
│   ├── tests/
│   └── storage/                # Uploaded file storage (gitignored)
│
├── frontend/                   # React SPA
│   ├── package.json
│   ├── vite.config.ts
│   ├── tailwind.config.js
│   ├── src/
│   │   ├── main.tsx
│   │   ├── App.tsx
│   │   ├── api/               # API client, auth token handling
│   │   ├── components/
│   │   │   ├── layout/        # NavBar, Sidebar, AppShell
│   │   │   ├── auth/          # LoginForm, SignupForm
│   │   │   ├── profile/       # ProfilePage, ProfileEditor, Avatar
│   │   │   ├── files/         # FileBrowser, UploadModal, ShareDialog
│   │   │   ├── media/         # AudioPlayer, VideoPlayer, Playlist, NowPlaying
│   │   │   ├── chat/          # ChannelList, MessageList, MessageInput
│   │   │   ├── projects/      # ProjectCard, ProjectDetail, ProjectEditor
│   │   │   ├── dashboard/     # WidgetGrid, WeatherWidget, StatsWidget, etc.
│   │   │   └── common/        # Button, Modal, InfiniteScroll, ThemeToggle
│   │   ├── hooks/             # useAuth, useWebSocket, useMediaPlayer, etc.
│   │   ├── context/           # AuthContext, ThemeContext, PlayerContext
│   │   └── pages/             # Route-level page components
│   └── public/
│
├── docs/                      # Project documentation
│   ├── API.md
│   ├── ARCHITECTURE.md
│   └── DEPLOYMENT.md
│
└── scripts/
    ├── setup.sh               # Install dependencies, init DB
    ├── dev.sh                 # Start server + frontend dev server
    └── loadtest.sh            # wrk/ab benchmark scripts
```

---

> **See also:** [library_evaluation.md](library_evaluation.md) for build-vs-buy rationale behind each dependency choice.

## Dependencies

### C++ Server
| Library | Purpose |
|---|---|
| libpq | PostgreSQL client library |
| zlib | Gzip/deflate compression |
| libsodium | Argon2 password hashing, crypto utilities |
| stb_image / stb_image_resize | Image processing for avatars/thumbnails |
| nlohmann/json or rapidjson | JSON parsing and serialization |
| (optional) OpenSSL | TLS/HTTPS support |

### React Frontend
| Library | Purpose |
|---|---|
| react-router-dom | Client-side routing |
| tailwindcss | Styling with dark mode support |
| react-grid-layout | Dashboard widget grid |
| react-markdown | Markdown rendering (bios, project descriptions, chat) |
| wavesurfer.js | Audio waveform visualization |
| react-beautiful-dnd | Drag-and-drop (playlists, widgets) |
| date-fns | Date formatting |
| lucide-react | Icon set |

---

## Stretch Goals

- **HTTPS native support** — TLS termination in the C++ server via OpenSSL (or use nginx reverse proxy)
- **Server-side transcoding** — Convert uploaded videos to web-friendly formats (FFmpeg integration)
- **Full-text search** — PostgreSQL full-text search across files, messages, projects
- **Mobile app** — React Native client consuming the same REST API
- ~~**Backup system**~~ — DONE 2026-06-11: nightly pg_dump + restic to local and B2 repos, see [backups.md](backups.md)
- **Plugin/extension system** — Custom widgets loadable at runtime
- **Federation** — Connect multiple instances for friends running their own servers
- **End-to-end encrypted chat** — Implement key exchange for private messages
- **Collaborative text editing** — Real-time shared documents using CRDTs or OT

---

## Related Documents

| Document | Relationship |
|---|---|
| [archive/api_specification.md](archive/api_specification.md) | Full REST API spec expanding the API Design summary |
| [websocket_protocol.md](websocket_protocol.md) | Full WebSocket protocol spec expanding the WebSocket Protocol summary |
| [library_evaluation.md](library_evaluation.md) | Build-vs-buy rationale for each dependency in the Dependencies section |
| [archive/learning_roadmap.md](archive/learning_roadmap.md) | Study prerequisites for each Phase Breakdown phase |
| [archive/phase0_bootstrap.md](archive/phase0_bootstrap.md) | Bootstrap guide implementing the directory structure and dependencies |
| [archive/architectural_concerns.md](archive/architectural_concerns.md) | Infrastructure, security, and performance concerns for every phase |
| [testing.md](testing.md) | Single source of truth for testing: every suite, the live observation harness, and the session protocol |
| [manual_testing.md](manual_testing.md) | Server REST + WebSocket manual-test runbook (curl recipes, seed/cleanup flows) |
| [archive/regression-test-2026-08-23.md](archive/regression-test-2026-08-23.md) | Current green baseline (server 680/2643; SDK 304, sdk-react 52, frontend 36, mobile 244) and the Calendar verification record |
| [handoff-YYYY-MM-DD.md](archive/handoff-2026-06-15.md) | Per-session handoffs (latest: `handoff-2026-06-15.md`) |