#pragma once

#include <algorithm>
#include <chrono>

namespace forge {

// Server-wide cap on Argon2 password checks (audit A-18 stopgap).
//
// Each check runs on the event-loop thread and holds every other request for its
// length (about 15 ms with Forge's Argon2id settings). Per-IP rate limits and the
// per-account lockout don't bound the total when many addresses try at once, so
// this token bucket does: at most `perSecond` checks a second (bursts up to the
// same), and past it the route answers 429 with Retry-After 1 before any hashing.
// That caps the share of the loop that password work can take until the checks
// move to a worker thread. 0 turns the cap off. Event-loop only: no locking.
class PasswordBudget {
public:
    using Clock = std::chrono::steady_clock;

    explicit PasswordBudget(int perSecond) : perSecond_(perSecond), tokens_(perSecond) {}

    bool enabled() const { return perSecond_ > 0; }

    // Takes one check from the bucket; false = over the cap, answer 429.
    bool take(Clock::time_point now = Clock::now()) {
        if (!enabled()) return true;
        if (started_) {
            const double secs = std::chrono::duration<double>(now - last_).count();
            if (secs > 0) tokens_ = std::min<double>(perSecond_, tokens_ + secs * perSecond_);
        }
        started_ = true;
        last_ = now;
        if (tokens_ < 1.0) return false;
        tokens_ -= 1.0;
        return true;
    }

private:
    int perSecond_;
    double tokens_;
    bool started_ = false;
    Clock::time_point last_{};
};

} // namespace forge
