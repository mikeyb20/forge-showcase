#include "MediaController.h"
#include "../core/HttpParser.h"
#include "../services/MediaService.h"
#include "../services/VisualTrackService.h"
#include "../util/FileUtil.h"
#include "../util/StringUtil.h"

#include <filesystem>
#include <fstream>

namespace forge {

MediaController::MediaController(MediaService& mediaService,
                                 VisualTrackService* visualService)
    : mediaService_(mediaService), visualService_(visualService) {}

void MediaController::stream(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    try {
        auto meta = mediaService_.getStreamableFile(ctx.userId, *fileId);
        std::string rangeHeader = ctx.request.getHeader("range");
        // Only audio, video and raster images play inline; anything else (HTML, SVG...)
        // would run as a page on Forge's origin, so it downloads instead (audit S-1).
        ctx.responseHeaders["Content-Security-Policy"] = FileUtil::kUserContentCsp;
        if (FileUtil::isInlineSafeMime(meta.mimeType)) {
            serveFile(ctx, {meta.filepath, meta.filename, meta.mimeType, rangeHeader, "inline"});
        } else {
            serveFile(ctx, {meta.filepath, meta.filename, "application/octet-stream", rangeHeader,
                            "attachment"});
        }
    } catch (const std::runtime_error&) {
        ctx.respond(HttpResponse::notFound("File not found"));
    }
}

void MediaController::getMetadata(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    try {
        auto result = mediaService_.getMetadata(*fileId, ctx.userId);
        ctx.respond(HttpResponse::ok(result.dump()));
    } catch (const std::runtime_error&) {
        ctx.respond(HttpResponse::notFound("Metadata not found"));
    }
}

void MediaController::getCoverArt(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    try {
        std::string path = mediaService_.getCoverArtPath(*fileId, ctx.userId);
        if (path.empty()) {
            ctx.respond(HttpResponse::notFound("Cover art not found"));
            return;
        }

        auto fileSize = std::filesystem::file_size(path);
        std::ifstream file(path, std::ios::binary);
        if (!file) {
            ctx.respond(HttpResponse::serverError("Failed to read cover art"));
            return;
        }

        std::string body(static_cast<size_t>(fileSize), '\0');
        file.read(body.data(), static_cast<std::streamsize>(fileSize));
        if (file.bad() || file.gcount() != static_cast<std::streamsize>(fileSize)) {
            ctx.respond(HttpResponse::serverError("Failed to read cover art"));
            return;
        }

        std::string mimeType = FileUtil::getMimeType(path);
        auto response = HttpResponse::fileContent(body, mimeType);
        // private: never let a shared cache hand one user's cover to another (audit S-13).
        response.setHeader("Cache-Control", "private, max-age=86400");
        response.setHeader("Content-Security-Policy", FileUtil::kUserContentCsp);
        ctx.respond(std::move(response));
    } catch (const std::runtime_error&) {
        ctx.respond(HttpResponse::notFound("Cover art not found"));
    }
}

void MediaController::getVisual(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;
    if (!visualService_) {
        ctx.respond(HttpResponse::serviceUnavailable(VisualTrackService::kUnavailableMessage));
        return;
    }

    auto result = visualService_->getVisualTrack(ctx.userId, *fileId);
    if (result.isErr()) {
        // "Being prepared" errors carry their own Retry-After.
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    auto response = HttpResponse::ok(result.value().dump());
    response.setHeader("Cache-Control", "private, max-age=86400");
    ctx.respond(std::move(response));
}

// ─── Playlist Endpoints ──────────────────────────────────────

void MediaController::listTracks(RequestContext& ctx) {
    int limit = parseLimit(ctx);
    std::string cursorCreatedAt = ctx.queryParam("cursor_created_at");
    std::string cursorId = ctx.queryParam("cursor_id");
    if (cursorCreatedAt.empty() != cursorId.empty()) {
        ctx.respond(HttpResponse::badRequest("cursor_created_at and cursor_id go together"));
        return;
    }
    if (!cursorId.empty() && !StringUtil::toInt(cursorId)) {
        ctx.respond(HttpResponse::badRequest("cursor_id must be an integer"));
        return;
    }
    auto result = mediaService_.listTracks(ctx.userId, cursorCreatedAt, cursorId, limit);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void MediaController::listPlaylists(RequestContext& ctx) {
    auto result = mediaService_.listPlaylists(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void MediaController::createPlaylist(RequestContext& ctx) {
    if (!ctx.parsedBody || !ctx.parsedBody->contains("name") ||
        !(*ctx.parsedBody)["name"].is_string()) {
        ctx.respond(HttpResponse::badRequest("Missing 'name' field"));
        return;
    }

    std::string name = (*ctx.parsedBody)["name"].get<std::string>();
    bool isShared = false;
    if (ctx.parsedBody->contains("is_shared") && (*ctx.parsedBody)["is_shared"].is_boolean()) {
        isShared = (*ctx.parsedBody)["is_shared"].get<bool>();
    }

    auto result = mediaService_.createPlaylist(ctx.userId, name, isShared);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void MediaController::getPlaylist(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = mediaService_.getPlaylistWithTracks(*id, ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void MediaController::updatePlaylist(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    std::optional<std::string> name;
    std::optional<bool> isShared;
    std::vector<int> trackOrder;

    if (ctx.parsedBody) {
        if (ctx.parsedBody->contains("name") && (*ctx.parsedBody)["name"].is_string()) {
            name = (*ctx.parsedBody)["name"].get<std::string>();
        }
        if (ctx.parsedBody->contains("is_shared") && (*ctx.parsedBody)["is_shared"].is_boolean()) {
            isShared = (*ctx.parsedBody)["is_shared"].get<bool>();
        }
        if (ctx.parsedBody->contains("track_order") && (*ctx.parsedBody)["track_order"].is_array()) {
            for (const auto& v : (*ctx.parsedBody)["track_order"]) {
                if (v.is_number_integer()) {
                    trackOrder.push_back(v.get<int>());
                }
            }
        }
    }

    auto result = mediaService_.updatePlaylist(*id, ctx.userId, name, isShared, trackOrder);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void MediaController::deletePlaylist(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = mediaService_.deletePlaylist(*id, ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

void MediaController::addTrack(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    if (!ctx.parsedBody || !ctx.parsedBody->contains("file_id") ||
        !(*ctx.parsedBody)["file_id"].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest("Missing 'file_id' field"));
        return;
    }

    int fileId = (*ctx.parsedBody)["file_id"].get<int>();
    std::optional<int> position;
    if (ctx.parsedBody->contains("position") && (*ctx.parsedBody)["position"].is_number_integer()) {
        position = (*ctx.parsedBody)["position"].get<int>();
    }

    auto result = mediaService_.addTrack(*id, ctx.userId, fileId, position);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void MediaController::removeTrack(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto fileId = parsePathInt(ctx, "file_id");
    if (!fileId) return;

    auto result = mediaService_.removeTrack(*id, ctx.userId, *fileId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

} // namespace forge
