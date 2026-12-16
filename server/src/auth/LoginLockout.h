#pragma once

#include <chrono>
#include <cstddef>
#include <string>
#include <unordered_map>

namespace forge {

// Per-account sign-in lockout with exponential backoff (public-Forge N5).
//
// The per-IP auth rate limiter stops one address hammering the login route; this
// stops slow guessing at one account from many addresses. After `threshold`
// failed tries in a row the key is locked for baseSeconds, and every further
// failure doubles the lock up to maxSeconds. A success clears the key; a key with
// no failure for resetSeconds starts again from zero.
//
// Not a RateLimiter: a token bucket refills at whole tokens per second and has
// no backoff, which is the wrong shape for "5 tries, then 30 s, 60 s, 2 min...".
//
// Keys are chosen by the caller. AuthService signs in with "id:<user id>@<client IP>"
// for a known account and "name:<lowercased identifier>@<client IP>" for an unknown
// one (so a locked unknown name looks the same from outside as a locked real
// account, and one address can't lock the owner out from another: audit S-05);
// "code:<user id>" counts wrong two-step codes and "confirm:<user id>" wrong
// password re-checks. AccountCeiling is the per-account backstop over every IP.
// Event-loop only, like RateLimiter: no locking.
class LoginLockout {
public:
    using Clock = std::chrono::steady_clock;

    struct Config {
        int threshold = 5;       // failures before the first lock; 0 turns lockout off
        int baseSeconds = 30;    // first lock
        int maxSeconds = 900;    // cap on the doubling
        int resetSeconds = 3600; // failures older than this are forgotten
        size_t maxEntries = 10000;
    };

    explicit LoginLockout(Config config);

    bool enabled() const { return config_.threshold > 0; }

    // Seconds left on the key's lock (rounded up), 0 when it may try now.
    int lockedFor(const std::string& key, Clock::time_point now = Clock::now()) const;

    // Count one failure. Returns the lock now in force in seconds (0 while under the
    // threshold). `always` tracks the key even when the table is full (known accounts);
    // otherwise a full table that cleanup can't shrink skips the key.
    int recordFailure(const std::string& key, bool always = false,
                      Clock::time_point now = Clock::now());

    // A successful sign-in clears the key.
    void recordSuccess(const std::string& key);

    // Drop keys that are unlocked and whose last failure is older than resetSeconds.
    void cleanup(Clock::time_point now = Clock::now());

    size_t size() const { return entries_.size(); }

private:
    struct Entry {
        int failures = 0;
        Clock::time_point lastFailure;
        Clock::time_point lockedUntil;
    };

    int lockSecondsFor(int failures) const;

    Config config_;
    std::unordered_map<std::string, Entry> entries_;
};

} // namespace forge
