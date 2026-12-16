# Testing Reference

## Unit Test Examples

### HTTP Parser Tests

```cpp
#include "core/HttpParser.h"
#include <cassert>

void test_simple_get_request() {
    HttpParser parser;
    std::string request =
        "GET /api/users/5 HTTP/1.1\r\n"
        "Host: localhost:8080\r\n"
        "Accept: application/json\r\n"
        "\r\n";

    parser.feed(request.data(), request.size());

    assert(parser.isComplete());
    assert(parser.request().method == "GET");
    assert(parser.request().path == "/api/users/5");
    assert(parser.request().httpVersion == "HTTP/1.1");
    assert(parser.request().getHeader("host") == "localhost:8080");
    assert(parser.request().getHeader("accept") == "application/json");
    assert(parser.request().body.empty());
}

void test_post_with_body() {
    HttpParser parser;
    std::string request =
        "POST /api/auth/login HTTP/1.1\r\n"
        "Content-Type: application/json\r\n"
        "Content-Length: 42\r\n"
        "\r\n"
        "{\"username\": \"alice\", \"password\": \"secret\"}";

    parser.feed(request.data(), request.size());

    assert(parser.isComplete());
    assert(parser.request().method == "POST");
    assert(parser.request().body == "{\"username\": \"alice\", \"password\": \"secret\"}");
    assert(parser.request().contentLength() == 42);
}

void test_partial_request() {
    HttpParser parser;

    // First chunk: partial request line
    std::string chunk1 = "GET /api/";
    parser.feed(chunk1.data(), chunk1.size());
    assert(!parser.isComplete());
    assert(!parser.isError());

    // Second chunk: rest of request line + headers
    std::string chunk2 =
        "users HTTP/1.1\r\n"
        "Host: localhost\r\n"
        "\r\n";
    parser.feed(chunk2.data(), chunk2.size());

    assert(parser.isComplete());
    assert(parser.request().path == "/api/users");
}

void test_malformed_request() {
    HttpParser parser;
    std::string request = "INVALID LINE WITHOUT HTTP VERSION\r\n\r\n";

    parser.feed(request.data(), request.size());
    assert(parser.isError());
}

void test_chunked_transfer_encoding() {
    HttpParser parser;
    std::string request =
        "POST /api/data HTTP/1.1\r\n"
        "Transfer-Encoding: chunked\r\n"
        "\r\n"
        "5\r\n"
        "Hello\r\n"
        "6\r\n"
        " World\r\n"
        "0\r\n"
        "\r\n";

    parser.feed(request.data(), request.size());

    assert(parser.isComplete());
    assert(parser.request().body == "Hello World");
}

void test_query_string_parsing() {
    HttpParser parser;
    std::string request =
        "GET /api/files?page=2&limit=10&sort=name HTTP/1.1\r\n"
        "\r\n";

    parser.feed(request.data(), request.size());

    assert(parser.isComplete());
    assert(parser.request().path == "/api/files");
    assert(parser.request().queryParams["page"] == "2");
    assert(parser.request().queryParams["limit"] == "10");
    assert(parser.request().queryParams["sort"] == "name");
}

void test_case_insensitive_headers() {
    HttpParser parser;
    std::string request =
        "GET / HTTP/1.1\r\n"
        "Content-Type: text/html\r\n"
        "CONTENT-LENGTH: 0\r\n"
        "\r\n";

    parser.feed(request.data(), request.size());

    assert(parser.request().getHeader("content-type") == "text/html");
    assert(parser.request().getHeader("Content-Type") == "text/html");
    assert(parser.request().getHeader("CONTENT-TYPE") == "text/html");
}
```

### Router Tests

```cpp
#include "core/Router.h"
#include <cassert>

void test_path_param_extraction() {
    Router router;
    bool handlerCalled = false;
    std::string capturedId;

    router.get("/api/users/:id", [&](RequestContext& ctx) {
        handlerCalled = true;
        capturedId = ctx.pathParams["id"];
    });

    // Simulate dispatch
    HttpRequest req;
    req.method = "GET";
    req.path = "/api/users/42";
    Connection conn;
    RequestContext ctx{req, conn, {}, 0, "", "req-1"};

    router.dispatch(ctx);

    assert(handlerCalled);
    assert(capturedId == "42");
}

void test_multiple_path_params() {
    Router router;
    std::string userId, fileId;

    router.get("/api/users/:userId/files/:fileId", [&](RequestContext& ctx) {
        userId = ctx.pathParams["userId"];
        fileId = ctx.pathParams["fileId"];
    });

    HttpRequest req;
    req.method = "GET";
    req.path = "/api/users/5/files/99";
    Connection conn;
    RequestContext ctx{req, conn, {}, 0, "", "req-1"};

    router.dispatch(ctx);

    assert(userId == "5");
    assert(fileId == "99");
}

void test_404_for_unmatched_route() {
    Router router;
    router.get("/api/users", [](RequestContext&) {});

    HttpRequest req;
    req.method = "GET";
    req.path = "/api/unknown";
    Connection conn;
    RequestContext ctx{req, conn, {}, 0, "", "req-1"};

    router.dispatch(ctx);

    assert(conn.lastResponseStatus == 404);
}

void test_method_mismatch() {
    Router router;
    bool getCalled = false;
    bool postCalled = false;

    router.get("/api/items", [&](RequestContext&) { getCalled = true; });
    router.post("/api/items", [&](RequestContext&) { postCalled = true; });

    HttpRequest req;
    req.method = "POST";
    req.path = "/api/items";
    Connection conn;
    RequestContext ctx{req, conn, {}, 0, "", "req-1"};

    router.dispatch(ctx);

    assert(!getCalled);
    assert(postCalled);
}

void test_middleware_execution_order() {
    Router router;
    std::vector<int> order;

    router.use([&](RequestContext& ctx, auto next) {
        order.push_back(1);
        next(ctx);
        order.push_back(4);
    });

    router.use([&](RequestContext& ctx, auto next) {
        order.push_back(2);
        next(ctx);
        order.push_back(3);
    });

    router.get("/test", [&](RequestContext&) {
        order.push_back(0); // Handler
    });

    HttpRequest req;
    req.method = "GET";
    req.path = "/test";
    Connection conn;
    RequestContext ctx{req, conn, {}, 0, "", "req-1"};

    router.dispatch(ctx);

    assert(order == std::vector<int>({1, 2, 0, 3, 4}));
}

void test_middleware_short_circuit() {
    Router router;
    bool handlerCalled = false;

    router.use([](RequestContext& ctx, auto next) {
        ctx.respond(HttpResponse::unauthorized("No auth"));
        // Don't call next — short circuit
    });

    router.get("/test", [&](RequestContext&) {
        handlerCalled = true;
    });

    HttpRequest req;
    req.method = "GET";
    req.path = "/test";
    Connection conn;
    RequestContext ctx{req, conn, {}, 0, "", "req-1"};

    router.dispatch(ctx);

    assert(!handlerCalled);
    assert(conn.lastResponseStatus == 401);
}
```

### WebSocket Tests

```cpp
#include "core/WebSocket.h"
#include <cassert>

void test_frame_parsing_short_payload() {
    WebSocketFrameParser parser;

    // Build a masked text frame: "Hello"
    uint8_t frame[] = {
        0x81,       // FIN=1, opcode=1 (text)
        0x85,       // MASK=1, length=5
        0x37, 0xfa, 0x21, 0x3d, // Masking key
        0x7f, 0x9f, 0x4d, 0x51, 0x58 // Masked "Hello"
    };

    parser.feed(frame, sizeof(frame));

    assert(parser.isComplete());
    assert(parser.frame().fin == true);
    assert(parser.frame().opcode == 0x1);
    assert(parser.frame().payloadLength == 5);

    std::string payload(parser.frame().payload.begin(), parser.frame().payload.end());
    assert(payload == "Hello");
}

void test_frame_parsing_16bit_length() {
    WebSocketFrameParser parser;

    // Frame with 16-bit length (payload length = 256)
    std::vector<uint8_t> frame;
    frame.push_back(0x81); // FIN=1, text
    frame.push_back(0x7E); // MASK=0, length=126 (16-bit follows)
    frame.push_back(0x01); // Length high byte
    frame.push_back(0x00); // Length low byte → 256

    // 256 bytes of payload
    for (int i = 0; i < 256; ++i) frame.push_back('A');

    parser.feed(frame.data(), frame.size());

    assert(parser.isComplete());
    assert(parser.frame().payloadLength == 256);
}

void test_accept_key_computation() {
    // Test vector from RFC 6455
    std::string clientKey = "dGhlIHNhbXBsZSBub25jZQ==";
    std::string expected = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";

    std::string result = computeWebSocketAcceptKey(clientKey);
    assert(result == expected);
}

void test_frame_builder_no_mask() {
    auto frame = buildTextFrame("Hi");

    assert(frame[0] == 0x81); // FIN=1, text
    assert(frame[1] == 0x02); // MASK=0, length=2
    assert(frame[2] == 'H');
    assert(frame[3] == 'i');
}

void test_ping_pong() {
    auto ping = buildPingFrame();
    assert(ping[0] == 0x89); // FIN=1, opcode=9 (ping)
    assert(ping[1] == 0x00); // No payload

    auto pong = buildPongFrame("test");
    assert(pong[0] == 0x8A); // FIN=1, opcode=10 (pong)
    assert(pong[1] == 0x04); // 4 bytes payload
}

void test_close_frame() {
    auto frame = buildCloseFrame(1000);
    assert(frame[0] == 0x88); // FIN=1, opcode=8 (close)
    assert(frame[1] == 0x02); // 2 bytes (status code)
    assert(frame[2] == 0x03); // 1000 >> 8
    assert(frame[3] == 0xE8); // 1000 & 0xFF
}

void test_incremental_frame_parsing() {
    WebSocketFrameParser parser;

    // Send frame in small chunks
    uint8_t frame[] = {
        0x81, 0x83,             // FIN text, MASK, len=3
        0x00, 0x00, 0x00, 0x00, // Masking key (zeros = no transformation)
        'A', 'B', 'C'           // Payload
    };

    // Feed one byte at a time
    for (size_t i = 0; i < sizeof(frame); ++i) {
        parser.feed(&frame[i], 1);
    }

    assert(parser.isComplete());
    std::string payload(parser.frame().payload.begin(), parser.frame().payload.end());
    assert(payload == "ABC");
}
```

### Auth Tests

```cpp
#include "auth/AuthService.h"
#include <cassert>

void test_password_hash_round_trip() {
    std::string password = "correct-horse-battery-staple";
    std::string hash = AuthService::hashPassword(password);

    assert(!hash.empty());
    assert(hash != password);
    assert(AuthService::verifyPassword(password, hash));
    assert(!AuthService::verifyPassword("wrong-password", hash));
}

void test_password_hash_different_salts() {
    std::string password = "same-password";
    std::string hash1 = AuthService::hashPassword(password);
    std::string hash2 = AuthService::hashPassword(password);

    // Same password produces different hashes (different salts)
    assert(hash1 != hash2);

    // Both verify correctly
    assert(AuthService::verifyPassword(password, hash1));
    assert(AuthService::verifyPassword(password, hash2));
}

void test_jwt_round_trip() {
    Config config;
    config.set("jwt_secret", "test-secret-key-for-unit-tests");
    config.set("jwt_expiry_seconds", "900");
    AuthService auth(config);

    std::string token = auth.createJwt(42, "admin");
    assert(!token.empty());

    auto claims = auth.validateJwt(token);
    assert(claims.isOk());
    assert(claims.value().userId == 42);
    assert(claims.value().role == "admin");
}

void test_expired_jwt() {
    Config config;
    config.set("jwt_secret", "test-secret");
    config.set("jwt_expiry_seconds", "-1"); // Already expired
    AuthService auth(config);

    std::string token = auth.createJwt(1, "member");
    auto claims = auth.validateJwt(token);

    assert(claims.isErr());
    assert(claims.error().find("expired") != std::string::npos);
}

void test_jwt_invalid_signature() {
    Config config;
    config.set("jwt_secret", "correct-secret");
    config.set("jwt_expiry_seconds", "900");
    AuthService auth(config);

    std::string token = auth.createJwt(1, "member");

    // Tamper with the token
    token.back() = (token.back() == 'A') ? 'B' : 'A';

    auto claims = auth.validateJwt(token);
    assert(claims.isErr());
    assert(claims.error().find("signature") != std::string::npos);
}

void test_base64url_encode_decode() {
    std::string input = "Hello, World!";
    std::string encoded = base64urlEncode(input);
    std::string decoded = base64urlDecode(encoded);
    assert(decoded == input);

    // Verify no padding characters
    assert(encoded.find('=') == std::string::npos);
    // Verify URL-safe characters
    assert(encoded.find('+') == std::string::npos);
    assert(encoded.find('/') == std::string::npos);
}
```

### File Service Tests

```cpp
#include "services/FileService.h"
#include <cassert>

void test_path_sanitization() {
    // Reject path traversal
    assert(!isPathSafe("../../etc/passwd", "/storage"));
    assert(!isPathSafe("/storage/../../../etc/passwd", "/storage"));
    assert(!isPathSafe("storage/../../etc/passwd", "/storage"));

    // Reject null bytes
    assert(!isPathSafe("file\0name.txt", "/storage"));

    // Accept valid paths
    assert(isPathSafe("/storage/user_1/2024/01/file.txt", "/storage"));
}

void test_filename_sanitization() {
    assert(sanitizeFilename("hello.txt") == "hello.txt");
    assert(sanitizeFilename("my file.doc") == "my file.doc");
    assert(sanitizeFilename("../../etc/passwd") == "etcpasswd");
    assert(sanitizeFilename(".hidden") == "hidden");
    assert(sanitizeFilename("file<name>.txt") == "filename.txt");
    assert(sanitizeFilename("") == "unnamed");
    assert(sanitizeFilename("...") == "unnamed");
}

void test_range_header_parsing() {
    int64_t fileSize = 10000;

    // Standard range
    auto r1 = parseRangeHeader("bytes=0-499", fileSize);
    assert(r1.has_value());
    assert(r1->start == 0);
    assert(r1->end == 499);

    // Open-ended range
    auto r2 = parseRangeHeader("bytes=9500-", fileSize);
    assert(r2.has_value());
    assert(r2->start == 9500);
    assert(r2->end == 9999);

    // Suffix range
    auto r3 = parseRangeHeader("bytes=-500", fileSize);
    assert(r3.has_value());
    assert(r3->start == 9500);
    assert(r3->end == 9999);

    // Invalid: start > fileSize
    auto r4 = parseRangeHeader("bytes=20000-", fileSize);
    assert(!r4.has_value());

    // Invalid: start > end
    auto r5 = parseRangeHeader("bytes=500-100", fileSize);
    assert(!r5.has_value());

    // Invalid format
    auto r6 = parseRangeHeader("invalid", fileSize);
    assert(!r6.has_value());
}

void test_mime_type_detection() {
    assert(FileUtil::getMimeType("photo.jpg") == "image/jpeg");
    assert(FileUtil::getMimeType("photo.JPEG") == "image/jpeg"); // Case insensitive
    assert(FileUtil::getMimeType("song.mp3") == "audio/mpeg");
    assert(FileUtil::getMimeType("video.mp4") == "video/mp4");
    assert(FileUtil::getMimeType("app.wasm") == "application/wasm");
    assert(FileUtil::getMimeType("unknown.xyz") == "application/octet-stream");
}

void test_storage_path_generation() {
    // Should create path: storage/{userId}/{year}/{month}/{hash_prefix}.bin
    auto path = buildStoragePath(42, "abc123def456789...");
    assert(path.find("/42/") != std::string::npos);
    assert(path.find("abc123def456") != std::string::npos);
}
```

## Integration Test Examples

### Full Login Flow

```cpp
void test_full_auth_flow(TestServer& server) {
    // 1. Create initial admin user (seed data)
    server.seedAdmin("admin", "admin_password");

    // 2. Admin generates invite code
    auto inviteRes = server.request("POST", "/api/invites", {},
        {{"Authorization", "Bearer " + server.adminToken()}});
    assert(inviteRes.status == 201);
    auto inviteCode = nlohmann::json::parse(inviteRes.body)["code"].get<std::string>();

    // 3. Signup with invite code
    auto signupRes = server.request("POST", "/api/auth/signup", {
        {"inviteCode", inviteCode},
        {"username", "alice"},
        {"email", "alice@example.com"},
        {"password", "secure-password-123"}
    });
    assert(signupRes.status == 200);
    auto signupData = nlohmann::json::parse(signupRes.body);
    assert(signupData.contains("accessToken"));
    assert(signupData.contains("user"));
    assert(signupData["user"]["username"] == "alice");
    std::string accessToken = signupData["accessToken"];

    // 4. Access protected endpoint
    auto meRes = server.request("GET", "/api/users/me", {},
        {{"Authorization", "Bearer " + accessToken}});
    assert(meRes.status == 200);
    assert(nlohmann::json::parse(meRes.body)["username"] == "alice");

    // 5. Reject without token
    auto noAuthRes = server.request("GET", "/api/users/me");
    assert(noAuthRes.status == 401);

    // 6. Reject with invalid token
    auto badAuthRes = server.request("GET", "/api/users/me", {},
        {{"Authorization", "Bearer invalid-token"}});
    assert(badAuthRes.status == 401);

    // 7. Invite code is consumed (can't reuse)
    auto reuse = server.request("POST", "/api/auth/signup", {
        {"inviteCode", inviteCode},
        {"username", "bob"},
        {"email", "bob@example.com"},
        {"password", "another-password"}
    });
    assert(reuse.status == 400); // Invite code already used
}
```

### File Upload and Download Round Trip

```cpp
void test_file_upload_download(TestServer& server) {
    auto token = server.loginAs("alice");

    // Generate test file
    std::string content(1024 * 100, 'X'); // 100KB of X's

    // Upload
    auto uploadRes = server.uploadFile("/api/files/upload", "test.txt",
        "text/plain", content, token);
    assert(uploadRes.status == 201);
    auto fileData = nlohmann::json::parse(uploadRes.body);
    int fileId = fileData["id"].get<int>();
    assert(fileData["filename"] == "test.txt");
    assert(fileData["size_bytes"] == 102400);

    // Download
    auto downloadRes = server.request("GET",
        "/api/files/" + std::to_string(fileId) + "/download", {},
        {{"Authorization", "Bearer " + token}});
    assert(downloadRes.status == 200);
    assert(downloadRes.body == content);
    assert(downloadRes.headers["content-type"] == "text/plain; charset=utf-8");
}
```

### Range Request Streaming

```cpp
void test_range_request_streaming(TestServer& server) {
    auto token = server.loginAs("alice");

    // Upload a file
    std::string content = "0123456789ABCDEF"; // 16 bytes
    auto uploadRes = server.uploadFile("/api/files/upload", "range-test.bin",
        "application/octet-stream", content, token);
    int fileId = nlohmann::json::parse(uploadRes.body)["id"].get<int>();

    // Request first 5 bytes
    auto r1 = server.request("GET",
        "/api/files/" + std::to_string(fileId) + "/download", {},
        {{"Authorization", "Bearer " + token}, {"Range", "bytes=0-4"}});
    assert(r1.status == 206);
    assert(r1.body == "01234");
    assert(r1.headers["content-range"] == "bytes 0-4/16");
    assert(r1.headers["content-length"] == "5");

    // Request bytes 5-9
    auto r2 = server.request("GET",
        "/api/files/" + std::to_string(fileId) + "/download", {},
        {{"Authorization", "Bearer " + token}, {"Range", "bytes=5-9"}});
    assert(r2.status == 206);
    assert(r2.body == "56789");

    // Request last 4 bytes
    auto r3 = server.request("GET",
        "/api/files/" + std::to_string(fileId) + "/download", {},
        {{"Authorization", "Bearer " + token}, {"Range", "bytes=-4"}});
    assert(r3.status == 206);
    assert(r3.body == "CDEF");

    // Invalid range
    auto r4 = server.request("GET",
        "/api/files/" + std::to_string(fileId) + "/download", {},
        {{"Authorization", "Bearer " + token}, {"Range", "bytes=20-30"}});
    assert(r4.status == 416); // Range Not Satisfiable
}
```

## Load Testing

### scripts/loadtest.sh

```bash
#!/bin/bash
set -e

SERVER="http://localhost:8080"
DURATION="30s"

echo "=== Forge Load Test ==="
echo ""

# 1. Static file serving
echo "--- Static Files (index.html) ---"
wrk -t4 -c100 -d${DURATION} ${SERVER}/
echo ""

# 2. Authenticated API endpoint
TOKEN=$(curl -s -X POST ${SERVER}/api/auth/login \
    -H "Content-Type: application/json" \
    -d '{"username":"admin","password":"admin_password"}' \
    | jq -r '.accessToken')

echo "--- Authenticated API (GET /api/users/me) ---"
wrk -t4 -c100 -d${DURATION} \
    -H "Authorization: Bearer ${TOKEN}" \
    ${SERVER}/api/users/me
echo ""

# 3. File download
echo "--- File Download (small file) ---"
wrk -t4 -c50 -d${DURATION} \
    -H "Authorization: Bearer ${TOKEN}" \
    ${SERVER}/api/files/1/download
echo ""

# 4. Connection ramp test
echo "--- Connection Ramp (100 → 1000 → 5000 → 10000) ---"
for CONNS in 100 1000 5000 10000; do
    echo "  Connections: ${CONNS}"
    wrk -t4 -c${CONNS} -d10s ${SERVER}/ 2>&1 | grep -E "Requests/sec|Latency|errors"
    echo ""
done

echo "=== Done ==="
```

## Performance Targets

| Metric | Target |
|---|---|
| Static file latency (small) | < 1ms p99 |
| API endpoint latency (simple query) | < 10ms p99 |
| API endpoint latency (complex query) | < 50ms p99 |
| File upload throughput | > 100 MB/s |
| Media streaming throughput | > 50 MB/s per stream |
| Concurrent connections (idle) | 10,000+ |
| Concurrent connections (active) | 1,000+ |
| WebSocket message latency | < 5ms |
| Memory per idle connection | < 16KB |
| Memory per active connection | < 80KB |

## Debugging Tools

### Built-in (Server)

```cpp
// Request log: enabled by LoggingMiddleware
// Output: {"timestamp":"...","method":"GET","path":"/api/users/me","status":200,"duration_ms":2.3}

// Slow query log: enabled in Database class
// Logs queries exceeding config threshold (default 100ms)

// Connection count: via SystemStatsService
// Active TCP, active WebSocket, total since start

// Memory stats: via /proc/self/status on Linux
struct MemoryStats {
    size_t vmRssKb;      // Resident set size
    size_t vmSizeKb;     // Virtual memory size
    size_t openFds;      // Open file descriptors
};

MemoryStats getMemoryStats() {
    MemoryStats stats{};
    // Parse /proc/self/status for VmRSS, VmSize
    // Count entries in /proc/self/fd/
    return stats;
}
```

### External Tools

```bash
# Watch file descriptors
watch -n 1 "ls /proc/$(pgrep forge-server)/fd | wc -l"

# Watch socket connections
ss -tnp | grep :8080

# CPU profile (Linux perf)
perf record -g -p $(pgrep forge-server) -- sleep 30
perf report

# Memory check (valgrind, slower alternative to ASan)
valgrind --leak-check=full ./forge-server ../config/server.conf

# Test HTTP manually
curl -v http://localhost:8080/api/users/me \
    -H "Authorization: Bearer TOKEN"

# Test WebSocket manually
websocat ws://localhost:8080/ws?token=JWT_TOKEN

# Test range request
curl -v -H "Range: bytes=0-99" http://localhost:8080/api/media/1/stream

# Test file upload
curl -X POST http://localhost:8080/api/files/upload \
    -H "Authorization: Bearer TOKEN" \
    -F "file=@/path/to/file.pdf"

# DNS and timing breakdown
curl -w "@curl-format.txt" -o /dev/null -s http://localhost:8080/
```

## Common Bugs Table

| Symptom | Likely Cause | How to Debug |
|---|---|---|
| Browser shows partial page then hangs | Content-Length doesn't match body size | `curl -v` to compare Content-Length header vs actual bytes received |
| Large file upload fails at ~1GB | Buffering entire file in memory | Check memory with `top` during upload; should stay flat |
| Video seeking jumps to wrong position | Off-by-one in Content-Range byte calculation | `curl -H "Range: bytes=0-0"` should return exactly 1 byte; check Content-Range header |
| WebSocket messages arrive corrupted | Frame masking not applied/removed correctly | Log raw hex bytes of incoming frames; compare masked vs unmasked |
| Server crashes under load | FD leak (connections not closed) or OOM from buffer growth | `watch "ls /proc/PID/fd | wc -l"` during load test |
| Chat messages arrive out of order | No sequence numbering in WS | Add message ID to all messages; client sorts by ID |
| Auth works then randomly fails | JWT clock skew or refresh race condition | Log token issuance and validation timestamps; check for concurrent refresh |
| Second user can't see shared folder | Permission query wrong (missing JOIN or wrong column) | `EXPLAIN ANALYZE` the permission query; check folder_permissions table manually |
| Dashboard freezes browser tab | System stats WS sending too frequently; React re-renders entire tree | Throttle WS updates; use React.memo on stat components |
| Gzip response garbles in browser | Compression applied to already-compressed content | Check MIME type before compressing; never compress images/video/audio |
| Static files stale after rebuild | ETag/cache too aggressive; browser not checking | Verify ETag changes when file changes; check Cache-Control header |
| Connection leak on error | Exception thrown before connection cleanup | Use RAII for all resources; check exception paths |
| Database pool exhaustion | Connections not returned after query error | Use ConnectionGuard RAII; never hold connections across async boundaries |
| Memory grows over time | Ring buffer for stats not bounded; cached data never evicted | Profile with ASan; check all caches have TTL and max size |
| epoll reports stale events | FD reused after close (new connection gets old events) | Use generation counter on connections; verify FD matches expected connection |
