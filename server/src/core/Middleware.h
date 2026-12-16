#pragma once

#include "HttpResponse.h"
#include "../util/UniqueFd.h"
#include "../util/Json.h"
#include "../util/MultipartParser.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <cstdint>
#include <fstream>
#include <functional>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace forge {

struct HttpRequest;
struct Connection;
struct RequestContext;

// A request answered later, off the event loop (audit A-18). The fd plus the
// connection's own id, so a reply for a connection that closed (and whose fd
// number was reused) is dropped instead of reaching a stranger.
struct ReplyHandle {
    int fd = -1;
    uint64_t connId = 0;
};

// Implemented by the Server. Event-loop thread only.
class Deferrer {
public:
    virtual ~Deferrer() = default;
    // Park this request: the handler returns without answering; the connection
    // waits (reads nothing more) until resume() or until it closes.
    virtual ReplyHandle hold(RequestContext& ctx) = 0;
    // Rebuild the parked request's context and run `then` on it, which must
    // answer it (ctx.respond...). Dropped when the connection is gone.
    virtual void resume(ReplyHandle handle, std::function<void(RequestContext&)> then) = 0;
};

struct RequestContext {
    const HttpRequest& request;
    Connection& connection;

    std::unordered_map<std::string, std::string> pathParams;

    // Auth (populated by future auth middleware)
    int userId = 0;
    std::string userRole;

    // API token behind this request (Forge Hub F-08): 0 for a normal login.
    // Set only by the auth middleware on a route wired with a scope the token
    // holds. tokenName feeds the note source "token:{name}".
    int tokenId = 0;
    std::vector<std::string> tokenScopes;
    std::string tokenName;

    // Effective client IP for this request (honours X-Forwarded-For from a
    // trusted proxy). Set by the rate-limit middleware; falls back to the
    // socket peer (connection.clientIp) when unset.
    std::string clientIp;
    // True when the socket peer is in trusted_proxies (set by the rate-limit
    // middleware). Only then are X-Forwarded-* headers believed (audit A-21).
    bool viaTrustedProxy = false;

    // Request metadata
    std::string requestId;
    std::chrono::steady_clock::time_point startTime;

    // Middleware-set response headers (merged into response by respond())
    std::unordered_map<std::string, std::string> responseHeaders;

    // Parsed JSON body (populated by JsonBodyMiddleware)
    std::optional<JsonValue> parsedBody;

    // Response tracking (for logging middleware)
    int responseStatus = 0;

    // Set by the Server when requests on this connection can be parked and
    // answered later (null in in-process tests: work then runs inline).
    Deferrer* deferrer = nullptr;
    // hold() was called: the answer comes later, from resume().
    bool held = false;

    RequestContext(const HttpRequest& req, Connection& conn)
        : request(req), connection(conn) {}

    void respond(HttpResponse response);

    // Stream a file's contents to the socket without buffering the body in
    // memory. Caller sets status + headers on `response` (except
    // Content-Length, which this method overrides), opens and seeks `file`,
    // and passes the number of bytes to stream. Flow mirrors
    // StaticFileHandler: write headers + first 64 KB chunk into the
    // connection write buffer, then hand the open fstream off to
    // `conn.streamSource` for the event loop to drain.
    void respondStreamingFile(HttpResponse response,
                              std::ifstream file,
                              int64_t bodyLength);

    // Same, from an open file descriptor and an offset (fix-list item 21, 1f): only the
    // headers go in the write buffer; the body is sent with sendfile(2) by the event loop
    // (see FileStream.h). Used by serveFile and StaticFileHandler for large bodies.
    void respondStreamingFd(HttpResponse response, UniqueFd fileFd, int64_t offset,
                            int64_t bodyLength);

    // Apply middleware headers, request ID, response time, and connection header to a response.
    // Used by respond() and StaticFileHandler for streamed responses.
    void applyCommonHeaders(HttpResponse& response);

    // Helpers
    std::string queryParam(const std::string& key, const std::string& def = "") const;
    int queryParamInt(const std::string& key, int def = 0) const;
    // Every value of a repeated key (?tag=a&tag=b), in order; queryParam keeps only the last.
    std::vector<std::string> queryParamAll(const std::string& key) const;
};

// What hold() keeps of a parked request (the HttpRequest itself stays in the
// connection's parser, which isn't reset while the connection waits).
struct HeldRequest {
    std::unordered_map<std::string, std::string> pathParams;
    int userId = 0;
    std::string userRole;
    int tokenId = 0;
    std::vector<std::string> tokenScopes;
    std::string tokenName;
    std::string clientIp;
    bool viaTrustedProxy = false;
    std::string requestId;
    std::chrono::steady_clock::time_point startTime;
    std::unordered_map<std::string, std::string> responseHeaders;
    std::optional<JsonValue> parsedBody;
    // whenAnswered() callbacks registered after the request was parked.
    std::vector<std::function<void(RequestContext&)>> onAnswered;

    static HeldRequest from(const RequestContext& ctx);
    void restoreInto(RequestContext& ctx) const;
};

// Run `fn` once this request has its answer: now if it has one, else when a
// parked request (audit A-18) is answered. For code that reads
// ctx.responseStatus after calling a handler (e.g. the security alerts).
void whenAnswered(RequestContext& ctx, std::function<void(RequestContext&)> fn);

// The "Request completed" log line (LoggingMiddleware; a parked request logs
// it when it is finally answered).
void logRequestCompleted(const RequestContext& ctx);

using MiddlewareNext = std::function<void(RequestContext&)>;
using MiddlewareFn = std::function<void(RequestContext&, MiddlewareNext)>;
using Handler = std::function<void(RequestContext&)>;

// Build a handler wrapped in middleware (first middleware in list = outermost)
Handler buildMiddlewareChain(Handler handler, const std::vector<MiddlewareFn>& middleware);

// Built-in middleware
void LoggingMiddleware(RequestContext& ctx, MiddlewareNext next);
// CORS for a list of allowed origins (public-Forge N7): a request whose Origin is
// in the list gets that origin back; any other request gets the first entry
// (which a browser then refuses, as before). Always sends Vary: Origin.
MiddlewareFn makeCorsMiddleware(std::vector<std::string> allowedOrigins);
MiddlewareFn makeCorsMiddleware(const std::string& allowedOrigin);
// The Access-Control-Allow-Origin value for a request Origin (rule above).
std::string corsOriginFor(const std::vector<std::string>& allowedOrigins,
                          const std::string& requestOrigin);
void JsonBodyMiddleware(RequestContext& ctx, MiddlewareNext next);
class Config;
// Security headers with the default HSTS value (DEFAULT_HSTS below).
void SecurityHeadersMiddleware(RequestContext& ctx, MiddlewareNext next);
// Same, with a configured Strict-Transport-Security value; empty = no HSTS header.
// Browsers ignore HSTS on plain-HTTP responses, so localhost and LAN dev are unaffected.
MiddlewareFn makeSecurityHeadersMiddleware(std::string hstsValue);
// Audit S-03: with a games origin (games_origin), Forge's pages may frame it
// (frame-src) and /games/* may be framed only by `appOrigins` (frame-ancestors).
// Empty gamesOrigin = the same-origin rules above.
MiddlewareFn makeSecurityHeadersMiddleware(std::string hstsValue, std::string gamesOrigin,
                                           std::vector<std::string> appOrigins);
// games_origin from server.conf: "" when unset or not a bare http(s) origin (logged).
std::string gamesOriginFromConfig(const Config& config);
inline constexpr const char* DEFAULT_HSTS = "max-age=31536000";
// HSTS value from server.conf: hsts_max_age (seconds, default 31536000; 0 = off) and
// hsts_include_subdomains (default false: the domain may host other sites).
class Config;
std::string hstsValueFromConfig(const Config& config);

// True when the request came straight from this machine: the socket peer is a
// loopback address and no proxy forwarding header is present. Proxies on the same
// box (tailscale serve, Newt/Traefik) add X-Forwarded-For, so their traffic is not
// "direct" even though their socket peer is 127.0.0.1. Used for /readyz (N8).
bool isDirectLoopbackRequest(const RequestContext& ctx);
// True for /games/... (game builds, fix list 80): their own CSP and framing rule.
bool isGamesPath(const std::string& path);

class RateLimiter;
MiddlewareFn makeRateLimitMiddleware(RateLimiter& limiter,
                                     std::vector<std::string> trustedProxies);

// Resolve the real client IP: if the socket peer is a trusted proxy and the
// request carries X-Forwarded-For, return the last (proxy-observed) entry;
// otherwise return the socket peer. Single trusted hop assumed.
std::string effectiveClientIp(const RequestContext& ctx,
                              const std::vector<std::string>& trustedProxies);

// X-Forwarded-Proto, but only from a trusted proxy (empty otherwise): for the
// cookie Secure flag, so a client can't claim https for itself (audit A-21).
std::string trustedForwardedProto(const RequestContext& ctx);

// Parse an integer path parameter by name. Returns std::nullopt and sends 400 on failure.
std::optional<int> parsePathInt(RequestContext& ctx, const std::string& name);

// Parse a string path parameter by name. Returns std::nullopt and sends 400 on failure.
std::optional<std::string> parsePathString(RequestContext& ctx, const std::string& name);

// Extract a required string field from the parsed JSON body. Returns std::nullopt and sends 400 on failure.
std::optional<std::string> requireBodyString(RequestContext& ctx, const char* field);

// Extract a required integer field from the parsed JSON body. Returns std::nullopt and sends 400 on failure.
std::optional<int> requireBodyInt(RequestContext& ctx, const char* field);

// Extract an optional integer field from the parsed JSON body. Returns std::nullopt
// (without responding) when the field is absent, null, or not an integer — absence is legal.
std::optional<int> optionalBodyInt(RequestContext& ctx, const char* field);

// Check that ctx.parsedBody has a value. Returns false and sends 400 on failure.
bool requireJsonBody(RequestContext& ctx);

// Validate that a string field does not exceed maxLength. Returns false and sends 400 on failure.
bool validateMaxLength(RequestContext& ctx, const std::string& value,
                       const std::string& fieldName, size_t maxLength);

// Parse and clamp the "limit" query parameter to [1, MAX_LIST_LIMIT].
int parseLimit(RequestContext& ctx);

// Forward-declare Row for buildPaginatedResponse signature.
class Row;

// Build pagination envelope: pop extra row, set has_more, build next_cursor from last row's
// created_at + id. Returns a JSON object with "has_more" and optionally "next_cursor".
JsonValue buildPaginatedResponse(std::vector<Row>& rows, int limit);

// Parameters for serveFile. disposition is "attachment" or "inline".
struct ServeFileOptions {
    std::string filepath;
    std::string filename;
    std::string mimeType;
    std::string rangeHeader;
    std::string disposition;
};

// Serve a file with optional Range support. Bodies larger than FILE_CHUNK_SIZE
// stream directly from the fd via Connection::streamSource.
// Sends ETag (FileUtil::computeETag) and answers a matching If-None-Match with 304.
// cacheControl: empty = "private, no-cache" (revalidate). Game build files,
// whose URL names their build, pass a long immutable cache instead.
void serveFile(RequestContext& ctx, const ServeFileOptions& opts,
               const std::string& cacheControl = "");

// True when an If-None-Match header value matches etag ("*", lists, weak tags).
bool etagMatches(const std::string& ifNoneMatch, const std::string& etag);

// Extract multipart boundary and parse parts. Returns nullopt and sends 400 on failure.
std::optional<std::vector<MultipartPart>> parseMultipart(RequestContext& ctx);

// Map a ServiceError to the corresponding HttpResponse status code, plus a
// Retry-After header when the error carries retryAfterSeconds.
inline HttpResponse mapServiceError(const ServiceError& err) {
    HttpResponse response = [&err] {
        switch (err.code) {
            case ErrorCode::NotFound:           return HttpResponse::notFound(err.message);
            case ErrorCode::Unauthorized:       return HttpResponse::unauthorized(err.message);
            case ErrorCode::Forbidden:          return HttpResponse::forbidden(err.message);
            case ErrorCode::BadRequest:         return HttpResponse::badRequest(err.message);
            case ErrorCode::Conflict:           return HttpResponse::conflict(err.message);
            case ErrorCode::PayloadTooLarge:    return HttpResponse::payloadTooLarge(err.message);
            case ErrorCode::TooManyRequests:    return HttpResponse::tooManyRequests(err.message);
            case ErrorCode::BadGateway:         return HttpResponse::badGateway(err.message);
            case ErrorCode::ServiceUnavailable: return HttpResponse::serviceUnavailable(err.message);
            case ErrorCode::Internal:           return HttpResponse::serverError(err.message);
        }
        return HttpResponse::serverError(err.message);
    }();
    if (err.retryAfterSeconds > 0) {
        response.setHeader("Retry-After", std::to_string(err.retryAfterSeconds));
    }
    return response;
}

} // namespace forge
