#include <catch2/catch_test_macros.hpp>

#include "core/RateLimiter.h"

#include <thread>

TEST_CASE("RateLimiter allows requests within limit", "[rate_limiter]") {
    forge::RateLimiter::Config config;
    config.maxTokens = 5;
    config.refillRate = 1;
    forge::RateLimiter limiter(config);

    for (int i = 0; i < 5; ++i) {
        REQUIRE(limiter.allow("127.0.0.1"));
    }
}

TEST_CASE("RateLimiter blocks after bucket exhausted", "[rate_limiter]") {
    forge::RateLimiter::Config config;
    config.maxTokens = 3;
    config.refillRate = 1;
    forge::RateLimiter limiter(config);

    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE_FALSE(limiter.allow("127.0.0.1"));
}

TEST_CASE("RateLimiter tracks keys independently", "[rate_limiter]") {
    forge::RateLimiter::Config config;
    config.maxTokens = 2;
    config.refillRate = 1;
    forge::RateLimiter limiter(config);

    REQUIRE(limiter.allow("10.0.0.1"));
    REQUIRE(limiter.allow("10.0.0.1"));
    REQUIRE_FALSE(limiter.allow("10.0.0.1"));

    // Different key should still have tokens
    REQUIRE(limiter.allow("10.0.0.2"));
    REQUIRE(limiter.allow("10.0.0.2"));
    REQUIRE_FALSE(limiter.allow("10.0.0.2"));
}

TEST_CASE("RateLimiter refills tokens over time", "[rate_limiter]") {
    forge::RateLimiter::Config config;
    config.maxTokens = 2;
    config.refillRate = 100;  // 100 tokens/sec for fast test
    forge::RateLimiter limiter(config);

    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE_FALSE(limiter.allow("127.0.0.1"));

    // Wait enough for refill
    std::this_thread::sleep_for(std::chrono::milliseconds(50));

    REQUIRE(limiter.allow("127.0.0.1"));
}

TEST_CASE("RateLimiter cleanup removes expired buckets", "[rate_limiter]") {
    forge::RateLimiter::Config config;
    config.maxTokens = 5;
    config.refillRate = 1;
    config.cleanupIntervalSeconds = 0;  // expire immediately
    forge::RateLimiter limiter(config);

    limiter.allow("old_key");

    // After sleep, cleanup should remove the bucket
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
    limiter.cleanup();

    // Key should be gone — next allow creates a fresh bucket
    REQUIRE(limiter.allow("old_key"));
}

TEST_CASE("RateLimiter does not exceed max tokens on refill", "[rate_limiter]") {
    forge::RateLimiter::Config config;
    config.maxTokens = 3;
    config.refillRate = 1000;  // fast refill
    forge::RateLimiter limiter(config);

    REQUIRE(limiter.allow("127.0.0.1"));

    // Wait for potential over-refill
    std::this_thread::sleep_for(std::chrono::milliseconds(50));

    // Should still be capped at maxTokens
    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE(limiter.allow("127.0.0.1"));
    REQUIRE_FALSE(limiter.allow("127.0.0.1"));
}
