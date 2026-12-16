#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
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

static const int PLAYLIST_TEST_PORT = 18934;
static const std::string PLAYLIST_STORAGE_PATH = "/tmp/forge_test_playlist_storage";

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(PLAYLIST_TEST_PORT));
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
                // No Content-Length (e.g. 204)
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

struct PlaylistFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    std::string accessToken2; // second user
    int userId = 0;
    int userId2 = 0;
    int testFileId = 0;
    int testFileId2 = 0;

    PlaylistFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up
        cleanup();

        // Create test users
        std::string hash = forge::Crypto::hashPassword("PlaylistPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_pltest_user1', '_pltest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_pltest_user2', '_pltest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_pltest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_pltest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        // Create test files (fake audio files for playlist tracks)
        std::filesystem::remove_all(PLAYLIST_STORAGE_PATH);
        std::filesystem::create_directories(PLAYLIST_STORAGE_PATH + "/files");

        // Write dummy files
        {
            std::ofstream f(PLAYLIST_STORAGE_PATH + "/files/test1.mp3");
            f << "fake audio content 1";
        }
        {
            std::ofstream f(PLAYLIST_STORAGE_PATH + "/files/test2.mp3");
            f << "fake audio content 2";
        }

        testDb->execute(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'test1.mp3', $2, 'audio/mpeg', 20)",
            {std::to_string(userId), PLAYLIST_STORAGE_PATH + "/files/test1.mp3"});
        testDb->execute(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'test2.mp3', $2, 'audio/mpeg', 20)",
            {std::to_string(userId), PLAYLIST_STORAGE_PATH + "/files/test2.mp3"});

        auto f1 = testDb->queryOne("SELECT id FROM files WHERE filename = 'test1.mp3' AND owner_id = $1",
                                    {std::to_string(userId)});
        auto f2 = testDb->queryOne("SELECT id FROM files WHERE filename = 'test2.mp3' AND owner_id = $1",
                                    {std::to_string(userId)});
        if (f1) testFileId = f1->getInt("id");
        if (f2) testFileId2 = f2->getInt("id");

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_playlist_server.conf");
            f << "port=" << PLAYLIST_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_playlist\n";
            f << "storage_path=" << PLAYLIST_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_playlist\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_playlist\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_playlist");
        { std::ofstream f("/tmp/forge_test_dist_playlist/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_playlist");

        serverConfig = forge::Config::load("/tmp/forge_test_playlist_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(PLAYLIST_TEST_PORT);

        if (ready) {
            accessToken = login("_pltest_user1", "PlaylistPass123!");
            accessToken2 = login("_pltest_user2", "PlaylistPass123!");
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
        testDb->executeRaw("DELETE FROM playlist_tracks WHERE playlist_id IN (SELECT id FROM playlists WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_pltest%'))");
        testDb->executeRaw("DELETE FROM playlists WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_pltest%')");
        testDb->executeRaw("DELETE FROM media_metadata WHERE file_id IN (SELECT id FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_pltest%'))");
        testDb->executeRaw("DELETE FROM share_links WHERE created_by IN (SELECT id FROM users WHERE username LIKE '_pltest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_pltest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_pltest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_pltest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_pltest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_pltest%'");
    }

    ~PlaylistFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_playlist");
        std::filesystem::remove_all("/tmp/forge_no_migrations_playlist");
        std::filesystem::remove_all(PLAYLIST_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_playlist_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<PlaylistFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<PlaylistFixture>();
}

struct PlaylistCleanup {
    ~PlaylistCleanup() { g_fixture.reset(); }
};
static PlaylistCleanup g_cleanup;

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

TEST_CASE("Playlist: create playlist", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    std::string body = R"({"name":"My Playlist","is_shared":false})";
    auto resp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 201);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["name"].get<std::string>() == "My Playlist");
    CHECK(j["is_shared"].get<bool>() == false);
    CHECK(j["track_count"].get<int>() == 0);
    CHECK(j.contains("id"));
}

TEST_CASE("Playlist: list playlists", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/playlists", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.is_array());
    CHECK(j.size() >= 1);
    CHECK(j[0].contains("track_count"));
}

TEST_CASE("Playlist: add track and get playlist with tracks", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Create a fresh playlist
    std::string createBody = R"({"name":"Track Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    // Add track 1
    std::string addBody = R"({"file_id":)" + std::to_string(g_fixture->testFileId) + "}";
    auto addResp = send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                                             g_fixture->accessToken, addBody));
    REQUIRE(get_status(addResp) == 200);

    // Add track 2
    std::string addBody2 = R"({"file_id":)" + std::to_string(g_fixture->testFileId2) + "}";
    auto addResp2 = send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                                              g_fixture->accessToken, addBody2));
    REQUIRE(get_status(addResp2) == 200);

    // Get playlist with tracks
    auto getResp = send_request(authRequest("GET", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken));
    REQUIRE(get_status(getResp) == 200);

    auto pl = forge::Json::parse(get_body(getResp));
    CHECK(pl["name"].get<std::string>() == "Track Test");
    CHECK(pl["track_count"].get<int>() == 2);
    CHECK(pl["tracks"].is_array());
    CHECK(pl["tracks"].size() == 2);
    CHECK(pl["tracks"][0]["position"].get<int>() == 0);
    CHECK(pl["tracks"][1]["position"].get<int>() == 1);
    CHECK(pl["tracks"][0].contains("filename"));
}

TEST_CASE("Playlist: add track at specific position", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Position Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    // Add track 1 (auto-position 0)
    std::string addBody1 = R"({"file_id":)" + std::to_string(g_fixture->testFileId) + "}";
    send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                              g_fixture->accessToken, addBody1));

    // Add track 2 at position 0 (should shift track 1)
    std::string addBody2 = R"({"file_id":)" + std::to_string(g_fixture->testFileId2) + R"(,"position":0})";
    auto resp = send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                                          g_fixture->accessToken, addBody2));
    REQUIRE(get_status(resp) == 200);

    auto pl = forge::Json::parse(get_body(resp));
    CHECK(pl["tracks"][0]["file_id"].get<int>() == g_fixture->testFileId2);
    CHECK(pl["tracks"][1]["file_id"].get<int>() == g_fixture->testFileId);
}

TEST_CASE("Playlist: remove track re-compacts positions", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Remove Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    // Add both tracks
    send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                              g_fixture->accessToken,
                              R"({"file_id":)" + std::to_string(g_fixture->testFileId) + "}"));
    send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                              g_fixture->accessToken,
                              R"({"file_id":)" + std::to_string(g_fixture->testFileId2) + "}"));

    // Remove first track
    auto delResp = send_request(authRequest("DELETE",
        "/api/v1/playlists/" + std::to_string(plId) + "/tracks/" + std::to_string(g_fixture->testFileId),
        g_fixture->accessToken));
    CHECK(get_status(delResp) == 204);

    // Verify remaining track is at position 0
    auto getResp = send_request(authRequest("GET", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken));
    auto pl = forge::Json::parse(get_body(getResp));
    CHECK(pl["track_count"].get<int>() == 1);
    CHECK(pl["tracks"][0]["position"].get<int>() == 0);
    CHECK(pl["tracks"][0]["file_id"].get<int>() == g_fixture->testFileId2);
}

TEST_CASE("Playlist: reorder via PUT track_order", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Reorder Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    // Add both tracks (order: testFileId, testFileId2)
    send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                              g_fixture->accessToken,
                              R"({"file_id":)" + std::to_string(g_fixture->testFileId) + "}"));
    send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                              g_fixture->accessToken,
                              R"({"file_id":)" + std::to_string(g_fixture->testFileId2) + "}"));

    // Reorder: swap to testFileId2, testFileId
    std::string reorderBody = R"({"track_order":[)" +
        std::to_string(g_fixture->testFileId2) + "," +
        std::to_string(g_fixture->testFileId) + "]}";
    auto resp = send_request(authRequest("PUT", "/api/v1/playlists/" + std::to_string(plId),
                                          g_fixture->accessToken, reorderBody));
    REQUIRE(get_status(resp) == 200);

    auto pl = forge::Json::parse(get_body(resp));
    CHECK(pl["tracks"][0]["file_id"].get<int>() == g_fixture->testFileId2);
    CHECK(pl["tracks"][1]["file_id"].get<int>() == g_fixture->testFileId);
}

TEST_CASE("Playlist: rename via PUT", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Old Name"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    std::string updateBody = R"({"name":"New Name"})";
    auto resp = send_request(authRequest("PUT", "/api/v1/playlists/" + std::to_string(plId),
                                          g_fixture->accessToken, updateBody));
    REQUIRE(get_status(resp) == 200);

    auto pl = forge::Json::parse(get_body(resp));
    CHECK(pl["name"].get<std::string>() == "New Name");
}

TEST_CASE("Playlist: toggle is_shared via PUT", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Share Test","is_shared":false})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    std::string updateBody = R"({"is_shared":true})";
    auto resp = send_request(authRequest("PUT", "/api/v1/playlists/" + std::to_string(plId),
                                          g_fixture->accessToken, updateBody));
    REQUIRE(get_status(resp) == 200);

    auto pl = forge::Json::parse(get_body(resp));
    CHECK(pl["is_shared"].get<bool>() == true);
}

TEST_CASE("Playlist: delete playlist", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Delete Me"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    auto delResp = send_request(authRequest("DELETE", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken));
    CHECK(get_status(delResp) == 204);

    // GET should now return 404
    auto getResp = send_request(authRequest("GET", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken));
    CHECK(get_status(getResp) == 404);
}

TEST_CASE("Playlist: non-owner cannot update/delete private playlist", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    std::string createBody = R"({"name":"Private PL","is_shared":false})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    // User2 tries to update
    std::string updateBody = R"({"name":"Hacked"})";
    auto updateResp = send_request(authRequest("PUT", "/api/v1/playlists/" + std::to_string(plId),
                                                g_fixture->accessToken2, updateBody));
    CHECK(get_status(updateResp) == 403);

    // User2 tries to delete
    auto delResp = send_request(authRequest("DELETE", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken2));
    CHECK(get_status(delResp) == 403);

    // User2 tries to GET private playlist
    auto getResp = send_request(authRequest("GET", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken2));
    CHECK(get_status(getResp) == 403);
}

TEST_CASE("Playlist: non-owner can GET shared playlist", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    std::string createBody = R"({"name":"Shared PL","is_shared":true})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    // User2 can GET shared playlist
    auto getResp = send_request(authRequest("GET", "/api/v1/playlists/" + std::to_string(plId),
                                             g_fixture->accessToken2));
    CHECK(get_status(getResp) == 200);
    auto pl = forge::Json::parse(get_body(getResp));
    CHECK(pl["name"].get<std::string>() == "Shared PL");
}

TEST_CASE("Playlist: duplicate track rejected", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string createBody = R"({"name":"Dup Test"})";
    auto createResp = send_request(authRequest("POST", "/api/v1/playlists", g_fixture->accessToken, createBody));
    REQUIRE(get_status(createResp) == 201);
    auto created = forge::Json::parse(get_body(createResp));
    int plId = created["id"].get<int>();

    std::string addBody = R"({"file_id":)" + std::to_string(g_fixture->testFileId) + "}";
    send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                              g_fixture->accessToken, addBody));

    // Add same track again
    auto dupResp = send_request(authRequest("POST", "/api/v1/playlists/" + std::to_string(plId) + "/tracks",
                                             g_fixture->accessToken, addBody));
    CHECK(get_status(dupResp) == 409);
}

// ─── Track library (GET /api/v1/media/tracks) ─────────────────

TEST_CASE("Media tracks: lists only the caller's audio files with pagination", "[playlist_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    // A non-audio file of the same user must not be listed.
    g_fixture->testDb->execute(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'notes.txt', $2, 'text/plain', 5)",
        {std::to_string(g_fixture->userId), PLAYLIST_STORAGE_PATH + "/files/notes.txt"});
    g_fixture->testDb->execute(
        "INSERT INTO media_metadata (file_id, title, artist, album, duration_seconds) "
        "VALUES ($1, 'Song One', 'The Testers', 'Album A', 61.5) ON CONFLICT (file_id) DO NOTHING",
        {std::to_string(g_fixture->testFileId)});

    auto resp = send_request(authRequest("GET", "/api/v1/media/tracks", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["tracks"].size() == 2);
    CHECK(j["has_more"].get<bool>() == false);
    CHECK_FALSE(j.contains("next_cursor"));
    bool sawTagged = false;
    for (const auto& t : j["tracks"]) {
        CHECK(t["mime_type"].get<std::string>() == "audio/mpeg");
        if (t["file_id"].get<int>() == g_fixture->testFileId) {
            sawTagged = true;
            CHECK(t["title"].get<std::string>() == "Song One");
            CHECK(t["artist"].get<std::string>() == "The Testers");
            CHECK(t["album"].get<std::string>() == "Album A");
            CHECK(t["duration_seconds"].get<double>() > 61.0);
        }
    }
    CHECK(sawTagged);

    SECTION("limit=1 pages through both tracks with the cursor") {
        auto p1 = send_request(authRequest("GET", "/api/v1/media/tracks?limit=1", g_fixture->accessToken));
        REQUIRE(get_status(p1) == 200);
        auto j1 = forge::Json::parse(get_body(p1));
        REQUIRE(j1["tracks"].size() == 1);
        REQUIRE(j1["has_more"].get<bool>() == true);
        std::string ca = j1["next_cursor"]["created_at"].get<std::string>();
        int cid = j1["next_cursor"]["id"].get<int>();
        // created_at is raw Postgres text with spaces and '+'; encode them for the query string.
        std::string enc;
        for (char c : ca) {
            if (c == ' ') enc += "%20";
            else if (c == '+') enc += "%2B";
            else if (c == ':') enc += "%3A";
            else enc += c;
        }
        auto p2 = send_request(authRequest("GET",
            "/api/v1/media/tracks?limit=1&cursor_created_at=" + enc + "&cursor_id=" + std::to_string(cid),
            g_fixture->accessToken));
        REQUIRE(get_status(p2) == 200);
        auto j2 = forge::Json::parse(get_body(p2));
        REQUIRE(j2["tracks"].size() == 1);
        CHECK(j2["has_more"].get<bool>() == false);
        CHECK(j2["tracks"][0]["file_id"].get<int>() != j1["tracks"][0]["file_id"].get<int>());
    }

    SECTION("another user sees none of these tracks") {
        auto r2 = send_request(authRequest("GET", "/api/v1/media/tracks", g_fixture->accessToken2));
        REQUIRE(get_status(r2) == 200);
        CHECK(forge::Json::parse(get_body(r2))["tracks"].size() == 0);
    }

    SECTION("bad cursors are rejected with 400") {
        CHECK(get_status(send_request(authRequest("GET",
            "/api/v1/media/tracks?cursor_id=5", g_fixture->accessToken))) == 400);
        CHECK(get_status(send_request(authRequest("GET",
            "/api/v1/media/tracks?cursor_created_at=garbage&cursor_id=5", g_fixture->accessToken))) == 400);
        CHECK(get_status(send_request(authRequest("GET",
            "/api/v1/media/tracks?cursor_created_at=2026-01-01&cursor_id=abc", g_fixture->accessToken))) == 400);
    }

    SECTION("requires authentication") {
        auto r = send_request("GET /api/v1/media/tracks HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        CHECK(get_status(r) == 401);
    }
}
