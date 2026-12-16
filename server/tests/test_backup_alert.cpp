#include <catch2/catch_test_macros.hpp>

#include <ctime>
#include <filesystem>
#include <fstream>
#include <memory>
#include <optional>
#include <string>

#include "db/Database.h"
#include "services/BackupAlertService.h"
#include "services/NotificationService.h"
#include "services/SchedulerService.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

constexpr int64_t H = 3600;
constexpr int64_t kNow = 1'800'000'000;  // fixed clock for the pure function
const BackupAlertState kNone{};

BackupAlertDecision decide(std::optional<int64_t> lastBackup, BackupAlertState st = {}) {
    return decideBackupAlert(kNow, lastBackup, st);
}

}  // namespace

// ─── decideBackupAlert (pure) ────────────────────────────────

TEST_CASE("Backup alert: fresh backup, nothing outstanding -> nothing", "[backup_alert]") {
    auto d = decide(kNow - 2 * H);
    CHECK(d.action == BackupAlertAction::None);
    CHECK(d.next == kNone);
}

TEST_CASE("Backup alert: never backed up -> stale alert", "[backup_alert]") {
    auto d = decide(std::nullopt);
    CHECK(d.action == BackupAlertAction::SendStale);
    CHECK(d.next == BackupAlertState{true, kNow});
}

TEST_CASE("Backup alert: 26 h boundary is exclusive", "[backup_alert]") {
    CHECK(decide(kNow - 26 * H).action == BackupAlertAction::None);
    CHECK(decide(kNow - 26 * H - 1).action == BackupAlertAction::SendStale);
}

TEST_CASE("Backup alert: already alerted -> no hourly repeat", "[backup_alert]") {
    BackupAlertState alerted{true, kNow - 1 * H};
    auto d = decide(kNow - 30 * H, alerted);
    CHECK(d.action == BackupAlertAction::None);
    CHECK(d.next == alerted);

    // Still nothing just before the 24 h reminder is due.
    BackupAlertState almost{true, kNow - 24 * H + 1};
    CHECK(decide(std::nullopt, almost).action == BackupAlertAction::None);
}

TEST_CASE("Backup alert: still stale 24 h after the alert -> daily reminder", "[backup_alert]") {
    auto d = decide(kNow - 50 * H, BackupAlertState{true, kNow - 24 * H});
    CHECK(d.action == BackupAlertAction::SendStale);
    CHECK(d.next == BackupAlertState{true, kNow});
}

TEST_CASE("Backup alert: fresh again after an alert -> one recovery notice", "[backup_alert]") {
    auto d = decide(kNow - 1 * H, BackupAlertState{true, kNow - 5 * H});
    CHECK(d.action == BackupAlertAction::SendRecovered);
    CHECK(d.next == kNone);
    // The next run sees the cleared state and stays quiet.
    CHECK(decide(kNow - 1 * H, d.next).action == BackupAlertAction::None);
}

TEST_CASE("Backup alert: backup timestamp in the future counts as fresh", "[backup_alert]") {
    CHECK(decide(kNow + 10 * H).action == BackupAlertAction::None);
    CHECK(decide(kNow + 10 * H, BackupAlertState{true, kNow - H}).action ==
          BackupAlertAction::SendRecovered);
}

TEST_CASE("Backup alert: hourly simulation over four days", "[backup_alert]") {
    // One backup at hour 3, then none until hour 80.
    const int64_t start = kNow;
    auto lastBackupAt = [&](int64_t hour) -> std::optional<int64_t> {
        if (hour >= 80) return start + 80 * H;
        return start + 3 * H;
    };
    BackupAlertState st;
    std::vector<std::pair<int64_t, BackupAlertAction>> sent;
    for (int64_t hour = 4; hour <= 96; ++hour) {
        auto d = decideBackupAlert(start + hour * H, lastBackupAt(hour), st);
        if (d.action != BackupAlertAction::None) sent.emplace_back(hour, d.action);
        st = d.next;
    }
    // Stale from hour 30 (> 26 h after hour 3), a reminder every 24 h while it
    // stays stale, then one recovery notice when the hour-80 backup is seen.
    REQUIRE(sent.size() == 4);
    CHECK(sent[0] == std::make_pair(int64_t{30}, BackupAlertAction::SendStale));
    CHECK(sent[1] == std::make_pair(int64_t{54}, BackupAlertAction::SendStale));
    CHECK(sent[2] == std::make_pair(int64_t{78}, BackupAlertAction::SendStale));
    CHECK(sent[3] == std::make_pair(int64_t{80}, BackupAlertAction::SendRecovered));
    CHECK(st == kNone);
}

// ─── Scheduler job (integration, real DB) ────────────────────

namespace {

std::string isoUtc(int64_t epoch) {
    std::time_t t = static_cast<std::time_t>(epoch);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[40];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S+00:00", &tm);
    return buf;
}

struct BackupAlertFixture {
    Database db{makeTestDbConfig(2)};
    std::string backupFile = "/tmp/forge_test_backup_last_success";
    int admin1 = 0, admin2 = 0, member = 0;

    BackupAlertFixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        admin1 = mkUser("_bkalert_admin1", "admin");
        admin2 = mkUser("_bkalert_admin2", "admin");
        member = mkUser("_bkalert_member", "member");
    }
    ~BackupAlertFixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }

    void cleanup() {
        db.execute("DELETE FROM notifications WHERE type = $1",
                   {BackupAlertService::kNotificationType});
        db.execute("DELETE FROM users WHERE username LIKE '\\_bkalert\\_%'", {});
        db.execute("DELETE FROM runtime_config WHERE key = $1", {BackupAlertService::kStateKey});
        db.execute("DELETE FROM scheduled_jobs WHERE job_type = $1",
                   {BackupAlertService::kJobType});
        std::filesystem::remove(backupFile);
    }

    int mkUser(const std::string& name, const std::string& role) {
        return db.queryOne(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ($1, $2, 'x', $3) RETURNING id",
            {name, name + "@test.local", role})->getInt("id");
    }

    void writeBackup(int64_t epoch) {
        std::ofstream f(backupFile, std::ios::trunc);
        f << isoUtc(epoch) << "\n";
    }

    int64_t count(int userId, const std::string& title) {
        return db.queryOne(
            "SELECT COUNT(*) AS c FROM notifications WHERE user_id = $1 AND type = $2 "
            "AND title = $3",
            {std::to_string(userId), BackupAlertService::kNotificationType, title})
            ->getInt64("c");
    }

    int64_t nonAdminRows() {
        return db.queryOne(
            "SELECT COUNT(*) AS c FROM notifications n JOIN users u ON u.id = n.user_id "
            "WHERE n.type = $1 AND u.role <> 'admin'",
            {BackupAlertService::kNotificationType})->getInt64("c");
    }

    // Make the pending check due now and let the scheduler run it.
    void runJobNow(SchedulerService& sched) {
        REQUIRE(sched.enqueueIn(BackupAlertService::kJobType, JsonValue::object(), -1, 1,
                                BackupAlertService::kJobType).isOk());
        sched.runDueJobs(50);
    }
};

}  // namespace

TEST_CASE("Backup alert job: admins (only) are notified once, then on recovery",
          "[backup_alert][backup_alert_integration]") {
    BackupAlertFixture f;
    NotificationService ns(f.db);
    BackupAlertService svc(f.db, ns, f.backupFile);
    SchedulerService sched(f.db, /*tickSeconds=*/86400, /*batchLimit=*/50);
    svc.schedule(sched);

    // schedule() queued exactly one pending run.
    auto pending = [&] {
        return f.db.queryOne("SELECT COUNT(*) AS c FROM scheduled_jobs "
                             "WHERE job_type = $1 AND status = 'pending'",
                             {BackupAlertService::kJobType})->getInt64("c");
    };
    REQUIRE(pending() == 1);

    const int64_t now = static_cast<int64_t>(std::time(nullptr));
    const std::string overdue = "Forge backup is overdue";
    const std::string normal = "Forge backup is back to normal";

    // Last backup 30 h ago -> overdue alert to every admin, nobody else.
    f.writeBackup(now - 30 * H);
    f.runJobNow(sched);
    CHECK(f.count(f.admin1, overdue) == 1);
    CHECK(f.count(f.admin2, overdue) == 1);
    CHECK(f.count(f.member, overdue) == 0);
    CHECK(f.nonAdminRows() == 0);
    auto body = f.db.queryOne("SELECT body, target_url FROM notifications WHERE user_id = $1 "
                              "AND type = $2",
                              {std::to_string(f.admin1), BackupAlertService::kNotificationType});
    CHECK(body->get("body").find("Last successful backup: " + isoUtc(now - 30 * H)) == 0);
    CHECK(body->get("target_url") == "/");
    // The job re-queued itself for the next hour.
    CHECK(pending() == 1);
    CHECK(svc.loadState().alerted);

    // Next hour, still stale: no repeat (state is persisted in the DB, so a new
    // service instance, as after a restart, sees it too).
    BackupAlertService afterRestart(f.db, ns, f.backupFile);
    afterRestart.runCheck(now + H);
    f.runJobNow(sched);
    CHECK(f.count(f.admin1, overdue) == 1);

    // A new backup lands -> one "back to normal" notice.
    f.writeBackup(now - 60);
    f.runJobNow(sched);
    f.runJobNow(sched);
    CHECK(f.count(f.admin1, normal) == 1);
    CHECK(f.count(f.admin2, normal) == 1);
    CHECK(f.count(f.member, normal) == 0);
    CHECK(f.nonAdminRows() == 0);
    CHECK_FALSE(svc.loadState().alerted);
}

TEST_CASE("Backup alert job: missing status file alerts with 'never'",
          "[backup_alert][backup_alert_integration]") {
    BackupAlertFixture f;
    NotificationService ns(f.db);
    BackupAlertService svc(f.db, ns, f.backupFile);

    svc.runCheck(static_cast<int64_t>(std::time(nullptr)));
    auto row = f.db.queryOne("SELECT title, body FROM notifications WHERE user_id = $1 "
                             "AND type = $2",
                             {std::to_string(f.admin1), BackupAlertService::kNotificationType});
    REQUIRE(row);
    CHECK(row->get("title") == "Forge backup is overdue");
    CHECK(row->get("body") == "No successful backup has been recorded.");
}
