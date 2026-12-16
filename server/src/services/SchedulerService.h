#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace forge {

// One claimed unit of work handed to a handler.
struct ScheduledJob {
    int64_t     id = 0;
    std::string jobType;
    JsonValue   payload;        // parsed from the JSONB column
    int         attempts = 0;   // POST-increment (already counted this run)
    int         maxAttempts = 3;
};

// Handler contract: return ok() to mark done, err(msg) to retry/fail. Thrown
// std::exceptions are caught and treated as err(what()). Runs on the WORKER thread.
using JobHandler = std::function<Result<void>(const JsonValue& payload)>;

class SchedulerService {
public:
    SchedulerService(Database& db, int tickSeconds = 30, int batchLimit = 50,
                     int retryBaseSeconds = 60);
    ~SchedulerService();                       // calls stop()
    SchedulerService(const SchedulerService&) = delete;
    SchedulerService& operator=(const SchedulerService&) = delete;

    // Register a handler for a job_type. Last registration wins. Thread-safe.
    void registerHandler(const std::string& jobType, JobHandler handler);

    // Insert a job. runAtSql is a Postgres-acceptable timestamp literal (ISO-8601).
    // dedupeKey (optional) makes scheduling idempotent across pending jobs.
    Result<int64_t> enqueue(const std::string& jobType, const JsonValue& payload,
                            const std::string& runAtSql, int maxAttempts = 3,
                            const std::string& dedupeKey = "");
    // Convenience: run delaySeconds from now (negative => already due, used by tests).
    Result<int64_t> enqueueIn(const std::string& jobType, const JsonValue& payload,
                              int delaySeconds, int maxAttempts = 3,
                              const std::string& dedupeKey = "");
    // Cancel a still-pending job. Errors if not found or not pending.
    Result<void> cancel(int64_t jobId);

    // Claim up to `limit` due jobs and run their handlers. Returns count processed.
    // Directly callable for deterministic tests AND the worker loop's body.
    int runDueJobs(int limit);

    // Background worker lifecycle (start once after construction; stop on shutdown).
    void start();
    void stop();
    // Run due jobs now instead of at the next tick (fix list 32: a Check now queued from
    // a request should not wait up to tickSeconds). No-op when the worker isn't running.
    void wake();

private:
    // run_at specification for insertJob. `sql` is the $3 bind value: a timestamp
    // literal, or a delay-in-seconds string when useInterval is true (in which case
    // run_at is computed as NOW() + (sql seconds)::interval).
    struct RunAtSpec {
        std::string sql;
        bool useInterval = false;
    };
    // Shared INSERT path for enqueue/enqueueIn.
    Result<int64_t> insertJob(const std::string& jobType, const JsonValue& payload,
                              const RunAtSpec& runAt, int maxAttempts,
                              const std::string& dedupeKey);

    std::vector<ScheduledJob> claimDueJobs(int limit);
    void runOne(const ScheduledJob& job);
    void markDone(int64_t id);
    void markRetry(int64_t id, int attempts, const std::string& error);
    void markFailed(int64_t id, const std::string& error);
    void workerLoop();

    Database& db_;
    int tickSeconds_;
    int batchLimit_;
    int retryBaseSeconds_;

    std::unordered_map<std::string, JobHandler> handlers_;
    std::mutex handlersMutex_;

    std::thread worker_;
    std::atomic<bool> running_{false};
    std::mutex cvMutex_;
    std::condition_variable cv_;
    bool woken_ = false;  // guarded by cvMutex_
};

} // namespace forge
