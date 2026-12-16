#pragma once

#include "../util/ImageUtil.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"
#include "FileService.h"

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace forge {

class Database;
class ActivityController;

struct MediaMetadata {
    std::string title;
    std::string artist;
    std::string album;
    std::string genre;
    int year = 0;
    float durationSeconds = 0.0f;
    std::string codec;
    int bitrate = 0;
    size_t id3TagSize = 0;
    bool hasCoverArt = false;
    std::string coverArtMimeType;
    std::vector<uint8_t> coverArtData;
};

class MediaService {
public:
    MediaService(Database& db, FileService& fileService, const std::string& storagePath,
                 ActivityController* activityController = nullptr);

    // Stream support: get file path + metadata for streaming (permission-checked)
    FileService::FileMeta getStreamableFile(int userId, int fileId);

    // Extract metadata from file and store in DB; called after upload
    void extractAndStore(int fileId, int userId, const std::string& filePath, const std::string& mimeType);

    // Query stored metadata
    JsonValue getMetadata(int fileId, int userId);

    // Get cover art path (returns empty string if none)
    std::string getCoverArtPath(int fileId, int userId);

    // Exposed for testing
    MediaMetadata extractId3(const std::string& filePath);

    // Revision of the MP3 duration estimator; stored per row in duration_rev.
    // 2: MP3 MIME aliases (audio/mp3, audio/x-mpeg, audio/mpeg3) are estimated
    //    too; rows stored under them at rev 1 never got a duration.
    static constexpr int kDurationRev = 2;

    // Recompute duration/bitrate for MP3 rows written by an older estimator
    // revision (duration_rev < kDurationRev), in file-id order after
    // `afterFileId`, at most `limit` rows. Rows the estimator can't read are
    // marked current (values kept) so they aren't re-read on every start;
    // rows whose file is missing are left for a later run.
    struct BackfillBatch {
        int scanned = 0;     // rows looked at (== limit means more may remain)
        int updated = 0;     // rows given a new duration
        int lastFileId = 0;  // resume point for the next batch
    };
    static constexpr int kBackfillBatchSize = 200;
    BackfillBatch backfillMp3DurationBatch(int afterFileId, int limit);

    // Every batch until done. Returns rows updated. Blocking; tests and tools only.
    // The server runs batches on the scheduler ("media_duration_backfill").
    int backfillMp3Durations();

    // ─── Playlist methods ─────────────────────────────────────
    // The user's own audio files with tag metadata, newest first, cursor-paginated by
    // (created_at, id). Empty cursor strings = first page.
    SvcResult<JsonValue> listTracks(int userId, const std::string& cursorCreatedAt,
                                    const std::string& cursorId, int limit);

    SvcResult<JsonValue> listPlaylists(int userId);
    SvcResult<JsonValue> createPlaylist(int userId, const std::string& name, bool isShared);
    SvcResult<JsonValue> getPlaylistWithTracks(int playlistId, int userId);
    SvcResult<JsonValue> updatePlaylist(int playlistId, int userId,
        std::optional<std::string> name, std::optional<bool> isShared,
        const std::vector<int>& trackOrder);
    SvcResult<void> deletePlaylist(int playlistId, int userId);
    SvcResult<JsonValue> addTrack(int playlistId, int userId, int fileId, std::optional<int> position);
    SvcResult<void> removeTrack(int playlistId, int userId, int fileId);

private:
    Database& db_;
    FileService& fileService_;
    std::string storagePath_;
    ActivityController* activityController_;

    SvcResult<void> verifyPlaylistOwner(int playlistId, int userId);
    void recompactPositions(int playlistId);

    std::string parseTextFrame(const uint8_t* data, size_t size, uint8_t encoding);
    void parseApicFrame(const uint8_t* data, size_t size, MediaMetadata& meta);
    void estimateMp3Duration(const std::string& filePath, size_t tagSize, int64_t fileSize, MediaMetadata& meta);
    void storeMetadata(int fileId, int userId, const MediaMetadata& meta);

    // Save a resized image to storagePath_/subdir/fileId.ext. Returns path or empty on failure.
    std::string saveResizedImage(int fileId, const std::string& subdir, const ResizedImage& resized);
};

} // namespace forge
