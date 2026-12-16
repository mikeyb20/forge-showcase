#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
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

// ─── Server Fixture ─────────────────────────────────────────

struct ProfileIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    int userId = 0;

    ProfileIntegrationFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up first
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_proftest%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_PROFTEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_proftest%'");

        // Create test user
        std::string hash = forge::Crypto::hashPassword("TestPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_proftest_user', '_proftest_user@test.com', $1, 'member')",
            {hash});
        auto user = testDb->queryOne("SELECT id FROM users WHERE username = '_proftest_user'");
        if (user) {
            userId = user->getInt("id");
        }

        // Create a second user for public profile test
        std::string hash2 = forge::Crypto::hashPassword("TestPass456!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role, display_name, bio) "
            "VALUES ('_proftest_other', '_proftest_other@test.com', $1, 'member', 'Other User', 'A bio')",
            {hash2});

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_profile_server.conf");
            f << "port=" << PROFILE_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_profile\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_profile\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_profile\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_profile");
        { std::ofstream f("/tmp/forge_test_dist_profile/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_profile");

        serverConfig = forge::Config::load("/tmp/forge_test_profile_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(PROFILE_TEST_PORT);

        if (ready) {
            // Login to get access token
            std::string loginBody = R"({"username_or_email":"_proftest_user","password":"TestPass123!"})";
            std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                   "Host: localhost\r\n"
                                   "Content-Type: application/json\r\n"
                                   "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                                   "Connection: close\r\n"
                                   "\r\n" + loginBody;
            std::string loginResp = send_http_request(PROFILE_TEST_PORT, loginReq);
            if (!loginResp.empty() && get_response_status(loginResp) == 200) {
                auto j = forge::Json::parse(get_response_body(loginResp));
                accessToken = j["access_token"].get<std::string>();
            }
        }
    }

    ~ProfileIntegrationFixture() {
        server->shutdown();
        serverThread.join();

        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_proftest%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_PROFTEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_proftest%'");

        std::filesystem::remove_all("/tmp/forge_test_dist_profile");
        std::filesystem::remove_all("/tmp/forge_no_migrations_profile");
        std::filesystem::remove("/tmp/forge_test_profile_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<ProfileIntegrationFixture> g_profile_fixture;

static void ensureProfileServer() {
    if (!g_profile_fixture) {
        g_profile_fixture = std::make_unique<ProfileIntegrationFixture>();
    }
}

struct ProfileIntegrationCleanup {
    ~ProfileIntegrationCleanup() { g_profile_fixture.reset(); }
};
static ProfileIntegrationCleanup g_profile_cleanup;

// ─── Tests ──────────────────────────────────────────────────

TEST_CASE("Profile: GET /users/me returns full profile", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string req = "GET /api/v1/users/me HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["username"] == "_proftest_user");
    REQUIRE(j["email"] == "_proftest_user@test.com");
    REQUIRE(j.contains("theme_pref"));
    REQUIRE(j.contains("storage_used_bytes"));
    REQUIRE(j.contains("storage_quota_bytes"));
    REQUIRE(j.contains("created_at"));
    REQUIRE(j.contains("role"));
}

TEST_CASE("Profile: GET /users/me without token returns 401", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/v1/users/me HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
}

TEST_CASE("Profile: PUT /users/me updates display_name and bio", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string body = R"({"display_name":"Test Display","bio":"Hello world"})";
    std::string req = "PUT /api/v1/users/me HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["display_name"] == "Test Display");
    REQUIRE(j["bio"] == "Hello world");
}

TEST_CASE("Profile: PUT /users/me invalid theme_pref returns 400", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string body = R"({"theme_pref":"invalid"})";
    std::string req = "PUT /api/v1/users/me HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Profile: PUT /users/me duplicate email returns 409", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string body = R"({"email":"_proftest_other@test.com","current_password":"TestPass123!"})";
    std::string req = "PUT /api/v1/users/me HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 409);
    REQUIRE(get_response_body(resp).find("Email already in use") != std::string::npos);
}

TEST_CASE("Profile: PUT /users/me/password correct current password", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string body = R"({"current_password":"TestPass123!","new_password":"NewPass456!xyz"})";
    std::string req = "PUT /api/v1/users/me/password HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    REQUIRE(get_response_body(resp).find("Password updated") != std::string::npos);
    // A new password ends every other session, the fixture's old token included,
    // and hands this device a fresh one.
    auto changed = forge::Json::parse(get_response_body(resp));
    REQUIRE(changed.contains("access_token"));

    // Verify can login with new password
    std::string loginBody = R"({"username_or_email":"_proftest_user","password":"NewPass456!xyz"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(PROFILE_TEST_PORT, loginReq);
    REQUIRE_FALSE(loginResp.empty());
    REQUIRE(get_response_status(loginResp) == 200);

    // Change back for other tests
    auto j = forge::Json::parse(get_response_body(loginResp));
    std::string newToken = j["access_token"].get<std::string>();
    std::string revertBody = R"({"current_password":"NewPass456!xyz","new_password":"TestPass123!"})";
    std::string revertReq = "PUT /api/v1/users/me/password HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + newToken + "\r\n"
                            "Content-Type: application/json\r\n"
                            "Content-Length: " + std::to_string(revertBody.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + revertBody;
    std::string revertResp = send_http_request(PROFILE_TEST_PORT, revertReq);
    REQUIRE(get_response_status(revertResp) == 200);
    g_profile_fixture->accessToken =
        forge::Json::parse(get_response_body(revertResp))["access_token"].get<std::string>();
}

TEST_CASE("Profile: PUT /users/me/password wrong current returns 400", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string body = R"({"current_password":"WrongPassword!","new_password":"NewPass456!xyz"})";
    std::string req = "PUT /api/v1/users/me/password HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
    REQUIRE(get_response_body(resp).find("Current password is incorrect") != std::string::npos);
}

TEST_CASE("Profile: PUT /users/me/password short new password returns 400", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_profile_fixture->accessToken.empty());

    std::string body = R"({"current_password":"TestPass123!","new_password":"short"})";
    std::string req = "PUT /api/v1/users/me/password HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Profile: GET /users/:id returns public profile", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }

    // Look up the other user's ID
    auto otherUser = g_profile_fixture->testDb->queryOne(
        "SELECT id FROM users WHERE username = '_proftest_other'");
    REQUIRE(otherUser.has_value());
    int otherId = otherUser->getInt("id");

    // Public-Forge N1: no login, no profile (ids count up, so they could be listed).
    std::string anon = "GET /api/v1/users/" + std::to_string(otherId) + " HTTP/1.1\r\n"
                       "Host: localhost\r\n"
                       "Connection: close\r\n"
                       "\r\n";
    REQUIRE(get_response_status(send_http_request(PROFILE_TEST_PORT, anon)) == 401);

    std::string req = "GET /api/v1/users/" + std::to_string(otherId) + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["username"] == "_proftest_other");
    REQUIRE(j["display_name"] == "Other User");
    REQUIRE(j["bio"] == "A bio");
    // Public profile should NOT contain email
    REQUIRE_FALSE(j.contains("email"));
    REQUIRE_FALSE(j.contains("role"));
}

TEST_CASE("Profile: GET /users/:id invalid id returns 404", "[profile_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureProfileServer();
    if (!g_profile_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/v1/users/999999 HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_profile_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(PROFILE_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 404);
}
