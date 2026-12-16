#pragma once

#include "../../util/Json.h"

#include <cstdint>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <unordered_map>

namespace forge {

class Database;

// This month's Claude spend, per user and in total, enforced in Forge (F-38, D-43).
//
// Budgets: every admin may spend caps.adminUsd a month, every other user caps.userUsd, and
// all users together never more than caps.totalUsd.
//
// Each Claude call reserves an estimated cost first (reserve) and settles to the real cost
// after (settle; 0 releases the hold when nothing was billed). A reservation is refused when
// the total ceiling (checked first) or the user's own budget would be passed counting what
// is already spent, what other calls in flight hold, and this estimate. So two workers near
// a limit can't both get through: the total passes the ceiling only if a call costs more
// than its estimate.
//
// Thread-safe: worker threads reserve and settle. The month is the server's local calendar
// month ("YYYY-MM" from localtime_r; the Forge box runs on America/Toronto); every budget
// starts again at 0 the first time the ledger is touched in a new month. Holds still in
// flight across the change settle into the new month.
//
// Persistence: workers may not touch the DB, so the event loop calls save() (via
// AssistantService's job hook) when dirty() and load() once at startup. The row is
// runtime_config key kRuntimeKey: {"month": "2026-12", "total_usd": 1.5,
// "users": {"1": 1.2, "7": 0.3}}. The PR 47 shape {"month", "spent_usd"} is read as the
// admin's spend (the lowest admin user id).
class SpendLedger {
public:
    using MonthFn = std::function<std::string()>;
    static constexpr const char* kRuntimeKey = "assistant_claude_spend";

    struct Caps {
        double adminUsd = 150.0;
        double userUsd = 10.0;
        double totalUsd = 200.0;
    };

    enum class Verdict { Ok, TotalCapReached, UserCapReached };

    explicit SpendLedger(Caps caps, MonthFn month = localMonth);

    // Hold `estimateUsd` for this user's call. On Ok, holdId names the hold for settle().
    Verdict reserve(int userId, bool isAdmin, double estimateUsd, std::uint64_t& holdId);
    // Drop the hold and add the real cost (0 when nothing was billed). Unknown ids are ignored.
    void settle(std::uint64_t holdId, double actualUsd);
    // Add a cost straight to a user's spend (no hold).
    void record(int userId, double usd);

    double capFor(bool isAdmin) const { return isAdmin ? caps_.adminUsd : caps_.userUsd; }
    const Caps& caps() const { return caps_; }

    struct Snapshot {
        std::string month;
        double totalUsd = 0.0;
        std::map<int, double> users;  // user id -> this month's spend
        double reservedUsd = 0.0;     // held by calls in flight
        Caps caps;
        double userSpent(int userId) const {
            auto it = users.find(userId);
            return it == users.end() ? 0.0 : it->second;
        }
    };
    Snapshot snapshot();

    JsonValue toJson();
    // Reads the current shape, or the old {"month", "spent_usd"} one as legacyAdminId's spend
    // (no user gets it when legacyAdminId is 0). Anything malformed is ignored.
    void fromJson(const JsonValue& j, int legacyAdminId = 0);
    // True when something changed since the last takeDirty().
    bool takeDirty();

    void load(Database& db);
    // Writes only when dirty. Event loop only.
    void save(Database& db);

    static std::string localMonth();

private:
    void rollLocked();  // reset when the month changed

    struct Hold {
        int userId = 0;
        double amount = 0.0;
    };

    mutable std::mutex mutex_;
    Caps caps_;
    MonthFn monthFn_;
    std::string month_;
    double totalUsd_ = 0.0;
    std::map<int, double> users_;
    std::unordered_map<std::uint64_t, Hold> holds_;
    std::unordered_map<int, double> reservedByUser_;
    double reservedUsd_ = 0.0;
    std::uint64_t nextHold_ = 1;
    bool dirty_ = false;
};

} // namespace forge
