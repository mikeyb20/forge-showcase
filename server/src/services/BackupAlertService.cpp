#include "BackupAlertService.h"

#include "NotificationService.h"
#include "SchedulerService.h"
#include "SystemStatsService.h"
#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/Json.h"
#include "../util/Logger.h"

#include <ctime>

namespace forge {

BackupAlertDecision decideBackupAlert(int64_t now, std::optional<int64_t> lastBackupAt,
                                      const BackupAlertState& state) {
    const bool stale = !lastBackupAt ||
                       now - *lastBackupAt > BackupAlertService::kStaleAfterSeconds;
    if (stale) {
        const bool due = !state.alerted ||
                         now - state.alertedAt >= BackupAlertService::kRealertAfterSeconds;
        if (due) return {BackupAlertAction::SendStale, BackupAlertState{true, now}};
        return {BackupAlertAction::None, state};
    }
    if (state.alerted) return {BackupAlertAction::SendRecovered, BackupAlertState{}};
    return {BackupAlertAction::None, state};
}

BackupAlertService::BackupAlertService(Database& db, NotificationService& notifications,
                                       std::string backupStatusPath)
    : db_(db)
    , notifications_(notifications)
    , backupStatusPath_(std::move(backupStatusPath)) {}

BackupAlertState BackupAlertService::loadState() {
    auto row = db_.queryOne("SELECT value FROM runtime_config WHERE key = $1", {kStateKey});
    if (!row) return {};
    try {
        auto j = Json::parse(row->get("value"));
        BackupAlertState st;
        st.alerted = j.value("alerted", false);
        st.alertedAt = j.value("alerted_at", static_cast<int64_t>(0));
        return st;
    } catch (const std::exception&) {
        Logger::warn("general", "Backup alert state unreadable; starting fresh", {});
        return {};
    }
}

void BackupAlertService::saveState(const BackupAlertState& state) {
    JsonValue j = JsonValue::object();
    j["alerted"] = state.alerted;
    j["alerted_at"] = state.alertedAt;
    db_.execute(
        "INSERT INTO runtime_config (key, value, updated_at) VALUES ($1, $2, NOW()) "
        "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = NULL",
        {kStateKey, Json::serialize(j)});
}

void BackupAlertService::notifyAdmins(const std::string& title, const std::string& body) {
    auto admins = db_.query("SELECT id FROM users WHERE role = 'admin' ORDER BY id", {});
    for (const auto& row : admins) {
        notifications_.createScheduled(row.getInt("id"), kNotificationType, title, body,
                                       kTargetUrl);
    }
    Logger::info("general", "Backup alert sent",
                 {{"title", title}, {"admins", static_cast<int>(admins.size())}});
}

void BackupAlertService::runCheck(int64_t now) {
    auto lastText = SystemStatsService::readBackupTimestamp(backupStatusPath_);
    std::optional<int64_t> lastAt = lastText ? pgToEpochSeconds(*lastText) : std::nullopt;

    const BackupAlertState state = loadState();
    const BackupAlertDecision d = decideBackupAlert(now, lastAt, state);

    if (d.action == BackupAlertAction::SendStale) {
        std::string body = "No successful backup has been recorded.";
        if (lastAt) {
            body = "Last successful backup: " + *lastText + " (" +
                   std::to_string((now - *lastAt) / 3600) + " h ago).";
        }
        notifyAdmins("Forge backup is overdue", body);
    } else if (d.action == BackupAlertAction::SendRecovered) {
        notifyAdmins("Forge backup is back to normal",
                     "Last successful backup: " + *lastText + ".");
    }
    if (!(d.next == state)) saveState(d.next);
}

void BackupAlertService::schedule(SchedulerService& scheduler) {
    scheduler.registerHandler(
        kJobType, [this, &scheduler](const JsonValue&) -> Result<void> {
            // Queue the next run first so the hourly chain survives a failed check.
            auto next = scheduler.enqueueIn(kJobType, JsonValue::object(),
                                            kCheckIntervalSeconds, 1, kJobType);
            if (!next.isOk()) {
                Logger::warn("general", "Backup alert check not re-queued",
                             {{"error", next.error()}});
            }
            try {
                runCheck(static_cast<int64_t>(std::time(nullptr)));
            } catch (const std::exception& e) {
                Logger::warn("general", "Backup alert check failed",
                             {{"error", std::string(e.what())}});
            }
            // Always done: a scheduler retry would turn this job back to pending
            // and clash with the next run's dedupe key; the next hour retries.
            return Result<void>::ok();
        });
    auto first = scheduler.enqueueIn(kJobType, JsonValue::object(), 60, 1, kJobType);
    if (!first.isOk()) {
        Logger::warn("general", "Backup alert check not scheduled", {{"error", first.error()}});
    }
}

} // namespace forge
