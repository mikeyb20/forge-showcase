#pragma once

#include <chrono>
#include <cstddef>
#include <deque>
#include <string>
#include <unordered_map>

namespace forge {

// Per-account ceiling on failed sign-ins from every address together (audit S-05).
//
// LoginLockout locks one account at one client IP, so a stranger's wrong passwords
// can't lock the owner out from his own phone. This is the backstop against many
// addresses guessing at one account: past `threshold` failures inside `windowSeconds`
// the account is "over the ceiling". AuthService then lets an account with two-step
// on through only with a right password AND a code (as always, never locked), and
// slows an account without two-step to one try per `delaySeconds` (429 with
// Retry-After in between) instead of locking it.
//
// Event-loop only, like LoginLockout: no locking.
class AccountCeiling {
public:
    using Clock = std::chrono::steady_clock;

    struct Config {
        int threshold = 50;       // failures in the window; 0 turns the ceiling off
        int windowSeconds = 900;  // 15 minutes
        int delaySeconds = 60;    // one try per this while over, without two-step
        size_t maxEntries = 10000;
    };

    explicit AccountCeiling(Config config);

    bool enabled() const { return config_.threshold > 0; }

    // More than `threshold` failures in the last window.
    bool over(const std::string& key, Clock::time_point now = Clock::now()) const;

    // Over the ceiling and the last try was under delaySeconds ago: seconds to wait
    // (rounded up). 0 = may try now.
    int waitFor(const std::string& key, Clock::time_point now = Clock::now()) const;

    // A try that is going ahead while over the ceiling starts the next delay.
    void recordTry(const std::string& key, Clock::time_point now = Clock::now());

    void recordFailure(const std::string& key, Clock::time_point now = Clock::now());

    // Drop keys with no failure inside the window.
    void cleanup(Clock::time_point now = Clock::now());

    size_t size() const { return entries_.size(); }

private:
    struct Entry {
        std::deque<Clock::time_point> failures;  // newest at the back, at most threshold+1
        Clock::time_point lastTry{};
    };
    void prune(Entry& e, Clock::time_point now) const;
    int liveFailures(const Entry& e, Clock::time_point now) const;

    Config config_;
    std::unordered_map<std::string, Entry> entries_;
};

} // namespace forge
