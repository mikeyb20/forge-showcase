#include "SchedulerService.h"

#include "../util/Logger.h"

#include <algorithm>
#include <chrono>

namespace forge {

SchedulerService::SchedulerService(Database& db, int tickSeconds, int batchLimit,
                                   int retryBaseSeconds)
    : db_(db),
      tickSeconds_(tickSeconds),
      batchLimit_(batchLimit),
      retryBaseSeconds_(retryBaseSeconds) {}

SchedulerService::~SchedulerService() { stop(); }

void SchedulerService::registerHandler(const std::string& jobType, JobHandler handler) {
    std::lock_guard<std::mutex> lk(handlersMutex_);
    handlers_[jobType] = std::move(handler);
}

Result<int64_t> SchedulerService::insertJob(const std::string& jobType,
                                            const JsonValue& payload,
                                            const RunAtSpec& runAt, int maxAttempts,
                                            const std::string& dedupeKey) {
    if (jobType.empty()) return Result<int64_t>::err("jobType required");

    const std::string payloadStr = Json::serialize(payload.is_null() ? JsonValue::object() : payload);
    // run_at is either a literal timestamp param ($3) or an interval expression
    // computed from a delay-seconds param. The param value differs accordingly.
    const std::string runAtClause =
        runAt.useInterval ? "NOW() + ($3 || ' seconds')::interval" : "$3";

    try {
        std::optional<Row> row;
        if (dedupeKey.empty()) {
            const std::string sql =
                "INSERT INTO scheduled_jobs (job_type, payload, run_at, max_attempts) "
                "VALUES ($1, $2::jsonb, " + runAtClause + ", $4) RETURNING id";
            row = db_.queryOne(sql, {jobType, payloadStr, runAt.sql, std::to_string(maxAttempts)});
        } else {
            const std::string sql =
                "INSERT INTO scheduled_jobs (job_type, payload, run_at, max_attempts, dedupe_key) "
                "VALUES ($1, $2::jsonb, " + runAtClause + ", $4, $5) "
                "ON CONFLICT (dedupe_key) WHERE status = 'pending' AND dedupe_key IS NOT NULL "
                "DO UPDATE SET run_at = EXCLUDED.run_at, payload = EXCLUDED.payload, "
                "              max_attempts = EXCLUDED.max_attempts, updated_at = NOW() "
                "RETURNING id";
            row = db_.queryOne(sql, {jobType, payloadStr, runAt.sql,
                                     std::to_string(maxAttempts), dedupeKey});
        }
        if (!row) return Result<int64_t>::err("enqueue failed");
        return Result<int64_t>::ok(row->getInt64("id"));
    } catch (const std::exception& e) {
        // e.g. an invalid runAt.sql timestamp literal — surface as a Result error.
        return Result<int64_t>::err(e.what());
    }
}

Result<int64_t> SchedulerService::enqueue(const std::string& jobType, const JsonValue& payload,
                                          const std::string& runAtSql, int maxAttempts,
                                          const std::string& dedupeKey) {
    return insertJob(jobType, payload, RunAtSpec{runAtSql, /*useInterval=*/false},
                     maxAttempts, dedupeKey);
}

Result<int64_t> SchedulerService::enqueueIn(const std::string& jobType, const JsonValue& payload,
                                            int delaySeconds, int maxAttempts,
                                            const std::string& dedupeKey) {
    return insertJob(jobType, payload,
                     RunAtSpec{std::to_string(delaySeconds), /*useInterval=*/true},
                     maxAttempts, dedupeKey);
}

Result<void> SchedulerService::cancel(int64_t jobId) {
    int n = db_.execute(
        "UPDATE scheduled_jobs SET status='canceled', updated_at=NOW() "
        "WHERE id=$1 AND status='pending'",
        {std::to_string(jobId)});
    if (n == 0) return Result<void>::err("job not found or not pending");
    return Result<void>::ok();
}

std::vector<ScheduledJob> SchedulerService::claimDueJobs(int limit) {
    // Single statement = its own transaction; FOR UPDATE SKIP LOCKED makes the claim
    // atomic and safe even if multiple workers/processes run later.
    auto rows = db_.query(
        "UPDATE scheduled_jobs "
        "   SET status='running', attempts = attempts + 1, updated_at = NOW() "
        " WHERE id IN ( "
        "   SELECT id FROM scheduled_jobs "
        "   WHERE status='pending' AND run_at <= NOW() "
        "   ORDER BY run_at ASC, id ASC "
        "   LIMIT $1 "
        "   FOR UPDATE SKIP LOCKED) "
        " RETURNING id, job_type, payload, attempts, max_attempts",
        {std::to_string(limit)});

    std::vector<ScheduledJob> jobs;
    jobs.reserve(rows.size());
    for (const auto& row : rows) {
        ScheduledJob job;
        job.id = row.getInt64("id");
        job.jobType = row.get("job_type");
        job.attempts = row.getInt("attempts");
        job.maxAttempts = row.getInt("max_attempts");
        try {
            job.payload = Json::parse(row.get("payload"));
        } catch (...) {
            job.payload = JsonValue::object();
        }
        jobs.push_back(std::move(job));
    }
    return jobs;
}

void SchedulerService::runOne(const ScheduledJob& job) {
    JobHandler handler;
    {
        std::lock_guard<std::mutex> lk(handlersMutex_);
        auto it = handlers_.find(job.jobType);
        if (it != handlers_.end()) handler = it->second;
    }

    if (!handler) {
        // Terminal: an unknown type won't self-heal across retries.
        markFailed(job.id, "no handler registered for type '" + job.jobType + "'");
        return;
    }

    Result<void> r = Result<void>::ok();
    try {
        r = handler(job.payload);
    } catch (const std::exception& e) {
        r = Result<void>::err(e.what());
    } catch (...) {
        r = Result<void>::err("handler threw unknown exception");
    }

    if (r.isOk()) {
        markDone(job.id);
    } else if (job.attempts < job.maxAttempts) {
        markRetry(job.id, job.attempts, r.error());
    } else {
        markFailed(job.id, r.error());
    }
}

void SchedulerService::markDone(int64_t id) {
    db_.execute("UPDATE scheduled_jobs SET status='done', last_error=NULL, "
                "updated_at=NOW() WHERE id=$1",
                {std::to_string(id)});
}

void SchedulerService::markRetry(int64_t id, int attempts, const std::string& error) {
    const int backoff = retryBaseSeconds_ * attempts;  // linear backoff
    db_.execute("UPDATE scheduled_jobs SET status='pending', last_error=$2, "
                "run_at = NOW() + ($3 || ' seconds')::interval, updated_at=NOW() "
                "WHERE id=$1",
                {std::to_string(id), error, std::to_string(backoff)});
}

void SchedulerService::markFailed(int64_t id, const std::string& error) {
    db_.execute("UPDATE scheduled_jobs SET status='failed', last_error=$2, "
                "updated_at=NOW() WHERE id=$1",
                {std::to_string(id), error});
}

int SchedulerService::runDueJobs(int limit) {
    auto jobs = claimDueJobs(limit);
    for (const auto& job : jobs) runOne(job);
    return static_cast<int>(jobs.size());
}

void SchedulerService::workerLoop() {
    while (running_.load()) {
        try {
            runDueJobs(batchLimit_);
        } catch (const std::exception& e) {
            Logger::error("scheduler", "tick failed", {{"error", e.what()}});
        } catch (...) {
            Logger::error("scheduler", "tick failed (unknown)", {});
        }
        // Interruptible sleep so stop() is prompt.
        std::unique_lock<std::mutex> lk(cvMutex_);
        cv_.wait_for(lk, std::chrono::seconds(tickSeconds_),
                     [this] { return !running_.load() || woken_; });
        woken_ = false;
    }
}

void SchedulerService::wake() {
    {
        std::lock_guard<std::mutex> lk(cvMutex_);
        woken_ = true;
    }
    cv_.notify_all();
}

void SchedulerService::start() {
    bool expected = false;
    if (!running_.compare_exchange_strong(expected, true)) return;  // idempotent
    worker_ = std::thread([this] { workerLoop(); });
    Logger::info("scheduler", "worker started", {{"tick_seconds", tickSeconds_}});
}

void SchedulerService::stop() {
    if (!running_.exchange(false)) return;  // idempotent / never started
    { std::lock_guard<std::mutex> lk(cvMutex_); }  // ensure waiter sees the flag
    cv_.notify_all();
    if (worker_.joinable()) worker_.join();
    Logger::info("scheduler", "worker stopped", {});
}

} // namespace forge
