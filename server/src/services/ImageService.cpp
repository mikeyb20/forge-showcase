#include "ImageService.h"

#include "../util/BackgroundWorker.h"

#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/FileUtil.h"
#include "../util/ImageHelper.h"
#include "../util/Logger.h"

#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <vector>

namespace forge {

ImageService::ImageService(Database& db, FileService& fileService, const std::string& storagePath)
    : db_(db), fileService_(fileService), storagePath_(storagePath) {}

void ImageService::processImage(int fileId, int /*userId*/, const std::string& filePath,
                                const std::string& /*mimeType*/) {
    // A file we can't make a thumbnail for keeps no row (as before the worker), so the
    // gallery doesn't list it and the thumbnail GET doesn't queue it again and again.
    auto dropPlaceholder = [&] {
        try {
            db_.execute("DELETE FROM image_metadata WHERE file_id = $1 AND thumb_path IS NULL",
                        {std::to_string(fileId)});
        } catch (const std::exception&) {
        }
    };
    std::string thumbPath;
    try {
        std::error_code sizeEc;
        auto fileSize = std::filesystem::file_size(filePath, sizeEc);
        if (sizeEc) return dropPlaceholder();  // deleted before we got to it
        if (fileSize > 50ULL * 1024 * 1024) return dropPlaceholder();  // decode needs the whole buffer

        std::ifstream file(filePath, std::ios::binary);
        if (!file) return dropPlaceholder();
        std::vector<unsigned char> buf(static_cast<size_t>(fileSize));
        file.read(reinterpret_cast<char*>(buf.data()), static_cast<std::streamsize>(fileSize));
        if (file.gcount() != static_cast<std::streamsize>(fileSize)) return dropPlaceholder();

        ExifInfo exif = ImageUtil::parseExif(buf.data(), buf.size());
        // Decoded in forge-image-helper, never in this process (audit S-07): a decoder
        // crash or hang fails this one thumbnail.
        auto made = ImageHelper::thumbnail(buf.data(), buf.size(), 256, exif.orientation);
        const ResizedImage& resized = made.image;
        if (resized.data.empty()) return dropPlaceholder();  // undecodable image; no row
        const int w = made.originalWidth, h = made.originalHeight;
        const bool haveDims = w > 0 && h > 0;

        thumbPath = saveThumb(fileId, resized);
        if (thumbPath.empty()) return dropPlaceholder();

        db_.execute(
            "INSERT INTO image_metadata (file_id, width, height, thumb_path, orientation, "
            "taken_at, camera_make, camera_model) "
            "VALUES ($1, NULLIF($2,'')::int, NULLIF($3,'')::int, $4, $5, "
            "NULLIF($6,'')::timestamp, NULLIF($7,''), NULLIF($8,'')) "
            "ON CONFLICT (file_id) DO UPDATE SET "
            "width = EXCLUDED.width, height = EXCLUDED.height, thumb_path = EXCLUDED.thumb_path, "
            "orientation = EXCLUDED.orientation, taken_at = EXCLUDED.taken_at, "
            "camera_make = EXCLUDED.camera_make, camera_model = EXCLUDED.camera_model, "
            "extracted_at = NOW()",
            {std::to_string(fileId),
             haveDims ? std::to_string(w) : "",
             haveDims ? std::to_string(h) : "",
             thumbPath,
             std::to_string(exif.orientation),
             exif.takenAt, exif.cameraMake, exif.cameraModel});
    } catch (const std::exception& e) {
        // Most often the file was deleted while its thumbnail was being made (the insert
        // then fails on the foreign key): don't leave the thumbnail behind.
        if (!thumbPath.empty()) {
            std::error_code ec;
            std::filesystem::remove(thumbPath, ec);
        }
        Logger::warn("image", "Image processing failed",
                     {{"file_id", fileId}, {"error", std::string(e.what())}});
    }
}

bool ImageService::submit(int fileId, int userId, const std::string& filePath,
                          const std::string& mimeType) {
    auto r = worker_->submit("thumb|" + std::to_string(fileId),
                             [this, fileId, userId, filePath, mimeType] {
                                 processImage(fileId, userId, filePath, mimeType);
                             });
    if (r == BackgroundWorker::Submit::Full || r == BackgroundWorker::Submit::Stopped) {
        Logger::warn("image", "Thumbnail not queued; made on first view instead",
                     {{"file_id", fileId}});
        return false;
    }
    return true;
}

void ImageService::queueImage(int fileId, int userId, const std::string& filePath,
                              const std::string& mimeType) {
    if (!worker_) {
        processImage(fileId, userId, filePath, mimeType);
        return;
    }
    try {
        db_.execute("INSERT INTO image_metadata (file_id) VALUES ($1) ON CONFLICT (file_id) DO NOTHING",
                    {std::to_string(fileId)});
    } catch (const std::exception& e) {
        Logger::warn("image", "Image placeholder failed",
                     {{"file_id", fileId}, {"error", std::string(e.what())}});
        return;
    }
    submit(fileId, userId, filePath, mimeType);
}

JsonValue ImageService::getImageMeta(int fileId, int userId) {
    requireReadAccess(fileService_, fileId, userId);

    auto row = db_.queryOne(
        "SELECT file_id, width, height, orientation, taken_at, camera_make, camera_model "
        "FROM image_metadata WHERE file_id = $1",
        {std::to_string(fileId)});
    if (!row) throw std::runtime_error("Image metadata not found");

    JsonValue result = JsonValue::object();
    result["file_id"] = row->getInt("file_id");
    result["width"] = row->isNull("width") ? JsonValue(nullptr) : JsonValue(row->getInt("width"));
    result["height"] = row->isNull("height") ? JsonValue(nullptr) : JsonValue(row->getInt("height"));
    result["orientation"] = row->getInt("orientation");
    result["taken_at"] = pgToIsoJson(*row, "taken_at");
    result["camera_make"] = row->getAsJson("camera_make");
    result["camera_model"] = row->getAsJson("camera_model");
    result["thumbnail_url"] = "/api/v1/files/" + std::to_string(fileId) + "/thumbnail";
    return result;
}

JsonValue ImageService::imageRowToJson(const Row& row) {
    int fileId = row.getInt("file_id");
    JsonValue j = JsonValue::object();
    j["file_id"] = fileId;
    j["filename"] = row.get("filename");
    j["mime_type"] = row.getAsJson("mime_type");
    j["size_bytes"] = row.getInt64("size_bytes");
    j["width"] = row.isNull("width") ? JsonValue(nullptr) : JsonValue(row.getInt("width"));
    j["height"] = row.isNull("height") ? JsonValue(nullptr) : JsonValue(row.getInt("height"));
    j["orientation"] = row.getInt("orientation");
    j["taken_at"] = pgToIsoJson(row, "taken_at");
    j["created_at"] = pgToIso(row.get("created_at"));
    j["camera_make"] = row.getAsJson("camera_make");
    j["camera_model"] = row.getAsJson("camera_model");
    j["thumbnail_url"] = "/api/v1/files/" + std::to_string(fileId) + "/thumbnail";
    return j;
}

JsonValue ImageService::listImages(int userId, const std::string& cursor, int limit) {
    std::string sql =
        "SELECT im.file_id, f.filename, f.mime_type, f.size_bytes, f.created_at, "
        "im.width, im.height, im.orientation, im.taken_at, "
        "im.camera_make, im.camera_model, "
        "COALESCE(im.taken_at, f.created_at::timestamp) AS sort_ts "
        "FROM image_metadata im JOIN files f ON f.id = im.file_id "
        "WHERE f.owner_id = $1";
    std::vector<std::string> params = {std::to_string(userId)};
    int paramIdx = 2;

    // Keyset cursor: "sort_ts,file_id" (raw full-precision timestamp, NOT pgToIso).
    if (!cursor.empty()) {
        auto commaPos = cursor.find(',');
        if (commaPos == std::string::npos) {
            throw std::runtime_error("Invalid cursor");
        }
        std::string cursorTs = cursor.substr(0, commaPos);
        std::string cursorId = cursor.substr(commaPos + 1);
        sql += " AND (COALESCE(im.taken_at, f.created_at::timestamp) < $" + std::to_string(paramIdx)
             + "::timestamp OR (COALESCE(im.taken_at, f.created_at::timestamp) = $"
             + std::to_string(paramIdx) + "::timestamp AND f.id < $"
             + std::to_string(paramIdx + 1) + "))";
        params.push_back(cursorTs);
        params.push_back(cursorId);
        paramIdx += 2;
    }

    sql += " ORDER BY sort_ts DESC, f.id DESC LIMIT $" + std::to_string(paramIdx);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);

    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) {
        rows.pop_back();
    }

    JsonValue images = JsonValue::array();
    for (const auto& row : rows) {
        images.push_back(imageRowToJson(row));
    }

    JsonValue result;
    result["images"] = std::move(images);
    result["has_more"] = hasMore;
    // The Photos header shows the count (fix item 64); sent with the first page only.
    if (cursor.empty()) {
        auto countRow = db_.queryOne(
            "SELECT COUNT(*) AS n FROM image_metadata im JOIN files f ON f.id = im.file_id "
            "WHERE f.owner_id = $1",
            {std::to_string(userId)});
        result["total"] = countRow ? countRow->getInt64("n") : 0;
    }
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        // URL-safe cursor: raw full-precision sort_ts with ' '→'T' (mirror NoteService).
        std::string ts = last.get("sort_ts");
        for (auto& c : ts) {
            if (c == ' ') c = 'T';
        }
        result["next_cursor"] = ts + "," + std::to_string(last.getInt("file_id"));
    }

    return result;
}

std::string ImageService::getThumbnailPath(int fileId, int userId) {
    requireReadAccess(fileService_, fileId, userId);

    auto row = db_.queryOne(
        "SELECT im.thumb_path, f.filepath, f.mime_type FROM image_metadata im "
        "JOIN files f ON f.id = im.file_id WHERE im.file_id = $1",
        {std::to_string(fileId)});
    if (!row) return "";
    auto path = row->getOptional("thumb_path");
    if (!path || path->empty()) {
        // Not made yet. If nothing is working on it (a full queue, or a restart dropped the
        // job), queue it now; the client asks again shortly.
        if (worker_ && !worker_->busy("thumb|" + std::to_string(fileId))) {
            submit(fileId, userId, row->get("filepath"), row->get("mime_type"));
        }
        return "";
    }
    if (!std::filesystem::exists(*path)) return "";
    return *path;
}

std::string ImageService::saveThumb(int fileId, const ResizedImage& resized) {
    std::string ext = (resized.mimeType == "image/png") ? ".png" : ".jpg";
    std::string path = storagePath_ + "/thumbnails/" + std::to_string(fileId) + ext;
    FileUtil::ensureDirectory(path);

    std::ofstream out(path, std::ios::binary);
    if (!out) return "";
    out.write(reinterpret_cast<const char*>(resized.data.data()),
              static_cast<std::streamsize>(resized.data.size()));
    if (!out) return "";
    return path;
}

} // namespace forge
