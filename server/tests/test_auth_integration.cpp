#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

#include "core/HttpResponse.h"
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

struct AuthIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;

    AuthIntegrationFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        // Seed test data via direct DB connection
        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up first
        testDb->executeRaw(
            "DELETE FROM sessions WHERE user_id IN "
            "(SELECT id FROM users WHERE username LIKE '_authintgtest_%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_AUTHINTGTEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_authintgtest_%'");

        // Create admin user for login tests
        std::string adminHash = forge::Crypto::hashPassword("AdminPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_authintgtest_admin', '_authintgtest_admin@test.com', $1, 'admin')",
            {adminHash});
        auto admin = testDb->queryOne("SELECT id FROM users WHERE username = '_authintgtest_admin'");
        if (admin) {
            int adminId = admin->getInt("id");
            testDb->execute(
                "INSERT INTO invite_codes (code, created_by, expires_at) "
                "VALUES ('_AUTHINTGTEST', $1, NOW() + INTERVAL '1 day')",
                {std::to_string(adminId)});
            testDb->execute(
                "INSERT INTO invite_codes (code, created_by, expires_at) "
                "VALUES ('_AUTHINTGTEST_DUP', $1, NOW() + INTERVAL '1 day')",
                {std::to_string(adminId)});
        }

        // Write auth test server config
        {
            std::ofstream f("/tmp/forge_test_auth_server.conf");
            f << "port=" << AUTH_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            // The test client plays the TLS proxy: X-Forwarded-Proto counts only from here (A-21).
            f << "trusted_proxies=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_auth\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_integration\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
            // Generous auth bucket so the growing set of auth tests in this
            // file doesn't deplete the default (max=10, refill=1) and turn
            // unrelated assertions into flaky 429s.
            f << "auth_rate_limit_max=1000\n";
            f << "auth_rate_limit_refill=100\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_auth");
        { std::ofstream f("/tmp/forge_test_dist_auth/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations");

        serverConfig = forge::Config::load("/tmp/forge_test_auth_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(AUTH_TEST_PORT);
    }

    ~AuthIntegrationFixture() {
        server->shutdown();
        serverThread.join();

        // Clean up test data
        testDb->executeRaw(
            "DELETE FROM sessions WHERE user_id IN "
            "(SELECT id FROM users WHERE username LIKE '_authintgtest_%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_AUTHINTGTEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_authintgtest_%'");

        std::filesystem::remove_all("/tmp/forge_test_dist_auth");
        std::filesystem::remove_all("/tmp/forge_no_migrations");
        std::filesystem::remove("/tmp/forge_test_auth_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<AuthIntegrationFixture> g_auth_fixture;

static void ensureAuthServer() {
    if (!g_auth_fixture) {
        g_auth_fixture = std::make_unique<AuthIntegrationFixture>();
    }
}

struct AuthIntegrationCleanup {
    ~AuthIntegrationCleanup() { g_auth_fixture.reset(); }
};
static AuthIntegrationCleanup g_auth_cleanup;

// ─── Integration Tests ──────────────────────────────────────

TEST_CASE("Auth integration: signup returns 200", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string body = R"({"username":"_authintgtest_eg1","email":"_authintgtest_eg1@test.com","password":"SecurePass123!","invite_code":"_AUTHINTGTEST"})";
    std::string req = "POST /api/v1/auth/signup HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    std::string respBody = get_response_body(resp);
    auto j = forge::Json::parse(respBody);
    REQUIRE(j.contains("access_token"));
    REQUIRE(j.contains("user"));
    REQUIRE(j["user"]["username"] == "_authintgtest_eg1");
}

TEST_CASE("Auth integration: signup missing fields returns 400", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string body = R"({"username":"test"})";
    std::string req = "POST /api/v1/auth/signup HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Auth integration: signup with a taken username or email returns 409",
          "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    auto signup = [](const std::string& body) {
        std::string req = "POST /api/v1/auth/signup HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        return send_http_request(AUTH_TEST_PORT, req);
    };

    // _authintgtest_admin is created by the fixture.
    auto taken = signup(R"({"username":"_authintgtest_admin","email":"_authintgtest_new@test.com",)"
                        R"("password":"SecurePass123!","invite_code":"_AUTHINTGTEST_DUP"})");
    CHECK(get_response_status(taken) == 409);
    CHECK(get_response_body(taken) == forge::HttpResponse::conflict("Username already taken").body);

    auto emailTaken = signup(R"({"username":"_authintgtest_new","email":"_authintgtest_admin@test.com",)"
                             R"("password":"SecurePass123!","invite_code":"_AUTHINTGTEST_DUP"})");
    CHECK(get_response_status(emailTaken) == 409);
    CHECK(get_response_body(emailTaken) == forge::HttpResponse::conflict("Email already registered").body);
}

TEST_CASE("Auth integration: login success", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string body = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "X-Forwarded-Proto: https\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    std::string respBody = get_response_body(resp);
    auto j = forge::Json::parse(respBody);
    REQUIRE(j.contains("access_token"));
    REQUIRE(j.contains("user"));
    REQUIRE(resp.find("Set-Cookie:") != std::string::npos);
    REQUIRE(resp.find("HttpOnly") != std::string::npos);
    REQUIRE(resp.find("Secure") != std::string::npos);
    REQUIRE(resp.find("SameSite=Strict") != std::string::npos);
}

TEST_CASE("Auth integration: login wrong credentials returns 401", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string body = R"({"username_or_email":"_authintgtest_admin","password":"WrongPassword!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "X-Forwarded-Proto: https\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
    std::string respBody = get_response_body(resp);
    REQUIRE(respBody.find("Invalid credentials") != std::string::npos);
}

TEST_CASE("Auth integration: login cookie attributes", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string body = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "X-Forwarded-Proto: https\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    REQUIRE(resp.find("refresh_token=") != std::string::npos);
    REQUIRE(resp.find("HttpOnly") != std::string::npos);
    REQUIRE(resp.find("Secure") != std::string::npos);
    REQUIRE(resp.find("SameSite=Strict") != std::string::npos);
    REQUIRE(resp.find("Path=/api/v1/auth") != std::string::npos);
}

TEST_CASE("Auth integration: protected endpoint without token returns 401", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string req = "GET /api/v1/invites HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("Missing or invalid Authorization header") != std::string::npos);
}

TEST_CASE("Auth integration: protected endpoint with token returns 200", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    // First login to get a token
    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(AUTH_TEST_PORT, loginReq);
    REQUIRE_FALSE(loginResp.empty());
    REQUIRE(get_response_status(loginResp) == 200);
    std::string loginRespBody = get_response_body(loginResp);
    auto j = forge::Json::parse(loginRespBody);
    std::string token = j["access_token"].get<std::string>();
    // Login also hands out the URL-only media token, which can't call the API.
    REQUIRE(j.contains("media_token"));
    {
        std::string withMedia = "GET /api/v1/invites HTTP/1.1\r\n"
                                "Host: localhost\r\n"
                                "Authorization: Bearer " + j["media_token"].get<std::string>() + "\r\n"
                                "Connection: close\r\n\r\n";
        CHECK(get_response_status(send_http_request(AUTH_TEST_PORT, withMedia)) == 401);
    }

    // Use token to access admin endpoint
    std::string req = "GET /api/v1/invites HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
}

TEST_CASE("Auth integration: refresh returns new access_token", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    // Login to get refresh token
    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(AUTH_TEST_PORT, loginReq);
    REQUIRE_FALSE(loginResp.empty());
    REQUIRE(get_response_status(loginResp) == 200);

    std::string refreshToken = extract_set_cookie_value(loginResp, "refresh_token");
    REQUIRE_FALSE(refreshToken.empty());

    // Call refresh endpoint with cookie
    std::string refreshReq = "POST /api/v1/auth/refresh HTTP/1.1\r\n"
                             "Host: localhost\r\n"
                             "Cookie: refresh_token=" + refreshToken + "\r\n"
                             "Content-Length: 0\r\n"
                             "Connection: close\r\n"
                             "\r\n";
    std::string refreshResp = send_http_request(AUTH_TEST_PORT, refreshReq);
    REQUIRE_FALSE(refreshResp.empty());
    REQUIRE(get_response_status(refreshResp) == 200);
    std::string refreshBody = get_response_body(refreshResp);
    auto j = forge::Json::parse(refreshBody);
    REQUIRE(j.contains("access_token"));
    REQUIRE_FALSE(j["access_token"].get<std::string>().empty());
    // The URL-only media token comes with every new access token (public-Forge L2).
    REQUIRE(j.contains("media_token"));
    CHECK(j["media_token"].get<std::string>() != j["access_token"].get<std::string>());
    REQUIRE(refreshResp.find("Set-Cookie:") != std::string::npos);
    REQUIRE(refreshResp.find("refresh_token=") != std::string::npos);
}

TEST_CASE("Auth integration: logout clears cookie", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    // Login to get tokens
    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(AUTH_TEST_PORT, loginReq);
    REQUIRE_FALSE(loginResp.empty());
    REQUIRE(get_response_status(loginResp) == 200);

    std::string loginRespBody = get_response_body(loginResp);
    auto j = forge::Json::parse(loginRespBody);
    std::string token = j["access_token"].get<std::string>();
    std::string refreshToken = extract_set_cookie_value(loginResp, "refresh_token");

    // Call logout with auth header + cookie
    std::string logoutReq = "POST /api/v1/auth/logout HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + token + "\r\n"
                            "Cookie: refresh_token=" + refreshToken + "\r\n"
                            "Content-Length: 0\r\n"
                            "Connection: close\r\n"
                            "\r\n";
    std::string logoutResp = send_http_request(AUTH_TEST_PORT, logoutReq);
    REQUIRE_FALSE(logoutResp.empty());
    REQUIRE(get_response_status(logoutResp) == 200);
    std::string logoutBody = get_response_body(logoutResp);
    REQUIRE(logoutBody.find("Logged out") != std::string::npos);
    REQUIRE(logoutResp.find("Max-Age=0") != std::string::npos);
}

// ─── Mobile prereq (docs/mobile/app_plan.md Part 2.1 / 2.2) ──────────
// Native clients can't read HttpOnly cookies, so the auth endpoints also
// accept and return refresh tokens in the JSON body.

TEST_CASE("Auth integration: login body exposes refresh_token for native clients", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string body = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "X-Forwarded-Proto: https\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("refresh_token"));
    REQUIRE_FALSE(j["refresh_token"].get<std::string>().empty());
    // The body token matches the cookie token so the two paths stay in sync.
    std::string cookieToken = extract_set_cookie_value(resp, "refresh_token");
    REQUIRE(j["refresh_token"].get<std::string>() == cookieToken);
}

TEST_CASE("Auth integration: refresh accepts refresh_token from JSON body", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    // Login to get refresh token via body (native client path)
    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(AUTH_TEST_PORT, loginReq);
    REQUIRE(get_response_status(loginResp) == 200);
    auto loginJ = forge::Json::parse(get_response_body(loginResp));
    std::string refreshToken = loginJ["refresh_token"].get<std::string>();

    // Call refresh with token in body, NO cookie
    std::string refreshBody = R"({"refresh_token":")" + refreshToken + R"("})";
    std::string refreshReq = "POST /api/v1/auth/refresh HTTP/1.1\r\n"
                             "Host: localhost\r\n"
                             "Content-Type: application/json\r\n"
                             "Content-Length: " + std::to_string(refreshBody.size()) + "\r\n"
                             "Connection: close\r\n"
                             "\r\n" + refreshBody;
    std::string refreshResp = send_http_request(AUTH_TEST_PORT, refreshReq);
    REQUIRE(get_response_status(refreshResp) == 200);
    auto j = forge::Json::parse(get_response_body(refreshResp));
    REQUIRE(j.contains("access_token"));
    REQUIRE_FALSE(j["access_token"].get<std::string>().empty());
    REQUIRE(j.contains("refresh_token"));
    REQUIRE_FALSE(j["refresh_token"].get<std::string>().empty());
    // New refresh token must differ from the one we sent (rotation).
    REQUIRE(j["refresh_token"].get<std::string>() != refreshToken);
}

TEST_CASE("Auth integration: logout accepts refresh_token from JSON body and revokes session", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    // Login to get tokens
    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(AUTH_TEST_PORT, loginReq);
    REQUIRE(get_response_status(loginResp) == 200);
    auto loginJ = forge::Json::parse(get_response_body(loginResp));
    std::string accessToken = loginJ["access_token"].get<std::string>();
    std::string refreshToken = loginJ["refresh_token"].get<std::string>();

    // Logout with token in body, NO cookie
    std::string logoutBody = R"({"refresh_token":")" + refreshToken + R"("})";
    std::string logoutReq = "POST /api/v1/auth/logout HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + accessToken + "\r\n"
                            "Content-Type: application/json\r\n"
                            "Content-Length: " + std::to_string(logoutBody.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + logoutBody;
    std::string logoutResp = send_http_request(AUTH_TEST_PORT, logoutReq);
    REQUIRE(get_response_status(logoutResp) == 200);

    // Session must be revoked — refreshing with the same body token now fails.
    std::string refreshBody = R"({"refresh_token":")" + refreshToken + R"("})";
    std::string refreshReq = "POST /api/v1/auth/refresh HTTP/1.1\r\n"
                             "Host: localhost\r\n"
                             "Content-Type: application/json\r\n"
                             "Content-Length: " + std::to_string(refreshBody.size()) + "\r\n"
                             "Connection: close\r\n"
                             "\r\n" + refreshBody;
    std::string refreshResp = send_http_request(AUTH_TEST_PORT, refreshReq);
    REQUIRE(get_response_status(refreshResp) == 401);
}

TEST_CASE("Auth integration: refresh with cookie and body uses cookie (precedence)", "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    // Login to acquire a valid refresh token.
    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_http_request(AUTH_TEST_PORT, loginReq);
    REQUIRE(get_response_status(loginResp) == 200);
    std::string validToken = forge::Json::parse(get_response_body(loginResp))["refresh_token"].get<std::string>();
    REQUIRE_FALSE(validToken.empty());

    // Call refresh with the valid token in the Cookie AND a bogus token in the body.
    // If the server reads body first, it would return 401 ("token unknown").
    // If it reads cookie first (the documented contract), it returns 200 with rotated tokens.
    std::string bogus = "not-a-real-refresh-token";
    std::string refreshBody = R"({"refresh_token":")" + bogus + R"("})";
    std::string refreshReq = "POST /api/v1/auth/refresh HTTP/1.1\r\n"
                             "Host: localhost\r\n"
                             "Cookie: refresh_token=" + validToken + "\r\n"
                             "Content-Type: application/json\r\n"
                             "Content-Length: " + std::to_string(refreshBody.size()) + "\r\n"
                             "Connection: close\r\n"
                             "\r\n" + refreshBody;
    std::string refreshResp = send_http_request(AUTH_TEST_PORT, refreshReq);
    REQUIRE(get_response_status(refreshResp) == 200);
    auto j = forge::Json::parse(get_response_body(refreshResp));
    REQUIRE(j.contains("access_token"));
    REQUIRE_FALSE(j["access_token"].get<std::string>().empty());
    REQUIRE(j.contains("refresh_token"));
    // The rotated token must differ from both the cookie we sent and the bogus body value.
    REQUIRE(j["refresh_token"].get<std::string>() != validToken);
    REQUIRE(j["refresh_token"].get<std::string>() != bogus);
}

TEST_CASE("Auth integration: refresh and logout refuse other pages (audit S-03)",
          "[auth_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    std::string loginBody = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string loginResp = send_http_request(AUTH_TEST_PORT,
        "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n"
        "Content-Length: " + std::to_string(loginBody.size()) + "\r\nConnection: close\r\n\r\n" +
        loginBody);
    REQUIRE(get_response_status(loginResp) == 200);
    auto loginJ = forge::Json::parse(get_response_body(loginResp));
    const std::string refreshToken = loginJ["refresh_token"].get<std::string>();
    const std::string accessToken = loginJ["access_token"].get<std::string>();
    const std::string body = R"({"refresh_token":")" + refreshToken + R"("})";

    auto post = [&](const std::string& path, const std::string& extraHeaders) {
        return send_http_request(AUTH_TEST_PORT,
            "POST " + path + " HTTP/1.1\r\nHost: localhost\r\n" + extraHeaders +
            "Authorization: Bearer " + accessToken + "\r\nContent-Type: application/json\r\n"
            "Content-Length: " + std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body);
    };

    // A game page on another port of the same host: same-site, other origin.
    CHECK(get_response_status(post("/api/v1/auth/refresh",
                                   "Origin: https://localhost:8443\r\nSec-Fetch-Site: same-site\r\n")) == 403);
    CHECK(get_response_status(post("/api/v1/auth/refresh", "Origin: https://evil.example\r\n")) == 403);
    CHECK(get_response_status(post("/api/v1/auth/refresh", "Sec-Fetch-Site: cross-site\r\n")) == 403);
    CHECK(get_response_status(post("/api/v1/auth/logout", "Origin: https://evil.example\r\n")) == 403);

    // None of those touched the session: Forge's own page (Origin = its host) still refreshes.
    auto ok = post("/api/v1/auth/refresh", "Origin: http://localhost\r\nSec-Fetch-Site: same-origin\r\n");
    CHECK(get_response_status(ok) == 200);
}

// ─── Fix round 4: sign-outs reach live tokens and sockets ───────────────────

namespace {

std::string loginAsAdminJson() {
    std::string body = R"({"username_or_email":"_authintgtest_admin","password":"AdminPass123!"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n\r\n" + body;
    std::string resp = send_http_request(AUTH_TEST_PORT, req);
    return get_response_status(resp) == 200 ? get_response_body(resp) : "";
}

int bearerStatus(const std::string& method, const std::string& path, const std::string& token,
                 const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\nContent-Length: " +
               std::to_string(body.size()) + "\r\n";
    } else {
        req += "Content-Length: 0\r\n";
    }
    req += "Connection: close\r\n\r\n" + body;
    return get_response_status(send_http_request(AUTH_TEST_PORT, req));
}

// Reads server frames (unmasked) until a close frame or the deadline; returns its
// status code, or -1 if none arrived in time. `buf` keeps unread bytes between calls.
int waitForCloseCode(int sock, int timeoutMs, std::string& buf) {
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    while (true) {
        // Parse whatever whole frames we have.
        while (buf.size() >= 2) {
            const uint8_t op = static_cast<uint8_t>(buf[0]) & 0x0F;
            uint64_t len = static_cast<uint8_t>(buf[1]) & 0x7F;
            size_t hdr = 2;
            if (len == 126) {
                if (buf.size() < 4) break;
                len = (static_cast<uint8_t>(buf[2]) << 8) | static_cast<uint8_t>(buf[3]);
                hdr = 4;
            } else if (len == 127) {
                if (buf.size() < 10) break;
                len = 0;
                for (int i = 0; i < 8; ++i) len = (len << 8) | static_cast<uint8_t>(buf[2 + i]);
                hdr = 10;
            }
            if (buf.size() < hdr + len) break;
            if (op == 0x8) {
                return len >= 2 ? ((static_cast<uint8_t>(buf[hdr]) << 8) |
                                   static_cast<uint8_t>(buf[hdr + 1]))
                                : 1005;
            }
            buf.erase(0, hdr + len);
        }
        auto left = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (left <= 0) return -1;
        pollfd pfd{sock, POLLIN, 0};
        if (poll(&pfd, 1, static_cast<int>(left)) <= 0) return -1;
        char tmp[4096];
        ssize_t n = ::recv(sock, tmp, sizeof(tmp), 0);
        if (n <= 0) return -1;
        buf.append(tmp, static_cast<size_t>(n));
    }
}

}  // namespace

TEST_CASE("Auth integration: logout ends the access token at once (E5)", "[auth_integration][sessions]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    auto j = forge::Json::parse(loginAsAdminJson());
    const std::string access = j["access_token"].get<std::string>();
    const std::string refresh = j["refresh_token"].get<std::string>();
    REQUIRE(bearerStatus("GET", "/api/v1/users/me", access) == 200);
    REQUIRE(bearerStatus("POST", "/api/v1/auth/logout", access,
                         R"({"refresh_token":")" + refresh + R"("})") == 200);
    CHECK(bearerStatus("GET", "/api/v1/users/me", access) == 401);
}

TEST_CASE("Auth integration: sign out everywhere closes the user's WebSocket within 1 s (T1)",
          "[auth_integration][sessions]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAuthServer();
    if (!g_auth_fixture->ready) { SKIP("Auth server failed to start"); }

    auto j = forge::Json::parse(loginAsAdminJson());
    const std::string access = j["access_token"].get<std::string>();

    int ws = connect_to_server(AUTH_TEST_PORT);
    REQUIRE(ws >= 0);
    std::string upgrade = "GET /ws HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n"
                          "Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
                          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                          "Sec-WebSocket-Protocol: forge.v1, forge.auth." + access + "\r\n\r\n";
    REQUIRE(::send(ws, upgrade.data(), upgrade.size(), 0) == static_cast<ssize_t>(upgrade.size()));
    std::string got;
    auto until = std::chrono::steady_clock::now() + std::chrono::seconds(3);
    while (got.find("\r\n\r\n") == std::string::npos && std::chrono::steady_clock::now() < until) {
        pollfd pfd{ws, POLLIN, 0};
        if (poll(&pfd, 1, 200) <= 0) continue;
        char tmp[4096];
        ssize_t n = ::recv(ws, tmp, sizeof(tmp), 0);
        if (n <= 0) break;
        got.append(tmp, static_cast<size_t>(n));
    }
    REQUIRE(got.rfind("HTTP/1.1 101", 0) == 0);
    std::string rest = got.substr(got.find("\r\n\r\n") + 4);

    // Nothing closes it on its own.
    CHECK(waitForCloseCode(ws, 300, rest) == -1);

    REQUIRE(bearerStatus("POST", "/api/v1/users/me/sessions/revoke-all", access) == 200);
    CHECK(waitForCloseCode(ws, 1000, rest) == 4001);
    ::close(ws);
}
