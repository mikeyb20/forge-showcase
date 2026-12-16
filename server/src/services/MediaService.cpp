#include "MediaService.h"
#include "../api/ActivityController.h"
#include "../core/Middleware.h"
#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/ByteOrder.h"
#include "../util/FileUtil.h"
#include "../util/ImageHelper.h"
#include "../util/ImageUtil.h"
#include "../util/Logger.h"
#include "../util/Mp3Duration.h"
#include "../util/StringUtil.h"

#include <algorithm>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <set>
#include <vector>

namespace forge {

// ─── Helpers ──────────────────────────────────────────────────

namespace {

// Read syncsafe integer (4 bytes, 7 bits per byte)
uint32_t readSyncsafe(const uint8_t* data) {
    return (static_cast<uint32_t>(data[0] & 0x7F) << 21) |
           (static_cast<uint32_t>(data[1] & 0x7F) << 14) |
           (static_cast<uint32_t>(data[2] & 0x7F) << 7) |
           static_cast<uint32_t>(data[3] & 0x7F);
}

static constexpr size_t MAX_TAG_READ = 1024 * 1024; // 1MB cap for ID3 read

JsonValue parseOptionalFloat(const std::optional<std::string>& opt) {
    if (opt && !opt->empty()) {
        try { return std::stof(*opt); } catch (...) { return nullptr; }
    }
    return nullptr;
}

JsonValue parseOptionalInt(const std::optional<std::string>& opt) {
    if (opt && !opt->empty()) {
        try { return std::stoi(*opt); } catch (...) { return nullptr; }
    }
    return nullptr;
}

} // anonymous namespace

// ─── Constructor ──────────────────────────────────────────────

MediaService::MediaService(Database& db, FileService& fileService, const std::string& storagePath,
                           ActivityController* activityController)
    : db_(db), fileService_(fileService), storagePath_(storagePath),
      activityController_(activityController) {}

// ─── Stream support ───────────────────────────────────────────

FileService::FileMeta MediaService::getStreamableFile(int userId, int fileId) {
    auto meta = fileService_.getFileMetaForRange(fileId, userId);
    if (meta.isErr()) throw std::runtime_error(meta.error().message);
    return meta.takeValue();
}

// ─── Extract + store (post-upload callback) ───────────────────

void MediaService::extractAndStore(int fileId, int userId,
                                   const std::string& filePath, const std::string& mimeType) {
    try {
        if (mimeType.rfind("audio/", 0) == 0) {
            auto meta = extractId3(filePath);
            meta.codec = mimeType;

            // Estimate duration from MPEG frame if not found via TLEN
            if (meta.durationSeconds <= 0.0f && mp3::isMp3MimeType(mimeType)) {
                auto fileSize = static_cast<int64_t>(std::filesystem::file_size(filePath));
                estimateMp3Duration(filePath, meta.id3TagSize, fileSize, meta);
            }

            storeMetadata(fileId, userId, meta);
        }
        // image/* thumbnailing is handled by ImageService (post-upload callback dispatch).
    } catch (const std::exception& e) {
        Logger::warn("media", "Metadata extraction failed",
                     {{"file_id", fileId}, {"error", std::string(e.what())}});
    }
}

// ─── ID3v2 parser ─────────────────────────────────────────────

MediaMetadata MediaService::extractId3(const std::string& filePath) {
    MediaMetadata meta;

    std::ifstream file(filePath, std::ios::binary);
    if (!file) return meta;

    // Read header (10 bytes)
    uint8_t header[10];
    file.read(reinterpret_cast<char*>(header), 10);
    if (file.gcount() != 10) return meta;

    // Check magic "ID3"
    if (header[0] != 'I' || header[1] != 'D' || header[2] != '3') return meta;

    uint8_t majorVersion = header[3];
    uint8_t flags = header[5];
    uint32_t tagSize = readSyncsafe(header + 6);

    // Where the audio starts: the full tag (10-byte header + body, + 10-byte
    // footer in v2.4), even when we only parse the first MAX_TAG_READ bytes.
    // A large embedded cover must not shift the frame scan into the picture.
    meta.id3TagSize = static_cast<size_t>(tagSize) + 10 +
                      ((majorVersion == 4 && (flags & 0x10)) ? 10 : 0);

    if (majorVersion != 3 && majorVersion != 4) return meta;
    if (tagSize > MAX_TAG_READ) tagSize = static_cast<uint32_t>(MAX_TAG_READ);

    // Skip extended header if present
    size_t offset = 0;
    if (flags & 0x40) {
        uint8_t extHdr[4];
        file.read(reinterpret_cast<char*>(extHdr), 4);
        if (file.gcount() != 4) return meta;
        uint32_t extSize = (majorVersion == 4) ? readSyncsafe(extHdr) : readBE32(extHdr);
        if (majorVersion == 3 && extSize > 0) {
            // v2.3: extended header size excludes its own 4 bytes
            file.seekg(static_cast<std::streamoff>(extSize), std::ios::cur);
            offset = 4 + extSize;
        } else if (majorVersion == 4 && extSize > 4) {
            // v2.4: extended header size includes its own 4 bytes
            file.seekg(static_cast<std::streamoff>(extSize - 4), std::ios::cur);
            offset = extSize;
        } else {
            offset = 4;
        }
    }

    // Read all tag data at once
    if (tagSize <= offset) return meta;
    size_t remaining = tagSize - offset;
    std::vector<uint8_t> tagData(remaining);
    file.read(reinterpret_cast<char*>(tagData.data()), static_cast<std::streamsize>(remaining));
    size_t bytesRead = static_cast<size_t>(file.gcount());
    if (bytesRead < 10) return meta; // Need at least one frame header

    // Parse frames
    size_t pos = 0;
    while (pos + 10 <= bytesRead) {
        // Frame ID: 4 ASCII chars
        if (tagData[pos] == 0) break; // Padding

        std::string frameId(reinterpret_cast<char*>(tagData.data() + pos), 4);
        pos += 4;

        // Frame size
        uint32_t frameSize;
        if (majorVersion == 4) {
            frameSize = readSyncsafe(tagData.data() + pos);
        } else {
            frameSize = readBE32(tagData.data() + pos);
        }
        pos += 4;

        // Frame flags (skip)
        pos += 2;

        if (frameSize == 0 || pos + frameSize > bytesRead) break;

        const uint8_t* frameData = tagData.data() + pos;

        // Text frames
        if (frameId[0] == 'T' && frameId != "TXXX" && frameSize > 1) {
            uint8_t encoding = frameData[0];
            std::string text = parseTextFrame(frameData + 1, frameSize - 1, encoding);

            if (frameId == "TIT2") meta.title = text;
            else if (frameId == "TPE1") meta.artist = text;
            else if (frameId == "TALB") meta.album = text;
            else if (frameId == "TCON") meta.genre = text;
            else if (frameId == "TYER" || frameId == "TDRC") {
                try { meta.year = std::stoi(text); } catch (...) {}
            } else if (frameId == "TLEN") {
                try {
                    float ms = std::stof(text);
                    if (ms > 0) meta.durationSeconds = ms / 1000.0f;
                } catch (...) {}
            }
        } else if (frameId == "APIC" && frameSize > 4) {
            parseApicFrame(frameData, frameSize, meta);
        }

        pos += frameSize;
    }

    return meta;
}

// ─── Text frame parsing ──────────────────────────────────────

std::string MediaService::parseTextFrame(const uint8_t* data, size_t size, uint8_t encoding) {
    if (size == 0) return "";

    if (encoding == 0 || encoding == 3) {
        // Latin-1 or UTF-8 — extract directly
        // Strip trailing null bytes
        size_t len = size;
        while (len > 0 && data[len - 1] == 0) --len;
        return std::string(reinterpret_cast<const char*>(data), len);
    }

    // UTF-16 (encoding 1 or 2) — graceful skip
    return "";
}

// ─── APIC frame parsing ─────────────────────────────────────

void MediaService::parseApicFrame(const uint8_t* data, size_t size, MediaMetadata& meta) {
    if (size < 4) return;

    size_t pos = 0;
    uint8_t encoding = data[pos++];

    // MIME type (null-terminated ASCII)
    size_t mimeStart = pos;
    while (pos < size && data[pos] != 0) ++pos;
    if (pos >= size) return;
    std::string mimeType(reinterpret_cast<const char*>(data + mimeStart), pos - mimeStart);
    ++pos; // skip null

    if (pos >= size) return;
    ++pos; // skip picture type byte

    // Description (null-terminated, encoding-aware)
    if (encoding == 0 || encoding == 3) {
        while (pos < size && data[pos] != 0) ++pos;
        if (pos < size) ++pos; // skip null
    } else {
        // UTF-16: look for double null
        while (pos + 1 < size && !(data[pos] == 0 && data[pos + 1] == 0)) pos += 2;
        if (pos + 1 < size) pos += 2; // skip double null
    }

    if (pos >= size) return;

    // Remaining is image data
    meta.hasCoverArt = true;
    meta.coverArtMimeType = mimeType;
    meta.coverArtData.assign(data + pos, data + size);
}

// ─── MP3 duration estimation ─────────────────────────────────

void MediaService::estimateMp3Duration(const std::string& filePath, size_t tagSize,
                                        int64_t fileSize, MediaMetadata& meta) {
    std::ifstream file(filePath, std::ios::binary);
    if (!file) return;

    // Audio stream = everything after the ID3v2 tag, minus a trailing ID3v1 tag.
    int64_t audioBytes = fileSize - static_cast<int64_t>(tagSize);
    if (fileSize >= 128) {
        char tail[3] = {};
        file.seekg(fileSize - 128);
        file.read(tail, 3);
        if (file.gcount() == 3 && std::memcmp(tail, "TAG", 3) == 0) audioBytes -= 128;
        file.clear();
    }
    if (audioBytes <= 0) return;

    // 64 KB covers junk/padding before the first frame plus its Xing/VBRI header.
    std::vector<uint8_t> head(static_cast<size_t>(std::min<int64_t>(audioBytes, 64 * 1024)));
    file.seekg(static_cast<std::streamoff>(tagSize));
    file.read(reinterpret_cast<char*>(head.data()), static_cast<std::streamsize>(head.size()));
    head.resize(static_cast<size_t>(file.gcount()));

    auto est = mp3::estimateDuration(head.data(), head.size(), audioBytes);
    if (!est) return;
    meta.bitrate = est->bitrateKbps;
    meta.durationSeconds = static_cast<float>(est->durationSeconds);
}

// ─── Metadata storage ─────────────────────────────────────────

void MediaService::storeMetadata(int fileId, int userId, const MediaMetadata& meta) {
    std::string coverArtPath;

    // Save cover art if present
    if (meta.hasCoverArt && !meta.coverArtData.empty()) {
        auto resized = ImageHelper::thumbnail(meta.coverArtData.data(),
                                              meta.coverArtData.size(), 512).image;
        if (!resized.data.empty()) {
            coverArtPath = saveResizedImage(fileId, "covers", resized);
        }
    }

    db_.execute(
        "INSERT INTO media_metadata (file_id, title, artist, album, duration_seconds, "
        "cover_art_path, codec, bitrate, duration_rev) "
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) "
        "ON CONFLICT (file_id) DO UPDATE SET "
        "title = EXCLUDED.title, artist = EXCLUDED.artist, album = EXCLUDED.album, "
        "duration_seconds = EXCLUDED.duration_seconds, cover_art_path = EXCLUDED.cover_art_path, "
        "codec = EXCLUDED.codec, bitrate = EXCLUDED.bitrate, "
        "duration_rev = EXCLUDED.duration_rev, extracted_at = NOW()",
        {std::to_string(fileId), meta.title, meta.artist, meta.album,
         std::to_string(meta.durationSeconds), coverArtPath,
         meta.codec, std::to_string(meta.bitrate), std::to_string(kDurationRev)});

    (void)userId;
}

// ─── Duration backfill ────────────────────────────────────────

MediaService::BackfillBatch MediaService::backfillMp3DurationBatch(int afterFileId, int limit) {
    // Same MP3 MIME list as extractAndStore, as a text[] literal ({a,b,...}).
    std::string mimeArray = "{";
    for (const auto& m : mp3::mimeTypes()) {
        if (mimeArray.size() > 1) mimeArray += ',';
        mimeArray += m;
    }
    mimeArray += '}';
    auto rows = db_.query(
        "SELECT f.id, f.filepath FROM media_metadata mm JOIN files f ON f.id = mm.file_id "
        "WHERE lower(f.mime_type) = ANY($4::text[]) AND mm.duration_rev < $1 AND f.id > $2 "
        "ORDER BY f.id LIMIT $3",
        {std::to_string(kDurationRev), std::to_string(afterFileId), std::to_string(limit),
         mimeArray});
    BackfillBatch batch;
    batch.lastFileId = afterFileId;
    for (const auto& row : rows) {
        const std::string fileId = row.get("id");
        const std::string path = row.get("filepath");
        batch.lastFileId = row.getInt("id");
        ++batch.scanned;
        // A missing file may be an unmounted drive: leave the row for a later start.
        if (!std::filesystem::exists(path)) continue;
        MediaMetadata meta;
        try {
            // ID3 TLEN wins when present (same order as extractAndStore).
            meta = extractId3(path);
            if (meta.durationSeconds <= 0.0f) {
                auto size = static_cast<int64_t>(std::filesystem::file_size(path));
                estimateMp3Duration(path, meta.id3TagSize, size, meta);
            }
        } catch (const std::exception& e) {
            Logger::warn("media", "Duration backfill failed",
                         {{"file_id", fileId}, {"error", std::string(e.what())}});
            meta.durationSeconds = 0.0f;
        }
        if (meta.durationSeconds > 0.0f) {
            db_.execute(
                "UPDATE media_metadata SET duration_seconds = $2, bitrate = $3, duration_rev = $4 "
                "WHERE file_id = $1",
                {fileId, std::to_string(meta.durationSeconds), std::to_string(meta.bitrate),
                 std::to_string(kDurationRev)});
            ++batch.updated;
        } else {
            // Unreadable with this estimator revision: record that it was tried so
            // every later start doesn't read the file again. Stored values stay.
            db_.execute("UPDATE media_metadata SET duration_rev = $2 WHERE file_id = $1",
                        {fileId, std::to_string(kDurationRev)});
        }
    }
    return batch;
}

int MediaService::backfillMp3Durations() {
    int updated = 0;
    int after = 0;
    for (;;) {
        auto batch = backfillMp3DurationBatch(after, kBackfillBatchSize);
        updated += batch.updated;
        if (batch.scanned < kBackfillBatchSize) break;
        after = batch.lastFileId;
    }
    return updated;
}

// ─── Query metadata ───────────────────────────────────────────

JsonValue MediaService::getMetadata(int fileId, int userId) {
    // Permission check via fileService
    requireReadAccess(fileService_, fileId, userId);

    auto row = db_.queryOne(
        "SELECT file_id, title, artist, album, duration_seconds, cover_art_path, codec, bitrate "
        "FROM media_metadata WHERE file_id = $1",
        {std::to_string(fileId)});

    if (!row) {
        throw std::runtime_error("Metadata not found");
    }

    JsonValue result = JsonValue::object();
    result["file_id"] = row->getInt("file_id");
    result["title"] = row->getAsJson("title");
    result["artist"] = row->getAsJson("artist");
    result["album"] = row->getAsJson("album");

    result["duration_seconds"] = parseOptionalFloat(row->getOptional("duration_seconds"));

    auto coverPath = row->getOptional("cover_art_path");
    if (coverPath && !coverPath->empty()) {
        result["cover_art_url"] = "/api/v1/media/" + std::to_string(fileId) + "/cover";
    } else {
        result["cover_art_url"] = nullptr;
    }

    result["codec"] = row->getAsJson("codec");

    result["bitrate"] = parseOptionalInt(row->getOptional("bitrate"));

    return result;
}

// ─── Cover art path ──────────────────────────────────────────

std::string MediaService::getCoverArtPath(int fileId, int userId) {
    // Permission check
    requireReadAccess(fileService_, fileId, userId);

    auto row = db_.queryOne(
        "SELECT cover_art_path FROM media_metadata WHERE file_id = $1",
        {std::to_string(fileId)});

    if (!row) return "";

    auto path = row->getOptional("cover_art_path");
    if (!path || path->empty()) return "";

    if (!std::filesystem::exists(*path)) return "";

    return *path;
}

// ─── Cover-art image saving ───────────────────────────────────

std::string MediaService::saveResizedImage(int fileId, const std::string& subdir,
                                            const ResizedImage& resized) {
    std::string ext = (resized.mimeType == "image/png") ? ".png" : ".jpg";
    std::string path = storagePath_ + "/" + subdir + "/" + std::to_string(fileId) + ext;
    FileUtil::ensureDirectory(path);

    std::ofstream out(path, std::ios::binary);
    if (!out) return "";
    out.write(reinterpret_cast<const char*>(resized.data.data()),
              static_cast<std::streamsize>(resized.data.size()));
    return path;
}

// ─── Playlist helpers ─────────────────────────────────────────

SvcResult<void> MediaService::verifyPlaylistOwner(int playlistId, int userId) {
    auto row = db_.queryOne(
        "SELECT owner_id FROM playlists WHERE id = $1",
        {std::to_string(playlistId)});

    if (!row) {
        return SvcResult<void>::err(ServiceError::notFound("Playlist not found"));
    }

    if (row->getInt("owner_id") != userId) {
        return SvcResult<void>::err(ServiceError::forbidden("Not authorized"));
    }

    return SvcResult<void>::ok();
}

void MediaService::recompactPositions(int playlistId) {
    auto rows = db_.query(
        "SELECT id FROM playlist_tracks WHERE playlist_id = $1 ORDER BY position",
        {std::to_string(playlistId)});

    for (size_t i = 0; i < rows.size(); ++i) {
        db_.execute(
            "UPDATE playlist_tracks SET position = $1 WHERE id = $2",
            {std::to_string(static_cast<int>(i)), rows[i].get("id")});
    }
}

// ─── Playlist CRUD ────────────────────────────────────────────

SvcResult<JsonValue> MediaService::listTracks(int userId, const std::string& cursorCreatedAt,
                                              const std::string& cursorId, int limit) {
    std::vector<std::string> params = {std::to_string(userId)};
    std::string cursorClause;
    if (!cursorCreatedAt.empty() && !cursorId.empty()) {
        // Reject a malformed cursor here so a failing query below is a real 500.
        if (!isPgTimestamp(cursorCreatedAt) || !StringUtil::toInt(cursorId)) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
        }
        cursorClause = " AND (f.created_at, f.id) < ($2::timestamptz, $3::int)";
        params.push_back(cursorCreatedAt);
        params.push_back(cursorId);
    }
    params.push_back(std::to_string(limit + 1));
    const std::string limitParam = "$" + std::to_string(params.size());

    std::vector<Row> rows;
    try {
        rows = db_.query(
            "SELECT f.id, f.created_at, f.filename, f.size_bytes, f.mime_type, "
            "mm.title, mm.artist, mm.album, mm.duration_seconds, mm.cover_art_path "
            "FROM files f "
            "LEFT JOIN media_metadata mm ON mm.file_id = f.id "
            "WHERE f.owner_id = $1 AND f.mime_type LIKE 'audio/%'" + cursorClause +
            " ORDER BY f.created_at DESC, f.id DESC LIMIT " + limitParam,
            params);
    } catch (const std::exception& e) {
        Logger::error("media", "listTracks query failed", {{"error", e.what()}});
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to list tracks"));
    }

    // {has_more, next_cursor: {created_at (raw, full precision), id}}
    JsonValue result = buildPaginatedResponse(rows, limit);
    JsonValue tracks = JsonValue::array();
    for (const auto& t : rows) {
        JsonValue tr = JsonValue::object();
        int fileId = t.getInt("id");
        tr["file_id"] = fileId;
        tr["filename"] = t.get("filename");
        auto sizeStr = t.getOptional("size_bytes");
        tr["size_bytes"] = (sizeStr && !sizeStr->empty())
            ? StringUtil::toInt64(*sizeStr).value_or(0) : 0;
        tr["mime_type"] = t.getAsJson("mime_type");
        tr["title"] = t.getAsJson("title");
        tr["artist"] = t.getAsJson("artist");
        tr["album"] = t.getAsJson("album");
        auto durStr = t.getOptional("duration_seconds");
        if (durStr && !durStr->empty()) {
            try { tr["duration_seconds"] = std::stof(*durStr); } catch (...) { tr["duration_seconds"] = nullptr; }
        } else {
            tr["duration_seconds"] = nullptr;
        }
        auto coverPath = t.getOptional("cover_art_path");
        if (coverPath && !coverPath->empty()) {
            tr["cover_art_url"] = "/api/v1/media/" + std::to_string(fileId) + "/cover";
        } else {
            tr["cover_art_url"] = nullptr;
        }
        tr["created_at"] = pgToIso(t.get("created_at"));
        tracks.push_back(std::move(tr));
    }
    result["tracks"] = std::move(tracks);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> MediaService::listPlaylists(int userId) {
    auto rows = db_.query(
        "SELECT p.id, p.name, p.is_shared, p.created_at, p.updated_at, "
        "COUNT(pt.id) AS track_count "
        "FROM playlists p "
        "LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id "
        "WHERE p.owner_id = $1 "
        "GROUP BY p.id "
        "ORDER BY p.updated_at DESC",
        {std::to_string(userId)});

    JsonValue arr = JsonValue::array();
    for (auto& row : rows) {
        JsonValue obj = JsonValue::object();
        obj["id"] = row.getInt("id");
        obj["name"] = row.get("name");
        obj["is_shared"] = row.get("is_shared") == "t";
        obj["created_at"] = pgToIso(row.get("created_at"));
        obj["updated_at"] = pgToIso(row.get("updated_at"));
        obj["track_count"] = row.getInt("track_count");
        arr.push_back(std::move(obj));
    }
    return SvcResult<JsonValue>::ok(std::move(arr));
}

SvcResult<JsonValue> MediaService::createPlaylist(int userId, const std::string& name, bool isShared) {
    if (name.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Name is required"));
    }

    db_.execute(
        "INSERT INTO playlists (owner_id, name, is_shared) VALUES ($1, $2, $3)",
        {std::to_string(userId), name, isShared ? "t" : "f"});

    auto row = db_.queryOne(
        "SELECT id, name, is_shared, created_at, updated_at FROM playlists "
        "WHERE owner_id = $1 ORDER BY id DESC LIMIT 1",
        {std::to_string(userId)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to create playlist"));
    }

    if (activityController_) {
        activityController_->logActivity(userId, "playlist.created", "playlist",
                                          row->getInt("id"));
    }

    JsonValue result = JsonValue::object();
    result["id"] = row->getInt("id");
    result["name"] = row->get("name");
    result["is_shared"] = row->get("is_shared") == "t";
    result["created_at"] = pgToIso(row->get("created_at"));
    result["updated_at"] = pgToIso(row->get("updated_at"));
    result["track_count"] = 0;
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> MediaService::getPlaylistWithTracks(int playlistId, int userId) {
    auto playlist = db_.queryOne(
        "SELECT id, owner_id, name, is_shared, created_at, updated_at "
        "FROM playlists WHERE id = $1",
        {std::to_string(playlistId)});

    if (!playlist) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Playlist not found"));
    }

    int ownerId = playlist->getInt("owner_id");
    bool isShared = playlist->get("is_shared") == "t";

    if (ownerId != userId && !isShared) {
        return SvcResult<JsonValue>::err(ServiceError::forbidden("Not authorized"));
    }

    auto tracks = db_.query(
        "SELECT pt.file_id, pt.position, f.filename, f.size_bytes, f.mime_type, "
        "mm.title, mm.artist, mm.album, mm.duration_seconds, mm.cover_art_path "
        "FROM playlist_tracks pt "
        "JOIN files f ON f.id = pt.file_id "
        "LEFT JOIN media_metadata mm ON mm.file_id = pt.file_id "
        "WHERE pt.playlist_id = $1 "
        // A shared playlist shows a non-admin only their own tracks and ones an admin marked
        // shareable (lane L4), the same rule as playing them.
        "AND (f.owner_id = $2 OR f.guest_shareable "
        "     OR EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.role = 'admin')) "
        "ORDER BY pt.position",
        {std::to_string(playlistId), std::to_string(userId)});

    JsonValue result = JsonValue::object();
    result["id"] = playlist->getInt("id");
    result["owner_id"] = ownerId;
    result["name"] = playlist->get("name");
    result["is_shared"] = isShared;
    result["created_at"] = pgToIso(playlist->get("created_at"));
    result["updated_at"] = pgToIso(playlist->get("updated_at"));

    JsonValue trackArr = JsonValue::array();
    for (auto& t : tracks) {
        JsonValue tr = JsonValue::object();
        tr["file_id"] = t.getInt("file_id");
        tr["position"] = t.getInt("position");
        tr["filename"] = t.get("filename");

        auto sizeStr = t.getOptional("size_bytes");
        if (sizeStr && !sizeStr->empty()) {
            try { tr["size_bytes"] = std::stol(*sizeStr); } catch (...) { tr["size_bytes"] = 0; }
        } else {
            tr["size_bytes"] = 0;
        }

        tr["mime_type"] = t.getAsJson("mime_type");
        tr["title"] = t.getAsJson("title");
        tr["artist"] = t.getAsJson("artist");
        tr["album"] = t.getAsJson("album");

        auto durStr = t.getOptional("duration_seconds");
        if (durStr && !durStr->empty()) {
            try { tr["duration_seconds"] = std::stof(*durStr); } catch (...) { tr["duration_seconds"] = nullptr; }
        } else {
            tr["duration_seconds"] = nullptr;
        }

        auto coverPath = t.getOptional("cover_art_path");
        if (coverPath && !coverPath->empty()) {
            tr["cover_art_url"] = "/api/v1/media/" + std::to_string(t.getInt("file_id")) + "/cover";
        } else {
            tr["cover_art_url"] = nullptr;
        }

        trackArr.push_back(std::move(tr));
    }
    result["tracks"] = std::move(trackArr);
    result["track_count"] = static_cast<int>(tracks.size());

    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> MediaService::updatePlaylist(int playlistId, int userId,
    std::optional<std::string> name, std::optional<bool> isShared,
    const std::vector<int>& trackOrder) {

    auto ownerCheck = verifyPlaylistOwner(playlistId, userId);
    if (ownerCheck.isErr()) return SvcResult<JsonValue>::err(ownerCheck.error());

    if (name && !name->empty()) {
        db_.execute(
            "UPDATE playlists SET name = $1, updated_at = NOW() WHERE id = $2",
            {*name, std::to_string(playlistId)});
    }

    if (isShared) {
        db_.execute(
            "UPDATE playlists SET is_shared = $1, updated_at = NOW() WHERE id = $2",
            {*isShared ? "t" : "f", std::to_string(playlistId)});
    }

    if (!trackOrder.empty()) {
        // Validate all file_ids exist in this playlist
        auto existingTracks = db_.query(
            "SELECT file_id FROM playlist_tracks WHERE playlist_id = $1",
            {std::to_string(playlistId)});

        std::set<int> existingIds;
        for (auto& r : existingTracks) {
            existingIds.insert(r.getInt("file_id"));
        }

        for (int fid : trackOrder) {
            if (existingIds.find(fid) == existingIds.end()) {
                return SvcResult<JsonValue>::err(ServiceError::notFound("Track " + std::to_string(fid) + " not in playlist"));
            }
        }

        // Renumber positions in the requested order
        for (size_t i = 0; i < trackOrder.size(); ++i) {
            db_.execute(
                "UPDATE playlist_tracks SET position = $1 "
                "WHERE playlist_id = $2 AND file_id = $3",
                {std::to_string(static_cast<int>(i)),
                 std::to_string(playlistId),
                 std::to_string(trackOrder[i])});
        }

        db_.execute("UPDATE playlists SET updated_at = NOW() WHERE id = $1",
                     {std::to_string(playlistId)});
    }

    return getPlaylistWithTracks(playlistId, userId);
}

SvcResult<void> MediaService::deletePlaylist(int playlistId, int userId) {
    auto ownerCheck = verifyPlaylistOwner(playlistId, userId);
    if (ownerCheck.isErr()) return ownerCheck;

    db_.execute("DELETE FROM playlists WHERE id = $1", {std::to_string(playlistId)});

    if (activityController_) {
        activityController_->logActivity(userId, "playlist.deleted", "playlist", playlistId);
    }

    return SvcResult<void>::ok();
}

SvcResult<JsonValue> MediaService::addTrack(int playlistId, int userId, int fileId,
                                          std::optional<int> position) {
    auto ownerCheck = verifyPlaylistOwner(playlistId, userId);
    if (ownerCheck.isErr()) return SvcResult<JsonValue>::err(ownerCheck.error());

    // Only a file the caller may play (lane L4): any id used to be accepted, which showed the
    // name, size and tags of other users' files through the playlist.
    if (fileService_.getFileMeta(fileId, userId).isErr()) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("File not found"));
    }

    // Check for duplicate
    auto existing = db_.queryOne(
        "SELECT id FROM playlist_tracks WHERE playlist_id = $1 AND file_id = $2",
        {std::to_string(playlistId), std::to_string(fileId)});
    if (existing) {
        return SvcResult<JsonValue>::err(ServiceError::conflict("Track already in playlist"));
    }

    int pos;
    if (position) {
        pos = *position;
        // Shift existing tracks at or after this position
        db_.execute(
            "UPDATE playlist_tracks SET position = position + 1 "
            "WHERE playlist_id = $1 AND position >= $2",
            {std::to_string(playlistId), std::to_string(pos)});
    } else {
        auto maxRow = db_.queryOne(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM playlist_tracks WHERE playlist_id = $1",
            {std::to_string(playlistId)});
        pos = maxRow ? maxRow->getInt("max_pos") + 1 : 0;
    }

    db_.execute(
        "INSERT INTO playlist_tracks (playlist_id, file_id, position) VALUES ($1, $2, $3)",
        {std::to_string(playlistId), std::to_string(fileId), std::to_string(pos)});

    db_.execute("UPDATE playlists SET updated_at = NOW() WHERE id = $1",
                 {std::to_string(playlistId)});

    return getPlaylistWithTracks(playlistId, userId);
}

SvcResult<void> MediaService::removeTrack(int playlistId, int userId, int fileId) {
    auto ownerCheck = verifyPlaylistOwner(playlistId, userId);
    if (ownerCheck.isErr()) return ownerCheck;

    auto existing = db_.queryOne(
        "SELECT id FROM playlist_tracks WHERE playlist_id = $1 AND file_id = $2",
        {std::to_string(playlistId), std::to_string(fileId)});
    if (!existing) {
        return SvcResult<void>::err(ServiceError::notFound("Track not found in playlist"));
    }

    db_.execute(
        "DELETE FROM playlist_tracks WHERE playlist_id = $1 AND file_id = $2",
        {std::to_string(playlistId), std::to_string(fileId)});

    recompactPositions(playlistId);

    db_.execute("UPDATE playlists SET updated_at = NOW() WHERE id = $1",
                 {std::to_string(playlistId)});

    return SvcResult<void>::ok();
}

} // namespace forge
