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

void cleanupInviteFixture(forge::Database& db) {
    db.executeRaw(
        "DELETE FROM invite_codes WHERE code LIKE '_INVTEST_%' "
        "OR created_by IN (SELECT id FROM users WHERE username LIKE '_invtest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_invtest_%'");
}

int seedAdminUser(forge::Database& db) {
    std::string adminHash = forge::Crypto::hashPassword("AdminPass123!");
    db.execute(
        "INSERT INTO users (username, email, password_hash, role) VALUES "
        "('_invtest_admin', '_invtest_admin@test.com', $1, 'admin')",
        {adminHash});
    auto admin = db.queryOne(
        "SELECT id FROM users WHERE username = '_invtest_admin'");
    return admin ? admin->getInt("id") : 0;
}

void seedInvites(forge::Database& db, int adminId) {
    std::string idStr = std::to_string(adminId);
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) VALUES "
        "('_INVTEST_VALID_OK', $1, NOW() + INTERVAL '1 day')", {idStr});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, expires_at) VALUES "
        "('_INVTEST_EXPIRED', $1, NOW() - INTERVAL '1 day')", {idStr});
    db.execute(
        "INSERT INTO invite_codes (code, created_by, used_by, expires_at) VALUES "
        "('_INVTEST_USED', $1, $1, NOW() + INTERVAL '1 day')", {idStr});
}

void writeInviteServerConfig(const std::string& path) {
    std::ofstream f(path);
    f << "port=" << INVITE_TEST_PORT << "\n";
    f << "listen_address=127.0.0.1\n";
    f << "connection_timeout_seconds=10\n";
    f << "max_connections=10\n";
    f << "frontend_dist_path=/tmp/forge_test_dist_invite\n";
    f << "db_connection=" << TEST_DB_CONN << "\n";
    f << "db_pool_size=2\n";
    f << "jwt_secret=test_jwt_secret_invite\n";
    f << "jwt_access_ttl_seconds=900\n";
    f << "jwt_refresh_ttl_seconds=604800\n";
    f << "migrations_path=/tmp/forge_no_migrations\n";
    f << "log_level=error\n";
    f << "server_name=ForgeTest\n";
    f << "general_rate_limit_max=10000\n";
    f << "general_rate_limit_refill=1000\n";
    f << "auth_rate_limit_max=1000\n";
    f << "auth_rate_limit_refill=100\n";
}

} // anonymous namespace

// ─── Server Fixture ─────────────────────────────────────────

struct InviteFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;

    InviteFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanupInviteFixture(*testDb);

        int adminId = seedAdminUser(*testDb);
        if (adminId == 0) return;
        seedInvites(*testDb, adminId);

        writeInviteServerConfig("/tmp/forge_test_invite_server.conf");

        std::filesystem::create_directories("/tmp/forge_test_dist_invite");
        { std::ofstream f("/tmp/forge_test_dist_invite/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations");

        serverConfig = forge::Config::load("/tmp/forge_test_invite_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(INVITE_TEST_PORT);
    }

    ~InviteFixture() {
        if (server) {
            server->shutdown();
            if (serverThread.joinable()) serverThread.join();
        }

        if (testDb) cleanupInviteFixture(*testDb);

        std::filesystem::remove_all("/tmp/forge_test_dist_invite");
        std::filesystem::remove("/tmp/forge_test_invite_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<InviteFixture> g_invite_fixture;

static void ensureInviteServer() {
    if (!g_invite_fixture) {
        g_invite_fixture = std::make_unique<InviteFixture>();
    }
}

struct InviteCleanup {
    ~InviteCleanup() { g_invite_fixture.reset(); }
};
static InviteCleanup g_invite_cleanup;

// ─── Tests ──────────────────────────────────────────────────

static std::string buildGet(const std::string& path) {
    return "GET " + path + " HTTP/1.1\r\n"
           "Host: localhost\r\n"
           "Connection: close\r\n"
           "\r\n";
}

TEST_CASE("Invite validate: unknown code returns 404", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate?code=_INVTEST_DOES_NOT_EXIST"));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 404);
    REQUIRE(get_response_body(resp).find("Invite not found") != std::string::npos);
}

TEST_CASE("Invite validate: valid code returns valid:true with server_name", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate?code=_INVTEST_VALID_OK"));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    auto body = forge::Json::parse(get_response_body(resp));
    REQUIRE(body["valid"].get<bool>() == true);
    REQUIRE(body["server_name"].get<std::string>() == "ForgeTest");
    REQUIRE(body.contains("expires_at"));
    REQUIRE_FALSE(body["expires_at"].get<std::string>().empty());
}

TEST_CASE("Invite validate: expired code returns valid:false reason=expired", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate?code=_INVTEST_EXPIRED"));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    auto body = forge::Json::parse(get_response_body(resp));
    REQUIRE(body["valid"].get<bool>() == false);
    REQUIRE(body["reason"].get<std::string>() == "expired");
}

TEST_CASE("Invite validate: used code returns valid:false reason=used", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate?code=_INVTEST_USED"));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    auto body = forge::Json::parse(get_response_body(resp));
    REQUIRE(body["valid"].get<bool>() == false);
    REQUIRE(body["reason"].get<std::string>() == "used");
}

TEST_CASE("Invite validate: missing code returns 400", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate"));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Invite validate: oversized code returns 400", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    std::string longCode(65, 'A');
    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate?code=" + longCode));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Invite validate: no auth required (404 not 401)", "[invite_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureInviteServer();
    if (!g_invite_fixture->ready) { SKIP("server failed to start"); }

    // Plain GET, no Authorization header. If authMw were on the route, this
    // would 401. Endpoint is public, so we expect 404 (unknown code).
    std::string resp = send_http_request(
        INVITE_TEST_PORT, buildGet("/api/v1/invites/validate?code=_INVTEST_NO_AUTH_TEST"));
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 404);
}
