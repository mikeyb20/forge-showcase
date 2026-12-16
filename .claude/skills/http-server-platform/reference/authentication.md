# Authentication Reference

## Auth Flow Overview

### Signup Flow
```
Client                          Server
  │                               │
  │  POST /api/auth/signup        │
  │  {inviteCode, username,       │
  │   email, password}            │
  │──────────────────────────────→│
  │                               │── Validate invite code (exists, not used, not expired)
  │                               │── Validate username uniqueness
  │                               │── Validate email format + uniqueness
  │                               │── Hash password with Argon2
  │                               │── Create user row
  │                               │── Mark invite code as used
  │                               │── Create session + refresh token
  │                               │── Generate access JWT
  │                               │
  │  200 {accessToken, user}      │
  │  Set-Cookie: refresh=...; HttpOnly; Secure; SameSite=Strict
  │←──────────────────────────────│
```

### Login Flow
```
Client                          Server
  │                               │
  │  POST /api/auth/login         │
  │  {username, password}         │
  │──────────────────────────────→│
  │                               │── Find user by username
  │                               │── Verify password with Argon2 (constant-time)
  │                               │── Create session + refresh token
  │                               │── Generate access JWT
  │                               │
  │  200 {accessToken, user}      │
  │  Set-Cookie: refresh=...      │
  │←──────────────────────────────│
```

### Token Refresh Flow
```
Client                          Server
  │                               │
  │  POST /api/auth/refresh       │
  │  Cookie: refresh=TOKEN        │
  │──────────────────────────────→│
  │                               │── Extract refresh token from cookie
  │                               │── Hash token, find matching session
  │                               │── Verify session not expired
  │                               │── Generate new refresh token (rotation)
  │                               │── Update session with new token hash
  │                               │── Generate new access JWT
  │                               │
  │  200 {accessToken}            │
  │  Set-Cookie: refresh=NEW_TOKEN│
  │←──────────────────────────────│
```

### Authenticated Request Flow
```
Client                          Server
  │                               │
  │  GET /api/users/me            │
  │  Authorization: Bearer JWT    │
  │──────────────────────────────→│
  │                               │── AuthMiddleware: extract JWT from header
  │                               │── Fallback: check ?token= query param
  │                               │── Validate signature (HMAC-SHA256)
  │                               │── Check expiration
  │                               │── Set ctx.userId, ctx.userRole
  │                               │── Continue to handler
  │                               │
  │  200 {user data}              │
  │←──────────────────────────────│
```

**Query param token fallback:** AuthMiddleware accepts `?token=JWT` as a fallback when the `Authorization` header is missing. This is needed for HTML elements like `<audio src="...?token=JWT">` and `<img src="...?token=JWT">` that cannot set custom headers. The same pattern is used for WebSocket upgrade handshakes.

### Logout Flow
```
Client                          Server
  │                               │
  │  POST /api/auth/logout        │
  │  Authorization: Bearer JWT    │
  │  Cookie: refresh=TOKEN        │
  │──────────────────────────────→│
  │                               │── Delete session row (by hashed refresh token)
  │                               │── Clear refresh cookie
  │                               │
  │  200 {message: "Logged out"}  │
  │  Set-Cookie: refresh=; Max-Age=0
  │←──────────────────────────────│
```

## JWT Structure

### Access Token

**Header:**
```json
{"alg": "HS256", "typ": "JWT"}
```

**Payload:**
```json
{
  "sub": 42,           // User ID (integer)
  "role": "member",    // "admin" or "member"
  "iat": 1700000000,   // Issued at (Unix timestamp)
  "exp": 1700000900    // Expires at (iat + 900 = 15 minutes)
}
```

**Signature:**
```
HMAC-SHA256(base64url(header) + "." + base64url(payload), secret)
```

### Refresh Token

- **Opaque random string:** 64 bytes, hex-encoded (128 characters)
- **NOT a JWT.** No payload, no signature. Just random bytes.
- **Stored hashed** in the `sessions` table: `SHA-256(token)`
- **Delivered via HttpOnly cookie:** `Set-Cookie: refresh=TOKEN; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=604800`
- **Lifetime:** 7 days (configurable)

## Password Hashing with Argon2

Using libsodium's `crypto_pwhash`:

```cpp
#include <sodium.h>

class AuthService {
public:
    // Hash password for storage
    static std::string hashPassword(const std::string& password) {
        char hash[crypto_pwhash_STRBYTES];

        if (crypto_pwhash_str(
                hash,
                password.c_str(),
                password.size(),
                crypto_pwhash_OPSLIMIT_MODERATE,  // CPU cost
                crypto_pwhash_MEMLIMIT_MODERATE    // Memory cost (256 MB)
            ) != 0) {
            throw std::runtime_error("Password hashing failed (out of memory)");
        }

        return std::string(hash);
    }

    // Verify password against stored hash (constant-time comparison)
    static bool verifyPassword(const std::string& password, const std::string& hash) {
        return crypto_pwhash_str_verify(
            hash.c_str(),
            password.c_str(),
            password.size()
        ) == 0;
    }
};
```

**Important notes:**
- `crypto_pwhash_OPSLIMIT_MODERATE` + `crypto_pwhash_MEMLIMIT_MODERATE` balance security and performance.
- `crypto_pwhash_str_verify` is constant-time — prevents timing attacks.
- The hash string includes the algorithm, salt, and parameters. No separate salt storage needed.
- Hashing is CPU/memory intensive — dispatch to thread pool, never run on the event loop thread.
- Call `sodium_init()` once at server startup.

## Invite System

### Code Generation

```cpp
std::string AuthService::generateInviteCode() {
    // 16 random bytes → 32-character hex string
    unsigned char buf[16];
    randombytes_buf(buf, sizeof(buf));

    std::string code;
    code.reserve(32);
    for (int i = 0; i < 16; ++i) {
        char hex[3];
        snprintf(hex, sizeof(hex), "%02x", buf[i]);
        code += hex;
    }
    return code;
}
```

### Invite Validation

```cpp
Result<void> AuthService::validateInviteCode(const std::string& code) {
    auto row = db_.queryOne(
        "SELECT id, used_by, expires_at FROM invite_codes WHERE code = $1",
        {code}
    );

    if (!row) return Result<void>::err("Invalid invite code");
    if (!row->isNull("used_by")) return Result<void>::err("Invite code already used");

    auto expiresAt = row->getTimestamp("expires_at");
    if (expiresAt && *expiresAt < std::chrono::system_clock::now()) {
        return Result<void>::err("Invite code expired");
    }

    return Result<void>::ok();
}
```

### Consume on Signup

```cpp
// Within a transaction:
db_.execute(
    "UPDATE invite_codes SET used_by = $1 WHERE code = $2",
    {std::to_string(userId), inviteCode}
);
```

## JWT Implementation

### Create JWT

```cpp
std::string AuthService::createJwt(int userId, const std::string& role) {
    // Header
    nlohmann::json header = {{"alg", "HS256"}, {"typ", "JWT"}};
    std::string headerB64 = base64urlEncode(header.dump());

    // Payload
    auto now = std::chrono::system_clock::now();
    auto iat = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
    auto exp = iat + config_.getInt("jwt_expiry_seconds", 900);

    nlohmann::json payload = {
        {"sub", userId},
        {"role", role},
        {"iat", iat},
        {"exp", exp}
    };
    std::string payloadB64 = base64urlEncode(payload.dump());

    // Signature
    std::string sigInput = headerB64 + "." + payloadB64;
    std::string signature = hmacSha256(sigInput, config_.get("jwt_secret"));
    std::string signatureB64 = base64urlEncode(signature);

    return headerB64 + "." + payloadB64 + "." + signatureB64;
}
```

### Validate JWT

```cpp
struct JwtClaims {
    int userId;
    std::string role;
    int64_t issuedAt;
    int64_t expiresAt;
};

Result<JwtClaims> AuthService::validateJwt(const std::string& token) {
    // Split into parts
    auto parts = split(token, '.');
    if (parts.size() != 3) return Result<JwtClaims>::err("Malformed token");

    // Verify signature
    std::string sigInput = parts[0] + "." + parts[1];
    std::string expectedSig = base64urlEncode(hmacSha256(sigInput, config_.get("jwt_secret")));
    if (!constantTimeEqual(parts[2], expectedSig)) {
        return Result<JwtClaims>::err("Invalid token signature");
    }

    // Decode payload
    auto payloadJson = nlohmann::json::parse(base64urlDecode(parts[1]));

    JwtClaims claims;
    claims.userId = payloadJson["sub"].get<int>();
    claims.role = payloadJson["role"].get<std::string>();
    claims.issuedAt = payloadJson["iat"].get<int64_t>();
    claims.expiresAt = payloadJson["exp"].get<int64_t>();

    // Check expiration
    auto now = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()
    ).count();

    if (now >= claims.expiresAt) {
        return Result<JwtClaims>::err("Token expired");
    }

    return Result<JwtClaims>::ok(claims);
}
```

### Crypto Helpers

```cpp
// HMAC-SHA256 using libsodium
std::string hmacSha256(const std::string& message, const std::string& key) {
    unsigned char out[crypto_auth_hmacsha256_BYTES];
    crypto_auth_hmacsha256_state state;

    // Key may be longer than KEYBYTES, hash it first
    unsigned char keyHash[crypto_auth_hmacsha256_KEYBYTES];
    if (key.size() > crypto_auth_hmacsha256_KEYBYTES) {
        crypto_hash_sha256(keyHash, reinterpret_cast<const unsigned char*>(key.data()), key.size());
    } else {
        memset(keyHash, 0, sizeof(keyHash));
        memcpy(keyHash, key.data(), key.size());
    }

    crypto_auth_hmacsha256_init(&state, keyHash, sizeof(keyHash));
    crypto_auth_hmacsha256_update(&state,
        reinterpret_cast<const unsigned char*>(message.data()), message.size());
    crypto_auth_hmacsha256_final(&state, out);

    return std::string(reinterpret_cast<char*>(out), crypto_auth_hmacsha256_BYTES);
}

// Base64url encoding (no padding, URL-safe alphabet)
std::string base64urlEncode(const std::string& input) {
    static const char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    std::string result;
    result.reserve((input.size() + 2) / 3 * 4);

    for (size_t i = 0; i < input.size(); i += 3) {
        uint32_t n = static_cast<uint8_t>(input[i]) << 16;
        if (i + 1 < input.size()) n |= static_cast<uint8_t>(input[i + 1]) << 8;
        if (i + 2 < input.size()) n |= static_cast<uint8_t>(input[i + 2]);

        result += table[(n >> 18) & 0x3F];
        result += table[(n >> 12) & 0x3F];
        if (i + 1 < input.size()) result += table[(n >> 6) & 0x3F];
        if (i + 2 < input.size()) result += table[n & 0x3F];
    }
    return result;
}

// Constant-time string comparison (prevents timing attacks)
bool constantTimeEqual(const std::string& a, const std::string& b) {
    if (a.size() != b.size()) return false;
    return sodium_memcmp(a.data(), b.data(), a.size()) == 0;
}
```

## Refresh Token Flow

### Issue Refresh Token

```cpp
std::string AuthService::createSession(int userId) {
    // Generate random token
    unsigned char tokenBuf[64];
    randombytes_buf(tokenBuf, sizeof(tokenBuf));
    std::string token = hexEncode(tokenBuf, sizeof(tokenBuf));

    // Store hash in database
    std::string tokenHash = sha256Hex(token);
    auto expiresAt = std::chrono::system_clock::now() + std::chrono::days(7);

    db_.execute(
        "INSERT INTO sessions (user_id, refresh_token_hash, expires_at) VALUES ($1, $2, $3)",
        {std::to_string(userId), tokenHash, timestampToString(expiresAt)}
    );

    return token; // Return raw token for the cookie
}
```

### Validate and Rotate Refresh Token

```cpp
Result<std::pair<std::string, int>> AuthService::refreshSession(const std::string& token) {
    std::string tokenHash = sha256Hex(token);

    // Find session
    auto session = db_.queryOne(
        "SELECT id, user_id, expires_at FROM sessions WHERE refresh_token_hash = $1",
        {tokenHash}
    );

    if (!session) return Result::err("Invalid refresh token");

    auto expiresAt = session->getTimestamp("expires_at");
    if (expiresAt < std::chrono::system_clock::now()) {
        // Delete expired session
        db_.execute("DELETE FROM sessions WHERE id = $1", {session->get("id")});
        return Result::err("Refresh token expired");
    }

    int userId = session->getInt("user_id");
    int sessionId = session->getInt("id");

    // Rotate: generate new token, update session
    unsigned char newTokenBuf[64];
    randombytes_buf(newTokenBuf, sizeof(newTokenBuf));
    std::string newToken = hexEncode(newTokenBuf, sizeof(newTokenBuf));
    std::string newTokenHash = sha256Hex(newToken);

    auto newExpiresAt = std::chrono::system_clock::now() + std::chrono::days(7);
    db_.execute(
        "UPDATE sessions SET refresh_token_hash = $1, expires_at = $2 WHERE id = $3",
        {newTokenHash, timestampToString(newExpiresAt), std::to_string(sessionId)}
    );

    return Result::ok(std::make_pair(newToken, userId));
}
```

### Revoke (Logout)

```cpp
void AuthService::revokeSession(const std::string& refreshToken) {
    std::string tokenHash = sha256Hex(refreshToken);
    db_.execute("DELETE FROM sessions WHERE refresh_token_hash = $1", {tokenHash});
}

// Revoke all sessions for a user (e.g., password change)
void AuthService::revokeAllSessions(int userId) {
    db_.execute("DELETE FROM sessions WHERE user_id = $1", {std::to_string(userId)});
}
```

## Frontend Token Handling

### ApiClient Class

```typescript
class ApiClient {
  private accessToken: string | null = null;
  private refreshPromise: Promise<void> | null = null;

  setAccessToken(token: string) {
    this.accessToken = token;
  }

  clearAccessToken() {
    this.accessToken = null;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.accessToken) {
      headers['Authorization'] = `Bearer ${this.accessToken}`;
    }

    let response = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'include', // Include cookies (refresh token)
    });

    // Auto-refresh on 401
    if (response.status === 401 && this.accessToken) {
      await this.refreshAccessToken();
      // Retry with new token
      headers['Authorization'] = `Bearer ${this.accessToken}`;
      response = await fetch(path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'include',
      });
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: response.statusText }));
      throw new ApiError(response.status, error.error);
    }

    if (response.status === 204) return undefined as T;
    return response.json();
  }

  private async refreshAccessToken(): Promise<void> {
    // Deduplicate concurrent refresh requests
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      try {
        const response = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
        });

        if (!response.ok) {
          this.accessToken = null;
          throw new Error('Session expired');
        }

        const data = await response.json();
        this.accessToken = data.accessToken;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  // Convenience methods
  get<T>(path: string) { return this.request<T>('GET', path); }
  post<T>(path: string, body?: unknown) { return this.request<T>('POST', path, body); }
  put<T>(path: string, body?: unknown) { return this.request<T>('PUT', path, body); }
  del<T>(path: string) { return this.request<T>('DELETE', path); }
  patch<T>(path: string, body?: unknown) { return this.request<T>('PATCH', path, body); }
}

export const apiClient = new ApiClient();
```

### Key Security Rules

1. **Access token stored in JavaScript variable only.** Never `localStorage`, never `sessionStorage`. Lost on page refresh (triggers refresh flow).
2. **Refresh token in HttpOnly cookie.** JavaScript cannot access it. Automatically included via `credentials: 'include'`.
3. **Refresh token rotation.** Every refresh issues a new token. If a stolen token is used after rotation, the old token is invalid.
4. **Concurrent refresh deduplication.** Multiple 401 responses don't trigger multiple refresh requests.
5. **SameSite=Strict cookie.** Prevents CSRF — refresh cookie only sent for same-site requests.

## Set-Cookie Header Format

```
Set-Cookie: refresh=TOKEN; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=604800
```

- `HttpOnly`: Not accessible via `document.cookie` (XSS protection)
- `Secure`: Only sent over HTTPS (drop during local dev or use HTTPS)
- `SameSite=Strict`: Not sent with cross-origin requests (CSRF protection)
- `Path=/api/auth`: Only sent to auth endpoints (minimizes exposure)
- `Max-Age=604800`: 7 days in seconds

```cpp
std::string buildRefreshCookie(const std::string& token) {
    return "refresh=" + token
         + "; HttpOnly"
         + "; Secure"
         + "; SameSite=Strict"
         + "; Path=/api/auth"
         + "; Max-Age=604800";
}

std::string clearRefreshCookie() {
    return "refresh=; HttpOnly; Secure; SameSite=Strict; Path=/api/auth; Max-Age=0";
}
```

## Security Considerations

### Timing Attacks
- Use `sodium_memcmp` or `crypto_verify_*` for all secret comparisons.
- Password verification via `crypto_pwhash_str_verify` is already constant-time.
- JWT signature comparison must use constant-time comparison.

### Token Storage
- Access token: in-memory only (JavaScript variable). XSS can steal it, but it's short-lived (15 min).
- Refresh token: HttpOnly cookie. XSS cannot steal it. CSRF prevented by SameSite=Strict.
- JWT secret: server config file only. Never in code, never in env vars in docker-compose.yml.

### CSRF Protection
- SameSite=Strict on refresh cookie prevents cross-origin requests from including it.
- Access token in Authorization header is immune to CSRF (browsers don't auto-send custom headers).
- No CSRF tokens needed with this architecture.

### Brute Force Rate Limiting
- Login endpoint: 5 attempts per username per 15 minutes.
- Signup endpoint: 3 attempts per IP per hour.
- After lockout, return the same error message (don't reveal if username exists).

```cpp
void AuthController::login(RequestContext& ctx) {
    auto body = ctx.jsonBody();
    auto username = body["username"].get<std::string>();

    // Rate limit check
    if (!loginLimiter_.allow("login:" + username)) {
        ctx.respond(HttpResponse::rateLimited());
        return;
    }

    auto result = authService_.login(username, body["password"].get<std::string>());
    if (!result) {
        // Generic error message — don't reveal if username exists
        ctx.respond(HttpResponse::unauthorized("Invalid username or password"));
        return;
    }

    auto& [accessToken, refreshToken, user] = result.value();

    HttpResponse res = HttpResponse::ok({
        {"accessToken", accessToken},
        {"user", user.toJson()}
    });
    res.headers["Set-Cookie"] = buildRefreshCookie(refreshToken);
    ctx.respond(std::move(res));
}
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| Auth works then randomly fails | JWT clock skew between token creation and validation | Use same clock source; add 30s leeway to expiration check |
| Concurrent requests all fail after token expires | Each request triggers independent refresh, racing | Deduplicate refresh requests (single promise pattern) |
| Refresh works in dev, fails in production | `Secure` flag on cookie prevents sending over HTTP | Use HTTPS in production, or remove `Secure` in dev config |
| User stays logged in after password change | Old refresh tokens still valid | Revoke all sessions on password change |
| "Invalid token" after server restart | JWT secret changed or lost | Store JWT secret in persistent config, not random generation |
| Login returns 200 but frontend doesn't authenticate | Access token not stored, or cookie not set | Verify `credentials: 'include'` on fetch, verify Set-Cookie header |
| Token refresh loop (infinite 401s) | Refresh endpoint itself returns 401, triggering another refresh | Don't auto-refresh on 401 from `/api/auth/refresh` |
