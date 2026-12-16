#include "VisualTrackService.h"

#include "FileService.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"
#include "../util/Process.h"
#include "../util/UniqueFd.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cerrno>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <thread>
#include <vector>

#include <fcntl.h>
#include <poll.h>
#include <sys/wait.h>
#include <unistd.h>

namespace forge {

namespace {

constexpr size_t kReadChunk = 64 * 1024;

} // namespace

VisualTrackService::VisualTrackService(FileService& fileService, std::string storagePath,
                                       std::string ffmpegPath)
    : fileService_(fileService),
      storagePath_(std::move(storagePath)),
      ffmpegPath_(ffmpegPath.empty() ? std::string("ffmpeg") : std::move(ffmpegPath)) {
    fileService_.setFileDeletedHook([this](int fileId) { forget(fileId); });
}

VisualTrackService::~VisualTrackService() {
    fileService_.setFileDeletedHook(nullptr);
    stop();
}

// ─── Request path (HTTP loop; never blocks on ffmpeg) ────────

SvcResult<JsonValue> VisualTrackService::getVisualTrack(int userId, int fileId) {
    auto access = fileService_.getFileMetaForRange(fileId, userId);
    if (access.isErr()) {
        if (access.error().code == ErrorCode::NotFound) {
            return SvcResult<JsonValue>::err(ServiceError::notFound("File not found"));
        }
        Logger::error("media", "Visual track lookup failed",
                      {{"file_id", fileId}, {"error", access.error().message}});
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to load file"));
    }
    const FileService::FileMeta& meta = access.value();
    if (meta.mimeType.rfind("audio/", 0) != 0) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("File is not audio"));
    }

    const std::string path = visual::cachePath(storagePath_, fileId);
    std::error_code ec;
    if (std::filesystem::is_regular_file(path, ec)) {
        std::ifstream in(path, std::ios::binary);
        std::ostringstream ss;
        ss << in.rdbuf();
        auto track = visual::decodeCache(ss.str());
        if (track) {
            JsonValue j = JsonValue::object();
            j["file_id"] = fileId;
            j["version"] = visual::kVersion;
            j["fps"] = visual::kFps;
            j["bands"] = visual::kBands;
            j["frame_count"] = track->frameCount;
            j["duration_seconds"] = std::round(track->durationSeconds * 1000.0) / 1000.0;
            j["frames"] = Crypto::base64Encode(
                std::string(track->frames.begin(), track->frames.end()));
            return SvcResult<JsonValue>::ok(std::move(j));
        }
        Logger::warn("media", "Discarding malformed visual track cache", {{"file_id", fileId}});
        std::filesystem::remove(path, ec);
    }

    {
        std::lock_guard<std::mutex> lk(mutex_);
        if (failed_.count(fileId)) {
            return SvcResult<JsonValue>::err(ServiceError::serviceUnavailable(kUnavailableMessage));
        }
    }
    const int retryAfter =
        enqueue(fileId, userId, meta.filepath, meta.sizeBytes) == EnqueueResult::UserFull
            ? kQueueFullRetryAfterSeconds
            : kPreparingRetryAfterSeconds;
    return SvcResult<JsonValue>::err(ServiceError::serviceUnavailable(kPreparingMessage)
                                         .withRetryAfter(retryAfter));
}

VisualTrackService::EnqueueResult VisualTrackService::enqueue(int fileId, int userId,
                                                              const std::string& path,
                                                              int64_t sizeBytes) {
    std::lock_guard<std::mutex> lk(mutex_);
    if (stopping_.load()) return EnqueueResult::Queued;
    if (pending_.count(fileId) || failed_.count(fileId)) return EnqueueResult::Queued;
    // The worker may have finished between the caller's cache check and now.
    std::error_code ec;
    if (std::filesystem::exists(visual::cachePath(storagePath_, fileId), ec)) {
        return EnqueueResult::Queued;
    }
    auto held = perUser_.find(userId);
    if (held != perUser_.end() && held->second >= kMaxQueuedPerUser) {
        return EnqueueResult::UserFull;
    }
    if (queue_.size() >= kMaxQueue) return EnqueueResult::Queued;  // client retries later
    queue_.push_back({fileId, userId, path, sizeBytes});
    pending_.insert(fileId);
    ++perUser_[userId];
    if (!started_) {
        started_ = true;
        worker_ = std::thread([this] { workerLoop(); });
    }
    cv_.notify_one();
    return EnqueueResult::Queued;
}

void VisualTrackService::releaseUserSlot(int userId) {
    auto it = perUser_.find(userId);
    if (it == perUser_.end()) return;
    if (it->second <= 1) perUser_.erase(it);
    else --it->second;
}

void VisualTrackService::forget(int fileId) {
    std::lock_guard<std::mutex> lk(mutex_);
    failed_.erase(fileId);
    if (!pending_.count(fileId)) return;
    if (runningFileId_ == fileId) {
        runningCancelled_ = true;  // the worker drops its result
        return;
    }
    auto it = std::find_if(queue_.begin(), queue_.end(),
                           [fileId](const Job& j) { return j.fileId == fileId; });
    if (it != queue_.end()) {
        releaseUserSlot(it->userId);
        queue_.erase(it);
    }
    pending_.erase(fileId);
}

bool VisualTrackService::idle() const {
    std::lock_guard<std::mutex> lk(mutex_);
    return pending_.empty();
}

void VisualTrackService::stop() {
    {
        std::lock_guard<std::mutex> lk(mutex_);
        stopping_.store(true);
    }
    cv_.notify_all();
    if (worker_.joinable()) worker_.join();
}

// ─── Worker ──────────────────────────────────────────────────

void VisualTrackService::workerLoop() {
    while (true) {
        Job job;
        {
            std::unique_lock<std::mutex> lk(mutex_);
            cv_.wait(lk, [this] { return stopping_.load() || !queue_.empty(); });
            if (stopping_.load()) return;
            job = std::move(queue_.front());
            queue_.pop_front();
            runningFileId_ = job.fileId;
            runningCancelled_ = false;
        }

        DecodeOutcome outcome;
        try {
            outcome = decode(ffmpegPath_, job.path, stopping_, timeoutForBytes(job.sizeBytes));
        } catch (const std::exception& e) {
            outcome.error = e.what();
        }
        WriteResult written = outcome.ok ? writeCache(job.fileId, outcome.track)
                                         : WriteResult::Failed;
        const bool ok = written == WriteResult::Written;
        const bool cancelled = written == WriteResult::Cancelled;
        if (cancelled) {
            Logger::info("media", "Visual track discarded: file deleted",
                         {{"file_id", job.fileId}});
        } else if (!ok && !outcome.aborted) {
            Logger::warn("media", "Visual track computation failed",
                         {{"file_id", job.fileId},
                          {"error", outcome.error.empty() ? "cache write failed" : outcome.error}});
        } else if (ok) {
            Logger::info("media", "Visual track computed",
                         {{"file_id", job.fileId}, {"frames", outcome.track.frameCount}});
        }

        std::lock_guard<std::mutex> lk(mutex_);
        pending_.erase(job.fileId);
        releaseUserSlot(job.userId);
        // A deleted file's failure is not worth remembering either.
        if (!ok && !outcome.aborted && !cancelled && !runningCancelled_) {
            failed_.insert(job.fileId);
        }
        runningFileId_ = 0;
        runningCancelled_ = false;
    }
}

VisualTrackService::WriteResult VisualTrackService::writeCache(int fileId,
                                                              const visual::Track& track) {
    const std::string finalPath = visual::cachePath(storagePath_, fileId);
    const std::string tmpPath = finalPath + ".tmp." + std::to_string(getpid());
    std::error_code ec;
    std::filesystem::create_directories(std::filesystem::path(finalPath).parent_path(), ec);
    if (ec) return WriteResult::Failed;
    {
        std::ofstream out(tmpPath, std::ios::binary | std::ios::trunc);
        if (!out) return WriteResult::Failed;
        const std::string bytes = visual::encodeCache(track);
        out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
        out.flush();
        if (!out) {
            out.close();
            std::filesystem::remove(tmpPath, ec);
            return WriteResult::Failed;
        }
    }
    // Rename under the lock: forget() for this file either ran before (we see
    // the cancel) or runs after (and FileService unlinks what we renamed).
    std::lock_guard<std::mutex> lk(mutex_);
    if (runningCancelled_) {
        std::filesystem::remove(tmpPath, ec);
        return WriteResult::Cancelled;
    }
    std::filesystem::rename(tmpPath, finalPath, ec);
    if (ec) {
        std::filesystem::remove(tmpPath, ec);
        return WriteResult::Failed;
    }
    return WriteResult::Written;
}

// ─── ffmpeg decode (worker thread only) ──────────────────────

int VisualTrackService::timeoutForBytes(int64_t bytes) {
    constexpr int64_t kMiB = 1024 * 1024;
    if (bytes <= 0) return kTimeoutSeconds;
    const int64_t mib = bytes / kMiB + (bytes % kMiB != 0 ? 1 : 0);  // ceil, no overflow
    const int64_t maxMib = (kMaxTimeoutSeconds - kTimeoutSeconds) / kTimeoutSecondsPerMiB;
    if (mib > maxMib) return kMaxTimeoutSeconds;
    return static_cast<int>(kTimeoutSeconds + mib * kTimeoutSecondsPerMiB);
}

VisualTrackService::DecodeOutcome VisualTrackService::decode(const std::string& ffmpegPath,
                                                             const std::string& path,
                                                             const std::atomic<bool>& stopFlag,
                                                             int timeoutSeconds,
                                                             size_t maxFrames) {
    DecodeOutcome result;

    int fds[2];
    if (pipe2(fds, O_CLOEXEC) != 0) {
        result.error = std::string("pipe2: ") + std::strerror(errno);
        return result;
    }
    UniqueFd readFd(fds[0]);
    UniqueFd writeFd(fds[1]);

    // argv array, never a shell. "file:" stops ffmpeg treating the path as a
    // protocol URL or option. The protocol whitelist also covers anything the
    // input opens itself: an uploaded playlist must never make the server fetch
    // http:// or other network URLs. Current ffmpeg already limits HLS opened
    // from a file to file,crypto,data; this pins it for any build or demuxer.
    std::vector<std::string> args = {
        ffmpegPath, "-nostdin", "-v", "error", "-protocol_whitelist", "file",
        "-i", "file:" + path,
        "-vn", "-ac", "1", "-ar", std::to_string(visual::kSampleRate),
        "-f", "s16le", "-"};
    // stdout to the pipe, stderr to /dev/null (util/Process.h, the one spawn helper).
    pid_t pid = 0;
    int rc = process::spawn(pid, args, writeFd.get(), -1);
    writeFd.reset();  // parent keeps only the read end so EOF arrives when ffmpeg exits
    if (rc != 0) {
        result.error = "spawn " + ffmpegPath + ": " + std::strerror(rc);
        return result;
    }

    visual::Analyzer analyzer(maxFrames);
    std::vector<unsigned char> buf(kReadChunk);
    std::vector<int16_t> samples(kReadChunk / 2);
    size_t carry = 0;  // odd trailing byte from the previous read
    bool kill = false;
    bool eof = false;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(timeoutSeconds);

    while (!eof) {
        if (stopFlag.load()) { result.aborted = true; kill = true; break; }
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) {
            result.error = "ffmpeg timed out";
            kill = true;
            break;
        }
        pollfd p{readFd.get(), POLLIN, 0};
        int pr = poll(&p, 1, static_cast<int>(std::min<long long>(remaining, 200)));
        if (pr < 0) {
            if (errno == EINTR) continue;
            result.error = std::string("poll: ") + std::strerror(errno);
            kill = true;
            break;
        }
        if (pr == 0) continue;

        ssize_t n = read(readFd.get(), buf.data() + carry, buf.size() - carry);
        if (n < 0) {
            if (errno == EINTR || errno == EAGAIN) continue;
            result.error = std::string("read: ") + std::strerror(errno);
            kill = true;
            break;
        }
        if (n == 0) { eof = true; break; }

        size_t total = carry + static_cast<size_t>(n);
        size_t count = total / 2;
        for (size_t i = 0; i < count; ++i) {
            samples[i] = static_cast<int16_t>(static_cast<uint16_t>(buf[2 * i]) |
                                              static_cast<uint16_t>(buf[2 * i + 1] << 8));
        }
        carry = total % 2;
        if (carry) buf[0] = buf[total - 1];
        if (!analyzer.push(samples.data(), count)) {
            kill = true;  // hit the frame cap (2 hours by default): keep what we have
            break;
        }
    }

    if (kill) ::kill(pid, SIGKILL);
    readFd.reset();
    int status = kill ? process::waitBlocking(pid)
                      : process::reap(pid, std::chrono::seconds(kReapGraceSeconds));

    if (result.aborted || !result.error.empty()) return result;
    if (!analyzer.capped()) {
        if (status < 0 || !WIFEXITED(status) || WEXITSTATUS(status) != 0) {
            result.error = "ffmpeg failed (status " + std::to_string(status) + ")";
            return result;
        }
    }
    analyzer.finish();
    if (analyzer.frameCount() == 0) {
        result.error = "no audio decoded";
        return result;
    }
    result.track.frameCount = static_cast<uint32_t>(analyzer.frameCount());
    result.track.durationSeconds = analyzer.durationSeconds();
    result.track.frames = visual::normalize(analyzer.bandDb());
    result.ok = true;
    return result;
}

} // namespace forge
