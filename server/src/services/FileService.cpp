#include "FileService.h"
#include "../util/MultipartStream.h"
#include "../util/Quota.h"
#include "../util/VisualTrack.h"
#include "NotificationService.h"
#include "../api/ActivityController.h"
#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/Constants.h"
#include "../util/Crypto.h"
#include "../util/FileUtil.h"
#include "../util/Json.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <algorithm>
#include <chrono>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <optional>
#include <set>
#include <stdexcept>
#include <unordered_map>

namespace forge {

namespace {

// The HTTP layer used to catch every std::runtime_error a FileService method
// threw, so a database or filesystem failure got the same status as that
// endpoint's domain errors. guard() keeps that contract for exceptions that
// escape a method body: they become a ServiceError with `code` and the fixed
// `message`, or "File operation failed" when it is null. The exception text (database
// errors, absolute paths) goes only to the log, never to the client (audit A-16).
template <typename F>
auto guard(ErrorCode code, const char* message, F&& body) -> decltype(body()) {
    using R = decltype(body());
    try {
        return body();
    } catch (const std::runtime_error& e) {
        Logger::warn("file", "File operation failed", {{"error", std::string(e.what())}});
        return R::err(ServiceError(code, message ? std::string(message) : "File operation failed"));
    }
}

} // anonymous namespace

FileService::FileService(Database& db, const std::string& storagePath,
                         ActivityController* activityController)
    : db_(db), storagePath_(storagePath), activityController_(activityController) {}

void FileService::setPostUploadCallback(PostUploadCallback cb) {
    postUploadCallback_ = std::move(cb);
}

void FileService::setNotificationService(NotificationService* ns) {
    notificationService_ = ns;
}

std::string FileService::buildDatePath() {
    auto now = std::chrono::system_clock::now();
    auto timeT = std::chrono::system_clock::to_time_t(now);
    struct tm tmBuf{};
    localtime_r(&timeT, &tmBuf);

    char datePath[32];
    std::snprintf(datePath, sizeof(datePath), "%04d/%02d",
                  tmBuf.tm_year + 1900, tmBuf.tm_mon + 1);
    return datePath;
}

void FileService::appendFolderFilter(std::string& sql, std::vector<std::string>& params, int folderId) {
    if (folderId > 0) {
        sql += " AND folder_id = $" + std::to_string(params.size() + 1);
        params.push_back(std::to_string(folderId));
    } else if (folderId == 0) {
        sql += " AND folder_id IS NULL";
    }
}

std::string FileService::sanitizeFilename(const std::string& name) {
    // Names keep any letters, accents, emoji and scripts (E10). Dropped: path separators,
    // NUL and other control characters (C0, DEL, C1), and the bidi overrides/isolates that
    // can make "photo<RLO>gpj.exe" read as "photoexe.jpg". Invalid UTF-8 never gets here:
    // every caller answers 400 for it first (isValidUtf8). The disk path is
    // "{hash8}_{name}" in an id-numbered directory, so no name can leave that directory.
    if (name.empty()) return "unnamed";

    std::string result;
    result.reserve(name.size());
    // A path given as a name ("../../etc/passwd") keeps its real parts only: a "." or ".."
    // component is dropped with its separator, so no ".." is left over from one.
    size_t componentStart = 0;
    const auto dropDotComponent = [&] {
        const std::string comp = result.substr(componentStart);
        if (comp == "." || comp == "..") result.erase(componentStart);
        componentStart = result.size();
    };
    for (size_t i = 0; i < name.size();) {
        const auto c = static_cast<unsigned char>(name[i]);
        size_t len = StringUtil::utf8CharLength(c);
        if (len == 0 || i + len > name.size()) {  // stray byte (callers refuse these)
            ++i;
            continue;
        }
        const auto c1 = len > 1 ? static_cast<unsigned char>(name[i + 1]) : 0;
        const auto c2 = len > 2 ? static_cast<unsigned char>(name[i + 2]) : 0;
        const bool drop =
            (len == 1 && (c < 0x20 || c == 0x7F || c == '/' || c == '\\')) ||
            (len == 2 && c == 0xC2 && c1 <= 0x9F) ||                      // C1 controls
            (len == 3 && c == 0xE2 && c1 == 0x80 && c2 >= 0xAA && c2 <= 0xAE) ||  // LRE..RLO
            (len == 3 && c == 0xE2 && c1 == 0x81 && c2 >= 0xA6 && c2 <= 0xA9);    // LRI..PDI
        if (len == 1 && (c == '/' || c == '\\')) dropDotComponent();
        if (!drop) result.append(name, i, len);
        i += len;
    }
    dropDotComponent();

    // Trim whitespace
    while (!result.empty() && result[0] == ' ') result.erase(0, 1);
    while (!result.empty() && result.back() == ' ') result.pop_back();

    // A bare "." or ".." would name a directory, not a file.
    if (result.empty() || result == "." || result == "..") return "unnamed";

    // At most 200 bytes, cut on a character boundary (the disk name adds 9: under NAME_MAX).
    if (result.size() > kMaxFilenameBytes) {
        // Preserve extension if possible
        auto dotPos = result.rfind('.');
        if (dotPos != std::string::npos && dotPos > 0 && (result.size() - dotPos) <= 10) {
            std::string ext = result.substr(dotPos);
            result = StringUtil::utf8Prefix(result.substr(0, dotPos),
                                            kMaxFilenameBytes - ext.size()) + ext;
        } else {
            result = StringUtil::utf8Prefix(result, kMaxFilenameBytes);
        }
    }

    return result;
}

bool FileService::canAccessFile(const Row& row, int userId, PermissionLevel minPerm) {
    if (row.getInt("owner_id") == userId) return true;
    // Someone else's audio/video: only when an admin marked it shareable, or for admins
    // (lane L4). Gated to View like the channel rule below: reads are what can leak it.
    if (minPerm <= PermissionLevel::View && mediaBlockedFor(row.getInt("id"), userId)) {
        return false;
    }
    if (!row.isNull("folder_id")) {
        auto perm = checkFolderPermission(userId, row.getInt("folder_id"));
        if (perm >= minPerm) return true;
    }
    // Chat recipients get read-only access to a file attached in a channel they
    // belong to. Gated to View so Edit/Admin (rename/move/delete) stay denied;
    // the `minPerm <= View` test short-circuits before reading "id" on mutate paths.
    if (minPerm <= PermissionLevel::View &&
        isVisibleChannelAttachment(row.getInt("id"), userId)) {
        return true;
    }
    return false;
}

void FileService::removeVisualTrackCache(int fileId) {
    // Hook first: a worker that renames its cache into place after this point
    // sees the cancel; one that renamed before is undone by the unlink below.
    if (fileDeletedHook_) fileDeletedHook_(fileId);
    // Visual tracks are keyed by file id (never shared), so unlink unconditionally.
    std::error_code ec;
    std::filesystem::remove(visual::cachePath(storagePath_, fileId), ec);
}

bool FileService::isVisibleChannelAttachment(int fileId, int userId) {
    auto row = db_.queryOne(
        "SELECT 1 FROM messages m "
        "JOIN channel_members cm ON cm.channel_id = m.channel_id "
        "WHERE m.attachment_file_id = $1 AND cm.user_id = $2 AND m.deleted_at IS NULL "
        "LIMIT 1",
        {std::to_string(fileId), std::to_string(userId)});
    return row.has_value();
}

namespace {
// Extensions that are audio or video even when the upload carried a generic MIME type.
const char* const kMediaExtensions[] = {"mp3", "flac", "ogg", "oga", "opus", "m4a", "aac",
                                        "wav", "wma", "aiff", "mp4", "m4v", "mkv", "webm",
                                        "avi", "mov", "wmv", "mpg", "mpeg"};
} // namespace

bool FileService::isMediaFile(const std::string& mimeType, const std::string& filename) {
    std::string mime = StringUtil::toLower(mimeType);
    if (mime.rfind("audio/", 0) == 0 || mime.rfind("video/", 0) == 0) return true;
    const auto dot = filename.rfind('.');
    if (dot == std::string::npos) return false;
    const std::string ext = StringUtil::toLower(filename.substr(dot + 1));
    for (const char* e : kMediaExtensions) {
        if (ext == e) return true;
    }
    return false;
}

std::string FileService::mediaSql(const std::string& alias) {
    std::string exts;
    for (const char* e : kMediaExtensions) exts += (exts.empty() ? "" : "|") + std::string(e);
    return "(lower(COALESCE(" + alias + ".mime_type, '')) LIKE 'audio/%' OR lower(COALESCE(" +
           alias + ".mime_type, '')) LIKE 'video/%' OR lower(" + alias +
           ".filename) ~ '\\.(" + exts + ")$')";
}

bool FileService::mediaBlockedFor(int fileId, int userId) {
    auto row = db_.queryOne(
        "SELECT 1 FROM files f JOIN users u ON u.id = $2 "
        "WHERE f.id = $1 AND NOT f.guest_shareable AND u.role <> 'admin' AND " + mediaSql("f"),
        {std::to_string(fileId), std::to_string(userId)});
    return row.has_value();
}

SvcResult<JsonValue> FileService::setGuestShareable(const std::string& userRole, int fileId,
                                                    bool shareable) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        if (userRole != "admin") return R::err(ServiceError::forbidden("Admin access required"));
        auto rows = db_.query("UPDATE files SET guest_shareable = $1 WHERE id = $2 RETURNING *",
                              {shareable ? "t" : "f", std::to_string(fileId)});
        if (rows.empty()) return R::err(ServiceError::notFound("File not found"));
        return R::ok(rowToJson(rows[0]));
    });
}

SvcResult<JsonValue> FileService::setFolderGuestShareable(const std::string& userRole,
                                                          int folderId, bool shareable) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        if (userRole != "admin") return R::err(ServiceError::forbidden("Admin access required"));
        if (!db_.queryOne("SELECT 1 FROM folders WHERE id = $1", {std::to_string(folderId)})) {
            return R::err(ServiceError::notFound("Folder not found"));
        }
        int updated = db_.execute(
            "WITH RECURSIVE tree(id) AS ("
            "  SELECT $2::int UNION SELECT f.id FROM folders f JOIN tree t ON f.parent_folder_id = t.id"
            ") UPDATE files fl SET guest_shareable = $1 "
            "WHERE fl.folder_id IN (SELECT id FROM tree) AND " + mediaSql("fl"),
            {shareable ? "t" : "f", std::to_string(folderId)});
        return R::ok(JsonValue{{"folder_id", folderId}, {"guest_shareable", shareable},
                               {"updated", updated}});
    });
}

void FileService::removeFileFromDiskIfUnreferenced(const std::string& filepath) {
    auto refcount = db_.queryOne(
        "SELECT COUNT(*) AS cnt FROM files WHERE filepath = $1",
        {filepath});
    int64_t refs = refcount ? refcount->getInt64("cnt") : 0;

    if (refs == 0 && std::filesystem::exists(filepath)) {
        std::error_code ec;
        std::filesystem::remove(filepath, ec);
        if (ec) {
            Logger::warn("file", "Failed to remove file from disk",
                         {{"path", filepath}, {"error", ec.message()}});
        }
    }
}

JsonValue FileService::rowToJson(const Row& row) {
    JsonValue file;
    file["id"] = row.getInt("id");
    file["owner_id"] = row.getInt("owner_id");
    file["folder_id"] = row.getIntAsJson("folder_id");
    file["filename"] = row.get("filename");
    file["mime_type"] = row.getAsJson("mime_type");
    file["size_bytes"] = row.getInt64("size_bytes");
    file["parent_version_id"] = row.getIntAsJson("parent_version_id");
    file["created_at"] = pgToIso(row.get("created_at"));
    // Rows from SELECT * / RETURNING * carry it (migration 036).
    if (row.columns.count("guest_shareable")) {
        file["guest_shareable"] = row.getBool("guest_shareable");
    }
    return file;
}

// ─── Permission system ──────────────────────────────────────

PermissionLevel FileService::checkFolderPermission(int userId, int folderId) {
    // Iteratively walk up the folder tree
    int currentId = folderId;
    for (int depth = 0; depth < 100; ++depth) {
        auto row = db_.queryOne(
            "SELECT owner_id, parent_folder_id FROM folders WHERE id = $1",
            {std::to_string(currentId)});

        if (!row) {
            return PermissionLevel::None;
        }

        // Owner has full admin
        if (row->getInt("owner_id") == userId) {
            return PermissionLevel::Admin;
        }

        // Check explicit permission on this folder
        auto perm = db_.queryOne(
            "SELECT permission_level FROM folder_permissions WHERE folder_id = $1 AND user_id = $2",
            {std::to_string(currentId), std::to_string(userId)});

        if (perm) {
            std::string level = perm->get("permission_level");
            if (level == "admin") return PermissionLevel::Admin;
            if (level == "edit") return PermissionLevel::Edit;
            if (level == "view") return PermissionLevel::View;
        }

        // Recurse to parent
        if (row->isNull("parent_folder_id")) {
            return PermissionLevel::None;
        }
        currentId = row->getInt("parent_folder_id");
    }

    return PermissionLevel::None;
}

SvcResult<JsonValue> FileService::shareFolder(int userId, int folderId, int targetUserId,
                                               const std::string& permission) {
    return guard(ErrorCode::Internal, "Failed to share folder", [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        // Verify caller has admin on folder
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::Admin) {
            return R::err(ServiceError::forbidden("Forbidden"));
        }

        // Cannot share with self
        if (targetUserId == userId) {
            return R::err(ServiceError::badRequest("Cannot share folder with yourself"));
        }

        // Validate target user exists
        auto targetUser = db_.queryOne(
            "SELECT id, username FROM users WHERE id = $1",
            {std::to_string(targetUserId)});
        if (!targetUser) {
            return R::err(ServiceError::notFound("User not found"));
        }

        // Validate permission level
        if (permission != "view" && permission != "edit" && permission != "admin") {
            return R::err(ServiceError::badRequest("Invalid permission level"));
        }

        // Upsert permission
        auto rows = db_.query(
            "INSERT INTO folder_permissions (folder_id, user_id, permission_level) "
            "VALUES ($1, $2, $3) "
            "ON CONFLICT (folder_id, user_id) DO UPDATE SET permission_level = $3 "
            "RETURNING id, folder_id, user_id, permission_level",
            {std::to_string(folderId), std::to_string(targetUserId), permission});

        if (rows.empty()) {
            return R::err(ServiceError::internal("Failed to share folder"));
        }

        JsonValue result;
        result["id"] = rows[0].getInt("id");
        result["folder_id"] = rows[0].getInt("folder_id");
        result["user_id"] = rows[0].getInt("user_id");
        result["username"] = targetUser->get("username");
        result["permission_level"] = rows[0].get("permission_level");

        if (notificationService_) {
            auto folder = db_.queryOne("SELECT name FROM folders WHERE id = $1",
                                        {std::to_string(folderId)});
            std::string folderName = folder ? folder->get("name") : "folder";
            auto sharer = db_.queryOne("SELECT username FROM users WHERE id = $1",
                                        {std::to_string(userId)});
            std::string sharerName = sharer ? sharer->get("username") : "someone";
            notificationService_->notifyFolderShared(userId, sharerName, targetUserId,
                                                      folderId, folderName);
        }

        return R::ok(std::move(result));
    });
}

SvcResult<JsonValue> FileService::updateFolderPermission(int userId, int folderId, int targetUserId,
                                                          const std::string& permission) {
    // Same as shareFolder — the UPSERT handles both create and update
    return shareFolder(userId, folderId, targetUserId, permission);
}

SvcResult<void> FileService::removeFolderShare(int userId, int folderId, int targetUserId) {
    return guard(ErrorCode::NotFound, nullptr, [&]() -> SvcResult<void> {
        // Verify caller has admin on folder
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::Admin) {
            return SvcResult<void>::err(ServiceError::forbidden("Forbidden"));
        }

        auto rows = db_.query(
            "DELETE FROM folder_permissions WHERE folder_id = $1 AND user_id = $2 RETURNING id",
            {std::to_string(folderId), std::to_string(targetUserId)});

        if (rows.empty()) return SvcResult<void>::err(ServiceError::notFound("Share not found"));
        return SvcResult<void>::ok();
    });
}

SvcResult<JsonValue> FileService::getFolderShares(int userId, int folderId) {
    return guard(ErrorCode::NotFound, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        // Verify caller has at least view on folder
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::View) {
            return R::err(ServiceError::forbidden("Forbidden"));
        }

        // Get folder owner info
        auto folderRow = db_.queryOne(
            "SELECT f.owner_id, u.username AS owner_username FROM folders f "
            "JOIN users u ON f.owner_id = u.id WHERE f.id = $1",
            {std::to_string(folderId)});

        if (!folderRow) {
            return R::err(ServiceError::notFound("Folder not found"));
        }

        // Get all permissions
        auto rows = db_.query(
            "SELECT fp.id, fp.folder_id, fp.user_id, fp.permission_level, u.username "
            "FROM folder_permissions fp JOIN users u ON fp.user_id = u.id "
            "WHERE fp.folder_id = $1 ORDER BY u.username ASC",
            {std::to_string(folderId)});

        JsonValue shares = JsonValue::array();
        for (const auto& row : rows) {
            JsonValue share;
            share["id"] = row.getInt("id");
            share["folder_id"] = row.getInt("folder_id");
            share["user_id"] = row.getInt("user_id");
            share["username"] = row.get("username");
            share["permission_level"] = row.get("permission_level");
            shares.push_back(std::move(share));
        }

        JsonValue result;
        result["owner_id"] = folderRow->getInt("owner_id");
        result["owner_username"] = folderRow->get("owner_username");
        result["shares"] = std::move(shares);
        return R::ok(std::move(result));
    });
}

// ─── File operations (with permission checks) ──────────────

SvcResult<JsonValue> FileService::saveFile(int userId, const std::string& filename,
                                           const std::string& content, const std::string& mimeType,
                                           int folderId) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        auto sizeBytes = static_cast<int64_t>(content.size());
        if (sizeBytes > maxUploadBytes_) {
            return SvcResult<JsonValue>::err(ServiceError::payloadTooLarge(kUploadTooLarge));
        }
        return storeFile(
            userId, filename, sizeBytes, Crypto::sha256Hex(content), mimeType, folderId,
            [&](const std::string& diskPath) {
                // Write file to disk in 64KB chunks
                return FileUtil::writeChunked(
                    diskPath, reinterpret_cast<const unsigned char*>(content.data()),
                    content.size());
            });
    });
}

SvcResult<JsonValue> FileService::saveUploadedFile(int userId, SpooledUpload& upload,
                                                   const std::string& mimeType, int folderId) {
    // Whatever happens, the temp file goes: moved into place, or deleted here.
    std::string tempPath = upload.takeTempPath();
    struct TempGuard {
        std::string path;
        ~TempGuard() {
            if (path.empty()) return;
            std::error_code ec;
            std::filesystem::remove(path, ec);
        }
    } guardTemp{tempPath};

    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        if (tempPath.empty()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("No file found in upload"));
        }
        if (upload.size > maxUploadBytes_) {
            return SvcResult<JsonValue>::err(ServiceError::payloadTooLarge(kUploadTooLarge));
        }
        return storeFile(
            userId, upload.filename, upload.size, upload.sha256Hex, mimeType, folderId,
            [&](const std::string& diskPath) {
                FileUtil::ensureDirectory(diskPath);
                std::error_code ec;
                std::filesystem::rename(tempPath, diskPath, ec);
                if (ec) {
                    // Spool dir on another filesystem: copy (64 KB at a time), then drop it.
                    std::ifstream in(tempPath, std::ios::binary);
                    std::ofstream out(diskPath, std::ios::binary | std::ios::trunc);
                    if (!in || !out) return false;
                    std::vector<char> buf(constants::FILE_CHUNK_SIZE);
                    while (in) {
                        in.read(buf.data(), static_cast<std::streamsize>(buf.size()));
                        auto n = in.gcount();
                        if (n > 0) out.write(buf.data(), n);
                        if (!out) return false;
                    }
                    if (in.bad()) return false;
                    return true;  // TempGuard deletes the temp file
                }
                guardTemp.path.clear();  // moved
                return true;
            });
    });
}

SvcResult<JsonValue> FileService::storeFile(int userId, const std::string& filename,
                                            int64_t sizeBytes, const std::string& contentHash,
                                            const std::string& mimeType, int folderId,
                                            const std::function<bool(const std::string&)>& place) {
    using R = SvcResult<JsonValue>;
    if (!StringUtil::isValidUtf8(filename)) return R::err(ServiceError::badRequest(kBadNameUtf8));
    std::string safeName = sanitizeFilename(filename);

    // Uploading into a folder needs edit permission on it.
    if (folderId > 0) {
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::Edit) {
            return R::err(ServiceError::forbidden("Permission denied"));
        }
    }

    if (!hasStorageFor(userId, sizeBytes)) {
        return R::err(ServiceError::badRequest("Storage quota exceeded"));
    }

    // Check for dedup — same hash might already be on disk
    std::string diskPath;
    auto existing = db_.queryOne(
        "SELECT filepath FROM files WHERE content_hash = $1 LIMIT 1",
        {contentHash});

    if (existing && std::filesystem::exists(existing->get("filepath"))) {
        diskPath = existing->get("filepath");
    } else {
        // Build storage path: storage/files/{userId}/{YYYY}/{MM}/{hash_prefix}_{name}
        std::string datePath = buildDatePath();
        std::string hashPrefix = contentHash.substr(0, 8);
        diskPath = storagePath_ + "/files/" + std::to_string(userId) + "/"
                   + datePath + "/" + hashPrefix + "_" + safeName;

        if (!place(diskPath)) {
            return R::err(ServiceError::internal("Failed to write file to disk"));
        }
    }

    // Insert file record and update quota
    auto inserted = insertCompletedFile(userId, folderId, safeName, diskPath,
                                        mimeType, sizeBytes, contentHash);
    if (!inserted) return inserted;
    JsonValue fileJson = inserted.takeValue();

    // Log activity
    if (activityController_) {
        activityController_->logActivity(userId, "file.upload", "file",
                                         fileJson["id"].get<int>(),
                                         JsonValue({{"filename", safeName}}).dump());
    }

    return R::ok(std::move(fileJson));
}

SvcResult<JsonValue> FileService::getFileMeta(int fileId, int userId) {
    return guard(ErrorCode::NotFound, "File not found", [&]() -> SvcResult<JsonValue> {
        auto row = db_.queryOne(
            "SELECT * FROM files WHERE id = $1",
            {std::to_string(fileId)});

        if (!row || !canAccessFile(*row, userId, PermissionLevel::View)) {
            return SvcResult<JsonValue>::err(ServiceError::notFound("File not found"));
        }
        return SvcResult<JsonValue>::ok(rowToJson(*row));
    });
}

SvcResult<FileService::FileMeta> FileService::getFileMetaForRange(int fileId, int userId) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<FileMeta> {
        using R = SvcResult<FileMeta>;
        auto row = db_.queryOne(
            "SELECT id, filepath, filename, mime_type, size_bytes, owner_id, folder_id FROM files WHERE id = $1",
            {std::to_string(fileId)});

        if (!row || !canAccessFile(*row, userId, PermissionLevel::View)) {
            return R::err(ServiceError::notFound("File not found"));
        }

        FileMeta meta;
        meta.filepath = row->get("filepath");
        if (!std::filesystem::exists(meta.filepath)) {
            return R::err(ServiceError::notFound("File data not found on disk"));
        }
        meta.filename = row->get("filename");
        meta.mimeType = row->getOptional("mime_type").value_or("application/octet-stream");
        meta.sizeBytes = row->getInt64("size_bytes");
        return R::ok(std::move(meta));
    });
}

SvcResult<JsonValue> FileService::createShareLink(int userId, const std::string& userRole,
                                                  int fileId, int expiryHours) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        const bool admin = userRole == "admin";
        // Verify user owns the file
        auto fileRow = db_.queryOne(
            "SELECT id, filename, mime_type, guest_shareable FROM files WHERE id = $1 AND owner_id = $2",
            {std::to_string(fileId), std::to_string(userId)});

        if (!fileRow) {
            return R::err(ServiceError::notFound("File not found"));
        }

        const int maxHours = admin ? kAdminShareMaxHours : kMemberShareMaxHours;
        if (expiryHours <= 0 || expiryHours > maxHours) {
            return R::err(ServiceError::badRequest(
                "expires_in_hours must be between 1 and " + std::to_string(maxHours)));
        }
        // A public link to audio or video could share someone's copyrighted music or film:
        // only for files an admin marked guest_shareable (lane L4), admins included.
        if (isMediaFile(fileRow->getOptional("mime_type").value_or(""), fileRow->get("filename")) &&
            !fileRow->getBool("guest_shareable")) {
            return R::err(ServiceError::badRequest(
                "Audio and video can only be shared by link once an admin marks them shareable"));
        }
        if (!admin) {
            auto live = db_.queryOne(
                "SELECT COUNT(*) AS n FROM share_links WHERE created_by = $1 AND expires_at > NOW()",
                {std::to_string(userId)});
            if (live && live->getInt64("n") >= kMemberMaxLiveShareLinks) {
                return R::err(ServiceError::badRequest(
                    "You already have " + std::to_string(kMemberMaxLiveShareLinks) +
                    " live share links; wait for one to expire or end one first"));
            }
        }

        // Only the token's hash is stored (audit A-19, migration 037); the token itself is
        // returned once, here.
        std::string token = Crypto::randomHex(32);

        auto rows = db_.query(
            "INSERT INTO share_links (file_id, token, created_by, expires_at) "
            "VALUES ($1, $2, $3, NOW() + ($4 || ' hours')::interval) RETURNING expires_at",
            {std::to_string(fileId), Crypto::sha256Hex(token), std::to_string(userId),
             std::to_string(expiryHours)});

        if (rows.empty()) {
            return R::err(ServiceError::internal("Failed to create share link"));
        }

        JsonValue result;
        result["token"] = token;
        result["expires_at"] = pgToIso(rows[0].get("expires_at"));
        result["file_id"] = fileId;
        return R::ok(std::move(result));
    });
}

SvcResult<JsonValue> FileService::revokeShareLinks(int userId, const std::string& userRole,
                                                   int fileId) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        auto file = db_.queryOne("SELECT owner_id FROM files WHERE id = $1",
                                 {std::to_string(fileId)});
        if (!file || (file->getInt("owner_id") != userId && userRole != "admin")) {
            return R::err(ServiceError::notFound("File not found"));
        }
        // Expire rather than delete, so access_count stays for the record.
        int revoked = db_.execute(
            "UPDATE share_links SET expires_at = NOW() WHERE file_id = $1 AND expires_at > NOW()",
            {std::to_string(fileId)});
        return R::ok(JsonValue{{"file_id", fileId}, {"revoked", revoked}});
    });
}

SvcResult<FileService::FileMeta> FileService::getFileByShareToken(const std::string& token) {
    static constexpr const char* kNotFound = "Share link not found or expired";
    return guard(ErrorCode::NotFound, kNotFound, [&]() -> SvcResult<FileMeta> {
        auto row = db_.queryOne(
            "SELECT sl.id AS link_id, f.filepath, f.filename, f.mime_type, f.size_bytes "
            "FROM share_links sl JOIN files f ON sl.file_id = f.id "
            "WHERE sl.token = $1 AND sl.expires_at > NOW() "
            // An admin un-marking a song ends its public links too (lane L4).
            "AND (f.guest_shareable OR NOT " + mediaSql("f") + ")",
            {Crypto::sha256Hex(token)});

        if (!row) {
            return SvcResult<FileMeta>::err(ServiceError::notFound(kNotFound));
        }

        // Increment access_count
        db_.execute("UPDATE share_links SET access_count = access_count + 1 WHERE id = $1",
                    {std::to_string(row->getInt("link_id"))});

        FileMeta info;
        info.filepath = row->get("filepath");
        info.filename = row->get("filename");
        info.mimeType = row->getOptional("mime_type").value_or("application/octet-stream");
        info.sizeBytes = row->getInt64("size_bytes");
        return SvcResult<FileMeta>::ok(std::move(info));
    });
}

FileService::DerivedFiles FileService::derivedFilesOwnedBy(int ownerId) {
    DerivedFiles out;
    out.ownerId = ownerId;
    const std::string owner = std::to_string(ownerId);
    auto rows = db_.query(
        "SELECT f.id, f.filepath, im.thumb_path FROM files f "
        "LEFT JOIN image_metadata im ON im.file_id = f.id WHERE f.owner_id = $1",
        {owner});
    std::set<std::string> seen;
    for (const auto& row : rows) {
        out.fileIds.push_back(row.getInt("id"));
        auto thumb = row.getOptional("thumb_path");
        if (thumb && !thumb->empty()) out.thumbPaths.push_back(*thumb);
        auto path = row.getOptional("filepath");
        if (path && !path->empty() && seen.insert(*path).second) out.filePaths.push_back(*path);
    }
    for (const auto& row : db_.query("SELECT id FROM chunked_uploads WHERE owner_id = $1", {owner})) {
        out.chunkUploadIds.push_back(row.get("id"));
    }
    auto user = db_.queryOne("SELECT avatar_path FROM users WHERE id = $1", {owner});
    const std::string prefix = "/storage/avatars/";
    if (user) {
        const std::string rel = user->getOptional("avatar_path").value_or("");
        if (rel.rfind(prefix, 0) == 0) {
            const std::string name = rel.substr(prefix.size());
            // A bare file name only: the avatar dir is the one place this may unlink.
            if (!name.empty() && name.find('/') == std::string::npos && name != "." &&
                name != "..") {
                out.avatarPath = FileUtil::sanitizePath("/avatars/" + name, storagePath_);
            }
        }
    }
    return out;
}

void FileService::removeDerivedFiles(const DerivedFiles& derived) {
    const auto unlink = [](const std::string& path, const char* what) {
        std::error_code ec;
        std::filesystem::remove(path, ec);
        if (ec) {
            Logger::warn("file", std::string("Failed to remove ") + what + " from disk",
                         {{"path", path}, {"error", ec.message()}});
        }
    };
    for (int fileId : derived.fileIds) removeVisualTrackCache(fileId);
    // Thumbnails are unique to one file id, like the visual-track caches.
    for (const auto& thumb : derived.thumbPaths) unlink(thumb, "thumbnail");
    // Originals: only once no other row (another user's dedup copy) points at them.
    for (const auto& path : derived.filePaths) removeFileFromDiskIfUnreferenced(path);
    for (const auto& id : derived.chunkUploadIds) {
        std::error_code ec;
        std::filesystem::remove_all(chunkDir(id), ec);
    }
    if (!derived.avatarPath.empty()) unlink(derived.avatarPath, "avatar");

    // Prune the user's now-empty date directories (files/{id}/YYYY/MM); a directory that
    // still holds a shared blob stays.
    if (derived.ownerId > 0) {
        const std::filesystem::path root =
            storagePath_ + "/files/" + std::to_string(derived.ownerId);
        std::error_code ec;
        std::vector<std::filesystem::path> dirs;
        for (auto it = std::filesystem::recursive_directory_iterator(root, ec);
             !ec && it != std::filesystem::recursive_directory_iterator(); it.increment(ec)) {
            if (it->is_directory(ec)) dirs.push_back(it->path());
        }
        std::sort(dirs.begin(), dirs.end(), [](const auto& a, const auto& b) {
            return a.string().size() > b.string().size();
        });
        dirs.push_back(root);
        for (const auto& d : dirs) {
            std::error_code rmEc;
            if (std::filesystem::is_empty(d, rmEc) && !rmEc) std::filesystem::remove(d, rmEc);
        }
    }
}

SvcResult<void> FileService::deleteFile(int fileId, int userId) {
    // No guard(): a database failure here has always surfaced as a 500.
    const auto notFound = [] { return SvcResult<void>::err(ServiceError::notFound("File not found")); };

    // Check access: owner or folder admin permission
    auto fileRow = db_.queryOne(
        "SELECT owner_id, folder_id, filepath, size_bytes FROM files WHERE id = $1",
        {std::to_string(fileId)});

    if (!fileRow) return notFound();

    int ownerId = fileRow->getInt("owner_id");
    bool canDelete = (ownerId == userId);
    if (!canDelete && !fileRow->isNull("folder_id")) {
        auto perm = checkFolderPermission(userId, fileRow->getInt("folder_id"));
        canDelete = (perm >= PermissionLevel::Admin);
    }
    if (!canDelete) return notFound();

    std::string filepath = fileRow->get("filepath");
    int64_t sizeBytes = fileRow->getInt64("size_bytes");

    // Capture any image thumbnail path before the DELETE: the image_metadata row is
    // removed via ON DELETE CASCADE, so we must read thumb_path while it still exists.
    std::string thumbPath;
    {
        auto thumbRow = db_.queryOne(
            "SELECT thumb_path FROM image_metadata WHERE file_id = $1",
            {std::to_string(fileId)});
        if (thumbRow) {
            auto p = thumbRow->getOptional("thumb_path");
            if (p) thumbPath = *p;
        }
    }

    // Delete the record
    auto deleted = db_.query(
        "DELETE FROM files WHERE id = $1 RETURNING id",
        {std::to_string(fileId)});

    if (deleted.empty()) return notFound();

    removeFileFromDiskIfUnreferenced(filepath);
    removeVisualTrackCache(fileId);

    // Remove the now-orphaned thumbnail (each thumbnail is unique to one file id, so it
    // is always safe to unlink once the file row is gone).
    if (!thumbPath.empty() && std::filesystem::exists(thumbPath)) {
        std::error_code ec;
        std::filesystem::remove(thumbPath, ec);
        if (ec) {
            Logger::warn("file", "Failed to remove thumbnail from disk",
                         {{"path", thumbPath}, {"error", ec.message()}});
        }
    }

    // Update storage_used_bytes (always charge the file owner)
    db_.execute(
        "UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - $1) WHERE id = $2",
        {std::to_string(sizeBytes), std::to_string(ownerId)});

    // Log activity
    if (activityController_) {
        activityController_->logActivity(userId, "file.delete", "file", fileId);
    }

    return SvcResult<void>::ok();
}

std::optional<FileService::FileSort> FileService::parseFileSort(const std::string& s) {
    if (s.empty() || s == "date") return FileSort::Date;
    if (s == "name") return FileSort::Name;
    if (s == "size") return FileSort::Size;
    return std::nullopt;
}

JsonValue FileService::listFiles(int userId, const std::string& cursorCreatedAt,
                                  const std::string& cursorId, int limit,
                                  int folderId, FileSort sort, const std::string& cursorValue) {
    // Build WHERE clause based on folderId
    // -1 = all files, 0 = root (NULL folder_id), >0 = specific folder
    std::string folderFilter;
    std::vector<std::string> baseParams = {std::to_string(userId)};

    if (folderId >= 0) {
        appendFolderFilter(folderFilter, baseParams, folderId);
    }
    int paramIdx = static_cast<int>(baseParams.size()) + 1;
    const std::string p1 = "$" + std::to_string(paramIdx);
    const std::string p2 = "$" + std::to_string(paramIdx + 1);

    // Each sort is a keyset over (key, id) so pages never repeat or skip a row (fix item 63).
    // Name pages on lower(filename) (returned as sort_key so the cursor matches the SQL exactly);
    // a size cursor that isn't a whole number is ignored (first page), never spliced into SQL.
    std::string cursorKey;
    bool hasCursor = false;
    const char* sortName = "date";
    std::string select = "SELECT * FROM files";
    std::string order;
    std::string after;
    switch (sort) {
        case FileSort::Date:
            hasCursor = !cursorCreatedAt.empty() && !cursorId.empty();
            cursorKey = cursorCreatedAt;
            order = " ORDER BY created_at DESC, id DESC";
            after = " AND (created_at, id) < (" + p1 + "::timestamptz, " + p2 + "::int)";
            break;
        case FileSort::Name:
            sortName = "name";
            hasCursor = !cursorValue.empty() && !cursorId.empty();
            cursorKey = cursorValue;
            select = "SELECT *, lower(filename) AS sort_key FROM files";
            order = " ORDER BY lower(filename) ASC, id ASC";
            after = " AND (lower(filename), id) > (" + p1 + "::text, " + p2 + "::int)";
            break;
        case FileSort::Size: {
            sortName = "size";
            bool numeric = !cursorValue.empty() &&
                cursorValue.find_first_not_of("0123456789") == std::string::npos &&
                cursorValue.size() <= 19;
            hasCursor = numeric && !cursorId.empty();
            cursorKey = cursorValue;
            order = " ORDER BY size_bytes DESC, id DESC";
            after = " AND (size_bytes, id) < (" + p1 + "::bigint, " + p2 + "::int)";
            break;
        }
    }

    std::vector<Row> rows;
    // The file list is the busiest page query; each SQL shape is prepared once per
    // connection under its own name (item 21, 1h). The date names are unchanged.
    std::string stmt = std::string("files_list_") +
                       (folderId < 0 ? "all" : folderId == 0 ? "root" : "folder") +
                       (sort == FileSort::Date ? "" : std::string("_") + sortName) +
                       (hasCursor ? "_after" : "");

    auto params = baseParams;
    std::string sql = select + " WHERE owner_id = $1" + folderFilter;
    if (hasCursor) {
        sql += after;
        params.push_back(cursorKey);
        params.push_back(cursorId);
        sql += order + " LIMIT $" + std::to_string(paramIdx + 2);
    } else {
        sql += order + " LIMIT " + p1;
    }
    params.push_back(std::to_string(limit + 1));
    rows = db_.queryPrepared(stmt, sql, params);

    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue files = JsonValue::array();
    for (const auto& row : rows) {
        files.push_back(rowToJson(row));
    }

    JsonValue result;
    result["files"] = std::move(files);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        JsonValue cursor;
        cursor["created_at"] = last.get("created_at");  // raw: pagination cursor needs full precision
        if (sort == FileSort::Name) {
            cursor["value"] = last.get("sort_key");
        } else if (sort == FileSort::Size) {
            cursor["value"] = last.get("size_bytes");
        }
        cursor["id"] = last.getInt("id");
        result["next_cursor"] = std::move(cursor);
    }

    return result;
}

// ─── Folder management ──────────────────────────────────────

JsonValue FileService::folderRowToJson(const Row& row) {
    JsonValue folder;
    folder["id"] = row.getInt("id");
    folder["owner_id"] = row.getInt("owner_id");
    folder["name"] = row.get("name");
    folder["parent_folder_id"] = row.getIntAsJson("parent_folder_id");
    folder["created_at"] = pgToIso(row.get("created_at"));
    return folder;
}

void FileService::attachFolderStats(JsonValue& folders) {
    if (!folders.is_array() || folders.empty()) return;
    // int[] literal from ids we produced ourselves ({1,2,3}); passed as a parameter.
    std::string ids = "{";
    for (const auto& f : folders) {
        if (ids.size() > 1) ids += ',';
        ids += std::to_string(f["id"].get<int>());
    }
    ids += '}';
    // item_count = what opening the folder shows (direct subfolders + files);
    // size_bytes = every file anywhere below it (fix item 63: "12 items · 340 MB").
    auto rows = db_.query(
        "WITH RECURSIVE tree AS ("
        "  SELECT r.id AS root, r.id FROM unnest($1::int[]) AS r(id)"
        "  UNION ALL"
        "  SELECT t.root, f.id FROM folders f JOIN tree t ON f.parent_folder_id = t.id"
        ") "
        "SELECT r.id, "
        "  (SELECT COUNT(*) FROM folders c WHERE c.parent_folder_id = r.id) + "
        "  (SELECT COUNT(*) FROM files fi WHERE fi.folder_id = r.id) AS item_count, "
        "  (SELECT COALESCE(SUM(fi.size_bytes), 0) FROM tree t JOIN files fi ON fi.folder_id = t.id "
        "   WHERE t.root = r.id) AS size_bytes "
        "FROM unnest($1::int[]) AS r(id)",
        {ids});
    std::unordered_map<int, std::pair<int64_t, int64_t>> stats;
    for (const auto& row : rows) {
        stats[row.getInt("id")] = {row.getInt64("item_count"), row.getInt64("size_bytes")};
    }
    for (auto& f : folders) {
        auto it = stats.find(f["id"].get<int>());
        f["item_count"] = it == stats.end() ? 0 : it->second.first;
        f["size_bytes"] = it == stats.end() ? 0 : it->second.second;
    }
}

JsonValue FileService::getBreadcrumbs(int folderId) {
    auto rows = db_.query(
        "WITH RECURSIVE ancestors AS ("
        "  SELECT id, name, parent_folder_id FROM folders WHERE id = $1"
        "  UNION ALL"
        "  SELECT f.id, f.name, f.parent_folder_id"
        "  FROM folders f JOIN ancestors a ON f.id = a.parent_folder_id"
        ") SELECT id, name FROM ancestors ORDER BY id ASC",
        {std::to_string(folderId)});

    JsonValue breadcrumbs = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue crumb;
        crumb["id"] = row.getInt("id");
        crumb["name"] = row.get("name");
        breadcrumbs.push_back(std::move(crumb));
    }
    return breadcrumbs;
}

SvcResult<JsonValue> FileService::createFolder(int userId, const std::string& name, int parentFolderId) {
    return guard(ErrorCode::Internal, "Failed to create folder", [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        if (!StringUtil::isValidUtf8(name)) return R::err(ServiceError::badRequest(kBadNameUtf8));
        std::string safeName = sanitizeFilename(name);
        if (StringUtil::trim(name).empty()) {
            return R::err(ServiceError::badRequest("Folder name is required"));
        }

        // Creating a subfolder needs edit permission on the parent.
        if (parentFolderId > 0) {
            auto perm = checkFolderPermission(userId, parentFolderId);
            if (perm < PermissionLevel::Edit) {
                return R::err(ServiceError::forbidden("Permission denied"));
            }
        }

        std::string sql;
        std::vector<std::string> params;
        if (parentFolderId > 0) {
            sql = "INSERT INTO folders (owner_id, name, parent_folder_id) "
                  "VALUES ($1, $2, $3) RETURNING *";
            params = {std::to_string(userId), safeName, std::to_string(parentFolderId)};
        } else {
            sql = "INSERT INTO folders (owner_id, name) VALUES ($1, $2) RETURNING *";
            params = {std::to_string(userId), safeName};
        }

        auto rows = db_.query(sql, params);
        if (rows.empty()) {
            return R::err(ServiceError::internal("Failed to create folder"));
        }

        // Log activity (through ActivityController so it is also pushed live)
        if (activityController_) {
            activityController_->logActivity(userId, "folder.created", "folder",
                                             rows[0].getInt("id"),
                                             JsonValue({{"name", safeName}}).dump());
        }

        return R::ok(folderRowToJson(rows[0]));
    });
}

SvcResult<JsonValue> FileService::getFolder(int userId, int folderId, FileSort sort) {
    return guard(ErrorCode::NotFound, "Folder not found", [&]() -> SvcResult<JsonValue> {
        // Permission check: owner or shared with view
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::View) {
            return SvcResult<JsonValue>::err(ServiceError::notFound("Folder not found"));
        }

        auto folderRow = db_.queryOne(
            "SELECT * FROM folders WHERE id = $1",
            {std::to_string(folderId)});
        if (!folderRow) {
            return SvcResult<JsonValue>::err(ServiceError::notFound("Folder not found"));
        }

        JsonValue folder = folderRowToJson(*folderRow);
        JsonValue breadcrumbs = getBreadcrumbs(folderId);

        // Get subfolders — don't filter by owner since we already verified permission
        auto subRows = db_.query(
            "SELECT * FROM folders WHERE parent_folder_id = $1 ORDER BY name ASC",
            {std::to_string(folderId)});

        JsonValue subfolders = JsonValue::array();
        for (const auto& row : subRows) {
            subfolders.push_back(folderRowToJson(row));
        }
        attachFolderStats(subfolders);

        // Get files in this folder (use owner_id from the folder)
        int ownerId = folderRow->getInt("owner_id");
        JsonValue filesResult = listFiles(ownerId, "", "", 50, folderId, sort);
        // Someone else's folder: a non-admin doesn't see its audio/video unless an admin
        // marked it shareable (lane L4), the same rule canAccessFile applies to reading it.
        if (ownerId != userId && filesResult["files"].is_array()) {
            auto viewer = db_.queryOne("SELECT role FROM users WHERE id = $1",
                                       {std::to_string(userId)});
            if (!viewer || viewer->get("role") != "admin") {
                JsonValue kept = JsonValue::array();
                for (auto& f : filesResult["files"]) {
                    const std::string mime = f["mime_type"].is_string()
                                                 ? f["mime_type"].get<std::string>() : "";
                    const bool shareable = f.value("guest_shareable", false);
                    if (shareable || !isMediaFile(mime, f.value("filename", ""))) {
                        kept.push_back(std::move(f));
                    }
                }
                filesResult["files"] = std::move(kept);
            }
        }

        JsonValue result;
        result["folder"] = std::move(folder);
        result["breadcrumbs"] = std::move(breadcrumbs);
        result["subfolders"] = std::move(subfolders);
        result["files"] = std::move(filesResult["files"]);
        result["has_more"] = filesResult["has_more"];
        if (filesResult.contains("next_cursor")) {
            result["next_cursor"] = std::move(filesResult["next_cursor"]);
        }
        // What the viewer may do here (T9): the web app hides Upload/New Folder below edit.
        result["my_permission"] = perm >= PermissionLevel::Admin ? "admin"
                                  : perm >= PermissionLevel::Edit ? "edit" : "view";

        return SvcResult<JsonValue>::ok(std::move(result));
    });
}

JsonValue FileService::listRootFolders(int userId) {
    auto rows = db_.query(
        "SELECT * FROM folders WHERE owner_id = $1 AND parent_folder_id IS NULL ORDER BY name ASC",
        {std::to_string(userId)});

    JsonValue folders = JsonValue::array();
    for (const auto& row : rows) {
        folders.push_back(folderRowToJson(row));
    }
    attachFolderStats(folders);

    // Query shared folders
    auto sharedRows = db_.query(
        "SELECT f.*, fp.permission_level, u.username AS owner_username "
        "FROM folders f "
        "JOIN folder_permissions fp ON fp.folder_id = f.id "
        "JOIN users u ON f.owner_id = u.id "
        "WHERE fp.user_id = $1 "
        "ORDER BY f.name ASC",
        {std::to_string(userId)});

    JsonValue shared = JsonValue::array();
    for (const auto& row : sharedRows) {
        JsonValue sf = folderRowToJson(row);
        sf["permission_level"] = row.get("permission_level");
        sf["owner_username"] = row.get("owner_username");
        shared.push_back(std::move(sf));
    }
    attachFolderStats(shared);

    JsonValue result;
    result["folders"] = std::move(folders);
    result["shared"] = std::move(shared);
    return result;
}

SvcResult<JsonValue> FileService::updateFolder(int userId, int folderId, const std::string& name,
                                                int parentFolderId) {
    return guard(ErrorCode::BadRequest, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        const auto folderNotFound = [] { return R::err(ServiceError::notFound("Folder not found")); };

        // Permission check: need edit
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::Edit) {
            return folderNotFound();
        }

        // Get folder owner for the UPDATE WHERE clause
        auto folderRow = db_.queryOne(
            "SELECT owner_id FROM folders WHERE id = $1",
            {std::to_string(folderId)});
        if (!folderRow) {
            return folderNotFound();
        }
        int ownerId = folderRow->getInt("owner_id");

        // Prevent self-parenting
        if (parentFolderId == folderId) {
            return R::err(ServiceError::badRequest("Cannot move folder into itself"));
        }

        // Moving changes who controls the folder: permission comes from the ancestors, so a
        // sharee with Edit who moved a folder under one of their own folders became its admin
        // (audit A-9). A move needs Admin on the folder, and the new parent must belong to the
        // same owner. Renaming stays an Edit action.
        if (parentFolderId >= 0 && perm < PermissionLevel::Admin) {
            return R::err(ServiceError::forbidden("Only the folder's owner can move it"));
        }

        // If moving to a new parent, verify permission and detect circular reference
        if (parentFolderId > 0) {
            auto parentPerm = checkFolderPermission(userId, parentFolderId);
            if (parentPerm < PermissionLevel::Edit) {
                return folderNotFound();
            }
            auto parentOwner = db_.queryOne("SELECT owner_id FROM folders WHERE id = $1",
                                            {std::to_string(parentFolderId)});
            if (!parentOwner || parentOwner->getInt("owner_id") != ownerId) {
                return R::err(ServiceError::badRequest(
                    "A folder can only move into another folder of the same owner"));
            }

            // Check for circular reference: is parentFolderId a descendant of folderId?
            auto circular = db_.queryOne(
                "WITH RECURSIVE descendants AS ("
                "  SELECT id FROM folders WHERE id = $1"
                "  UNION ALL"
                "  SELECT f.id FROM folders f JOIN descendants d ON f.parent_folder_id = d.id"
                ") SELECT 1 AS found FROM descendants WHERE id = $2",
                {std::to_string(folderId), std::to_string(parentFolderId)});

            if (circular) {
                return R::err(ServiceError::badRequest("Cannot move folder into its own descendant"));
            }
        }

        if (!StringUtil::isValidUtf8(name)) return R::err(ServiceError::badRequest(kBadNameUtf8));
        std::string safeName = name.empty() ? "" : sanitizeFilename(name);

        // Build UPDATE dynamically
        std::vector<std::string> setClauses;
        std::vector<std::string> params;
        int paramIdx = 1;

        if (!safeName.empty()) {
            setClauses.push_back("name = $" + std::to_string(paramIdx));
            params.push_back(safeName);
            paramIdx++;
        }

        if (parentFolderId >= 0) {
            if (parentFolderId == 0) {
                setClauses.push_back("parent_folder_id = NULL");
            } else {
                setClauses.push_back("parent_folder_id = $" + std::to_string(paramIdx));
                params.push_back(std::to_string(parentFolderId));
                paramIdx++;
            }
        }

        if (setClauses.empty()) {
            return R::err(ServiceError::badRequest("No fields to update"));
        }

        std::string sql = "UPDATE folders SET ";
        for (size_t i = 0; i < setClauses.size(); ++i) {
            if (i > 0) sql += ", ";
            sql += setClauses[i];
        }
        sql += " WHERE id = $" + std::to_string(paramIdx) +
               " AND owner_id = $" + std::to_string(paramIdx + 1) + " RETURNING *";
        params.push_back(std::to_string(folderId));
        params.push_back(std::to_string(ownerId));

        auto rows = db_.query(sql, params);
        if (rows.empty()) {
            return folderNotFound();
        }

        return R::ok(folderRowToJson(rows[0]));
    });
}

SvcResult<void> FileService::deleteFolder(int userId, int folderId) {
    return guard(ErrorCode::NotFound, "Folder not found", [&]() -> SvcResult<void> {
        const auto folderNotFound = [] { return SvcResult<void>::err(ServiceError::notFound("Folder not found")); };

        // Permission check: need admin
        auto perm = checkFolderPermission(userId, folderId);
        if (perm < PermissionLevel::Admin) {
            return folderNotFound();
        }

        // Get folder owner
        auto folderRow = db_.queryOne(
            "SELECT owner_id FROM folders WHERE id = $1",
            {std::to_string(folderId)});
        if (!folderRow) {
            return folderNotFound();
        }
        int ownerId = folderRow->getInt("owner_id");

        // Collect all descendant folder IDs (including this folder)
        auto descRows = db_.query(
            "WITH RECURSIVE descendants AS ("
            "  SELECT id FROM folders WHERE id = $1"
            "  UNION ALL"
            "  SELECT f.id FROM folders f JOIN descendants d ON f.parent_folder_id = d.id"
            ") SELECT id FROM descendants",
            {std::to_string(folderId)});

        // Delete files in all descendant folders (with disk cleanup + quota update)
        for (const auto& descRow : descRows) {
            int descFolderId = descRow.getInt("id");

            auto fileRows = db_.query(
                "DELETE FROM files WHERE folder_id = $1 AND owner_id = $2 RETURNING id, filepath, size_bytes",
                {std::to_string(descFolderId), std::to_string(ownerId)});

            int64_t totalFreed = 0;
            for (const auto& fileRow : fileRows) {
                std::string filepath = fileRow.get("filepath");
                totalFreed += fileRow.getInt64("size_bytes");

                removeFileFromDiskIfUnreferenced(filepath);
                removeVisualTrackCache(fileRow.getInt("id"));
            }

            if (totalFreed > 0) {
                db_.execute(
                    "UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes - $1) WHERE id = $2",
                    {std::to_string(totalFreed), std::to_string(ownerId)});
            }
        }

        // Delete the folder (CASCADE handles subfolders via FK)
        auto rows = db_.query(
            "DELETE FROM folders WHERE id = $1 AND owner_id = $2 RETURNING id",
            {std::to_string(folderId), std::to_string(ownerId)});

        if (rows.empty()) return folderNotFound();
        return SvcResult<void>::ok();
    });
}

SvcResult<JsonValue> FileService::moveFile(int userId, int fileId, int folderId) {
    return guard(ErrorCode::BadRequest, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        // Verify file ownership
        auto fileRow = db_.queryOne(
            "SELECT id FROM files WHERE id = $1 AND owner_id = $2",
            {std::to_string(fileId), std::to_string(userId)});
        if (!fileRow) {
            return R::err(ServiceError::notFound("File not found"));
        }

        // Verify target folder permission (if not moving to root)
        if (folderId > 0) {
            auto perm = checkFolderPermission(userId, folderId);
            if (perm < PermissionLevel::Edit) {
                return R::err(ServiceError::notFound("Folder not found"));
            }
        }

        std::string sql;
        std::vector<std::string> params;
        if (folderId > 0) {
            sql = "UPDATE files SET folder_id = $1 WHERE id = $2 AND owner_id = $3 RETURNING *";
            params = {std::to_string(folderId), std::to_string(fileId), std::to_string(userId)};
        } else {
            sql = "UPDATE files SET folder_id = NULL WHERE id = $1 AND owner_id = $2 RETURNING *";
            params = {std::to_string(fileId), std::to_string(userId)};
        }

        auto rows = db_.query(sql, params);
        if (rows.empty()) {
            return R::err(ServiceError::notFound("File not found"));
        }

        return R::ok(rowToJson(rows[0]));
    });
}

// ─── File versioning ─────────────────────────────────────────

int FileService::findHeadVersionId(int userId, const std::string& filename, int folderId) {
    // Find the newest file with same filename, owner, and folder
    std::string sql = "SELECT id FROM files WHERE owner_id = $1 AND filename = $2";
    std::vector<std::string> params = {std::to_string(userId), filename};
    appendFolderFilter(sql, params, folderId);
    sql += " ORDER BY created_at DESC, id DESC LIMIT 1";

    auto row = db_.queryOne(sql, params);
    return row ? row->getInt("id") : 0;
}

SvcResult<JsonValue> FileService::getVersionHistory(int fileId, int userId) {
    return guard(ErrorCode::NotFound, "File not found", [&]() -> SvcResult<JsonValue> {
        // Get the file to determine filename, folder, owner
        auto fileRow = db_.queryOne(
            "SELECT * FROM files WHERE id = $1",
            {std::to_string(fileId)});

        if (!fileRow || !canAccessFile(*fileRow, userId, PermissionLevel::View)) {
            return SvcResult<JsonValue>::err(ServiceError::notFound("File not found"));
        }

        int ownerId = fileRow->getInt("owner_id");
        std::string filename = fileRow->get("filename");

        // Query all versions with same filename + folder + owner
        int folderId = fileRow->isNull("folder_id") ? 0 : fileRow->getInt("folder_id");
        std::string sql = "SELECT * FROM files WHERE owner_id = $1 AND filename = $2";
        std::vector<std::string> params = {std::to_string(ownerId), filename};
        appendFolderFilter(sql, params, folderId);
        sql += " ORDER BY created_at DESC, id DESC";

        auto rows = db_.query(sql, params);

        JsonValue versions = JsonValue::array();
        bool first = true;
        for (const auto& row : rows) {
            JsonValue v = rowToJson(row);
            v["is_current"] = first;
            versions.push_back(std::move(v));
            first = false;
        }

        JsonValue result;
        result["versions"] = std::move(versions);
        return SvcResult<JsonValue>::ok(std::move(result));
    });
}

SvcResult<JsonValue> FileService::restoreVersion(int fileId, int userId) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        // Get the version to restore
        auto versionRow = db_.queryOne(
            "SELECT * FROM files WHERE id = $1",
            {std::to_string(fileId)});

        if (!versionRow || !canAccessFile(*versionRow, userId, PermissionLevel::Edit)) {
            return R::err(ServiceError::notFound("File not found"));
        }

        int ownerId = versionRow->getInt("owner_id");
        std::string filename = versionRow->get("filename");
        int folderId = versionRow->isNull("folder_id") ? 0 : versionRow->getInt("folder_id");

        // Find current head version
        int headId = findHeadVersionId(ownerId, filename, folderId);

        // Get size for quota
        int64_t sizeBytes = versionRow->getInt64("size_bytes");

        // Create new file record as new head, linking to current head
        std::string sql;
        std::vector<std::string> params;

        if (folderId > 0) {
            sql = "INSERT INTO files (owner_id, folder_id, filename, filepath, mime_type, size_bytes, content_hash, parent_version_id) "
                  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *";
            params = {std::to_string(ownerId), std::to_string(folderId), filename,
                      versionRow->get("filepath"),
                      versionRow->isNull("mime_type") ? "" : versionRow->get("mime_type"),
                      std::to_string(sizeBytes),
                      versionRow->isNull("content_hash") ? "" : versionRow->get("content_hash"),
                      std::to_string(headId > 0 ? headId : fileId)};
        } else {
            sql = "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes, content_hash, parent_version_id) "
                  "VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *";
            params = {std::to_string(ownerId), filename,
                      versionRow->get("filepath"),
                      versionRow->isNull("mime_type") ? "" : versionRow->get("mime_type"),
                      std::to_string(sizeBytes),
                      versionRow->isNull("content_hash") ? "" : versionRow->get("content_hash"),
                      std::to_string(headId > 0 ? headId : fileId)};
        }

        auto rows = db_.query(sql, params);
        if (rows.empty()) {
            return R::err(ServiceError::internal("Failed to restore version"));
        }

        // Update storage quota
        db_.execute(
            "UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes + $1) WHERE id = $2",
            {std::to_string(sizeBytes), std::to_string(ownerId)});

        return R::ok(rowToJson(rows[0]));
    });
}

// ─── Chunked upload helpers ──────────────────────────────────

std::string FileService::chunkDir(const std::string& uploadId) const {
    return storagePath_ + "/chunks/" + uploadId;
}

std::string FileService::chunkPath(const std::string& uploadId, int index) const {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "/chunk_%06d", index);
    return chunkDir(uploadId) + buf;
}

SvcResult<FileService::AssemblyResult> FileService::assembleChunks(const std::string& uploadId,
                                                                   int totalChunks, int userId,
                                                                   const std::string& safeName) {
    using R = SvcResult<AssemblyResult>;
    // Build destination path
    std::string datePath = buildDatePath();

    // Temporary assembled file in chunk dir
    std::string assembledPath = chunkDir(uploadId) + "/assembled";

    // Assemble: read each chunk in 64KB sub-chunks, write to assembled file
    {
        std::ofstream out(assembledPath, std::ios::binary);
        if (!out) {
            return R::err(ServiceError::internal("Failed to create assembled file"));
        }

        std::vector<char> buf(constants::FILE_CHUNK_SIZE);

        for (int i = 0; i < totalChunks; ++i) {
            std::string cp = chunkPath(uploadId, i);
            std::ifstream in(cp, std::ios::binary);
            if (!in) {
                return R::err(ServiceError::internal("Missing chunk file: " + std::to_string(i)));
            }
            while (in) {
                in.read(buf.data(), static_cast<std::streamsize>(constants::FILE_CHUNK_SIZE));
                auto n = in.gcount();
                if (n > 0) {
                    out.write(buf.data(), n);
                }
            }
        }
    }

    // Compute SHA-256 of assembled file
    std::string contentHash = Crypto::sha256HexFile(assembledPath);
    std::string hashPrefix = contentHash.substr(0, 8);

    // Check dedup
    std::string diskPath;
    auto existing = db_.queryOne(
        "SELECT filepath FROM files WHERE content_hash = $1 LIMIT 1",
        {contentHash});

    if (existing && std::filesystem::exists(existing->get("filepath"))) {
        diskPath = existing->get("filepath");
        // Remove assembled file since we don't need it
        std::filesystem::remove(assembledPath);
    } else {
        // Move assembled file to final location
        diskPath = storagePath_ + "/files/" + std::to_string(userId) + "/"
                   + datePath + "/" + hashPrefix + "_" + safeName;

        std::filesystem::path destDir = std::filesystem::path(diskPath).parent_path();
        std::filesystem::create_directories(destDir);
        std::filesystem::rename(assembledPath, diskPath);
    }

    return R::ok({diskPath, contentHash});
}

int FileService::countArrayElements(const std::string& pgArray) {
    // PostgreSQL array format: "{1,2,3}" or "{}" for empty
    if (pgArray.size() <= 2) return 0;  // "{}" or shorter
    int count = 1;
    for (char c : pgArray) {
        if (c == ',') count++;
    }
    return count;
}

bool FileService::hasStorageFor(int userId, int64_t requiredBytes,
                                const std::string& exceptUploadId) {
    // Unfinished chunked uploads count: otherwise many uploads opened side by side each pass
    // the check alone and together go far past the quota (lane L4).
    auto userRow = db_.queryOne(
        "SELECT u.storage_used_bytes, u.storage_quota_bytes, u.role, "
        "COALESCE((SELECT SUM(c.total_size) FROM chunked_uploads c WHERE c.owner_id = u.id "
        "AND c.status IN ('active', 'assembling') AND c.expires_at > NOW() AND c.id <> $2), 0) "
        "AS pending_bytes "
        "FROM users u WHERE u.id = $1",
        {std::to_string(userId), exceptUploadId});

    if (userRow) {
        int64_t used = userRow->getInt64("storage_used_bytes");
        int64_t pending = userRow->getInt64("pending_bytes");
        int64_t quota = effectiveQuotaBytes(userRow->get("role"),
                                            userRow->getInt64("storage_quota_bytes"));
        if (requiredBytes < 0 || used + pending > quota - requiredBytes) {
            return false;
        }
    }
    return true;
}

SvcResult<JsonValue> FileService::insertCompletedFile(int userId, int folderId,
                                                       const std::string& safeName,
                                                       const std::string& diskPath,
                                                       const std::string& mimeType, int64_t totalSize,
                                                       const std::string& contentHash) {
    // Check for versioning
    int parentVersionId = findHeadVersionId(userId, safeName, folderId);

    // Build column/param lists dynamically
    std::string cols = "owner_id, filename, filepath, mime_type, size_bytes, content_hash";
    std::vector<std::string> params = {
        std::to_string(userId), safeName, diskPath, mimeType,
        std::to_string(totalSize), contentHash
    };
    int paramIdx = 6;
    if (folderId > 0) {
        cols += ", folder_id";
        params.push_back(std::to_string(folderId));
        ++paramIdx;
    }
    if (parentVersionId > 0) {
        cols += ", parent_version_id";
        params.push_back(std::to_string(parentVersionId));
        ++paramIdx;
    }

    // Build placeholders ($1, $2, ...)
    std::string placeholders;
    for (int i = 1; i <= paramIdx; ++i) {
        if (i > 1) placeholders += ", ";
        placeholders += "$" + std::to_string(i);
    }

    std::string sql = "INSERT INTO files (" + cols + ") VALUES (" + placeholders + ") RETURNING *";

    auto rows = db_.query(sql, params);
    if (rows.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to insert file record"));
    }

    // Update quota
    db_.execute(
        "UPDATE users SET storage_used_bytes = GREATEST(0, storage_used_bytes + $1) WHERE id = $2",
        {std::to_string(totalSize), std::to_string(userId)});

    // Post-upload callback (e.g., media metadata extraction)
    if (postUploadCallback_) {
        try {
            postUploadCallback_(rows[0].getInt("id"), userId, diskPath, mimeType);
        } catch (...) {}
    }

    return SvcResult<JsonValue>::ok(rowToJson(rows[0]));
}

// ─── Chunked upload API ─────────────────────────────────────

int FileService::pruneExpiredUploads(int limit) {
    // Abandoned uploads used to keep their chunks on disk forever (audit A-13). Expired active
    // uploads lose their chunk folder and are marked 'expired'. Assembling ones are left to
    // finish (complete puts them back to active or completed itself).
    auto rows = db_.query(
        "UPDATE chunked_uploads SET status = 'expired' WHERE id IN ("
        "  SELECT id FROM chunked_uploads WHERE status = 'active' AND expires_at <= NOW() "
        "  ORDER BY expires_at LIMIT $1) RETURNING id",
        {std::to_string(limit)});
    for (const auto& row : rows) {
        std::error_code ec;
        std::filesystem::remove_all(chunkDir(row.get("id")), ec);
    }
    return static_cast<int>(rows.size());
}

SvcResult<JsonValue> FileService::initChunkedUpload(int userId, const std::string& filename,
                                                     const std::string& mimeType, int64_t totalSize,
                                                     int folderId) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        if (totalSize <= 0) {
            return R::err(ServiceError::badRequest("total_size must be positive"));
        }
        if (totalSize > maxUploadBytes_) {
            return R::err(ServiceError::payloadTooLarge(kUploadTooLarge));
        }

        if (!StringUtil::isValidUtf8(filename)) {
            return R::err(ServiceError::badRequest(kBadNameUtf8));
        }
        std::string safeName = sanitizeFilename(filename);

        int64_t chunkSize = constants::DEFAULT_UPLOAD_CHUNK_SIZE;
        int64_t totalChunks64 = (totalSize + chunkSize - 1) / chunkSize;

        if (totalChunks64 > constants::MAX_UPLOAD_CHUNKS) {
            return R::err(ServiceError::badRequest("File too large: exceeds maximum chunk count"));
        }
        int totalChunks = static_cast<int>(totalChunks64);

        // Same rule as saveFile: uploading into a folder needs edit permission.
        // completeChunkedUpload checks again, since sharing can change meanwhile.
        if (folderId > 0 && checkFolderPermission(userId, folderId) < PermissionLevel::Edit) {
            return R::err(ServiceError::forbidden("Permission denied"));
        }

        pruneExpiredUploads();

        auto open = db_.queryOne(
            "SELECT COUNT(*) AS n FROM chunked_uploads WHERE owner_id = $1 "
            "AND status IN ('active', 'assembling') AND expires_at > NOW()",
            {std::to_string(userId)});
        if (open && open->getInt64("n") >= kMaxOpenUploadsPerUser) {
            return R::err(ServiceError::badRequest(
                "Too many unfinished uploads; finish or wait for some first"));
        }

        if (!hasStorageFor(userId, totalSize)) {
            return R::err(ServiceError::badRequest("Storage quota exceeded"));
        }

        // Generate upload ID
        std::string uploadId = Crypto::randomHex(16);  // 32-char hex

        // Create temp directory
        std::string dir = chunkDir(uploadId);
        std::filesystem::create_directories(dir);

        // Compute expiry
        auto expiresAt = std::chrono::system_clock::now() +
                         std::chrono::hours(constants::CHUNKED_UPLOAD_EXPIRY_HOURS);
        auto expiresTime = std::chrono::system_clock::to_time_t(expiresAt);
        struct tm exTm{};
        gmtime_r(&expiresTime, &exTm);
        char exBuf[64];
        std::strftime(exBuf, sizeof(exBuf), "%Y-%m-%d %H:%M:%S+00", &exTm);

        // INSERT into chunked_uploads
        std::string sql;
        std::vector<std::string> params;
        if (folderId > 0) {
            sql = "INSERT INTO chunked_uploads (id, owner_id, filename, mime_type, folder_id, "
                  "total_size, chunk_size, total_chunks, expires_at) "
                  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)";
            params = {uploadId, std::to_string(userId), safeName, mimeType,
                      std::to_string(folderId), std::to_string(totalSize),
                      std::to_string(chunkSize), std::to_string(totalChunks), exBuf};
        } else {
            sql = "INSERT INTO chunked_uploads (id, owner_id, filename, mime_type, "
                  "total_size, chunk_size, total_chunks, expires_at) "
                  "VALUES ($1, $2, $3, $4, $5, $6, $7, $8)";
            params = {uploadId, std::to_string(userId), safeName, mimeType,
                      std::to_string(totalSize), std::to_string(chunkSize),
                      std::to_string(totalChunks), exBuf};
        }

        db_.execute(sql, params);

        JsonValue result;
        result["upload_id"] = uploadId;
        result["chunk_size"] = chunkSize;
        result["total_chunks"] = totalChunks;
        return R::ok(std::move(result));
    });
}

SvcResult<JsonValue> FileService::receiveChunk(int userId, const std::string& uploadId,
                                                int chunkIndex, const std::string& chunkData) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        // Validate upload exists, is owned by user, and is active
        auto upload = db_.queryOne(
            "SELECT owner_id, status, total_chunks, chunk_size, total_size, "
            "(expires_at <= NOW()) AS expired FROM chunked_uploads WHERE id = $1",
            {uploadId});

        if (!upload || upload->getInt("owner_id") != userId) {
            return R::err(ServiceError::notFound("Upload not found"));
        }

        if (upload->get("status") != "active") {
            return R::err(ServiceError::badRequest("Upload is not active"));
        }
        // An expired upload no longer counts against the quota, so it can't take bytes either
        // (audit A-13).
        if (upload->getBool("expired")) {
            return R::err(ServiceError::badRequest("Upload has expired; start it again"));
        }

        int totalChunks = upload->getInt("total_chunks");
        if (chunkIndex < 0 || chunkIndex >= totalChunks) {
            return R::err(ServiceError::badRequest("Invalid chunk index"));
        }

        // Validate chunk size: all chunks except possibly the last must be exactly chunk_size
        int chunkSize = upload->getInt("chunk_size");
        int64_t totalSize = upload->getInt64("total_size");
        auto dataSize = static_cast<int64_t>(chunkData.size());

        if (chunkIndex < totalChunks - 1) {
            // Not the last chunk — must be exactly chunk_size
            if (dataSize != chunkSize) {
                return R::err(ServiceError::badRequest("Invalid chunk size"));
            }
        } else {
            // Last chunk — size must match remainder
            int64_t expectedLast = totalSize - static_cast<int64_t>(chunkSize) * (totalChunks - 1);
            if (dataSize != expectedLast) {
                return R::err(ServiceError::badRequest("Invalid chunk size"));
            }
        }

        // Write chunk to disk
        std::string path = chunkPath(uploadId, chunkIndex);
        FileUtil::ensureDirectory(path);
        std::ofstream out(path, std::ios::binary);
        if (!out) {
            return R::err(ServiceError::internal("Failed to write chunk"));
        }
        out.write(chunkData.data(), static_cast<std::streamsize>(chunkData.size()));

        // Update received_chunks array (idempotent: only add if not already present)
        db_.execute(
            "UPDATE chunked_uploads SET received_chunks = "
            "CASE WHEN $2::int = ANY(received_chunks) THEN received_chunks "
            "ELSE array_append(received_chunks, $2::int) END "
            "WHERE id = $1",
            {uploadId, std::to_string(chunkIndex)});

        JsonValue result;
        result["status"] = "ok";
        return R::ok(std::move(result));
    });
}

SvcResult<JsonValue> FileService::getUploadStatus(int userId, const std::string& uploadId) {
    return guard(ErrorCode::NotFound, "Upload not found", [&]() -> SvcResult<JsonValue> {
        auto upload = db_.queryOne(
            "SELECT * FROM chunked_uploads WHERE id = $1",
            {uploadId});

        if (!upload || upload->getInt("owner_id") != userId) {
            return SvcResult<JsonValue>::err(ServiceError::notFound("Upload not found"));
        }

        // Parse received_chunks from PostgreSQL array format: {1,2,3}
        std::string chunksStr = upload->get("received_chunks");
        JsonValue receivedChunks = JsonValue::array();
        if (chunksStr.size() > 2) {  // Not just "{}"
            std::string inner = chunksStr.substr(1, chunksStr.size() - 2);
            size_t pos = 0;
            while (pos < inner.size()) {
                size_t comma = inner.find(',', pos);
                if (comma == std::string::npos) comma = inner.size();
                std::string numStr = inner.substr(pos, comma - pos);
                if (!numStr.empty()) {
                    auto parsed = StringUtil::toInt(numStr);
                    if (parsed) receivedChunks.push_back(*parsed);
                }
                pos = comma + 1;
            }
        }

        JsonValue result;
        result["upload_id"] = uploadId;
        result["filename"] = upload->get("filename");
        result["status"] = upload->get("status");
        result["total_size"] = upload->getInt64("total_size");
        result["chunk_size"] = upload->getInt("chunk_size");
        result["total_chunks"] = upload->getInt("total_chunks");
        result["received_chunks"] = std::move(receivedChunks);
        result["created_at"] = pgToIso(upload->get("created_at"));
        result["expires_at"] = pgToIso(upload->get("expires_at"));
        return SvcResult<JsonValue>::ok(std::move(result));
    });
}

SvcResult<JsonValue> FileService::completeChunkedUpload(int userId, const std::string& uploadId) {
    return guard(ErrorCode::Internal, nullptr, [&]() -> SvcResult<JsonValue> {
        using R = SvcResult<JsonValue>;
        // Atomically claim: SET status='assembling' WHERE status='active'
        auto rows = db_.query(
            "UPDATE chunked_uploads SET status = 'assembling' "
            "WHERE id = $1 AND owner_id = $2 AND status = 'active' AND expires_at > NOW() "
            "RETURNING filename, mime_type, folder_id, total_size, chunk_size, total_chunks, received_chunks",
            {uploadId, std::to_string(userId)});

        if (rows.empty()) {
            auto existing = db_.queryOne(
                "SELECT status, (expires_at <= NOW()) AS expired FROM chunked_uploads "
                "WHERE id = $1 AND owner_id = $2",
                {uploadId, std::to_string(userId)});
            if (existing && existing->get("status") == "active" && existing->getBool("expired")) {
                return R::err(ServiceError::badRequest("Upload has expired; start it again"));
            }
            if (existing) {
                return R::err(ServiceError::badRequest(
                    "Upload is not active (status: " + existing->get("status") + ")"));
            }
            return R::err(ServiceError::notFound("Upload not found"));
        }

        const auto& row = rows[0];
        std::string safeName = row.get("filename");
        std::string mimeType = row.isNull("mime_type") ? "" : row.get("mime_type");
        int totalChunks = row.getInt("total_chunks");
        int64_t totalSize = row.getInt64("total_size");
        int folderId = row.isNull("folder_id") ? 0 : row.getInt("folder_id");

        // Re-check edit permission: the folder's sharing may have changed since
        // init. The upload goes back to 'active' so it can finish if access returns.
        if (folderId > 0 && checkFolderPermission(userId, folderId) < PermissionLevel::Edit) {
            db_.execute("UPDATE chunked_uploads SET status = 'active' WHERE id = $1", {uploadId});
            return R::err(ServiceError::forbidden("Permission denied"));
        }

        // Re-check the quota: files added since init count, and this upload's own bytes are
        // counted once (it is left out of the unfinished total).
        if (!hasStorageFor(userId, totalSize, uploadId)) {
            db_.execute("UPDATE chunked_uploads SET status = 'active' WHERE id = $1", {uploadId});
            return R::err(ServiceError::badRequest("Storage quota exceeded"));
        }

        // Verify all chunks are present
        int receivedCount = countArrayElements(row.get("received_chunks"));
        if (receivedCount != totalChunks) {
            db_.execute("UPDATE chunked_uploads SET status = 'active' WHERE id = $1", {uploadId});
            return R::err(ServiceError::badRequest("Missing chunks: received " + std::to_string(receivedCount)
                                                   + " of " + std::to_string(totalChunks)));
        }

        // Assemble chunks and get final disk path + content hash. On failure the
        // upload goes back to 'active' so the client can retry.
        std::string diskPath;
        std::string contentHash;
        {
            const auto reactivate = [&] {
                db_.execute("UPDATE chunked_uploads SET status = 'active' WHERE id = $1", {uploadId});
            };
            std::optional<SvcResult<AssemblyResult>> assembled;
            try {
                assembled.emplace(assembleChunks(uploadId, totalChunks, userId, safeName));
            } catch (...) {
                reactivate();
                throw;
            }
            if (!*assembled) {
                reactivate();
                return R::err(assembled->error());
            }
            AssemblyResult a = assembled->takeValue();
            diskPath = std::move(a.diskPath);
            contentHash = std::move(a.contentHash);
        }

        // Insert file record and update quota
        auto inserted = insertCompletedFile(userId, folderId, safeName, diskPath,
                                            mimeType, totalSize, contentHash);
        if (!inserted) return inserted;
        JsonValue fileJson = inserted.takeValue();

        // Mark upload completed and clean up
        db_.execute("UPDATE chunked_uploads SET status = 'completed' WHERE id = $1", {uploadId});
        std::error_code ec;
        std::filesystem::remove_all(chunkDir(uploadId), ec);

        // Log activity
        if (activityController_) {
            activityController_->logActivity(userId, "file.upload", "file",
                                             fileJson["id"].get<int>(),
                                             JsonValue({{"filename", safeName}, {"chunked", true}}).dump());
        }

        return R::ok(std::move(fileJson));
    });
}

} // namespace forge
