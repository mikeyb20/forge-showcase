#pragma once

#include <cstdint>
#include <deque>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <vector>

namespace forge {

class Database;
class NotificationService;
class SchedulerService;

// ─── Login bursts (pure) ─────────────────────────────────────

struct LoginEvent {
    int64_t at = 0;   // epoch seconds
    std::string ip;
};

struct LoginBurst {
    bool alert = false;
    int failures = 0;              // failed logins inside the window
    int addresses = 0;             // distinct client IPs among them
    std::string topIp;             // the IP with the most failures
    int topCount = 0;
};

// Alert when `failures` within the last kBurstWindowSeconds reach kBurstThreshold
// and the last burst alert is at least kBurstCooldownSeconds old.
LoginBurst decideLoginBurst(int64_t now, const std::deque<LoginEvent>& failures,
                            int64_t lastBurstAlertAt);

// ─── New admin sign-ins (pure) ───────────────────────────────

// One login = one session family (migration 028). A refresh keeps the family,
// so the family's first row is the sign-in.
struct AdminFamily {
    std::string familyId;
    std::string username;
    int64_t startedAt = 0;   // epoch seconds of the family's oldest row still stored
    int userId = 0;
};

struct SecurityAlertState {
    int64_t since = 0;                    // families older than this are never reported
    int64_t lastBurstAlertAt = 0;
    std::set<std::string> seenFamilies;   // admin families already reported or skipped
    // T7: per admin user id, the client IPs of their sign-ins and when each was last seen.
    std::map<int, std::map<std::string, int64_t>> knownIps;
    bool operator==(const SecurityAlertState&) const = default;
};

// T7: a new admin sign-in alerts only from an address that admin hasn't signed in from in
// the last kKnownIpSeconds. An unknown IP (empty: the login route's record was lost, e.g.
// across a restart) always alerts. Either way the address is remembered (last seen = `at`).
// Returns whether to alert.
bool shouldAlertSignIn(SecurityAlertState& state, int userId, const std::string& ip, int64_t at);

// Drops remembered addresses last seen before now - kKnownIpSeconds, and admins left with none.
void pruneKnownIps(SecurityAlertState& state, int64_t now);

struct NewSignIns {
    std::vector<AdminFamily> report;     // alert for these
    SecurityAlertState next;
};

// A family not in seenFamilies is reported when it started at or after `since`.
// A family that started before `since` (present when alerts were switched on) is
// only marked seen. Families no longer in the table are dropped from the set, so
// it stays as small as the live admin sessions. A family whose first row was
// deleted while later rows live on is already in the set, so it is not re-reported.
NewSignIns diffAdminFamilies(const std::vector<AdminFamily>& current,
                             const SecurityAlertState& state);

// Security alerts for admins (in-app row + push, like BackupAlertService):
//  - a burst of failed logins (any accounts, any addresses)
//  - a new sign-in to an admin account from an address not seen for that admin in 30 days
// The login route feeds recordLoginFailure / recordLoginSuccess on the event loop
// (memory only, no DB); the scheduler job runs on the worker thread.
class SecurityAlertService {
public:
    static constexpr const char* kJobType = "security_alert_check";
    static constexpr const char* kNotificationType = "security";
    static constexpr const char* kStateKey = "security_alert_state";
    static constexpr const char* kTargetUrl = "/settings";
    static constexpr int kCheckIntervalSeconds = 60;
    static constexpr int64_t kBurstWindowSeconds = 10 * 60;
    static constexpr int kBurstThreshold = 20;
    static constexpr int64_t kBurstCooldownSeconds = 60 * 60;
    // A sign-in's client IP is matched to the session row created within this many seconds.
    static constexpr int64_t kSuccessMatchSeconds = 10;
    static constexpr size_t kMaxEvents = 5000;
    // T7: an admin's sign-in address stays familiar (no alert) this long after its last use.
    static constexpr int64_t kKnownIpSeconds = 30 * 86400;

    // timeZone: IANA name the alert times are written in (server.conf automation_timezone);
    // an unknown name falls back to UTC.
    SecurityAlertService(Database& db, NotificationService& notifications,
                         std::string timeZone = "America/Toronto");

    // "2026-12-15 09:41 EST" in the service's time zone (UTC when Postgres doesn't know it).
    std::string localTimeText(int64_t epoch);

    // Event-loop side: memory only, safe from any thread.
    void recordLoginFailure(const std::string& ip, int64_t now);
    void recordLoginSuccess(const std::string& ip, int64_t now);

    // One check at `now`. Worker-thread safe. Throws on DB errors.
    void runCheck(int64_t now);

    // Register the handler and queue the first run; re-queues itself every kCheckIntervalSeconds.
    void schedule(SchedulerService& scheduler);

    SecurityAlertState loadState();
    void saveState(const SecurityAlertState& state);

private:
    void notifyAdmins(const std::string& title, const std::string& body);
    std::string ipNear(int64_t at);

    Database& db_;
    NotificationService& notifications_;
    std::string timeZone_;
    std::mutex mu_;
    std::deque<LoginEvent> failures_;
    std::deque<LoginEvent> successes_;
};

} // namespace forge
