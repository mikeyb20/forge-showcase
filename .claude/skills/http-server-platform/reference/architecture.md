# Architecture Reference

## Directory Structure

```
project-root/
├── .claude/skills/http-server-platform/   # Skill documentation (this)
├── server/                                # C++ HTTP server
│   ├── CMakeLists.txt                     # Build configuration
│   ├── src/
│   │   ├── main.cpp                       # Entry point: parse config, init DB, start server
│   │   ├── core/                          # Networking & HTTP protocol (zero business logic)
│   │   │   ├── Server.cpp/h               # TCP listener, epoll event loop, accept connections
│   │   │   ├── Connection.cpp/h           # Per-connection state: fd, buffers, parse state, auth
│   │   │   ├── HttpParser.cpp/h           # Incremental HTTP request parser (handles partial reads)
│   │   │   ├── HttpResponse.cpp/h         # Response builder: status, headers, body, streaming
│   │   │   ├── Router.cpp/h               # Route matching, path params, middleware chain dispatch
│   │   │   ├── Middleware.cpp/h            # Middleware types and chain runner
│   │   │   └── WebSocket.cpp/h            # WS upgrade, frame parse/build, manager, heartbeat
│   │   ├── auth/                          # Authentication subsystem
│   │   │   ├── AuthService.cpp/h          # JWT create/validate, Argon2 hash, session CRUD
│   │   │   └── AuthMiddleware.cpp/h       # Extract token from header, validate, set userId/role
│   │   ├── api/                           # Controllers: HTTP ↔ service translation
│   │   │   ├── UserController.cpp/h       # Profile CRUD, avatar upload, activity feed
│   │   │   ├── FileController.cpp/h       # Upload (simple/chunked/resumable), download, share
│   │   │   ├── MediaController.cpp/h      # Stream, metadata, playlists
│   │   │   ├── ChatController.cpp/h       # Channels, message history (REST fallback)
│   │   │   ├── ProjectController.cpp/h    # Project CRUD, README fetch, portfolio
│   │   │   ├── DashboardController.cpp/h  # Widget config, weather proxy, RSS, stats snapshot
│   │   │   └── InviteController.cpp/h     # Invite code generation, listing, revocation
│   │   ├── services/                      # Business logic (no HTTP awareness)
│   │   │   ├── FileService.cpp/h          # Upload pipeline, hashing, dedup, versioning, perms
│   │   │   ├── MediaService.cpp/h         # Metadata extraction (ID3), streaming setup
│   │   │   ├── ChatService.cpp/h          # Channel management, message persistence, read receipts
│   │   │   ├── NotificationService.cpp/h  # Create, deliver, preferences, badge counts
│   │   │   ├── RSSService.cpp/h           # Feed fetching, XML parsing, caching
│   │   │   ├── WeatherService.cpp/h       # API proxy with 30-min cache
│   │   │   └── SystemStatsService.cpp/h   # /proc reading, ring buffer history, metrics
│   │   ├── db/                            # Database layer
│   │   │   ├── Database.cpp/h             # Connection pool (libpq), query helpers, transactions
│   │   │   ├── Migrations.cpp/h           # Schema migration runner (numbered SQL files)
│   │   │   └── migrations/               # Versioned .sql files (001_initial_schema.sql, etc.)
│   │   │       ├── 001_initial_schema.sql
│   │   │       └── ...
│   │   └── util/                          # Shared utilities
│   │       ├── Json.cpp/h                 # JSON parse/serialize (wraps nlohmann/json)
│   │       ├── Crypto.cpp/h              # SHA-256, HMAC-SHA256, random token generation
│   │       ├── FileUtil.cpp/h            # MIME detection, path sanitization, file existence
│   │       └── Logger.cpp/h              # Structured JSON logging with context
│   ├── tests/                             # Unit and integration tests
│   │   ├── test_http_parser.cpp
│   │   ├── test_router.cpp
│   │   ├── test_websocket.cpp
│   │   ├── test_auth.cpp
│   │   ├── test_file_service.cpp
│   │   └── test_media.cpp
│   ├── config/
│   │   └── server.conf                    # Server configuration file
│   └── storage/                           # Uploaded file storage (gitignored)
│       └── {user_id}/{year}/{month}/      # Per-user, date-organized
├── frontend/                              # React SPA
│   ├── package.json
│   ├── vite.config.ts                     # Vite 7 + @tailwindcss/vite plugin
│   ├── tsconfig.json
│   ├── index.html
│   ├── src/
│   │   ├── main.tsx                       # React entry point
│   │   ├── App.tsx                        # Router, context providers, layout
│   │   ├── api/                           # API client and feature-specific API modules
│   │   │   ├── client.ts                  # Base ApiClient: fetch wrapper, auth, refresh
│   │   │   ├── auth.ts                    # login, signup, refresh, logout
│   │   │   ├── users.ts                   # profile CRUD, avatar, activity
│   │   │   ├── files.ts                   # upload, download, folders, share, versions
│   │   │   ├── media.ts                   # stream URLs, metadata, playlists
│   │   │   ├── chat.ts                    # channels, message history
│   │   │   ├── projects.ts               # project CRUD, README
│   │   │   └── dashboard.ts              # widgets, weather, RSS, stats, calendar
│   │   ├── components/
│   │   │   ├── layout/                    # NavBar, Sidebar, AppShell, PlayerBar
│   │   │   ├── auth/                      # LoginForm, SignupForm
│   │   │   ├── profile/                   # ProfilePage, ProfileEditor, AvatarUpload
│   │   │   ├── files/                     # FileBrowser, UploadModal, ShareDialog, VersionHistory
│   │   │   ├── media/                     # AudioPlayer, VideoPlayer, Playlist, NowPlayingBar
│   │   │   ├── chat/                      # ChannelList, MessageList, MessageInput, TypingIndicator
│   │   │   ├── projects/                  # ProjectCard, ProjectDetail, ProjectEditor
│   │   │   ├── dashboard/                 # WidgetGrid, WeatherWidget, StatsWidget, RSSWidget, etc.
│   │   │   └── common/                    # Button, Modal, InfiniteScroll, ThemeToggle, Spinner
│   │   ├── hooks/                         # Custom React hooks
│   │   │   ├── useAuth.ts                 # Auth state access from context
│   │   │   ├── useWebSocket.ts            # WS connect, subscribe, reconnect
│   │   │   ├── useMediaPlayer.ts          # Player state access from context
│   │   │   ├── useInfiniteScroll.ts       # Cursor-based pagination with intersection observer
│   │   │   └── useTheme.ts               # Theme state access from context
│   │   ├── context/                       # React Context providers
│   │   │   ├── AuthContext.tsx            # Auth state, login/logout/refresh actions
│   │   │   ├── ThemeContext.tsx           # Dark/light/system, persisted
│   │   │   ├── PlayerContext.tsx          # Now playing, queue, playback state
│   │   │   └── WebSocketContext.tsx       # WS connection, message routing
│   │   ├── pages/                         # Route-level page components
│   │   │   ├── DashboardPage.tsx
│   │   │   ├── ProfilePage.tsx
│   │   │   ├── FilesPage.tsx
│   │   │   ├── MediaPage.tsx
│   │   │   ├── ChatPage.tsx
│   │   │   ├── ProjectsPage.tsx
│   │   │   ├── SettingsPage.tsx
│   │   │   └── PublicPortfolioPage.tsx
│   │   └── types/                         # TypeScript type definitions
│   │       ├── api.ts                     # API request/response types
│   │       ├── models.ts                  # Domain model interfaces
│   │       └── websocket.ts              # WS message type definitions
│   └── public/                            # Static assets
├── docs/                                  # Project documentation
│   ├── API.md
│   ├── ARCHITECTURE.md
│   └── DEPLOYMENT.md
└── scripts/
    ├── setup.sh                           # Install deps, create DB, build server, npm install
    ├── dev.sh                             # Start server + Vite dev server, cleanup on exit
    └── loadtest.sh                        # wrk/ab benchmark scripts
```

## Naming Conventions

### C++ (Server)

| Element | Convention | Example |
|---|---|---|
| Files | PascalCase | `HttpParser.cpp`, `HttpParser.h` |
| Classes | PascalCase | `HttpParser`, `ConnectionManager` |
| Methods | camelCase | `parseRequestLine()`, `getHeaderValue()` |
| Member variables | camelCase with trailing underscore | `readBuffer_`, `connectionPool_` |
| Constants | UPPER_SNAKE_CASE | `MAX_HEADER_SIZE`, `DEFAULT_PORT` |
| Enums | PascalCase type, PascalCase values | `enum class ParseState { RequestLine, Headers, Body }` |
| Namespaces | lowercase | `namespace forge { }` |
| Local variables | camelCase | `contentLength`, `headerName` |
| Template params | PascalCase single letter or word | `template<typename T>` |

### TypeScript/React (Frontend)

| Element | Convention | Example |
|---|---|---|
| Files (components) | PascalCase | `LoginForm.tsx`, `NavBar.tsx` |
| Files (non-components) | camelCase | `client.ts`, `useAuth.ts` |
| Components | PascalCase | `function LoginForm()` |
| Hooks | camelCase with `use` prefix | `useAuth()`, `useWebSocket()` |
| Interfaces/Types | PascalCase | `interface User`, `type AuthState` |
| Variables/functions | camelCase | `const accessToken`, `function handleSubmit()` |
| Constants | UPPER_SNAKE_CASE | `const API_BASE_URL` |
| CSS classes | kebab-case (Tailwind) | `bg-gray-900 text-white` |
| Context | PascalCase + Context | `AuthContext`, `ThemeContext` |

## Code Style

### Header Ordering (C++)

```cpp
// 1. Corresponding header (for .cpp files)
#include "HttpParser.h"

// 2. C standard library
#include <cstring>
#include <cstdint>

// 3. C++ standard library
#include <string>
#include <vector>
#include <optional>
#include <unordered_map>

// 4. System/POSIX headers
#include <sys/socket.h>
#include <sys/epoll.h>
#include <unistd.h>

// 5. Third-party libraries
#include <libpq-fe.h>
#include <nlohmann/json.hpp>

// 6. Project headers
#include "core/Connection.h"
#include "util/Logger.h"
```

### RAII Pattern

Every resource acquisition must be paired with automatic release:

```cpp
// File descriptor wrapper
class FileDescriptor {
public:
    explicit FileDescriptor(int fd) : fd_(fd) {}
    ~FileDescriptor() { if (fd_ >= 0) ::close(fd_); }
    FileDescriptor(FileDescriptor&& other) noexcept : fd_(other.fd_) { other.fd_ = -1; }
    FileDescriptor& operator=(FileDescriptor&& other) noexcept {
        if (this != &other) { if (fd_ >= 0) ::close(fd_); fd_ = other.fd_; other.fd_ = -1; }
        return *this;
    }
    FileDescriptor(const FileDescriptor&) = delete;
    FileDescriptor& operator=(const FileDescriptor&) = delete;
    int get() const { return fd_; }
    int release() { int fd = fd_; fd_ = -1; return fd; }
private:
    int fd_;
};

// Database connection guard
class ConnectionGuard {
public:
    ConnectionGuard(Database& pool) : pool_(pool), conn_(pool.acquire()) {}
    ~ConnectionGuard() { pool_.release(conn_); }
    PGconn* get() { return conn_; }
private:
    Database& pool_;
    PGconn* conn_;
};
```

### Result<T> Pattern

Functions that can fail return `Result<T>` instead of throwing:

```cpp
template<typename T>
class Result {
public:
    static Result ok(T value) { return Result(std::move(value)); }
    static Result err(std::string error) { return Result(std::move(error)); }

    bool isOk() const { return hasValue_; }
    bool isErr() const { return !hasValue_; }
    const T& value() const { return value_; }
    T&& takeValue() { return std::move(value_); }
    const std::string& error() const { return error_; }

    explicit operator bool() const { return hasValue_; }

private:
    Result(T value) : value_(std::move(value)), hasValue_(true) {}
    Result(std::string error) : error_(std::move(error)), hasValue_(false) {}

    T value_{};
    std::string error_;
    bool hasValue_;
};

// Specialization for void results
template<>
class Result<void> {
public:
    static Result ok() { return Result(true); }
    static Result err(std::string error) { return Result(std::move(error)); }
    bool isOk() const { return ok_; }
    bool isErr() const { return !ok_; }
    const std::string& error() const { return error_; }
    explicit operator bool() const { return ok_; }
private:
    Result(bool ok) : ok_(ok) {}
    Result(std::string error) : error_(std::move(error)), ok_(false) {}
    std::string error_;
    bool ok_;
};
```

### Error Handling Pattern

Controllers catch service errors and map to HTTP status:

```cpp
// Service layer: returns Result<T>, no HTTP awareness
Result<User> UserService::getById(int id) {
    auto row = db_.queryOne("SELECT * FROM users WHERE id = $1", {std::to_string(id)});
    if (!row) return Result<User>::err("User not found");
    return Result<User>::ok(User::fromRow(*row));
}

// Controller layer: maps Result to HTTP response
void UserController::getUser(RequestContext& ctx) {
    int id = std::stoi(ctx.pathParams.at("id"));
    auto result = userService_.getById(id);
    if (!result) {
        ctx.respond(HttpResponse::notFound(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().toJson()));
}
```

## Logging Pattern

Structured JSON logging with categories, file output, and filtering:

```cpp
class Logger {
public:
    enum class Level { DEBUG, INFO, WARN, ERROR };

    // Category-aware API (preferred)
    static void debug(const std::string& category, const std::string& msg,
                      const nlohmann::json& ctx = {});
    static void info(const std::string& category, const std::string& msg,
                     const nlohmann::json& ctx = {});
    static void warn(const std::string& category, const std::string& msg,
                     const nlohmann::json& ctx = {});
    static void error(const std::string& category, const std::string& msg,
                      const nlohmann::json& ctx = {});

    // Legacy API (defaults to category "general")
    static void debug(const std::string& msg, const nlohmann::json& ctx = {});
    // ...
};

// Categories: "http", "auth", "db", "file", "general"
// Config: log_categories=all (or CSV: "auth,db")
//         log_file=./logs/forge.log (optional)

// Usage — always include request_id when ctx is available
Logger::info("auth", "User logged in", {
    {"request_id", ctx.requestId},
    {"user_id", userId}
});

Logger::warn("db", "Slow query", {
    {"sql", sql.substr(0, 200)},
    {"duration_ms", elapsed}
});
```

> **NOTE:** When calling category-aware methods with two string literals and no
> JSON context, pass `{}` as the third argument to avoid overload ambiguity:
> `Logger::info("auth", "Session revoked", {});`

**What to Log:**
- **DO log:** request_id, user_id, action outcomes, error messages, durations
- **NEVER log:** passwords, JWT tokens, email addresses, full SQL params (may contain PII)
- **Level guide:** DEBUG = tracing flow, INFO = significant events, WARN = recoverable problems, ERROR = failures needing attention

## Configuration File Format

`server/config/server.conf` — key=value with comments:

```ini
# Server
port=8080
host=0.0.0.0
max_connections=1024
connection_timeout_seconds=60
worker_threads=4

# Static files
static_root=../frontend/dist
spa_fallback=true

# Database
db_host=localhost
db_port=5432
db_name=forge
db_user=forge
db_password=forge_dev_password
db_pool_size=10

# Auth
jwt_secret=CHANGE_THIS_IN_PRODUCTION
jwt_expiry_seconds=900
refresh_expiry_seconds=604800

# Storage
storage_root=./storage
max_upload_size_bytes=10737418240
chunk_size_bytes=5242880

# Rate limiting
rate_limit_requests_per_minute=120
rate_limit_burst=20

# Logging
log_level=info
log_slow_query_ms=100

# External APIs (weather: Open-Meteo, no key)
weather_cache_ttl_seconds=1800
```

Config parser:

```cpp
class Config {
public:
    static Config load(const std::string& path) {
        Config config;
        std::ifstream file(path);
        std::string line;
        while (std::getline(file, line)) {
            // Strip comments and whitespace
            auto commentPos = line.find('#');
            if (commentPos != std::string::npos) line = line.substr(0, commentPos);
            auto eqPos = line.find('=');
            if (eqPos == std::string::npos) continue;
            auto key = trim(line.substr(0, eqPos));
            auto value = trim(line.substr(eqPos + 1));
            if (!key.empty()) config.values_[key] = value;
        }
        return config;
    }

    std::string get(const std::string& key, const std::string& defaultValue = "") const;
    int getInt(const std::string& key, int defaultValue = 0) const;
    bool getBool(const std::string& key, bool defaultValue = false) const;

private:
    std::unordered_map<std::string, std::string> values_;
};
```

## Concurrency Model

**Single-threaded epoll event loop + thread pool for blocking operations.**

```
Main Thread (Event Loop):
    ├── epoll_wait() for socket events
    ├── Accept new connections
    ├── Read data from ready sockets → parse HTTP → route
    ├── For non-blocking handlers: execute inline, write response
    └── For blocking handlers: dispatch to thread pool

Thread Pool (N worker threads):
    ├── Database queries (libpq is not async-safe for concurrent use on one conn)
    ├── File I/O (disk reads for streaming, uploads)
    ├── External API calls (weather, RSS, GitHub)
    └── CPU-intensive work (Argon2 hashing, SHA-256 on large files)
```

Key rules:
- **Never block the event loop.** Any operation that might take >1ms goes to the thread pool.
- **Connections are owned by the event loop thread.** Thread pool tasks post results back to the event loop via a pipe/eventfd.
- **Database connections are pooled and thread-safe.** Each worker checks out a connection, uses it, returns it.
- **WebSocket broadcasts from the event loop thread only.** Thread pool tasks queue messages, event loop drains and sends.

```cpp
class ThreadPool {
public:
    explicit ThreadPool(size_t numThreads);
    ~ThreadPool();

    // Submit work, callback runs on event loop thread via eventfd
    template<typename F, typename Callback>
    void submit(F&& work, Callback&& onComplete);

private:
    std::vector<std::thread> workers_;
    std::queue<std::function<void()>> tasks_;
    std::mutex mutex_;
    std::condition_variable cv_;
    bool shutdown_ = false;
    int eventFd_; // Used to wake up epoll when work completes
};
```

## Common Pitfalls

- **Forgetting to handle EAGAIN/EWOULDBLOCK on non-blocking sockets.** These are not errors — they mean "try again later." Re-arm epoll.
- **Not handling partial writes.** `send()` may write fewer bytes than requested. Track write offset, re-arm for EPOLLOUT.
- **Accessing connection after close.** If a connection is closed in one handler, other queued handlers for that FD must not run. Use generation counters.
- **Thread pool tasks capturing raw pointers.** The connection may be closed before the task completes. Capture by value or use shared_ptr.
- **Forgetting CORS preflight.** Browsers send OPTIONS before cross-origin POST/PUT/DELETE. The CORS middleware must handle this.
- **Modifying shared state from thread pool.** Only the event loop thread modifies connection state. Thread pool tasks return results via callback.
