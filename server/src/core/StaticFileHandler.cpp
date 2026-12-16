#include "StaticFileHandler.h"

#include <fcntl.h>
#include "Connection.h"
#include "HttpParser.h"
#include "HttpResponse.h"
#include "../util/FileUtil.h"

#include <filesystem>

namespace forge {

static std::string cacheControlForFile(const std::string& resolvedPath) {
    // Vite hashed assets (/assets/index-abc123.js) — immutable, 1 year
    if (resolvedPath.find("/assets/") != std::string::npos) {
        return "public, max-age=31536000, immutable";
    }
    // HTML (including SPA fallback to index.html) — must revalidate
    if (resolvedPath.find(".html") != std::string::npos) {
        return "public, max-age=0, must-revalidate";
    }
    // Everything else — 1 hour
    return "public, max-age=3600";
}

std::string StaticFileHandler::resolveFilePath(const HttpRequest& request,
                                                const std::string& frontendDist) {
    std::string safePath = FileUtil::sanitizePath(request.path, frontendDist);

    if (safePath.empty()) {
        return "";
    }

    if (!std::filesystem::exists(safePath) || !std::filesystem::is_regular_file(safePath)) {
        // SPA fallback: serve index.html
        safePath = FileUtil::sanitizePath("/index.html", frontendDist);
        if (safePath.empty() || !std::filesystem::exists(safePath)) {
            return "";
        }
    }

    return safePath;
}

void StaticFileHandler::serve(RequestContext& ctx, const std::string& frontendDist) {
    std::string filePath = resolveFilePath(ctx.request, frontendDist);

    if (filePath.empty()) {
        ctx.respond(HttpResponse::forbidden());
        return;
    }

    std::error_code ec;
    auto fileSize = std::filesystem::file_size(filePath, ec);
    if (ec) {
        ctx.respond(HttpResponse::notFound());
        return;
    }
    std::string mimeType = FileUtil::getMimeType(filePath);

    // ETag + If-None-Match
    std::string etag = FileUtil::computeETag(filePath);
    if (!etag.empty()) {
        std::string ifNoneMatch = ctx.request.getHeader("if-none-match");
        if (ifNoneMatch == etag) {
            auto resp = HttpResponse::notModified();
            resp.setHeader("ETag", etag);
            resp.setHeader("Cache-Control", cacheControlForFile(filePath));
            ctx.respond(std::move(resp));
            return;
        }
    }
    std::string cacheControl = cacheControlForFile(filePath);

    if (fileSize <= constants::FILE_CHUNK_SIZE) {
        // Small file: read entirely and respond via ctx
        std::ifstream file(filePath, std::ios::binary);
        if (!file) {
            ctx.respond(HttpResponse::serverError("Failed to read file"));
            return;
        }

        std::string body(static_cast<size_t>(fileSize), '\0');
        file.read(body.data(), static_cast<std::streamsize>(fileSize));
        if (file.bad() || static_cast<size_t>(file.gcount()) != static_cast<size_t>(fileSize)) {
            ctx.respond(HttpResponse::serverError("Failed to read file"));
            return;
        }

        auto resp = HttpResponse::fileContent(body, mimeType);
        if (!etag.empty()) resp.setHeader("ETag", etag);
        resp.setHeader("Cache-Control", cacheControl);
        ctx.respond(std::move(resp));
        return;
    }

    // Large file: headers now, body with sendfile from the event loop (item 21, 1f).
    UniqueFd fd(::open(filePath.c_str(), O_RDONLY | O_CLOEXEC));
    if (!fd) {
        ctx.respond(HttpResponse::serverError("Failed to read file"));
        return;
    }

    HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setHeader("Content-Type", mimeType);
    if (!etag.empty()) resp.setHeader("ETag", etag);
    resp.setHeader("Cache-Control", cacheControl);
    ctx.respondStreamingFd(std::move(resp), std::move(fd), 0, static_cast<int64_t>(fileSize));
}

} // namespace forge
