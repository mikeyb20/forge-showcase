# TCP & HTTP Reference

## Connection Lifecycle

```
accept() → set non-blocking → add to epoll
    │
    ▼
EPOLLIN ready → recv() into readBuffer_
    │
    ▼
HttpParser::feed(data) → incremental parse
    │
    ├── INCOMPLETE → re-arm EPOLLIN, wait for more data
    ├── ERROR → send 400, close connection
    └── COMPLETE → HttpRequest ready
            │
            ▼
        Router::dispatch(request)
            │
            ├── Response ready (small) → write to writeBuffer_, arm EPOLLOUT
            ├── Streaming response → set StreamSource, arm EPOLLOUT
            └── Async (DB/file) → dispatch to thread pool, callback writes response
                    │
                    ▼
EPOLLOUT ready → send() from writeBuffer_ or StreamSource
    │
    ├── EAGAIN → partial write, re-arm EPOLLOUT
    ├── All sent + keep-alive → reset parser, re-arm EPOLLIN
    └── All sent + close → close(fd), remove from epoll
```

## Connection Struct

```cpp
struct Connection {
    int fd = -1;
    ConnectionState state = ConnectionState::Reading;

    // Read buffer: accumulates incoming bytes until request is complete
    std::array<char, 8192> readBuffer;
    size_t readPos = 0;      // How many bytes are in readBuffer

    // Write buffer: holds response headers + small bodies
    std::vector<char> writeBuffer;
    size_t writePos = 0;     // How many bytes have been sent

    // For large responses (files, media): streams data in chunks
    std::unique_ptr<StreamSource> streamSource;

    // HTTP parser state (persists across partial reads)
    HttpParser parser;

    // Authentication context (set by auth middleware)
    int userId = 0;
    std::string userRole;

    // Timing
    std::chrono::steady_clock::time_point lastActivity;
    std::chrono::steady_clock::time_point requestStart;

    // WebSocket state (set after upgrade)
    bool isWebSocket = false;
    WebSocketState wsState;

    // Request tracking
    std::string requestId;

    // Keep-alive
    bool keepAlive = true;
    int requestCount = 0;

    void reset() {
        parser.reset();
        readPos = 0;
        writeBuffer.clear();
        writePos = 0;
        streamSource.reset();
        userId = 0;
        userRole.clear();
        state = ConnectionState::Reading;
        requestId = generateRequestId();
        requestCount++;
    }
};

enum class ConnectionState {
    Reading,         // Waiting for complete request
    Processing,      // Handler executing (async)
    Writing,         // Sending response
    Streaming,       // Sending large response via StreamSource
    WebSocket,       // Upgraded to WebSocket
    Closing          // Graceful shutdown in progress
};
```

## Buffer Management Strategy

```
READ PATH:
    recv() → readBuffer (fixed 8KB)
           → parser.feed() consumes bytes
           → if body too large for buffer, stream to temp file
           → CRITICAL: never allocate based on Content-Length

WRITE PATH (small responses):
    HttpResponse::serialize() → writeBuffer (vector, grows as needed for headers+body)
    send() → writes from writeBuffer[writePos..] → advance writePos

WRITE PATH (large responses / streaming):
    HttpResponse::serialize() → writeBuffer (headers only)
    StreamSource → reads 64KB chunks from file into fixed buffer
    send() cycle: drain writeBuffer, then pull from StreamSource
    → CRITICAL: StreamSource uses fixed 64KB buffer, never loads entire file

UPLOAD PATH:
    Multipart body → stream body directly to disk file
    SHA-256 computed incrementally during streaming
    → CRITICAL: 64KB buffer, never proportional to file size
```

### StreamSource Interface

```cpp
class StreamSource {
public:
    virtual ~StreamSource() = default;

    // Read next chunk into buffer. Returns bytes read, 0 on EOF.
    virtual size_t read(char* buffer, size_t maxBytes) = 0;

    // Total remaining bytes (for progress tracking). Returns -1 if unknown.
    virtual int64_t remaining() const = 0;

    // Whether there's more data to read.
    virtual bool hasMore() const = 0;
};

class FileStreamSource : public StreamSource {
public:
    FileStreamSource(const std::string& path, int64_t offset, int64_t length)
        : remaining_(length) {
        fd_ = ::open(path.c_str(), O_RDONLY);
        if (fd_ < 0) throw std::runtime_error("Failed to open file: " + path);
        if (offset > 0) ::lseek(fd_, offset, SEEK_SET);
    }

    ~FileStreamSource() override {
        if (fd_ >= 0) ::close(fd_);
    }

    size_t read(char* buffer, size_t maxBytes) override {
        size_t toRead = std::min(maxBytes, static_cast<size_t>(remaining_));
        toRead = std::min(toRead, size_t(65536)); // Cap at 64KB
        ssize_t bytesRead = ::read(fd_, buffer, toRead);
        if (bytesRead <= 0) return 0;
        remaining_ -= bytesRead;
        return static_cast<size_t>(bytesRead);
    }

    int64_t remaining() const override { return remaining_; }
    bool hasMore() const override { return remaining_ > 0; }

private:
    int fd_ = -1;
    int64_t remaining_;
};
```

## HTTP Parser

### State Machine

```
PARSE_REQUEST_LINE
    │ "GET /path HTTP/1.1\r\n"
    ▼
PARSE_HEADERS
    │ "Header: Value\r\n" (repeat)
    │ "\r\n" (empty line = end of headers)
    ▼
PARSE_BODY (if Content-Length > 0 or Transfer-Encoding: chunked)
    │ Read exactly Content-Length bytes
    │ OR parse chunked encoding
    ▼
COMPLETE
    │ HttpRequest fully populated
    ▼
Ready for Router::dispatch()

ERROR → at any point, if parsing fails
```

### HttpParser Class

```cpp
class HttpParser {
public:
    enum class State {
        RequestLine,
        Headers,
        Body,
        ChunkedBody,
        MultipartBody,
        Complete,
        Error
    };

    // Feed bytes into the parser. Returns number of bytes consumed.
    // Call repeatedly as data arrives. State advances incrementally.
    size_t feed(const char* data, size_t length) {
        size_t consumed = 0;
        while (consumed < length && state_ != State::Complete && state_ != State::Error) {
            switch (state_) {
                case State::RequestLine:
                    consumed += parseRequestLine(data + consumed, length - consumed);
                    break;
                case State::Headers:
                    consumed += parseHeaders(data + consumed, length - consumed);
                    break;
                case State::Body:
                    consumed += parseBody(data + consumed, length - consumed);
                    break;
                case State::ChunkedBody:
                    consumed += parseChunkedBody(data + consumed, length - consumed);
                    break;
                case State::MultipartBody:
                    consumed += parseMultipartBody(data + consumed, length - consumed);
                    break;
                default:
                    break;
            }
        }
        return consumed;
    }

    State state() const { return state_; }
    bool isComplete() const { return state_ == State::Complete; }
    bool isError() const { return state_ == State::Error; }
    const HttpRequest& request() const { return request_; }

    void reset() {
        state_ = State::RequestLine;
        request_ = HttpRequest{};
        headerBuffer_.clear();
        bodyBytesRemaining_ = 0;
    }

private:
    State state_ = State::RequestLine;
    HttpRequest request_;
    std::string headerBuffer_;   // Accumulates until \r\n\r\n found
    int64_t bodyBytesRemaining_ = 0;
    std::string boundary_;       // For multipart parsing

    size_t parseRequestLine(const char* data, size_t length);
    size_t parseHeaders(const char* data, size_t length);
    size_t parseBody(const char* data, size_t length);
    size_t parseChunkedBody(const char* data, size_t length);
    size_t parseMultipartBody(const char* data, size_t length);
};
```

### HttpRequest Struct

```cpp
struct HttpRequest {
    std::string method;          // "GET", "POST", etc.
    std::string path;            // "/api/users/5" (decoded, no query string)
    std::string rawPath;         // "/api/users/5?page=2" (original)
    std::string queryString;     // "page=2&limit=10"
    std::string httpVersion;     // "HTTP/1.1"

    // Headers: case-insensitive lookup
    std::unordered_map<std::string, std::string> headers;

    // Parsed query parameters
    std::unordered_map<std::string, std::string> queryParams;

    // Body (for POST/PUT). Empty for GET.
    // For small bodies, stored here. For large uploads, streamed to disk.
    std::string body;

    // Multipart form data (populated for multipart/form-data requests)
    struct MultipartPart {
        std::string name;            // Form field name
        std::string filename;        // Original filename (empty for non-file fields)
        std::string contentType;     // MIME type of the part
        std::string data;            // Field value or small file content
        std::string tempFilePath;    // Path to temp file for large uploads
    };
    std::vector<MultipartPart> parts;

    // Helper methods
    std::string getHeader(const std::string& name) const {
        auto lower = toLower(name);
        auto it = headers.find(lower);
        return it != headers.end() ? it->second : "";
    }

    bool hasHeader(const std::string& name) const {
        return headers.find(toLower(name)) != headers.end();
    }

    int64_t contentLength() const {
        auto val = getHeader("content-length");
        return val.empty() ? 0 : std::stoll(val);
    }

    bool isKeepAlive() const {
        auto conn = getHeader("connection");
        if (httpVersion == "HTTP/1.1") return toLower(conn) != "close";
        return toLower(conn) == "keep-alive";
    }
};
```

### Parsing Rules

**Request line:** `METHOD SP URI SP HTTP-VERSION CRLF`
- Method: uppercase alphabetic only (GET, POST, PUT, DELETE, PATCH, OPTIONS, HEAD)
- URI: URL-decode `%XX` sequences. Split on `?` into path and query string.
- Version: must be `HTTP/1.0` or `HTTP/1.1`
- Max request line length: 8KB. Reject with 414 URI Too Long.

**Headers:** `Field-Name: Field-Value CRLF`
- Field names are case-insensitive. Store as lowercase.
- Folded headers (continuation with SP/HT): unfold into single value.
- Empty line (`CRLF CRLF`) terminates headers.
- Max header count: 100. Max single header size: 8KB. Max total headers: 64KB.

**Content-Length body:**
- Read exactly `Content-Length` bytes after headers.
- If body > 1MB and not multipart upload, reject with 413 Payload Too Large.
- For file uploads, stream to disk (don't buffer in memory).

**Chunked Transfer-Encoding:**
```
SIZE_HEX CRLF
CHUNK_DATA CRLF
SIZE_HEX CRLF
CHUNK_DATA CRLF
0 CRLF
CRLF
```
- Each chunk: hex size, CRLF, data bytes, CRLF.
- Final chunk has size 0.
- Accumulate into body or stream to disk.

**Multipart Form Data:**
- Boundary from `Content-Type: multipart/form-data; boundary=----WebKitFormBoundary...`
- Each part: `--BOUNDARY CRLF headers CRLF CRLF body`
- Final boundary: `--BOUNDARY--`
- File parts: stream to temp file, store path in `MultipartPart::tempFilePath`.
- Non-file parts: store value in `MultipartPart::data`.

## HttpResponse Class

```cpp
class HttpResponse {
public:
    int statusCode = 200;
    std::string statusText = "OK";
    std::unordered_map<std::string, std::string> headers;
    std::string body;
    std::unique_ptr<StreamSource> streamSource;  // For large responses

    // Factory methods
    static HttpResponse ok(const nlohmann::json& json) {
        HttpResponse res;
        res.statusCode = 200;
        res.statusText = "OK";
        res.body = json.dump();
        res.headers["Content-Type"] = "application/json";
        res.headers["Content-Length"] = std::to_string(res.body.size());
        return res;
    }

    static HttpResponse created(const nlohmann::json& json) {
        auto res = ok(json);
        res.statusCode = 201;
        res.statusText = "Created";
        return res;
    }

    static HttpResponse noContent() {
        HttpResponse res;
        res.statusCode = 204;
        res.statusText = "No Content";
        res.headers["Content-Length"] = "0";
        return res;
    }

    static HttpResponse notModified() {
        HttpResponse res;
        res.statusCode = 304;
        res.statusText = "Not Modified";
        return res;
    }

    static HttpResponse badRequest(const std::string& message) {
        return errorResponse(400, "Bad Request", message);
    }

    static HttpResponse unauthorized(const std::string& message = "Unauthorized") {
        return errorResponse(401, "Unauthorized", message);
    }

    static HttpResponse forbidden(const std::string& message = "Forbidden") {
        return errorResponse(403, "Forbidden", message);
    }

    static HttpResponse notFound(const std::string& message = "Not Found") {
        return errorResponse(404, "Not Found", message);
    }

    static HttpResponse conflict(const std::string& message) {
        return errorResponse(409, "Conflict", message);
    }

    static HttpResponse tooLarge(const std::string& message = "Payload Too Large") {
        return errorResponse(413, "Payload Too Large", message);
    }

    static HttpResponse rateLimited() {
        auto res = errorResponse(429, "Too Many Requests", "Rate limit exceeded");
        res.headers["Retry-After"] = "60";
        return res;
    }

    static HttpResponse serverError(const std::string& message = "Internal Server Error") {
        return errorResponse(500, "Internal Server Error", message);
    }

    // File response (streaming)
    static HttpResponse file(const std::string& path, const std::string& mimeType,
                              int64_t fileSize) {
        HttpResponse res;
        res.statusCode = 200;
        res.statusText = "OK";
        res.headers["Content-Type"] = mimeType;
        res.headers["Content-Length"] = std::to_string(fileSize);
        res.headers["Accept-Ranges"] = "bytes";
        res.streamSource = std::make_unique<FileStreamSource>(path, 0, fileSize);
        return res;
    }

    // Partial content response (range request)
    static HttpResponse partialContent(const std::string& path, const std::string& mimeType,
                                        int64_t rangeStart, int64_t rangeEnd, int64_t totalSize) {
        HttpResponse res;
        res.statusCode = 206;
        res.statusText = "Partial Content";
        int64_t contentLength = rangeEnd - rangeStart + 1; // Inclusive!
        res.headers["Content-Type"] = mimeType;
        res.headers["Content-Length"] = std::to_string(contentLength);
        res.headers["Content-Range"] = "bytes " + std::to_string(rangeStart) + "-"
                                       + std::to_string(rangeEnd) + "/" + std::to_string(totalSize);
        res.headers["Accept-Ranges"] = "bytes";
        res.streamSource = std::make_unique<FileStreamSource>(path, rangeStart, contentLength);
        return res;
    }

    // Serialize headers into a buffer (body handled separately for streaming)
    std::string serializeHeaders() const {
        std::string result = "HTTP/1.1 " + std::to_string(statusCode) + " " + statusText + "\r\n";
        for (const auto& [key, value] : headers) {
            result += key + ": " + value + "\r\n";
        }
        result += "\r\n";
        return result;
    }

    // Serialize complete response (headers + body, for non-streaming responses)
    std::string serialize() const {
        return serializeHeaders() + body;
    }

private:
    static HttpResponse errorResponse(int code, const std::string& status,
                                       const std::string& message) {
        HttpResponse res;
        res.statusCode = code;
        res.statusText = status;
        nlohmann::json body = {{"error", message}};
        res.body = body.dump();
        res.headers["Content-Type"] = "application/json";
        res.headers["Content-Length"] = std::to_string(res.body.size());
        return res;
    }
};
```

## Response Building Rules

### Required Headers

Every response must include:
- `Content-Length` (exact byte count) OR `Transfer-Encoding: chunked`
- `Content-Type` (for responses with body)
- `Connection: keep-alive` or `Connection: close`
- `Date` (RFC 7231 format)

### JSON API Responses

```cpp
// Success with data
{"data": { ... }}

// Success with list
{"data": [ ... ], "cursor": "next_cursor_value"}

// Error
{"error": "Human-readable error message"}
```

Content-Type: `application/json; charset=utf-8`

### Static File Serving

```cpp
void serveStaticFile(RequestContext& ctx) {
    std::string filePath = staticRoot_ + ctx.request.path;

    // SECURITY: prevent directory traversal
    filePath = FileUtil::resolvePath(filePath);
    if (!FileUtil::isUnderRoot(filePath, staticRoot_)) {
        ctx.respond(HttpResponse::forbidden("Access denied"));
        return;
    }

    if (!FileUtil::exists(filePath)) {
        // SPA fallback: serve index.html for non-API, non-file routes
        if (spaFallback_ && !startsWith(ctx.request.path, "/api/")) {
            filePath = staticRoot_ + "/index.html";
        } else {
            ctx.respond(HttpResponse::notFound());
            return;
        }
    }

    auto mimeType = FileUtil::getMimeType(filePath);
    auto fileSize = FileUtil::fileSize(filePath);

    // ETag caching
    auto etag = FileUtil::computeETag(filePath); // e.g., file mod time + size hash
    if (ctx.request.getHeader("if-none-match") == etag) {
        ctx.respond(HttpResponse::notModified());
        return;
    }

    auto response = HttpResponse::file(filePath, mimeType, fileSize);
    response.headers["ETag"] = etag;
    response.headers["Cache-Control"] = "public, max-age=3600";

    // Range request support
    auto rangeHeader = ctx.request.getHeader("range");
    if (!rangeHeader.empty()) {
        auto range = parseRangeHeader(rangeHeader, fileSize);
        if (range) {
            response = HttpResponse::partialContent(
                filePath, mimeType, range->start, range->end, fileSize);
            response.headers["ETag"] = etag;
        }
    }

    ctx.respond(std::move(response));
}
```

### MIME Type Map

```cpp
const std::unordered_map<std::string, std::string> MIME_TYPES = {
    // Web
    {".html", "text/html; charset=utf-8"},
    {".css",  "text/css; charset=utf-8"},
    {".js",   "application/javascript; charset=utf-8"},
    {".json", "application/json; charset=utf-8"},
    {".map",  "application/json"},
    {".wasm", "application/wasm"},

    // Images
    {".png",  "image/png"},
    {".jpg",  "image/jpeg"},
    {".jpeg", "image/jpeg"},
    {".gif",  "image/gif"},
    {".svg",  "image/svg+xml"},
    {".ico",  "image/x-icon"},
    {".webp", "image/webp"},

    // Audio
    {".mp3",  "audio/mpeg"},
    {".flac", "audio/flac"},
    {".ogg",  "audio/ogg"},
    {".wav",  "audio/wav"},
    {".aac",  "audio/aac"},

    // Video
    {".mp4",  "video/mp4"},
    {".webm", "video/webm"},
    {".mkv",  "video/x-matroska"},

    // Documents
    {".pdf",  "application/pdf"},
    {".zip",  "application/zip"},
    {".tar",  "application/x-tar"},
    {".gz",   "application/gzip"},

    // Fonts
    {".woff",  "font/woff"},
    {".woff2", "font/woff2"},
    {".ttf",   "font/ttf"},

    // Text
    {".txt",  "text/plain; charset=utf-8"},
    {".md",   "text/markdown; charset=utf-8"},
    {".xml",  "application/xml"},
    {".csv",  "text/csv"},
};
```

## Compression Rules

Apply gzip compression when ALL conditions are met:
1. Client sends `Accept-Encoding: gzip`
2. Response Content-Type is compressible (text/*, application/json, application/javascript, image/svg+xml)
3. Response body > 1KB (compression overhead not worth it for small bodies)
4. Response is NOT already a compressed format

**Never compress:** images (png, jpg, gif, webp), audio, video, zip, gz, woff/woff2.

```cpp
bool shouldCompress(const std::string& mimeType, int64_t bodySize) {
    if (bodySize < 1024) return false;

    static const std::vector<std::string> compressible = {
        "text/", "application/json", "application/javascript",
        "application/xml", "image/svg+xml"
    };

    for (const auto& prefix : compressible) {
        if (mimeType.find(prefix) == 0) return true;
    }
    return false;
}
```

Compression implementation:

```cpp
std::string gzipCompress(const std::string& input) {
    z_stream zs{};
    // windowBits=15|16 for gzip format
    deflateInit2(&zs, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 | 16, 8, Z_DEFAULT_STRATEGY);

    zs.next_in = reinterpret_cast<Bytef*>(const_cast<char*>(input.data()));
    zs.avail_in = static_cast<uInt>(input.size());

    std::string output;
    char buffer[32768];
    do {
        zs.next_out = reinterpret_cast<Bytef*>(buffer);
        zs.avail_out = sizeof(buffer);
        deflate(&zs, Z_FINISH);
        output.append(buffer, sizeof(buffer) - zs.avail_out);
    } while (zs.avail_out == 0);

    deflateEnd(&zs);
    return output;
}
```

## CORS Implementation

```cpp
void CorsMiddleware::handle(RequestContext& ctx, MiddlewareNext next) {
    // Always set CORS headers
    ctx.responseHeaders["Access-Control-Allow-Origin"] = allowedOrigin_;
    ctx.responseHeaders["Access-Control-Allow-Credentials"] = "true";
    ctx.responseHeaders["Access-Control-Expose-Headers"] = "Content-Range, Accept-Ranges";

    // Handle preflight
    if (ctx.request.method == "OPTIONS") {
        HttpResponse res;
        res.statusCode = 204;
        res.statusText = "No Content";
        res.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, PATCH, OPTIONS";
        res.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
        res.headers["Access-Control-Max-Age"] = "86400";
        res.headers["Content-Length"] = "0";
        // Copy CORS headers
        for (auto& [k, v] : ctx.responseHeaders) res.headers[k] = v;
        ctx.respond(std::move(res));
        return; // Don't call next — short-circuit
    }

    next(ctx);
}
```

## ETag Caching

```cpp
std::string computeETag(const std::string& filePath) {
    struct stat st;
    if (stat(filePath.c_str(), &st) != 0) return "";

    // ETag based on inode, size, and modification time
    std::string raw = std::to_string(st.st_ino) + "-"
                    + std::to_string(st.st_size) + "-"
                    + std::to_string(st.st_mtim.tv_sec);

    // Simple hash for the ETag value
    size_t hash = std::hash<std::string>{}(raw);
    return "\"" + std::to_string(hash) + "\"";
}
```

## Path Security

```cpp
std::string sanitizePath(const std::string& path) {
    // 1. Reject null bytes
    if (path.find('\0') != std::string::npos) {
        throw std::runtime_error("Null byte in path");
    }

    // 2. URL-decode
    std::string decoded = urlDecode(path);

    // 3. Reject path traversal
    if (decoded.find("..") != std::string::npos) {
        throw std::runtime_error("Path traversal attempt");
    }

    // 4. Normalize: remove double slashes, trailing slash
    std::string normalized;
    bool lastSlash = false;
    for (char c : decoded) {
        if (c == '/') {
            if (!lastSlash) normalized += c;
            lastSlash = true;
        } else {
            normalized += c;
            lastSlash = false;
        }
    }
    if (normalized.size() > 1 && normalized.back() == '/') {
        normalized.pop_back();
    }

    return normalized;
}

bool isUnderRoot(const std::string& resolvedPath, const std::string& root) {
    // Use realpath() to resolve symlinks
    char resolvedBuf[PATH_MAX];
    char rootBuf[PATH_MAX];
    if (!realpath(resolvedPath.c_str(), resolvedBuf)) return false;
    if (!realpath(root.c_str(), rootBuf)) return false;
    std::string resolved(resolvedBuf);
    std::string rootResolved(rootBuf);
    return resolved.find(rootResolved) == 0;
}
```

## Common Pitfalls

| Symptom | Cause | Fix |
|---|---|---|
| Browser shows partial page then hangs | Content-Length doesn't match actual body size | Always compute Content-Length from the actual serialized body, not estimated |
| Connection hangs after response | Missing `\r\n` after last header (empty line before body) | Ensure `serializeHeaders()` ends with `\r\n\r\n` |
| Large POST body causes OOM | Buffering entire body in memory | Stream to temp file when Content-Length > threshold |
| Static files return 200 with wrong content | Path traversal: `GET /../../../etc/passwd` | Resolve real path, verify it starts with static root |
| Partial HTML renders, then stops | Response gzip-compressed but Content-Length is uncompressed size | Set Content-Length to compressed size, add Content-Encoding: gzip |
| Keep-alive connection breaks after first request | Parser state not reset between requests | Call `parser.reset()` after dispatching response |
| Request parsing fails randomly | Assuming entire request arrives in one `recv()` call | Use incremental parser, handle partial reads |
| Headers parsed incorrectly | Case-sensitive header lookup | Store all header names as lowercase |
| Binary file served as text | Wrong or missing Content-Type | Use MIME type map based on file extension |
| Browser caches stale files after deploy | No cache invalidation | Use ETag + If-None-Match, or versioned filenames (Vite does this) |
| SPA fallback pages cached with long TTL | Cache-Control based on request path `/` instead of resolved file | Base cache-control on the resolved file path (e.g., `index.html` always gets `must-revalidate`) |
| WebSocket data lost | EPOLLIN and EPOLLOUT treated as mutually exclusive (else-if) | Handle both events in the same iteration — read first, then check if connection still exists, then write |
| WS flush error on fast close crashes server | Peer closes before 101 response fully sent (e.g., React StrictMode double-mount) | For WS connections, flush errors re-arm EPOLLIN and let epoll detect the dead peer instead of closing immediately |
