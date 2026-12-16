// Dashboard To-dos / Focus Projects from the automation repo's state files.
// GitHub is faked through GitHubService's HttpGetFn; Postgres is real (owner
// check). The sample files mirror mikeyb20/automation state/*.json.
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "db/Database.h"
#include "services/AutomationStateService.h"
#include "services/GitHubService.h"
#include "util/BackgroundWorker.h"
#include "util/Json.h"
#include "util/Pending.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

constexpr const char* kRepo = "mikeyb20/automation";
constexpr const char* kOwner = "_autostate_owner";
constexpr const char* kGuest = "_autostate_guest";
constexpr const char* kToday = "2026-12-08";

const char* kTodos = R"({
 "next_id": 9,
 "items": [
  {"id":"t5","text":"Fresh open","added":"2026-12-05","status":"open"},
  {"id":"t1","text":"Scrap the car","added":"2026-11-22","status":"open","once":true},
  {"id":"t2","text":"Basement floor","added":"2026-11-22","status":"proposed",
   "proposed":{"date":"2026-12-09","start":"19:00","end":"20:00"}},
  {"id":"t3","text":"Clean garage","added":"2026-11-23","status":"scheduled",
   "scheduled":{"date":"2026-12-10","start":"18:00","end":"19:30","event_id":"ev1"}},
  {"id":"t4","text":"Short workout","added":"2026-11-20","status":"open","minutes":20,
   "last_done":"2026-12-06","done_count":3},
  {"id":"t6","text":"Done once","added":"2026-11-01","status":"done","closed":"2026-11-30"},
  {"id":"t7","text":"Dropped","added":"2026-11-01","status":"dropped"},
  {"id":"t8","text":"Exactly seven days","added":"2026-12-01","status":"open"},
  "garbage",
  {"id":"","text":"no id","added":"2026-11-01","status":"open"}
 ],
 "artifact_url": "https://claude.ai/artifact/abc"
})";

const char* kFocus = R"({"focus":["arcane_industry","forge","arc_os"],"swapped_at":"2026-11-30",
  "paths":{"forge":"/home/x/forge"}})";

const char* kNotes = R"({"notes":{
  "forge":{"note":"CI landed","next_step":"Dashboard widgets","updated_at":"2026-11-21T21:00:00-05:00",
           "status":"active","maturity":"product"},
  "arcane_industry":{"note":"Core loop closed","next_step":"","updated_at":"2026-11-21T21:00:00-05:00",
           "status":"active"},
  "ForgePhysics":{"note":"parked","status":"parked"}
}})";

struct FakeGitHub {
    std::map<std::string, std::string> files;
    std::atomic<int> status{200};
    std::atomic<int> delayMs{0};  // item 27: a slow GitHub
    std::vector<std::string> urls;
    std::vector<int> timeouts;
    mutable std::mutex mutex;  // the worker thread calls handle()

    HttpClientResponse handle(const std::string& url, int timeoutSeconds) {
        if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        std::lock_guard<std::mutex> lock(mutex);
        urls.push_back(url);
        timeouts.push_back(timeoutSeconds);
        HttpClientResponse r;
        r.statusCode = status;
        if (status != 200) return r;
        auto at = url.find("/contents/");
        std::string path = url.substr(at + 10, url.find('?', at) - at - 10);
        auto it = files.find(path);
        if (it == files.end()) {
            r.statusCode = 404;
            return r;
        }
        r.body = it->second;
        return r;
    }
    int fetches(const std::string& path) const {
        std::lock_guard<std::mutex> lock(mutex);
        int n = 0;
        for (const auto& u : urls) n += u.find("/contents/" + path + "?") != std::string::npos;
        return n;
    }
};

struct StateFixture {
    Database db{makeTestDbConfig(2)};
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [this](const std::string& url,
                                const std::vector<std::pair<std::string, std::string>>&,
                                int timeoutSeconds) { return gh.handle(url, timeoutSeconds); }};
    std::atomic<int64_t> clockSeconds{0};
    int ownerId = 0;
    int guestId = 0;

    StateFixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        ownerId = addUser(kOwner, "admin");
        guestId = addUser(kGuest, "admin");  // even another admin is refused
        gh.files["state/todos.json"] = kTodos;
        gh.files["state/project-focus.json"] = kFocus;
        gh.files["state/project-notes.json"] = kNotes;
    }
    ~StateFixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }
    int addUser(const std::string& name, const std::string& role) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', $3) RETURNING id",
                           {name, name + "@test.local", role})
            ->getInt("id");
    }
    void cleanup() {
        db.execute("DELETE FROM users WHERE username IN ($1, $2)", {kOwner, kGuest});
    }

    AutomationImportConfig config(const std::string& repo = kRepo) {
        AutomationImportConfig c;
        c.repo = repo;
        c.branch = "main";
        c.ownerUsername = kOwner;
        return c;
    }
    AutomationStateService makeService(AutomationImportConfig c) {
        return AutomationStateService(db, github, std::move(c), [this] {
            return std::chrono::steady_clock::time_point(std::chrono::seconds(clockSeconds.load()));
        });
    }
};

std::vector<std::string> ids(const JsonValue& items) {
    std::vector<std::string> out;
    for (const auto& i : items) out.push_back(i["id"].get<std::string>());
    return out;
}

}  // namespace

TEST_CASE("Automation state: to-dos keep open/proposed/scheduled, oldest first, with stale flags",
          "[automation_state]") {
    auto r = AutomationStateService::buildTodos(Json::parse(kTodos), kToday);
    REQUIRE(r.isOk());
    const auto& j = r.value();
    const auto& items = j["items"];
    CHECK(ids(items) == std::vector<std::string>{"t4", "t1", "t2", "t3", "t8", "t5"});
    CHECK(j["truncated"] == false);
    CHECK(j["artifact_url"] == "https://claude.ai/artifact/abc");
    // Closed items are listed apart, newest first, and never in `items` (fix list 2).
    REQUIRE(j["closed"].is_array());
    CHECK(ids(j["closed"]) == std::vector<std::string>{"t6", "t7"});
    for (const auto& c : j["closed"]) {
        CHECK((c["status"] == "done" || c["status"] == "dropped"));
    }

    // t4: added long ago but done 2 days ago (todos.py counts from last_done).
    CHECK(items[0]["stale"] == false);
    CHECK(items[1]["stale"] == true);   // open since 2026-11-22
    CHECK(items[1]["status"] == "open");
    CHECK(items[1]["added"] == "2026-11-22");
    CHECK(items[2]["stale"] == true);   // proposed counts as unscheduled
    CHECK_FALSE(items[2].contains("scheduled_date"));
    CHECK(items[3]["status"] == "scheduled");
    CHECK(items[3]["scheduled_date"] == "2026-12-10");
    CHECK(items[3]["start"] == "18:00");
    CHECK(items[3]["end"] == "19:30");
    CHECK(items[3]["stale"] == false);  // booked, never stale
    CHECK(items[4]["stale"] == true);   // exactly 7 days
    CHECK(items[5]["stale"] == false);  // 3 days

    SECTION("artifact_url must be http(s)") {
        auto doc = Json::parse(kTodos);
        doc["artifact_url"] = "javascript:alert(1)";
        CHECK(AutomationStateService::buildTodos(doc, kToday).value()["artifact_url"].is_null());
        doc.erase("artifact_url");
        CHECK(AutomationStateService::buildTodos(doc, kToday).value()["artifact_url"].is_null());
    }
    SECTION("capped at 100 items") {
        JsonValue doc = {{"items", JsonValue::array()}};
        for (int i = 0; i < 130; ++i) {
            doc["items"].push_back({{"id", "t" + std::to_string(i)}, {"text", "x"},
                                    {"added", "2026-12-01"}, {"status", "open"}});
        }
        auto capped = AutomationStateService::buildTodos(doc, kToday);
        CHECK(capped.value()["items"].size() == AutomationStateService::kMaxItems);
        CHECK(capped.value()["truncated"] == true);
    }
    SECTION("a file without an items array is a bad gateway") {
        auto bad = AutomationStateService::buildTodos(Json::parse(R"({"items":{}})"), kToday);
        REQUIRE(bad.isErr());
        CHECK(bad.error().code == ErrorCode::BadGateway);
    }
}

TEST_CASE("Automation state: focus projects in focus order with their notes",
          "[automation_state]") {
    auto r = AutomationStateService::buildFocusProjects(Json::parse(kFocus), Json::parse(kNotes));
    REQUIRE(r.isOk());
    const auto& p = r.value()["projects"];
    REQUIRE(p.size() == 3);
    CHECK(p[0]["name"] == "arcane_industry");
    CHECK(p[0]["note"] == "Core loop closed");
    CHECK(p[0]["maturity"].is_null());
    CHECK(p[1]["name"] == "forge");
    CHECK(p[1]["next_step"] == "Dashboard widgets");
    CHECK(p[1]["maturity"] == "product");
    CHECK(p[1]["status"] == "active");
    CHECK(p[1]["updated_at"] == "2026-11-21T21:00:00-05:00");
    // No note: empty strings, not an error.
    CHECK(p[2]["name"] == "arc_os");
    CHECK(p[2]["note"] == "");
    CHECK(p[2]["next_step"] == "");
    CHECK(p[2]["updated_at"] == "");
    CHECK(p[2]["maturity"].is_null());

    auto bad = AutomationStateService::buildFocusProjects(Json::parse(R"({"focus":"forge"})"),
                                                          Json::parse(kNotes));
    REQUIRE(bad.isErr());
    CHECK(bad.error().code == ErrorCode::BadGateway);
}

TEST_CASE("Automation state: only the automation owner may read it", "[automation_state][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    auto svc = f.makeService(f.config());

    auto todos = svc.getTodos(f.ownerId, kToday);
    REQUIRE(todos.isOk());
    CHECK(todos.value()["items"].size() == 6);
    CHECK(todos.value()["stale"] == false);
    CHECK(todos.value()["fetched_at"].get<std::string>().size() == 20);
    CHECK(f.gh.urls.at(0) ==
          "https://api.github.com/repos/mikeyb20/automation/contents/state/todos.json?ref=main");
    CHECK(f.gh.timeouts.at(0) == AutomationStateService::kHttpTimeoutSeconds);

    auto projects = svc.getFocusProjects(f.ownerId);
    REQUIRE(projects.isOk());
    CHECK(projects.value()["projects"].size() == 3);

    const size_t callsBefore = f.gh.urls.size();
    for (int user : {f.guestId, 0, -1}) {
        auto t = svc.getTodos(user, kToday);
        REQUIRE(t.isErr());
        CHECK(t.error().code == ErrorCode::Forbidden);
        auto p = svc.getFocusProjects(user);
        REQUIRE(p.isErr());
        CHECK(p.error().code == ErrorCode::Forbidden);
    }
    CHECK(f.gh.urls.size() == callsBefore);  // refused before GitHub

    SECTION("no owner configured: nobody may read it") {
        auto c = f.config();
        c.ownerUsername = "";
        auto none = f.makeService(c);
        CHECK(none.getTodos(f.ownerId, kToday).error().code == ErrorCode::Forbidden);
    }
}

TEST_CASE("Automation state: repo not set is service unavailable", "[automation_state][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    auto svc = f.makeService(f.config(""));
    for (int user : {f.ownerId, f.guestId}) {
        auto t = svc.getTodos(user, kToday);
        REQUIRE(t.isErr());
        CHECK(t.error().code == ErrorCode::ServiceUnavailable);
        CHECK(t.error().message == "Automation repo not set");
        CHECK(svc.getFocusProjects(user).error().code == ErrorCode::ServiceUnavailable);
    }
    CHECK(f.gh.urls.empty());
}

TEST_CASE("Automation state: 10-minute cache, stale copy when GitHub fails",
          "[automation_state][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    auto svc = f.makeService(f.config());

    REQUIRE(svc.getTodos(f.ownerId, kToday).isOk());
    f.clockSeconds = AutomationStateService::kCacheTtlSeconds - 1;
    REQUIRE(svc.getTodos(f.ownerId, kToday).isOk());
    CHECK(f.gh.fetches("state/todos.json") == 1);

    // Expired, file changed upstream: re-read.
    f.clockSeconds = AutomationStateService::kCacheTtlSeconds + 1;
    f.gh.files["state/todos.json"] =
        R"({"items":[{"id":"t9","text":"New","added":"2026-12-08","status":"open"}]})";
    auto fresh = svc.getTodos(f.ownerId, kToday);
    REQUIRE(fresh.isOk());
    CHECK(ids(fresh.value()["items"]) == std::vector<std::string>{"t9"});
    CHECK(fresh.value()["artifact_url"].is_null());
    CHECK(f.gh.fetches("state/todos.json") == 2);

    // Expired again and GitHub is down: last good copy, stale.
    f.clockSeconds += AutomationStateService::kCacheTtlSeconds + 1;
    f.gh.status = 502;
    auto stale = svc.getTodos(f.ownerId, kToday);
    REQUIRE(stale.isOk());
    CHECK(stale.value()["stale"] == true);
    CHECK(ids(stale.value()["items"]) == std::vector<std::string>{"t9"});
    // No retry inside the failure window.
    REQUIRE(svc.getTodos(f.ownerId, kToday).isOk());
    CHECK(f.gh.fetches("state/todos.json") == 3);

    SECTION("bad JSON counts as a failure") {
        f.gh.status = 200;
        f.gh.files["state/todos.json"] = "{not json";
        f.clockSeconds += AutomationStateService::kFailureRetrySeconds + 1;
        auto r = svc.getTodos(f.ownerId, kToday);
        REQUIRE(r.isOk());
        CHECK(r.value()["stale"] == true);
        CHECK(f.gh.fetches("state/todos.json") == 4);
    }
    SECTION("nothing cached: the GitHub error") {
        auto cold = f.makeService(f.config());
        auto r = cold.getFocusProjects(f.ownerId);
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
    }
    SECTION("focus projects are stale when either file is") {
        f.gh.status = 200;
        auto other = f.makeService(f.config());
        REQUIRE(other.getFocusProjects(f.ownerId).value()["stale"] == false);
        f.clockSeconds += AutomationStateService::kCacheTtlSeconds + 1;
        f.gh.files.erase("state/project-notes.json");  // 404
        auto r = other.getFocusProjects(f.ownerId);
        REQUIRE(r.isOk());
        CHECK(r.value()["stale"] == true);
        CHECK(r.value()["projects"][1]["maturity"] == "product");
    }
}

TEST_CASE("Automation state: today defaults to the configured zone's date from Postgres",
          "[automation_state][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    auto svc = f.makeService(f.config());
    auto r = svc.getTodos(f.ownerId);
    REQUIRE(r.isOk());
    // Today's real date is after 2026-12-08, so t1 (added 2026-11-22) is stale.
    CHECK(r.value()["items"][1]["id"] == "t1");
    CHECK(r.value()["items"][1]["stale"] == true);
}

// ─── Item 27: GitHub reads never run on the event loop ──────────

namespace {

template <typename Pred>
bool waitFor(Pred pred, std::chrono::milliseconds limit = std::chrono::seconds(15)) {
    const auto end = std::chrono::steady_clock::now() + limit;
    while (std::chrono::steady_clock::now() < end) {
        if (pred()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return pred();
}

template <typename F>
long long timedMs(F&& f) {
    const auto t0 = std::chrono::steady_clock::now();
    f();
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0)
        .count();
}

constexpr long long kFastMs = 100;  // an event-loop read (one Postgres query) on a busy box

}  // namespace

TEST_CASE("Item 27: to-dos and focus projects answer pending, never wait on a slow GitHub",
          "[automation_state][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    f.gh.delayMs = 600;
    BackgroundWorker worker("test-upstream");
    auto svc = f.makeService(f.config());
    svc.setWorker(&worker);

    // Cold: pending at once, one fetch queued however often it is asked.
    SvcResult<JsonValue> first = SvcResult<JsonValue>::err(ServiceError::internal("unset"));
    CHECK(timedMs([&] { first = svc.getTodos(f.ownerId, kToday); }) < kFastMs);
    REQUIRE(first.isOk());
    CHECK(isPending(first.value()));
    CHECK(first.value()["state"] == "fetching");
    CHECK(isPending(svc.getTodos(f.ownerId, kToday).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(f.gh.fetches("state/todos.json") == 1);

    auto ready = svc.getTodos(f.ownerId, kToday);
    REQUIRE(ready.isOk());
    CHECK_FALSE(isPending(ready.value()));
    CHECK(ready.value()["items"].size() == 6);

    // Expired: the old copy at once, a refresh behind it.
    f.clockSeconds = AutomationStateService::kCacheTtlSeconds + 1;
    f.gh.files["state/todos.json"] =
        R"({"items":[{"id":"t9","text":"New","added":"2026-12-08","status":"open"}]})";
    SvcResult<JsonValue> old = SvcResult<JsonValue>::err(ServiceError::internal("unset"));
    CHECK(timedMs([&] { old = svc.getTodos(f.ownerId, kToday); }) < kFastMs);
    REQUIRE(old.isOk());
    CHECK(old.value()["items"].size() == 6);
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(ids(svc.getTodos(f.ownerId, kToday).value()["items"]) == std::vector<std::string>{"t9"});

    // Focus projects: both files are queued by one call.
    auto focus = svc.getFocusProjects(f.ownerId);
    REQUIRE(focus.isOk());
    CHECK(isPending(focus.value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(f.gh.fetches("state/project-focus.json") == 1);
    CHECK(f.gh.fetches("state/project-notes.json") == 1);
    auto focusReady = svc.getFocusProjects(f.ownerId);
    REQUIRE(focusReady.isOk());
    CHECK(focusReady.value()["projects"].size() == 3);
}

TEST_CASE("Item 27: a failed GitHub read with nothing cached answers its error, then retries later",
          "[automation_state][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    f.gh.status = 502;
    BackgroundWorker worker("test-upstream");
    auto svc = f.makeService(f.config());
    svc.setWorker(&worker);

    CHECK(isPending(svc.getTodos(f.ownerId, kToday).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    auto failed = svc.getTodos(f.ownerId, kToday);
    REQUIRE(failed.isErr());
    CHECK(failed.error().code == ErrorCode::BadGateway);
    CHECK(f.gh.fetches("state/todos.json") == 1);  // no retry inside the window

    f.gh.status = 200;
    f.clockSeconds = AutomationStateService::kFailureRetrySeconds + 1;
    CHECK(isPending(svc.getTodos(f.ownerId, kToday).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(svc.getTodos(f.ownerId, kToday).value()["items"].size() == 6);

    SECTION("a later failure keeps serving the old copy, marked stale") {
        f.gh.status = 502;
        f.clockSeconds += AutomationStateService::kCacheTtlSeconds + 1;
        CHECK(svc.getTodos(f.ownerId, kToday).value()["stale"] == false);  // old copy, refresh queued
        REQUIRE(waitFor([&] { return worker.idle(); }));
        auto stale = svc.getTodos(f.ownerId, kToday);
        REQUIRE(stale.isOk());
        CHECK(stale.value()["stale"] == true);
        CHECK(stale.value()["items"].size() == 6);
    }
}

TEST_CASE("Item 27: prefetch reads all three files; warm refreshes the ones about to expire",
          "[automation_state][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    StateFixture f;
    BackgroundWorker worker("test-upstream");
    auto svc = f.makeService(f.config());
    svc.setWorker(&worker);

    svc.prefetch();
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK_FALSE(isPending(svc.getTodos(f.ownerId, kToday).value()));
    CHECK_FALSE(isPending(svc.getFocusProjects(f.ownerId).value()));
    CHECK(f.gh.fetches("state/todos.json") == 1);

    CHECK(svc.warm(std::chrono::seconds(60)) == 0);  // nothing expires within a minute
    CHECK(svc.warm(std::chrono::seconds(AutomationStateService::kCacheTtlSeconds + 1)) == 3);
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(f.gh.fetches("state/todos.json") == 2);

    SECTION("off when automation is not configured") {
        auto off = f.makeService(f.config(""));
        off.setWorker(&worker);
        off.prefetch();
        CHECK(off.warm(std::chrono::hours(1)) == 0);
        CHECK(worker.idle());
    }
}
