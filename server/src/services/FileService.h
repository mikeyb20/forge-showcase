#pragma once

#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <cstdint>
#include <functional>
#include <stdexcept>
#include <optional>
#include <string>
#include <vector>

namespace forge {

class ActivityController;
class Database;
class NotificationService;
struct SpooledUpload;

enum class PermissionLevel { None = 0, View = 1, Edit = 2, Admin = 3 };

// Public operations return SvcResult<T>. Each method documents the error codes
// it returns; a database or filesystem exception that escapes a method body is
// also turned into a ServiceError (see guard() in FileService.cpp) with the
// status the HTTP API has always given that endpoint.
class FileService {
public:
    FileService(Database& db, const std::string& storagePath,
                ActivityController* activityController = nullptr);

    // Upper bound for a single upload (simple or chunked), from the
    // max_upload_bytes config key. Exceeding it returns PayloadTooLarge(kUploadTooLarge).
    static constexpr int64_t DEFAULT_MAX_UPLOAD_BYTES = 10737418240;  // 10 GiB
    static constexpr const char* kUploadTooLarge = "Upload exceeds max_upload_bytes";
    void setMaxUploadBytes(int64_t bytes) { maxUploadBytes_ = bytes; }
    int64_t maxUploadBytes() const { return maxUploadBytes_; }

    // Save an uploaded file to disk and database.
    // PayloadTooLarge (size cap), Forbidden (no edit permission on the folder),
    // BadRequest (quota), Internal (other failures).
    SvcResult<JsonValue> saveFile(int userId, const std::string& filename,
                                  const std::string& content, const std::string& mimeType,
                                  int folderId = 0);
    // Same, for a single-shot upload the HTTP parser already streamed to a temp file
    // (fix-list item 30). Takes the temp file: it is renamed into place (or copied in
    // 64 KB chunks across filesystems), or deleted when the content is already stored.
    SvcResult<JsonValue> saveUploadedFile(int userId, SpooledUpload& upload,
                                          const std::string& mimeType, int folderId = 0);

    // Get file metadata (ownership-checked or permission-checked). NotFound on any failure.
    SvcResult<JsonValue> getFileMeta(int fileId, int userId);

    // Get file metadata without reading content (for range requests, and as the
    // read-access check for media/image/visual-track lookups). NotFound when the
    // file is missing, the caller may not see it, or its data is gone from disk;
    // Internal ("File operation failed"; the cause is logged) when the lookup itself failed.
    struct FileMeta {
        std::string filepath;
        std::string filename;
        std::string mimeType;
        int64_t sizeBytes = 0;
    };
    SvcResult<FileMeta> getFileMetaForRange(int fileId, int userId);

    // Share links (public: anyone with the link downloads the file, no login).
    // createShareLink: NotFound (not the owner), BadRequest (over the caller's expiry limit,
    // too many live links, or audio/video not marked guest_shareable), Internal.
    // Limits (lane L4): admins up to kAdminShareMaxHours; everyone else up to
    // kMemberShareMaxHours with at most kMemberMaxLiveShareLinks live links at a time.
    // getFileByShareToken: NotFound("Share link not found or expired") on any failure, also
    // when the file is audio/video that is no longer marked guest_shareable.
    static constexpr int kAdminShareMaxHours = 720;   // 30 days
    static constexpr int kMemberShareMaxHours = 72;   // 3 days
    static constexpr int kMemberMaxLiveShareLinks = 10;
    SvcResult<JsonValue> createShareLink(int userId, const std::string& userRole, int fileId,
                                         int expiryHours);
    SvcResult<FileMeta> getFileByShareToken(const std::string& token);
    // Ends every share link of a file now. The owner or an admin; NotFound otherwise.
    // {"file_id", "revoked": n}
    SvcResult<JsonValue> revokeShareLinks(int userId, const std::string& userRole, int fileId);

    // Guest sharing of media (lane L4). Audio and video can be someone else's copyrighted
    // music or films, so a non-admin reaches another user's audio/video only when an admin
    // marked it guest_shareable (CC-licensed or the owner's own work).
    // Admins only: Forbidden otherwise; NotFound (no such file/folder).
    // setGuestShareable -> the file's JSON. setFolderGuestShareable marks every audio/video
    // file in the folder and its sub-folders -> {"folder_id", "guest_shareable", "updated": n}.
    SvcResult<JsonValue> setGuestShareable(const std::string& userRole, int fileId, bool shareable);
    SvcResult<JsonValue> setFolderGuestShareable(const std::string& userRole, int folderId,
                                                 bool shareable);
    // Audio or video, judged by MIME type or file extension (same rule as the SQL below).
    static bool isMediaFile(const std::string& mimeType, const std::string& filename);
    // SQL condition (with the files table aliased as `alias`) that is true for audio/video.
    static std::string mediaSql(const std::string& alias);
    // True when `userId` is not an admin and `fileId` is audio/video not marked
    // guest_shareable. Says nothing about ownership: callers check that first.
    bool mediaBlockedFor(int fileId, int userId);

    // Marks up to `limit` expired chunked uploads 'expired' and deletes their chunks; returns
    // how many. initChunkedUpload runs it first, so abandoned uploads never pile up on disk.
    int pruneExpiredUploads(int limit = 100);
    // Unfinished chunked uploads one user may have open at a time.
    static constexpr int kMaxOpenUploadsPerUser = 16;

    // Delete a file (ownership or admin permission). NotFound if missing or not allowed.
    SvcResult<void> deleteFile(int fileId, int userId);

    // Deleting a user removes their file rows (and chunked uploads) by ON DELETE CASCADE.
    // Collect what they have on disk before that DELETE and unlink it with
    // removeDerivedFiles() once it has committed (E4): per-file-id derived data
    // (visual-track caches, thumbnails), the original files, unfinished chunked-upload
    // directories and the avatar. An original goes only when no row is left pointing at
    // it: SHA-256 dedup may share it with another user's row.
    struct DerivedFiles {
        std::vector<int> fileIds;
        std::vector<std::string> thumbPaths;
        std::vector<std::string> filePaths;
        std::vector<std::string> chunkUploadIds;
        std::string avatarPath;  // disk path, "" when none
        int ownerId = 0;
    };
    DerivedFiles derivedFilesOwnedBy(int ownerId);
    void removeDerivedFiles(const DerivedFiles& derived);

    // Sort order of a file list (fix item 63). Date = newest first (the default), Name = A-Z
    // (case-insensitive), Size = largest first. Each has its own keyset cursor.
    enum class FileSort { Date, Name, Size };
    // "", "date", "name", "size" -> the sort; anything else -> nullopt (the caller answers 400).
    static std::optional<FileSort> parseFileSort(const std::string& s);

    // List files with cursor-based pagination
    // folderId: -1=all, 0=root (NULL folder_id), >0=specific folder
    // Date sort pages with cursorCreatedAt + cursorId; Name and Size with cursorValue + cursorId
    // (next_cursor always has created_at + id; a Name/Size page adds value).
    JsonValue listFiles(int userId, const std::string& cursorCreatedAt,
                        const std::string& cursorId, int limit, int folderId = -1,
                        FileSort sort = FileSort::Date, const std::string& cursorValue = "");

    // ─── Folder management ───────────────────────────────────
    // createFolder: Forbidden without edit permission on the parent, BadRequest
    // (name), Internal (database failure).
    SvcResult<JsonValue> createFolder(int userId, const std::string& name, int parentFolderId = 0);
    // getFolder: NotFound("Folder not found") on any failure.
    SvcResult<JsonValue> getFolder(int userId, int folderId, FileSort sort = FileSort::Date);
    // Folders carry item_count (direct subfolders + files) and size_bytes (all files below it).
    JsonValue listRootFolders(int userId);
    // updateFolder: NotFound (missing / no permission), Forbidden (a move without Admin on the
    // folder), BadRequest otherwise (incl. a new parent of another owner).
    SvcResult<JsonValue> updateFolder(int userId, int folderId, const std::string& name, int parentFolderId);
    // deleteFolder: NotFound("Folder not found") on any failure.
    SvcResult<void> deleteFolder(int userId, int folderId);
    // moveFile: NotFound (file or target folder), BadRequest otherwise.
    SvcResult<JsonValue> moveFile(int userId, int fileId, int folderId);

    // ─── Folder sharing & permissions ────────────────────────
    PermissionLevel checkFolderPermission(int userId, int folderId);
    // shareFolder/updateFolderPermission: Forbidden (caller not admin),
    // NotFound (target user), BadRequest (self-share, permission level).
    // A database failure is Internal for shareFolder.
    SvcResult<JsonValue> shareFolder(int userId, int folderId, int targetUserId, const std::string& permission);
    SvcResult<JsonValue> updateFolderPermission(int userId, int folderId, int targetUserId, const std::string& permission);
    // removeFolderShare/getFolderShares: Forbidden (insufficient permission), NotFound otherwise.
    SvcResult<void> removeFolderShare(int userId, int folderId, int targetUserId);
    SvcResult<JsonValue> getFolderShares(int userId, int folderId);

    // ─── File versioning ─────────────────────────────────────
    // getVersionHistory: NotFound("File not found") on any failure.
    SvcResult<JsonValue> getVersionHistory(int fileId, int userId);
    // restoreVersion: NotFound (missing / no edit access), Internal otherwise.
    SvcResult<JsonValue> restoreVersion(int fileId, int userId);

    // ─── Chunked upload ─────────────────────────────────────
    // init: PayloadTooLarge (size cap), BadRequest (size/quota checks),
    // Forbidden("Permission denied") without edit on folderId, Internal.
    SvcResult<JsonValue> initChunkedUpload(int userId, const std::string& filename,
                                           const std::string& mimeType, int64_t totalSize,
                                           int folderId = 0);
    // receiveChunk/complete: NotFound (upload missing or started by another user),
    // BadRequest (state/index/size/missing chunks), Internal (I/O and other
    // failures). complete also: Forbidden("Permission denied") if edit on the
    // target folder was lost since init (the upload stays active).
    SvcResult<JsonValue> receiveChunk(int userId, const std::string& uploadId,
                                      int chunkIndex, const std::string& chunkData);
    // getUploadStatus: NotFound("Upload not found") on any failure.
    SvcResult<JsonValue> getUploadStatus(int userId, const std::string& uploadId);
    SvcResult<JsonValue> completeChunkedUpload(int userId, const std::string& uploadId);

    // Called with each deleted file's id before its derived files (visual-track
    // cache, thumbnail) are unlinked, so a background writer can stand down.
    using FileDeletedHook = std::function<void(int fileId)>;
    void setFileDeletedHook(FileDeletedHook hook) { fileDeletedHook_ = std::move(hook); }

    // Post-upload callback (e.g., for media metadata extraction)
    using PostUploadCallback = std::function<void(int fileId, int userId,
        const std::string& filePath, const std::string& mimeType)>;
    void setPostUploadCallback(PostUploadCallback cb);

    // Notification service for folder share events
    void setNotificationService(NotificationService* ns);

    // A file or folder name as stored (E10): UTF-8 kept; separators, control and bidi
    // override characters dropped; a bare "."/".." or empty name becomes "unnamed"; at most
    // kMaxFilenameBytes, cut on a character boundary keeping a short extension. Callers
    // refuse invalid UTF-8 with 400 first (kBadNameUtf8).
    static constexpr size_t kMaxFilenameBytes = 200;
    static constexpr const char* kBadNameUtf8 = "File name must be valid UTF-8";
    static std::string sanitizeFilename(const std::string& name);

private:
    Database& db_;
    std::string storagePath_;
    int64_t maxUploadBytes_ = DEFAULT_MAX_UPLOAD_BYTES;
    PostUploadCallback postUploadCallback_;
    FileDeletedHook fileDeletedHook_;
    ActivityController* activityController_ = nullptr;
    NotificationService* notificationService_ = nullptr;

    // True if the user owns the file, has minPerm on its folder, or (View only)
    // can see it as a chat attachment.
    bool canAccessFile(const class Row& row, int userId, PermissionLevel minPerm);

    // True if `fileId` is the attachment of any non-deleted message in a channel
    // that `userId` belongs to. Grants View-level read access to chat recipients.
    bool isVisibleChannelAttachment(int fileId, int userId);

    // Delete a file from disk if no other DB records reference the same filepath.
    void removeFileFromDiskIfUnreferenced(const std::string& filepath);
    // Unlink the cached visual track (<storage>/visual/<id>.v1.bin) of a deleted file.
    void removeVisualTrackCache(int fileId);

    JsonValue rowToJson(const class Row& row);
    JsonValue folderRowToJson(const Row& row);
    // Adds item_count and size_bytes to each folder in `folders` (one query for the lot).
    void attachFolderStats(JsonValue& folders);
    JsonValue getBreadcrumbs(int folderId);

    static std::string buildDatePath();

    // False if adding requiredBytes would exceed the user's storage quota. Unfinished chunked
    // uploads count as used (their bytes are promised), except `exceptUploadId`, the one
    // being finished. An admin's quota never counts below the admin floor (util/Quota.h).
    bool hasStorageFor(int userId, int64_t requiredBytes, const std::string& exceptUploadId = "");

    // Versioning helper: find existing head version and return its id (0 if none)
    int findHeadVersionId(int userId, const std::string& filename, int folderId);

    // Append " AND folder_id = $N" (folderId > 0) or " AND folder_id IS NULL" (folderId == 0)
    static void appendFolderFilter(std::string& sql, std::vector<std::string>& params, int folderId);

    // Chunked upload helpers
    std::string chunkDir(const std::string& uploadId) const;
    std::string chunkPath(const std::string& uploadId, int index) const;

    struct AssemblyResult {
        std::string diskPath;
        std::string contentHash;
    };
    SvcResult<AssemblyResult> assembleChunks(const std::string& uploadId, int totalChunks,
                                             int userId, const std::string& safeName);

    static int countArrayElements(const std::string& pgArray);
    // Shared tail of saveFile/saveUploadedFile: size, permission and quota checks, dedup
    // by hash, then `place(diskPath)` puts the bytes on disk (skipped when deduped), then
    // the row, quota and activity.
    SvcResult<JsonValue> storeFile(int userId, const std::string& filename, int64_t sizeBytes,
                                   const std::string& contentHash, const std::string& mimeType,
                                   int folderId,
                                   const std::function<bool(const std::string&)>& place);
    SvcResult<JsonValue> insertCompletedFile(int userId, int folderId,
                                             const std::string& safeName, const std::string& diskPath,
                                             const std::string& mimeType, int64_t totalSize,
                                             const std::string& contentHash);
};

// Bridge for services that still report errors by throwing (MediaService,
// ImageService): throws std::runtime_error carrying the ServiceError message
// unless `userId` may read `fileId`. Remove once those services return SvcResult.
inline void requireReadAccess(FileService& files, int fileId, int userId) {
    auto meta = files.getFileMetaForRange(fileId, userId);
    if (meta.isErr()) throw std::runtime_error(meta.error().message);
}

} // namespace forge
