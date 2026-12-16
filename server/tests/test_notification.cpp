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

static const int NOTIF_TEST_PORT = 18935;
static const std::string NOTIF_STORAGE_PATH = "/tmp/forge_test_notif_storage";

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(NOTIF_TEST_PORT));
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

struct NotifFixture {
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

    NotifFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        std::string hash = forge::Crypto::hashPassword("NotifPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_nftest_user1', '_nftest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_nftest_user2', '_nftest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_nftest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_nftest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        std::filesystem::create_directories(NOTIF_STORAGE_PATH);

        {
            std::ofstream f("/tmp/forge_test_notif_server.conf");
            f << "port=" << NOTIF_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_notif\n";
            f << "storage_path=" << NOTIF_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_notif\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_notif\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_notif");
        { std::ofstream f("/tmp/forge_test_dist_notif/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_notif");

        serverConfig = forge::Config::load("/tmp/forge_test_notif_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(NOTIF_TEST_PORT);

        if (ready) {
            accessToken = login("_nftest_user1", "NotifPass123!");
            accessToken2 = login("_nftest_user2", "NotifPass123!");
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
        testDb->executeRaw("DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_nftest%')");
        testDb->executeRaw("DELETE FROM notification_preferences WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_nftest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_nftest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_nftest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_nftest%'");
    }

    ~NotifFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_notif");
        std::filesystem::remove_all("/tmp/forge_no_migrations_notif");
        std::filesystem::remove_all(NOTIF_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_notif_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<NotifFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<NotifFixture>();
}

struct NotifCleanup {
    ~NotifCleanup() { g_fixture.reset(); }
};
static NotifCleanup g_cleanup;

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

TEST_CASE("Notification: GET returns empty array initially", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    auto resp = send_request(authRequest("GET", "/api/v1/notifications", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["notifications"].is_array());
    CHECK(j["notifications"].size() == 0);
    CHECK(j["has_more"].get<bool>() == false);
}

TEST_CASE("Notification: GET /count returns 0 initially", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/notifications/count", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["unread_count"].get<int>() == 0);
}

TEST_CASE("Notification: DB-inserted notification is returned by GET", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Insert a notification directly into DB
    g_fixture->testDb->execute(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, 'test_event', 'Test Title', 'Test Body', '/test')",
        {std::to_string(g_fixture->userId)});

    auto resp = send_request(authRequest("GET", "/api/v1/notifications", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["notifications"].size() >= 1);
    auto& first = j["notifications"][0];
    CHECK(first["type"].get<std::string>() == "test_event");
    CHECK(first["title"].get<std::string>() == "Test Title");
    CHECK(first["body"].get<std::string>() == "Test Body");
    CHECK(first["target_url"].get<std::string>() == "/test");
    CHECK(first["is_read"].get<bool>() == false);
}

TEST_CASE("Notification: PUT /:id/read marks as read", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Get first unread notification
    auto listResp = send_request(authRequest("GET", "/api/v1/notifications?unread_only=true",
                                              g_fixture->accessToken));
    auto list = forge::Json::parse(get_body(listResp));
    REQUIRE(list["notifications"].size() >= 1);
    int notifId = list["notifications"][0]["id"].get<int>();

    // Mark it read
    auto resp = send_request(authRequest("PUT", "/api/v1/notifications/" +
                                          std::to_string(notifId) + "/read",
                                          g_fixture->accessToken));
    CHECK(get_status(resp) == 204);

    // Verify it's now read
    auto checkResp = send_request(authRequest("GET", "/api/v1/notifications?unread_only=true",
                                               g_fixture->accessToken));
    auto checkList = forge::Json::parse(get_body(checkResp));
    bool found = false;
    for (const auto& n : checkList["notifications"]) {
        if (n["id"].get<int>() == notifId) found = true;
    }
    CHECK_FALSE(found);
}

TEST_CASE("Notification: PUT /:id/read non-existent ID returns 404", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("PUT", "/api/v1/notifications/999999/read",
                                          g_fixture->accessToken));
    CHECK(get_status(resp) == 404);
}

TEST_CASE("Notification: GET /count reflects unread count", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Insert 2 more unread notifications
    g_fixture->testDb->execute(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, 'test2', 'Count Test 1', '', '/t1')",
        {std::to_string(g_fixture->userId)});
    g_fixture->testDb->execute(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, 'test2', 'Count Test 2', '', '/t2')",
        {std::to_string(g_fixture->userId)});

    auto resp = send_request(authRequest("GET", "/api/v1/notifications/count", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["unread_count"].get<int>() >= 2);
}

TEST_CASE("Notification: PUT /read-all marks all as read", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("PUT", "/api/v1/notifications/read-all", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["marked"].get<int>() >= 0);

    // Count should be 0 now
    auto countResp = send_request(authRequest("GET", "/api/v1/notifications/count", g_fixture->accessToken));
    auto countJ = forge::Json::parse(get_body(countResp));
    CHECK(countJ["unread_count"].get<int>() == 0);
}

TEST_CASE("Notification: cursor-based pagination", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Clean and insert 5 notifications for user2
    g_fixture->testDb->executeRaw(
        "DELETE FROM notifications WHERE user_id = " + std::to_string(g_fixture->userId2));
    for (int i = 1; i <= 5; i++) {
        g_fixture->testDb->execute(
            "INSERT INTO notifications (user_id, type, title, body, target_url) "
            "VALUES ($1, 'page_test', $2, '', '/p')",
            {std::to_string(g_fixture->userId2), "Page " + std::to_string(i)});
    }

    // Fetch first page (limit=2)
    auto resp1 = send_request(authRequest("GET", "/api/v1/notifications?limit=2",
                                           g_fixture->accessToken2));
    REQUIRE(get_status(resp1) == 200);
    auto j1 = forge::Json::parse(get_body(resp1));
    CHECK(j1["notifications"].size() == 2);
    CHECK(j1["has_more"].get<bool>() == true);

    // Use next_cursor for second page
    std::string cursor = j1["next_cursor"].get<std::string>();
    auto resp2 = send_request(authRequest("GET",
        "/api/v1/notifications?limit=2&cursor=" + cursor, g_fixture->accessToken2));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["notifications"].size() == 2);
    CHECK(j2["has_more"].get<bool>() == true);

    // Third page should have 1 item
    std::string cursor2 = j2["next_cursor"].get<std::string>();
    auto resp3 = send_request(authRequest("GET",
        "/api/v1/notifications?limit=2&cursor=" + cursor2, g_fixture->accessToken2));
    REQUIRE(get_status(resp3) == 200);
    auto j3 = forge::Json::parse(get_body(resp3));
    CHECK(j3["notifications"].size() == 1);
    CHECK(j3["has_more"].get<bool>() == false);
}

TEST_CASE("Notification: unread_only filter", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Mark all read for user2 first
    send_request(authRequest("PUT", "/api/v1/notifications/read-all", g_fixture->accessToken2));

    // Insert 1 unread
    g_fixture->testDb->execute(
        "INSERT INTO notifications (user_id, type, title, body, target_url) "
        "VALUES ($1, 'filter_test', 'Unread One', '', '/f')",
        {std::to_string(g_fixture->userId2)});

    auto resp = send_request(authRequest("GET", "/api/v1/notifications?unread_only=true",
                                          g_fixture->accessToken2));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["notifications"].size() == 1);
    CHECK(j["notifications"][0]["title"].get<std::string>() == "Unread One");
}

TEST_CASE("Notification: GET /preferences returns defaults", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/notifications/preferences",
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["preferences"].is_array());
}

TEST_CASE("Notification: PUT /preferences updates preferences", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"preferences":[{"event_type":"chat_message","enabled":false}]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/notifications/preferences",
                                          g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["preferences"].size() >= 1);

    bool found = false;
    for (const auto& p : j["preferences"]) {
        if (p["event_type"].get<std::string>() == "chat_message") {
            CHECK(p["enabled"].get<bool>() == false);
            found = true;
        }
    }
    CHECK(found);

    // Re-enable
    std::string body2 = R"({"preferences":[{"event_type":"chat_message","enabled":true}]})";
    send_request(authRequest("PUT", "/api/v1/notifications/preferences",
                              g_fixture->accessToken, body2));
}

TEST_CASE("Notification: PUT /preferences with bad body returns 400", "[notification_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Missing "preferences" array entirely
    auto resp1 = send_request(authRequest("PUT", "/api/v1/notifications/preferences",
                                           g_fixture->accessToken, "{}"));
    CHECK(get_status(resp1) == 400);

    // Malformed preference entry (missing "enabled")
    std::string badBody = R"({"preferences":[{"event_type":"chat_message"}]})";
    auto resp2 = send_request(authRequest("PUT", "/api/v1/notifications/preferences",
                                           g_fixture->accessToken, badBody));
    CHECK(get_status(resp2) == 400);
}
