// Add a project from GitHub by naming the repo (Phase 6 M-23: F-21, AC-79 to AC-85,
// D-46, D-51). GitHub is faked through GitHubService's HttpGetFn; Postgres is real.
// The admin-only checks over HTTP (AC-84) are in test_projects.cpp.
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <mutex>
#include <thread>
#include <filesystem>
#include <unordered_map>
#include <fstream>
#include <regex>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "db/Database.h"
#include "services/GitHubService.h"
#include "services/GithubImportService.h"
#include "services/ProjectService.h"
#include "util/BackgroundWorker.h"
#include "util/Json.h"
#include "util/Pending.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge;
using namespace forge::test;

namespace {

constexpr const char* kUser = "_ghimp_admin";
constexpr const char* kOwner = "ghimp-owner";

// A fake GitHub that knows one repo, kOwner/ghimp-forge, and answers 404 for
// any other. status forces a reply code (0 = unreachable).
struct FakeGitHub {
    std::atomic<int> status{200};
    std::atomic<int> delayMs{0};  // item 28: a slow GitHub
    std::string description = "Custom HTTP server";
    std::vector<std::string> urls;
    std::vector<int> timeouts;
    std::unordered_map<std::string, std::string> headers;
    std::mutex mutex;  // the worker thread calls handle()

    size_t calls() {
        std::lock_guard<std::mutex> lock(mutex);
        return urls.size();
    }

    HttpClientResponse handle(const std::string& url, int timeoutSeconds) {
        if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs.load()));
        std::lock_guard<std::mutex> lock(mutex);
        urls.push_back(url);
        timeouts.push_back(timeoutSeconds);
        HttpClientResponse r;
        r.statusCode = status;
        r.headers = headers;
        if (status != 200) return r;
        if (url != std::string("https://api.github.com/repos/") + kOwner + "/ghimp-forge") {
            r.statusCode = 404;
            r.body = R"({"message":"Not Found"})";
            return r;
        }
        JsonValue j = {{"id", 42},
                       {"name", "ghimp-forge"},
                       {"full_name", std::string(kOwner) + "/ghimp-forge"},
                       {"private", true},
                       {"html_url", std::string("https://github.com/") + kOwner + "/ghimp-forge"},
                       {"pushed_at", "2026-12-07T21:15:00Z"},
                       {"stargazers_count", 3}};
        j["description"] = description.empty() ? JsonValue(nullptr) : JsonValue(description);
        r.body = j.dump();
        return r;
    }
};

struct ImportFixture {
    Database db{makeTestDbConfig(2)};
    ProjectService projects{db};
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [this](const std::string& url,
                                const std::vector<std::pair<std::string, std::string>>&,
                                int timeoutSeconds) { return gh.handle(url, timeoutSeconds); }};
    int userId = 0;

    ImportFixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        userId = db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                             "VALUES ($1, $2, 'x', 'admin') RETURNING id",
                             {kUser, std::string(kUser) + "@test.local"})
                     ->getInt("id");
    }
    ~ImportFixture() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }
    void cleanup() {
        db.execute("DELETE FROM projects WHERE github_url ILIKE $1", {"%" + std::string(kOwner) + "/%"});
        db.execute("DELETE FROM users WHERE username = $1", {kUser});  // cascades projects
    }
    GithubImportService service(const std::string& defaultOwner = kOwner) {
        return GithubImportService(db, github, projects, defaultOwner);
    }
    int64_t projectCount() {
        return db.queryOne("SELECT COUNT(*) AS c FROM projects WHERE github_url ILIKE $1",
                           {"%" + std::string(kOwner) + "/%"})
            ->getInt64("c");
    }
};

// ─── Source scans for AC-83 ─────────────────────────────────

const std::filesystem::path kSrc = std::filesystem::path(FORGE_SOURCE_DIR) / "src";

std::string readFile(const std::filesystem::path& p) {
    std::ifstream f(p, std::ios::binary);
    std::stringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

std::vector<std::filesystem::path> sourceFiles() {
    std::vector<std::filesystem::path> out;
    for (const auto& e : std::filesystem::recursive_directory_iterator(kSrc)) {
        if (!e.is_regular_file()) continue;
        auto ext = e.path().extension().string();
        if (ext == ".cpp" || ext == ".h") out.push_back(e.path());
    }
    return out;
}

} // namespace

// ─── Lookup ─────────────────────────────────────────────────

TEST_CASE("AC-80 GitHub add: lookup previews exactly the one named repo and adds nothing",
          "[github_import][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto svc = f.service();

    auto r = svc.lookup("ghimp-forge");
    REQUIRE(r.isOk());
    const auto& j = r.value();
    CHECK(j["full_name"] == std::string(kOwner) + "/ghimp-forge");
    CHECK(j["name"] == "ghimp-forge");
    CHECK(j["description"] == "Custom HTTP server");
    CHECK(j["private"] == true);
    CHECK(j["pushed_at"] == "2026-12-07T21:15:00Z");
    CHECK(j["html_url"] == std::string("https://github.com/") + kOwner + "/ghimp-forge");
    CHECK(j["already_imported"] == false);
    CHECK(j.size() == 7);  // the preview only: no list, no counts (AC-79)

    // One GET /repos/{owner}/{name}, with the short event-loop timeout.
    REQUIRE(f.gh.urls.size() == 1);
    CHECK(f.gh.urls[0] == std::string("https://api.github.com/repos/") + kOwner + "/ghimp-forge");
    CHECK(f.gh.timeouts[0] == GithubImportService::kHttpTimeoutSeconds);
    CHECK(f.projectCount() == 0);

    // No description: null, not "".
    f.gh.description = "";
    auto r2 = svc.lookup(std::string(kOwner) + "/ghimp-forge");
    REQUIRE(r2.isOk());
    CHECK(r2.value()["description"].is_null());
}

TEST_CASE("AC-79 GitHub add: a typed name is name or owner/name; github_default_owner fills the owner",
          "[github_import]") {
    auto check = [](const std::string& defaultOwner, const std::string& typed,
                    const std::string& owner, const std::string& name) {
        auto split = GithubImportService::resolveName(typed, defaultOwner);
        if (owner.empty()) {
            REQUIRE(split.isErr());
            CHECK(split.error().code == ErrorCode::BadRequest);
            return split.error().message;
        }
        REQUIRE(split.isOk());
        CHECK(split.value().first == owner);
        CHECK(split.value().second == name);
        return std::string();
    };

    check("mikeyb20", "forge", "mikeyb20", "forge");
    check("mikeyb20", "  forge  ", "mikeyb20", "forge");
    check(" mikeyb20 ", "forge", "mikeyb20", "forge");
    check("mikeyb20", "someone/thing", "someone", "thing");
    check("", "someone/thing", "someone", "thing");
    auto msg = check("", "forge", "", "");
    CHECK(msg.find("github_default_owner") != std::string::npos);
    check("mikeyb20", "", "", "");
    check("mikeyb20", "a/b/c", "", "");
    check("mikeyb20", "/forge", "", "");
    check("mikeyb20", "owner/", "", "");
    check("mikeyb20", std::string(300, 'x'), "", "");
}

TEST_CASE("AC-79 GitHub add: unsafe names never reach GitHub", "[github_import]") {
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [&gh](const std::string& url,
                               const std::vector<std::pair<std::string, std::string>>&,
                               int t) { return gh.handle(url, t); }};
    for (const char* bad : {"../etc", "a b", "a?x=1", "a#b", "..", "a%2F"}) {
        auto r = github.fetchRepo("mikeyb20", bad);
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadRequest);
    }
    CHECK(gh.urls.empty());
}

// ─── Import ─────────────────────────────────────────────────

TEST_CASE("AC-81 GitHub add: one press creates one private, not featured, active project",
          "[github_import][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto svc = f.service();

    auto r = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(r.isOk());
    const auto& p = r.value();
    CHECK(p["title"] == "ghimp-forge");
    CHECK(p["description_md"] == "Custom HTTP server");
    CHECK(p["github_url"] == std::string("https://github.com/") + kOwner + "/ghimp-forge");
    CHECK(p["status"] == "active");
    CHECK(p["is_public"] == false);
    CHECK(p["is_featured"] == false);
    CHECK(p["owner_id"] == f.userId);
    CHECK(f.projectCount() == 1);
    // The repo is looked up again at import time.
    CHECK(f.gh.urls.size() == 1);

    auto row = f.db.queryOne("SELECT is_public, is_featured, status FROM projects WHERE id = $1",
                             {std::to_string(p["id"].get<int>())});
    REQUIRE(row);
    CHECK_FALSE(row->getBool("is_public"));
    CHECK_FALSE(row->getBool("is_featured"));
    CHECK(row->get("status") == "active");

    // The preview now says it is already in Forge.
    auto again = svc.lookup("ghimp-forge");
    REQUIRE(again.isOk());
    CHECK(again.value()["already_imported"] == true);
}

TEST_CASE("AC-82 GitHub add: an unknown name says so and adds nothing",
          "[github_import][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto svc = f.service();

    auto r = svc.lookup("no-such-repo");
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::NotFound);
    CHECK(r.error().message.find(std::string(kOwner) + "/no-such-repo") != std::string::npos);

    auto imp = svc.importRepo(f.userId, std::string(kOwner) + "/no-such-repo");
    REQUIRE(imp.isErr());
    CHECK(imp.error().code == ErrorCode::NotFound);
    CHECK(f.projectCount() == 0);

    auto bare = svc.importRepo(f.userId, "ghimp-forge");  // full_name must be owner/name
    REQUIRE(bare.isErr());
    CHECK(bare.error().code == ErrorCode::BadRequest);
    CHECK(f.projectCount() == 0);
}

TEST_CASE("AC-82 GitHub add: a repo that already has a project (by github_url) is refused",
          "[github_import][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto svc = f.service();

    // An older project typed the link differently: http, www., case, ".git", slash.
    f.db.execute("INSERT INTO projects (owner_id, title, github_url) VALUES ($1, 'Old', $2)",
                 {std::to_string(f.userId),
                  std::string("http://www.GitHub.com/") + kOwner + "/GHIMP-forge.git/"});
    REQUIRE(f.projectCount() == 1);

    auto look = svc.lookup("ghimp-forge");
    REQUIRE(look.isOk());
    CHECK(look.value()["already_imported"] == true);

    auto imp = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(imp.isErr());
    CHECK(imp.error().code == ErrorCode::Conflict);
    CHECK(imp.error().message.find("already") != std::string::npos);
    CHECK(f.projectCount() == 1);

    // A second press after a good one adds nothing either.
    f.db.execute("DELETE FROM projects WHERE owner_id = $1", {std::to_string(f.userId)});
    REQUIRE(svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge").isOk());
    auto second = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(second.isErr());
    CHECK(second.error().code == ErrorCode::Conflict);
    CHECK(f.projectCount() == 1);

    // A different repo whose name only starts the same is not a match.
    f.db.execute("UPDATE projects SET github_url = $1 WHERE owner_id = $2",
                 {std::string("https://github.com/") + kOwner + "/ghimp-forge-old",
                  std::to_string(f.userId)});
    auto other = svc.lookup("ghimp-forge");
    REQUIRE(other.isOk());
    CHECK(other.value()["already_imported"] == false);
}

TEST_CASE("AC-85 GitHub add: unreachable or a token that cannot read names the token setting",
          "[github_import][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    ImportFixture f;
    auto svc = f.service();

    struct Case { int status; ErrorCode code; };
    for (auto c : {Case{0, ErrorCode::BadGateway}, Case{401, ErrorCode::BadGateway},
                   Case{403, ErrorCode::BadGateway}, Case{500, ErrorCode::BadGateway}}) {
        CAPTURE(c.status);
        f.gh.status = c.status;
        auto look = svc.lookup("ghimp-forge");
        REQUIRE(look.isErr());
        CHECK(look.error().code == c.code);
        CHECK(look.error().message.find("FORGE_GITHUB_TOKEN") != std::string::npos);
        auto imp = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
        REQUIRE(imp.isErr());
        CHECK(imp.error().code == c.code);
    }
    CHECK(f.gh.urls.size() == 8);
    CHECK(f.projectCount() == 0);

    // A repo the token cannot see is a 404 from GitHub: say so, naming the token.
    f.gh.status = 200;
    auto hidden = svc.lookup("private-elsewhere");
    REQUIRE(hidden.isErr());
    CHECK(hidden.error().code == ErrorCode::NotFound);
    CHECK(hidden.error().message.find("FORGE_GITHUB_TOKEN") != std::string::npos);

    // Rate limit is its own error.
    f.gh.status = 403;
    f.gh.headers = {{"x-ratelimit-remaining", "0"}};
    auto limited = svc.lookup("ghimp-forge");
    REQUIRE(limited.isErr());
    CHECK(limited.error().code == ErrorCode::TooManyRequests);
    CHECK(f.projectCount() == 0);
}

// ─── AC-83: one caller, no list route, no list call ─────────

TEST_CASE("AC-83 GitHub add: importRepo has exactly one caller, the admin endpoint",
          "[github_import]") {
    const std::regex call(R"((\.|->)importRepo\s*\()");
    std::vector<std::string> callers;
    for (const auto& p : sourceFiles()) {
        const std::string text = readFile(p);
        for (auto it = std::sregex_iterator(text.begin(), text.end(), call);
             it != std::sregex_iterator(); ++it) {
            callers.push_back(std::filesystem::relative(p, kSrc).string());
        }
    }
    REQUIRE(callers.size() == 1);
    CHECK(callers[0] == "api/GithubImportController.cpp");

    // The controller method that calls it is bound to one route only, with the
    // admin middleware.
    const std::string app = readFile(kSrc / "core/AppContext.cpp");
    CHECK(app.find("router.post(\"/api/v1/admin/github/repo/import\", {authMw, adminMw},") !=
          std::string::npos);
    std::size_t adds = 0;
    for (auto pos = app.find("gic->add("); pos != std::string::npos;
         pos = app.find("gic->add(", pos + 1)) {
        ++adds;
    }
    CHECK(adds == 1);
    // No scheduled job or start-up path knows the import service.
    CHECK(readFile(kSrc / "services/SchedulerService.cpp").find("GithubImport") ==
          std::string::npos);
    CHECK(readFile(kSrc / "main.cpp").find("GithubImport") == std::string::npos);
    CHECK(app.find("registerHandler(\"github") == std::string::npos);
}

TEST_CASE("AC-83 GitHub add: the server has no route that lists repos and never calls a GitHub list",
          "[github_import]") {
    // Every route registered in the server.
    const std::regex route(R"re(router\.(get|post|put|del|patch)\(\s*"([^"]+)")re");
    std::vector<std::string> paths;
    for (const auto& p : sourceFiles()) {
        const std::string text = readFile(p);
        for (auto it = std::sregex_iterator(text.begin(), text.end(), route);
             it != std::sregex_iterator(); ++it) {
            paths.push_back((*it)[2].str());
        }
    }
    REQUIRE(paths.size() > 50);  // the scan found the route table

    // Only these routes mention GitHub or repos, and each returns one repo.
    const std::set<std::string> allowed = {
        "/api/v1/admin/github/repo",          // one named repo's preview
        "/api/v1/admin/github/repo/import",   // one project
        "/api/v1/projects/:id/github-stats",  // one project's repo stats
    };
    std::vector<std::string> offending;
    for (const auto& path : paths) {
        std::string lower = path;
        for (auto& ch : lower) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        if ((lower.find("repo") != std::string::npos || lower.find("github") != std::string::npos) &&
            allowed.count(path) == 0) {
            offending.push_back(path);
        }
    }
    CHECK(offending.empty());
    CHECK(std::count(paths.begin(), paths.end(), "/api/v1/admin/github/repo") == 1);

    // Every GitHub API URL the server builds is under /repos/{owner}/{name}:
    // no /user/repos, /users/x/repos, /orgs/x/repos, /search/*, /installation/*.
    // URLs are built on the API base (github_api_url, default https://api.github.com):
    // `apiUrl_ + "/repos/..."`, or a literal api.github.com/ path.
    const std::regex apiUrl(R"((?:api\.github\.com|apiUrl_\s*\+\s*")/([A-Za-z_]*))");
    int seen = 0;
    std::vector<std::string> badCalls;
    for (const auto& p : sourceFiles()) {
        const std::string text = readFile(p);
        const std::string rel = std::filesystem::relative(p, kSrc).string();
        for (auto it = std::sregex_iterator(text.begin(), text.end(), apiUrl);
             it != std::sregex_iterator(); ++it) {
            if ((*it)[1].str() != "repos") badCalls.push_back(rel + ": " + (*it)[0].str());
            ++seen;
        }
        for (const char* banned : {"/user/repos", "/search/repositories", "/search/code",
                                   "/installation/repositories", "/orgs/"}) {
            if (text.find(banned) != std::string::npos) badCalls.push_back(rel + ": " + banned);
        }
    }
    CHECK(badCalls.empty());
    CHECK(seen > 0);
}

// ─── Item 28: GitHub is asked on the background worker ──────────

namespace {

template <typename Pred>
bool waitUntil(Pred pred, std::chrono::milliseconds limit = std::chrono::seconds(15)) {
    const auto end = std::chrono::steady_clock::now() + limit;
    while (std::chrono::steady_clock::now() < end) {
        if (pred()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return pred();
}

long long msSince(std::chrono::steady_clock::time_point t0) {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0)
        .count();
}

}  // namespace

TEST_CASE("Item 28 GitHub add: lookup and add answer pending at once while GitHub is slow",
          "[github_import][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    ImportFixture f;
    f.gh.delayMs = 600;
    BackgroundWorker worker("test-upstream");
    auto svc = f.service();
    svc.setWorker(&worker);

    auto t0 = std::chrono::steady_clock::now();
    auto first = svc.lookup("ghimp-forge");
    CHECK(msSince(t0) < 100);
    REQUIRE(first.isOk());
    CHECK(isPending(first.value()));
    CHECK(first.value()["state"] == "looking_up");
    CHECK(isPending(svc.lookup("GHIMP-owner/ghimp-forge").value()));  // same repo, same job
    REQUIRE(waitUntil([&] { return worker.idle(); }));
    CHECK(f.gh.calls() == 1);

    auto preview = svc.lookup("ghimp-forge");
    REQUIRE(preview.isOk());
    CHECK(preview.value()["full_name"] == std::string(kOwner) + "/ghimp-forge");
    CHECK(preview.value()["already_imported"] == false);

    // Add reuses the fresh lookup: no second GitHub call, the project at once.
    auto added = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(added.isOk());
    CHECK_FALSE(isPending(added.value()));
    CHECK(f.gh.calls() == 1);
    CHECK(f.projectCount() == 1);
    auto again = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(again.isErr());
    CHECK(again.error().code == ErrorCode::Conflict);
    CHECK(f.projectCount() == 1);
}

TEST_CASE("Item 28 GitHub add: an add with no recent lookup has a fetching state",
          "[github_import][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    ImportFixture f;
    f.gh.delayMs = 300;
    BackgroundWorker worker("test-upstream");
    auto svc = f.service();
    svc.setWorker(&worker);

    auto pending = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(pending.isOk());
    CHECK(isPending(pending.value()));
    CHECK(pending.value()["state"] == "fetching");
    CHECK(f.projectCount() == 0);
    REQUIRE(waitUntil([&] { return worker.idle(); }));
    auto added = svc.importRepo(f.userId, std::string(kOwner) + "/ghimp-forge");
    REQUIRE(added.isOk());
    CHECK(added.value()["title"] == "ghimp-forge");
    CHECK(f.projectCount() == 1);
}

TEST_CASE("Item 28 GitHub add: a GitHub error is answered once, then asked again",
          "[github_import][upstream][db_required]") {
    if (!canConnectToTestDb()) SKIP("DB not available");
    ImportFixture f;
    BackgroundWorker worker("test-upstream");
    auto svc = f.service();
    svc.setWorker(&worker);

    CHECK(isPending(svc.lookup("nope").value()));
    REQUIRE(waitUntil([&] { return worker.idle(); }));
    auto missing = svc.lookup("nope");
    REQUIRE(missing.isErr());
    CHECK(missing.error().code == ErrorCode::NotFound);
    CHECK(isPending(svc.lookup("nope").value()));  // a new try asks GitHub again
    REQUIRE(waitUntil([&] { return worker.idle(); }));
    CHECK(f.gh.calls() == 2);

    // Bad names never reach the worker.
    auto bad = svc.lookup("a/b/c");
    REQUIRE(bad.isErr());
    CHECK(bad.error().code == ErrorCode::BadRequest);
    CHECK(f.gh.calls() == 2);
}
