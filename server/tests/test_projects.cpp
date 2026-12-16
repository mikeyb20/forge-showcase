#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <vector>
#include <string>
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

static const int PROJECT_TEST_PORT = 18936;
static const std::string PROJECT_STORAGE_PATH = "/tmp/forge_test_project_storage";

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(PROJECT_TEST_PORT));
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

struct ProjectFixture {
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
    int testFileId = 0;
    int testFileId2 = 0;

    ProjectFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        // Create test users
        std::string hash = forge::Crypto::hashPassword("ProjectPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_projtest_user1', '_projtest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_projtest_user2', '_projtest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_projtest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_projtest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        // Create test files
        std::filesystem::remove_all(PROJECT_STORAGE_PATH);
        std::filesystem::create_directories(PROJECT_STORAGE_PATH + "/files");

        {
            std::ofstream f(PROJECT_STORAGE_PATH + "/files/screenshot1.png");
            f << "fake image content 1";
        }
        {
            std::ofstream f(PROJECT_STORAGE_PATH + "/files/screenshot2.png");
            f << "fake image content 2";
        }

        testDb->execute(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'screenshot1.png', $2, 'image/png', 21)",
            {std::to_string(userId), PROJECT_STORAGE_PATH + "/files/screenshot1.png"});
        testDb->execute(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'screenshot2.png', $2, 'image/png', 21)",
            {std::to_string(userId), PROJECT_STORAGE_PATH + "/files/screenshot2.png"});

        auto f1 = testDb->queryOne("SELECT id FROM files WHERE filename = 'screenshot1.png' AND owner_id = $1",
                                    {std::to_string(userId)});
        auto f2 = testDb->queryOne("SELECT id FROM files WHERE filename = 'screenshot2.png' AND owner_id = $1",
                                    {std::to_string(userId)});
        if (f1) testFileId = f1->getInt("id");
        if (f2) testFileId2 = f2->getInt("id");

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_project_server.conf");
            f << "port=" << PROJECT_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_project\n";
            f << "storage_path=" << PROJECT_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_project\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_project\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_project");
        { std::ofstream f("/tmp/forge_test_dist_project/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_project");

        serverConfig = forge::Config::load("/tmp/forge_test_project_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(PROJECT_TEST_PORT);

        if (ready) {
            accessToken = login("_projtest_user1", "ProjectPass123!");
            accessToken2 = login("_projtest_user2", "ProjectPass123!");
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
        testDb->executeRaw("DELETE FROM project_files WHERE project_id IN (SELECT id FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%'))");
        testDb->executeRaw("DELETE FROM notes WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM project_tags WHERE project_id IN (SELECT id FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%'))");
        testDb->executeRaw("DELETE FROM projects WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM media_metadata WHERE file_id IN (SELECT id FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%'))");
        testDb->executeRaw("DELETE FROM share_links WHERE created_by IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_projtest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_projtest%'");
    }

    ~ProjectFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_project");
        std::filesystem::remove_all("/tmp/forge_no_migrations_project");
        std::filesystem::remove_all(PROJECT_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_project_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<ProjectFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<ProjectFixture>();
}

struct ProjectCleanup {
    ~ProjectCleanup() { g_fixture.reset(); }
};
static ProjectCleanup g_cleanup;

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

TEST_CASE("Project: create project", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    std::string body = R"({"title":"My Project","description_md":"# Hello","tags":["rust","cli"],"is_public":true})";
    auto resp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 201);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["title"].get<std::string>() == "My Project");
    CHECK(j["description_md"].get<std::string>() == "# Hello");
    CHECK(j["is_public"].get<bool>() == true);
    CHECK(j["is_featured"].get<bool>() == false);
    CHECK(j.contains("id"));
    CHECK(j["tags"].is_array());
    CHECK(j["tags"].size() == 2);
}

TEST_CASE("Project: a new project is private unless asked (audit A-14)", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto resp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken,
                                         R"({"title":"Default visibility"})"));
    REQUIRE(get_status(resp) == 201);
    CHECK(forge::Json::parse(get_body(resp))["is_public"].get<bool>() == false);
}

TEST_CASE("Project: list projects", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/projects", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("projects"));
    CHECK(j["projects"].is_array());
    CHECK(j["projects"].size() >= 1);
    CHECK(j.contains("has_more"));
    CHECK(j["projects"][0].contains("tags"));
}

TEST_CASE("Project: get project detail", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Create a project first
    std::string body = R"({"title":"Detail Test","tags":["go"]})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    auto resp = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId),
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["title"].get<std::string>() == "Detail Test");
    CHECK(j["tags"].is_array());
    CHECK(j["files"].is_array());
    CHECK(j.contains("owner_username"));
}

TEST_CASE("Project: update project title and tags", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"Old Title","tags":["a"]})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    std::string updateBody = R"({"title":"New Title","tags":["b","c"]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/projects/" + std::to_string(projId),
                                          g_fixture->accessToken, updateBody));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["title"].get<std::string>() == "New Title");
    CHECK(j["tags"].size() == 2);
}

TEST_CASE("Project: delete project", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"Delete Me"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    auto delResp = send_request(authRequest("DELETE", "/api/v1/projects/" + std::to_string(projId),
                                             g_fixture->accessToken));
    CHECK(get_status(delResp) == 204);

    // GET should now return 404
    auto getResp = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId),
                                             g_fixture->accessToken));
    CHECK(get_status(getResp) == 404);
}

TEST_CASE("Project: attach and detach file", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"File Attach Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    // Attach file
    std::string attachBody = R"({"file_id":)" + std::to_string(g_fixture->testFileId)
                           + R"(,"file_type":"screenshot","display_order":0})";
    auto attachResp = send_request(authRequest("POST",
        "/api/v1/projects/" + std::to_string(projId) + "/files",
        g_fixture->accessToken, attachBody));
    REQUIRE(get_status(attachResp) == 201);

    auto attachJ = forge::Json::parse(get_body(attachResp));
    CHECK(attachJ["file_type"].get<std::string>() == "screenshot");
    CHECK(attachJ["filename"].get<std::string>() == "screenshot1.png");

    // Verify in project detail
    auto getResp = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId),
                                             g_fixture->accessToken));
    auto proj = forge::Json::parse(get_body(getResp));
    CHECK(proj["files"].size() == 1);

    // Detach file
    auto detachResp = send_request(authRequest("DELETE",
        "/api/v1/projects/" + std::to_string(projId) + "/files/" + std::to_string(g_fixture->testFileId),
        g_fixture->accessToken));
    CHECK(get_status(detachResp) == 204);

    // Verify removed
    auto getResp2 = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId),
                                              g_fixture->accessToken));
    auto proj2 = forge::Json::parse(get_body(getResp2));
    CHECK(proj2["files"].size() == 0);
}

TEST_CASE("Project: non-owner cannot update/delete private project", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    std::string body = R"({"title":"Private Project","is_public":false})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    // User2 tries to update
    std::string updateBody = R"({"title":"Hacked"})";
    auto updateResp = send_request(authRequest("PUT", "/api/v1/projects/" + std::to_string(projId),
                                                g_fixture->accessToken2, updateBody));
    CHECK(get_status(updateResp) == 403);

    // User2 tries to delete
    auto delResp = send_request(authRequest("DELETE", "/api/v1/projects/" + std::to_string(projId),
                                             g_fixture->accessToken2));
    CHECK(get_status(delResp) == 403);

    // User2 tries to GET private project
    auto getResp = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId),
                                             g_fixture->accessToken2));
    CHECK(get_status(getResp) == 403);
}

TEST_CASE("Project: non-owner can view public project", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    std::string body = R"({"title":"Public Project","is_public":true})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    auto getResp = send_request(authRequest("GET", "/api/v1/projects/" + std::to_string(projId),
                                             g_fixture->accessToken2));
    CHECK(get_status(getResp) == 200);
    auto proj = forge::Json::parse(get_body(getResp));
    CHECK(proj["title"].get<std::string>() == "Public Project");
}

TEST_CASE("Project: cursor-based pagination", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Create 3 projects
    for (int i = 0; i < 3; i++) {
        std::string body = R"({"title":"Pagination )" + std::to_string(i) + R"("})";
        auto r = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
        REQUIRE(get_status(r) == 201);
    }

    // Fetch with limit=2
    auto resp1 = send_request(authRequest("GET", "/api/v1/projects?limit=2", g_fixture->accessToken));
    REQUIRE(get_status(resp1) == 200);
    auto j1 = forge::Json::parse(get_body(resp1));
    CHECK(j1["projects"].size() == 2);
    CHECK(j1["has_more"].get<bool>() == true);
    CHECK(j1.contains("next_cursor"));

    // Fetch next page — URL-encode the cursor (+00 timezone has '+')
    std::string cursor = j1["next_cursor"].get<std::string>();
    std::string encodedCursor;
    for (char c : cursor) {
        if (c == '+') encodedCursor += "%2B";
        else encodedCursor += c;
    }
    auto resp2 = send_request(authRequest("GET", "/api/v1/projects?limit=2&cursor=" + encodedCursor,
                                           g_fixture->accessToken));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["projects"].size() >= 1);
}

TEST_CASE("Project: filter by tag", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Create projects with specific tags
    std::string body1 = R"({"title":"Tagged Rust","tags":["rust","systems"]})";
    send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body1));

    std::string body2 = R"({"title":"Tagged Python","tags":["python","ml"]})";
    send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body2));

    // Filter by "rust" tag
    auto resp = send_request(authRequest("GET", "/api/v1/projects?tag=rust", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["projects"].size() >= 1);
    // All returned projects should have the "rust" tag
    for (const auto& p : j["projects"]) {
        bool hasTag = false;
        for (const auto& t : p["tags"]) {
            if (t.get<std::string>() == "rust") hasTag = true;
        }
        CHECK(hasTag);
    }
}

TEST_CASE("Project: toggle featured", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"Feature Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();
    CHECK(created["is_featured"].get<bool>() == false);

    // Toggle featured on
    auto featResp = send_request(authRequest("PUT",
        "/api/v1/projects/" + std::to_string(projId) + "/featured",
        g_fixture->accessToken));
    REQUIRE(get_status(featResp) == 200);
    auto feat = forge::Json::parse(get_body(featResp));
    CHECK(feat["is_featured"].get<bool>() == true);

    // Filter by featured
    auto listResp = send_request(authRequest("GET", "/api/v1/projects?featured=true",
                                              g_fixture->accessToken));
    REQUIRE(get_status(listResp) == 200);
    auto list = forge::Json::parse(get_body(listResp));
    bool found = false;
    for (const auto& p : list["projects"]) {
        if (p["id"].get<int>() == projId) found = true;
        CHECK(p["is_featured"].get<bool>() == true);
    }
    CHECK(found);
}

TEST_CASE("Project: duplicate file attach rejected", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"Dup File Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int projId = created["id"].get<int>();

    std::string attachBody = R"({"file_id":)" + std::to_string(g_fixture->testFileId)
                           + R"(,"file_type":"screenshot"})";
    send_request(authRequest("POST",
        "/api/v1/projects/" + std::to_string(projId) + "/files",
        g_fixture->accessToken, attachBody));

    // Attach same file again
    auto dupResp = send_request(authRequest("POST",
        "/api/v1/projects/" + std::to_string(projId) + "/files",
        g_fixture->accessToken, attachBody));
    CHECK(get_status(dupResp) == 409);
}

// ─── Showcase fields + public showcase list ───────────────────

// The /api/v1/public routes need a login since public-Forge N1: read them as another
// member (user 1 looking at user 2), who must still see only what the owner made public.
static std::string publicGet(const std::string& path) {
    return "GET " + path + " HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer " +
           g_fixture->accessToken + "\r\nConnection: close\r\n\r\n";
}
static std::string anonGet(const std::string& path) {
    return "GET " + path + " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
}

TEST_CASE("Project: showcase fields on create and update", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"Showcase A","area":"Games","status":"active","sort_order":5,"demo_url":"https://a.example.com"})";
    auto resp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 201);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["area"].get<std::string>() == "Games");
    CHECK(j["status"].get<std::string>() == "active");
    CHECK(j["sort_order"].get<int>() == 5);
    CHECK(j["demo_url"].get<std::string>() == "https://a.example.com");
    int id = j["id"].get<int>();

    // Defaults: no area/status, sort_order 0
    resp = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken,
                                    R"({"title":"Showcase Bare"})"));
    REQUIRE(get_status(resp) == 201);
    j = forge::Json::parse(get_body(resp));
    CHECK(j["area"].is_null());
    CHECK(j["status"].is_null());
    CHECK(j["sort_order"].get<int>() == 0);

    // Update one field, leave the rest
    resp = send_request(authRequest("PUT", "/api/v1/projects/" + std::to_string(id),
                                    g_fixture->accessToken, R"({"status":"shipped"})"));
    REQUIRE(get_status(resp) == 200);
    j = forge::Json::parse(get_body(resp));
    CHECK(j["status"].get<std::string>() == "shipped");
    CHECK(j["area"].get<std::string>() == "Games");
    CHECK(j["sort_order"].get<int>() == 5);

    // Empty string clears
    resp = send_request(authRequest("PUT", "/api/v1/projects/" + std::to_string(id),
                                    g_fixture->accessToken, R"({"area":"","status":""})"));
    REQUIRE(get_status(resp) == 200);
    j = forge::Json::parse(get_body(resp));
    CHECK(j["area"].is_null());
    CHECK(j["status"].is_null());
}

TEST_CASE("Project: showcase fields are validated", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto post = [](const std::string& b) {
        return get_status(send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken, b)));
    };
    CHECK(post(R"({"title":"Bad","status":"done"})") == 400);
    CHECK(post(R"({"title":"Bad","sort_order":"1"})") == 400);
    CHECK(post(R"({"title":"Bad","sort_order":99999999})") == 400);
    CHECK(post(R"({"title":"Bad","area":")" + std::string(65, 'x') + R"("})") == 400);
    CHECK(post(R"({"title":"Bad","demo_url":"https://)" + std::string(5000, 'x') + R"("})") == 400);
}

TEST_CASE("Project: public showcase lists all public projects with paging", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // user2 owns a clean set: three public (orders 2, 1, 1) and one private.
    // Projects are private unless asked (audit A-14), so the public ones say so.
    auto mk = [](const std::string& b) {
        auto r = send_request(authRequest("POST", "/api/v1/projects", g_fixture->accessToken2, b));
        REQUIRE(get_status(r) == 201);
        return forge::Json::parse(get_body(r))["id"].get<int>();
    };
    int c = mk(R"({"title":"SC third","is_public":true,"sort_order":2,"area":"Tools","status":"paused"})");
    int a = mk(R"({"title":"SC first","is_public":true,"sort_order":1,"tags":["rust"]})");
    int b = mk(R"({"title":"SC second","is_public":true,"sort_order":1})");
    mk(R"({"title":"SC private","is_public":false})");

    auto resp = send_request(publicGet("/api/v1/public/users/_projtest_user2/showcase?limit=2"));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["projects"].size() == 2);
    CHECK(j["projects"][0]["id"].get<int>() == a);
    CHECK(j["projects"][1]["id"].get<int>() == b);
    CHECK(j["projects"][0]["tags"][0].get<std::string>() == "rust");
    CHECK(j["has_more"].get<bool>() == true);
    REQUIRE(j["next_cursor"].is_string());

    std::string cursor = j["next_cursor"].get<std::string>();
    resp = send_request(publicGet("/api/v1/public/users/_projtest_user2/showcase?limit=2&cursor=" + cursor));
    REQUIRE(get_status(resp) == 200);
    j = forge::Json::parse(get_body(resp));
    REQUIRE(j["projects"].size() == 1);
    CHECK(j["projects"][0]["id"].get<int>() == c);
    CHECK(j["projects"][0]["area"].get<std::string>() == "Tools");
    CHECK(j["projects"][0]["status"].get<std::string>() == "paused");
    CHECK(j["has_more"].get<bool>() == false);
    CHECK_FALSE(j.contains("next_cursor"));

    CHECK(get_status(send_request(publicGet("/api/v1/public/users/_projtest_user2/showcase?cursor=abc"))) == 400);
    CHECK(get_status(send_request(publicGet("/api/v1/public/users/_projtest_nobody/showcase"))) == 404);
    // No login: 401 for a real and a missing user alike (no username probing).
    CHECK(get_status(send_request(anonGet("/api/v1/public/users/_projtest_user2/showcase"))) == 401);
    CHECK(get_status(send_request(anonGet("/api/v1/public/users/_projtest_nobody/showcase"))) == 401);
}

TEST_CASE("Project: links must be http(s) on create and update", "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    for (const char* bad : {"javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x",
                            "vbscript:x", "//evil.example", "https://", "http:///x",
                            " javascript:alert(1)", "https://a b", "ftp://example.com"}) {
        INFO(bad);
        for (const char* field : {"demo_url", "github_url"}) {
            forge::JsonValue body;
            body["title"] = "Bad link";
            body[field] = bad;
            auto resp = send_request(authRequest("POST", "/api/v1/projects", tok, body.dump()));
            CHECK(get_status(resp) == 400);
        }
    }

    std::string ok = R"({"title":"Good links","demo_url":"HTTPS://demo.example/x?y=1",)"
                     R"("github_url":"http://github.com/a/b"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/projects", tok, ok));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    CHECK(created["demo_url"].get<std::string>() == "HTTPS://demo.example/x?y=1");
    const std::string path = "/api/v1/projects/" + std::to_string(created["id"].get<int>());

    auto badUpdate = send_request(authRequest("PUT", path, tok,
                                              R"j({"demo_url":"javascript:alert(1)"})j"));
    CHECK(get_status(badUpdate) == 400);
    auto badGh = send_request(authRequest("PUT", path, tok,
                                          R"({"github_url":"data:text/html,x"})"));
    CHECK(get_status(badGh) == 400);

    // Rejected updates changed nothing; empty string still clears a link.
    auto clear = send_request(authRequest("PUT", path, tok, R"({"demo_url":""})"));
    REQUIRE(get_status(clear) == 200);
    auto j = forge::Json::parse(get_body(clear));
    CHECK(j["github_url"].get<std::string>() == "http://github.com/a/b");
}

// ─── Add from GitHub (Phase 6 M-23, F-21) ─────────────────────
// GitHub itself is faked in test_github_import.cpp; these calls never reach it.

TEST_CASE("AC-84 GitHub add: lookup and add are admin only", "[project_integration][github_import]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    const std::string lookup = "/api/v1/admin/github/repo?name=forge";
    const std::string add = "/api/v1/admin/github/repo/import";
    const std::string body = R"({"full_name":"mikeyb20/forge"})";

    // No login: 401.
    std::string anonGet = "GET " + lookup + " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    CHECK(get_status(send_request(anonGet)) == 401);
    std::string anonPost = "POST " + add + " HTTP/1.1\r\nHost: localhost\r\n"
                           "Content-Type: application/json\r\nContent-Length: " +
                           std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
    CHECK(get_status(send_request(anonPost)) == 401);

    // A member: 403 on both, and nothing is created.
    auto countRow = [] {
        return g_fixture->testDb->queryOne(
            "SELECT COUNT(*) AS c FROM projects WHERE owner_id IN "
            "(SELECT id FROM users WHERE username LIKE '_projtest%')")->getInt64("c");
    };
    const auto before = countRow();
    CHECK(get_status(send_request(authRequest("GET", lookup, g_fixture->accessToken))) == 403);
    CHECK(get_status(send_request(authRequest("POST", add, g_fixture->accessToken, body))) == 403);
    CHECK(countRow() == before);

    // An admin gets past the check. With no github_default_owner set, a bare
    // name is a 400 that names the setting, and a missing body field is a 400;
    // neither calls GitHub.
    g_fixture->testDb->execute("UPDATE users SET role = 'admin' WHERE username = '_projtest_user2'");
    std::string adminToken = g_fixture->login("_projtest_user2", "ProjectPass123!");
    g_fixture->testDb->execute("UPDATE users SET role = 'member' WHERE username = '_projtest_user2'");
    REQUIRE_FALSE(adminToken.empty());
    auto resp = send_request(authRequest("GET", lookup, adminToken));
    CHECK(get_status(resp) == 400);
    CHECK(get_body(resp).find("github_default_owner") != std::string::npos);
    CHECK(get_status(send_request(authRequest("GET", "/api/v1/admin/github/repo", adminToken))) == 400);
    CHECK(get_status(send_request(authRequest("POST", add, adminToken, R"({"name":"x"})"))) == 400);
    CHECK(countRow() == before);
}

// ─── M-09 / AC-17: nothing about linked notes leaks through /api/v1/public ───

TEST_CASE("Public: no linked note title, body, count or note-only tag in any public route (AC-17)",
          "[project_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken2;

    // Every public route is listed here. A new one must be added, so its response is
    // checked too: count the registrations in AppContext.cpp.
    const std::vector<std::string> routes = {
        "/api/v1/public/users/_projtest_user2",
        "/api/v1/public/users/_projtest_user2/projects?limit=100",
        "/api/v1/public/users/_projtest_user2/showcase?limit=100",
    };
    {
        std::ifstream src(std::string(FORGE_SOURCE_DIR) + "/src/core/AppContext.cpp");
        REQUIRE(src.good());
        std::stringstream ss;
        ss << src.rdbuf();
        const std::string code = ss.str();
        size_t n = 0;
        for (size_t at = code.find("\"/api/v1/public"); at != std::string::npos;
             at = code.find("\"/api/v1/public", at + 1)) {
            ++n;
        }
        CHECK(n == routes.size());
    }

    // A featured public project with a project tag, and two linked notes carrying
    // marker text and a tag only notes use.
    auto r = send_request(authRequest("POST", "/api/v1/projects", tok,
        R"({"title":"Leak check","is_public":true,"tags":["shared-tag"]})"));
    REQUIRE(get_status(r) == 201);
    const int pid = forge::Json::parse(get_body(r))["id"].get<int>();
    REQUIRE(get_status(send_request(authRequest("PUT", "/api/v1/projects/" + std::to_string(pid) +
                                                "/featured", tok, "{}"))) == 200);
    const std::string pidStr = std::to_string(pid);
    for (const char* body : {
             R"({"title":"LEAKTITLE-one","body_md":"LEAKBODY-secret","tags":["leaknoteonly","shared-tag"],"project_id":)",
             R"({"title":"LEAKTITLE-two","body_md":"LEAKBODY-other","state":"inbox","kind":"idea","project_id":)"}) {
        auto n = send_request(authRequest("POST", "/api/v1/notes", tok, std::string(body) + pidStr + "}"));
        REQUIRE(get_status(n) == 201);
    }

    for (const auto& route : routes) {
        auto resp = send_request(publicGet(route));
        INFO(route);
        REQUIRE(get_status(resp) == 200);
        const std::string body = get_body(resp);
        CHECK(body.find("LEAKTITLE") == std::string::npos);
        CHECK(body.find("LEAKBODY") == std::string::npos);
        CHECK(body.find("leaknoteonly") == std::string::npos);
        // No note count or note list under any name.
        CHECK(body.find("note") == std::string::npos);
    }

    // The project and its own tag still show (the shape is unchanged).
    auto list = forge::Json::parse(get_body(send_request(
        publicGet("/api/v1/public/users/_projtest_user2/showcase?limit=100"))));
    bool found = false;
    for (const auto& p : list["projects"]) {
        if (p["id"].get<int>() != pid) continue;
        found = true;
        CHECK(p["tags"] == forge::Json::parse(R"(["shared-tag"])"));
    }
    CHECK(found);
}
