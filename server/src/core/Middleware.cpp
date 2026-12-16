#include "Middleware.h"

#include <regex>

#include <fcntl.h>
#include "Connection.h"
#include "HttpParser.h"
#include "RateLimiter.h"
#include "../db/Database.h"
#include "../util/Config.h"
#include "../util/Constants.h"
#include "../util/FileUtil.h"
#include "../util/Logger.h"
#include "../util/RangeParser.h"
#include "../util/StringUtil.h"

#include <algorithm>
#include <filesystem>
#include <iomanip>
#include <sstream>
#include <utility>
#include <zlib.h>

namespace forge {

static bool shouldCompress(const std::string& contentType, size_t bodySize) {
    if (bodySize < constants::GZIP_MIN_BODY_SIZE) return false;

    static const std::string compressible[] = {
        "text/", "application/json", "application/javascript",
        "application/xml", "image/svg+xml",
    };
    for (const auto& prefix : compressible) {
        if (contentType.compare(0, prefix.size(), prefix) == 0) return true;
    }
    return false;
}

static std::string gzipCompress(const std::string& input) {
    z_stream zs{};
    if (deflateInit2(&zs, Z_DEFAULT_COMPRESSION, Z_DEFLATED,
                     15 | 16, 8, Z_DEFAULT_STRATEGY) != Z_OK) {
        return {};
    }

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

void RequestContext::applyCommonHeaders(HttpResponse& response) {
    // Merge middleware-set headers (don't overwrite if already set on response)
    for (const auto& [key, value] : responseHeaders) {
        if (response.headers.find(key) == response.headers.end()) {
            response.headers[key] = value;
        }
    }

    // Set X-Request-Id
    response.setHeader("X-Request-Id", requestId);

    // Compute and set X-Response-Time from startTime
    auto now = std::chrono::steady_clock::now();
    double ms = std::chrono::duration<double, std::milli>(now - startTime).count();
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(2) << ms << "ms";
    response.setHeader("X-Response-Time", oss.str());

    // Set Connection header
    bool keepAlive = request.isKeepAlive();
    response.setHeader("Connection", keepAlive ? "keep-alive" : "close");
}

void RequestContext::respond(HttpResponse response) {
    applyCommonHeaders(response);

    // Gzip compression
    if (!response.body.empty()) {
        auto acceptEncoding = request.getHeader("accept-encoding");
        if (acceptEncoding.find("gzip") != std::string::npos) {
            auto ctIt = response.headers.find("Content-Type");
            std::string ct = (ctIt != response.headers.end()) ? ctIt->second : "";
            if (shouldCompress(ct, response.body.size())) {
                std::string compressed = gzipCompress(response.body);
                if (!compressed.empty() && compressed.size() < response.body.size()) {
                    response.body = std::move(compressed);
                    response.headers["Content-Encoding"] = "gzip";
                    response.headers["Content-Length"] = std::to_string(response.body.size());
                    auto vary = response.headers.find("Vary");
                    if (vary == response.headers.end() || vary->second.empty()) {
                        response.headers["Vary"] = "Accept-Encoding";
                    } else if (vary->second.find("Accept-Encoding") == std::string::npos) {
                        vary->second += ", Accept-Encoding";
                    }
                }
            }
        }
    }

    // Store status for logging middleware
    responseStatus = response.statusCode;

    // Serialize and write to connection
    std::string serialized = response.serialize();
    connection.writeBuffer.clear();
    connection.writePos = 0;
    if (!connection.appendWrite(serialized)) {
        // Write buffer cap exceeded — send minimal 503 and close
        connection.writeBuffer.clear();
        std::string errResp = "HTTP/1.1 503 Service Unavailable\r\n"
                              "Content-Length: 0\r\n"
                              "Connection: close\r\n\r\n";
        connection.writeBuffer.assign(errResp.begin(), errResp.end());
        connection.state = ConnectionState::Writing;
        connection.keepAlive = false;
        return;
    }
    connection.state = ConnectionState::Writing;
    connection.keepAlive = request.isKeepAlive();
}

void RequestContext::respondStreamingFile(HttpResponse response,
                                          std::ifstream file,
                                          int64_t bodyLength) {
    applyCommonHeaders(response);
    // The caller may have set Content-Length already; enforce correctness.
    response.setHeader("Content-Length", std::to_string(bodyLength));
    response.body.clear();

    responseStatus = response.statusCode;

    std::string headers = response.serializeHeaders();
    connection.writeBuffer.clear();
    connection.writePos = 0;
    if (!connection.appendWrite(headers)) {
        connection.state = ConnectionState::Closing;
        return;
    }

    // Mirror StaticFileHandler: read first chunk into the write buffer so the
    // response starts heading to the socket without waiting for another
    // event-loop tick. Remainder (if any) drains from streamSource.
    std::vector<char> chunk(constants::FILE_CHUNK_SIZE);
    size_t firstChunkSize = std::min(static_cast<size_t>(bodyLength),
                                     constants::FILE_CHUNK_SIZE);
    file.read(chunk.data(), static_cast<std::streamsize>(firstChunkSize));
    auto bytesRead = file.gcount();
    if (bytesRead > 0) {
        if (!connection.appendWrite(chunk.data(), static_cast<size_t>(bytesRead))) {
            connection.state = ConnectionState::Closing;
            return;
        }
    }

    size_t remaining = static_cast<size_t>(bodyLength) - static_cast<size_t>(bytesRead);
    if (remaining > 0) {
        connection.streamSource.file = std::move(file);
        connection.streamSource.remaining = remaining;
    }

    connection.state = ConnectionState::Writing;
    connection.keepAlive = request.isKeepAlive();
}

void RequestContext::respondStreamingFd(HttpResponse response, UniqueFd fileFd,
                                        int64_t offset, int64_t bodyLength) {
    applyCommonHeaders(response);
    response.setHeader("Content-Length", std::to_string(bodyLength));
    response.body.clear();
    responseStatus = response.statusCode;

    connection.writeBuffer.clear();
    connection.writePos = 0;
    if (!connection.appendWrite(response.serializeHeaders())) {
        connection.state = ConnectionState::Closing;
        return;
    }
    if (bodyLength > 0) {
        connection.streamSource.close();
        connection.streamSource.fileFd = std::move(fileFd);
        connection.streamSource.offset = static_cast<off_t>(offset);
        connection.streamSource.remaining = static_cast<size_t>(bodyLength);
    }
    connection.state = ConnectionState::Writing;
    connection.keepAlive = request.isKeepAlive();
}

std::string RequestContext::queryParam(const std::string& key, const std::string& def) const {
    auto it = request.queryParams.find(key);
    return (it != request.queryParams.end()) ? it->second : def;
}

std::vector<std::string> RequestContext::queryParamAll(const std::string& key) const {
    std::vector<std::string> values;
    const std::string& qs = request.queryString;
    std::size_t pos = 0;
    while (pos < qs.size()) {
        std::size_t amp = qs.find('&', pos);
        if (amp == std::string::npos) amp = qs.size();
        const std::string pair = qs.substr(pos, amp - pos);
        const std::size_t eq = pair.find('=');
        const std::string k = HttpParser::urlDecode(pair.substr(0, eq), true);
        if (k == key) {
            values.push_back(eq == std::string::npos ? std::string()
                                                     : HttpParser::urlDecode(pair.substr(eq + 1), true));
        }
        pos = amp + 1;
    }
    return values;
}

int RequestContext::queryParamInt(const std::string& key, int def) const {
    auto it = request.queryParams.find(key);
    if (it == request.queryParams.end()) return def;
    return StringUtil::toInt(it->second).value_or(def);
}

Handler buildMiddlewareChain(Handler handler, const std::vector<MiddlewareFn>& middleware) {
    Handler current = std::move(handler);
    // Wrap in reverse order so first middleware in list is outermost
    for (auto it = middleware.rbegin(); it != middleware.rend(); ++it) {
        MiddlewareFn mw = *it;
        current = [mw, next = std::move(current)](RequestContext& ctx) {
            mw(ctx, next);
        };
    }
    return current;
}

HeldRequest HeldRequest::from(const RequestContext& ctx) {
    HeldRequest h;
    h.pathParams = ctx.pathParams;
    h.userId = ctx.userId;
    h.userRole = ctx.userRole;
    h.tokenId = ctx.tokenId;
    h.tokenScopes = ctx.tokenScopes;
    h.tokenName = ctx.tokenName;
    h.clientIp = ctx.clientIp;
    h.viaTrustedProxy = ctx.viaTrustedProxy;
    h.requestId = ctx.requestId;
    h.startTime = ctx.startTime;
    h.responseHeaders = ctx.responseHeaders;
    h.parsedBody = ctx.parsedBody;
    return h;
}

void HeldRequest::restoreInto(RequestContext& ctx) const {
    ctx.pathParams = pathParams;
    ctx.userId = userId;
    ctx.userRole = userRole;
    ctx.tokenId = tokenId;
    ctx.tokenScopes = tokenScopes;
    ctx.tokenName = tokenName;
    ctx.clientIp = clientIp;
    ctx.viaTrustedProxy = viaTrustedProxy;
    ctx.requestId = requestId;
    ctx.startTime = startTime;
    ctx.responseHeaders = responseHeaders;
    ctx.parsedBody = parsedBody;
}

void whenAnswered(RequestContext& ctx, std::function<void(RequestContext&)> fn) {
    if (ctx.held && ctx.connection.held) {
        ctx.connection.held->onAnswered.push_back(std::move(fn));
        return;
    }
    fn(ctx);
}

void LoggingMiddleware(RequestContext& ctx, MiddlewareNext next) {
    next(ctx);
    if (ctx.held) return;  // logged when the parked request is answered
    logRequestCompleted(ctx);
}

void logRequestCompleted(const RequestContext& ctx) {
    double durationMs = std::chrono::duration<double, std::milli>(
        std::chrono::steady_clock::now() - ctx.startTime).count();

    nlohmann::json logCtx = {
        {"request_id", ctx.requestId},
        {"method", ctx.request.method},
        {"path", ctx.request.pathForLog()},
        {"status", ctx.responseStatus},
        {"duration_ms", durationMs},
        {"client_ip", ctx.clientIp.empty() ? ctx.connection.clientIp : ctx.clientIp}
    };
    if (ctx.userId > 0) {
        logCtx["user_id"] = ctx.userId;
    }
    Logger::info("http", "Request completed", logCtx);
}

std::string corsOriginFor(const std::vector<std::string>& allowedOrigins,
                          const std::string& requestOrigin) {
    if (allowedOrigins.empty()) return "";
    if (!requestOrigin.empty() &&
        std::find(allowedOrigins.begin(), allowedOrigins.end(), requestOrigin) != allowedOrigins.end()) {
        return requestOrigin;
    }
    return allowedOrigins.front();
}

MiddlewareFn makeCorsMiddleware(const std::string& allowedOrigin) {
    return makeCorsMiddleware(std::vector<std::string>{allowedOrigin});
}

MiddlewareFn makeCorsMiddleware(std::vector<std::string> allowedOrigins) {
    return [allowedOrigins = std::move(allowedOrigins)](RequestContext& ctx, MiddlewareNext next) {
        ctx.responseHeaders["Access-Control-Allow-Origin"] =
            corsOriginFor(allowedOrigins, ctx.request.getHeader("origin"));
        ctx.responseHeaders["Vary"] = "Origin";
        ctx.responseHeaders["Access-Control-Allow-Credentials"] = "true";
        ctx.responseHeaders["Access-Control-Expose-Headers"] =
            "Content-Range, Accept-Ranges, X-Request-Id, X-Response-Time";

        if (ctx.request.method == "OPTIONS") {
            HttpResponse resp;
            resp.statusCode = 204;
            resp.statusText = "No Content";
            resp.setHeader("Access-Control-Allow-Methods",
                            "GET, POST, PUT, DELETE, PATCH, OPTIONS");
            resp.setHeader("Access-Control-Allow-Headers",
                            "Content-Type, Authorization");
            resp.setHeader("Access-Control-Max-Age", std::to_string(constants::CORS_MAX_AGE_SECONDS));
            resp.headers["Content-Length"] = "0";
            ctx.respond(std::move(resp));
            return;
        }

        next(ctx);
    };
}

void JsonBodyMiddleware(RequestContext& ctx, MiddlewareNext next) {
    auto ct = ctx.request.getHeader("content-type");
    if (ct.find("application/json") != std::string::npos && !ctx.request.body.empty()) {
        try {
            ctx.parsedBody = Json::parse(ctx.request.body);
        } catch (const std::exception&) {
            ctx.respond(HttpResponse::badRequest("Invalid JSON body"));
            return;
        }
    }
    next(ctx);
}

bool isGamesPath(const std::string& path) {
    return path.rfind("/games/", 0) == 0;
}

namespace {

struct FramingRules {
    std::string gamesOrigin;     // "" = games are same-origin
    std::string gamesAncestors;  // frame-ancestors for /games/* with a games origin
};

void applySecurityHeaders(RequestContext& ctx, const std::string& hsts, const FramingRules& framing) {
    ctx.responseHeaders["X-Content-Type-Options"] = "nosniff";
    ctx.responseHeaders["Referrer-Policy"] = "strict-origin-when-cross-origin";
    if (!hsts.empty()) ctx.responseHeaders["Strict-Transport-Security"] = hsts;
    if (isGamesPath(ctx.request.path)) {
        // Game builds (fix list 80): WebAssembly may compile, and only Forge's own
        // pages may frame them. No WebSocket, no other origin. With a games origin
        // (audit S-03) those pages are another origin: frame-ancestors names them,
        // and X-Frame-Options (which can't) is left out.
        const bool split = !framing.gamesOrigin.empty();
        if (!split) ctx.responseHeaders["X-Frame-Options"] = "SAMEORIGIN";
        ctx.responseHeaders["Content-Security-Policy"] =
            "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; "
            "media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; "
            "base-uri 'self'; form-action 'none'; frame-ancestors " +
            (split ? framing.gamesAncestors : std::string("'self'"));
    } else {
        ctx.responseHeaders["X-Frame-Options"] = "DENY";
        ctx.responseHeaders["Content-Security-Policy"] =
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; connect-src 'self'; "
            "media-src 'self' blob:; " +
            (framing.gamesOrigin.empty() ? std::string()
                                         : "frame-src 'self' " + framing.gamesOrigin + "; ") +
            "frame-ancestors 'none'";
    }
}

}  // namespace

void SecurityHeadersMiddleware(RequestContext& ctx, MiddlewareNext next) {
    static const std::string kDefault = DEFAULT_HSTS;
    applySecurityHeaders(ctx, kDefault, {});
    next(ctx);
}

MiddlewareFn makeSecurityHeadersMiddleware(std::string hstsValue) {
    return makeSecurityHeadersMiddleware(std::move(hstsValue), "", {});
}

MiddlewareFn makeSecurityHeadersMiddleware(std::string hstsValue, std::string gamesOrigin,
                                           std::vector<std::string> appOrigins) {
    FramingRules framing;
    framing.gamesOrigin = std::move(gamesOrigin);
    for (const auto& o : appOrigins) {
        if (o.empty() || o == "*") continue;
        if (!framing.gamesAncestors.empty()) framing.gamesAncestors += ' ';
        framing.gamesAncestors += o;
    }
    // No app origin listed: nothing may frame the games (safe, but the play page breaks).
    if (framing.gamesAncestors.empty()) framing.gamesAncestors = "'none'";
    return [hsts = std::move(hstsValue), framing](RequestContext& ctx, MiddlewareNext next) {
        applySecurityHeaders(ctx, hsts, framing);
        next(ctx);
    };
}

std::string gamesOriginFromConfig(const Config& config) {
    std::string o = config.get("games_origin", "");
    while (!o.empty() && o.back() == '/') o.pop_back();
    if (o.empty()) return "";
    static const std::regex kOrigin(R"(^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$)");
    if (!std::regex_match(o, kOrigin)) {
        Logger::error("general", "games_origin is not a bare origin (https://host[:port]); ignored",
                      {{"games_origin", o}});
        return "";
    }
    return o;
}

std::string hstsValueFromConfig(const Config& config) {
    const int64_t maxAge = config.getInt64("hsts_max_age", 31536000);
    if (maxAge <= 0) return "";
    std::string value = "max-age=" + std::to_string(maxAge);
    if (config.getBool("hsts_include_subdomains", false)) value += "; includeSubDomains";
    return value;
}

std::string trustedForwardedProto(const RequestContext& ctx) {
    return ctx.viaTrustedProxy ? ctx.request.getHeader("x-forwarded-proto") : std::string();
}

bool isDirectLoopbackRequest(const RequestContext& ctx) {
    const std::string& peer = ctx.connection.clientIp;
    const bool loopback = peer == "::1" || peer.rfind("127.", 0) == 0 ||
                          peer.rfind("::ffff:127.", 0) == 0;
    if (!loopback) return false;
    for (const char* h : {"x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host"}) {
        if (!ctx.request.getHeader(h).empty()) return false;
    }
    return true;
}

std::string effectiveClientIp(const RequestContext& ctx,
                              const std::vector<std::string>& trustedProxies) {
    const std::string& peer = ctx.connection.clientIp;
    if (std::find(trustedProxies.begin(), trustedProxies.end(), peer) != trustedProxies.end()) {
        std::string xff = ctx.request.getHeader("x-forwarded-for");
        if (!xff.empty()) {
            // Single trusted hop: the rightmost entry is the IP the proxy observed.
            size_t comma = xff.rfind(',');
            return StringUtil::trim(comma == std::string::npos ? xff : xff.substr(comma + 1));
        }
    }
    return peer;
}

MiddlewareFn makeRateLimitMiddleware(RateLimiter& limiter,
                                     std::vector<std::string> trustedProxies) {
    return [limiterPtr = &limiter, trusted = std::move(trustedProxies)](
               RequestContext& ctx, MiddlewareNext next) {
        std::string ip = effectiveClientIp(ctx, trusted);
        ctx.clientIp = ip;  // surface to LoggingMiddleware
        ctx.viaTrustedProxy = std::find(trusted.begin(), trusted.end(), ctx.connection.clientIp) != trusted.end();
        if (!limiterPtr->allow(ip)) {
            ctx.respond(HttpResponse::tooManyRequests(limiterPtr->retryAfterSeconds()));
            return;
        }
        next(ctx);
    };
}

std::optional<int> parsePathInt(RequestContext& ctx, const std::string& name) {
    auto it = ctx.pathParams.find(name);
    if (it == ctx.pathParams.end()) {
        ctx.respond(HttpResponse::badRequest("Missing path parameter: " + name));
        return std::nullopt;
    }
    try {
        return std::stoi(it->second);
    } catch (...) {
        ctx.respond(HttpResponse::badRequest("Invalid " + name));
        return std::nullopt;
    }
}

std::optional<std::string> parsePathString(RequestContext& ctx, const std::string& name) {
    auto it = ctx.pathParams.find(name);
    if (it == ctx.pathParams.end() || it->second.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing path parameter: " + name));
        return std::nullopt;
    }
    return it->second;
}

bool requireJsonBody(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return false;
    }
    return true;
}

std::optional<std::string> requireBodyString(RequestContext& ctx, const char* field) {
    if (!ctx.parsedBody || !ctx.parsedBody->contains(field) ||
        !(*ctx.parsedBody)[field].is_string()) {
        ctx.respond(HttpResponse::badRequest(std::string("Missing '") + field + "' field"));
        return std::nullopt;
    }
    return (*ctx.parsedBody)[field].get<std::string>();
}

std::optional<int> requireBodyInt(RequestContext& ctx, const char* field) {
    if (!ctx.parsedBody || !ctx.parsedBody->contains(field) ||
        !(*ctx.parsedBody)[field].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest(std::string("Missing '") + field + "' field"));
        return std::nullopt;
    }
    return (*ctx.parsedBody)[field].get<int>();
}

std::optional<int> optionalBodyInt(RequestContext& ctx, const char* field) {
    if (!ctx.parsedBody || !ctx.parsedBody->contains(field) ||
        !(*ctx.parsedBody)[field].is_number_integer()) {
        return std::nullopt;  // absent / null / wrong-type ⇒ "no value" (no 400)
    }
    return (*ctx.parsedBody)[field].get<int>();
}

bool validateMaxLength(RequestContext& ctx, const std::string& value,
                       const std::string& fieldName, size_t maxLength) {
    if (value.size() > maxLength) {
        ctx.respond(HttpResponse::badRequest(
            fieldName + " exceeds maximum length of " + std::to_string(maxLength)));
        return false;
    }
    return true;
}

int parseLimit(RequestContext& ctx) {
    int limit = ctx.queryParamInt("limit", constants::DEFAULT_LIST_LIMIT);
    if (limit <= 0 || limit > constants::MAX_LIST_LIMIT) limit = constants::DEFAULT_LIST_LIMIT;
    return limit;
}

JsonValue buildPaginatedResponse(std::vector<Row>& rows, int limit) {
    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue result;
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        JsonValue cursor;
        cursor["created_at"] = last.get("created_at");
        cursor["id"] = last.getInt("id");
        result["next_cursor"] = std::move(cursor);
    }
    return result;
}

namespace {

struct ResolvedServe {
    int64_t totalSize;
    int64_t bodyStart;
    int64_t bodyLength;
    bool isPartial;
    std::optional<ByteRange> range;
    std::string contentDisposition;
    std::string etag;
    std::string cacheControl;
};

void setValidator(HttpResponse& response, const std::string& etag,
                  const std::string& cacheControl) {
    if (etag.empty()) return;
    response.setHeader("ETag", etag);
    response.setHeader("Cache-Control", cacheControl.empty() ? "private, no-cache" : cacheControl);
}

// Small bodies keep the buffered path — ctx.respond() handles gzip and common
// headers for things like cover art and thumbnails.
void serveFileBuffered(RequestContext& ctx, const ServeFileOptions& opts,
                       const ResolvedServe& r) {
    std::string data = FileUtil::readFileRange(opts.filepath, r.bodyStart, r.bodyLength);
    HttpResponse response = r.isPartial
        ? HttpResponse::partialContent(data, opts.mimeType,
                                        r.range->start, r.range->end, r.totalSize)
        : HttpResponse::fileContent(data, opts.mimeType);
    response.setHeader("Content-Disposition", r.contentDisposition);
    if (!r.isPartial) response.setHeader("Accept-Ranges", "bytes");
    setValidator(response, r.etag, r.cacheControl);
    ctx.respond(std::move(response));
}

// Large bodies hand an open fd to Connection::streamSource; the event loop sends it with
// sendfile(2) from r.bodyStart, without copying it through memory (item 21, 1f).
void serveFileStreaming(RequestContext& ctx, const ServeFileOptions& opts,
                        const ResolvedServe& r) {
    UniqueFd fd(::open(opts.filepath.c_str(), O_RDONLY | O_CLOEXEC));
    if (!fd) {
        ctx.respond(HttpResponse::serverError("Failed to open file for streaming"));
        return;
    }

    HttpResponse response;
    if (r.isPartial) {
        response.statusCode = 206;
        response.statusText = "Partial Content";
        response.setHeader("Content-Range",
            "bytes " + std::to_string(r.range->start) + "-" +
            std::to_string(r.range->end) + "/" + std::to_string(r.totalSize));
    } else {
        response.statusCode = 200;
        response.statusText = "OK";
    }
    response.setHeader("Content-Type", opts.mimeType);
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Disposition", r.contentDisposition);
    setValidator(response, r.etag, r.cacheControl);

    ctx.respondStreamingFd(std::move(response), std::move(fd), r.bodyStart, r.bodyLength);
}

}  // namespace

bool etagMatches(const std::string& ifNoneMatch, const std::string& etag) {
    if (etag.empty() || ifNoneMatch.empty()) return false;
    // RFC 9110 13.1.2: "*" or a comma-separated list; weak comparison (W/ ignored).
    size_t pos = 0;
    while (pos <= ifNoneMatch.size()) {
        size_t comma = ifNoneMatch.find(',', pos);
        std::string tag = ifNoneMatch.substr(pos, comma == std::string::npos ? std::string::npos
                                                                               : comma - pos);
        size_t b = tag.find_first_not_of(" \t");
        size_t e = tag.find_last_not_of(" \t");
        tag = (b == std::string::npos) ? "" : tag.substr(b, e - b + 1);
        if (tag.rfind("W/", 0) == 0) tag = tag.substr(2);
        if (tag == "*" || tag == etag) return true;
        if (comma == std::string::npos) break;
        pos = comma + 1;
    }
    return false;
}

void serveFile(RequestContext& ctx, const ServeFileOptions& opts,
               const std::string& cacheControl) {
    int64_t totalSize = static_cast<int64_t>(std::filesystem::file_size(opts.filepath));

    // Validator for repeat fetches (thumbnails, cover art, re-opened files): a client
    // that already has this version gets 304 with no body. If-None-Match is checked
    // before Range (RFC 9110 13.2.2). "private, no-cache": the browser may keep it but
    // must ask first, and no shared cache keeps a logged-in user's file.
    std::string etag = FileUtil::computeETag(opts.filepath);
    if (etagMatches(ctx.request.getHeader("if-none-match"), etag)) {
        auto resp = HttpResponse::notModified();
        resp.setHeader("ETag", etag);
        resp.setHeader("Cache-Control",
                       cacheControl.empty() ? "private, no-cache" : cacheControl);
        ctx.respond(std::move(resp));
        return;
    }

    auto range = parseRangeHeader(opts.rangeHeader, totalSize);

    if (range && range->start == RANGE_UNSATISFIABLE) {
        ctx.respond(HttpResponse::rangeNotSatisfiable(totalSize));
        return;
    }

    ResolvedServe r;
    r.totalSize = totalSize;
    r.range = range;
    r.bodyStart = range ? range->start : 0;
    r.bodyLength = range ? (range->end - range->start + 1) : totalSize;
    r.isPartial = range.has_value();
    r.contentDisposition = HttpResponse::contentDisposition(opts.disposition, opts.filename);
    r.etag = etag;
    r.cacheControl = cacheControl;

    if (r.bodyLength <= static_cast<int64_t>(constants::FILE_CHUNK_SIZE)) {
        serveFileBuffered(ctx, opts, r);
    } else {
        serveFileStreaming(ctx, opts, r);
    }
}

std::optional<std::vector<MultipartPart>> parseMultipart(RequestContext& ctx) {
    std::string contentType = ctx.request.getHeader("content-type");
    std::string boundary = MultipartParser::extractBoundary(contentType);
    if (boundary.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing or invalid multipart boundary"));
        return std::nullopt;
    }

    auto parts = MultipartParser::parse(ctx.request.body, boundary);
    if (parts.empty()) {
        ctx.respond(HttpResponse::badRequest("No parts found in multipart body"));
        return std::nullopt;
    }

    return parts;
}

} // namespace forge
