#include <catch2/catch_test_macros.hpp>

#include <ctime>
#include <deque>
#include <map>
#include <string>
#include <vector>

#include "db/Database.h"
#include "services/NotificationService.h"
#include "services/SchedulerService.h"
#include "services/SecurityAlertService.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

constexpr int64_t kNow = 1'800'000'000;

std::deque<LoginEvent> failures(int n, const std::string& ip, int64_t at) {
    std::deque<LoginEvent> q;
    for (int i = 0; i < n; ++i) q.push_back({at, ip});
    return q;
}

}  // namespace

// ─── decideLoginBurst (pure) ─────────────────────────────────

TEST_CASE("Security alert: 19 failures is below the burst threshold", "[security_alert]") {
    auto b = decideLoginBurst(kNow, failures(19, "203.0.113.5", kNow - 60), 0);
    CHECK_FALSE(b.alert);
    CHECK(b.failures == 19);
}

TEST_CASE("Security alert: 20 failures in 10 min alert, with the top address", "[security_alert]") {
    auto q = failures(15, "203.0.113.5", kNow - 60);
    for (auto& e : failures(5, "198.51.100.7", kNow - 30)) q.push_back(e);
    auto b = decideLoginBurst(kNow, q, 0);
    CHECK(b.alert);
    CHECK(b.failures == 20);
    CHECK(b.addresses == 2);
    CHECK(b.topIp == "203.0.113.5");
    CHECK(b.topCount == 15);
}

TEST_CASE("Security alert: failures older than the window do not count", "[security_alert]") {
    auto q = failures(10, "203.0.113.5", kNow - SecurityAlertService::kBurstWindowSeconds);
    for (auto& e : failures(10, "203.0.113.5", kNow - 5)) q.push_back(e);
    auto b = decideLoginBurst(kNow, q, 0);
    CHECK(b.failures == 10);
    CHECK_FALSE(b.alert);
}

TEST_CASE("Security alert: one burst alert per hour", "[security_alert]") {
    auto q = failures(50, "203.0.113.5", kNow - 10);
    CHECK_FALSE(decideLoginBurst(kNow, q, kNow - 59 * 60).alert);
    CHECK(decideLoginBurst(kNow, q, kNow - 60 * 60).alert);
}

// ─── diffAdminFamilies (pure) ────────────────────────────────

TEST_CASE("Security alert: sessions present when alerts start are not reported",
          "[security_alert]") {
    SecurityAlertState st;
    st.since = kNow;
    auto d = diffAdminFamilies({{"fam-old", "admin", kNow - 3600}}, st);
    CHECK(d.report.empty());
    CHECK(d.next.seenFamilies.count("fam-old") == 1);
}

TEST_CASE("Security alert: a new admin family is reported once", "[security_alert]") {
    SecurityAlertState st;
    st.since = kNow - 600;
    std::vector<AdminFamily> cur{{"fam-new", "admin", kNow - 30}};
    auto d1 = diffAdminFamilies(cur, st);
    REQUIRE(d1.report.size() == 1);
    CHECK(d1.report[0].username == "admin");
    auto d2 = diffAdminFamilies(cur, d1.next);
    CHECK(d2.report.empty());
    CHECK(d2.next == d1.next);
}

TEST_CASE("Security alert: a seen family whose first row was pruned is not re-reported",
          "[security_alert]") {
    SecurityAlertState st;
    st.since = kNow - 7 * 86400;
    st.seenFamilies = {"fam-a"};
    // The oldest row aged out, so the family now looks like it started just now.
    auto d = diffAdminFamilies({{"fam-a", "admin", kNow - 5}}, st);
    CHECK(d.report.empty());
}

TEST_CASE("Security alert: families that ended are dropped from the seen set",
          "[security_alert]") {
    SecurityAlertState st;
    st.since = kNow - 600;
    st.seenFamilies = {"gone-1", "gone-2", "live"};
    auto d = diffAdminFamilies({{"live", "admin", kNow - 900}}, st);
    CHECK(d.next.seenFamilies == std::set<std::string>{"live"});
}

// ─── Known sign-in addresses (pure, T7) ──────────────────────

TEST_CASE("Security alert: a sign-in from an address used in the last 30 days does not alert (T7)",
          "[security_alert]") {
    SecurityAlertState st;
    CHECK(shouldAlertSignIn(st, 7, "203.0.113.9", kNow));           // first time
    CHECK_FALSE(shouldAlertSignIn(st, 7, "203.0.113.9", kNow + 86400));
    CHECK(st.knownIps[7]["203.0.113.9"] == kNow + 86400);          // last seen moves
    CHECK(shouldAlertSignIn(st, 7, "198.51.100.2", kNow + 90000));  // another address
    CHECK(shouldAlertSignIn(st, 8, "203.0.113.9", kNow + 90000));   // another admin
}

TEST_CASE("Security alert: an address unused for 30 days alerts again (T7)", "[security_alert]") {
    SecurityAlertState st;
    CHECK(shouldAlertSignIn(st, 7, "203.0.113.9", kNow));
    const int64_t later = kNow + SecurityAlertService::kKnownIpSeconds;
    CHECK(shouldAlertSignIn(st, 7, "203.0.113.9", later));
    CHECK_FALSE(shouldAlertSignIn(st, 7, "203.0.113.9", later + 60));
}

TEST_CASE("Security alert: an unknown sign-in address always alerts (T7)", "[security_alert]") {
    SecurityAlertState st;
    CHECK(shouldAlertSignIn(st, 7, "", kNow));
    CHECK(shouldAlertSignIn(st, 7, "", kNow + 5));
    CHECK(st.knownIps.empty());
}

TEST_CASE("Security alert: addresses older than 30 days are forgotten (T7)", "[security_alert]") {
    SecurityAlertState st;
    st.knownIps[7] = {{"old", kNow - SecurityAlertService::kKnownIpSeconds}, {"new", kNow - 60}};
    st.knownIps[8] = {{"old", kNow - SecurityAlertService::kKnownIpSeconds - 1}};
    pruneKnownIps(st, kNow);
    CHECK(st.knownIps.size() == 1);
    CHECK(st.knownIps[7] == std::map<std::string, int64_t>{{"new", kNow - 60}});
}

// ─── Scheduler job (integration, real DB) ────────────────────

namespace {

struct SecurityAlertFixture {
    Database db{makeTestDbConfig(2)};
    int admin = 0, member = 0;

    SecurityAlertFixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        admin = mkUser("_secalert_admin", "admin");
        member = mkUser("_secalert_member", "member");
    }
    ~SecurityAlertFixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }

    void cleanup() {
        db.execute("DELETE FROM notifications WHERE type = $1",
                   {SecurityAlertService::kNotificationType});
        db.execute("DELETE FROM users WHERE username LIKE '\\_secalert\\_%'", {});
        db.execute("DELETE FROM runtime_config WHERE key = $1", {SecurityAlertService::kStateKey});
        db.execute("DELETE FROM scheduled_jobs WHERE job_type = $1",
                   {SecurityAlertService::kJobType});
    }

    int mkUser(const std::string& name, const std::string& role) {
        return db.queryOne(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ($1, $2, 'x', $3) RETURNING id",
            {name, name + "@test.local", role})->getInt("id");
    }

    // A login: a new session row in a new family.
    void signIn(int userId, const std::string& hash) {
        db.execute("INSERT INTO sessions (user_id, refresh_token_hash, expires_at) "
                   "VALUES ($1, $2, NOW() + INTERVAL '7 days')",
                   {std::to_string(userId), hash});
    }

    // A login whose session row was created at `at` (epoch seconds).
    void signInAt(int userId, const std::string& hash, int64_t at) {
        db.execute("INSERT INTO sessions (user_id, refresh_token_hash, expires_at, created_at) "
                   "VALUES ($1, $2, NOW() + INTERVAL '7 days', to_timestamp($3::bigint))",
                   {std::to_string(userId), hash, std::to_string(at)});
    }

    int64_t count(int userId, const std::string& title) {
        return db.queryOne(
            "SELECT COUNT(*) AS c FROM notifications WHERE user_id = $1 AND type = $2 "
            "AND title = $3",
            {std::to_string(userId), SecurityAlertService::kNotificationType, title})
            ->getInt64("c");
    }
};

int64_t nowSecs() { return static_cast<int64_t>(std::time(nullptr)); }

}  // namespace

TEST_CASE("Security alert job: new admin sign-in reaches admins only, once",
          "[security_alert][security_alert_integration]") {
    SecurityAlertFixture f;
    NotificationService ns(f.db);
    SecurityAlertService svc(f.db, ns);
    const std::string title = "Forge: new admin sign-in";

    // A session that already exists when alerts are switched on is not news.
    f.signIn(f.admin, "_secalert_hash_old");
    svc.runCheck(nowSecs() + 1);
    CHECK(f.count(f.admin, title) == 0);

    // A new admin login, with its IP seen by the login route.
    const int64_t t = nowSecs();
    svc.recordLoginSuccess("203.0.113.9", t);
    // The state's `since` is set on the first run; make it older than the new login.
    auto st = svc.loadState();
    st.since = t - 5;
    svc.saveState(st);
    f.signIn(f.admin, "_secalert_hash_new");
    svc.runCheck(t + 2);
    CHECK(f.count(f.admin, title) == 1);
    CHECK(f.count(f.member, title) == 0);
    auto row = f.db.queryOne("SELECT body, target_url FROM notifications WHERE user_id = $1 "
                             "AND type = $2 AND title = $3",
                             {std::to_string(f.admin), SecurityAlertService::kNotificationType,
                              title});
    REQUIRE(row);
    CHECK(row->get("body").find("_secalert_admin signed in at ") == 0);
    CHECK(row->get("body").find(" from 203.0.113.9.") != std::string::npos);
    // T7: local time (America/Toronto by default), not UTC.
    CHECK(row->get("body").find(" UTC") == std::string::npos);
    CHECK(row->get("body").find(svc.localTimeText(t)) != std::string::npos);
    CHECK(row->get("target_url") == "/settings");

    // Next minute, and after a restart (state lives in the DB): no repeat.
    SecurityAlertService afterRestart(f.db, ns);
    afterRestart.runCheck(t + 62);
    CHECK(f.count(f.admin, title) == 1);

    // A member signing in is never reported.
    f.signIn(f.member, "_secalert_hash_member");
    afterRestart.runCheck(t + 122);
    CHECK(f.count(f.admin, title) == 1);
}

TEST_CASE("Security alert job: a burst of failed logins alerts once per hour",
          "[security_alert][security_alert_integration]") {
    SecurityAlertFixture f;
    NotificationService ns(f.db);
    SecurityAlertService svc(f.db, ns);
    const std::string title = "Forge: many failed logins";

    const int64_t t = nowSecs();
    for (int i = 0; i < 19; ++i) svc.recordLoginFailure("198.51.100.4", t - 30);
    svc.runCheck(t);
    CHECK(f.count(f.admin, title) == 0);

    svc.recordLoginFailure("198.51.100.4", t);
    svc.runCheck(t + 1);
    CHECK(f.count(f.admin, title) == 1);
    CHECK(f.count(f.member, title) == 0);
    auto body = f.db.queryOne("SELECT body FROM notifications WHERE user_id = $1 AND title = $2",
                              {std::to_string(f.admin), title})->get("body");
    CHECK(body == "20 failed logins in the last 10 min from 1 address(es); most from "
                  "198.51.100.4 (20).");

    for (int i = 0; i < 30; ++i) svc.recordLoginFailure("198.51.100.4", t + 60);
    svc.runCheck(t + 61);
    CHECK(f.count(f.admin, title) == 1);  // cooldown
}

TEST_CASE("Security alert job: schedule() queues one pending run",
          "[security_alert][security_alert_integration]") {
    SecurityAlertFixture f;
    NotificationService ns(f.db);
    SecurityAlertService svc(f.db, ns);
    SchedulerService sched(f.db, /*tickSeconds=*/86400, /*batchLimit=*/50);
    svc.schedule(sched);
    auto pending = f.db.queryOne("SELECT COUNT(*) AS c FROM scheduled_jobs "
                                 "WHERE job_type = $1 AND status = 'pending'",
                                 {SecurityAlertService::kJobType})->getInt64("c");
    CHECK(pending == 1);
    REQUIRE(sched.enqueueIn(SecurityAlertService::kJobType, JsonValue::object(), -1, 1,
                            SecurityAlertService::kJobType).isOk());
    sched.runDueJobs(50);
    CHECK(svc.loadState().since > 0);
}

TEST_CASE("Security alert job: a second sign-in from the same address does not alert (T7)",
          "[security_alert][security_alert_integration]") {
    SecurityAlertFixture f;
    NotificationService ns(f.db);
    SecurityAlertService svc(f.db, ns);
    const std::string title = "Forge: new admin sign-in";
    const int64_t t = nowSecs();
    svc.runCheck(t - 10);  // first run sets `since`
    auto st = svc.loadState();
    st.since = t - 5;
    svc.saveState(st);

    svc.recordLoginSuccess("203.0.113.9", t);
    f.signInAt(f.admin, "_secalert_hash_1", t);
    svc.runCheck(t + 2);
    CHECK(f.count(f.admin, title) == 1);

    // Same address again (another browser, the phone on the same network): no alert, and
    // the memory survives a restart.
    SecurityAlertService afterRestart(f.db, ns);
    afterRestart.recordLoginSuccess("203.0.113.9", t + 30);
    f.signInAt(f.admin, "_secalert_hash_2", t + 30);
    afterRestart.runCheck(t + 32);
    CHECK(f.count(f.admin, title) == 1);

    // A new address alerts.
    afterRestart.recordLoginSuccess("198.51.100.20", t + 60);
    f.signInAt(f.admin, "_secalert_hash_3", t + 60);
    afterRestart.runCheck(t + 62);
    CHECK(f.count(f.admin, title) == 2);
}

TEST_CASE("Security alert: times use the configured zone; an unknown zone falls back to UTC (T7)",
          "[security_alert][security_alert_integration]") {
    SecurityAlertFixture f;
    NotificationService ns(f.db);
    const int64_t jul1Noon = 1782907200;  // 2026-07-01 12:00 UTC
    SecurityAlertService toronto(f.db, ns, "America/Toronto");
    CHECK(toronto.localTimeText(jul1Noon).rfind("2026-07-01 08:00 ", 0) == 0);
    SecurityAlertService bad(f.db, ns, "Mars/Olympus");
    CHECK(bad.localTimeText(jul1Noon) == "2026-07-01 12:00 UTC");
}
