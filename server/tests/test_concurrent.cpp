#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <future>
#include <thread>
#include <vector>

#include "core/RateLimiter.h"
#include "db/Database.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge::test;
using namespace std::chrono_literals;

// ─── DB pool concurrency ────────────────────────────────────

TEST_CASE("Concurrent: DB pool acquire/release holds N connections safely",
          "[concurrent][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    const size_t poolSize = 3;
    auto config = makeTestDbConfig(poolSize);
    forge::Database db(config);
    REQUIRE(db.isConnected());
    REQUIRE(db.poolSize() == poolSize);

    // Each thread acquires, holds briefly, releases. Total threads >> pool
    // size so acquires will block on the pool's condition variable.
    const size_t nThreads = poolSize * 4;
    std::atomic<int> completed{0};
    std::atomic<int> maxObservedConcurrent{0};
    std::atomic<int> currentConcurrent{0};

    std::vector<std::thread> threads;
    threads.reserve(nThreads);
    for (size_t i = 0; i < nThreads; ++i) {
        threads.emplace_back([&]() {
            auto guard = db.acquire();
            REQUIRE(guard);
            int c = currentConcurrent.fetch_add(1) + 1;
            int m = maxObservedConcurrent.load();
            while (c > m && !maxObservedConcurrent.compare_exchange_weak(m, c)) {}
            std::this_thread::sleep_for(20ms);
            currentConcurrent.fetch_sub(1);
            completed.fetch_add(1);
        });
    }

    for (auto& t : threads) t.join();

    CHECK(completed.load() == static_cast<int>(nThreads));
    // At no point should more than poolSize connections be checked out.
    CHECK(maxObservedConcurrent.load() <= static_cast<int>(poolSize));
    // And the pool should be fully released back.
    CHECK(currentConcurrent.load() == 0);

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

TEST_CASE("Concurrent: exhausted pool rejects with timeout",
          "[concurrent][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    auto config = makeTestDbConfig(1);
    config.set("db_acquire_timeout_ms", "200");
    forge::Database db(config);
    REQUIRE(db.isConnected());

    // Hold the only connection from a side thread.
    std::promise<void> holderReady;
    std::promise<void> holderRelease;
    auto holderReadyFut = holderReady.get_future();
    auto holderReleaseFut = holderRelease.get_future();

    std::thread holder([&]() {
        auto guard = db.acquire();
        REQUIRE(guard);
        holderReady.set_value();
        holderReleaseFut.wait();
    });

    holderReadyFut.wait();

    // Now try to acquire another connection — should time out.
    auto start = std::chrono::steady_clock::now();
    auto second = db.acquire();
    auto elapsedMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                         std::chrono::steady_clock::now() - start)
                         .count();

    CHECK_FALSE(static_cast<bool>(second));
    // Timeout should be roughly 200ms, allow generous slack for CI.
    CHECK(elapsedMs >= 150);
    CHECK(elapsedMs < 2000);

    // Release holder, confirm pool recovers.
    holderRelease.set_value();
    holder.join();

    auto third = db.acquire();
    CHECK(static_cast<bool>(third));

    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── Rate limiter token bucket ──────────────────────────────

TEST_CASE("Concurrent: rate limiter grants exactly maxTokens in a tight burst",
          "[concurrent]") {
    forge::RateLimiter::Config cfg;
    cfg.maxTokens = 10;
    cfg.refillRate = 0;  // no refill during burst
    forge::RateLimiter limiter(cfg);

    int granted = 0;
    int denied = 0;
    for (int i = 0; i < 50; ++i) {
        if (limiter.allow("127.0.0.1")) {
            ++granted;
        } else {
            ++denied;
        }
    }

    CHECK(granted == cfg.maxTokens);
    CHECK(denied == 50 - cfg.maxTokens);
}

TEST_CASE("Concurrent: rate limiter isolates buckets per key under load",
          "[concurrent]") {
    forge::RateLimiter::Config cfg;
    cfg.maxTokens = 5;
    cfg.refillRate = 0;
    forge::RateLimiter limiter(cfg);

    // Interleave two keys — each should get its own 5-token allowance.
    int grantedA = 0;
    int grantedB = 0;
    for (int i = 0; i < 20; ++i) {
        if (limiter.allow("client-a")) ++grantedA;
        if (limiter.allow("client-b")) ++grantedB;
    }

    CHECK(grantedA == 5);
    CHECK(grantedB == 5);
}
