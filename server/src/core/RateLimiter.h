#pragma once

#include <chrono>
#include <string>
#include <unordered_map>

namespace forge {

class RateLimiter {
public:
    struct Config {
        int maxTokens = 10;
        int refillRate = 1;  // tokens per second
        int cleanupIntervalSeconds = 60;
    };

    explicit RateLimiter(Config config);

    bool allow(const std::string& key);
    // True when allow(key) would succeed now; consumes nothing. Lets a caller
    // count only failures (allow on failure) yet refuse a key that is spent.
    bool wouldAllow(const std::string& key) const;
    void cleanup();
    int retryAfterSeconds() const;


private:
    struct Bucket {
        double tokens;
        std::chrono::steady_clock::time_point lastRefill;
    };

    Config config_;
    std::unordered_map<std::string, Bucket> buckets_;
};

} // namespace forge
