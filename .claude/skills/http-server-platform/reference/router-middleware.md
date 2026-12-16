# Router & Middleware Reference

## Router Class

```cpp
class Router {
public:
    using Handler = std::function<void(RequestContext&)>;
    using MiddlewareFn = std::function<void(RequestContext&, std::function<void(RequestContext&)>)>;

    // Route registration
    void get(const std::string& pattern, Handler handler) {
        addRoute("GET", pattern, {}, std::move(handler));
    }
    void post(const std::string& pattern, Handler handler) {
        addRoute("POST", pattern, {}, std::move(handler));
    }
    void put(const std::string& pattern, Handler handler) {
        addRoute("PUT", pattern, {}, std::move(handler));
    }
    void del(const std::string& pattern, Handler handler) {
        addRoute("DELETE", pattern, {}, std::move(handler));
    }
    void patch(const std::string& pattern, Handler handler) {
        addRoute("PATCH", pattern, {}, std::move(handler));
    }

    // Route registration with per-route middleware
    void get(const std::string& pattern, MiddlewareFn mw, Handler handler) {
        addRoute("GET", pattern, {std::move(mw)}, std::move(handler));
    }
    void post(const std::string& pattern, MiddlewareFn mw, Handler handler) {
        addRoute("POST", pattern, {std::move(mw)}, std::move(handler));
    }
    // ... same for put, del, patch

    // Route registration with multiple per-route middleware
    void post(const std::string& pattern, std::vector<MiddlewareFn> mws, Handler handler) {
        addRoute("POST", pattern, std::move(mws), std::move(handler));
    }

    // Route groups with shared prefix and middleware
    class RouteGroup {
    public:
        RouteGroup(Router& router, std::string prefix, std::vector<MiddlewareFn> middleware)
            : router_(router), prefix_(std::move(prefix)), middleware_(std::move(middleware)) {}

        void get(const std::string& pattern, Handler handler) {
            router_.addRoute("GET", prefix_ + pattern, middleware_, std::move(handler));
        }
        void post(const std::string& pattern, Handler handler) {
            router_.addRoute("POST", prefix_ + pattern, middleware_, std::move(handler));
        }
        void put(const std::string& pattern, Handler handler) {
            router_.addRoute("PUT", prefix_ + pattern, middleware_, std::move(handler));
        }
        void del(const std::string& pattern, Handler handler) {
            router_.addRoute("DELETE", prefix_ + pattern, middleware_, std::move(handler));
        }
        void patch(const std::string& pattern, Handler handler) {
            router_.addRoute("PATCH", prefix_ + pattern, middleware_, std::move(handler));
        }

    private:
        Router& router_;
        std::string prefix_;
        std::vector<MiddlewareFn> middleware_;
    };

    RouteGroup group(const std::string& prefix, std::vector<MiddlewareFn> middleware = {}) {
        return RouteGroup(*this, prefix, std::move(middleware));
    }

    // Global middleware (runs on every request, in order added)
    void use(MiddlewareFn middleware) {
        globalMiddleware_.push_back(std::move(middleware));
    }

    // Dispatch a request
    void dispatch(RequestContext& ctx) {
        // Try to match a route
        for (auto& route : routes_) {
            if (route.method == ctx.request.method && matchPath(route.pattern, ctx.request.path, ctx.pathParams)) {
                // Build middleware chain: global → route-specific → handler
                auto chain = buildChain(route);
                chain(ctx);
                return;
            }
        }

        // No route matched
        ctx.respond(HttpResponse::notFound("No route matches " + ctx.request.method + " " + ctx.request.path));
    }

private:
    struct Route {
        std::string method;
        std::string pattern;
        std::vector<MiddlewareFn> middleware;
        Handler handler;
    };

    std::vector<Route> routes_;
    std::vector<MiddlewareFn> globalMiddleware_;

    void addRoute(std::string method, std::string pattern,
                  std::vector<MiddlewareFn> middleware, Handler handler) {
        routes_.push_back({std::move(method), std::move(pattern),
                           std::move(middleware), std::move(handler)});
    }

    // Build the full middleware chain for a matched route
    std::function<void(RequestContext&)> buildChain(const Route& route) {
        // Start with the handler
        std::function<void(RequestContext&)> chain = route.handler;

        // Wrap with route middleware (reverse order)
        for (auto it = route.middleware.rbegin(); it != route.middleware.rend(); ++it) {
            auto mw = *it;
            auto next = chain;
            chain = [mw, next](RequestContext& ctx) {
                mw(ctx, next);
            };
        }

        // Wrap with global middleware (reverse order)
        for (auto it = globalMiddleware_.rbegin(); it != globalMiddleware_.rend(); ++it) {
            auto mw = *it;
            auto next = chain;
            chain = [mw, next](RequestContext& ctx) {
                mw(ctx, next);
            };
        }

        return chain;
    }

    // Match a pattern like "/api/users/:id" against a path like "/api/users/5"
    bool matchPath(const std::string& pattern, const std::string& path,
                   std::unordered_map<std::string, std::string>& params) {
        params.clear();
        auto patternParts = split(pattern, '/');
        auto pathParts = split(path, '/');

        if (patternParts.size() != pathParts.size()) return false;

        for (size_t i = 0; i < patternParts.size(); ++i) {
            if (patternParts[i].empty() && pathParts[i].empty()) continue;
            if (patternParts[i][0] == ':') {
                // Path parameter
                params[patternParts[i].substr(1)] = pathParts[i];
            } else if (patternParts[i] != pathParts[i]) {
                return false;
            }
        }
        return true;
    }
};
```

## Path Parameter Extraction

Pattern `/api/users/:id/files/:fileId` matching path `/api/users/5/files/42`:

```cpp
ctx.pathParams["id"]     // "5"
ctx.pathParams["fileId"] // "42"
```

Parameters are always strings. Controllers must parse to int/etc:

```cpp
void UserController::getUser(RequestContext& ctx) {
    int userId;
    try {
        userId = std::stoi(ctx.pathParams.at("id"));
    } catch (...) {
        ctx.respond(HttpResponse::badRequest("Invalid user ID"));
        return;
    }
    // ...
}
```

## Complete Route Table

### Auth Routes
```
POST   /api/auth/signup                    — Register with invite code
POST   /api/auth/login                     — Login, receive JWT + refresh cookie
POST   /api/auth/refresh                   — Refresh access token from cookie
POST   /api/auth/logout                    — Invalidate refresh token
```

### User Routes (require auth)
```
GET    /api/users/me                       — Current user profile
PUT    /api/users/me                       — Update own profile
POST   /api/users/me/avatar                — Upload avatar image
GET    /api/users/:id                      — View user profile
GET    /api/users/:id/activity             — User activity feed (paginated)
```

### Invite Routes (require auth + admin)
```
POST   /api/invites                        — Generate invite code
GET    /api/invites                        — List all invite codes
DELETE /api/invites/:id                    — Revoke invite code
```

### File Routes (require auth)
```
POST   /api/files/upload                   — Upload file (multipart)
POST   /api/files/upload/init              — Init chunked upload (returns uploadId)
POST   /api/files/upload/chunk             — Upload single chunk
POST   /api/files/upload/complete          — Complete chunked upload (reassemble)
GET    /api/files/upload/:uploadId/status   — Resumable upload status
GET    /api/files/:id                      — File metadata
GET    /api/files/:id/download             — Download file (supports Range)
GET    /api/files/:id/versions             — Version history
POST   /api/files/:id/restore              — Restore previous version
DELETE /api/files/:id                      — Delete file (soft)
```

### Folder Routes (require auth)
```
POST   /api/folders                        — Create folder
GET    /api/folders/:id                    — List folder contents
PUT    /api/folders/:id                    — Rename/move folder
DELETE /api/folders/:id                    — Delete folder
POST   /api/folders/:id/share              — Share folder with user
PUT    /api/folders/:id/permissions         — Update user permissions
```

### Media Routes (require auth)
```
GET    /api/media/:id/stream               — Stream media file (range requests)
GET    /api/media/:id/metadata             — Audio/video metadata + tags
GET    /api/playlists                      — List user's playlists
POST   /api/playlists                      — Create playlist
GET    /api/playlists/:id                  — Get playlist with tracks
PUT    /api/playlists/:id                  — Update playlist (name, reorder)
DELETE /api/playlists/:id                  — Delete playlist
POST   /api/playlists/:id/tracks           — Add track to playlist
DELETE /api/playlists/:id/tracks/:trackId  — Remove track from playlist
PUT    /api/playlists/:id/tracks           — Reorder tracks
```

### Project Routes (require auth)
```
GET    /api/projects                       — List projects (filterable by tag)
POST   /api/projects                       — Create project
GET    /api/projects/:id                   — Project detail
PUT    /api/projects/:id                   — Update project
DELETE /api/projects/:id                   — Delete project
GET    /api/projects/:id/readme            — Fetch GitHub README (cached)
POST   /api/projects/:id/files             — Attach file to project
DELETE /api/projects/:id/files/:fileId     — Remove file from project
```

### Dashboard Routes (require auth)
```
GET    /api/dashboard/widgets              — Get user's widget layout
PUT    /api/dashboard/widgets              — Save widget layout
GET    /api/dashboard/weather              — Proxied weather data
GET    /api/dashboard/rss                  — Aggregated RSS feeds
GET    /api/dashboard/stats                — Current system stats snapshot
POST   /api/dashboard/rss/feeds            — Add RSS feed URL
DELETE /api/dashboard/rss/feeds/:id        — Remove RSS feed
```

### Calendar Routes (require auth)
```
GET    /api/calendar/events                — List events (date range)
POST   /api/calendar/events                — Create event
PUT    /api/calendar/events/:id            — Update event
DELETE /api/calendar/events/:id            — Delete event
```

### Chat Routes (require auth)
```
GET    /api/chat/channels                  — List user's channels
POST   /api/chat/channels                  — Create channel (group or direct)
GET    /api/chat/channels/:id              — Channel details + members
GET    /api/chat/channels/:id/messages     — Message history (cursor paginated)
POST   /api/chat/channels/:id/messages     — Send message (REST fallback)
PUT    /api/chat/messages/:id              — Edit message
DELETE /api/chat/messages/:id              — Delete message (soft)
POST   /api/chat/channels/:id/read         — Mark messages as read
POST   /api/chat/channels/:id/members      — Add members to channel
```

### Notification Routes (require auth)
```
GET    /api/notifications                  — List notifications (paginated)
GET    /api/notifications/unread-count     — Unread badge count
POST   /api/notifications/:id/read         — Mark notification as read
POST   /api/notifications/read-all         — Mark all as read
GET    /api/notifications/preferences      — Get notification preferences
PUT    /api/notifications/preferences      — Update preferences
```

### Public Routes (no auth)
```
GET    /u/:username                        — Public portfolio (SPA fallback)
GET    /api/public/users/:username         — Public profile data
GET    /api/public/users/:username/projects — Public project list
```

### WebSocket
```
GET    /ws                                 — WebSocket upgrade (auth via query token)
```

## RequestContext Struct

```cpp
struct RequestContext {
    // The parsed HTTP request
    HttpRequest& request;

    // The connection (for sending response)
    Connection& connection;

    // Path parameters extracted by router
    std::unordered_map<std::string, std::string> pathParams;

    // Auth context (set by auth middleware)
    int userId = 0;
    std::string userRole;

    // Request metadata
    std::string requestId;
    std::chrono::steady_clock::time_point startTime;

    // Response headers set by middleware (merged into final response)
    std::unordered_map<std::string, std::string> responseHeaders;

    // Send response to the client
    void respond(HttpResponse response) {
        // Merge middleware-set headers
        for (auto& [key, value] : responseHeaders) {
            if (response.headers.find(key) == response.headers.end()) {
                response.headers[key] = value;
            }
        }
        // Add standard headers
        response.headers["X-Request-Id"] = requestId;
        connection.sendResponse(std::move(response));
    }

    // Helpers
    nlohmann::json jsonBody() const {
        return nlohmann::json::parse(request.body);
    }

    std::string queryParam(const std::string& key, const std::string& defaultValue = "") const {
        auto it = request.queryParams.find(key);
        return it != request.queryParams.end() ? it->second : defaultValue;
    }

    int queryParamInt(const std::string& key, int defaultValue = 0) const {
        auto val = queryParam(key);
        if (val.empty()) return defaultValue;
        try { return std::stoi(val); } catch (...) { return defaultValue; }
    }
};
```

## Middleware Signature

```cpp
using MiddlewareNext = std::function<void(RequestContext&)>;
using MiddlewareFn = std::function<void(RequestContext&, MiddlewareNext)>;
```

A middleware can:
1. **Pass through:** Call `next(ctx)` to continue to the next middleware/handler.
2. **Short-circuit:** Call `ctx.respond(...)` without calling `next` to stop the chain.
3. **Modify request:** Set fields on `ctx` before calling `next`.
4. **Modify response:** Set `ctx.responseHeaders` before or after calling `next`.
5. **Wrap execution:** Do work before and after `next` (e.g., timing).

## Built-in Middleware Implementations

### Logging Middleware

```cpp
void LoggingMiddleware(RequestContext& ctx, MiddlewareNext next) {
    auto start = std::chrono::steady_clock::now();

    next(ctx);

    auto end = std::chrono::steady_clock::now();
    auto durationMs = std::chrono::duration<double, std::milli>(end - start).count();

    Logger::info("Request completed", {
        {"request_id", ctx.requestId},
        {"method", ctx.request.method},
        {"path", ctx.request.path},
        {"status", ctx.connection.lastResponseStatus},
        {"duration_ms", durationMs},
        {"user_id", ctx.userId},
        {"ip", ctx.connection.remoteAddr}
    });
}
```

### CORS Middleware

```cpp
void CorsMiddleware(RequestContext& ctx, MiddlewareNext next) {
    ctx.responseHeaders["Access-Control-Allow-Origin"] = "*"; // Or specific origin
    ctx.responseHeaders["Access-Control-Allow-Credentials"] = "true";
    ctx.responseHeaders["Access-Control-Expose-Headers"] = "Content-Range, Accept-Ranges, X-Request-Id";

    if (ctx.request.method == "OPTIONS") {
        HttpResponse res;
        res.statusCode = 204;
        res.statusText = "No Content";
        res.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, PATCH, OPTIONS";
        res.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
        res.headers["Access-Control-Max-Age"] = "86400";
        res.headers["Content-Length"] = "0";
        ctx.respond(std::move(res));
        return; // Short-circuit — don't call next
    }

    next(ctx);
}
```

### Auth Middleware

```cpp
void AuthMiddleware(RequestContext& ctx, MiddlewareNext next) {
    auto authHeader = ctx.request.getHeader("authorization");
    if (authHeader.empty() || authHeader.substr(0, 7) != "Bearer ") {
        ctx.respond(HttpResponse::unauthorized("Missing or invalid Authorization header"));
        return;
    }

    auto token = authHeader.substr(7);
    auto claims = AuthService::validateJwt(token);
    if (!claims) {
        ctx.respond(HttpResponse::unauthorized(claims.error()));
        return;
    }

    ctx.userId = claims.value().userId;
    ctx.userRole = claims.value().role;
    next(ctx);
}
```

### Admin Check Middleware

```cpp
void AdminMiddleware(RequestContext& ctx, MiddlewareNext next) {
    // Must be placed AFTER AuthMiddleware in the chain
    if (ctx.userRole != "admin") {
        ctx.respond(HttpResponse::forbidden("Admin access required"));
        return;
    }
    next(ctx);
}
```

### Rate Limiting Middleware

Token bucket algorithm per IP/user:

```cpp
class RateLimiter {
public:
    RateLimiter(int maxRequests, int windowSeconds)
        : maxTokens_(maxRequests), refillRate_(maxRequests / static_cast<double>(windowSeconds)) {}

    bool allow(const std::string& key) {
        std::lock_guard<std::mutex> lock(mutex_);
        auto now = std::chrono::steady_clock::now();
        auto& bucket = buckets_[key];

        // Refill tokens based on elapsed time
        auto elapsed = std::chrono::duration<double>(now - bucket.lastRefill).count();
        bucket.tokens = std::min(static_cast<double>(maxTokens_),
                                  bucket.tokens + elapsed * refillRate_);
        bucket.lastRefill = now;

        if (bucket.tokens >= 1.0) {
            bucket.tokens -= 1.0;
            return true;
        }
        return false;
    }

private:
    struct Bucket {
        double tokens = 0;
        std::chrono::steady_clock::time_point lastRefill = std::chrono::steady_clock::now();
    };

    int maxTokens_;
    double refillRate_;
    std::unordered_map<std::string, Bucket> buckets_;
    std::mutex mutex_;
};

void RateLimitMiddleware(RequestContext& ctx, MiddlewareNext next) {
    static RateLimiter limiter(120, 60); // 120 requests per minute

    std::string key = ctx.userId > 0 ? "user:" + std::to_string(ctx.userId)
                                       : "ip:" + ctx.connection.remoteAddr;

    if (!limiter.allow(key)) {
        ctx.respond(HttpResponse::rateLimited());
        return;
    }

    next(ctx);
}
```

## Global Middleware Order

Applied to every request, in this order:

```cpp
// In Server setup
router.use(LoggingMiddleware);      // 1. Log every request with timing
router.use(CorsMiddleware);         // 2. CORS headers + preflight handling
router.use(RateLimitMiddleware);    // 3. Rate limiting before any processing
```

Route-specific middleware is applied after global middleware:

```cpp
// Auth required
auto auth = AuthMiddleware;
auto admin = [](RequestContext& ctx, MiddlewareNext next) {
    AuthMiddleware(ctx, [&](RequestContext& ctx2) {
        AdminMiddleware(ctx2, next);
    });
};

// Public routes (no additional middleware)
router.post("/api/auth/signup", [&](RequestContext& ctx) { authController.signup(ctx); });
router.post("/api/auth/login", [&](RequestContext& ctx) { authController.login(ctx); });

// Authenticated routes
router.get("/api/users/me", auth, [&](RequestContext& ctx) { userController.getMe(ctx); });
router.put("/api/users/me", auth, [&](RequestContext& ctx) { userController.updateMe(ctx); });

// Admin-only routes
router.post("/api/invites", admin, [&](RequestContext& ctx) { inviteController.create(ctx); });
router.get("/api/invites", admin, [&](RequestContext& ctx) { inviteController.list(ctx); });

// Or using route groups
auto apiAuth = router.group("/api", {auth});
apiAuth.get("/users/me", [&](RequestContext& ctx) { userController.getMe(ctx); });
apiAuth.post("/files/upload", [&](RequestContext& ctx) { fileController.upload(ctx); });

auto apiAdmin = router.group("/api", {admin});
apiAdmin.post("/invites", [&](RequestContext& ctx) { inviteController.create(ctx); });
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| OPTIONS request returns 404 | CORS middleware not handling preflight | Check for `OPTIONS` method and short-circuit with 204 |
| Auth middleware runs on public routes | Auth middleware added globally instead of per-route | Use per-route middleware, not `router.use()` for auth |
| Path params empty in handler | Route pattern doesn't match (e.g., wrong prefix) | Log the pattern and path being matched; check for typos |
| Middleware order issues | Auth middleware after admin middleware | Auth must run before admin (admin checks `ctx.userRole` set by auth) |
| Rate limiter too aggressive | Using IP-based limiting behind reverse proxy | Use `X-Forwarded-For` header when behind proxy, or user-based limiting |
| Route not found for valid paths | Routes added after server starts accepting connections | Register all routes before starting the event loop |
| Wrong route matched | Ambiguous patterns: `/api/users/me` vs `/api/users/:id` | Register specific routes before parameterized ones |
