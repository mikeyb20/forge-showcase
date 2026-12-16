#pragma once

#include "../util/ImageUtil.h"
#include "../util/Json.h"
#include "FileService.h"

#include <string>

namespace forge {

class BackgroundWorker;
class Database;
class Row;

// Generates thumbnails + extracts EXIF for uploaded image files, and serves the
// stored metadata/thumbnail (permission-checked via FileService).
class ImageService {
public:
    ImageService(Database& db, FileService& fileService, const std::string& storagePath);

    // Decode, EXIF-parse, orientation-correct 256px thumbnail, persist to image_metadata.
    // Best-effort (logs and returns on any failure; never throws). Slow (about 150 ms for a
    // 12 MP photo), so the server runs it on the image worker, never the event loop. A file
    // it cannot use loses its placeholder row; a file deleted meanwhile leaves no thumbnail.
    void processImage(int fileId, int userId, const std::string& filePath, const std::string& mimeType);

    // Called by the post-upload callback for image/* files (fix-list item 21, PR 1e). With a
    // worker: adds a placeholder image_metadata row (so the photo lists at once) and queues
    // processImage; the thumbnail GET answers 404 until it is done. Without one (tests):
    // runs processImage right away.
    void queueImage(int fileId, int userId, const std::string& filePath, const std::string& mimeType);

    // The worker processImage runs on. Not owned.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }

    // Permission-checked metadata JSON. Throws std::runtime_error on no access / not found.
    JsonValue getImageMeta(int fileId, int userId);

    // Owner-scoped, keyset-paginated image listing. Throws std::runtime_error on bad cursor.
    JsonValue listImages(int userId, const std::string& cursor, int limit);

    // Permission-checked thumbnail disk path ("" if none). Throws on no access. A photo
    // whose thumbnail is still missing (queue was full, or the server restarted before the
    // job ran) is queued again here.
    std::string getThumbnailPath(int fileId, int userId);

private:
    Database& db_;
    FileService& fileService_;
    std::string storagePath_;
    BackgroundWorker* worker_ = nullptr;

    // Queue processImage on the worker; false if the queue is full or stopped.
    bool submit(int fileId, int userId, const std::string& filePath, const std::string& mimeType);

    // Save encoded thumbnail to storagePath_/thumbnails/{fileId}.{ext}. "" on failure.
    std::string saveThumb(int fileId, const ResizedImage& resized);

    // Row → JSON for a single image_metadata JOIN files list entry.
    JsonValue imageRowToJson(const Row& row);
};

} // namespace forge
