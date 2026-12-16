#include "ImageController.h"

#include "../services/ImageService.h"
#include "../util/FileUtil.h"

#include <filesystem>
#include <fstream>

namespace forge {

ImageController::ImageController(ImageService& imageService)
    : imageService_(imageService) {}

void ImageController::getThumbnail(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    try {
        std::string path = imageService_.getThumbnailPath(*fileId, ctx.userId);
        if (path.empty()) {
            ctx.respond(HttpResponse::notFound("Thumbnail not found"));
            return;
        }

        auto fileSize = std::filesystem::file_size(path);
        std::ifstream file(path, std::ios::binary);
        if (!file) {
            ctx.respond(HttpResponse::serverError("Failed to read thumbnail"));
            return;
        }

        std::string body(static_cast<size_t>(fileSize), '\0');
        file.read(body.data(), static_cast<std::streamsize>(fileSize));
        if (file.bad() || file.gcount() != static_cast<std::streamsize>(fileSize)) {
            ctx.respond(HttpResponse::serverError("Failed to read thumbnail"));
            return;
        }

        std::string mimeType = FileUtil::getMimeType(path);
        auto response = HttpResponse::fileContent(body, mimeType);
        response.setHeader("Cache-Control", "private, max-age=86400");  // audit S-13
        response.setHeader("Content-Security-Policy", FileUtil::kUserContentCsp);
        ctx.respond(std::move(response));
    } catch (const std::runtime_error&) {
        ctx.respond(HttpResponse::notFound("Thumbnail not found"));
    }
}

void ImageController::getImageMeta(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    try {
        auto result = imageService_.getImageMeta(*fileId, ctx.userId);
        ctx.respond(HttpResponse::ok(result.dump()));
    } catch (const std::runtime_error&) {
        ctx.respond(HttpResponse::notFound("Image metadata not found"));
    }
}

void ImageController::listImages(RequestContext& ctx) {
    std::string cursor = ctx.queryParam("cursor");
    int limit = ctx.queryParamInt("limit", 30);
    if (limit < 1) limit = 1;
    if (limit > 100) limit = 100;

    try {
        JsonValue out = imageService_.listImages(ctx.userId, cursor, limit);
        ctx.respond(HttpResponse::ok(out.dump()));
    } catch (const std::exception&) {
        ctx.respond(HttpResponse::badRequest("Invalid request"));
    }
}

} // namespace forge
