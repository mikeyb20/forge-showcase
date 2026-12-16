#pragma once

#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace forge {

class Config;
class Database;
class GitHubService;
class NoteService;
class NotificationService;
class SchedulerService;

// server.conf keys (docs/spec/03-technical.md, "Automation import"). An empty
// automation_repo turns the import off.
struct AutomationImportConfig {
    std::string repo;                   // "owner/name"
    std::string branch = "main";
    std::string path = "outputs";
    std::vector<std::string> kinds{"brief", "weekend-brief"};  // D-22
    std::string ownerUsername;          // D-24: the admin account that owns reports
    int backfillDays = 30;
    std::vector<std::string> checkTimes{"05:20", "07:20", "09:20", "10:20", "12:20"};  // D-25
    std::string timezone = "America/Toronto";

    static AutomationImportConfig fromConfig(const Config& config);
    bool enabled() const { return !repo.empty(); }
    // Empty when valid, else what is wrong (in words for the log). Does not
    // check the timezone against Postgres; the service does that.
    std::string validate() const;
    // Changes whenever a setting that decides which files are imported changes,
    // so a remembered tree SHA is not trusted across a config change.
    std::string fingerprint() const;
};

// What one check found. A check that runs out of its work budget is
// `complete = false` and goes on in a follow-up run.
struct AutomationImportResult {
    int created = 0;            // in this run
    int updated = 0;
    int unchanged = 0;
    int skippedTooLarge = 0;
    int createdInCheck = 0;     // created over every run of this check so far
    bool treeUnchanged = false; // the listing matched the last complete check
    bool complete = true;
    std::string outputsSha;     // SHA of the folder's tree in this listing
    std::vector<std::string> createdTitles;
    std::vector<std::string> skippedFiles;

    JsonValue toJson() const;
};

// Carried between runs in the scheduler payload (and kept in memory), so a
// quiet check is one GitHub request even after a restart.
struct AutomationImportState {
    std::string outputsSha;     // folder tree SHA of the last complete check
    std::string fingerprint;    // config fingerprint that SHA belongs to
    int createdInCheck = 0;     // carried into a follow-up of an unfinished check

    JsonValue toJson() const;
    static AutomationImportState fromJson(const JsonValue& j);
};

// Imports automation output (daily and weekend briefs) from a GitHub repo as
// report notes owned by the configured admin (F-10, F-11). Runs on the
// scheduler worker at the configured clock times, and on demand from the admin
// "Check now" endpoint. One run at a time.
class AutomationImportService {
public:
    static constexpr const char* kJobType = "automation_import";
    static constexpr const char* kFollowupDedupe = "automation_import_followup";
    static constexpr const char* kNotificationType = "automation_report";
    static constexpr const char* kStatusKey = "automation_import_status";
    static constexpr const char* kTargetUrl = "/notes?kind=report";
    static constexpr const char* kSourcePrefix = "automation:";
    // NF-04: stop starting GitHub calls after this much work; each call has the
    // HttpClient's 10 s timeout, so a run holds the scheduler worker for at
    // most about 30 s (AC-48).
    static constexpr int kWorkBudgetSeconds = 20;
    static constexpr int kHttpTimeoutSeconds = 10;
    // D-29: checkNow() runs on the caller's thread, so it gets a much smaller
    // budget and GitHub timeout; whatever is left goes to the scheduler. Since fix
    // list 32 the route uses queueCheckNow() instead (scheduler, normal budget).
    static constexpr int kCheckNowBudgetSeconds = 3;
    static constexpr int kCheckNowHttpTimeoutSeconds = 5;
    // A failed scheduled check is retried this long after, then by the
    // scheduler's own backoff (3 attempts in all).
    static constexpr int kRetryDelaySeconds = 300;

    using Clock = std::function<std::chrono::steady_clock::time_point()>;

    AutomationImportService(Database& db, NoteService& notes, GitHubService& github,
                            NotificationService& notifications, AutomationImportConfig config,
                            Clock clock = nullptr);

    // One run of a check. Owns the run lock: if another run holds it, returns
    // Conflict. Writes the outcome to runtime_config (kStatusKey) so a failure
    // is visible to the admin (AC-45). `today` (YYYY-MM-DD in the configured
    // zone) is for tests; empty = ask Postgres.
    // budgetSeconds / httpTimeoutSeconds <= 0 mean the scheduler values.
    SvcResult<AutomationImportResult> runCheck(const std::string& today = "",
                                               int budgetSeconds = 0,
                                               int httpTimeoutSeconds = 0);

    // Check now (AC-59): run a check here with the Check now budget and
    // timeout, and if it ran out of budget, queue a follow-up run to finish it.
    // Runs on the caller's thread; the route uses queueCheckNow instead.
    SvcResult<AutomationImportResult> checkNow(SchedulerService& scheduler,
                                               const std::string& today = "");

    // Fix list 32: Check now from the route. Queues one check on the scheduler worker
    // (never GitHub on the event loop) and wakes it. Answers pendingJson("checking") plus
    // "previous_run_at": the status's last_run_at before this check (null if none). The
    // client reads the status (GET /api/v1/admin/config, kStatusKey) until last_run_at
    // changes; that status holds the result or the error.
    SvcResult<JsonValue> queueCheckNow(SchedulerService& scheduler);
    static constexpr const char* kNowDedupe = "automation_import_now";

    // Register the job handler and queue the next scheduled check, plus one
    // check a minute after start. Returns false (and schedules nothing) when
    // the configured timezone is unknown to Postgres.
    bool schedule(SchedulerService& scheduler);

    // Next configured check time strictly after nowEpoch, as an ISO-8601 UTC
    // timestamp. Computed in Postgres so daylight saving is right.
    std::optional<std::string> nextCheckTime(int64_t nowEpoch);

    AutomationImportState state() const;
    void setState(const AutomationImportState& s);

    // For tests: shrink or grow the scheduled work budget.
    void setWorkBudgetSeconds(int s) { workBudgetSeconds_ = s; }

    // "brief-2026-12-07.md" with kinds {"brief"} -> {"brief", "2026-12-07"}.
    // Kind is matched in full: "weekend-brief-..." is not a "brief".
    static std::optional<std::pair<std::string, std::string>> matchFileName(
        const std::string& fileName, const std::vector<std::string>& kinds);
    // First "# " heading, else the file name; cut to fit notes.title on a
    // UTF-8 character boundary.
    static std::string titleFor(const std::string& markdown, const std::string& fileName);

private:
    SvcResult<AutomationImportResult> runLocked(const std::string& today, int budgetSeconds,
                                                int httpTimeoutSeconds);
    std::optional<int> resolveOwnerId();
    void writeStatus(bool ok, const std::string& error, const AutomationImportResult* result);
    void notifyOwner(int ownerId, const AutomationImportResult& result);
    bool queueFollowup(SchedulerService& scheduler, int delaySeconds, int maxAttempts);
    void queueNextScheduled(SchedulerService& scheduler);

    Database& db_;
    NoteService& notes_;
    GitHubService& github_;
    NotificationService& notifications_;
    AutomationImportConfig config_;
    Clock clock_;
    int workBudgetSeconds_ = kWorkBudgetSeconds;

    mutable std::mutex stateMutex_;
    AutomationImportState state_;
    std::mutex runMutex_;
    std::set<std::string> loggedSkips_;  // guarded by runMutex_
};

} // namespace forge
