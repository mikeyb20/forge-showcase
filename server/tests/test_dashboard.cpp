#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <regex>
#include <set>
#include <sstream>
#include <string>
#include <thread>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/Server.h"
#include "db/Database.h"
#include "services/DashboardService.h"
#include "services/SecurityAlertService.h"
#include "services/SystemStatsService.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Quota.h"
#include "util/Logger.h"
#include "test_helpers.h"
#include "http_test_helpers.h"

using namespace forge::test;

static const bool cryptoInitialized = [] {
    forge::Crypto::init();
    return true;
}();

static const int DASHBOARD_TEST_PORT = 18938;
static const char* kBackupStatusPath = "/tmp/forge_test_dashboard_last_success";

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(DASHBOARD_TEST_PORT));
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

// ─── Server Fixture ──────────────────────────────────────────

struct DashboardFixture {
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
    int adminUserId = 0;
    std::string adminToken;
    // Stands in for Open-Meteo: knows only "Toronto"; anything else has no match.
    forge::test::StubHttpServer weatherStub{[](const std::string& target)
                                                -> forge::test::StubHttpServer::Reply {
        if (target.rfind("/v1/search?name=Toronto&", 0) == 0) {
            return {200, R"({"results":[{"name":"Toronto","latitude":43.7,"longitude":-79.42,)"
                         R"("country":"Canada","admin1":"Ontario"}]})"};
        }
        if (target.rfind("/v1/search?", 0) == 0) return {200, R"({"generationtime_ms":0.4})"};
        if (target.rfind("/v1/forecast?", 0) == 0) {
            return {200, R"({"current":{"temperature_2m":12.5,"relative_humidity_2m":60,)"
                         R"("apparent_temperature":11.0,"weather_code":61,"is_day":1},)"
                         R"("daily":{"time":["2026-12-05"],"weather_code":[3],)"
                         R"("temperature_2m_max":[14.0],"temperature_2m_min":[8.0]}})"};
        }
        return {404, "{}"};
    }};
    // Stands in for api.anthropic.com: every Messages call picks the answer skill.
    forge::test::StubHttpServer claudeStub{[](const std::string& target)
                                               -> forge::test::StubHttpServer::Reply {
        if (target != "/v1/messages") return {404, "{}"};
        return {200, R"({"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5",)"
                     R"("content":[{"type":"thinking","thinking":"","signature":"s"},)"
                     R"({"type":"text","text":"{\"skill\":\"answer\",\"args\":{\"text\":\"4\"}}"}],)"
                     R"("stop_reason":"end_turn","stop_details":null,)"
                     R"("usage":{"input_tokens":1000,"output_tokens":100,)"
                     R"("cache_read_input_tokens":0,"cache_creation_input_tokens":0}})"};
    }};

    DashboardFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        // Create test users
        std::string hash = forge::Crypto::hashPassword("DashPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_dashtest_user1', '_dashtest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_dashtest_user2', '_dashtest_user2@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_dashtest_admin', '_dashtest_admin@test.com', $1, 'admin')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_dashtest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_dashtest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");
        auto uAdmin = testDb->queryOne("SELECT id FROM users WHERE username = '_dashtest_admin'");
        if (uAdmin) adminUserId = uAdmin->getInt("id");

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_dashboard_server.conf");
            f << "port=" << DASHBOARD_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_dashboard\n";
            f << "storage_path=/tmp/forge_test_dashboard_storage\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_dashboard\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_dashboard\n";
            f << "log_level=error\n";
            f << "weather_cache_ttl_seconds=1800\n";
            f << "backup_status_path=" << kBackupStatusPath << "\n";
            f << "weather_geocode_url=" << weatherStub.baseUrl() << "/v1/search\n";
            f << "weather_forecast_url=" << weatherStub.baseUrl() << "/v1/forecast\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
            f << "assistant_enabled=true\n";
            f << "assistant_provider=claude\n";
            f << "assistant_llm_url=\n";  // no local fallback here
            // One model call per request, so the stub's single price is the request's cost
            // (routing adds a router call: test_assistant_routing.cpp).
            f << "assistant_routing=false\n";
            f << "assistant_claude_api_key=sk-test-not-real\n";
            f << "assistant_claude_base_url=" << claudeStub.baseUrl() << "\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_dashboard");
        { std::ofstream f("/tmp/forge_test_dist_dashboard/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_dashboard");
        std::filesystem::create_directories("/tmp/forge_test_dashboard_storage");

        serverConfig = forge::Config::load("/tmp/forge_test_dashboard_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(DASHBOARD_TEST_PORT);

        if (ready) {
            accessToken = login("_dashtest_user1", "DashPass123!");
            accessToken2 = login("_dashtest_user2", "DashPass123!");
            adminToken = login("_dashtest_admin", "DashPass123!");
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
        testDb->executeRaw("DELETE FROM runtime_config WHERE key = 'assistant_claude_spend'");
        testDb->executeRaw("DELETE FROM assistant_usage WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_dashtest%')");
        testDb->executeRaw("DELETE FROM runtime_config WHERE updated_by IN (SELECT id FROM users WHERE username LIKE '_dashtest%')");
        testDb->executeRaw("DELETE FROM rss_feeds WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_dashtest%')");
        testDb->executeRaw("DELETE FROM widget_configs WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_dashtest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_dashtest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_dashtest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_dashtest%'");
    }

    ~DashboardFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_dashboard");
        std::filesystem::remove_all("/tmp/forge_no_migrations_dashboard");
        std::filesystem::remove_all("/tmp/forge_test_dashboard_storage");
        std::filesystem::remove("/tmp/forge_test_dashboard_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<DashboardFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<DashboardFixture>();
}

struct DashboardCleanup {
    ~DashboardCleanup() { g_fixture.reset(); }
};
static DashboardCleanup g_cleanup;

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

// ─── Widget Layout Tests ──────────────────────────────────────

TEST_CASE("Dashboard: GET empty layout", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/widgets", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("widgets"));
    CHECK(j["widgets"].is_array());
    CHECK(j["widgets"].size() == 0);
}

TEST_CASE("Dashboard: PUT save two widgets", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"weather","position_x":0,"position_y":0,"width":2,"height":2},
        {"widget_type":"calendar","position_x":2,"position_y":0,"width":2,"height":3}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["widgets"].size() == 2);
    CHECK(j["widgets"][0].contains("id"));
    CHECK(j["widgets"][0]["widget_type"].get<std::string>() == "weather");
    CHECK(j["widgets"][1]["widget_type"].get<std::string>() == "calendar");
}

TEST_CASE("Dashboard: GET after PUT returns saved widgets", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/widgets", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["widgets"].size() == 2);
    CHECK(j["widgets"][0]["position_x"].get<int>() == 0);
    CHECK(j["widgets"][0]["width"].get<int>() == 2);
    CHECK(j["widgets"][1]["height"].get<int>() == 3);
}

TEST_CASE("Dashboard: PUT replaces layout", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Replace with a single widget
    std::string body = R"({"widgets":[
        {"widget_type":"system_stats","position_x":0,"position_y":0,"width":1,"height":1}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["widgets"].size() == 1);
    CHECK(j["widgets"][0]["widget_type"].get<std::string>() == "system_stats");
}

TEST_CASE("Dashboard: PUT empty array clears all", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["widgets"].size() == 0);

    // Confirm with GET
    auto getResp = send_request(authRequest("GET", "/api/v1/dashboard/widgets", g_fixture->accessToken));
    auto getJ = forge::Json::parse(get_body(getResp));
    CHECK(getJ["widgets"].size() == 0);
}

TEST_CASE("Dashboard: PUT accepts now_playing, quick_notes and clock", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"now_playing","position_x":0,"position_y":0,"width":2,"height":1},
        {"widget_type":"quick_notes","position_x":2,"position_y":0,"width":2,"height":2},
        {"widget_type":"clock","position_x":0,"position_y":1,"width":1,"height":1,
         "config":{"countdownLabel":"Trip","countdownDate":"2026-12-24"}}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["widgets"].size() == 3);
    CHECK(j["widgets"][2]["widget_type"].get<std::string>() == "clock");
    CHECK(j["widgets"][2]["config"]["countdownLabel"].get<std::string>() == "Trip");

    // Leave the layout empty for the tests that follow.
    send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, R"({"widgets":[]})"));
}

TEST_CASE("Dashboard: PUT accepts fx_rate, todos and focus_projects", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"fx_rate","position_x":0,"position_y":0,"width":1,"height":1,
         "config":{"series":"FXEURCAD"}},
        {"widget_type":"todos","position_x":1,"position_y":0,"width":2,"height":3},
        {"widget_type":"focus_projects","position_x":3,"position_y":0,"width":1,"height":3}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["widgets"].size() == 3);
    CHECK(j["widgets"][0]["config"]["series"].get<std::string>() == "FXEURCAD");
    CHECK(j["widgets"][2]["widget_type"].get<std::string>() == "focus_projects");

    send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, R"({"widgets":[]})"));
}

// AC-58: the Today's brief card is a dashboard widget.
TEST_CASE("Dashboard: PUT accepts todays_brief", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"todays_brief","position_x":0,"position_y":0,"width":2,"height":2}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["widgets"].size() == 1);
    CHECK(j["widgets"][0]["widget_type"].get<std::string>() == "todays_brief");

    send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, R"({"widgets":[]})"));
}

// AC-135: the Assistant usage widget is a dashboard widget type.
TEST_CASE("Dashboard: PUT accepts assistant_usage", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"assistant_usage","position_x":0,"position_y":0,"width":2,"height":2}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["widgets"].size() == 1);
    CHECK(j["widgets"][0]["widget_type"].get<std::string>() == "assistant_usage");

    send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, R"({"widgets":[]})"));
}

TEST_CASE("Dashboard: fx and automation-state routes need auth and answer without the network (AC-122)",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    for (const char* path : {"/api/v1/dashboard/fx", "/api/v1/dashboard/focus-projects"}) {
        CHECK(get_status(send_request(std::string("GET ") + path +
                                      " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")) == 401);
    }
    // The series allowlist answers before any call to the Bank of Canada.
    auto bad = send_request(authRequest("GET", "/api/v1/dashboard/fx?series=FXCADUSD", g_fixture->accessToken));
    CHECK(get_status(bad) == 400);
    // The test server has no automation_repo: off for everyone.
    auto off = send_request(authRequest("GET", "/api/v1/dashboard/focus-projects", g_fixture->accessToken));
    CHECK(get_status(off) == 503);
    CHECK(get_body(off).find("Automation repo not set") != std::string::npos);
    // M-32: the old to-dos alias is gone; to-dos are served by /api/v1/todos.
    auto gone = send_request(authRequest("GET", "/api/v1/dashboard/todos", g_fixture->accessToken));
    CHECK(get_status(gone) == 404);
    // AC-122: no route books a to-do on a calendar day (booking stays in the automation chat).
    for (const char* req : {"POST /api/v1/todos/1/schedule", "PUT /api/v1/todos/1",
                            "PATCH /api/v1/todos/1"}) {
        std::string r(req);
        auto sp = r.find(' ');
        auto res = send_request(authRequest(r.substr(0, sp), r.substr(sp + 1),
                                            g_fixture->accessToken, R"({"scheduled_date":"2026-12-09"})"));
        INFO(req);
        CHECK(get_status(res) >= 400);
        CHECK(get_status(res) < 500);
    }
}

TEST_CASE("Dashboard: PUT rejects unknown widget_type", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"bogus_type","position_x":0,"position_y":0,"width":1,"height":1}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Dashboard: PUT rejects missing fields", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Missing position_x
    std::string body = R"({"widgets":[
        {"widget_type":"weather","position_y":0,"width":1,"height":1}
    ]})";
    auto resp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Dashboard: PUT requires auth", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[]})";
    std::string req = "PUT /api/v1/dashboard/widgets HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n\r\n" + body;
    auto resp = send_request(req);
    CHECK(get_status(resp) == 401);
}

TEST_CASE("Dashboard: user isolation", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    // User1 saves widgets
    std::string body = R"({"widgets":[
        {"widget_type":"rss_feed","position_x":0,"position_y":0,"width":2,"height":2}
    ]})";
    auto saveResp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(saveResp) == 200);

    // User2 should see empty layout
    auto resp2 = send_request(authRequest("GET", "/api/v1/dashboard/widgets", g_fixture->accessToken2));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["widgets"].size() == 0);
}

TEST_CASE("Dashboard: config_json round-trip", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"widgets":[
        {"widget_type":"weather","position_x":0,"position_y":0,"width":2,"height":2,
         "config":{"location":"London","units":"metric"}}
    ]})";
    auto saveResp = send_request(authRequest("PUT", "/api/v1/dashboard/widgets", g_fixture->accessToken, body));
    REQUIRE(get_status(saveResp) == 200);

    auto getResp = send_request(authRequest("GET", "/api/v1/dashboard/widgets", g_fixture->accessToken));
    REQUIRE(get_status(getResp) == 200);

    auto j = forge::Json::parse(get_body(getResp));
    REQUIRE(j["widgets"].size() >= 1);
    CHECK(j["widgets"][0]["config"]["location"].get<std::string>() == "London");
    CHECK(j["widgets"][0]["config"]["units"].get<std::string>() == "metric");
}

// ─── Weather Tests ────────────────────────────────────────────

namespace {
// Item 18: a cold lookup answers 202 {"pending": true} while the background worker asks
// the upstream; ask again until it is in (as the web widget does).
std::string getUntilReady(const std::string& path, int* pendingSeen = nullptr) {
    std::string resp;
    for (int i = 0; i < 100; ++i) {
        resp = send_request(authRequest("GET", path, g_fixture->accessToken));
        if (get_status(resp) != 202) return resp;
        if (pendingSeen) ++*pendingSeen;
        CHECK(forge::Json::parse(get_body(resp))["pending"] == true);
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return resp;
}
} // namespace

TEST_CASE("Dashboard: GET weather needs no API key", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int pending = 0;
    auto resp = getUntilReady("/api/v1/dashboard/weather?location=Toronto&units=metric", &pending);
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["current"]["temp"].get<double>() == 12.5);
    CHECK(j["current"]["conditions"].get<std::string>() == "Rain");
    CHECK(j["current"]["icon"].get<std::string>() == "10d");
    CHECK(j["current"]["location"].get<std::string>() == "Toronto, Ontario");
    REQUIRE(j["forecast"].size() == 1);
    CHECK(j["forecast"][0]["conditions"].get<std::string>() == "Overcast");
    CHECK(j["cached"].is_boolean());
    CHECK(j["stale"] == false);
    // Served from the cache from now on: 200 at once.
    auto again = send_request(authRequest("GET", "/api/v1/dashboard/weather?location=Toronto&units=metric",
                                          g_fixture->accessToken));
    CHECK(get_status(again) == 200);
    CHECK(forge::Json::parse(get_body(again))["cached"] == true);
}

TEST_CASE("Dashboard: GET weather unknown location returns 404", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // The background lookup fails; its error is the answer for the next minute.
    auto resp = getUntilReady("/api/v1/dashboard/weather?location=Nowhereville");
    CHECK(get_status(resp) == 404);
    CHECK(get_body(resp).find("Location not found") != std::string::npos);
}

TEST_CASE("Dashboard: GET weather missing location returns 400", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/weather", g_fixture->accessToken));
    CHECK(get_status(resp) == 400);
}

// ─── RSS Tests ────────────────────────────────────────────────

TEST_CASE("Dashboard: GET RSS empty feed list", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Clean up any feeds from prior tests
    g_fixture->testDb->execute(
        "DELETE FROM rss_feeds WHERE user_id = $1",
        {std::to_string(g_fixture->userId)});

    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/rss", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("feeds"));
    CHECK(j["feeds"].is_array());
    CHECK(j["feeds"].size() == 0);
}

TEST_CASE("Dashboard: POST RSS with invalid URL returns 400", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"url":"not-a-valid-url"})";
    auto resp = send_request(authRequest("POST", "/api/v1/dashboard/rss", g_fixture->accessToken, body));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Dashboard: DELETE RSS non-existent feed returns 404", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("DELETE", "/api/v1/dashboard/rss/999999", g_fixture->accessToken));
    CHECK(get_status(resp) == 404);
}

// ─── Retired calendar routes ──────────────────────────────────
// The dashboard widget now uses /api/v1/events; the old calendar_events
// endpoints were removed (migration 019 moves their rows into events).

TEST_CASE("Dashboard: retired calendar event routes are gone", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto list = send_request(authRequest(
        "GET", "/api/v1/dashboard/events?start=2026-03-01T00:00:00Z&end=2026-05-01T00:00:00Z",
        g_fixture->accessToken));
    CHECK(get_status(list) == 404);

    std::string body = R"({"title":"Old","start_time":"2026-04-01T10:00:00Z"})";
    auto create = send_request(authRequest("POST", "/api/v1/dashboard/events", g_fixture->accessToken, body));
    CHECK(get_status(create) == 404);
}

// ─── System Stats Tests ──────────────────────────────────────

TEST_CASE("Dashboard: GET stats snapshot", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/stats", g_fixture->adminToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("cpu_percent"));
    CHECK(j.contains("memory_percent"));
    CHECK(j.contains("disk_percent"));
    CHECK(j.contains("uptime_seconds"));
    CHECK(j.contains("active_connections"));
    CHECK(j["uptime_seconds"].is_number());
}

TEST_CASE("Dashboard: GET stats reports the last backup time", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::filesystem::remove(kBackupStatusPath);
    auto none = forge::Json::parse(get_body(
        send_request(authRequest("GET", "/api/v1/dashboard/stats", g_fixture->adminToken))));
    REQUIRE(none.contains("last_backup_at"));
    CHECK(none["last_backup_at"].is_null());

    { std::ofstream f(kBackupStatusPath); f << "2026-12-05T03:00:01-05:00\n"; }
    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/stats?history=true", g_fixture->adminToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["last_backup_at"].get<std::string>() == "2026-12-05T03:00:01-05:00");
    REQUIRE(j["history"].is_array());
    for (const auto& h : j["history"]) CHECK_FALSE(h.contains("last_backup_at"));
    std::filesystem::remove(kBackupStatusPath);
}

TEST_CASE("SystemStatsService reads the backup status file defensively", "[stats][unit]") {
    const std::string path = "/tmp/forge_test_backup_status_unit";
    std::filesystem::remove(path);
    auto write = [&](const std::string& content) { std::ofstream f(path, std::ios::binary); f << content; };

    SECTION("missing file is null") {
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp("").has_value());
    }
    SECTION("date -Is output is returned trimmed") {
        write("2026-12-05T03:00:01-05:00\n");
        auto v = forge::SystemStatsService::readBackupTimestamp(path);
        REQUIRE(v.has_value());
        CHECK(*v == "2026-12-05T03:00:01-05:00");
        forge::SystemStatsService svc("/tmp", path);
        CHECK(svc.lastBackupAt() == v);
    }
    SECTION("UTC and fractional seconds are accepted") {
        write("  2026-12-05T08:00:01.123Z  ");
        CHECK(forge::SystemStatsService::readBackupTimestamp(path) == "2026-12-05T08:00:01.123Z");
    }
    SECTION("empty, garbage and oversized content is null") {
        write("");
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
        write("\n\n");
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
        write("backup failed: disk full");
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
        write("2026-12-05 03:00:01");
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
        write("2026-12-05T03:00:01-05:00 <script>");
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
        write("2026-12-05T03:00:01" + std::string(60, '0'));
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp(path).has_value());
    }
    SECTION("a directory is unreadable, so null") {
        CHECK_FALSE(forge::SystemStatsService::readBackupTimestamp("/tmp").has_value());
    }
    std::filesystem::remove(path);
}

TEST_CASE("Dashboard: GET stats with history", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/dashboard/stats?history=true", g_fixture->adminToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("history"));
    CHECK(j["history"].is_array());
}

TEST_CASE("Dashboard: GET stats requires auth", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/v1/dashboard/stats HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n\r\n";
    auto resp = send_request(req);
    CHECK(get_status(resp) == 401);
}

TEST_CASE("Audit: GET stats is admin-only (server load and disk are not member data)",
          "[dashboard_integration][security]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    CHECK(get_status(send_request(authRequest("GET", "/api/v1/dashboard/stats",
                                              g_fixture->accessToken))) == 403);
    CHECK(get_status(send_request(authRequest("GET", "/api/v1/dashboard/stats",
                                              g_fixture->adminToken))) == 200);
}

// ─── Admin User Management Tests ─────────────────────────────

TEST_CASE("Dashboard: Admin update user role", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->adminToken.empty());

    std::string body = R"({"role":"admin"})";
    auto resp = send_request(authRequest("PUT", "/api/v1/admin/users/" + std::to_string(g_fixture->userId2),
                                          g_fixture->adminToken, body));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["role"].get<std::string>() == "admin");

    // Revert back
    std::string revert = R"({"role":"member"})";
    send_request(authRequest("PUT", "/api/v1/admin/users/" + std::to_string(g_fixture->userId2),
                              g_fixture->adminToken, revert));
}

TEST_CASE("Dashboard: Admin update user forbidden for regular user", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"role":"admin"})";
    auto resp = send_request(authRequest("PUT", "/api/v1/admin/users/" + std::to_string(g_fixture->userId2),
                                          g_fixture->accessToken, body));
    CHECK(get_status(resp) == 403);
}

TEST_CASE("Dashboard: Admin delete user", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->adminToken.empty());

    // Create a throwaway user to delete
    std::string hash = forge::Crypto::hashPassword("DeleteMe123!");
    g_fixture->testDb->execute(
        "INSERT INTO users (username, email, password_hash, role) "
        "VALUES ('_dashtest_delete_me', '_dashtest_delete_me@test.com', $1, 'member')",
        {hash});
    auto uDel = g_fixture->testDb->queryOne("SELECT id FROM users WHERE username = '_dashtest_delete_me'");
    REQUIRE(uDel.has_value());
    int deleteId = uDel->getInt("id");

    // The user owns a file whose content blob is deduplicated with the admin's
    // copy, plus that file's visual-track cache and thumbnail.
    const std::string storage = "/tmp/forge_test_dashboard_storage";
    std::filesystem::create_directories(storage + "/files");
    std::filesystem::create_directories(storage + "/visual");
    std::filesystem::create_directories(storage + "/thumbnails");
    const std::string blob = storage + "/files/_dashtest_shared.mp3";
    { std::ofstream f(blob); f << "shared bytes"; }
    auto addFile = [&](int owner) {
        return g_fixture->testDb->queryOne(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, '_dashtest_shared.mp3', $2, 'audio/mpeg', 12) RETURNING id",
            {std::to_string(owner), blob})->getInt("id");
    };
    const int victimFile = addFile(deleteId);
    const int adminFile = addFile(g_fixture->adminUserId);
    const std::string cache = storage + "/visual/" + std::to_string(victimFile) + ".v1.bin";
    const std::string thumb = storage + "/thumbnails/" + std::to_string(victimFile) + ".jpg";
    { std::ofstream f(cache); f << "cache"; }
    { std::ofstream f(thumb); f << "thumb"; }
    g_fixture->testDb->execute(
        "INSERT INTO image_metadata (file_id, width, height, thumb_path) VALUES ($1, 1, 1, $2)",
        {std::to_string(victimFile), thumb});

    auto resp = send_request(authRequest("DELETE", "/api/v1/admin/users/" + std::to_string(deleteId),
                                          g_fixture->adminToken));
    CHECK(get_status(resp) == 204);

    // Verify gone
    auto check = g_fixture->testDb->queryOne("SELECT id FROM users WHERE id = $1",
                                              {std::to_string(deleteId)});
    CHECK_FALSE(check.has_value());

    // Derived files of the cascaded file rows are unlinked; the shared blob stays.
    CHECK_FALSE(std::filesystem::exists(cache));
    CHECK_FALSE(std::filesystem::exists(thumb));
    CHECK(std::filesystem::exists(blob));

    g_fixture->testDb->execute("DELETE FROM files WHERE id = $1", {std::to_string(adminFile)});
    std::filesystem::remove(blob);
}

TEST_CASE("Dashboard: deleting a user removes their originals, chunk dirs and avatar (E4)",
          "[dashboard_integration][file_service]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->adminToken.empty());

    g_fixture->testDb->execute(
        "INSERT INTO users (username, email, password_hash, role, avatar_path) "
        "VALUES ('_dashtest_e4', '_dashtest_e4@test.com', 'x', 'member', "
        "'/storage/avatars/_dashtest_e4-abc.png')");
    const int victim = g_fixture->testDb->queryOne(
        "SELECT id FROM users WHERE username = '_dashtest_e4'")->getInt("id");

    const std::string storage = "/tmp/forge_test_dashboard_storage";
    const std::string userDir = storage + "/files/" + std::to_string(victim) + "/2026/12";
    std::filesystem::create_directories(userDir);
    std::filesystem::create_directories(storage + "/avatars");
    // Two originals only the victim owns (one in a subfolder of theirs), one deduped blob the
    // admin also owns, an unfinished chunked upload, an avatar.
    const std::string own1 = userDir + "/aaaa1111_mine.txt";
    const std::string own2 = userDir + "/bbbb2222_café.txt";
    const std::string shared = userDir + "/cccc3333_shared.txt";
    const std::string chunks = storage + "/chunks/e4upload0000000000000000000001";
    const std::string avatar = storage + "/avatars/_dashtest_e4-abc.png";
    for (const auto& p : {own1, own2, shared, avatar}) { std::ofstream f(p); f << "bytes"; }
    std::filesystem::create_directories(chunks);
    { std::ofstream f(chunks + "/chunk_000000"); f << "part"; }

    auto addFile = [&](int owner, const std::string& path) {
        g_fixture->testDb->execute(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, 'f.txt', $2, 'text/plain', 5)",
            {std::to_string(owner), path});
    };
    addFile(victim, own1);
    addFile(victim, own2);
    addFile(victim, shared);
    addFile(g_fixture->adminUserId, shared);
    g_fixture->testDb->execute(
        "INSERT INTO chunked_uploads (id, owner_id, filename, total_size, chunk_size, "
        "total_chunks, expires_at) VALUES ('e4upload0000000000000000000001', $1, 'big.bin', "
        "10, 5, 2, NOW() + INTERVAL '1 hour')",
        {std::to_string(victim)});

    auto resp = send_request(authRequest("DELETE", "/api/v1/admin/users/" + std::to_string(victim),
                                          g_fixture->adminToken));
    CHECK(get_status(resp) == 204);

    CHECK_FALSE(std::filesystem::exists(own1));
    CHECK_FALSE(std::filesystem::exists(own2));
    CHECK(std::filesystem::exists(shared));  // the admin's row still points at it
    CHECK_FALSE(std::filesystem::exists(chunks));
    CHECK_FALSE(std::filesystem::exists(avatar));

    g_fixture->testDb->execute("DELETE FROM files WHERE filepath = $1", {shared});
    std::filesystem::remove_all(storage + "/files/" + std::to_string(victim));
}

TEST_CASE("Dashboard: Admin cannot delete self", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->adminToken.empty());

    auto resp = send_request(authRequest("DELETE", "/api/v1/admin/users/" + std::to_string(g_fixture->adminUserId),
                                          g_fixture->adminToken));
    CHECK(get_status(resp) == 400);
}

// ─── Admin Config Tests ──────────────────────────────────────

TEST_CASE("Dashboard: Admin get config", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->adminToken.empty());

    auto resp = send_request(authRequest("GET", "/api/v1/admin/config", g_fixture->adminToken));
    REQUIRE(get_status(resp) == 200);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("config"));
    CHECK(j["config"].is_object());
}

namespace {

int64_t configRows(forge::Database& db, const std::string& key) {
    return db.queryOne("SELECT COUNT(*) AS c FROM runtime_config WHERE key = $1", {key})
        ->getInt64("c");
}

}  // namespace

TEST_CASE("Dashboard: admin config refuses a key off the allow-list (S-08)",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->adminToken.empty());
    auto& db = *g_fixture->testDb;
    db.execute("DELETE FROM runtime_config WHERE key IN ('totally_made_up_key', 'site_name')", {});

    auto resp = send_request(authRequest("PUT", "/api/v1/admin/config", g_fixture->adminToken,
                                         R"({"totally_made_up_key":"1"})"));
    CHECK(get_status(resp) == 400);
    CHECK(configRows(db, "totally_made_up_key") == 0);
}

TEST_CASE("Dashboard: admin config refuses internal state keys (S-08)",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto& db = *g_fixture->testDb;
    for (const auto& key : forge::DashboardService::internalConfigKeys()) {
        if (key.rfind("todo_sync_", 0) == 0) continue;  // 403, audit S-01 (test_todos.cpp)
        auto before = db.queryOne("SELECT value FROM runtime_config WHERE key = $1", {key});
        forge::JsonValue body = forge::JsonValue::object();
        body[key] = "{}";
        auto resp = send_request(authRequest("PUT", "/api/v1/admin/config",
                                             g_fixture->adminToken, body.dump()));
        INFO(key);
        CHECK(get_status(resp) == 400);
        auto after = db.queryOne("SELECT value FROM runtime_config WHERE key = $1", {key});
        CHECK(before.has_value() == after.has_value());
        if (before && after) CHECK(before->get("value") == after->get("value"));
    }
    // The spend cap is the case from the audit.
    CHECK(forge::DashboardService::internalConfigKeys().count("assistant_claude_spend") == 1);
    CHECK(forge::DashboardService::internalConfigKeys().count(
              forge::SecurityAlertService::kStateKey) == 1);
}

TEST_CASE("Dashboard: a mixed admin config body writes nothing (S-08)", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto& db = *g_fixture->testDb;
    db.execute("DELETE FROM runtime_config WHERE key IN ('site_name', 'security_alert_state')", {});
    // Every allow-listed key (none today) plus one internal key: refused as a whole.
    forge::JsonValue body = forge::JsonValue::object();
    for (const auto& key : forge::DashboardService::editableConfigKeys()) body[key] = "x";
    body["security_alert_state"] = "{}";
    body["site_name"] = "Forge Test";
    auto resp = send_request(authRequest("PUT", "/api/v1/admin/config", g_fixture->adminToken,
                                         body.dump()));
    CHECK(get_status(resp) == 400);
    for (auto it = body.begin(); it != body.end(); ++it) CHECK(configRows(db, it.key()) == 0);
}

TEST_CASE("Dashboard: every key the web Settings page may save is on the server allow-list (S-08)",
          "[dashboard]") {
    // The web Server config page edits only ADMIN_CONFIG_EDITABLE_KEYS
    // (packages/forge-sdk/src/api/adminConfig.ts); the server must accept exactly those.
    const std::string path =
        std::string(FORGE_SOURCE_DIR) + "/../packages/forge-sdk/src/api/adminConfig.ts";
    std::ifstream in(path);
    REQUIRE(in.good());
    std::stringstream ss;
    ss << in.rdbuf();
    const std::string ts = ss.str();
    std::smatch decl;
    REQUIRE(std::regex_search(
        ts, decl, std::regex(R"(ADMIN_CONFIG_EDITABLE_KEYS\s*:[^=]*=\s*\[([^\]]*)\])")));
    std::set<std::string> sdkKeys;
    const std::string list = decl[1].str();
    std::regex quoted(R"(['"]([^'"]+)['"])");
    for (auto it = std::sregex_iterator(list.begin(), list.end(), quoted);
         it != std::sregex_iterator(); ++it) {
        sdkKeys.insert((*it)[1].str());
    }
    CHECK(sdkKeys == forge::DashboardService::editableConfigKeys());
    for (const auto& key : sdkKeys) {
        INFO(key);
        CHECK(forge::DashboardService::internalConfigKeys().count(key) == 0);
    }
}

TEST_CASE("Dashboard: admin users list shows the quota that applies (T4)",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    auto& db = *g_fixture->testDb;
    const std::string twoGiB = "2147483648";
    db.execute("UPDATE users SET storage_quota_bytes = $1::bigint "
               "WHERE username IN ('_dashtest_admin', '_dashtest_user1')", {twoGiB});

    auto resp = send_request(authRequest("GET", "/api/v1/admin/users?search=_dashtest_&limit=50",
                                         g_fixture->adminToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    int seen = 0;
    for (const auto& u : j["items"]) {
        const auto name = u["username"].get<std::string>();
        if (name == "_dashtest_admin") {
            CHECK(u["storage_quota_bytes"].get<int64_t>() == forge::kAdminQuotaFloorBytes);
            ++seen;
        } else if (name == "_dashtest_user1") {
            CHECK(u["storage_quota_bytes"].get<int64_t>() == 2147483648LL);
            ++seen;
        }
    }
    CHECK(seen == 2);
}

TEST_CASE("Dashboard: Config forbidden for non-admin", "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto resp = send_request(authRequest("GET", "/api/v1/admin/config", g_fixture->accessToken));
    CHECK(get_status(resp) == 403);
}

// ─── Assistant over Claude (stub Anthropic API) ───────────────

TEST_CASE("Assistant: usage is the caller's own month; admins also see the total",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    CHECK(get_status(send_request("GET /api/v1/assistant/usage HTTP/1.1\r\nHost: localhost\r\n"
                                  "Connection: close\r\n\r\n")) == 401);
    auto mine = send_request(authRequest("GET", "/api/v1/assistant/usage", g_fixture->accessToken));
    REQUIRE(get_status(mine) == 200);
    auto m = forge::Json::parse(get_body(mine));
    CHECK(m["budget_usd"] == 10.0);
    CHECK(m["spent_usd"].is_number());
    CHECK_FALSE(m.contains("total_usd"));

    auto resp = send_request(authRequest("GET", "/api/v1/assistant/usage", g_fixture->adminToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["provider"] == "claude");
    CHECK(j["model"] == "Claude Opus 5.5");
    CHECK(j["claude_configured"] == true);
    CHECK(j["budget_usd"] == 150.0);
    CHECK(j["ceiling_usd"] == 200.0);
    CHECK(j["total_usd"].is_number());
    CHECK(j["month"].get<std::string>().size() == 7);
    CHECK(j["spent_usd"].is_number());

    CHECK(get_status(send_request(authRequest("GET", "/api/v1/assistant/usage/summary",
                                              g_fixture->accessToken))) == 403);
}

TEST_CASE("Assistant: a Claude reply carries its model label and the spend is saved",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto sub = send_request(authRequest("POST", "/api/v1/assistant", g_fixture->accessToken,
                                        R"({"message":"what is 2+2?"})"));
    REQUIRE(get_status(sub) == 202);
    auto jobId = forge::Json::parse(get_body(sub))["job_id"].get<std::string>();

    forge::JsonValue reply;
    for (int i = 0; i < 100 && reply.is_null(); ++i) {
        auto r = send_request(authRequest("GET", "/api/v1/assistant/jobs/" + jobId,
                                          g_fixture->accessToken));
        if (get_status(r) == 200) reply = forge::Json::parse(get_body(r));
        else std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    REQUIRE(reply.is_object());
    CHECK(reply["status"] == "done");
    CHECK(reply["skill"] == "answer");
    CHECK(reply["message"] == "4");
    CHECK(reply["model"] == "Claude Opus 5.5");
    CHECK(reply["provider"] == "claude");
    CHECK(reply["fell_back"] == false);

    // $0.006 (1000 in x $4 + 100 out x $20), persisted by the event loop.
    auto row = g_fixture->testDb->queryOne(
        "SELECT value FROM runtime_config WHERE key = 'assistant_claude_spend'");
    REQUIRE(row);
    auto saved = forge::Json::parse(row->get("value"));
    CHECK(saved["total_usd"].get<double>() >= 0.006 - 1e-9);
    CHECK(saved["users"][std::to_string(g_fixture->userId)].get<double>() >= 0.006 - 1e-9);

    // And one assistant_usage row for the request, written on the event loop.
    auto usage = g_fixture->testDb->queryOne(
        "SELECT count(*)::int AS n FROM assistant_usage WHERE user_id = $1 AND provider = 'claude' "
        "AND skill = 'answer' AND ok AND cost_usd = 0.006",
        {std::to_string(g_fixture->userId)});
    REQUIRE(usage);
    CHECK(usage->getInt("n") >= 1);
}

TEST_CASE("AC-113 Dashboard: fx batch route needs auth and validates the series list",
          "[dashboard_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    CHECK(get_status(send_request("GET /api/v1/dashboard/fx/batch?series=FXUSDCAD HTTP/1.1\r\n"
                                  "Host: localhost\r\nConnection: close\r\n\r\n")) == 401);

    // All answered before any call to the Bank of Canada.
    std::string over;
    for (int i = 0; i < 25; ++i) {
        over += std::string(over.empty() ? "" : "%2C") + "FX" + char('A' + i) + "AACAD";
    }
    for (const std::string& q : {std::string(""), std::string("?series="),
                                 std::string("?series=FXUSDCAD,FXCADUSD"),
                                 std::string("?series=FXUSDCAD%2Cbad"),
                                 "?series=" + over}) {
        auto r = send_request(authRequest("GET", "/api/v1/dashboard/fx/batch" + q, g_fixture->accessToken));
        CHECK(get_status(r) == 400);
    }
}

TEST_CASE("AC-116 To-dos: routes need sign-in and keep each user's list private",
          "[dashboard_integration][todos]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    CHECK(get_status(send_request("GET /api/v1/todos HTTP/1.1\r\n"
                                  "Host: localhost\r\nConnection: close\r\n\r\n")) == 401);
    CHECK(get_status(send_request("POST /api/v1/todos HTTP/1.1\r\nHost: localhost\r\n"
                                  "Content-Type: application/json\r\nContent-Length: 13\r\n"
                                  "Connection: close\r\n\r\n{\"text\":\"hi\"}")) == 401);

    auto added = send_request(authRequest("POST", "/api/v1/todos", g_fixture->accessToken,
                                          R"({"text":"  Call the dentist  ","once":true})"));
    REQUIRE(get_status(added) == 201);
    auto item = forge::Json::parse(get_body(added));
    CHECK(item["text"] == "Call the dentist");
    CHECK(item["once"] == true);
    REQUIRE(item["id"].is_string());
    const std::string id = item["id"].get<std::string>();

    // The other user sees none of it and gets 404 for its id.
    auto other = send_request(authRequest("GET", "/api/v1/todos", g_fixture->accessToken2));
    REQUIRE(get_status(other) == 200);
    auto otherList = forge::Json::parse(get_body(other));
    for (const auto& t : otherList["items"]) CHECK(t["id"] != id);
    CHECK(get_status(send_request(authRequest("POST", "/api/v1/todos/" + id + "/done",
                                              g_fixture->accessToken2))) == 404);
    CHECK(get_status(send_request(authRequest("POST", "/api/v1/todos/" + id + "/drop",
                                              g_fixture->accessToken2))) == 404);

    // Bad input is refused before anything is written.
    CHECK(get_status(send_request(authRequest("POST", "/api/v1/todos", g_fixture->accessToken,
                                              R"({"text":"two\nlines"})"))) == 400);
    CHECK(get_status(send_request(authRequest("POST", "/api/v1/todos", g_fixture->accessToken,
                                              R"({"text":"x","once":"yes"})"))) == 400);
    CHECK(get_status(send_request(authRequest("GET", "/api/v1/todos?status=all",
                                              g_fixture->accessToken))) == 400);

    auto list = send_request(authRequest("GET", "/api/v1/todos?limit=1", g_fixture->accessToken));
    REQUIRE(get_status(list) == 200);
    auto page = forge::Json::parse(get_body(list));
    CHECK(page["source"] == "forge");
    CHECK(page["items"][0]["id"] == id);

    auto done = send_request(authRequest("POST", "/api/v1/todos/" + id + "/done",
                                         g_fixture->accessToken));
    REQUIRE(get_status(done) == 200);
    CHECK(forge::Json::parse(get_body(done))["status"] == "done");
    CHECK(get_status(send_request(authRequest("POST", "/api/v1/todos/" + id + "/done",
                                              g_fixture->accessToken))) == 409);
    // No automation in the test server: there are no jobs to poll.
    CHECK(get_status(send_request(authRequest("GET", "/api/v1/todos/jobs/abc",
                                              g_fixture->accessToken))) == 404);
}
