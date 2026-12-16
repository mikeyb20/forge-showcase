#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <memory>
#include <optional>
#include <string>
#include <thread>

#include "db/Database.h"
#include "services/SchedulerService.h"
#include "util/Json.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

// All cases use a "test_sched_" job_type prefix and clean those rows for isolation.
void cleanup(Database& db) {
    db.execute("DELETE FROM scheduled_jobs WHERE job_type LIKE 'test_sched_%'", {});
}

std::optional<Row> jobRow(Database& db, int64_t id) {
    return db.queryOne(
        "SELECT status, attempts, last_error FROM scheduled_jobs WHERE id=$1",
        {std::to_string(id)});
}

// Build a scheduler whose worker never fires on its own (huge tick); all logic is
// driven through runDueJobs() directly. retryBaseSeconds=60 (linear backoff).
std::unique_ptr<SchedulerService> makeScheduler(Database& db) {
    return std::make_unique<SchedulerService>(db, /*tickSeconds=*/86400,
                                              /*batchLimit=*/50, /*retryBaseSeconds=*/60);
}

} // namespace

TEST_CASE("Scheduler enqueue returns id", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto r = sched->enqueueIn("test_sched_a", JsonValue{{"k", "v"}}, 3600);
    REQUIRE(r.isOk());
    REQUIRE(r.value() > 0);

    auto row = jobRow(db, r.value());
    REQUIRE(row.has_value());
    REQUIRE(row->get("status") == "pending");
}

TEST_CASE("Scheduler enqueue empty type errs", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto r = sched->enqueueIn("", JsonValue::object(), 10);
    REQUIRE(r.isErr());
}

TEST_CASE("Scheduler enqueue with literal timestamp", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto count = std::make_shared<std::atomic<int>>(0);
    sched->registerHandler("test_sched_literal", [count](const JsonValue&) {
        count->fetch_add(1);
        return Result<void>::ok();
    });

    // Past literal timestamp → due now; future literal → not due.
    auto due = sched->enqueue("test_sched_literal", JsonValue::object(), "2000-01-01T00:00:00Z");
    REQUIRE(due.isOk());
    auto future = sched->enqueue("test_sched_literal", JsonValue::object(), "2999-01-01T00:00:00Z");
    REQUIRE(future.isOk());

    int processed = sched->runDueJobs(50);
    REQUIRE(processed == 1);
    REQUIRE(count->load() == 1);
    REQUIRE(jobRow(db, due.value())->get("status") == "done");
    REQUIRE(jobRow(db, future.value())->get("status") == "pending");

    // Invalid timestamp literal → libpq error surfaced as a Result error (catch path).
    auto bad = sched->enqueue("test_sched_literal", JsonValue::object(), "not-a-timestamp");
    REQUIRE(bad.isErr());
}

TEST_CASE("Scheduler worker start processes due job then stops", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    // Short tick; the worker also runs runDueJobs() immediately on loop entry.
    SchedulerService sched(db, /*tickSeconds=*/1, /*batchLimit=*/50, /*retryBaseSeconds=*/60);

    auto count = std::make_shared<std::atomic<int>>(0);
    sched.registerHandler("test_sched_worker", [count](const JsonValue&) {
        count->fetch_add(1);
        return Result<void>::ok();
    });
    auto r = sched.enqueueIn("test_sched_worker", JsonValue::object(), -5);
    REQUIRE(r.isOk());

    sched.start();
    sched.start();  // idempotent — second start is a no-op, must not spawn a 2nd thread
    // Poll up to ~3s for the worker to pick up the due job (bounded, not a fixed sleep).
    for (int i = 0; i < 300 && count->load() == 0; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    sched.stop();

    REQUIRE(count->load() == 1);
    REQUIRE(jobRow(db, r.value())->get("status") == "done");

    sched.stop();  // idempotent — calling again must not hang or throw
}

TEST_CASE("Scheduler runs due handler", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto count = std::make_shared<std::atomic<int>>(0);
    auto seen = std::make_shared<std::string>();
    sched->registerHandler("test_sched_run", [count, seen](const JsonValue& p) {
        count->fetch_add(1);
        *seen = p.value("msg", std::string{});
        return Result<void>::ok();
    });

    auto r = sched->enqueueIn("test_sched_run", JsonValue{{"msg", "hello"}}, -5);
    REQUIRE(r.isOk());

    int processed = sched->runDueJobs(50);
    REQUIRE(processed == 1);
    REQUIRE(count->load() == 1);
    REQUIRE(*seen == "hello");

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "done");
}

TEST_CASE("Scheduler skips future jobs", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto count = std::make_shared<std::atomic<int>>(0);
    sched->registerHandler("test_sched_future", [count](const JsonValue&) {
        count->fetch_add(1);
        return Result<void>::ok();
    });

    auto r = sched->enqueueIn("test_sched_future", JsonValue::object(), 3600);
    REQUIRE(r.isOk());

    int processed = sched->runDueJobs(50);
    REQUIRE(processed == 0);
    REQUIRE(count->load() == 0);

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "pending");
}

TEST_CASE("Scheduler no handler marks failed", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    // No handler registered for this type.
    auto r = sched->enqueueIn("test_sched_nohandler", JsonValue::object(), -5);
    REQUIRE(r.isOk());

    int processed = sched->runDueJobs(50);
    REQUIRE(processed == 1);

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "failed");
    REQUIRE_FALSE(row->get("last_error").empty());
}

TEST_CASE("Scheduler handler error retries", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    sched->registerHandler("test_sched_retry", [](const JsonValue&) {
        return Result<void>::err("boom");
    });

    // maxAttempts=2 → after first failed attempt, status returns to pending.
    auto r = sched->enqueueIn("test_sched_retry", JsonValue::object(), -5, /*maxAttempts=*/2);
    REQUIRE(r.isOk());

    sched->runDueJobs(50);

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "pending");
    REQUIRE(row->getInt("attempts") == 1);
    REQUIRE(row->get("last_error") == "boom");

    // run_at was pushed into the future by the linear backoff, so it is not re-run now.
    int processed = sched->runDueJobs(50);
    REQUIRE(processed == 0);
}

TEST_CASE("Scheduler error exhausts to failed", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    sched->registerHandler("test_sched_exhaust", [](const JsonValue&) {
        return Result<void>::err("nope");
    });

    auto r = sched->enqueueIn("test_sched_exhaust", JsonValue::object(), -5, /*maxAttempts=*/1);
    REQUIRE(r.isOk());

    sched->runDueJobs(50);

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "failed");
    REQUIRE(row->getInt("attempts") == 1);
}

TEST_CASE("Scheduler exception treated as error", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    sched->registerHandler("test_sched_throw", [](const JsonValue&) -> Result<void> {
        throw std::runtime_error("kaboom");
    });

    auto r = sched->enqueueIn("test_sched_throw", JsonValue::object(), -5, /*maxAttempts=*/1);
    REQUIRE(r.isOk());

    sched->runDueJobs(50);

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "failed");
    REQUIRE(row->get("last_error").find("kaboom") != std::string::npos);
}

TEST_CASE("Scheduler cancel pending", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto count = std::make_shared<std::atomic<int>>(0);
    sched->registerHandler("test_sched_cancel", [count](const JsonValue&) {
        count->fetch_add(1);
        return Result<void>::ok();
    });

    auto r = sched->enqueueIn("test_sched_cancel", JsonValue::object(), -5);
    REQUIRE(r.isOk());

    auto c = sched->cancel(r.value());
    REQUIRE(c.isOk());

    auto row = jobRow(db, r.value());
    REQUIRE(row->get("status") == "canceled");

    int processed = sched->runDueJobs(50);
    REQUIRE(processed == 0);
    REQUIRE(count->load() == 0);
}

TEST_CASE("Scheduler cancel nonpending errs", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    // Missing id.
    REQUIRE(sched->cancel(999999999).isErr());

    // Already-done job cannot be canceled.
    sched->registerHandler("test_sched_cancel2", [](const JsonValue&) {
        return Result<void>::ok();
    });
    auto r = sched->enqueueIn("test_sched_cancel2", JsonValue::object(), -5);
    REQUIRE(r.isOk());
    sched->runDueJobs(50);
    REQUIRE(jobRow(db, r.value())->get("status") == "done");

    REQUIRE(sched->cancel(r.value()).isErr());
}

TEST_CASE("Scheduler dedupe key idempotent", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    auto r1 = sched->enqueueIn("test_sched_dedupe", JsonValue{{"n", 1}}, 3600,
                               /*maxAttempts=*/3, /*dedupeKey=*/"test_sched_key");
    REQUIRE(r1.isOk());
    auto r2 = sched->enqueueIn("test_sched_dedupe", JsonValue{{"n", 2}}, 7200,
                               /*maxAttempts=*/3, /*dedupeKey=*/"test_sched_key");
    REQUIRE(r2.isOk());

    // Same row updated in place — one pending row, same id.
    REQUIRE(r1.value() == r2.value());

    auto cnt = db.queryOne(
        "SELECT COUNT(*) AS c FROM scheduled_jobs "
        "WHERE dedupe_key='test_sched_key' AND status='pending'",
        {});
    REQUIRE(cnt->getInt("c") == 1);

    // Payload was updated by the second enqueue.
    auto p = db.queryOne("SELECT payload FROM scheduled_jobs WHERE id=$1",
                         {std::to_string(r1.value())});
    REQUIRE(Json::parse(p->get("payload")).value("n", 0) == 2);
}

TEST_CASE("Scheduler batch limit", "[scheduler]") {
    if (!canConnectToTestDb()) { SUCCEED("No test DB"); return; }
    Database db(makeTestDbConfig());
    cleanup(db);
    auto sched = makeScheduler(db);

    sched->registerHandler("test_sched_batch", [](const JsonValue&) {
        return Result<void>::ok();
    });

    for (int i = 0; i < 3; ++i) {
        REQUIRE(sched->enqueueIn("test_sched_batch", JsonValue::object(), -5).isOk());
    }

    int processed = sched->runDueJobs(2);
    REQUIRE(processed == 2);

    auto remaining = db.queryOne(
        "SELECT COUNT(*) AS c FROM scheduled_jobs "
        "WHERE job_type='test_sched_batch' AND status='pending'",
        {});
    REQUIRE(remaining->getInt("c") == 1);
}
