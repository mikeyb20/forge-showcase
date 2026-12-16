#include "HttpResponse.h"

#include <nlohmann/json.hpp>

#include <cctype>
#include <cstring>

#include "../util/StringUtil.h"

namespace forge {

HttpResponse& HttpResponse::setHeader(const std::string& name, const std::string& value) {
    headers[name] = value;
    return *this;
}

HttpResponse& HttpResponse::setContentType(const std::string& type) {
    headers["Content-Type"] = type;
    return *this;
}

HttpResponse& HttpResponse::setBody(const std::string& b) {
    body = b;
    headers["Content-Length"] = std::to_string(body.size());
    return *this;
}

HttpResponse& HttpResponse::setJsonBody(const std::string& json) {
    headers["Content-Type"] = "application/json";
    body = json;
    headers["Content-Length"] = std::to_string(body.size());
    return *this;
}

std::string HttpResponse::serializeHeaders() const {
    std::string result;
    result += "HTTP/1.1 " + std::to_string(statusCode) + " " + statusText + "\r\n";
    for (const auto& [name, value] : headers) {
        result += name + ": " + value + "\r\n";
    }
    result += "\r\n";
    return result;
}

std::string HttpResponse::serialize() const {
    return serializeHeaders() + body;
}

HttpResponse HttpResponse::ok(const std::string& jsonBody) {
    HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setJsonBody(jsonBody);
    return resp;
}

HttpResponse HttpResponse::created(const std::string& jsonBody) {
    HttpResponse resp;
    resp.statusCode = 201;
    resp.statusText = "Created";
    resp.setJsonBody(jsonBody);
    return resp;
}

HttpResponse HttpResponse::accepted(const std::string& jsonBody) {
    HttpResponse resp;
    resp.statusCode = 202;
    resp.statusText = "Accepted";
    resp.setJsonBody(jsonBody);
    return resp;
}

HttpResponse HttpResponse::noContent() {
    HttpResponse resp;
    resp.statusCode = 204;
    resp.statusText = "No Content";
    resp.headers["Content-Length"] = "0";
    return resp;
}

HttpResponse HttpResponse::badRequest(const std::string& message) {
    return errorResponse(400, "Bad Request", message);
}

HttpResponse HttpResponse::unauthorized(const std::string& message) {
    return errorResponse(401, "Unauthorized", message);
}

HttpResponse HttpResponse::forbidden(const std::string& message) {
    return errorResponse(403, "Forbidden", message);
}

HttpResponse HttpResponse::notFound(const std::string& message) {
    return errorResponse(404, "Not Found", message);
}

HttpResponse HttpResponse::methodNotAllowed(const std::string& message) {
    return errorResponse(405, "Method Not Allowed", message);
}

HttpResponse HttpResponse::tooManyRequests(const std::string& message) {
    return errorResponse(429, "Too Many Requests", message);
}

HttpResponse HttpResponse::tooManyRequests(int retryAfterSeconds, const std::string& message) {
    auto resp = errorResponse(429, "Too Many Requests", message);
    resp.setHeader("Retry-After", std::to_string(retryAfterSeconds));
    return resp;
}

HttpResponse HttpResponse::serverError(const std::string& message) {
    return errorResponse(500, "Internal Server Error", message);
}

HttpResponse HttpResponse::badGateway(const std::string& message) {
    return errorResponse(502, "Bad Gateway", message);
}

HttpResponse HttpResponse::serviceUnavailable(const std::string& message) {
    return errorResponse(503, "Service Unavailable", message);
}

HttpResponse HttpResponse::conflict(const std::string& message) {
    return errorResponse(409, "Conflict", message);
}

HttpResponse HttpResponse::payloadTooLarge(const std::string& message) {
    return errorResponse(413, "Payload Too Large", message);
}

HttpResponse HttpResponse::fileContent(const std::string& b, const std::string& mimeType) {
    HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setContentType(mimeType);
    resp.setBody(b);
    return resp;
}

HttpResponse HttpResponse::partialContent(const std::string& b, const std::string& mimeType,
                                            int64_t rangeStart, int64_t rangeEnd, int64_t totalSize) {
    HttpResponse resp;
    resp.statusCode = 206;
    resp.statusText = "Partial Content";
    resp.setContentType(mimeType);
    resp.setBody(b);
    resp.setHeader("Accept-Ranges", "bytes");
    resp.setHeader("Content-Range",
        "bytes " + std::to_string(rangeStart) + "-" + std::to_string(rangeEnd) +
        "/" + std::to_string(totalSize));
    return resp;
}

HttpResponse HttpResponse::rangeNotSatisfiable(int64_t totalSize) {
    HttpResponse resp;
    resp.statusCode = 416;
    resp.statusText = "Range Not Satisfiable";
    resp.headers["Content-Length"] = "0";
    resp.setHeader("Content-Range", "bytes */" + std::to_string(totalSize));
    return resp;
}

HttpResponse HttpResponse::notModified() {
    HttpResponse resp;
    resp.statusCode = 304;
    resp.statusText = "Not Modified";
    resp.headers["Content-Length"] = "0";
    return resp;
}

HttpResponse HttpResponse::errorResponse(int code, const std::string& statusText,
                                           const std::string& message) {
    HttpResponse resp;
    resp.statusCode = code;
    resp.statusText = statusText;
    nlohmann::json j;
    j["error"] = message;
    resp.setJsonBody(j.dump());
    return resp;
}

std::string HttpResponse::contentDisposition(const std::string& disposition,
                                             const std::string& filename) {
    std::string fallback;
    bool changed = false;
    for (size_t i = 0; i < filename.size();) {
        const auto c = static_cast<unsigned char>(filename[i]);
        size_t len = StringUtil::utf8CharLength(c);
        if (len == 0 || i + len > filename.size()) len = 1;  // stray byte: one '_'
        const bool safe = len == 1 && c >= 0x20 && c < 0x7F && c != '"' && c != '\\' &&
                          c != '%';
        fallback += safe ? static_cast<char>(c) : '_';
        changed = changed || !safe;
        i += len;
    }
    std::string value = disposition + "; filename=\"" + fallback + "\"";
    if (!changed) return value;

    // RFC 5987 attr-char: ALPHA / DIGIT / "!#$&+-.^_`|~"; everything else is %XX.
    static const char* kHex = "0123456789ABCDEF";
    value += "; filename*=UTF-8''";
    for (unsigned char c : filename) {
        if (std::isalnum(c) || std::strchr("!#$&+-.^_`|~", c) != nullptr) {
            if (c != 0) {
                value += static_cast<char>(c);
                continue;
            }
        }
        value += '%';
        value += kHex[c >> 4];
        value += kHex[c & 0x0F];
    }
    return value;
}

} // namespace forge
