#include "LoginLockout.h"

#include <algorithm>

namespace forge {

LoginLockout::LoginLockout(Config config) : config_(config) {
    config_.baseSeconds = std::max(1, config_.baseSeconds);
    config_.maxSeconds = std::max(config_.baseSeconds, config_.maxSeconds);
    config_.resetSeconds = std::max(1, config_.resetSeconds);
}

int LoginLockout::lockSecondsFor(int failures) const {
    if (failures < config_.threshold) return 0;
    int doublings = failures - config_.threshold;
    long long seconds = config_.baseSeconds;
    for (int i = 0; i < doublings && seconds < config_.maxSeconds; ++i) seconds *= 2;
    return static_cast<int>(std::min<long long>(seconds, config_.maxSeconds));
}

int LoginLockout::lockedFor(const std::string& key, Clock::time_point now) const {
    if (!enabled()) return 0;
    auto it = entries_.find(key);
    if (it == entries_.end() || it->second.lockedUntil <= now) return 0;
    auto left = std::chrono::duration_cast<std::chrono::milliseconds>(
        it->second.lockedUntil - now).count();
    return static_cast<int>((left + 999) / 1000);
}

int LoginLockout::recordFailure(const std::string& key, bool always, Clock::time_point now) {
    if (!enabled()) return 0;
    auto it = entries_.find(key);
    if (it == entries_.end()) {
        if (entries_.size() >= config_.maxEntries) {
            cleanup(now);
            if (entries_.size() >= config_.maxEntries && !always) return 0;
        }
        it = entries_.emplace(key, Entry{}).first;
    }
    Entry& e = it->second;
    if (e.failures > 0 && now - e.lastFailure > std::chrono::seconds(config_.resetSeconds)) {
        e.failures = 0;
    }
    e.failures += 1;
    e.lastFailure = now;
    int lock = lockSecondsFor(e.failures);
    if (lock > 0) e.lockedUntil = now + std::chrono::seconds(lock);
    return lock;
}

void LoginLockout::recordSuccess(const std::string& key) {
    entries_.erase(key);
}

void LoginLockout::cleanup(Clock::time_point now) {
    const auto reset = std::chrono::seconds(config_.resetSeconds);
    for (auto it = entries_.begin(); it != entries_.end();) {
        const Entry& e = it->second;
        if (e.lockedUntil <= now && now - e.lastFailure > reset) {
            it = entries_.erase(it);
        } else {
            ++it;
        }
    }
}

} // namespace forge
