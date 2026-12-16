// Briefs import from GitHub (Forge Hub M-01: F-10, F-11, AC-41 to AC-50, AC-59).
// GitHub is faked through GitHubService's HttpGetFn; Postgres is real.
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <map>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "db/Database.h"
#include "services/AutomationImportService.h"
#include "services/GitHubService.h"
#include "services/NoteService.h"
#include "services/NotificationService.h"
#include "services/SchedulerService.h"
#include "util/Config.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "util/Pending.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

constexpr const char* kRepo = "mikeyb20/automation";
constexpr const char* kOwner = "_autoimp_admin";
constexpr const char* kToday = "2026-12-08";

// A fake GitHub holding one repo. Files are keyed by repo path.
struct FakeGitHub {
    struct File {
        std::string body;
        std::string sha;
        int64_t sizeOverride = -1;  // what the tree reports, when not body.size()
    };
    std::map<std::string, File> files;
    int listStatus = 200;
    int fetchStatus = 200;
    int listCalls = 0;
    int fetchCalls = 0;
    int64_t* clockSeconds = nullptr;   // advanced by fetchCost on each fetch
    int64_t fetchCost = 0;
    std::vector<int64_t> fetchStartedAt;
    std::vector<int> timeouts;         // timeout passed with every GitHub call
    std::function<void()> onList;      // runs inside a listing (re-entrancy tests)

    void put(const std::string& path, const std::string& body, const std::string& sha) {
        files[path] = File{body, sha};
    }

    // The folder's SHA changes whenever anything in it changes, like Git's.
    std::string outputsSha() const {
        std::string all;
        for (const auto& [p, f] : files) all += p + "=" + f.sha + ";";
        return "tree-" + std::to_string(std::hash<std::string>{}(all));
    }

    HttpClientResponse handle(const std::string& url, int timeoutSeconds) {
        timeouts.push_back(timeoutSeconds);
        HttpClientResponse r;
        if (url.find("/git/trees/") != std::string::npos) {
            ++listCalls;
            if (onList) onList();
            r.statusCode = listStatus;
            if (listStatus != 200) {
                r.body = R"({"message":"nope"})";
                return r;
            }
            JsonValue tree = JsonValue::array();
            tree.push_back({{"path", "outputs"}, {"type", "tree"}, {"sha", outputsSha()}});
            tree.push_back({{"path", "state"}, {"type", "tree"}, {"sha", "state-sha"}});
            for (const auto& [p, f] : files) {
                tree.push_back({{"path", p}, {"type", "blob"}, {"sha", f.sha},
                                {"size", f.sizeOverride >= 0 ? f.sizeOverride
                                                             : static_cast<int64_t>(f.body.size())}});
            }
            r.body = JsonValue{{"sha", "root-sha"}, {"truncated", false}, {"tree", tree}}.dump();
            return r;
        }
        auto at = url.find("/contents/");
        if (at != std::string::npos) {
            ++fetchCalls;
            if (clockSeconds) {
                fetchStartedAt.push_back(*clockSeconds);
                *clockSeconds += fetchCost;
            }
            r.statusCode = fetchStatus;
            if (fetchStatus != 200) return r;
            std::string path = url.substr(at + 10, url.find('?', at) - at - 10);
            auto it = files.find(path);
            if (it == files.end()) {
                r.statusCode = 404;
                return r;
            }
            r.body = it->second.body;
            return r;
        }
        r.statusCode = 500;
        return r;
    }
};

AutomationImportConfig testConfig() {
    AutomationImportConfig c;
    c.repo = kRepo;
    c.ownerUsername = kOwner;
    return c;  // defaults: main, outputs, brief + weekend-brief, 30 days, Toronto
}

struct ImportFixture {
    Database db{makeTestDbConfig(2)};
    NoteService notes{db};
    NotificationService notifications{db};
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [this](const std::string& url,
                                const std::vector<std::pair<std::string, std::string>>&,
                                int timeoutSeconds) { return gh.handle(url, timeoutSeconds);
                         }};
    int64_t clockSeconds = 0;
    int ownerId = 0;

    ImportFixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        ownerId = db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                              "VALUES ($1, $2, 'x', 'admin') RETURNING id",
                              {kOwner, std::string(kOwner) + "@test.local"})
                      ->getInt("id");
        gh.clockSeconds = &clockSeconds;
    }
    ~ImportFixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }

    void cleanup() {
        db.execute("DELETE FROM users WHERE username = $1", {kOwner});  // cascades notes, prefs
        db.execute("DELETE FROM runtime_config WHERE key = $1",
                   {AutomationImportService::kStatusKey});
        db.execute("DELETE FROM scheduled_jobs WHERE job_type = $1",
                   {AutomationImportService::kJobType});
    }

    std::unique_ptr<AutomationImportService> makeService(AutomationImportConfig c = testConfig()) {
        return std::make_unique<AutomationImportService>(
            db, notes, github, notifications, std::move(c), [this] {
                return std::chrono::steady_clock::time_point(std::chrono::seconds(clockSeconds));
            });
    }

    int64_t scalar(const std::string& sql, const std::vector<std::string>& params = {}) {
        return db.queryOne(sql, params)->getInt64("c");
    }
    int64_t reportCount() {
        return scalar("SELECT COUNT(*) AS c FROM notes WHERE owner_id = $1 AND kind = 'report'",
                      {std::to_string(ownerId)});
    }
    int64_t notificationCount() {
        return scalar("SELECT COUNT(*) AS c FROM notifications WHERE user_id = $1 AND type = $2",
                      {std::to_string(ownerId), AutomationImportService::kNotificationType});
    }
    JsonValue status() {
        auto row = db.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                               {AutomationImportService::kStatusKey});
        return row ? Json::parse(row->get("value")) : JsonValue();
    }
    std::optional<Row> note(const std::string& fileName) {
        return db.queryOne(
            "SELECT id, title, body_md, kind, state, source, external_rev, url, project_id, "
            "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS created_utc, "
            "updated_at::text AS updated_raw FROM notes WHERE owner_id = $1 AND external_key = $2",
            {std::to_string(ownerId), "automation:outputs/" + fileName});
    }
};

const std::string kBrief7 = "# Daily brief, Monday 7 December 2026\n\n## Local\n- item\n";

}  // namespace

// ─── Pure helpers ────────────────────────────────────────────

TEST_CASE("Automation import: file names match {kind}-{YYYY-MM-DD}.md for enabled kinds",
          "[automation]") {
    const std::vector<std::string> kinds{"brief", "weekend-brief"};
    auto m = AutomationImportService::matchFileName("brief-2026-12-07.md", kinds);
    REQUIRE(m);
    CHECK(m->first == "brief");
    CHECK(m->second == "2026-12-07");
    auto w = AutomationImportService::matchFileName("weekend-brief-2026-12-06.md", kinds);
    REQUIRE(w);
    CHECK(w->first == "weekend-brief");

    CHECK_FALSE(AutomationImportService::matchFileName("dispatch-2026-12-07.md", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("brief-2026-12-07.html", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("brief-latest.md", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("brief-2026-02-30.md", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("brief-2026-13-01.md", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("brief2026-12-07.md", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("-2026-12-07.md", kinds));
    CHECK_FALSE(AutomationImportService::matchFileName("x.md", kinds));
    // "brief" alone does not match the weekend brief, and vice versa.
    CHECK(AutomationImportService::matchFileName("weekend-brief-2026-12-06.md", {"brief"}) ==
          std::nullopt);
    CHECK(AutomationImportService::matchFileName("brief-2028-02-29.md", kinds));
}

TEST_CASE("Automation import: title is the first # heading, else the file name",
          "[automation]") {
    CHECK(AutomationImportService::titleFor(kBrief7, "brief-2026-12-07.md") ==
          "Daily brief, Monday 7 December 2026");
    CHECK(AutomationImportService::titleFor("intro\n## Sub\n# Real title  \r\nx", "f.md") ==
          "Real title");
    CHECK(AutomationImportService::titleFor("\xEF\xBB\xBF# With BOM\n", "f.md") == "With BOM");
    CHECK(AutomationImportService::titleFor("no heading\n## only h2\n", "brief-2026-12-07.md") ==
          "brief-2026-12-07.md");
    CHECK(AutomationImportService::titleFor("#    \n", "f.md") == "f.md");
    // Cut to 255 bytes without splitting a UTF-8 character ("é" is 2 bytes).
    std::string longTitle = "# " + std::string(254, 'a') + "\xC3\xA9" + "tail";
    auto t = AutomationImportService::titleFor(longTitle, "f.md");
    CHECK(t.size() == 254);
    CHECK(t == std::string(254, 'a'));
}

TEST_CASE("Automation import: config defaults, parsing and validation", "[automation]") {
    Config empty;
    auto off = AutomationImportConfig::fromConfig(empty);
    CHECK_FALSE(off.enabled());
    CHECK(off.branch == "main");
    CHECK(off.path == "outputs");
    CHECK(off.kinds == std::vector<std::string>{"brief", "weekend-brief"});
    CHECK(off.backfillDays == 30);
    CHECK(off.checkTimes ==
          std::vector<std::string>{"05:20", "07:20", "09:20", "10:20", "12:20"});
    CHECK(off.timezone == "America/Toronto");

    Config cfg;
    cfg.set("automation_repo", " mikeyb20/automation ");
    cfg.set("automation_kinds", "brief, weekend-brief ,dispatch");
    cfg.set("automation_owner_username", "michael");
    cfg.set("automation_check_times", "06:00,18:30");
    auto on = AutomationImportConfig::fromConfig(cfg);
    CHECK(on.enabled());
    CHECK(on.repo == "mikeyb20/automation");
    CHECK(on.kinds == std::vector<std::string>{"brief", "weekend-brief", "dispatch"});
    CHECK(on.checkTimes == std::vector<std::string>{"06:00", "18:30"});
    CHECK(on.validate().empty());

    auto bad = on;
    bad.repo = "automation";
    CHECK_FALSE(bad.validate().empty());
    bad = on;
    bad.path = "../etc";
    CHECK_FALSE(bad.validate().empty());
    bad = on;
    bad.ownerUsername = "";
    CHECK(bad.validate() == "automation_owner_username is not set");
    bad = on;
    bad.checkTimes = {"5:20"};
    CHECK_FALSE(bad.validate().empty());
    bad = on;
    bad.checkTimes = {"24:00"};
    CHECK_FALSE(bad.validate().empty());
    bad = on;
    bad.kinds = {"brief;drop"};
    CHECK_FALSE(bad.validate().empty());
    bad = on;
    bad.backfillDays = 0;
    CHECK_FALSE(bad.validate().empty());
}

// ─── Import (real DB, fake GitHub) ───────────────────────────

TEST_CASE("Automation import: a new brief becomes one filed report (AC-41, AC-49)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    // Not imported: other kinds, other names, other folders, subfolders.
    f.gh.put("outputs/dispatch-2026-12-07.md", "# Dispatch\n", "sha-d");
    f.gh.put("outputs/brief-2026-12-07.html", "<html>", "sha-h");
    f.gh.put("outputs/old/brief-2026-12-06.md", "# Old\n", "sha-o");
    f.gh.put("state/brief-2026-12-05.md", "# State\n", "sha-s");
    auto svc = f.makeService();

    auto r = svc->runCheck(kToday);
    REQUIRE(r.isOk());
    CHECK(r.value().created == 1);
    CHECK(r.value().complete);
    CHECK(f.reportCount() == 1);
    CHECK(f.gh.fetchCalls == 1);

    auto n = f.note("brief-2026-12-07.md");
    REQUIRE(n);
    CHECK(n->get("title") == "Daily brief, Monday 7 December 2026");
    CHECK(n->get("body_md") == kBrief7);
    CHECK(n->get("kind") == "report");
    CHECK(n->get("state") == "filed");
    CHECK(n->get("source") == "automation:brief");
    CHECK(n->get("external_rev") == "sha-a");
    CHECK(n->isNull("url"));
    CHECK(n->isNull("project_id"));
    // Dated by its file name: 00:00 on 7 December in Toronto (EST, UTC-5).
    CHECK(n->get("created_utc") == "2026-12-07 05:00");

    // The note API shows the new fields.
    auto api = f.notes.getNote(f.ownerId, n->getInt("id"));
    REQUIRE(api.isOk());
    CHECK(api.value()["kind"] == "report");
    CHECK(api.value()["source"] == "automation:brief");
    CHECK(api.value()["state"] == "filed");

    // One notification for the check, opening the reports list.
    REQUIRE(f.notificationCount() == 1);
    auto notif = f.db.queryOne("SELECT title, target_url FROM notifications "
                               "WHERE user_id = $1 AND type = $2",
                               {std::to_string(f.ownerId),
                                AutomationImportService::kNotificationType});
    CHECK(notif->get("title") == "New in Forge: Daily brief, Monday 7 December 2026");
    CHECK(notif->get("target_url") == "/notes?kind=report");

    auto st = f.status();
    CHECK(st["ok"] == true);
    CHECK(st["error"].is_null());
    CHECK(st["last_success_at"].is_string());
}

TEST_CASE("Automation import: nothing new means one GitHub call and no change (AC-42)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    f.gh.put("outputs/weekend-brief-2026-12-06.md", "# Weekend\n", "sha-w");
    auto svc = f.makeService();
    REQUIRE(svc->runCheck(kToday).isOk());
    REQUIRE(f.reportCount() == 2);
    const std::string updatedBefore = f.note("brief-2026-12-07.md")->get("updated_raw");
    const int listBefore = f.gh.listCalls, fetchBefore = f.gh.fetchCalls;

    auto again = svc->runCheck(kToday);
    REQUIRE(again.isOk());
    CHECK(again.value().treeUnchanged);
    CHECK(again.value().created == 0);
    CHECK(f.gh.listCalls == listBefore + 1);
    CHECK(f.gh.fetchCalls == fetchBefore);
    CHECK(f.reportCount() == 2);
    CHECK(f.note("brief-2026-12-07.md")->get("updated_raw") == updatedBefore);
    CHECK(f.notificationCount() == 1);
}

TEST_CASE("Automation import: a changed file updates its report, no duplicate (AC-43)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    auto svc = f.makeService();
    REQUIRE(svc->runCheck(kToday).isOk());
    const int id = f.note("brief-2026-12-07.md")->getInt("id");

    f.gh.put("outputs/brief-2026-12-07.md", "# Daily brief, corrected\n\nNew body\n", "sha-b");
    auto r = svc->runCheck(kToday);
    REQUIRE(r.isOk());
    CHECK(r.value().updated == 1);
    CHECK(r.value().created == 0);
    CHECK(f.reportCount() == 1);
    auto n = f.note("brief-2026-12-07.md");
    CHECK(n->getInt("id") == id);
    CHECK(n->get("title") == "Daily brief, corrected");
    CHECK(n->get("body_md") == "# Daily brief, corrected\n\nNew body\n");
    CHECK(n->get("external_rev") == "sha-b");
    CHECK(n->get("created_utc") == "2026-12-07 05:00");
    // Updates are not news: still the one notification from the first import.
    CHECK(f.notificationCount() == 1);
}

TEST_CASE("Automation import: a restart between checks imports nothing twice and skips nothing "
          "(AC-44)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    {
        auto first = f.makeService();
        REQUIRE(first->runCheck(kToday).isOk());
    }
    // "Restart": a new service with no memory. Same files: no fetch, no new rows.
    {
        auto second = f.makeService();
        const int fetchBefore = f.gh.fetchCalls;
        auto r = second->runCheck(kToday);
        REQUIRE(r.isOk());
        CHECK_FALSE(r.value().treeUnchanged);
        CHECK(r.value().unchanged == 1);
        CHECK(f.gh.fetchCalls == fetchBefore);
        CHECK(f.reportCount() == 1);
        CHECK(f.notificationCount() == 1);
    }
    // A brief that landed while Forge was down is picked up after the restart.
    f.gh.put("outputs/brief-2026-12-08.md", "# Tuesday\n", "sha-t");
    auto third = f.makeService();
    auto r = third->runCheck(kToday);
    REQUIRE(r.isOk());
    CHECK(r.value().created == 1);
    CHECK(f.reportCount() == 2);

    // A restart in the middle of an unfinished check: the next service finishes
    // it, with no duplicates.
    for (int d = 1; d <= 4; ++d) {
        f.gh.put("outputs/weekend-brief-2026-11-2" + std::to_string(d) + ".md",
                 "# W" + std::to_string(d) + "\n", "sha-w" + std::to_string(d));
    }
    auto cut = f.makeService();
    cut->setWorkBudgetSeconds(10);
    f.gh.fetchCost = 6;  // fetches at t=0 and t=6; at t=12 the budget is spent
    auto partial = cut->runCheck(kToday);
    REQUIRE(partial.isOk());
    CHECK_FALSE(partial.value().complete);
    CHECK(partial.value().created == 2);
    f.gh.fetchCost = 0;
    auto after = f.makeService();
    auto rest = after->runCheck(kToday);
    REQUIRE(rest.isOk());
    CHECK(rest.value().complete);
    CHECK(rest.value().created == 2);
    CHECK(rest.value().unchanged == 4);
    CHECK(f.reportCount() == 6);
}

TEST_CASE("Automation import: GitHub down or a bad token changes nothing and is reported "
          "(AC-45)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    auto svc = f.makeService();
    REQUIRE(svc->runCheck(kToday).isOk());
    f.gh.put("outputs/brief-2026-12-07.md", "# changed\n", "sha-b");
    f.gh.put("outputs/brief-2026-12-08.md", "# new\n", "sha-n");

    SECTION("GitHub unreachable") {
        f.gh.listStatus = 0;
        auto r = svc->runCheck(kToday);
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
        CHECK(r.error().message.find("GitHub unreachable") != std::string::npos);
    }
    SECTION("bad token") {
        f.gh.listStatus = 401;
        auto r = svc->runCheck(kToday);
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
        CHECK(r.error().message.find("refused the token") != std::string::npos);
        CHECK(r.error().message.find("FORGE_GITHUB_TOKEN") != std::string::npos);
    }
    SECTION("token cannot see the repo (GitHub answers 404)") {
        f.gh.listStatus = 404;
        auto r = svc->runCheck(kToday);
        REQUIRE(r.isErr());
        CHECK(r.error().message.find("token can read the repo") != std::string::npos);
    }
    SECTION("token lacks Contents read (403)") {
        f.gh.listStatus = 403;
        auto r = svc->runCheck(kToday);
        REQUIRE(r.isErr());
        CHECK(r.error().message.find("Contents read on mikeyb20/automation") !=
              std::string::npos);
    }
    SECTION("file fetch fails") {
        f.gh.fetchStatus = 503;
        auto r = svc->runCheck(kToday);
        REQUIRE(r.isErr());
        CHECK(r.error().message.find("GitHub error 503") != std::string::npos);
    }

    // Nothing changed, and the admin can see why (GET /api/v1/admin/config).
    CHECK(f.reportCount() == 1);
    CHECK(f.note("brief-2026-12-07.md")->get("external_rev") == "sha-a");
    auto st = f.status();
    CHECK(st["ok"] == false);
    CHECK(st["error"].is_string());
    CHECK(st["last_success_at"].is_string());  // kept from the good run

    // Fixed: the next check catches up.
    f.gh.listStatus = 200;
    f.gh.fetchStatus = 200;
    auto ok = svc->runCheck(kToday);
    REQUIRE(ok.isOk());
    CHECK(ok.value().created == 1);
    CHECK(ok.value().updated == 1);
    CHECK(f.status()["ok"] == true);
}

TEST_CASE("Automation import: failed scheduled check retries later; follow-ups use the "
          "scheduler's backoff (AC-45)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    f.gh.listStatus = 401;
    auto svc = f.makeService();
    SchedulerService sched(f.db, /*tickSeconds=*/86400, /*batchLimit=*/50);
    REQUIRE(svc->schedule(sched));

    auto pending = [&](const std::string& dedupe) {
        return f.db.queryOne(
            "SELECT id, attempts, last_error, "
            "       EXTRACT(EPOCH FROM (run_at - NOW()))::int AS secs, payload::text AS payload "
            "FROM scheduled_jobs WHERE job_type = $1 AND status = 'pending' AND dedupe_key = $2",
            {AutomationImportService::kJobType, dedupe});
    };
    // schedule(): the next clock time, plus one check a minute after start.
    REQUIRE(pending(AutomationImportService::kJobType));
    auto startup = pending(AutomationImportService::kFollowupDedupe);
    REQUIRE(startup);
    CHECK(startup->getInt("secs") > 30);
    CHECK(startup->getInt("secs") <= 60);

    // Make the scheduled run due. It fails, queues a retry 5 minutes out and
    // keeps the next clock time queued.
    REQUIRE(f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() - interval '1 second' "
                         "WHERE job_type = $1 AND dedupe_key = $2 AND status = 'pending'",
                         {AutomationImportService::kJobType,
                          AutomationImportService::kJobType}) == 1);
    sched.runDueJobs(50);
    auto next = pending(AutomationImportService::kJobType);
    REQUIRE(next);
    CHECK(next->getInt("secs") > 0);
    auto retry = pending(AutomationImportService::kFollowupDedupe);
    REQUIRE(retry);
    CHECK(retry->getInt("secs") > 250);
    CHECK(retry->getInt("secs") <= AutomationImportService::kRetryDelaySeconds);

    // The retry fails too: the scheduler puts it back with its error kept.
    f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() - interval '1 second' WHERE id = $1",
                 {retry->get("id")});
    sched.runDueJobs(50);
    auto backoff = pending(AutomationImportService::kFollowupDedupe);
    REQUIRE(backoff);
    CHECK(backoff->getInt("attempts") == 1);
    CHECK(backoff->get("last_error").find("refused the token") != std::string::npos);
    CHECK(backoff->getInt("secs") > 0);

    // GitHub is back: the retry imports the brief.
    f.gh.listStatus = 200;
    f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() - interval '1 second' WHERE id = $1",
                 {backoff->get("id")});
    sched.runDueJobs(50);
    CHECK(f.reportCount() == 1);
    CHECK_FALSE(pending(AutomationImportService::kFollowupDedupe));
    // The pending clock-time run now carries the folder SHA for a one-call check.
    auto carried = pending(AutomationImportService::kJobType);
    REQUIRE(carried);
    auto payload = Json::parse(carried->get("payload"));
    CHECK(payload["mode"] == "scheduled");
    CHECK(payload["state"]["outputs_sha"] == f.gh.outputsSha());
}

TEST_CASE("Automation import: the scheduled payload makes a quiet check one call after a restart",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    {
        auto svc = f.makeService();
        REQUIRE(svc->runCheck(kToday).isOk());
        JsonValue payload = {{"mode", "scheduled"}, {"state", svc->state().toJson()}};
        SchedulerService sched(f.db, 86400, 50);
        REQUIRE(sched.enqueue(AutomationImportService::kJobType, payload,
                              "2000-01-01T00:00:00Z", 1, "_autoimp_carried").isOk());
    }
    auto restarted = f.makeService();
    SchedulerService sched(f.db, 86400, 50);
    REQUIRE(restarted->schedule(sched));
    f.db.execute("DELETE FROM scheduled_jobs WHERE job_type = $1 AND dedupe_key <> $2",
                 {AutomationImportService::kJobType, "_autoimp_carried"});
    const int listBefore = f.gh.listCalls;
    sched.runDueJobs(50);
    CHECK(f.gh.listCalls == listBefore + 1);
    CHECK(restarted->state().outputsSha == f.gh.outputsSha());
    CHECK(f.status()["result"]["tree_unchanged"] == true);
}

TEST_CASE("Automation import: a file over the body cap is skipped and reported (AC-46)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    f.gh.put("outputs/brief-2026-12-06.md", std::string(NoteService::MAX_BODY + 1, 'x'), "sha-big");
    // The tree says small, the file is not: still skipped, never cut.
    f.gh.put("outputs/brief-2026-12-05.md", std::string(NoteService::MAX_BODY + 10, 'y'),
             "sha-liar");
    f.gh.files["outputs/brief-2026-12-05.md"].sizeOverride = 10;
    auto svc = f.makeService();

    auto r = svc->runCheck(kToday);
    REQUIRE(r.isOk());
    CHECK(r.value().created == 1);
    CHECK(r.value().skippedTooLarge == 2);
    CHECK(r.value().skippedFiles ==
          std::vector<std::string>{"outputs/brief-2026-12-06.md", "outputs/brief-2026-12-05.md"});
    CHECK(f.gh.fetchCalls == 2);  // the one the tree says is big is never fetched
    CHECK(f.reportCount() == 1);
    CHECK_FALSE(f.note("brief-2026-12-06.md"));
    auto json = r.value().toJson();
    CHECK(json["skipped_too_large"].size() == 2);
    CHECK(f.status()["result"]["skipped_too_large"].size() == 2);
    // Exactly at the cap is fine.
    f.gh.put("outputs/brief-2026-12-04.md", std::string(NoteService::MAX_BODY, 'z'), "sha-cap");
    auto again = svc->runCheck(kToday);
    REQUIRE(again.isOk());
    CHECK(again.value().created == 1);
}

TEST_CASE("Automation import: the first run only imports the backfill window (AC-47)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    // Today 2026-12-08 minus 30 days = 2026-11-08: that day is in, the day before is out.
    f.gh.put("outputs/brief-2026-11-06.md", "# old\n", "s1");
    f.gh.put("outputs/brief-2026-11-07.md", "# just out\n", "s2");
    f.gh.put("outputs/brief-2026-11-08.md", "# just in\n", "s3");
    f.gh.put("outputs/weekend-brief-2026-12-06.md", "# weekend\n", "s4");
    f.gh.put("outputs/brief-2026-12-08.md", "# today\n", "s5");
    auto svc = f.makeService();
    auto r = svc->runCheck(kToday);
    REQUIRE(r.isOk());
    CHECK(r.value().created == 3);
    CHECK_FALSE(f.note("brief-2026-11-06.md"));
    CHECK_FALSE(f.note("brief-2026-11-07.md"));
    CHECK(f.note("brief-2026-11-08.md"));
    CHECK(f.note("brief-2026-12-08.md"));
    CHECK(f.notificationCount() == 1);  // one for the check, not one per file

    auto cfg = testConfig();
    cfg.backfillDays = 1;
    ImportFixture& g = f;
    g.db.execute("DELETE FROM notes WHERE owner_id = $1", {std::to_string(g.ownerId)});
    auto narrow = g.makeService(cfg);
    REQUIRE(narrow->runCheck(kToday).isOk());
    CHECK(g.reportCount() == 1);  // only 2026-12-07 onwards; 12-08 exists, 12-06 does not
    CHECK(g.note("brief-2026-12-08.md"));
}

TEST_CASE("Automation import: a long scheduled check stops at its work budget and finishes "
          "in a follow-up (AC-48, NF-04)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    for (int d = 1; d <= 5; ++d) {
        f.gh.put("outputs/brief-2026-12-0" + std::to_string(d) + ".md",
                 "# Brief " + std::to_string(d) + "\n", "sha-" + std::to_string(d));
    }
    f.gh.fetchCost = 8;  // each GitHub fetch takes 8 s of the 20 s budget
    auto svc = f.makeService();

    auto r = svc->runCheck(kToday);  // the scheduler's limits
    REQUIRE(r.isOk());
    CHECK_FALSE(r.value().complete);
    CHECK(r.value().created == 3);
    // No GitHub call starts once 20 s of work is spent, and each call has a
    // 10 s timeout, so the scheduler worker is held for at most ~30 s.
    REQUIRE(f.gh.fetchStartedAt.size() == 3);
    for (auto t : f.gh.fetchStartedAt) {
        CHECK(t < AutomationImportService::kWorkBudgetSeconds);
    }
    for (int t : f.gh.timeouts) CHECK(t == AutomationImportService::kHttpTimeoutSeconds);
    CHECK(f.notificationCount() == 0);  // the check has not finished yet

    // schedule() queues a follow-up a minute out; make it due and run it.
    SchedulerService sched(f.db, 86400, 50);
    REQUIRE(svc->schedule(sched));
    f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() - interval '1 second' "
                 "WHERE job_type = $1 AND status = 'pending' AND dedupe_key = $2",
                 {AutomationImportService::kJobType, AutomationImportService::kFollowupDedupe});
    sched.runDueJobs(50);
    CHECK(f.reportCount() == 5);
    // One notification for the whole check, counting every run of it.
    REQUIRE(f.notificationCount() == 1);
    auto n = f.db.queryOne("SELECT title FROM notifications WHERE user_id = $1 AND type = $2",
                           {std::to_string(f.ownerId), AutomationImportService::kNotificationType});
    CHECK(n->get("title") == "5 new reports in Forge");
}

TEST_CASE("Automation import: Check now keeps to its own 3 s budget and 5 s timeout, the "
          "scheduler finishes the rest (AC-59, D-29)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    for (int d = 1; d <= 5; ++d) {
        f.gh.put("outputs/brief-2026-12-0" + std::to_string(d) + ".md",
                 "# Brief " + std::to_string(d) + "\n", "sha-" + std::to_string(d));
    }
    f.gh.fetchCost = 2;  // fetches start at 0 s and 2 s; at 4 s the 3 s budget is spent
    auto svc = f.makeService();
    SchedulerService sched(f.db, 86400, 50);

    auto r = svc->checkNow(sched, kToday);
    REQUIRE(r.isOk());
    CHECK_FALSE(r.value().complete);
    CHECK(r.value().created == 2);
    REQUIRE(f.gh.fetchStartedAt.size() == 2);
    for (auto t : f.gh.fetchStartedAt) {
        CHECK(t < AutomationImportService::kCheckNowBudgetSeconds);
    }
    // Every GitHub call in the request, listing included, uses the 5 s timeout.
    REQUIRE(f.gh.timeouts.size() == 3);
    for (int t : f.gh.timeouts) CHECK(t == AutomationImportService::kCheckNowHttpTimeoutSeconds);
    auto json = r.value().toJson();
    CHECK(json["complete"] == false);
    CHECK(json["created"] == 2);
    CHECK(json["new_titles"].size() == 2);
    CHECK(f.notificationCount() == 0);

    // The rest was queued to run now on the scheduler.
    auto followup = f.db.queryOne(
        "SELECT COUNT(*) AS c FROM scheduled_jobs WHERE job_type = $1 AND dedupe_key = $2 "
        "AND status = 'pending' AND run_at <= NOW() + interval '1 second'",
        {AutomationImportService::kJobType, AutomationImportService::kFollowupDedupe});
    CHECK(followup->getInt64("c") == 1);

    // The scheduler finishes with its own limits; one notification for all 5.
    svc->schedule(sched);  // registers the handler (and queues its own runs)
    f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() + interval '1 day' "
                 "WHERE job_type = $1 AND status = 'pending' AND payload->>'mode' = 'scheduled'",
                 {AutomationImportService::kJobType});
    f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() - interval '1 second' "
                 "WHERE job_type = $1 AND status = 'pending' AND dedupe_key = $2",
                 {AutomationImportService::kJobType, AutomationImportService::kFollowupDedupe});
    f.gh.timeouts.clear();
    sched.runDueJobs(50);
    CHECK(f.reportCount() == 5);
    for (int t : f.gh.timeouts) CHECK(t == AutomationImportService::kHttpTimeoutSeconds);
    REQUIRE(f.notificationCount() == 1);
    auto n = f.db.queryOne("SELECT title FROM notifications WHERE user_id = $1 AND type = $2",
                           {std::to_string(f.ownerId), AutomationImportService::kNotificationType});
    CHECK(n->get("title") == "5 new reports in Forge");
}

TEST_CASE("Automation import: no notification when the type is turned off (AC-50)",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    REQUIRE(f.notifications
                .updatePreferences(f.ownerId,
                                   JsonValue{{"preferences",
                                              JsonValue::array({JsonValue{
                                                  {"event_type", "automation_report"},
                                                  {"enabled", false}}})}})
                .isOk());
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    auto svc = f.makeService();
    REQUIRE(svc->runCheck(kToday).isOk());
    CHECK(f.reportCount() == 1);
    CHECK(f.notificationCount() == 0);
}

TEST_CASE("Automation import: one run at a time", "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-a");
    auto svc = f.makeService();
    std::optional<SvcResult<AutomationImportResult>> inner;
    // A second run from another thread while the first is inside GitHub.
    f.gh.onList = [&] {
        if (inner) return;
        std::thread t([&] { inner = svc->runCheck(kToday); });
        t.join();
    };
    auto outer = svc->runCheck(kToday);
    REQUIRE(outer.isOk());
    REQUIRE(inner);
    REQUIRE(inner->isErr());
    CHECK(inner->error().code == ErrorCode::Conflict);
    CHECK(f.reportCount() == 1);
}

TEST_CASE("Automation import: an unknown owner is a clear error", "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto cfg = testConfig();
    cfg.ownerUsername = "_autoimp_nobody";
    auto svc = f.makeService(cfg);
    auto r = svc->runCheck(kToday);
    REQUIRE(r.isErr());
    CHECK(r.error().message.find("'_autoimp_nobody' is not a Forge user") != std::string::npos);
    CHECK(f.gh.listCalls == 0);
}

TEST_CASE("Automation import: next check time follows Toronto across daylight saving",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto svc = f.makeService();
    // 2026-12-08 12:00 EST (17:00Z): next is 12:20 the same day.
    CHECK(svc->nextCheckTime(1796749200) == std::optional<std::string>("2026-12-08T17:20:00Z"));
    // 2026-12-08 12:20 exactly: strictly after, so tomorrow 05:20 EST.
    CHECK(svc->nextCheckTime(1796750400) == std::optional<std::string>("2026-12-09T10:20:00Z"));
    // Spring forward: 2027-03-13 13:00 EST (18:00Z) -> 2027-03-14 05:20 EDT = 09:20Z.
    CHECK(svc->nextCheckTime(1804960800) == std::optional<std::string>("2027-03-14T09:20:00Z"));
    // Fall back: 2026-10-31 13:00 EDT (17:00Z) -> 2026-11-01 05:20 EST = 10:20Z.
    CHECK(svc->nextCheckTime(1793466000) == std::optional<std::string>("2026-11-01T10:20:00Z"));

    auto cfg = testConfig();
    cfg.checkTimes = {"23:59", "00:01"};
    auto late = f.makeService(cfg);
    // 2026-12-08 23:59:30 EST (2026-12-09 04:59:30Z) -> 00:01 on the 9th = 05:01Z.
    CHECK(late->nextCheckTime(1796792370) == std::optional<std::string>("2026-12-09T05:01:00Z"));
}

TEST_CASE("Automation import: an unknown timezone turns the import off", "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto cfg = testConfig();
    cfg.timezone = "Mars/Olympus";
    auto svc = f.makeService(cfg);
    SchedulerService sched(f.db, 86400, 50);
    CHECK_FALSE(svc->schedule(sched));
    CHECK(f.db.queryOne("SELECT COUNT(*) AS c FROM scheduled_jobs WHERE job_type = $1",
                        {AutomationImportService::kJobType})->getInt64("c") == 0);
}

TEST_CASE("Fix list 32: Check now from the route queues the check on the scheduler and answers pending",
          "[automation][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    f.gh.put("outputs/brief-2026-12-07.md", kBrief7, "sha-7");
    auto svc = f.makeService();
    SchedulerService sched(f.db, 86400, 50);
    svc->schedule(sched);  // the handler (and its own scheduled runs, pushed out below)
    f.db.execute("UPDATE scheduled_jobs SET run_at = NOW() + interval '1 day' "
                 "WHERE job_type = $1 AND status = 'pending'",
                 {AutomationImportService::kJobType});

    // No GitHub call in the request: it only queues.
    auto q = svc->queueCheckNow(sched);
    REQUIRE(q.isOk());
    CHECK(isPending(q.value()));
    CHECK(q.value()["state"] == "checking");
    CHECK(q.value()["previous_run_at"].is_null());
    CHECK(f.gh.listCalls == 0);
    // A second click before it runs is the same job.
    REQUIRE(svc->queueCheckNow(sched).isOk());
    CHECK(f.db.queryOne("SELECT COUNT(*) AS c FROM scheduled_jobs WHERE dedupe_key = $1 "
                        "AND status = 'pending' AND run_at <= NOW()",
                        {AutomationImportService::kNowDedupe})->getInt64("c") == 1);

    // The scheduler runs it; the status the page reads gets the result.
    sched.runDueJobs(50);
    CHECK(f.gh.listCalls == 1);
    auto st = f.status();
    REQUIRE(st.is_object());
    CHECK(st["ok"] == true);
    CHECK(st["result"]["created"] == 1);
    const std::string firstRun = st["last_run_at"].get<std::string>();

    // Next time the previous run is named, and a failure lands in the status, not a retry.
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));  // last_run_at has 1 s steps
    f.gh.listStatus = 500;
    auto again = svc->queueCheckNow(sched);
    REQUIRE(again.isOk());
    CHECK(again.value()["previous_run_at"] == firstRun);
    sched.runDueJobs(50);
    st = f.status();
    CHECK(st["ok"] == false);
    CHECK(st["last_run_at"] != firstRun);
    CHECK(f.db.queryOne("SELECT COUNT(*) AS c FROM scheduled_jobs WHERE dedupe_key = $1 "
                        "AND status = 'pending'",
                        {AutomationImportService::kNowDedupe})->getInt64("c") == 0);
}

TEST_CASE("Fix list 32: SchedulerService::wake runs a due job before the next tick",
          "[automation][scheduler][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    SchedulerService sched(f.db, 3600, 50);  // an hour between ticks
    std::atomic<int> ran{0};
    sched.registerHandler("_fix32_wake", [&ran](const JsonValue&) -> Result<void> {
        ++ran;
        return Result<void>::ok();
    });
    sched.start();
    std::this_thread::sleep_for(std::chrono::milliseconds(200));  // first tick done
    REQUIRE(sched.enqueueIn("_fix32_wake", JsonValue::object(), 0, 1, "").isOk());
    sched.wake();
    for (int i = 0; i < 100 && ran == 0; ++i) std::this_thread::sleep_for(std::chrono::milliseconds(20));
    CHECK(ran == 1);
    sched.stop();
    f.db.execute("DELETE FROM scheduled_jobs WHERE job_type = '_fix32_wake'");
}
