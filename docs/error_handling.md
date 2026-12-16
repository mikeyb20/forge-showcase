# Error Handling

How errors flow from the C++ service layer through HTTP to the React frontend, and how they're displayed to the user.

> **Updated 2026-04-18:** All services now return `SvcResult<T>` (i.e. `Result<T, ServiceError>`) with typed error codes. The old `Result<T, std::string>` + substring-matching pattern in controllers has been removed. See `server/src/util/ServiceError.h` and `server/src/util/Result.h`.

---

## Error Flow Diagram

```
┌─────────────┐    SvcResult<T>   ┌──────────────┐    HTTP JSON     ┌───────────┐    ApiError     ┌───────────┐
│   Service   │ ───────────────→  │  Controller  │ ──────────────→  │ ApiClient │ ──────────────→ │ Component │
│  (C++ svc)  │  .isErr()         │  (C++ api)   │  status + body   │  (TS)     │  throw          │  (React)  │
└─────────────┘  ServiceError     └──────────────┘  mapServiceError └───────────┘                 └───────────┘
                                                                                                      │
                                                                              ┌───────────────────────┼───────────────────┐
                                                                              │                       │                   │
                                                                         Toast (transient)    Inline (validation)   Error Boundary
                                                                                                                    (crash)
```

---

## C++ `Result<T, E>` and `ServiceError`

`Result<T, E>` is the generic error-or-value type in `server/src/util/Result.h` — templated on the error type with `E` defaulting to `std::string` for backward compatibility. Service code uses the `SvcResult<T>` alias (`Result<T, ServiceError>`):

```cpp
template<typename T, typename E = std::string>
class Result {
public:
    static Result ok(T value);
    static Result err(E error);

    bool isOk() const;
    bool isErr() const;
    const T& value() const;
    T&& takeValue();
    const E& error() const;

    explicit operator bool() const;
};

// Alias in ServiceError.h:
template<typename T>
using SvcResult = Result<T, ServiceError>;

// Void specialization for operations with no return value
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

**Usage in services:** factory methods on `ServiceError` produce typed errors:

```cpp
SvcResult<User> UserService::getById(int id) {
    auto row = db_.queryOne("SELECT * FROM users WHERE id = $1", {std::to_string(id)});
    if (!row) return SvcResult<User>::err(ServiceError::notFound("User not found"));
    return SvcResult<User>::ok(User::fromRow(*row));
}
```

Factory methods: `notFound`, `forbidden`, `badRequest`, `conflict`, `tooManyRequests`, `badGateway`, `serviceUnavailable`, `internal`.

---

## Controller → HTTP Status Mapping

Controllers delegate translation to a single shared helper — `forge::mapServiceError(const ServiceError&)` in `server/src/core/Middleware.h`:

```cpp
void ProjectController::get(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    auto result = projectService_.getProject(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}
```

### HTTP Status Mapping Table

The mapping is authoritative and enforced by the `ErrorCode` enum in `ServiceError.h` — controllers never manually pick a status for service-returned errors:

| `ErrorCode` | HTTP Status | Typical Use |
|---|---|---|
| `BadRequest` | `400` | Malformed request, missing required fields, invalid field values |
| `Forbidden` | `403` | Valid auth but insufficient permissions (not owner, wrong role) |
| `NotFound` | `404` | Resource doesn't exist or user has no access to know it exists |
| `Conflict` | `409` | Unique constraint violation (duplicate playlist track, project file, etc.) |
| `TooManyRequests` | `429` | Rate-limited (adds `Retry-After` header) |
| `BadGateway` | `502` | External API failure (RSS fetch, GitHub, weather) |
| `ServiceUnavailable` | `503` | Optional subsystem disabled (stats not available) |
| `Internal` | `500` | Unexpected server error (DB failure, transaction rollback) |

Auth-specific statuses (`401 Unauthorized`, `413 Payload Too Large`) are emitted directly by middleware, not via `ServiceError`.

### Standard Error Response Format

All error responses return a simple JSON body:

```json
{"error": "User not found"}
```

Request correlation is via the `X-Request-ID` response header (generated per-request). There is no `request_id` or `error_code` field in the body — the HTTP status code carries the category.

### HttpResponse Helper Methods

```cpp
class HttpResponse {
public:
    // Success responses
    static HttpResponse ok(const nlohmann::json& body);           // 200
    static HttpResponse created(const nlohmann::json& body);      // 201
    static HttpResponse noContent();                               // 204

    // Error responses — all produce {"error": code, "message": msg, "request_id": id}
    static HttpResponse badRequest(const std::string& message);    // 400, "validation_error"
    static HttpResponse unauthorized(const std::string& message);  // 401, "unauthorized"
    static HttpResponse forbidden(const std::string& message);     // 403, "forbidden"
    static HttpResponse notFound(const std::string& message);      // 404, "not_found"
    static HttpResponse conflict(const std::string& message);      // 409, "conflict"
    static HttpResponse rateLimited(int retryAfterSeconds);        // 429, "rate_limited"
    static HttpResponse internalError(const std::string& message); // 500, "internal_error"
    static HttpResponse badGateway(const std::string& message);    // 502, "bad_gateway"
};
```

---

## Frontend Error Handling

### ApiClient Error Extraction

The `ApiClient` class (see `frontend.md`) throws `ApiError` for non-2xx responses:

```typescript
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public errorCode?: string,
    public requestId?: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Inside ApiClient.request():
if (!response.ok) {
  const body = await response.json().catch(() => ({ error: response.statusText }));
  throw new ApiError(
    response.status,
    body.message || response.statusText,
    body.error,
    body.request_id
  );
}
```

### Three Display Strategies

#### 1. Toast Notifications (Transient Errors)

For non-recoverable errors from user actions (upload failure, server errors, network issues). Auto-dismiss after 5 seconds.

**When to use:** Failed API calls that aren't related to form validation.

```typescript
// Example: file deletion
async function handleDelete(fileId: number) {
  try {
    await filesApi.deleteFile(fileId);
    toast.success('File deleted');
  } catch (err) {
    if (err instanceof ApiError) {
      toast.error(err.message);  // "Forbidden: you don't own this file"
    } else {
      toast.error('Something went wrong. Please try again.');
    }
  }
}
```

**Toast context pattern:**

```typescript
interface Toast {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  message: string;
  duration?: number;  // ms, default 5000
}

interface ToastContextValue {
  toasts: Toast[];
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
  warning: (message: string) => void;
  dismiss: (id: string) => void;
}
```

#### 2. Inline Validation (Form Errors)

For `400 validation_error` responses. Show errors next to the relevant form field.

**When to use:** Form submissions that return validation errors.

```typescript
// Example: profile update form
async function handleSubmit(data: ProfileFormData) {
  try {
    await usersApi.updateProfile(data);
    toast.success('Profile updated');
  } catch (err) {
    if (err instanceof ApiError && err.status === 400) {
      // Map server error to form field
      setFieldError('email', err.message);  // "Email is already taken"
    } else if (err instanceof ApiError && err.status === 409) {
      setFieldError('username', err.message);
    } else {
      toast.error('Failed to update profile');
    }
  }
}
```

**Inline error display:**

```tsx
<div>
  <label className="block text-sm font-medium text-text-secondary mb-1">Email</label>
  <input
    className={`w-full bg-surface-tertiary border rounded-md px-3 py-2
                ${fieldError ? 'border-error' : 'border-border-default'}
                focus:outline-none focus:border-border-focus`}
    value={email}
    onChange={handleChange}
  />
  {fieldError && (
    <p className="mt-1 text-sm text-error">{fieldError}</p>
  )}
</div>
```

#### 3. Error Boundaries (Crash Recovery)

For unhandled exceptions that would crash the React tree. Catches rendering errors and shows a fallback UI.

**When to use:** Wraps major sections of the app. Never let the whole app crash.

```typescript
class ErrorBoundary extends React.Component<
  { children: React.ReactNode; fallback?: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  state = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Error boundary caught:', error, errorInfo);
    // Could report to logging endpoint
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback || (
        <div className="flex flex-col items-center justify-center p-8 text-center">
          <p className="text-lg font-medium text-text-primary mb-2">
            Something went wrong
          </p>
          <p className="text-sm text-text-secondary mb-4">
            This section encountered an error.
          </p>
          <button
            className="bg-accent hover:bg-accent-hover text-white px-4 py-2 rounded-md"
            onClick={() => this.setState({ hasError: false, error: null })}
          >
            Try Again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
```

**Placement:**

```tsx
// App.tsx — wrap each major section
<ErrorBoundary>
  <Routes>
    <Route path="/files/*" element={
      <ErrorBoundary>
        <FilesPage />
      </ErrorBoundary>
    } />
    {/* ... other routes */}
  </Routes>
</ErrorBoundary>
```

---

## Special Error Cases

### 401 Auto-Refresh

When `ApiClient` receives a 401, it automatically attempts a token refresh before throwing. If refresh also fails (session expired), the error propagates and `AuthContext` logs the user out:

```typescript
// In AuthContext or a top-level useEffect
useEffect(() => {
  const handleAuthError = (event: CustomEvent<ApiError>) => {
    if (event.detail.status === 401) {
      logout();  // Clear auth state, redirect to /login
    }
  };
  window.addEventListener('auth:error', handleAuthError as EventListener);
  return () => window.removeEventListener('auth:error', handleAuthError as EventListener);
}, []);
```

### 429 Rate Limited

Show a toast with the retry duration:

```typescript
if (err instanceof ApiError && err.status === 429) {
  toast.warning(`Too many requests. Try again in ${err.retryAfter} seconds.`);
}
```

### Network Errors

Fetch failures (no internet, server down) are not `ApiError` — they're `TypeError`. Handle separately:

```typescript
catch (err) {
  if (err instanceof ApiError) {
    toast.error(err.message);
  } else {
    toast.error('Network error. Check your connection.');
  }
}
```

### WebSocket Errors

WebSocket message errors are sent as `{"type": "error", "message": "..."}`. The `useWebSocket` hook dispatches these to a handler:

```typescript
ws.subscribe('error', (data) => {
  toast.error(data.message);
});
```

---

## Error Logging

### Server-Side

Errors are logged with structured JSON via `Logger`:

```cpp
Logger::error("File upload failed", {
    {"user_id", userId},
    {"error", result.error()},
    {"request_id", ctx.requestId},
    {"filename", filename}
});
```

### Client-Side

Console errors for development. In production, could POST to `/api/v1/errors` (not yet implemented):

```typescript
console.error(`[API Error] ${err.status} ${err.errorCode}: ${err.message} (${err.requestId})`);
```

---

## Related Documents

| Document | Relationship |
|----------|-------------|
| [archive/api_specification.md](archive/api_specification.md) | Error response format, error codes, HTTP status mapping |
| [typescript_models.md](typescript_models.md) | `ApiErrorResponse`, `ErrorCode` type definitions |
| [ui_design_guide.md](ui_design_guide.md) | Toast and inline error visual patterns |
| [websocket_protocol.md](websocket_protocol.md) | WebSocket error message format |
| `.claude/skills/http-server-platform/reference/architecture.md` | `Result<T>` class definition |
| `.claude/skills/http-server-platform/reference/frontend.md` | `ApiClient` class with error handling |
