#include "FileController.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../services/FileService.h"
#include "../util/Constants.h"
#include "../util/FileUtil.h"
#include "../util/Json.h"
#include "../util/Logger.h"
#include "../util/MultipartParser.h"
#include "../util/MultipartStream.h"

#include <optional>

namespace forge {

namespace {

// Validate user_id (int) and permission (string) from a JSON body for folder sharing.
// Returns false and sends 400 on failure.
bool requireShareBody(RequestContext& ctx, const JsonValue& body,
                      int& targetUserId, std::string& permission) {
    if (!body.contains("user_id") || !body["user_id"].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest("Missing or invalid user_id"));
        return false;
    }
    if (!body.contains("permission") || !body["permission"].is_string()) {
        ctx.respond(HttpResponse::badRequest("Missing or invalid permission"));
        return false;
    }
    targetUserId = body["user_id"].get<int>();
    permission = body["permission"].get<std::string>();
    return true;
}

// Send the mapped error response and return true if `result` failed.
template <typename T>
bool respondIfError(RequestContext& ctx, const SvcResult<T>& result) {
    if (result.isOk()) return false;
    ctx.respond(mapServiceError(result.error()));
    return true;
}

} // anonymous namespace

FileController::FileController(FileService& fileService)
    : fileService_(fileService) {}

void FileController::upload(RequestContext& ctx) {
    // The HTTP parser streams a multipart body for this route to a temp file (fix-list
    // item 30), so the file is never held in memory. A body without a multipart boundary
    // never streams; it's rejected the same way it always was.
    auto& spooled = ctx.request.upload;
    if (!spooled) {
        auto maybeParts = parseMultipart(ctx);  // answers 400 for a missing boundary
        if (!maybeParts) return;
        ctx.respond(HttpResponse::badRequest("No file found in upload"));
        return;
    }
    SpooledUpload& up = *spooled;

    int folderId = 0;
    if (auto it = up.fields.find("folder_id"); it != up.fields.end()) {
        try { folderId = std::stoi(it->second); } catch (...) {
            Logger::warn("file", "Invalid folder_id in upload", {{"value", it->second}});
        }
    }

    if (!up.hasFile() || up.filename.empty()) {
        ctx.respond(HttpResponse::badRequest("No file found in upload"));
        return;
    }

    // 4. Determine MIME type
    std::string mimeType = up.contentType;
    if (!FileUtil::isValidMimeToken(mimeType)) {
        // Empty, or a value with parameters/odd bytes: never stored as sent (audit S-8).
        mimeType = FileUtil::getMimeType(up.filename);
    }

    // 4b. Verify MIME type matches content magic bytes
    if (!up.head.empty()) {
        const auto* contentData = reinterpret_cast<const unsigned char*>(up.head.data());
        if (!FileUtil::verifyMimeType(contentData, up.head.size(), mimeType)) {
            ctx.respond(HttpResponse::badRequest("File content does not match declared MIME type"));
            return;
        }
    }

    // 5. Save file (moves the temp file into storage)
    std::string filename = up.filename;
    auto result = fileService_.saveUploadedFile(ctx.userId, up, mimeType, folderId);
    if (respondIfError(ctx, result)) return;
    Logger::info("file", "File uploaded",
                 {{"request_id", ctx.requestId}, {"user_id", ctx.userId},
                  {"filename", filename}});
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void FileController::getMeta(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    auto meta = fileService_.getFileMeta(*fileId, ctx.userId);
    if (respondIfError(ctx, meta)) return;
    ctx.respond(HttpResponse::ok(meta.value().dump()));
}

void FileController::download(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    auto result = fileService_.getFileMetaForRange(*fileId, ctx.userId);
    if (result.isErr()) {
        const auto& err = result.error();
        if (err.code == ErrorCode::NotFound) {
            // Missing, not readable by this user, or data missing on disk: one
            // body for all three so the reply does not reveal which.
            ctx.respond(mapServiceError(ServiceError::notFound("File not found")));
        } else {
            // A failed lookup (database or filesystem error). The cause is
            // already logged; keep its text out of the response.
            ctx.respond(mapServiceError(ServiceError(err.code, "Failed to read file")));
        }
        return;
    }
    const auto& meta = result.value();
    std::string rangeHeader = ctx.request.getHeader("range");
    ctx.responseHeaders["Content-Security-Policy"] = FileUtil::kUserContentCsp;  // audit S-1
    serveFile(ctx, {meta.filepath, meta.filename, meta.mimeType, rangeHeader, "attachment"});
}

void FileController::remove(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    auto result = fileService_.deleteFile(*fileId, ctx.userId);
    if (respondIfError(ctx, result)) return;
    Logger::debug("file", "File deleted",
                  {{"request_id", ctx.requestId}, {"file_id", *fileId}});
    ctx.respond(HttpResponse::noContent());
}

void FileController::list(RequestContext& ctx) {
    int limit = parseLimit(ctx);

    std::string cursorCreatedAt = ctx.queryParam("cursor_created_at");
    std::string cursorId = ctx.queryParam("cursor_id");
    int folderId = ctx.queryParamInt("folder_id", -1);
    auto sort = FileService::parseFileSort(ctx.queryParam("sort"));
    if (!sort) {
        ctx.respond(HttpResponse::badRequest("sort must be date, name or size"));
        return;
    }

    auto result = fileService_.listFiles(ctx.userId, cursorCreatedAt, cursorId, limit, folderId,
                                         *sort, ctx.queryParam("cursor_value"));
    ctx.respond(HttpResponse::ok(result.dump()));
}

void FileController::createShare(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    int expiryHours = 24; // default
    if (!ctx.request.body.empty()) {
        try {
            auto body = Json::parse(ctx.request.body);
            if (body.contains("expires_in_hours") && body["expires_in_hours"].is_number_integer()) {
                expiryHours = body["expires_in_hours"].get<int>();
                if (expiryHours <= 0 || expiryHours > constants::MAX_SHARE_EXPIRY_HOURS) {
                    ctx.respond(HttpResponse::badRequest("expires_in_hours must be between 1 and "
                        + std::to_string(constants::MAX_SHARE_EXPIRY_HOURS)));
                    return;
                }
            }
        } catch (...) {
            ctx.respond(HttpResponse::badRequest("Invalid JSON body"));
            return;
        }
    }

    // The service holds the per-role limits (lane L4): shorter for non-admins.
    auto result = fileService_.createShareLink(ctx.userId, ctx.userRole, *fileId, expiryHours);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::revokeShares(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;
    auto result = fileService_.revokeShareLinks(ctx.userId, ctx.userRole, *fileId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

namespace {
// {"guest_shareable": bool}; answers 400 itself and returns nullopt when it isn't there.
std::optional<bool> guestShareableBody(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return std::nullopt;
    const auto& body = *ctx.parsedBody;
    if (!body.is_object() || !body.contains("guest_shareable") ||
        !body["guest_shareable"].is_boolean()) {
        ctx.respond(HttpResponse::badRequest("guest_shareable must be true or false"));
        return std::nullopt;
    }
    return body["guest_shareable"].get<bool>();
}
} // namespace

void FileController::setGuestShareable(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;
    auto shareable = guestShareableBody(ctx);
    if (!shareable) return;
    auto result = fileService_.setGuestShareable(ctx.userRole, *fileId, *shareable);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::setFolderGuestShareable(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;
    auto shareable = guestShareableBody(ctx);
    if (!shareable) return;
    auto result = fileService_.setFolderGuestShareable(ctx.userRole, *folderId, *shareable);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::downloadShared(RequestContext& ctx) {
    auto token = parsePathString(ctx, "token");
    if (!token) return;

    auto result = fileService_.getFileByShareToken(*token);
    if (respondIfError(ctx, result)) return;
    const auto& info = result.value();
    std::string rangeHeader = ctx.request.getHeader("range");
    ctx.responseHeaders["Content-Security-Policy"] = FileUtil::kUserContentCsp;  // audit S-1
    serveFile(ctx, {info.filepath, info.filename, info.mimeType, rangeHeader, "attachment"});
}

// ─── Folder handlers ───────────────────────────────────────

void FileController::createFolder(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;

    auto& body = *ctx.parsedBody;
    if (!body.contains("name") || !body["name"].is_string() ||
        body["name"].get<std::string>().empty()) {
        ctx.respond(HttpResponse::badRequest("Missing or empty folder name"));
        return;
    }

    std::string name = body["name"].get<std::string>();
    if (!validateMaxLength(ctx, name, "name", constants::MAX_FOLDER_NAME_LENGTH)) return;
    int parentFolderId = body.value("parent_folder_id", 0);

    auto result = fileService_.createFolder(ctx.userId, name, parentFolderId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void FileController::getFolder(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;

    auto sort = FileService::parseFileSort(ctx.queryParam("sort"));
    if (!sort) {
        ctx.respond(HttpResponse::badRequest("sort must be date, name or size"));
        return;
    }

    auto result = fileService_.getFolder(ctx.userId, *folderId, *sort);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::listRootFolders(RequestContext& ctx) {
    auto result = fileService_.listRootFolders(ctx.userId);
    ctx.respond(HttpResponse::ok(result.dump()));
}

void FileController::updateFolder(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;

    if (!requireJsonBody(ctx)) return;

    auto& body = *ctx.parsedBody;
    std::string name;
    int parentFolderId = -1; // -1 = don't change

    if (body.contains("name") && body["name"].is_string()) {
        name = body["name"].get<std::string>();
    }
    if (body.contains("parent_folder_id")) {
        if (body["parent_folder_id"].is_null()) {
            parentFolderId = 0; // move to root
        } else if (body["parent_folder_id"].is_number_integer()) {
            parentFolderId = body["parent_folder_id"].get<int>();
        }
    }

    auto result = fileService_.updateFolder(ctx.userId, *folderId, name, parentFolderId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::deleteFolder(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;

    auto result = fileService_.deleteFolder(ctx.userId, *folderId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::noContent());
}

void FileController::moveFile(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    if (!requireJsonBody(ctx)) return;

    auto& body = *ctx.parsedBody;
    int folderId = 0;
    if (body.contains("folder_id")) {
        if (body["folder_id"].is_null()) {
            folderId = 0; // move to root
        } else if (body["folder_id"].is_number_integer()) {
            folderId = body["folder_id"].get<int>();
        }
    }

    auto result = fileService_.moveFile(ctx.userId, *fileId, folderId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// ─── Folder sharing handlers ───────────────────────────────

void FileController::shareFolder(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;

    if (!requireJsonBody(ctx)) return;

    int targetUserId;
    std::string permission;
    if (!requireShareBody(ctx, *ctx.parsedBody, targetUserId, permission)) return;

    auto result = fileService_.shareFolder(ctx.userId, *folderId, targetUserId, permission);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::updateFolderPermission(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;

    if (!requireJsonBody(ctx)) return;

    int targetUserId;
    std::string permission;
    if (!requireShareBody(ctx, *ctx.parsedBody, targetUserId, permission)) return;

    auto result = fileService_.updateFolderPermission(ctx.userId, *folderId, targetUserId, permission);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::removeFolderShare(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;
    auto targetUserId = parsePathInt(ctx, "user_id");
    if (!targetUserId) return;

    auto result = fileService_.removeFolderShare(ctx.userId, *folderId, *targetUserId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::noContent());
}

void FileController::getFolderShares(RequestContext& ctx) {
    auto folderId = parsePathInt(ctx, "id");
    if (!folderId) return;

    auto result = fileService_.getFolderShares(ctx.userId, *folderId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// ─── File versioning handlers ──────────────────────────────

void FileController::getVersionHistory(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    auto result = fileService_.getVersionHistory(*fileId, ctx.userId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::restoreVersion(RequestContext& ctx) {
    auto fileId = parsePathInt(ctx, "id");
    if (!fileId) return;

    auto result = fileService_.restoreVersion(*fileId, ctx.userId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::created(result.value().dump()));
}

// ─── Chunked upload handlers ───────────────────────────────

void FileController::initChunkedUpload(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;

    auto& body = *ctx.parsedBody;

    if (!body.contains("filename") || !body["filename"].is_string() ||
        body["filename"].get<std::string>().empty()) {
        ctx.respond(HttpResponse::badRequest("Missing or empty filename"));
        return;
    }

    if (!body.contains("total_size") || !body["total_size"].is_number()) {
        ctx.respond(HttpResponse::badRequest("Missing or invalid total_size"));
        return;
    }

    std::string filename = body["filename"].get<std::string>();
    auto totalSize = body["total_size"].get<int64_t>();
    std::string mimeType = "application/octet-stream";
    if (body.contains("mime_type") && !body["mime_type"].is_null()) {
        // Echoed later as Content-Type: refuse anything but a plain type/subtype
        // token so CR/LF can never reach a response header (audit S-8).
        if (!body["mime_type"].is_string() ||
            !FileUtil::isValidMimeToken(body["mime_type"].get<std::string>())) {
            ctx.respond(HttpResponse::badRequest("Invalid mime_type"));
            return;
        }
        mimeType = body["mime_type"].get<std::string>();
    }
    int folderId = body.value("folder_id", 0);

    auto result = fileService_.initChunkedUpload(ctx.userId, filename,
                                                 mimeType, totalSize, folderId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::created(result.value().dump()));
}

void FileController::uploadChunk(RequestContext& ctx) {
    auto uploadId = parsePathString(ctx, "upload_id");
    if (!uploadId) return;

    // Get chunk index from header
    std::string indexStr = ctx.request.getHeader("x-chunk-index");
    if (indexStr.empty()) {
        ctx.respond(HttpResponse::badRequest("Missing X-Chunk-Index header"));
        return;
    }

    int chunkIndex;
    try {
        chunkIndex = std::stoi(indexStr);
    } catch (...) {
        ctx.respond(HttpResponse::badRequest("Invalid X-Chunk-Index"));
        return;
    }

    // Body is raw binary (not JSON)
    if (ctx.request.body.empty()) {
        ctx.respond(HttpResponse::badRequest("Empty chunk body"));
        return;
    }

    auto result = fileService_.receiveChunk(ctx.userId, *uploadId,
                                            chunkIndex, ctx.request.body);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::getUploadStatus(RequestContext& ctx) {
    auto uploadId = parsePathString(ctx, "upload_id");
    if (!uploadId) return;

    auto result = fileService_.getUploadStatus(ctx.userId, *uploadId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void FileController::completeChunkedUpload(RequestContext& ctx) {
    auto uploadId = parsePathString(ctx, "upload_id");
    if (!uploadId) return;

    auto result = fileService_.completeChunkedUpload(ctx.userId, *uploadId);
    if (respondIfError(ctx, result)) return;
    ctx.respond(HttpResponse::created(result.value().dump()));
}

} // namespace forge
