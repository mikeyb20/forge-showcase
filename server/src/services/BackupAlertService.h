#pragma once

#include <cstdint>
#include <optional>
#include <string>

namespace forge {

class Database;
class NotificationService;
class SchedulerService;

// Persisted between runs (runtime_config key kStateKey) so a restart never
// re-sends an alert that already went out.
struct BackupAlertState {
    bool alerted = false;          // a "backup overdue" alert is outstanding
    int64_t alertedAt = 0;         // epoch seconds of the last overdue alert
    bool operator==(const BackupAlertState&) const = default;
};

enum class BackupAlertAction { None, SendStale, SendRecovered };

struct BackupAlertDecision {
    BackupAlertAction action = BackupAlertAction::None;
    BackupAlertState next;
};

// Pure decision logic for the hourly backup check.
//  - stale = no recorded backup, or the last one is more than kStaleAfterSeconds old
//  - stale and not yet alerted            -> SendStale
//  - stale, alerted >= kRealertAfterSeconds ago -> SendStale again (daily reminder)
//  - fresh after an alert                 -> SendRecovered, state cleared
//  - otherwise                            -> None, state unchanged
BackupAlertDecision decideBackupAlert(int64_t now, std::optional<int64_t> lastBackupAt,
                                      const BackupAlertState& state);

// Hourly scheduler job: alerts every admin (in-app row + push) when the nightly
// backup is overdue. Handlers run on the scheduler WORKER thread, so delivery
// goes through NotificationService::createScheduled (no WebSocket state).
class BackupAlertService {
public:
    static constexpr const char* kJobType = "backup_alert_check";
    static constexpr const char* kNotificationType = "backup_status";
    static constexpr const char* kStateKey = "backup_alert_state";
    // Opens the dashboard, where the System Stats widget shows the backup age.
    static constexpr const char* kTargetUrl = "/";
    static constexpr int kCheckIntervalSeconds = 3600;
    // Same 26 h limit as BACKUP_STALE_HOURS (frontend/src/components/dashboard/
    // backupStatus.ts) and scripts/outage-drill.sh.
    static constexpr int64_t kStaleAfterSeconds = 26 * 3600;
    static constexpr int64_t kRealertAfterSeconds = 24 * 3600;

    BackupAlertService(Database& db, NotificationService& notifications,
                       std::string backupStatusPath);

    // One check at `now` (epoch seconds): read the backup timestamp, decide,
    // notify admins, persist the new state. Worker-thread safe. Throws on DB errors.
    void runCheck(int64_t now);

    // Register the job handler and queue the first run (one minute out). The
    // handler re-queues itself every kCheckIntervalSeconds; the dedupe key keeps
    // a single pending run across restarts.
    void schedule(SchedulerService& scheduler);

    BackupAlertState loadState();
    void saveState(const BackupAlertState& state);

private:
    void notifyAdmins(const std::string& title, const std::string& body);

    Database& db_;
    NotificationService& notifications_;
    std::string backupStatusPath_;
};

} // namespace forge
