#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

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

struct ActivityIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    std::string adminToken;
    int userId = 0;
    int adminId = 0;

    ActivityIntegrationFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_acttest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_acttest%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_ACTTEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_acttest%'");

        // Create admin user
        std::string adminHash = forge::Crypto::hashPassword("AdminPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_acttest_admin', '_acttest_admin@test.com', $1, 'admin')",
            {adminHash});
        auto admin = testDb->queryOne("SELECT id FROM users WHERE username = '_acttest_admin'");
        if (admin) adminId = admin->getInt("id");

        // Create regular user
        std::string userHash = forge::Crypto::hashPassword("UserPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role, display_name, bio) "
            "VALUES ('_acttest_user', '_acttest_user@test.com', $1, 'member', 'Test User', 'A bio')",
            {userHash});
        auto user = testDb->queryOne("SELECT id FROM users WHERE username = '_acttest_user'");
        if (user) userId = user->getInt("id");

        // Create a second regular user
        std::string user2Hash = forge::Crypto::hashPassword("User2Pass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_acttest_user2', '_acttest_user2@test.com', $1, 'member')",
            {user2Hash});

        // Seed some activity log entries
        testDb->execute(
            "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
            "VALUES ($1, 'user.login', 'user', $1, '{}'::jsonb)",
            {std::to_string(userId)});
        testDb->execute(
            "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
            "VALUES ($1, 'user.profile_update', 'user', $1, '{\"fields\":[\"bio\"]}'::jsonb)",
            {std::to_string(userId)});
        testDb->execute(
            "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
            "VALUES ($1, 'user.login', 'user', $1, '{}'::jsonb)",
            {std::to_string(adminId)});

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_activity_server.conf");
            f << "port=" << ACTIVITY_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_activity\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_activity\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_activity\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_activity");
        { std::ofstream f("/tmp/forge_test_dist_activity/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_activity");

        serverConfig = forge::Config::load("/tmp/forge_test_activity_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(ACTIVITY_TEST_PORT);

        if (ready) {
            // Login as regular user
            std::string loginBody = R"({"username_or_email":"_acttest_user","password":"UserPass123!"})";
            std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                   "Host: localhost\r\n"
                                   "Content-Type: application/json\r\n"
                                   "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                                   "Connection: close\r\n"
                                   "\r\n" + loginBody;
            std::string loginResp = send_http_request(ACTIVITY_TEST_PORT, loginReq);
            if (!loginResp.empty() && get_response_status(loginResp) == 200) {
                auto j = forge::Json::parse(get_response_body(loginResp));
                accessToken = j["access_token"].get<std::string>();
            }

            // Login as admin
            std::string adminLoginBody = R"({"username_or_email":"_acttest_admin","password":"AdminPass123!"})";
            std::string adminLoginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                        "Host: localhost\r\n"
                                        "Content-Type: application/json\r\n"
                                        "Content-Length: " + std::to_string(adminLoginBody.size()) + "\r\n"
                                        "Connection: close\r\n"
                                        "\r\n" + adminLoginBody;
            std::string adminLoginResp = send_http_request(ACTIVITY_TEST_PORT, adminLoginReq);
            if (!adminLoginResp.empty() && get_response_status(adminLoginResp) == 200) {
                auto j = forge::Json::parse(get_response_body(adminLoginResp));
                adminToken = j["access_token"].get<std::string>();
            }
        }
    }

    ~ActivityIntegrationFixture() {
        server->shutdown();
        serverThread.join();

        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_acttest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_acttest%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_ACTTEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_acttest%'");

        std::filesystem::remove_all("/tmp/forge_test_dist_activity");
        std::filesystem::remove_all("/tmp/forge_no_migrations_activity");
        std::filesystem::remove("/tmp/forge_test_activity_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<ActivityIntegrationFixture> g_activity_fixture;

static void ensureActivityServer() {
    if (!g_activity_fixture) {
        g_activity_fixture = std::make_unique<ActivityIntegrationFixture>();
    }
}

struct ActivityIntegrationCleanup {
    ~ActivityIntegrationCleanup() { g_activity_fixture.reset(); }
};
static ActivityIntegrationCleanup g_activity_cleanup;

// ─── Activity Feed Tests ─────────────────────────────────────

TEST_CASE("Activity: GET /users/:id/activity returns own activities", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    std::string req = "GET /api/v1/users/" + std::to_string(g_activity_fixture->userId) +
                      "/activity HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("activities"));
    REQUIRE(j["activities"].is_array());
    REQUIRE(j["activities"].size() >= 2); // seeded login + profile_update, plus login from fixture
    REQUIRE(j.contains("has_more"));
}

TEST_CASE("Activity: GET /users/:id/activity rejects other user", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    // Try to view admin's activity as a regular user
    std::string req = "GET /api/v1/users/" + std::to_string(g_activity_fixture->adminId) +
                      "/activity HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 403);
}

TEST_CASE("Activity: GET /users/:id/activity supports type filter", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    std::string req = "GET /api/v1/users/" + std::to_string(g_activity_fixture->userId) +
                      "/activity?type=user.profile_update HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["activities"].size() >= 1);
    for (const auto& activity : j["activities"]) {
        REQUIRE(activity["action"] == "user.profile_update");
    }
}

TEST_CASE("Activity: GET /activity returns global feed with user info", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    std::string req = "GET /api/v1/activity HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("activities"));
    REQUIRE(j["activities"].size() >= 3); // seeded + login activities
    // Check that user info is included
    bool hasUser = false;
    for (const auto& activity : j["activities"]) {
        if (activity.contains("user")) {
            hasUser = true;
            REQUIRE(activity["user"].contains("username"));
            break;
        }
    }
    REQUIRE(hasUser);
}

TEST_CASE("Activity: GET /activity supports type filter", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    std::string req = "GET /api/v1/activity?type=user.login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    for (const auto& activity : j["activities"]) {
        REQUIRE(activity["action"] == "user.login");
    }
}

// ─── Public Profile by Username ──────────────────────────────

TEST_CASE("Activity: GET /public/users/:username returns profile", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/v1/public/users/_acttest_user HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["username"] == "_acttest_user");
    REQUIRE(j["display_name"] == "Test User");
    REQUIRE(j["bio"] == "A bio");
    REQUIRE(j.contains("created_at"));
    // Public profile should NOT contain email or role
    REQUIRE_FALSE(j.contains("email"));
    REQUIRE_FALSE(j.contains("role"));
}

TEST_CASE("Activity: GET /public/users/:username needs a login (public-Forge N1)", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }

    // Same answer for a real and a missing username, so nothing can be probed.
    for (const char* path : {"/api/v1/public/users/_acttest_user",
                             "/api/v1/public/users/_acttest_nonexistent",
                             "/api/v1/public/users/_acttest_user/projects",
                             "/api/v1/public/users/_acttest_user/showcase",
                             "/api/v1/users/1"}) {
        std::string req = std::string("GET ") + path + " HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Connection: close\r\n"
                          "\r\n";
        INFO(path);
        CHECK(get_response_status(send_http_request(ACTIVITY_TEST_PORT, req)) == 401);
    }
}

TEST_CASE("Activity: GET /public/users/:username returns 404 for missing user", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/v1/public/users/_acttest_nonexistent HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 404);
}

// ─── Admin User List ─────────────────────────────────────────

TEST_CASE("Activity: GET /admin/users returns user list for admin", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->adminToken.empty());

    std::string req = "GET /api/v1/admin/users HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->adminToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("items"));
    REQUIRE(j["items"].is_array());
    REQUIRE(j["items"].size() >= 3); // admin + user + user2
    REQUIRE(j.contains("has_more"));
    // Full user JSON should contain email and role
    bool hasEmail = false;
    for (const auto& user : j["items"]) {
        if (user.contains("email")) {
            hasEmail = true;
            break;
        }
    }
    REQUIRE(hasEmail);
}

TEST_CASE("Activity: GET /admin/users supports search", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->adminToken.empty());

    std::string req = "GET /api/v1/admin/users?search=_acttest_user2 HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->adminToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["items"].size() >= 1);
    bool found = false;
    for (const auto& user : j["items"]) {
        if (user["username"] == "_acttest_user2") {
            found = true;
            break;
        }
    }
    REQUIRE(found);
}

TEST_CASE("Activity: GET /admin/users returns 403 for non-admin", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    std::string req = "GET /api/v1/admin/users HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 403);
}

TEST_CASE("Activity: login creates activity log entry", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    // The fixture login should have created an activity entry
    std::string req = "GET /api/v1/users/" + std::to_string(g_activity_fixture->userId) +
                      "/activity?type=user.login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    // Should have at least the seeded login + the fixture login
    REQUIRE(j["activities"].size() >= 2);
}

// ─── Activity privacy rule ───────────────────────────────────
// A member sees only their own activity; an admin sees everyone's.

namespace {

std::string activityAuthGet(const std::string& pathAndQuery, const std::string& token) {
    std::string req = "GET " + pathAndQuery + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    return send_http_request(ACTIVITY_TEST_PORT, req);
}

int activityUser2Id(forge::Database& db) {
    auto row = db.queryOne("SELECT id FROM users WHERE username = '_acttest_user2'");
    return row ? row->getInt("id") : 0;
}

// Re-seed `count` rows of a test-only action type for one user (idempotent per type+user).
void seedActivityRows(forge::Database& db, int userId, const std::string& actionType, int count) {
    db.execute("DELETE FROM activity_log WHERE user_id = $1 AND action_type = $2",
               {std::to_string(userId), actionType});
    for (int i = 0; i < count; i++) {
        db.execute(
            "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
            "VALUES ($1, $2, 'user', $1, '{}'::jsonb)",
            {std::to_string(userId), actionType});
    }
}

// created_at cursors are raw Postgres text with spaces, '+' and ':'; encode for the query string.
std::string encodeCursorTs(const std::string& ts) {
    std::string enc;
    for (char c : ts) {
        if (c == ' ') enc += "%20";
        else if (c == '+') enc += "%2B";
        else if (c == ':') enc += "%3A";
        else enc += c;
    }
    return enc;
}

} // namespace

TEST_CASE("Activity: GET /activity as member returns only own rows", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    auto& db = *g_activity_fixture->testDb;
    int memberId = g_activity_fixture->userId;
    int user2Id = activityUser2Id(db);
    REQUIRE(user2Id > 0);

    // Another member and the admin both have rows (the admin also has seeded/login rows).
    seedActivityRows(db, memberId, "acttest.privacy", 1);
    seedActivityRows(db, user2Id, "acttest.privacy", 2);
    seedActivityRows(db, g_activity_fixture->adminId, "acttest.privacy", 1);

    // Unfiltered feed: every row belongs to the caller.
    std::string resp = activityAuthGet("/api/v1/activity?limit=100", g_activity_fixture->accessToken);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["activities"].is_array());
    REQUIRE(j["activities"].size() >= 3); // seeded login + profile_update + acttest.privacy
    for (const auto& activity : j["activities"]) {
        REQUIRE(activity["user_id"].get<int>() == memberId);
        REQUIRE(activity["user"]["id"].get<int>() == memberId);
    }

    // Filtered to the test-only type: exactly the caller's single row, not the 3 others.
    std::string resp2 = activityAuthGet("/api/v1/activity?type=acttest.privacy&limit=100",
                                        g_activity_fixture->accessToken);
    REQUIRE(get_response_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_response_body(resp2));
    REQUIRE(j2["activities"].size() == 1);
    REQUIRE(j2["activities"][0]["user_id"].get<int>() == memberId);
    REQUIRE(j2["has_more"].get<bool>() == false);
}

TEST_CASE("Activity: GET /activity as admin returns every user's rows", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->adminToken.empty());

    auto& db = *g_activity_fixture->testDb;
    int memberId = g_activity_fixture->userId;
    int user2Id = activityUser2Id(db);
    REQUIRE(user2Id > 0);

    seedActivityRows(db, memberId, "acttest.adminview", 1);
    seedActivityRows(db, user2Id, "acttest.adminview", 2);

    std::string resp = activityAuthGet("/api/v1/activity?type=acttest.adminview&limit=100",
                                       g_activity_fixture->adminToken);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["activities"].size() == 3);

    int memberRows = 0, user2Rows = 0;
    for (const auto& activity : j["activities"]) {
        int uid = activity["user_id"].get<int>();
        if (uid == memberId) memberRows++;
        if (uid == user2Id) user2Rows++;
        REQUIRE(activity["user"].contains("username"));
    }
    REQUIRE(memberRows == 1);
    REQUIRE(user2Rows == 2);
}

TEST_CASE("Activity: member type filter + cursor pagination stays scoped to own rows",
          "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    auto& db = *g_activity_fixture->testDb;
    int memberId = g_activity_fixture->userId;
    int user2Id = activityUser2Id(db);
    REQUIRE(user2Id > 0);

    // 3 own rows interleaved in time with 2 rows of another member.
    seedActivityRows(db, user2Id, "acttest.page", 1);
    seedActivityRows(db, memberId, "acttest.page", 3);
    db.execute(
        "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
        "VALUES ($1, 'acttest.page', 'user', $1, '{}'::jsonb)",
        {std::to_string(user2Id)});

    // Page 1
    std::string p1 = activityAuthGet("/api/v1/activity?type=acttest.page&limit=2",
                                     g_activity_fixture->accessToken);
    REQUIRE(get_response_status(p1) == 200);
    auto j1 = forge::Json::parse(get_response_body(p1));
    REQUIRE(j1["activities"].size() == 2);
    REQUIRE(j1["has_more"].get<bool>() == true);
    REQUIRE(j1.contains("next_cursor"));
    std::string cursorTs = j1["next_cursor"]["created_at"].get<std::string>();
    int cursorId = j1["next_cursor"]["id"].get<int>();

    // Page 2
    std::string p2 = activityAuthGet(
        "/api/v1/activity?type=acttest.page&limit=2&cursor_created_at=" + encodeCursorTs(cursorTs) +
        "&cursor_id=" + std::to_string(cursorId),
        g_activity_fixture->accessToken);
    REQUIRE(get_response_status(p2) == 200);
    auto j2 = forge::Json::parse(get_response_body(p2));
    REQUIRE(j2["activities"].size() == 1);
    REQUIRE(j2["has_more"].get<bool>() == false);

    // All three rows are the caller's, of the filtered type, and distinct across pages.
    std::vector<int> ids;
    for (const auto* page : {&j1, &j2}) {
        for (const auto& activity : (*page)["activities"]) {
            REQUIRE(activity["user_id"].get<int>() == memberId);
            REQUIRE(activity["action"] == "acttest.page");
            ids.push_back(activity["id"].get<int>());
        }
    }
    REQUIRE(ids.size() == 3);
    REQUIRE(ids[0] != ids[1]);
    REQUIRE(ids[1] != ids[2]);
    REQUIRE(ids[0] != ids[2]);
}

TEST_CASE("Activity: admin can read another user's /users/:id/activity", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->adminToken.empty());

    int memberId = g_activity_fixture->userId;
    std::string resp = activityAuthGet(
        "/api/v1/users/" + std::to_string(memberId) + "/activity", g_activity_fixture->adminToken);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["activities"].size() >= 2); // seeded login + profile_update
    for (const auto& activity : j["activities"]) {
        REQUIRE(activity["user_id"].get<int>() == memberId);
    }
}

TEST_CASE("Activity: folder creation logs folder.created visible to its creator",
          "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->accessToken.empty());

    std::string body = R"({"name":"_acttest_folder"})";
    std::string req = "POST /api/v1/folders HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string createResp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(createResp.empty());
    REQUIRE(get_response_status(createResp) == 201);
    int folderId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    REQUIRE(folderId > 0);

    auto findFolderRow = [&](const std::string& token) {
        std::string resp = activityAuthGet("/api/v1/activity?type=folder.created&limit=100", token);
        REQUIRE(get_response_status(resp) == 200);
        auto j = forge::Json::parse(get_response_body(resp));
        for (const auto& activity : j["activities"]) {
            if (activity["entity_id"].is_number() && activity["entity_id"].get<int>() == folderId) {
                REQUIRE(activity["action"] == "folder.created");
                REQUIRE(activity["entity_type"] == "folder");
                REQUIRE(activity["user_id"].get<int>() == g_activity_fixture->userId);
                REQUIRE(activity["metadata"]["name"] == "_acttest_folder");
                return true;
            }
        }
        return false;
    };

    REQUIRE(findFolderRow(g_activity_fixture->accessToken)); // creator sees it
    REQUIRE(findFolderRow(g_activity_fixture->adminToken));  // admin sees it too

    // Folder rows cascade with the user in fixture teardown; remove eagerly anyway.
    g_activity_fixture->testDb->execute("DELETE FROM folders WHERE id = $1",
                                        {std::to_string(folderId)});
}

// ─── Admin delete user (migration 021) ───────────────────────

// Before 021 these FKs had no ON DELETE rule, so deleting anyone who used
// or created an invite, or created a channel, failed with a 500.
TEST_CASE("Activity: admin can delete a user who was invited and made an invite and a channel",
          "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_activity_fixture->adminToken.empty());
    auto& db = *g_activity_fixture->testDb;
    const std::string adminId = std::to_string(g_activity_fixture->adminId);

    db.executeRaw("DELETE FROM chat_channels WHERE name = '_acttest_doomed_channel'");
    db.executeRaw("DELETE FROM invite_codes WHERE code LIKE '_ACTTEST_DEL%'");
    db.executeRaw("DELETE FROM users WHERE username = '_acttest_doomed'");

    REQUIRE(1 == db.execute(
        "INSERT INTO users (username, email, password_hash, role, invited_by) "
        "VALUES ('_acttest_doomed', '_acttest_doomed@test.com', 'x', 'member', $1)",
        {adminId}));
    auto doomed = db.queryOne("SELECT id FROM users WHERE username = '_acttest_doomed'");
    REQUIRE(doomed.has_value());
    const std::string doomedId = std::to_string(doomed->getInt("id"));

    // An invite the admin made that this user redeemed, one this user made,
    // and a channel this user created.
    REQUIRE(1 == db.execute("INSERT INTO invite_codes (code, created_by, used_by) "
                       "VALUES ('_ACTTEST_DEL_USED', $1, $2)", {adminId, doomedId}));
    REQUIRE(1 == db.execute("INSERT INTO invite_codes (code, created_by) "
                       "VALUES ('_ACTTEST_DEL_MADE', $1)", {doomedId}));
    auto ch = db.queryOne("INSERT INTO chat_channels (name, type, created_by, is_public) "
                          "VALUES ('_acttest_doomed_channel', 'group', $1, true) RETURNING id",
                          {doomedId});
    REQUIRE(ch.has_value());
    // The admin is a member so the channel shows in their list afterwards.
    REQUIRE(1 == db.execute("INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)",
                            {ch->get("id"), adminId}));

    std::string req = "DELETE /api/v1/admin/users/" + doomedId + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_activity_fixture->adminToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";
    std::string resp = send_http_request(ACTIVITY_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    CHECK(get_response_status(resp) == 204);

    CHECK_FALSE(db.queryOne("SELECT id FROM users WHERE id = $1", {doomedId}).has_value());
    auto used = db.queryOne("SELECT used_by FROM invite_codes WHERE code = '_ACTTEST_DEL_USED'");
    REQUIRE(used.has_value());
    CHECK(used->isNull("used_by"));
    CHECK_FALSE(db.queryOne("SELECT id FROM invite_codes WHERE code = '_ACTTEST_DEL_MADE'").has_value());
    auto channel = db.queryOne(
        "SELECT id, created_by FROM chat_channels WHERE name = '_acttest_doomed_channel'");
    REQUIRE(channel.has_value());
    CHECK(channel->isNull("created_by"));

    // The orphaned channel still lists for an admin (created_by comes back null).
    auto list = activityAuthGet("/api/v1/chat/channels", g_activity_fixture->adminToken);
    REQUIRE(get_response_status(list) == 200);
    CHECK(get_response_body(list).find("_acttest_doomed_channel") != std::string::npos);

    db.executeRaw("DELETE FROM chat_channels WHERE name = '_acttest_doomed_channel'");
}

// ─── F-25 date ranges (AC-109) ─────────────────────────────

namespace {
// Seed one row of `actionType` for `userId` at `daysAgo` days before now.
void seedActivityAt(forge::Database& db, int userId, const std::string& actionType, int daysAgo) {
    db.execute(
        "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json, created_at) "
        "VALUES ($1, $2, 'user', $1, '{}'::jsonb, now() - make_interval(days => $3::int))",
        {std::to_string(userId), actionType, std::to_string(daysAgo)});
}
std::string isoDaysAgo(forge::Database& db, int days) {
    auto row = db.queryOne(
        "SELECT to_char((now() - make_interval(days => $1::int)) AT TIME ZONE 'UTC', "
        "'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS ts", {std::to_string(days)});
    return row ? row->get("ts") : "";
}
} // namespace

TEST_CASE("Activity: from/to limit both feeds to the range, with type filter and member scope",
          "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }

    auto& db = *g_activity_fixture->testDb;
    int memberId = g_activity_fixture->userId;
    int user2Id = activityUser2Id(db);
    REQUIRE(user2Id > 0);
    const std::string type = "acttest.range";
    db.execute("DELETE FROM activity_log WHERE action_type = $1", {type});
    seedActivityAt(db, memberId, type, 1);    // in a 7-day range
    seedActivityAt(db, memberId, type, 20);   // in 30 days only
    seedActivityAt(db, memberId, type, 200);  // in 12 months only
    seedActivityAt(db, user2Id, type, 1);     // someone else's, never shown to the member

    const std::string from7 = isoDaysAgo(db, 7);
    const std::string from30 = isoDaysAgo(db, 30);
    const std::string to10 = isoDaysAgo(db, 10);

    auto count = [&](const std::string& path, const std::string& token) {
        auto resp = activityAuthGet(path, token);
        REQUIRE(get_response_status(resp) == 200);
        auto j = forge::Json::parse(get_response_body(resp));
        for (const auto& a : j["activities"]) REQUIRE(a["action"] == type);
        return j["activities"].size();
    };

    const std::string& member = g_activity_fixture->accessToken;
    // Global feed as a member: own rows only.
    REQUIRE(count("/api/v1/activity?type=" + type + "&limit=100", member) == 3);
    REQUIRE(count("/api/v1/activity?type=" + type + "&from=" + from7 + "&limit=100", member) == 1);
    REQUIRE(count("/api/v1/activity?type=" + type + "&from=" + from30 + "&limit=100", member) == 2);
    // `to` is exclusive and combines with `from`.
    REQUIRE(count("/api/v1/activity?type=" + type + "&from=" + from30 + "&to=" + to10 + "&limit=100", member) == 1);
    // Per-user feed takes the same params.
    REQUIRE(count("/api/v1/users/" + std::to_string(memberId) + "/activity?type=" + type +
                  "&from=" + from7 + "&limit=100", member) == 1);
    // Admin sees both users' rows in range.
    REQUIRE(count("/api/v1/activity?type=" + type + "&from=" + from7 + "&limit=100",
                  g_activity_fixture->adminToken) == 2);
    // An empty range is a 200 with no rows.
    REQUIRE(count("/api/v1/activity?type=" + type + "&from=" + to10 + "&to=" + to10 + "&limit=100", member) == 0);

    // Paging inside a range: limit=1 then the cursor, never leaving the range.
    auto first = forge::Json::parse(get_response_body(activityAuthGet(
        "/api/v1/activity?type=" + type + "&from=" + from30 + "&limit=1", member)));
    REQUIRE(first["activities"].size() == 1);
    REQUIRE(first["has_more"].get<bool>() == true);

    db.execute("DELETE FROM activity_log WHERE action_type = $1", {type});
}

TEST_CASE("Activity: a bad from/to is a 400", "[activity_integration]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureActivityServer();
    if (!g_activity_fixture->ready) { SKIP("Server failed to start"); }
    const std::string& member = g_activity_fixture->accessToken;
    REQUIRE(get_response_status(activityAuthGet("/api/v1/activity?from=yesterday", member)) == 400);
    REQUIRE(get_response_status(activityAuthGet("/api/v1/activity?to=2026-13-40T00:00:00Z", member)) == 400);
    REQUIRE(get_response_status(activityAuthGet(
        "/api/v1/activity?from=2026-12-08T00:00:00Z&to=2026-12-01T00:00:00Z", member)) == 400);
    REQUIRE(get_response_status(activityAuthGet(
        "/api/v1/users/" + std::to_string(g_activity_fixture->userId) + "/activity?from=x'--", member)) == 400);
}
