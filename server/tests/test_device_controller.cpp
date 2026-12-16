#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <thread>

#include "core/Server.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"
#include "http_test_helpers.h"
#include "test_ports.h"

using namespace forge::test;

namespace {

void cleanupDeviceFixture(forge::Database& db) {
    db.executeRaw(
        "DELETE FROM device_tokens WHERE user_id IN "
        "(SELECT id FROM users WHERE username LIKE '_devtest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_devtest_%'");
}

int seedDeviceUser(forge::Database& db) {
    std::string hash = forge::Crypto::hashPassword("DevPass123!");
    db.execute(
        "INSERT INTO users (username, email, password_hash, role) VALUES "
        "('_devtest_alice', '_devtest_alice@test.com', $1, 'member')",
        {hash});
    auto row = db.queryOne(
        "SELECT id FROM users WHERE username = '_devtest_alice'");
    return row ? row->getInt("id") : 0;
}

void writeDeviceServerConfig(const std::string& path) {
    std::ofstream f(path);
    f << "port=" << DEVICE_TEST_PORT << "\n";
    f << "listen_address=127.0.0.1\n";
    f << "connection_timeout_seconds=10\n";
    f << "max_connections=10\n";
    f << "frontend_dist_path=/tmp/forge_test_dist_device\n";
    f << "db_connection=" << TEST_DB_CONN << "\n";
    f << "db_pool_size=2\n";
    f << "jwt_secret=test_jwt_secret_device\n";
    f << "jwt_access_ttl_seconds=900\n";
    f << "jwt_refresh_ttl_seconds=604800\n";
    f << "migrations_path=/tmp/forge_no_migrations\n";
    f << "log_level=error\n";
    f << "general_rate_limit_max=10000\n";
    f << "general_rate_limit_refill=1000\n";
    f << "auth_rate_limit_max=1000\n";
    f << "auth_rate_limit_refill=100\n";
}

} // anonymous namespace

// ─── Server fixture ─────────────────────────────────────────

struct DeviceFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    int userId = 0;
    bool ready = false;

    DeviceFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanupDeviceFixture(*testDb);
        userId = seedDeviceUser(*testDb);
        if (userId == 0) return;

        writeDeviceServerConfig("/tmp/forge_test_device_server.conf");

        std::filesystem::create_directories("/tmp/forge_test_dist_device");
        { std::ofstream f("/tmp/forge_test_dist_device/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations");

        serverConfig = forge::Config::load("/tmp/forge_test_device_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(DEVICE_TEST_PORT);
    }

    ~DeviceFixture() {
        if (server) {
            server->shutdown();
            if (serverThread.joinable()) serverThread.join();
        }
        if (testDb) cleanupDeviceFixture(*testDb);
        std::filesystem::remove_all("/tmp/forge_test_dist_device");
        std::filesystem::remove("/tmp/forge_test_device_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<DeviceFixture> g_device_fixture;

static void ensureDeviceServer() {
    if (!g_device_fixture) {
        g_device_fixture = std::make_unique<DeviceFixture>();
    }
}

struct DeviceCleanup {
    ~DeviceCleanup() { g_device_fixture.reset(); }
};
static DeviceCleanup g_device_cleanup;

// ─── HTTP helpers ───────────────────────────────────────────

static std::string loginAndGetToken() {
    std::string body =
        R"({"username_or_email":"_devtest_alice","password":"DevPass123!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(DEVICE_TEST_PORT, req);
    if (resp.empty()) return "";
    if (get_response_status(resp) != 200) return "";
    auto j = forge::Json::parse(get_response_body(resp));
    if (!j.contains("access_token")) return "";
    return j["access_token"].get<std::string>();
}

static std::string buildPost(const std::string& path, const std::string& body,
                             const std::string& token) {
    std::string req = "POST " + path + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n";
    if (!token.empty()) req += "Authorization: Bearer " + token + "\r\n";
    req += "\r\n" + body;
    return req;
}

static std::string buildDelete(const std::string& path, const std::string& body,
                               const std::string& token) {
    std::string req = "DELETE " + path + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n";
    if (!token.empty()) req += "Authorization: Bearer " + token + "\r\n";
    req += "\r\n" + body;
    return req;
}

// ─── Tests ──────────────────────────────────────────────────

TEST_CASE("Device: register without auth returns 401", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    std::string body = R"({"token":"ExponentPushToken[a]","provider":"expo","platform":"android"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body, ""));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
}

TEST_CASE("Device: register valid expo token returns 201 and persists row",
          "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    g_device_fixture->testDb->execute(
        "DELETE FROM device_tokens WHERE token = $1", {"ExponentPushToken[reg-ok]"});

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body =
        R"({"token":"ExponentPushToken[reg-ok]","provider":"expo","platform":"android"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body, token));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 201);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("id"));
    REQUIRE(j.contains("created_at"));

    auto row = g_device_fixture->testDb->queryOne(
        "SELECT user_id, provider, platform FROM device_tokens WHERE token = $1",
        {"ExponentPushToken[reg-ok]"});
    REQUIRE(row.has_value());
    REQUIRE(row->getInt("user_id") == g_device_fixture->userId);
    REQUIRE(row->get("provider") == "expo");
    REQUIRE(row->get("platform") == "android");
}

TEST_CASE("Device: register invalid provider returns 400", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body =
        R"({"token":"ExponentPushToken[bp]","provider":"bogus","platform":"android"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body, token));
    REQUIRE(get_response_status(resp) == 400);
    REQUIRE(get_response_body(resp).find("Invalid provider") != std::string::npos);
}

TEST_CASE("Device: register invalid platform returns 400", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body =
        R"({"token":"ExponentPushToken[bpf]","provider":"expo","platform":"windows"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body, token));
    REQUIRE(get_response_status(resp) == 400);
    REQUIRE(get_response_body(resp).find("Invalid platform") != std::string::npos);
}

TEST_CASE("Device: register empty token returns 400", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body = R"({"token":"","provider":"expo","platform":"android"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body, token));
    REQUIRE(get_response_status(resp) == 400);
    REQUIRE(get_response_body(resp).find("Invalid token") != std::string::npos);
}

TEST_CASE("Device: register same (user, token) twice is idempotent", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    g_device_fixture->testDb->execute(
        "DELETE FROM device_tokens WHERE token = $1", {"ExponentPushToken[idem]"});

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body =
        R"({"token":"ExponentPushToken[idem]","provider":"expo","platform":"android"})";
    std::string resp1 = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body, token));
    REQUIRE(get_response_status(resp1) == 201);

    std::string body2 =
        R"({"token":"ExponentPushToken[idem]","provider":"expo","platform":"ios"})";
    std::string resp2 = send_http_request(
        DEVICE_TEST_PORT, buildPost("/api/v1/devices", body2, token));
    REQUIRE(get_response_status(resp2) == 201);

    auto rows = g_device_fixture->testDb->query(
        "SELECT id, platform FROM device_tokens WHERE token = $1",
        {"ExponentPushToken[idem]"});
    REQUIRE(rows.size() == 1);
    REQUIRE(rows[0].get("platform") == "ios");
}

TEST_CASE("Device: unregister valid token returns 204 and removes row",
          "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    g_device_fixture->testDb->execute(
        "DELETE FROM device_tokens WHERE token = $1", {"ExponentPushToken[un-ok]"});
    g_device_fixture->testDb->execute(
        "INSERT INTO device_tokens (user_id, token, provider, platform) "
        "VALUES ($1, 'ExponentPushToken[un-ok]', 'expo', 'android')",
        {std::to_string(g_device_fixture->userId)});

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body = R"({"token":"ExponentPushToken[un-ok]"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildDelete("/api/v1/devices", body, token));
    REQUIRE(get_response_status(resp) == 204);

    auto row = g_device_fixture->testDb->queryOne(
        "SELECT id FROM device_tokens WHERE token = $1",
        {"ExponentPushToken[un-ok]"});
    REQUIRE_FALSE(row.has_value());
}

TEST_CASE("Device: unregister missing token returns 404", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    std::string token = loginAndGetToken();
    REQUIRE_FALSE(token.empty());

    std::string body = R"({"token":"ExponentPushToken[never-was]"})";
    std::string resp = send_http_request(
        DEVICE_TEST_PORT, buildDelete("/api/v1/devices", body, token));
    REQUIRE(get_response_status(resp) == 404);
}

TEST_CASE("Device: tokens cascade-delete with user", "[device_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureDeviceServer();
    if (!g_device_fixture->ready) { SKIP("server failed to start"); }

    auto& db = *g_device_fixture->testDb;
    std::string hash = forge::Crypto::hashPassword("Pass123!");
    db.execute(
        "INSERT INTO users (username, email, password_hash, role) VALUES "
        "('_devtest_cascade', '_devtest_cascade@test.com', $1, 'member')",
        {hash});
    auto urow = db.queryOne(
        "SELECT id FROM users WHERE username = '_devtest_cascade'");
    REQUIRE(urow.has_value());
    int uid = urow->getInt("id");

    db.execute(
        "INSERT INTO device_tokens (user_id, token, provider, platform) "
        "VALUES ($1, 'ExponentPushToken[cascade]', 'expo', 'android')",
        {std::to_string(uid)});

    db.execute("DELETE FROM users WHERE id = $1", {std::to_string(uid)});

    auto row = db.queryOne(
        "SELECT id FROM device_tokens WHERE token = $1",
        {"ExponentPushToken[cascade]"});
    REQUIRE_FALSE(row.has_value());
}
