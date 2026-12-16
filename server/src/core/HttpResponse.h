#pragma once

#include <string>
#include <unordered_map>

namespace forge {

class HttpResponse {
public:
    int statusCode = 200;
    std::string statusText = "OK";
    std::unordered_map<std::string, std::string> headers;
    std::string body;

    HttpResponse& setHeader(const std::string& name, const std::string& value);
    HttpResponse& setBody(const std::string& body);
    HttpResponse& setJsonBody(const std::string& json);
    std::string serializeHeaders() const;
    std::string serialize() const;

    // Factory methods
    static HttpResponse ok(const std::string& jsonBody);
    static HttpResponse created(const std::string& jsonBody);
    static HttpResponse accepted(const std::string& jsonBody);
    static HttpResponse noContent();
    static HttpResponse badRequest(const std::string& message = "Bad Request");
    static HttpResponse unauthorized(const std::string& message = "Unauthorized");
    static HttpResponse forbidden(const std::string& message = "Forbidden");
    static HttpResponse notFound(const std::string& message = "Not Found");
    static HttpResponse methodNotAllowed(const std::string& message = "Method Not Allowed");
    static HttpResponse tooManyRequests(const std::string& message = "Too Many Requests");
    static HttpResponse tooManyRequests(int retryAfterSeconds, const std::string& message = "Too Many Requests");
    static HttpResponse serverError(const std::string& message = "Internal Server Error");
    static HttpResponse badGateway(const std::string& message = "Bad Gateway");
    static HttpResponse serviceUnavailable(const std::string& message = "Service Unavailable");
    static HttpResponse conflict(const std::string& message = "Conflict");
    static HttpResponse payloadTooLarge(const std::string& message = "Payload Too Large");
    static HttpResponse fileContent(const std::string& body, const std::string& mimeType);
    static HttpResponse partialContent(const std::string& body, const std::string& mimeType,
                                        int64_t rangeStart, int64_t rangeEnd, int64_t totalSize);
    static HttpResponse rangeNotSatisfiable(int64_t totalSize);
    static HttpResponse notModified();

    // Content-Disposition value for a download (E10, RFC 6266 + RFC 5987): `filename="..."`
    // with a safe ASCII fallback (each other character becomes '_'; never '"', '\\', '%' or
    // a control byte), plus `filename*=UTF-8''<percent-encoded>` whenever the fallback
    // differs from the real name. disposition is "attachment" or "inline".
    static std::string contentDisposition(const std::string& disposition,
                                          const std::string& filename);

private:
    HttpResponse& setContentType(const std::string& type);
    static HttpResponse errorResponse(int code, const std::string& statusText,
                                       const std::string& message);
};

} // namespace forge
