#include "AccountCeiling.h"

#include <algorithm>

namespace forge {

AccountCeiling::AccountCeiling(Config config) : config_(config) {
    config_.windowSeconds = std::max(1, config_.windowSeconds);
    config_.delaySeconds = std::max(0, config_.delaySeconds);
}

int AccountCeiling::liveFailures(const Entry& e, Clock::time_point now) const {
    const auto from = now - std::chrono::seconds(config_.windowSeconds);
    return static_cast<int>(std::count_if(e.failures.begin(), e.failures.end(),
                                          [from](Clock::time_point t) { return t > from; }));
}

void AccountCeiling::prune(Entry& e, Clock::time_point now) const {
    const auto from = now - std::chrono::seconds(config_.windowSeconds);
    while (!e.failures.empty() && e.failures.front() <= from) e.failures.pop_front();
}

bool AccountCeiling::over(const std::string& key, Clock::time_point now) const {
    if (!enabled()) return false;
    auto it = entries_.find(key);
    return it != entries_.end() && liveFailures(it->second, now) > config_.threshold;
}

int AccountCeiling::waitFor(const std::string& key, Clock::time_point now) const {
    if (!over(key, now)) return 0;
    const Entry& e = entries_.at(key);
    const auto next = e.lastTry + std::chrono::seconds(config_.delaySeconds);
    if (e.lastTry == Clock::time_point{} || next <= now) return 0;
    auto left = std::chrono::duration_cast<std::chrono::milliseconds>(next - now).count();
    return static_cast<int>((left + 999) / 1000);
}

void AccountCeiling::recordTry(const std::string& key, Clock::time_point now) {
    auto it = entries_.find(key);
    if (it != entries_.end()) it->second.lastTry = now;
}

void AccountCeiling::recordFailure(const std::string& key, Clock::time_point now) {
    if (!enabled()) return;
    auto it = entries_.find(key);
    if (it == entries_.end()) {
        if (entries_.size() >= config_.maxEntries) {
            cleanup(now);
            if (entries_.size() >= config_.maxEntries) return;
        }
        it = entries_.emplace(key, Entry{}).first;
    }
    Entry& e = it->second;
    prune(e, now);
    e.failures.push_back(now);
    // Only "more than threshold" matters, so the deque never grows past threshold + 1.
    while (e.failures.size() > static_cast<size_t>(config_.threshold) + 1) e.failures.pop_front();
}

void AccountCeiling::cleanup(Clock::time_point now) {
    for (auto it = entries_.begin(); it != entries_.end();) {
        prune(it->second, now);
        if (it->second.failures.empty()) {
            it = entries_.erase(it);
        } else {
            ++it;
        }
    }
}

} // namespace forge
