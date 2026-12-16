# File Management Reference

## Storage Layout

```
storage/
├── {user_id}/
│   ├── {year}/
│   │   └── {month}/
│   │       ├── abc123def456.bin     # Content-addressed by SHA-256 prefix
│   │       ├── 789012fed345.bin
│   │       └── ...
│   └── avatars/
│       └── avatar.jpg               # User avatar (latest)
├── temp/
│   └── upload_{uploadId}/           # Chunked upload staging
│       ├── chunk_000
│       ├── chunk_001
│       └── ...
└── thumbnails/
    └── {file_id}_thumb.jpg          # Generated thumbnails
```

- Files stored by content hash (first 12 chars of SHA-256) + collision counter.
- Metadata (original filename, MIME type, owner, etc.) in PostgreSQL.
- Deduplication: same content hash → same disk file, multiple DB records point to it.
- Temp directory for chunked upload assembly. Cleaned up after completion or timeout.

## Simple Upload Pipeline

```
Client                                Server
  │                                     │
  │  POST /api/files/upload             │
  │  Content-Type: multipart/form-data  │
  │  [file data + folderId field]       │
  │────────────────────────────────────→│
  │                                     │── Parse multipart boundary
  │                                     │── For each part:
  │                                     │   ├── If file part:
  │                                     │   │   ├── Open temp file on disk
  │                                     │   │   ├── Init SHA-256 context
  │                                     │   │   ├── Stream body → disk (64KB chunks)
  │                                     │   │   ├── Update SHA-256 incrementally
  │                                     │   │   └── Close temp file
  │                                     │   └── If form field: store value
  │                                     │── Finalize SHA-256 hash
  │                                     │── Check dedup: same hash exists?
  │                                     │   ├── Yes: delete temp, reuse existing path
  │                                     │   └── No: move temp to final storage path
  │                                     │── Insert file record in DB
  │                                     │── Log activity
  │                                     │
  │  201 {file metadata}                │
  │←────────────────────────────────────│
```

### Controller

```cpp
void FileController::upload(RequestContext& ctx) {
    if (ctx.request.parts.empty()) {
        ctx.respond(HttpResponse::badRequest("No file provided"));
        return;
    }

    auto& filePart = ctx.request.parts[0]; // First file part
    int folderId = 0;
    for (auto& part : ctx.request.parts) {
        if (part.name == "folderId" && !part.data.empty()) {
            folderId = std::stoi(part.data);
        }
    }

    // Check folder permissions if uploading to a folder
    if (folderId > 0) {
        auto perm = fileService_.checkFolderPermission(ctx.userId, folderId);
        if (!perm || *perm < PermissionLevel::Edit) {
            ctx.respond(HttpResponse::forbidden("No upload permission for this folder"));
            return;
        }
    }

    auto result = fileService_.storeUploadedFile(
        ctx.userId,
        filePart.filename,
        filePart.contentType,
        filePart.tempFilePath, // Parser already streamed to temp file
        folderId
    );

    if (!result) {
        ctx.respond(HttpResponse::serverError(result.error()));
        return;
    }

    ctx.respond(HttpResponse::created(result.value().toJson()));
}
```

### Service

```cpp
Result<FileRecord> FileService::storeUploadedFile(
    int userId, const std::string& filename,
    const std::string& mimeType, const std::string& tempPath,
    int folderId
) {
    // Sanitize filename
    auto safeName = sanitizeFilename(filename);
    if (safeName.empty()) return Result<FileRecord>::err("Invalid filename");

    // Compute SHA-256
    auto hash = computeFileSha256(tempPath);

    // Get file size
    auto fileSize = FileUtil::fileSize(tempPath);
    if (fileSize > config_.maxUploadSize) {
        std::filesystem::remove(tempPath);
        return Result<FileRecord>::err("File too large");
    }

    // Deduplication check
    auto existingPath = findByHash(hash);
    std::string storagePath;

    if (existingPath) {
        // Same content already stored, reuse it
        std::filesystem::remove(tempPath);
        storagePath = *existingPath;
    } else {
        // Move to permanent storage
        storagePath = buildStoragePath(userId, hash);
        std::filesystem::create_directories(std::filesystem::path(storagePath).parent_path());
        std::filesystem::rename(tempPath, storagePath);
    }

    // Check for versioning (same filename in same folder by same user)
    auto existingFile = db_.queryOne(
        "SELECT id FROM files WHERE owner_id = $1 AND filename = $2 AND folder_id = $3 "
        "AND parent_version_id IS NULL ORDER BY created_at DESC LIMIT 1",
        {std::to_string(userId), safeName, std::to_string(folderId)}
    );

    int parentVersionId = 0;
    int version = 1;
    if (existingFile) {
        parentVersionId = existingFile->getInt("id");
        auto versionRow = db_.queryScalar<int>(
            "SELECT COALESCE(MAX(version), 0) + 1 FROM files "
            "WHERE owner_id = $1 AND filename = $2",
            {std::to_string(userId), safeName}
        );
        version = versionRow.value_or(1);
    }

    // Insert file record
    auto row = db_.queryOne(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes, "
        "content_hash, version, parent_version_id, folder_id) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *",
        {std::to_string(userId), safeName, storagePath, mimeType,
         std::to_string(fileSize), hash, std::to_string(version),
         parentVersionId > 0 ? std::to_string(parentVersionId) : "",
         folderId > 0 ? std::to_string(folderId) : ""}
    );

    if (!row) return Result<FileRecord>::err("Failed to create file record");

    // Log activity
    logActivity(userId, "file_upload", "file", row->getInt("id"), {{"filename", safeName}});

    return Result<FileRecord>::ok(FileRecord::fromRow(*row));
}
```

## Chunked Upload Pipeline

### Init (Client → Server)

```
POST /api/files/upload/init
{
  "filename": "large-video.mp4",
  "fileSize": 4294967296,
  "mimeType": "video/mp4",
  "chunkSize": 5242880,
  "folderId": 12
}

Response:
{
  "uploadId": "upload_abc123",
  "chunkSize": 5242880,
  "totalChunks": 819
}
```

### Upload Chunk (Client → Server)

```
POST /api/files/upload/chunk
Content-Type: multipart/form-data

Fields:
  uploadId: "upload_abc123"
  chunkIndex: 0
  [chunk file data]
```

Server stores chunk to `storage/temp/upload_abc123/chunk_000`.

### Complete (Client → Server)

```
POST /api/files/upload/complete
{
  "uploadId": "upload_abc123"
}
```

Server:
1. Verify all chunks received.
2. Concatenate chunks in order → final file.
3. Compute SHA-256 of final file.
4. Move to permanent storage.
5. Clean up temp directory.
6. Insert DB record.

### Chunked Upload Service

```cpp
Result<UploadInit> FileService::initChunkedUpload(
    int userId, const std::string& filename, int64_t fileSize,
    const std::string& mimeType, int folderId
) {
    if (fileSize > config_.maxUploadSize) {
        return Result<UploadInit>::err("File exceeds maximum size");
    }

    std::string uploadId = "upload_" + generateRandomHex(16);
    int64_t chunkSize = config_.chunkSize; // 5MB default
    int totalChunks = static_cast<int>((fileSize + chunkSize - 1) / chunkSize);

    // Create temp directory
    std::string tempDir = config_.storageRoot + "/temp/" + uploadId;
    std::filesystem::create_directories(tempDir);

    // Store upload metadata in DB or in-memory map
    db_.execute(
        "INSERT INTO chunked_uploads (upload_id, user_id, filename, file_size, mime_type, "
        "chunk_size, total_chunks, folder_id, created_at) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())",
        {uploadId, std::to_string(userId), filename, std::to_string(fileSize),
         mimeType, std::to_string(chunkSize), std::to_string(totalChunks),
         std::to_string(folderId)}
    );

    return Result<UploadInit>::ok({uploadId, chunkSize, totalChunks});
}

Result<void> FileService::uploadChunk(
    const std::string& uploadId, int chunkIndex, const std::string& tempChunkPath
) {
    // Validate upload exists
    auto upload = db_.queryOne(
        "SELECT total_chunks FROM chunked_uploads WHERE upload_id = $1", {uploadId}
    );
    if (!upload) return Result<void>::err("Unknown upload ID");

    int totalChunks = upload->getInt("total_chunks");
    if (chunkIndex < 0 || chunkIndex >= totalChunks) {
        return Result<void>::err("Invalid chunk index");
    }

    // Move chunk to staging directory
    std::string chunkPath = config_.storageRoot + "/temp/" + uploadId
                          + "/chunk_" + padNumber(chunkIndex, 6);
    std::filesystem::rename(tempChunkPath, chunkPath);

    return Result<void>::ok();
}

Result<FileRecord> FileService::completeChunkedUpload(int userId, const std::string& uploadId) {
    auto upload = db_.queryOne(
        "SELECT * FROM chunked_uploads WHERE upload_id = $1 AND user_id = $2",
        {uploadId, std::to_string(userId)}
    );
    if (!upload) return Result<FileRecord>::err("Unknown upload");

    int totalChunks = upload->getInt("total_chunks");
    std::string tempDir = config_.storageRoot + "/temp/" + uploadId;

    // Verify all chunks present
    for (int i = 0; i < totalChunks; ++i) {
        std::string chunkPath = tempDir + "/chunk_" + padNumber(i, 6);
        if (!std::filesystem::exists(chunkPath)) {
            return Result<FileRecord>::err("Missing chunk " + std::to_string(i));
        }
    }

    // Concatenate chunks into final file with SHA-256
    std::string finalTempPath = tempDir + "/final";
    {
        std::ofstream out(finalTempPath, std::ios::binary);
        unsigned char hashState[crypto_hash_sha256_BYTES];
        crypto_hash_sha256_state sha256State;
        crypto_hash_sha256_init(&sha256State);

        char buffer[65536]; // 64KB read buffer
        for (int i = 0; i < totalChunks; ++i) {
            std::string chunkPath = tempDir + "/chunk_" + padNumber(i, 6);
            std::ifstream in(chunkPath, std::ios::binary);
            while (in.read(buffer, sizeof(buffer)) || in.gcount() > 0) {
                size_t bytesRead = static_cast<size_t>(in.gcount());
                out.write(buffer, bytesRead);
                crypto_hash_sha256_update(&sha256State,
                    reinterpret_cast<unsigned char*>(buffer), bytesRead);
            }
        }

        crypto_hash_sha256_final(&sha256State, hashState);
        // Convert hash to hex string...
    }

    // From here, same as simple upload: dedup check, move, insert record
    auto result = storeUploadedFile(
        userId, upload->get("filename"), upload->get("mime_type"),
        finalTempPath, upload->getInt("folder_id")
    );

    // Cleanup temp directory
    std::filesystem::remove_all(tempDir);
    db_.execute("DELETE FROM chunked_uploads WHERE upload_id = $1", {uploadId});

    return result;
}
```

## Resumable Upload

### Status Endpoint

```
GET /api/files/upload/{uploadId}/status

Response:
{
  "uploadId": "upload_abc123",
  "totalChunks": 819,
  "receivedChunks": [0, 1, 2, 3, 5, 6],  // Note: chunk 4 missing
  "nextChunk": 4
}
```

```cpp
Result<UploadStatus> FileService::getUploadStatus(const std::string& uploadId) {
    auto upload = db_.queryOne(
        "SELECT * FROM chunked_uploads WHERE upload_id = $1", {uploadId}
    );
    if (!upload) return Result<UploadStatus>::err("Unknown upload");

    int totalChunks = upload->getInt("total_chunks");
    std::string tempDir = config_.storageRoot + "/temp/" + uploadId;

    std::vector<int> receivedChunks;
    int nextChunk = 0;
    bool foundGap = false;

    for (int i = 0; i < totalChunks; ++i) {
        std::string chunkPath = tempDir + "/chunk_" + padNumber(i, 6);
        if (std::filesystem::exists(chunkPath)) {
            receivedChunks.push_back(i);
        } else if (!foundGap) {
            nextChunk = i;
            foundGap = true;
        }
    }

    if (!foundGap) nextChunk = totalChunks; // All received

    return Result<UploadStatus>::ok({uploadId, totalChunks, receivedChunks, nextChunk});
}
```

## Streaming-to-Disk Pattern

**CRITICAL: Fixed 64KB buffer. Never allocate proportional to file size.**

```cpp
std::string computeFileSha256(const std::string& filePath) {
    crypto_hash_sha256_state state;
    crypto_hash_sha256_init(&state);

    int fd = ::open(filePath.c_str(), O_RDONLY);
    if (fd < 0) throw std::runtime_error("Cannot open file for hashing");

    char buffer[65536]; // Fixed 64KB buffer
    ssize_t bytesRead;
    while ((bytesRead = ::read(fd, buffer, sizeof(buffer))) > 0) {
        crypto_hash_sha256_update(&state,
            reinterpret_cast<unsigned char*>(buffer), bytesRead);
    }
    ::close(fd);

    unsigned char hash[crypto_hash_sha256_BYTES];
    crypto_hash_sha256_final(&state, hash);

    return hexEncode(hash, sizeof(hash));
}
```

## Download

### Standard Download

```cpp
void FileController::download(RequestContext& ctx) {
    int fileId = std::stoi(ctx.pathParams.at("id"));

    // Check access (owner or folder permission)
    auto file = fileService_.getFileForUser(ctx.userId, fileId);
    if (!file) {
        ctx.respond(HttpResponse::notFound("File not found"));
        return;
    }

    auto& f = file.value();

    // Check for range request
    auto rangeHeader = ctx.request.getHeader("range");
    if (!rangeHeader.empty()) {
        auto range = parseRangeHeader(rangeHeader, f.sizeBytes);
        if (!range) {
            HttpResponse res;
            res.statusCode = 416;
            res.statusText = "Range Not Satisfiable";
            res.headers["Content-Range"] = "bytes */" + std::to_string(f.sizeBytes);
            ctx.respond(std::move(res));
            return;
        }

        auto response = HttpResponse::partialContent(
            f.filepath, f.mimeType, range->start, range->end, f.sizeBytes);
        response.headers["Content-Disposition"] =
            "inline; filename=\"" + f.filename + "\"";
        ctx.respond(std::move(response));
    } else {
        auto response = HttpResponse::file(f.filepath, f.mimeType, f.sizeBytes);
        response.headers["Content-Disposition"] =
            "attachment; filename=\"" + f.filename + "\"";
        ctx.respond(std::move(response));
    }
}
```

### Shareable Links

```cpp
// Generate shareable link with expiring token
Result<std::string> FileService::createShareLink(int userId, int fileId, int expiryHours) {
    // Verify ownership
    auto file = db_.queryOne(
        "SELECT id FROM files WHERE id = $1 AND owner_id = $2",
        {std::to_string(fileId), std::to_string(userId)}
    );
    if (!file) return Result<std::string>::err("File not found");

    std::string token = generateRandomHex(32);
    auto expiresAt = std::chrono::system_clock::now() + std::chrono::hours(expiryHours);

    db_.execute(
        "INSERT INTO share_links (file_id, token, expires_at) VALUES ($1, $2, $3)",
        {std::to_string(fileId), token, timestampToString(expiresAt)}
    );

    return Result<std::string>::ok("/api/files/shared/" + token);
}
```

## File Versioning

### Version Chain

Each file has a `parent_version_id` pointing to the previous version:

```
File: report.pdf
  version 1 (id=10, parent_version_id=NULL)  ← original
  version 2 (id=15, parent_version_id=10)    ← updated
  version 3 (id=22, parent_version_id=15)    ← current
```

### Version History Query

```sql
-- Get all versions of a file (recursive CTE)
WITH RECURSIVE version_chain AS (
    -- Start from the latest version
    SELECT id, filename, version, size_bytes, content_hash,
           parent_version_id, created_at, owner_id
    FROM files WHERE id = $1

    UNION ALL

    -- Walk back through parent versions
    SELECT f.id, f.filename, f.version, f.size_bytes, f.content_hash,
           f.parent_version_id, f.created_at, f.owner_id
    FROM files f
    INNER JOIN version_chain vc ON f.id = vc.parent_version_id
)
SELECT * FROM version_chain ORDER BY version DESC;
```

### Restore Previous Version

```cpp
Result<FileRecord> FileService::restoreVersion(int userId, int fileId) {
    auto file = db_.queryOne("SELECT * FROM files WHERE id = $1", {std::to_string(fileId)});
    if (!file) return Result<FileRecord>::err("Version not found");

    // Create a new version with the old file's content
    auto latestVersion = db_.queryScalar<int>(
        "SELECT MAX(version) FROM files WHERE filename = $1 AND owner_id = $2",
        {file->get("filename"), std::to_string(userId)}
    );

    auto row = db_.queryOne(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes, "
        "content_hash, version, parent_version_id, folder_id) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *",
        {std::to_string(userId), file->get("filename"), file->get("filepath"),
         file->get("mime_type"), file->get("size_bytes"), file->get("content_hash"),
         std::to_string(latestVersion.value_or(0) + 1),
         std::to_string(fileId), file->get("folder_id")}
    );

    return Result<FileRecord>::ok(FileRecord::fromRow(*row));
}
```

## Folder Permissions

### Permission Levels

```cpp
enum class PermissionLevel {
    View = 1,   // Browse and download
    Edit = 2,   // Upload, rename, move
    Admin = 3   // Manage members, delete, manage sub-folders
};
```

### Permission Check (Walking Up Folder Tree)

```cpp
std::optional<PermissionLevel> FileService::checkFolderPermission(int userId, int folderId) {
    // Check if user is folder owner
    auto folder = db_.queryOne(
        "SELECT owner_id FROM folders WHERE id = $1", {std::to_string(folderId)}
    );
    if (!folder) return std::nullopt;
    if (folder->getInt("owner_id") == userId) return PermissionLevel::Admin;

    // Check explicit permission on this folder
    auto perm = db_.queryOne(
        "SELECT permission_level FROM folder_permissions WHERE folder_id = $1 AND user_id = $2",
        {std::to_string(folderId), std::to_string(userId)}
    );
    if (perm) return static_cast<PermissionLevel>(perm->getInt("permission_level"));

    // Walk up to parent folder
    auto parentId = folder->getOptionalInt("parent_folder_id");
    if (parentId) {
        return checkFolderPermission(userId, *parentId); // Recursive
    }

    return std::nullopt; // No permission
}
```

## Path Security

```cpp
std::string sanitizeFilename(const std::string& filename) {
    std::string safe;
    for (char c : filename) {
        // Allow alphanumeric, dots, hyphens, underscores, spaces
        if (std::isalnum(c) || c == '.' || c == '-' || c == '_' || c == ' ') {
            safe += c;
        }
    }

    // Remove leading dots (hidden files)
    while (!safe.empty() && safe[0] == '.') safe = safe.substr(1);

    // Limit length
    if (safe.size() > 255) safe = safe.substr(0, 255);

    // Ensure not empty
    if (safe.empty()) safe = "unnamed";

    return safe;
}

bool isPathSafe(const std::string& path, const std::string& storageRoot) {
    // 1. Reject null bytes
    if (path.find('\0') != std::string::npos) return false;

    // 2. Reject path traversal
    if (path.find("..") != std::string::npos) return false;

    // 3. Resolve real path and check it's under storage root
    char resolved[PATH_MAX];
    if (!realpath(path.c_str(), resolved)) return false;

    char rootResolved[PATH_MAX];
    if (!realpath(storageRoot.c_str(), rootResolved)) return false;

    return std::string(resolved).find(std::string(rootResolved)) == 0;
}
```

## Common Pitfalls

| Issue | Cause | Fix |
|---|---|---|
| Upload fails at ~1GB | Buffering entire file in memory | Stream to disk with 64KB buffer |
| SHA-256 hash wrong after chunked reassembly | Computing hash per-chunk instead of on final file | Hash the final concatenated file, not individual chunks |
| File download hangs | Content-Length doesn't match file size | Use `stat()` for size, not a calculated value |
| Dedup creates data loss | Multiple files point to same disk file; deleting one removes the disk file | Reference count disk files; only delete when refcount = 0 |
| Path traversal vulnerability | Filename like `../../etc/passwd` | Sanitize filename, resolve realpath, verify under storage root |
| Resumable upload stuck | Chunk index off-by-one between client and server | Use 0-indexed chunks consistently |
| Version restore creates orphan | Not linking new version to the chain | Set `parent_version_id` correctly |
| Permission bypass via direct file ID | Checking folder permission but not file ownership | Always verify: user owns file OR has folder permission |
