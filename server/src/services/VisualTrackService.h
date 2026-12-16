#pragma once

#include "../util/Json.h"
#include "../util/ServiceError.h"
#include "../util/VisualTrack.h"

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>

namespace forge {

class FileService;

// Precomputes and serves the per-file "visual track" (see util/VisualTrack.h).
//
// The HTTP loop never runs ffmpeg: getVisualTrack() serves a cached file or
// enqueues the file id and answers 503 kPreparingMessage. One background
// worker thread (started lazily on the first enqueue) decodes one file at a
// time with ffmpeg, writes <storage>/visual/<id>.v1.bin atomically, and
// remembers failures in memory (kUnavailableMessage until restart). The worker
// touches no database state, only file paths captured at enqueue time; deletes
// reach it through forget(). Each requesting user may hold kMaxQueuedPerUser jobs.
class VisualTrackService {
public:
    static constexpr const char* kPreparingMessage = "Visual track is being prepared";
    static constexpr const char* kUnavailableMessage = "Visualizer data unavailable";
    // Retry-After on kPreparingMessage errors.
    static constexpr int kPreparingRetryAfterSeconds = 2;
    // Decode + analysis budget: kTimeoutSeconds plus kTimeoutSecondsPerMiB per
    // MiB of input, at most kMaxTimeoutSeconds (analysis stops at 2 hours of
    // audio anyway). See timeoutForBytes().
    static constexpr int kTimeoutSeconds = 120;
    static constexpr int kTimeoutSecondsPerMiB = 5;
    static constexpr int kMaxTimeoutSeconds = 1800;
    static constexpr size_t kMaxQueue = 256;
    // Jobs (queued or running) one user's requests may hold. Past it the
    // request gets kPreparingMessage with kQueueFullRetryAfterSeconds and
    // nothing is queued: clients already retry "being prepared" 503s.
    static constexpr size_t kMaxQueuedPerUser = 16;
    static constexpr int kQueueFullRetryAfterSeconds = 10;
    // How long ffmpeg may linger after closing stdout before it is killed.
    static constexpr int kReapGraceSeconds = 3;

    VisualTrackService(FileService& fileService, std::string storagePath, std::string ffmpegPath);
    ~VisualTrackService();  // calls stop()
    VisualTrackService(const VisualTrackService&) = delete;
    VisualTrackService& operator=(const VisualTrackService&) = delete;

    // GET /api/v1/media/:id/visual. Same access rules as media streaming.
    // NotFound (no file / no access), BadRequest (not audio/*), ServiceUnavailable
    // (kPreparingMessage with retryAfterSeconds while queued/computing,
    // kUnavailableMessage without on failure).
    SvcResult<JsonValue> getVisualTrack(int userId, int fileId);

    // Stop the worker (kills a running ffmpeg) and join it. Idempotent.
    void stop();

    // The file was deleted: drop it from the queue, make a running decode
    // discard its result instead of writing the cache, and forget a cached
    // failure. Registered as FileService's file-deleted hook by the constructor,
    // which runs it before the cache file is unlinked.
    void forget(int fileId);

    // True when nothing is queued or being computed (tests poll this).
    bool idle() const;

    struct DecodeOutcome {
        bool ok = false;
        bool aborted = false;   // stop() requested mid-decode; not a failure
        visual::Track track;
        std::string error;
    };
    // Decode `path` with ffmpeg and analyse it. Blocking; runs on the worker.
    // `stopFlag` aborts the decode (child is killed and reaped). Output stops at
    // `maxFrames` frames (the decoder is killed and the frames so far are kept).
    static DecodeOutcome decode(const std::string& ffmpegPath, const std::string& path,
                                const std::atomic<bool>& stopFlag,
                                int timeoutSeconds = kTimeoutSeconds,
                                size_t maxFrames = visual::kMaxFrames);

    // Timeout for decoding an input of `bytes` bytes (see kTimeoutSeconds).
    static int timeoutForBytes(int64_t bytes);

private:
    struct Job { int fileId; int userId; std::string path; int64_t sizeBytes; };

    enum class EnqueueResult { Queued, UserFull };
    EnqueueResult enqueue(int fileId, int userId, const std::string& path, int64_t sizeBytes);
    void workerLoop();
    // Writes a temp file, then renames it into place unless the running job was
    // cancelled by forget() (checked under mutex_, so a delete can't slip between).
    enum class WriteResult { Written, Failed, Cancelled };
    WriteResult writeCache(int fileId, const visual::Track& track);
    void releaseUserSlot(int userId);  // mutex_ held

    FileService& fileService_;
    std::string storagePath_;
    std::string ffmpegPath_;

    mutable std::mutex mutex_;
    std::condition_variable cv_;
    std::deque<Job> queue_;
    std::unordered_set<int> pending_;   // queued or running (dedupe)
    std::unordered_set<int> failed_;    // decode failed this process lifetime
    std::unordered_map<int, size_t> perUser_;  // requester → queued + running jobs
    int runningFileId_ = 0;             // job the worker is on (0 = none)
    bool runningCancelled_ = false;     // forget() hit the running job
    std::thread worker_;
    bool started_ = false;
    std::atomic<bool> stopping_{false};
};

} // namespace forge
