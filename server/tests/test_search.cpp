#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <set>
#include <string>
#include <vector>
#include <thread>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/Server.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "test_helpers.h"

using namespace forge::test;

static const bool cryptoInitialized = [] {
    forge::Crypto::init();
    return true;
}();

static const int SEARCH_TEST_PORT = 18937;
static const std::string SEARCH_STORAGE_PATH = "/tmp/forge_test_search_storage";

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(SEARCH_TEST_PORT));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return "";
    }

    size_t totalSent = 0;
    while (totalSent < request.size()) {
        ssize_t sent = ::send(sock, request.data() + totalSent,
                              request.size() - totalSent, 0);
        if (sent < 0) { close(sock); return ""; }
        totalSent += static_cast<size_t>(sent);
    }

    std::string response;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(timeoutMs);

    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;

        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, static_cast<int>(remaining));
        if (ret <= 0) break;

        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        response.append(buf, static_cast<size_t>(n));

        auto headerEnd = response.find("\r\n\r\n");
        if (headerEnd != std::string::npos) {
            size_t bodyStart = headerEnd + 4;
            std::string headers = response.substr(0, headerEnd);
            std::string clPrefix = "Content-Length: ";
            auto clPos = headers.find(clPrefix);
            if (clPos == std::string::npos) {
                clPrefix = "content-length: ";
                clPos = headers.find(clPrefix);
            }
            if (clPos != std::string::npos) {
                size_t clValStart = clPos + clPrefix.size();
                size_t clValEnd = headers.find("\r\n", clValStart);
                if (clValEnd == std::string::npos) clValEnd = headers.size();
                size_t contentLength = std::stoul(headers.substr(clValStart, clValEnd - clValStart));
                if (response.size() >= bodyStart + contentLength) break;
            } else {
                break;
            }
        }
    }

    close(sock);
    return response;
}

static int get_status(const std::string& response) {
    auto s1 = response.find(' ');
    if (s1 == std::string::npos) return -1;
    auto s2 = response.find(' ', s1 + 1);
    if (s2 == std::string::npos) return -1;
    try { return std::stoi(response.substr(s1 + 1, s2 - s1 - 1)); }
    catch (...) { return -1; }
}

static std::string get_body(const std::string& response) {
    auto pos = response.find("\r\n\r\n");
    if (pos == std::string::npos) return "";
    return response.substr(pos + 4);
}

static bool wait_for_server(int port, int maxWaitMs = 5000) {
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(maxWaitMs);
    while (std::chrono::steady_clock::now() < deadline) {
        int sock = socket(AF_INET, SOCK_STREAM, 0);
        if (sock < 0) return false;
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<uint16_t>(port));
        inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
        if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
            close(sock);
            return true;
        }
        close(sock);
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return false;
}

// ─── Server Fixture ──────────────────────────────────────────

struct SearchFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    std::string accessToken2;
    int userId = 0;
    int userId2 = 0;

    SearchFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        // Create test users
        std::string hash = forge::Crypto::hashPassword("SearchPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_searchtest_user1', '_searchtest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_searchtest_user2', '_searchtest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_searchtest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_searchtest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        // Create test files
        std::filesystem::remove_all(SEARCH_STORAGE_PATH);
        std::filesystem::create_directories(SEARCH_STORAGE_PATH + "/files");

        {
            std::ofstream f(SEARCH_STORAGE_PATH + "/files/searchable_document.txt");
            f << "searchable content here";
        }

        testDb->execute(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'searchable_document.txt', $2, 'text/plain', 23)",
            {std::to_string(userId), SEARCH_STORAGE_PATH + "/files/searchable_document.txt"});

        // Create test projects
        testDb->execute(
            "INSERT INTO projects (owner_id, title, description_md, is_public) "
            "VALUES ($1, 'Searchable Project Alpha', 'A project about algorithms', true)",
            {std::to_string(userId)});
        testDb->execute(
            "INSERT INTO projects (owner_id, title, description_md, is_public, is_featured) "
            "VALUES ($1, 'Featured Public Beta', 'A featured beta project', true, true)",
            {std::to_string(userId)});
        testDb->execute(
            "INSERT INTO projects (owner_id, title, description_md, is_public, github_url) "
            "VALUES ($1, 'Private Secret Gamma', 'A private project', false, 'https://github.com/test/repo')",
            {std::to_string(userId)});

        // Create a test note (title token 'kappa'; body token 'kubernetes')
        testDb->execute(
            "INSERT INTO notes (owner_id, title, body_md) "
            "VALUES ($1, 'Searchable Note Kappa', 'note body mentioning kubernetes')",
            {std::to_string(userId)});

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_search_server.conf");
            f << "port=" << SEARCH_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_search\n";
            f << "storage_path=" << SEARCH_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_search\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_search\n";
            f << "log_level=error\n";
            f << "github_api_token=\n";
            f << "github_cache_ttl_seconds=60\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_search");
        { std::ofstream f("/tmp/forge_test_dist_search/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_search");

        serverConfig = forge::Config::load("/tmp/forge_test_search_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(SEARCH_TEST_PORT);

        if (ready) {
            accessToken = login("_searchtest_user1", "SearchPass123!");
            accessToken2 = login("_searchtest_user2", "SearchPass123!");
        }
    }

    std::string login(const std::string& username, const std::string& password) {
        std::string body = R"({"username_or_email":")" + username + R"(","password":")" + password + R"("})";
        std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n\r\n" + body;
        std::string resp = send_request(req);
        if (!resp.empty() && get_status(resp) == 200) {
            auto j = forge::Json::parse(get_body(resp));
            return j["access_token"].get<std::string>();
        }
        return "";
    }

    void cleanup() {
        testDb->executeRaw("DELETE FROM project_files WHERE project_id IN (SELECT id FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%'))");
        testDb->executeRaw("DELETE FROM project_tags WHERE project_id IN (SELECT id FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%'))");
        testDb->executeRaw("DELETE FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM media_metadata WHERE file_id IN (SELECT id FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%'))");
        testDb->executeRaw("DELETE FROM share_links WHERE created_by IN (SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM notes WHERE owner_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_searchtest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_searchtest%'");
    }

    ~SearchFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_search");
        std::filesystem::remove_all("/tmp/forge_no_migrations_search");
        std::filesystem::remove_all(SEARCH_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_search_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<SearchFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<SearchFixture>();
}

struct SearchCleanup {
    ~SearchCleanup() { g_fixture.reset(); }
};
static SearchCleanup g_cleanup;

// ─── Helper: build authorized request ─────────────────────────

static std::string authRequest(const std::string& method, const std::string& path,
                                const std::string& token, const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\n"
               "Content-Length: " + std::to_string(body.size()) + "\r\n";
    }
    req += "Connection: close\r\n\r\n" + body;
    return req;
}

// ─── Tests ────────────────────────────────────────────────────

TEST_CASE("Search: type=all returns grouped results", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    auto resp = send_request(authRequest("GET", "/api/v1/search?q=searchable&type=all",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("projects"));
    CHECK(j.contains("files"));
    CHECK(j.contains("users"));
    CHECK(j.contains("messages"));
    CHECK(j.contains("notes"));
    CHECK(j["projects"].is_array());
    CHECK(j["files"].is_array());
    CHECK(j["notes"].is_array());
}

TEST_CASE("Search: type=projects returns only projects", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/search?q=alpha&type=projects",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("projects"));
    CHECK_FALSE(j.contains("files"));
    CHECK_FALSE(j.contains("users"));
    CHECK_FALSE(j.contains("messages"));
}

TEST_CASE("Search: type=files returns only own files", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/search?q=searchable&type=files",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("files"));
    CHECK(j["files"].is_array());

    // User2 should not see user1's files
    auto resp2 = send_request(authRequest("GET", "/api/v1/search?q=searchable&type=files",
                                           g_fixture->accessToken2));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["files"].size() == 0);
}

TEST_CASE("Search: type=notes returns only notes", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/search?q=kappa&type=notes",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("notes"));
    CHECK(j["notes"].is_array());
    CHECK(j["notes"].size() >= 1);
    CHECK_FALSE(j.contains("projects"));
    CHECK_FALSE(j.contains("files"));
    CHECK_FALSE(j.contains("users"));
    CHECK_FALSE(j.contains("messages"));
}

TEST_CASE("Search: note matches on body text", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // 'kubernetes' appears only in body_md, not the title.
    auto resp = send_request(authRequest("GET", "/api/v1/search?q=kubernetes&type=notes",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["notes"].size() >= 1);
}

TEST_CASE("Search: notes are owner-scoped", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // User2 must not see user1's private note.
    auto resp = send_request(authRequest("GET", "/api/v1/search?q=kappa&type=notes",
                                          g_fixture->accessToken2));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["notes"].size() == 0);

    // User1 (owner) can.
    auto resp2 = send_request(authRequest("GET", "/api/v1/search?q=kappa&type=notes",
                                           g_fixture->accessToken));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["notes"].size() >= 1);
}

TEST_CASE("Search: nonexistent query returns empty", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/search?q=xyznonexistent99&type=all",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["projects"].size() == 0);
    CHECK(j["files"].size() == 0);
    CHECK(j["users"].size() == 0);
    CHECK(j["messages"].size() == 0);
}

TEST_CASE("Search: missing q returns 400", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/search",
                                          g_fixture->accessToken));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Search: too short query returns 400", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/search?q=a",
                                          g_fixture->accessToken));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Search: private project not visible to other user", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // User2 searches for the private project
    auto resp = send_request(authRequest("GET", "/api/v1/search?q=gamma&type=projects",
                                          g_fixture->accessToken2));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["projects"].size() == 0);

    // User1 (owner) can see it
    auto resp2 = send_request(authRequest("GET", "/api/v1/search?q=gamma&type=projects",
                                           g_fixture->accessToken));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["projects"].size() >= 1);
}

TEST_CASE("Search: GET /projects/:id/readme with no github_url returns 400", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Create a project without github_url
    std::string body = R"({"title":"No GH URL Readme Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    auto resp = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId) + "/readme",
                                          g_fixture->accessToken));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Search: GET /projects/:id/readme on nonexistent project returns 404", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/projects/99999/readme",
                                          g_fixture->accessToken));
    CHECK(get_status(resp) == 404);
}

TEST_CASE("Search: GET /public/users/:username/projects returns featured public projects", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // A login is required since public-Forge N1; any member may look.
    auto resp = send_request(authRequest("GET", "/api/v1/public/users/_searchtest_user1/projects",
                                         g_fixture->accessToken2));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.is_array());
    // Should contain the featured public project but not the private one
    bool foundFeatured = false;
    bool foundPrivate = false;
    for (const auto& p : j) {
        if (p["title"].get<std::string>() == "Featured Public Beta") foundFeatured = true;
        if (p["title"].get<std::string>() == "Private Secret Gamma") foundPrivate = true;
    }
    CHECK(foundFeatured);
    CHECK_FALSE(foundPrivate);
}

// ─── M-12: note search filters and cursor (AC-27 to AC-29) ───────

namespace {

forge::JsonValue searchJson(const std::string& path) {
    auto resp = send_request(authRequest("GET", path, g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    return forge::Json::parse(get_body(resp));
}

std::set<int> ids(const forge::JsonValue& j) {
    std::set<int> out;
    for (const auto& n : j["notes"]) out.insert(n["id"].get<int>());
    return out;
}

} // namespace

TEST_CASE("Search notes: every kind, filters, archived hidden (AC-27, AC-28)", "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto& db = *g_fixture->testDb;
    const std::string uid = std::to_string(g_fixture->userId);

    auto add = [&](const std::string& kind, const std::string& state, const std::string& extra) {
        auto row = db.queryOne(
            "INSERT INTO notes (owner_id, title, body_md, kind, state, url) VALUES ($1, $2, $3, $4::text, $5, "
            "CASE WHEN $4::text = 'bookmark' THEN 'https://example.com' END) RETURNING id",
            {uid, "zephyrine " + kind + " " + state, "zephyrine body " + extra, kind, state});
        REQUIRE(row);
        return row->getInt("id");
    };
    const int note = add("note", "filed", "");
    const int idea = add("idea", "inbox", "");
    const int bookmark = add("bookmark", "filed", "");
    const int howto = add("howto", "filed", "");
    const int config = add("config", "filed", "");
    const int report = add("report", "filed", "");
    const int archived = add("idea", "archived", "");
    auto proj = db.queryOne("INSERT INTO projects (owner_id, title) VALUES ($1, 'Search proj') RETURNING id", {uid});
    REQUIRE(proj);
    const std::string pid = std::to_string(proj->getInt("id"));
    db.execute("UPDATE notes SET project_id = $1 WHERE id = $2", {pid, std::to_string(howto)});
    db.execute("INSERT INTO tags (owner_id, name) VALUES ($1, 'Zeph-Tag')", {uid});
    db.execute("INSERT INTO note_tags (note_id, tag_id) SELECT $1, id FROM tags WHERE owner_id = $2 "
               "AND name = 'Zeph-Tag'", {std::to_string(idea), uid});
    db.execute("INSERT INTO note_tags (note_id, tag_id) SELECT $1, id FROM tags WHERE owner_id = $2 "
               "AND name = 'Zeph-Tag'", {std::to_string(config), uid});

    // AC-27: every kind is found; archived is hidden by default (AC-08).
    auto all = searchJson("/api/v1/search?q=zephyrine&type=notes&limit=50");
    CHECK(ids(all) == std::set<int>{note, idea, bookmark, howto, config, report});
    CHECK(all["has_more"] == false);
    CHECK_FALSE(all.contains("next_cursor"));
    for (const auto& n : all["notes"]) {
        CHECK(n.contains("kind"));
        CHECK(n["tags"].is_array());
    }
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&limit=50&include_archived=true"))
              .count(archived) == 1);

    // AC-28: kind, tag (any case), project and state narrow the results.
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&kind=idea")) == std::set<int>{idea});
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&tag=zeph-tag")) == std::set<int>{idea, config});
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&tag=zeph-tag&kind=config")) ==
          std::set<int>{config});
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&project_id=" + pid)) == std::set<int>{howto});
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&state=archived")) == std::set<int>{archived});
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=notes&state=inbox")) == std::set<int>{idea});
    // The grouped search applies the same rules to its notes.
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=all")).count(archived) == 0);
    CHECK(ids(searchJson("/api/v1/search?q=zephyrine&type=all&kind=idea")) == std::set<int>{idea});

    auto bad = [](const std::string& path) {
        return get_status(send_request(authRequest("GET", path, g_fixture->accessToken)));
    };
    CHECK(bad("/api/v1/search?q=zephyrine&type=notes&kind=poem") == 400);
    CHECK(bad("/api/v1/search?q=zephyrine&type=notes&state=lost") == 400);
    CHECK(bad("/api/v1/search?q=zephyrine&type=notes&project_id=x") == 400);
    CHECK(bad("/api/v1/search?q=zephyrine&type=notes&cursor=nope") == 400);
    CHECK(bad("/api/v1/search?q=zephyrine&type=notes&cursor=0.5_x") == 400);
}

TEST_CASE("Search notes: cursor pages through every match with no repeats or gaps (AC-29)",
          "[search_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto& db = *g_fixture->testDb;
    const std::string uid = std::to_string(g_fixture->userId);

    // 23 matches with mixed ranks and many exact ties (same text), so the id
    // tiebreak matters across page edges.
    std::set<int> expected;
    for (int i = 0; i < 23; ++i) {
        std::string body = "quillfeather";
        for (int r = 0; r < i % 4; ++r) body += " quillfeather";
        auto row = db.queryOne("INSERT INTO notes (owner_id, title, body_md) VALUES ($1, $2, $3) RETURNING id",
                               {uid, "page note " + std::to_string(i), body});
        REQUIRE(row);
        expected.insert(row->getInt("id"));
    }

    std::vector<int> seen;
    std::vector<double> ranks;
    std::string cursor;
    int pages = 0;
    for (; pages < 20; ++pages) {
        auto j = searchJson("/api/v1/search?q=quillfeather&type=notes&limit=5" +
                            (cursor.empty() ? std::string() : "&cursor=" + cursor));
        CHECK(j["notes"].size() <= 5);
        for (const auto& n : j["notes"]) seen.push_back(n["id"].get<int>());
        if (!j["has_more"].get<bool>()) break;
        REQUIRE(j["next_cursor"].is_string());
        cursor = j["next_cursor"].get<std::string>();
    }
    CHECK(pages >= 4);  // 23 results at 5 a page: five pages, well past two
    CHECK(seen.size() == expected.size());
    CHECK(std::set<int>(seen.begin(), seen.end()) == expected);
}

TEST_CASE("Search: cafe finds café and café finds cafe (E9)", "[search][search_integration][db_required]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto& db = *g_fixture->testDb;
    const std::string uid = std::to_string(g_fixture->userId);

    // Accented text in each searchable table, plain text in one note.
    auto accented = db.queryOne(
        "INSERT INTO notes (owner_id, title, body_md) VALUES ($1, 'Café crème log', 'naïve résumé') "
        "RETURNING id", {uid});
    auto plain = db.queryOne(
        "INSERT INTO notes (owner_id, title, body_md) VALUES ($1, 'Cafe opening hours', 'plain ascii') "
        "RETURNING id", {uid});
    REQUIRE(accented);
    REQUIRE(plain);
    const int accentedId = accented->getInt("id");
    const int plainId = plain->getInt("id");
    db.execute("INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
               "VALUES ($1, 'café crème.jpg', '/tmp/forge_test_search_storage/files/cafe.jpg', 'image/jpeg', 1)",
               {uid});
    db.execute("INSERT INTO projects (owner_id, title, description_md, is_public) "
               "VALUES ($1, 'Crème brûlée planner', 'desserts', true)", {uid});
    db.execute("UPDATE users SET display_name = 'Zoë Brontë' WHERE id = $1", {uid});

    auto get = [&](const std::string& path) {
        auto resp = send_request(authRequest("GET", path, g_fixture->accessToken));
        REQUIRE(get_status(resp) == 200);
        return forge::Json::parse(get_body(resp));
    };
    auto noteIds = [](const forge::JsonValue& j) {
        std::set<int> out;
        for (const auto& n : j["notes"]) out.insert(n["id"].get<int>());
        return out;
    };

    // Plain query finds accented text, accented query finds plain text: both notes either way.
    CHECK(noteIds(get("/api/v1/search?q=cafe&type=notes&limit=50")) ==
          std::set<int>{accentedId, plainId});
    CHECK(noteIds(get("/api/v1/search?q=caf%C3%A9&type=notes&limit=50")) ==
          std::set<int>{accentedId, plainId});
    CHECK(noteIds(get("/api/v1/search?q=resume&type=notes&limit=50")) == std::set<int>{accentedId});

    // Files (the web check: 'cafe' finds 'café crème.jpg'), projects, users.
    auto files = get("/api/v1/search?q=cafe&type=files");
    REQUIRE(files["files"].size() == 1);
    CHECK(files["files"][0]["filename"] == "café crème.jpg");
    CHECK(get("/api/v1/search?q=creme&type=files")["files"].size() == 1);
    CHECK(get("/api/v1/search?q=creme%20brulee&type=projects")["projects"].size() == 1);
    CHECK(get("/api/v1/search?q=zoe%20bronte&type=users")["users"].size() >= 1);

    // Every search trigger (messages included) builds its vector with the same setup.
    auto stale = db.queryOne(
        "SELECT count(*) AS n FROM pg_proc WHERE proname LIKE '%\\_search\\_update' "
        "AND prosrc NOT LIKE '%forge_english%'");
    REQUIRE(stale);
    CHECK(stale->getInt("n") == 0);
    auto msg = db.queryOne(
        "SELECT to_tsvector('forge_english', 'déjà vu café') @@ plainto_tsquery('forge_english', 'deja cafe') AS ok");
    REQUIRE(msg);
    CHECK(msg->getBool("ok"));
}
