#include "RateLimiter.h"

#include <algorithm>

namespace forge {

RateLimiter::RateLimiter(Config config) : config_(config) {}

bool RateLimiter::allow(const std::string& key) {
    auto now = std::chrono::steady_clock::now();

    auto it = buckets_.find(key);
    if (it == buckets_.end()) {
        buckets_[key] = Bucket{
            static_cast<double>(config_.maxTokens) - 1.0,
            now
        };
        return true;
    }

    Bucket& bucket = it->second;
    double elapsed = std::chrono::duration<double>(now - bucket.lastRefill).count();
    bucket.tokens = std::min(
        static_cast<double>(config_.maxTokens),
        bucket.tokens + elapsed * static_cast<double>(config_.refillRate));
    bucket.lastRefill = now;

    if (bucket.tokens >= 1.0) {
        bucket.tokens -= 1.0;
        return true;
    }

    return false;
}

bool RateLimiter::wouldAllow(const std::string& key) const {
    auto it = buckets_.find(key);
    if (it == buckets_.end()) return config_.maxTokens >= 1;
    double elapsed = std::chrono::duration<double>(
        std::chrono::steady_clock::now() - it->second.lastRefill).count();
    double tokens = std::min(
        static_cast<double>(config_.maxTokens),
        it->second.tokens + elapsed * static_cast<double>(config_.refillRate));
    return tokens >= 1.0;
}

int RateLimiter::retryAfterSeconds() const {
    if (config_.refillRate <= 0) return 1;
    return std::max(1, config_.maxTokens / config_.refillRate);
}

void RateLimiter::cleanup() {
    auto now = std::chrono::steady_clock::now();
    for (auto it = buckets_.begin(); it != buckets_.end(); ) {
        auto age = std::chrono::duration_cast<std::chrono::seconds>(
            now - it->second.lastRefill);
        if (age > std::chrono::seconds(config_.cleanupIntervalSeconds)) {
            it = buckets_.erase(it);
        } else {
            ++it;
        }
    }
}

} // namespace forge
