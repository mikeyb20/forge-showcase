// Fix-list item 42: each project page's "Where it's at": the repo's newest commits and,
// for the automation owner, that repo's note from state/project-notes.json. GitHub is
// faked through GitHubService's HttpGetFn; Postgres is real.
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
#include "services/ProjectActivityService.h"
#include "services/ProjectService.h"
#include "util/BackgroundWorker.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "util/Pending.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

constexpr const char* kOwner = "_projact_owner";
constexpr const char* kOther = "_projact_other";
constexpr const char* kCommitsUrl = "https://api.github.com/repos/mikeyb20/Forge/commits?per_page=5";

const char* kNotes = R"({"notes":{
  "forge":{"note":"Round 2 merged","next_step":"Projects page","updated_at":"2026-12-09T21:00:00-05:00",
           "status":"active","maturity":"production"},
  "poker-trainer":{"note":"Drills work","status":"active"}
}})";

const char* kCommits = R"json([
 {"sha":"aaa111","html_url":"https://github.com/mikeyb20/forge/commit/aaa111",
  "commit":{"message":"To-dos: changes show at once (#146)\n\nLonger body","author":{"name":"Michael","date":"2026-12-10T10:00:00Z"},
            "committer":{"name":"GitHub","date":"2026-12-10T10:05:00Z"}},
  "author":{"login":"mikeyb20"}},
 {"sha":"bbb222","html_url":"https://github.com/mikeyb20/forge/commit/bbb222",
  "commit":{"message":"Fix CRLF\r\nbody","author":{"name":"Forge","date":"2026-12-09T09:00:00Z"}},
  "author":null},
 {"sha":"","html_url":"https://github.com/x/y/commit/0","commit":{"message":"no sha"}},
 {"sha":"ccc333","html_url":"javascript:alert(1)","commit":{"message":"bad link"}},
 "garbage"
])json";

struct FakeGitHub {
    std::atomic<int> commitsStatus{200};
    std::atomic<int> delayMs{0};
    std::vector<std::string> urls;
    mutable std::mutex mutex;  // the worker thread calls handle()

    HttpClientResponse handle(const std::string& url) {
        if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        std::lock_guard<std::mutex> lock(mutex);
        urls.push_back(url);
        HttpClientResponse r;
        r.statusCode = 404;
        if (url.find("/contents/state/project-notes.json") != std::string::npos) {
            r.statusCode = 200;
            r.body = kNotes;
        } else if (url.find("/commits?") != std::string::npos) {
            r.statusCode = commitsStatus;
            if (r.statusCode == 200) r.body = kCommits;
        }
        return r;
    }
    int commitFetches() const {
        std::lock_guard<std::mutex> lock(mutex);
        int n = 0;
        for (const auto& u : urls) n += u.find("/commits?") != std::string::npos;
        return n;
    }
};

template <typename Pred>
bool waitFor(Pred pred, std::chrono::milliseconds limit = std::chrono::seconds(15)) {
    const auto end = std::chrono::steady_clock::now() + limit;
    while (std::chrono::steady_clock::now() < end) {
        if (pred()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return pred();
}

struct Fixture {
    Database db{makeTestDbConfig(2)};
    ProjectService projects{db};
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [this](const std::string& url,
                                const std::vector<std::pair<std::string, std::string>>&,
                                int) { return gh.handle(url); }};
    std::atomic<int64_t> clockSeconds{0};
    int ownerId = 0;
    int otherId = 0;

    Fixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        ownerId = addUser(kOwner);
        otherId = addUser(kOther);
    }
    ~Fixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }
    int addUser(const std::string& name) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', 'admin') RETURNING id",
                           {name, name + "@test.local"})
            ->getInt("id");
    }
    void cleanup() {
        db.execute("DELETE FROM users WHERE username IN ($1, $2)", {kOwner, kOther});
    }
    int addProject(int owner, const std::string& title, const std::string& githubUrl,
                   bool isPublic = false) {
        JsonValue body = {{"title", title}, {"is_public", isPublic}};
        if (!githubUrl.empty()) body["github_url"] = githubUrl;
        auto r = projects.createProject(owner, body);
        REQUIRE(r.isOk());
        return r.value()["id"].get<int>();
    }
    std::chrono::steady_clock::time_point now() const {
        return std::chrono::steady_clock::time_point(std::chrono::seconds(clockSeconds.load()));
    }
    AutomationStateService automation() {
        AutomationImportConfig c;
        c.repo = "mikeyb20/automation";
        c.branch = "main";
        c.ownerUsername = kOwner;
        return AutomationStateService(db, github, std::move(c), [this] { return now(); });
    }
};

}  // namespace

TEST_CASE("Item 42: a repo's note is matched by name in any case, else null",
          "[project_activity]") {
    auto notes = Json::parse(kNotes);
    auto forge = AutomationStateService::buildProjectNote(notes, "Forge");
    REQUIRE(forge.is_object());
    CHECK(forge["name"] == "forge");
    CHECK(forge["note"] == "Round 2 merged");
    CHECK(forge["next_step"] == "Projects page");
    CHECK(forge["maturity"] == "production");
    auto poker = AutomationStateService::buildProjectNote(notes, "poker-trainer");
    REQUIRE(poker.is_object());
    CHECK(poker["next_step"] == "");
    CHECK(poker["maturity"].is_null());
    CHECK(AutomationStateService::buildProjectNote(notes, "arcane_industry").is_null());
    CHECK(AutomationStateService::buildProjectNote(notes, "").is_null());
    CHECK(AutomationStateService::buildProjectNote(Json::parse("[]"), "forge").is_null());
}

TEST_CASE("Item 42: recent commits keep the first line, the login, and only github.com links",
          "[project_activity]") {
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [&gh](const std::string& url,
                               const std::vector<std::pair<std::string, std::string>>&,
                               int) { return gh.handle(url); }};
    auto r = github.fetchRecentCommits("mikeyb20", "Forge", 5);
    REQUIRE(r.isOk());
    REQUIRE(gh.urls.size() == 1);
    CHECK(gh.urls[0] == kCommitsUrl);
    const auto& c = r.value();
    REQUIRE(c.size() == 2);
    CHECK(c[0].sha == "aaa111");
    CHECK(c[0].message == "To-dos: changes show at once (#146)");
    CHECK(c[0].author == "mikeyb20");
    CHECK(c[0].date == "2026-12-10T10:05:00Z");  // committer date
    CHECK(c[0].htmlUrl == "https://github.com/mikeyb20/forge/commit/aaa111");
    CHECK(c[1].message == "Fix CRLF");
    CHECK(c[1].author == "Forge");  // no GitHub login: the commit's author name
    CHECK(c[1].date == "2026-12-09T09:00:00Z");

    gh.commitsStatus = 409;  // empty repository
    auto empty = github.fetchRecentCommits("mikeyb20", "Forge", 5);
    REQUIRE(empty.isOk());
    CHECK(empty.value().empty());

    gh.commitsStatus = 404;
    auto missing = github.fetchRecentCommits("mikeyb20", "Forge", 5);
    REQUIRE(missing.isErr());
    CHECK(missing.error().code == ErrorCode::NotFound);

    CHECK(github.fetchRecentCommits("mikeyb20", "../x", 5).isErr());
}

TEST_CASE("Item 42: the owner sees commits and the automation note; nobody else sees anything",
          "[project_activity][db_required]") {
    if (!canConnectToTestDb()) SKIP("PostgreSQL not available");
    Fixture f;
    auto automation = f.automation();
    ProjectActivityService svc(f.projects, f.github, &automation, [&f] { return f.now(); });

    const int forge = f.addProject(f.ownerId, "Forge", "https://github.com/mikeyb20/Forge.git");
    auto r = svc.getActivity(f.ownerId, forge);
    REQUIRE(r.isOk());
    const auto& j = r.value();
    CHECK(j["repo"] == "mikeyb20/Forge");
    REQUIRE(j["commits"].is_array());
    CHECK(j["commits"].size() == 2);
    CHECK(j["commits"][0]["url"] == "https://github.com/mikeyb20/forge/commit/aaa111");
    CHECK(j["commits_error"].is_null());
    CHECK(j["commits_stale"] == false);
    REQUIRE(j["note"].is_object());
    CHECK(j["note"]["next_step"] == "Projects page");
    CHECK(j["note_error"].is_null());

    // Even a public project's activity is the owner's only (private repo commit messages).
    const int pub = f.addProject(f.ownerId, "Public", "https://github.com/mikeyb20/forge", true);
    auto other = svc.getActivity(f.otherId, pub);
    REQUIRE(other.isErr());
    CHECK(other.error().code == ErrorCode::Forbidden);
    auto privateOther = svc.getActivity(f.otherId, forge);
    REQUIRE(privateOther.isErr());
    CHECK(privateOther.error().code == ErrorCode::Forbidden);
    auto missing = svc.getActivity(f.ownerId, 999999999);
    REQUIRE(missing.isErr());
    CHECK(missing.error().code == ErrorCode::NotFound);

    // Another user's own linked project: commits, but no note (the notes are the owner's).
    const int theirs = f.addProject(f.otherId, "Theirs", "https://github.com/mikeyb20/forge");
    auto t = svc.getActivity(f.otherId, theirs);
    REQUIRE(t.isOk());
    CHECK(t.value()["commits"].is_array());
    CHECK(t.value()["note"].is_null());
    CHECK(t.value()["note_error"].is_null());

    // No GitHub link: nothing to ask, nothing fetched.
    const int before = f.gh.commitFetches();
    const int plain = f.addProject(f.ownerId, "Plain", "");
    auto p = svc.getActivity(f.ownerId, plain);
    REQUIRE(p.isOk());
    CHECK(p.value()["repo"].is_null());
    CHECK(p.value()["commits"].is_null());
    CHECK(p.value()["note"].is_null());
    CHECK(f.gh.commitFetches() == before);

    // Without automation set up, no note and no error.
    ProjectActivityService noAuto(f.projects, f.github, nullptr, [&f] { return f.now(); });
    auto n = noAuto.getActivity(f.ownerId, forge);
    REQUIRE(n.isOk());
    CHECK(n.value()["note"].is_null());
    CHECK(n.value()["commits"].is_array());
}

TEST_CASE("Item 42: a GitHub error is reported beside the note, not instead of it",
          "[project_activity][db_required]") {
    if (!canConnectToTestDb()) SKIP("PostgreSQL not available");
    Fixture f;
    auto automation = f.automation();
    ProjectActivityService svc(f.projects, f.github, &automation, [&f] { return f.now(); });
    const int forge = f.addProject(f.ownerId, "Forge", "https://github.com/mikeyb20/forge");
    f.gh.commitsStatus = 404;
    auto r = svc.getActivity(f.ownerId, forge);
    REQUIRE(r.isOk());
    CHECK(r.value()["commits"].is_null());
    REQUIRE(r.value()["commits_error"].is_string());
    CHECK(r.value()["commits_error"].get<std::string>().find("FORGE_GITHUB_TOKEN") != std::string::npos);
    CHECK(r.value()["note"]["note"] == "Round 2 merged");
}

TEST_CASE("Item 42: commits come from the worker: pending first, then cached, stale while refreshing",
          "[project_activity][db_required]") {
    if (!canConnectToTestDb()) SKIP("PostgreSQL not available");
    Fixture f;
    BackgroundWorker worker("test-upstream");
    auto automation = f.automation();
    automation.setWorker(&worker);
    ProjectActivityService svc(f.projects, f.github, &automation, [&f] { return f.now(); });
    svc.setWorker(&worker);
    const int forge = f.addProject(f.ownerId, "Forge", "https://github.com/mikeyb20/forge");

    f.gh.delayMs = 50;
    auto first = svc.getActivity(f.ownerId, forge);
    REQUIRE(first.isOk());
    CHECK(isPending(first.value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    f.gh.delayMs = 0;

    auto second = svc.getActivity(f.ownerId, forge);
    REQUIRE(second.isOk());
    REQUIRE_FALSE(isPending(second.value()));
    CHECK(second.value()["commits"].size() == 2);
    CHECK(second.value()["commits_stale"] == false);
    CHECK(f.gh.commitFetches() == 1);

    // Cached for 10 minutes.
    f.clockSeconds = ProjectActivityService::kCacheTtlSeconds - 1;
    REQUIRE(svc.getActivity(f.ownerId, forge).isOk());
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(f.gh.commitFetches() == 1);

    // Expired: the old copy is served as stale while one refresh runs.
    f.clockSeconds = ProjectActivityService::kCacheTtlSeconds + 1;
    f.gh.commitsStatus = 500;
    auto stale = svc.getActivity(f.ownerId, forge);
    REQUIRE(stale.isOk());
    CHECK(stale.value()["commits"].size() == 2);
    CHECK(stale.value()["commits_stale"] == true);
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(f.gh.commitFetches() == 2);
    // The failed refresh keeps the good copy and waits before asking again.
    auto kept = svc.getActivity(f.ownerId, forge);
    REQUIRE(kept.isOk());
    CHECK(kept.value()["commits"].size() == 2);
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(f.gh.commitFetches() == 2);
    worker.stop();
}

// ─── Fix list 32: README and repo stats off the event loop ──────

TEST_CASE("Fix list 32: README and stats come from the worker: 202 at once, then cached, stale while refreshing",
          "[project_github][github]") {
    std::atomic<int> readmeCalls{0}, statsCalls{0};
    std::atomic<int> status{200};
    std::atomic<int> delayMs{300};
    GitHubService gh("", 3600, [&](const std::string& url,
                                   const std::vector<std::pair<std::string, std::string>>&, int) {
        std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        HttpClientResponse r;
        r.statusCode = status;
        if (url.find("/readme") != std::string::npos) {
            ++readmeCalls;
            r.body = "# Forge\n";
        } else {
            ++statsCalls;
            r.body = R"({"stargazers_count":3,"language":"C++","description":"Home server"})";
        }
        return r;
    });
    auto t0 = std::chrono::steady_clock::now();
    std::int64_t clockSeconds = 0;
    gh.setClock([&] { return t0 + std::chrono::seconds(clockSeconds); });
    BackgroundWorker worker("test-upstream");
    gh.setWorker(&worker);
    const std::string url = "https://github.com/mikeyb20/forge";

    // A cache miss answers pending without waiting for GitHub (the fake takes 300 ms).
    auto start = std::chrono::steady_clock::now();
    auto first = gh.readmeJson(url);
    auto firstStats = gh.repoStatsJson(url);
    auto took = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start);
    REQUIRE(first.isOk());
    REQUIRE(firstStats.isOk());
    CHECK(isPending(first.value()));
    CHECK(isPending(firstStats.value()));
    CHECK(took.count() < 100);
    // Asking again while it fetches queues nothing new.
    CHECK(isPending(gh.readmeJson(url).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(readmeCalls == 1);
    CHECK(statsCalls == 1);

    auto readme = gh.readmeJson(url);
    REQUIRE(readme.isOk());
    CHECK(readme.value()["markdown"] == "# Forge\n");
    CHECK(readme.value()["stale"] == false);
    auto stats = gh.repoStatsJson(url);
    REQUIRE(stats.isOk());
    CHECK(stats.value()["stars"] == 3);
    CHECK(stats.value()["language"] == "C++");

    // Expired: served at once, marked stale, one refresh queued.
    clockSeconds = 3601;
    status = 500;
    start = std::chrono::steady_clock::now();
    auto stale = gh.readmeJson(url);
    took = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start);
    REQUIRE(stale.isOk());
    CHECK(stale.value()["markdown"] == "# Forge\n");
    CHECK(stale.value()["stale"] == true);
    CHECK(took.count() < 100);
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(readmeCalls == 2);
    // The refresh failed: the old copy stays, and GitHub isn't asked again for a minute.
    CHECK(gh.readmeJson(url).value()["markdown"] == "# Forge\n");
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(readmeCalls == 2);
    clockSeconds = 3601 + GitHubService::kFailureRetrySeconds + 1;
    status = 200;
    REQUIRE(gh.readmeJson(url).isOk());
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(readmeCalls == 3);
    CHECK(gh.readmeJson(url).value()["stale"] == false);
    // The README refresh didn't make the old stats look fresh.
    CHECK(gh.repoStatsJson(url).value()["stale"] == true);
    worker.stop();
}

TEST_CASE("Fix list 32: a README that GitHub doesn't have is said after one fetch", "[project_github][github]") {
    std::atomic<int> calls{0};
    GitHubService gh("", 3600, [&](const std::string&, const std::vector<std::pair<std::string, std::string>>&, int) {
        ++calls;
        HttpClientResponse r;
        r.statusCode = 404;
        return r;
    });
    BackgroundWorker worker("test-upstream");
    gh.setWorker(&worker);
    const std::string url = "https://github.com/mikeyb20/no-readme";
    CHECK(isPending(gh.readmeJson(url).value()));
    REQUIRE(waitFor([&] { return worker.idle(); }));
    auto r = gh.readmeJson(url);
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::NotFound);
    CHECK(gh.readmeJson("not a url").isErr());
    REQUIRE(waitFor([&] { return worker.idle(); }));
    CHECK(calls == 1);
    worker.stop();
}

TEST_CASE("Fix list 32: without a worker the old fetch-in-place path stays", "[project_github][github]") {
    GitHubService gh("", 3600, [](const std::string&, const std::vector<std::pair<std::string, std::string>>&, int) {
        HttpClientResponse r;
        r.statusCode = 200;
        r.body = "hello";
        return r;
    });
    auto r = gh.readmeJson("https://github.com/a/b");
    REQUIRE(r.isOk());
    CHECK(r.value()["markdown"] == "hello");
    CHECK(r.value()["cached"] == false);
    CHECK(gh.readmeJson("https://github.com/a/b").value()["cached"] == true);
}

TEST_CASE("Audit A-8: the GitHub token goes only with an admin's project",
          "[project_github][github][db_required]") {
    if (!canConnectToTestDb()) SKIP("PostgreSQL not available");
    Logger::setLevel(Logger::Level::ERROR);
    Database db{makeTestDbConfig(2)};
    ProjectService projects{db};
    const auto cleanup = [&] {
        db.execute("DELETE FROM users WHERE username IN ('_a8_admin', '_a8_member')");
    };
    cleanup();
    const auto addUser = [&](const std::string& name, const std::string& role) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', $3) RETURNING id",
                           {name, name + "@test.local", role})->getInt("id");
    };
    const int admin = addUser("_a8_admin", "admin");
    const int member = addUser("_a8_member", "member");

    // The fake GitHub answers a private repo only to the token.
    std::mutex mutex;
    std::vector<std::pair<std::string, bool>> calls;  // url, sent the token
    GitHubService gh("secret-token", 3600,
                     [&](const std::string& url,
                         const std::vector<std::pair<std::string, std::string>>& headers, int) {
                         bool auth = false;
                         for (const auto& [k, v] : headers) {
                             auth = auth || (k == "Authorization" && v == "Bearer secret-token");
                         }
                         std::lock_guard<std::mutex> lock(mutex);
                         calls.emplace_back(url, auth);
                         HttpClientResponse r;
                         r.statusCode = auth ? 200 : 404;
                         if (auth && url.find("/readme") != std::string::npos) {
                             r.body = "# Private\n";
                         } else if (auth && url.find("/commits?") != std::string::npos) {
                             r.body = kCommits;
                         } else if (auth) {
                             r.body = R"({"stargazers_count":1,"language":"C++"})";
                         }
                         return r;
                     });
    const std::string url = "https://github.com/mikeyb20/private-repo";
    const auto body = [&](const std::string& title) {
        return JsonValue{{"title", title}, {"is_public", false}, {"github_url", url}};
    };
    const int adminProject = projects.createProject(admin, body("Mine")).value()["id"].get<int>();
    const int memberProject = projects.createProject(member, body("Copy")).value()["id"].get<int>();
    CHECK(projects.ownerIsAdmin(adminProject));
    CHECK_FALSE(projects.ownerIsAdmin(memberProject));
    CHECK_FALSE(projects.ownerIsAdmin(999999999));

    // The admin's project reads the private README and stats with the token.
    auto mine = gh.readmeJson(url, projects.ownerIsAdmin(adminProject));
    REQUIRE(mine.isOk());
    CHECK(mine.value()["markdown"] == "# Private\n");
    REQUIRE(gh.repoStatsJson(url, true).isOk());

    // The member's copy of the same URL is asked without it and never gets the admin's
    // cached copy.
    auto copy = gh.readmeJson(url, projects.ownerIsAdmin(memberProject));
    REQUIRE(copy.isErr());
    CHECK(copy.error().code == ErrorCode::NotFound);
    CHECK(gh.repoStatsJson(url, false).isErr());
    {
        std::lock_guard<std::mutex> lock(mutex);
        REQUIRE(calls.size() == 4);
        CHECK(calls[0].second);
        CHECK(calls[1].second);
        CHECK_FALSE(calls[2].second);
        CHECK_FALSE(calls[3].second);
    }

    // Project activity: the member's project fetches commits without the token too.
    ProjectActivityService activity(projects, gh, nullptr);
    auto memberActivity = activity.getActivity(member, memberProject);
    REQUIRE(memberActivity.isOk());
    CHECK(memberActivity.value()["commits"].is_null());
    CHECK_FALSE(memberActivity.value()["commits_error"].is_null());
    auto adminActivity = activity.getActivity(admin, adminProject);
    REQUIRE(adminActivity.isOk());
    CHECK(adminActivity.value()["commits"].is_array());

    // The importer and repo lookup (admin-only routes) keep using the token.
    (void)gh.fetchRepo("mikeyb20", "private-repo");
    {
        std::lock_guard<std::mutex> lock(mutex);
        CHECK(calls.back().second);
    }
    cleanup();
    Logger::setLevel(Logger::Level::DEBUG);
}
