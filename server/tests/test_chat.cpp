#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <regex>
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

// Asserts the API emits ISO-8601 UTC timestamps (millisecond precision + Z),
// the contract Hermes/JS Date can parse. Guards the timestamp-format fix.
static bool isIsoUtcTimestamp(const std::string& s) {
    static const std::regex re(R"(^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$)");
    return std::regex_match(s, re);
}

// ─── Server Fixture ─────────────────────────────────────────

struct ChatIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string userToken;
    std::string user2Token;
    std::string adminToken;
    int userId = 0;
    int user2Id = 0;
    int adminId = 0;

    ChatIntegrationFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        // Schema (message_reads, is_public, archived_at) comes from the real
        // migrations, which forge-server applies on boot.

        // Create admin user
        std::string adminHash = forge::Crypto::hashPassword("AdminPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_chattest_admin', '_chattest_admin@test.com', $1, 'admin')",
            {adminHash});
        auto admin = testDb->queryOne("SELECT id FROM users WHERE username = '_chattest_admin'");
        if (admin) adminId = admin->getInt("id");

        // Create regular users
        std::string userHash = forge::Crypto::hashPassword("UserPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role, display_name) "
            "VALUES ('_chattest_user', '_chattest_user@test.com', $1, 'member', 'Chat User')",
            {userHash});
        auto user = testDb->queryOne("SELECT id FROM users WHERE username = '_chattest_user'");
        if (user) userId = user->getInt("id");

        std::string user2Hash = forge::Crypto::hashPassword("User2Pass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_chattest_user2', '_chattest_user2@test.com', $1, 'member')",
            {user2Hash});
        auto user2 = testDb->queryOne("SELECT id FROM users WHERE username = '_chattest_user2'");
        if (user2) user2Id = user2->getInt("id");

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_chat_server.conf");
            f << "port=" << CHAT_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_chat\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_chat\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_chat\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_chat");
        { std::ofstream f("/tmp/forge_test_dist_chat/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_chat");

        serverConfig = forge::Config::load("/tmp/forge_test_chat_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(CHAT_TEST_PORT);

        if (ready) {
            userToken = loginAs("_chattest_user", "UserPass123!");
            user2Token = loginAs("_chattest_user2", "User2Pass123!");
            adminToken = loginAs("_chattest_admin", "AdminPass123!");
        }
    }

    std::string loginAs(const std::string& username, const std::string& password) {
        std::string body = R"({"username_or_email":")" + username +
                           R"(","password":")" + password + R"("})";
        std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        std::string resp = send_http_request(CHAT_TEST_PORT, req);
        if (!resp.empty() && get_response_status(resp) == 200) {
            auto j = forge::Json::parse(get_response_body(resp));
            return j["access_token"].get<std::string>();
        }
        return "";
    }

    std::string authGet(const std::string& path, const std::string& token) {
        std::string req = "GET " + path + " HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + token + "\r\n"
                          "Connection: close\r\n"
                          "\r\n";
        return send_http_request(CHAT_TEST_PORT, req);
    }

    std::string authPost(const std::string& path, const std::string& body,
                         const std::string& token) {
        std::string req = "POST " + path + " HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + token + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        return send_http_request(CHAT_TEST_PORT, req);
    }

    std::string authPut(const std::string& path, const std::string& body,
                        const std::string& token) {
        std::string req = "PUT " + path + " HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + token + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        return send_http_request(CHAT_TEST_PORT, req);
    }

    std::string authDelete(const std::string& path, const std::string& token) {
        std::string req = "DELETE " + path + " HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + token + "\r\n"
                          "Connection: close\r\n"
                          "\r\n";
        return send_http_request(CHAT_TEST_PORT, req);
    }

    void cleanup() {
        testDb->executeRaw(
            "DELETE FROM chat_channels WHERE created_by IN "
            "(SELECT id FROM users WHERE username LIKE '_chattest%')");
        // After channels (and their cascaded messages) are gone, attachment files
        // are no longer FK-referenced and can be removed.
        testDb->executeRaw(
            "DELETE FROM files WHERE owner_id IN "
            "(SELECT id FROM users WHERE username LIKE '_chattest%')");
        testDb->executeRaw(
            "DELETE FROM activity_log WHERE user_id IN "
            "(SELECT id FROM users WHERE username LIKE '_chattest%')");
        testDb->executeRaw(
            "DELETE FROM sessions WHERE user_id IN "
            "(SELECT id FROM users WHERE username LIKE '_chattest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_chattest%'");
    }

    ~ChatIntegrationFixture() {
        server->shutdown();
        serverThread.join();

        cleanup();

        std::filesystem::remove_all("/tmp/forge_test_dist_chat");
        std::filesystem::remove_all("/tmp/forge_no_migrations_chat");
        std::filesystem::remove("/tmp/forge_test_chat_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<ChatIntegrationFixture> g_chat_fixture;

static void ensureChatServer() {
    if (!g_chat_fixture) {
        g_chat_fixture = std::make_unique<ChatIntegrationFixture>();
    }
}

struct ChatIntegrationCleanup {
    ~ChatIntegrationCleanup() { g_chat_fixture.reset(); }
};
static ChatIntegrationCleanup g_chat_cleanup;

// ─── Helper macros ──────────────────────────────────────────

#define CHAT_SETUP() \
    ensureCryptoInit(); \
    if (!canConnectToTestDb()) { SKIP("DB not available"); } \
    ensureChatServer(); \
    if (!g_chat_fixture->ready) { SKIP("Server failed to start"); } \
    REQUIRE_FALSE(g_chat_fixture->userToken.empty()); \
    auto& F = *g_chat_fixture

// ─── Channel CRUD Tests ─────────────────────────────────────

TEST_CASE("Chat: create channel — valid name", "[chat_integration]") {
    CHAT_SETUP();

    auto resp = F.authPost("/api/v1/chat/channels",
                           R"({"name":"test-channel-1"})", F.userToken);
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("id"));
    REQUIRE(j["name"] == "test-channel-1");
    REQUIRE(j["type"] == "group");
    REQUIRE(j.contains("created_at"));
    REQUIRE(isIsoUtcTimestamp(j["created_at"].get<std::string>()));
}

TEST_CASE("Chat: create channel — empty name fails", "[chat_integration]") {
    CHAT_SETUP();

    auto resp = F.authPost("/api/v1/chat/channels",
                           R"({"name":""})", F.userToken);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Chat: create channel — duplicate name fails", "[chat_integration]") {
    CHAT_SETUP();

    F.authPost("/api/v1/chat/channels",
               R"({"name":"dup-channel"})", F.userToken);
    auto resp = F.authPost("/api/v1/chat/channels",
                           R"({"name":"dup-channel"})", F.userToken);
    REQUIRE(get_response_status(resp) == 409);
}

TEST_CASE("Chat: list channels — returns user channels with unread count", "[chat_integration]") {
    CHAT_SETUP();

    // Create a channel
    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"list-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);

    auto resp = F.authGet("/api/v1/chat/channels", F.userToken);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("channels"));
    REQUIRE(j["channels"].is_array());

    bool found = false;
    for (const auto& ch : j["channels"]) {
        if (ch["name"] == "list-test") {
            found = true;
            REQUIRE(ch.contains("unread_count"));
            break;
        }
    }
    REQUIRE(found);
}

TEST_CASE("Chat: get channel — as member", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"get-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authGet("/api/v1/chat/channels/" + std::to_string(channelId),
                          F.userToken);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["id"] == channelId);
    REQUIRE(j["name"] == "get-test");
}

TEST_CASE("Chat: get channel — as non-member fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"private-get"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authGet("/api/v1/chat/channels/" + std::to_string(channelId),
                          F.user2Token);
    REQUIRE(get_response_status(resp) == 403);
}

TEST_CASE("Chat: update channel — as creator", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"update-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authPut("/api/v1/chat/channels/" + std::to_string(channelId),
                          R"({"name":"updated-name"})", F.userToken);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["name"] == "updated-name");
}

TEST_CASE("Chat: update channel — non-creator non-admin fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"no-update"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authPut("/api/v1/chat/channels/" + std::to_string(channelId),
                          R"({"name":"hacked"})", F.user2Token);
    REQUIRE(get_response_status(resp) == 403);
}

TEST_CASE("Chat: delete channel — as creator", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"delete-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authDelete("/api/v1/chat/channels/" + std::to_string(channelId),
                             F.userToken);
    REQUIRE(get_response_status(resp) == 204);

    // Verify gone
    auto getResp = F.authGet("/api/v1/chat/channels/" + std::to_string(channelId),
                             F.userToken);
    REQUIRE(get_response_status(getResp) == 404);  // channel deleted
}

TEST_CASE("Chat: archived channel name can be reused", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"reuse-name"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto delResp = F.authDelete("/api/v1/chat/channels/" + std::to_string(channelId),
                                F.userToken);
    REQUIRE(get_response_status(delResp) == 204);

    // Same name should now succeed — the original row was archived, not removed,
    // but it's invisible to the uniqueness check.
    auto recreateResp = F.authPost("/api/v1/chat/channels",
                                   R"({"name":"reuse-name"})", F.userToken);
    REQUIRE(get_response_status(recreateResp) == 201);
    int newId = forge::Json::parse(get_response_body(recreateResp))["id"].get<int>();
    REQUIRE(newId != channelId);
}

TEST_CASE("Chat: archived channel excluded from listChannels", "[chat_integration]") {
    CHAT_SETUP();

    auto a = F.authPost("/api/v1/chat/channels", R"({"name":"list-keep"})", F.userToken);
    REQUIRE(get_response_status(a) == 201);
    auto b = F.authPost("/api/v1/chat/channels", R"({"name":"list-drop"})", F.userToken);
    REQUIRE(get_response_status(b) == 201);
    int dropId = forge::Json::parse(get_response_body(b))["id"].get<int>();

    auto del = F.authDelete("/api/v1/chat/channels/" + std::to_string(dropId), F.userToken);
    REQUIRE(get_response_status(del) == 204);

    auto listResp = F.authGet("/api/v1/chat/channels", F.userToken);
    REQUIRE(get_response_status(listResp) == 200);
    auto j = forge::Json::parse(get_response_body(listResp));
    bool sawKeep = false;
    bool sawDrop = false;
    for (const auto& ch : j["channels"]) {
        const std::string name = ch["name"].get<std::string>();
        if (name == "list-keep") sawKeep = true;
        if (name == "list-drop") sawDrop = true;
    }
    CHECK(sawKeep);
    CHECK_FALSE(sawDrop);
}

// ─── Membership Tests ───────────────────────────────────────

TEST_CASE("Chat: join and leave channel", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"join-test","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    // user2 joins (public channel allows self-join)
    auto joinResp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/join",
                               "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 200);

    // user2 can now see channel
    auto getResp = F.authGet("/api/v1/chat/channels/" + std::to_string(channelId),
                             F.user2Token);
    REQUIRE(get_response_status(getResp) == 200);

    // user2 leaves
    auto leaveResp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/leave",
                                "{}", F.user2Token);
    REQUIRE(get_response_status(leaveResp) == 200);

    // user2 can still view public channel info, but is not a member
    auto getResp2 = F.authGet("/api/v1/chat/channels/" + std::to_string(channelId),
                              F.user2Token);
    REQUIRE(get_response_status(getResp2) == 200);
}

TEST_CASE("Chat: list members", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"members-test","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    // user2 joins (public channel)
    F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/join",
               "{}", F.user2Token);

    auto resp = F.authGet("/api/v1/chat/channels/" + std::to_string(channelId) + "/members",
                          F.userToken);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("members"));
    REQUIRE(j["members"].size() == 2);
}

// ─── Message Tests ──────────────────────────────────────────

TEST_CASE("Chat: send message — as member", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
                           R"({"content":"Hello, world!"})", F.userToken);
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("id"));
    REQUIRE(j["content"] == "Hello, world!");
    REQUIRE(j["sender_id"] == F.userId);
    REQUIRE(j.contains("sender_name"));
    REQUIRE(j.contains("created_at"));
    REQUIRE(isIsoUtcTimestamp(j["created_at"].get<std::string>()));
}

TEST_CASE("Chat: send message with attachment", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-send"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'att.png', '/tmp/att.png', 'image/png', 10) RETURNING id",
        {std::to_string(F.userId)});
    REQUIRE_FALSE(fr.empty());
    int fileId = fr[0].getInt("id");

    auto resp = F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
        R"({"content":"see attached","attachment_file_id":)" + std::to_string(fileId) + "}",
        F.userToken);
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("attachment"));
    REQUIRE(j["attachment"]["file_id"] == fileId);
    REQUIRE(j["attachment"]["filename"] == "att.png");
    REQUIRE(j["attachment"]["mime_type"] == "image/png");
    REQUIRE(j["attachment"]["size_bytes"] == 10);
}

TEST_CASE("Chat: attachment-only message (empty content)", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-only"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'att.png', '/tmp/att.png', 'image/png', 10) RETURNING id",
        {std::to_string(F.userId)});
    int fileId = fr[0].getInt("id");

    auto resp = F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
        R"({"content":"","attachment_file_id":)" + std::to_string(fileId) + "}",
        F.userToken);
    REQUIRE(get_response_status(resp) == 201);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["attachment"]["file_id"] == fileId);
}

TEST_CASE("Chat: attachment not owned is rejected", "[chat_integration]") {
    CHAT_SETUP();

    // Public channel so user2 can join (member) and reach the ownership check.
    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-owner","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    REQUIRE(get_response_status(F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/join", "{}", F.user2Token)) == 200);

    // File owned by user1.
    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'owned.png', '/tmp/owned.png', 'image/png', 10) RETURNING id",
        {std::to_string(F.userId)});
    int fileId = fr[0].getInt("id");

    // user2 (a member) tries to attach user1's file → 400.
    auto resp = F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
        R"({"content":"theft","attachment_file_id":)" + std::to_string(fileId) + "}",
        F.user2Token);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Chat: attachment surfaces in getMessages", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-list"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'att.png', '/tmp/att.png', 'image/png', 10) RETURNING id",
        {std::to_string(F.userId)});
    int fileId = fr[0].getInt("id");

    REQUIRE(get_response_status(F.authPost(chPath + "/messages",
        R"({"content":"with file","attachment_file_id":)" + std::to_string(fileId) + "}",
        F.userToken)) == 201);

    auto listResp = F.authGet(chPath + "/messages", F.userToken);
    REQUIRE(get_response_status(listResp) == 200);
    auto j = forge::Json::parse(get_response_body(listResp));
    bool found = false;
    for (const auto& m : j["messages"]) {
        if (m.contains("attachment") && !m["attachment"].is_null() &&
            m["attachment"]["file_id"] == fileId) {
            found = true;
        }
    }
    REQUIRE(found);
}

TEST_CASE("Chat: deleting an attached file detaches it from the message", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-delete"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'att.png', '/tmp/att.png', 'image/png', 10) RETURNING id",
        {std::to_string(F.userId)});
    int fileId = fr[0].getInt("id");

    auto sendResp = F.authPost(chPath + "/messages",
        R"({"content":"doomed attachment","attachment_file_id":)" + std::to_string(fileId) + "}",
        F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    int messageId = forge::Json::parse(get_response_body(sendResp))["id"].get<int>();

    // Migration 015: ON DELETE SET NULL — the file delete must succeed (no FK 500)
    // and the message must survive with attachment detached.
    auto delResp = F.authDelete("/api/v1/files/" + std::to_string(fileId), F.userToken);
    REQUIRE(get_response_status(delResp) == 204);

    auto listResp = F.authGet(chPath + "/messages", F.userToken);
    REQUIRE(get_response_status(listResp) == 200);
    auto j = forge::Json::parse(get_response_body(listResp));
    bool found = false;
    for (const auto& m : j["messages"]) {
        if (m["id"] == messageId) {
            found = true;
            REQUIRE(m["content"] == "doomed attachment");
            REQUIRE(m["attachment"].is_null());
        }
    }
    REQUIRE(found);
}

// Chunk 76b: a channel member can read (download) a file another member attached,
// even though it lives in the sender's root; non-members cannot; the grant is read-only.
TEST_CASE("Chat attachment: recipient read access is granted, read-only", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-read","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    REQUIRE(get_response_status(F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/join", "{}", F.user2Token)) == 200);

    // A real on-disk file owned by user1 (download streams the blob).
    std::string path = "/tmp/forge_test_76b_att.txt";
    { std::ofstream f(path); f << "recipient access payload"; }
    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'shared.txt', $2, 'text/plain', 23) RETURNING id",
        {std::to_string(F.userId), path});
    int fileId = fr[0].getInt("id");

    REQUIRE(get_response_status(F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
        R"({"content":"file for you","attachment_file_id":)" + std::to_string(fileId) + "}",
        F.userToken)) == 201);

    std::string dlPath = "/api/v1/files/" + std::to_string(fileId) + "/download";

    // Recipient (member) can download — 200 (was 404 before 76b).
    CHECK(get_response_status(F.authGet(dlPath, F.user2Token)) == 200);

    // Non-member (admin never joined) cannot — 404.
    CHECK(get_response_status(F.authGet(dlPath, F.adminToken)) == 404);

    // Read-only: a recipient cannot delete the sender's file — 404 (not 204).
    CHECK(get_response_status(
        F.authDelete("/api/v1/files/" + std::to_string(fileId), F.user2Token)) == 404);

    std::filesystem::remove(path);
}

TEST_CASE("Chat attachment: access follows live messages (soft-delete revokes)", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"att-revoke","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);
    REQUIRE(get_response_status(F.authPost(chPath + "/join", "{}", F.user2Token)) == 200);

    std::string path = "/tmp/forge_test_76b_revoke.txt";
    { std::ofstream f(path); f << "revoke payload"; }
    auto fr = F.testDb->query(
        "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
        "VALUES ($1, 'revoke.txt', $2, 'text/plain', 14) RETURNING id",
        {std::to_string(F.userId), path});
    int fileId = fr[0].getInt("id");

    auto sendResp = F.authPost(chPath + "/messages",
        R"({"content":"temp","attachment_file_id":)" + std::to_string(fileId) + "}", F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    int msgId = forge::Json::parse(get_response_body(sendResp))["id"].get<int>();

    std::string dlPath = "/api/v1/files/" + std::to_string(fileId) + "/download";
    CHECK(get_response_status(F.authGet(dlPath, F.user2Token)) == 200);

    // Sender soft-deletes the carrying message → recipient access is revoked.
    REQUIRE(get_response_status(
        F.authDelete(chPath + "/messages/" + std::to_string(msgId), F.userToken)) == 204);
    CHECK(get_response_status(F.authGet(dlPath, F.user2Token)) == 404);

    std::filesystem::remove(path);
}

// Regression: a REST message send must fan out notifications to offline channel
// members, exactly like the WebSocket send path. (docs/regression-test #1)
TEST_CASE("Chat: REST send notifies offline members", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"notif-fanout","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // user2 becomes a member but holds no WebSocket connection (offline).
    auto joinResp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/join",
                               "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 200);

    auto countFor = [&](int uid) {
        auto row = F.testDb->queryOne(
            "SELECT COUNT(*) AS c FROM notifications WHERE user_id = $1",
            {std::to_string(uid)});
        return row ? row->getInt64("c") : -1;
    };
    int64_t before = countFor(F.user2Id);

    auto resp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
                           R"({"content":"ping via REST"})", F.userToken);
    REQUIRE(get_response_status(resp) == 201);

    // The offline member gained a notification row; the sender did not.
    REQUIRE(countFor(F.user2Id) == before + 1);
}

// Regression: marking a channel read must clear that channel's chat_message
// notifications, so the badge doesn't linger after the messages are seen.
TEST_CASE("Chat: marking a channel read clears its notifications", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"notif-clear","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int channelId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    REQUIRE(get_response_status(F.authPost(
        "/api/v1/chat/channels/" + std::to_string(channelId) + "/join", "{}", F.user2Token)) == 200);

    auto sendResp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
                               R"({"content":"clear me"})", F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    int msgId = forge::Json::parse(get_response_body(sendResp))["id"].get<int>();

    auto unreadChannelNotifs = [&]() {
        auto row = F.testDb->queryOne(
            "SELECT COUNT(*) AS c FROM notifications WHERE user_id = $1 "
            "AND type = 'chat_message' AND target_url = $2 AND is_read = false",
            {std::to_string(F.user2Id), "/chat/" + std::to_string(channelId)});
        return row ? row->getInt64("c") : -1;
    };
    REQUIRE(unreadChannelNotifs() == 1);  // offline member has the unread notification

    // testuser2 marks the channel read -> the notification clears.
    auto readResp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/read",
                               "{\"messageId\":" + std::to_string(msgId) + "}", F.user2Token);
    REQUIRE(get_response_status(readResp) == 200);
    REQUIRE(unreadChannelNotifs() == 0);
}

TEST_CASE("Chat: send message — as non-member fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-nonmember"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
                           R"({"content":"sneaky!"})", F.user2Token);
    REQUIRE(get_response_status(resp) == 403);
}

TEST_CASE("Chat: send message — empty content fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-empty"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();

    auto resp = F.authPost("/api/v1/chat/channels/" + std::to_string(channelId) + "/messages",
                           R"({"content":""})", F.userToken);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Chat: get messages with pagination", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-paginate"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string path = "/api/v1/chat/channels/" + std::to_string(channelId) + "/messages";

    // Send 5 messages
    for (int i = 1; i <= 5; i++) {
        F.authPost(path,
                   R"({"content":"msg)" + std::to_string(i) + R"("})", F.userToken);
    }

    // Get first page (limit 3)
    auto resp = F.authGet(path + "?limit=3", F.userToken);
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["messages"].size() == 3);
    REQUIRE(j["has_more"] == true);
    REQUIRE(j.contains("next_cursor"));

    int cursor = j["next_cursor"].get<int>();

    // Get second page
    auto resp2 = F.authGet(path + "?limit=3&before=" + std::to_string(cursor),
                           F.userToken);
    REQUIRE(get_response_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_response_body(resp2));
    REQUIRE(j2["messages"].size() == 2);
    REQUIRE(j2["has_more"] == false);
}

TEST_CASE("Chat: edit message — as author", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-edit"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    auto sendResp = F.authPost(chPath + "/messages",
                               R"({"content":"original"})", F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    auto sent = forge::Json::parse(get_response_body(sendResp));
    int msgId = sent["id"].get<int>();

    auto editResp = F.authPut(chPath + "/messages/" + std::to_string(msgId),
                              R"({"content":"edited"})", F.userToken);
    REQUIRE(get_response_status(editResp) == 200);
    auto edited = forge::Json::parse(get_response_body(editResp));
    REQUIRE(edited["content"] == "edited");
    REQUIRE_FALSE(edited["edited_at"].is_null());
}

TEST_CASE("Chat: edit message — non-author fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-edit-fail"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    // user2 joins so they have access
    F.authPost(chPath + "/join", "{}", F.user2Token);

    auto sendResp = F.authPost(chPath + "/messages",
                               R"({"content":"mine"})", F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    auto sent = forge::Json::parse(get_response_body(sendResp));
    int msgId = sent["id"].get<int>();

    auto editResp = F.authPut(chPath + "/messages/" + std::to_string(msgId),
                              R"({"content":"hacked"})", F.user2Token);
    REQUIRE(get_response_status(editResp) == 403);
}

TEST_CASE("Chat: delete message — as author (soft delete)", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-delete"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    auto sendResp = F.authPost(chPath + "/messages",
                               R"({"content":"to be deleted"})", F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    auto sent = forge::Json::parse(get_response_body(sendResp));
    int msgId = sent["id"].get<int>();

    auto delResp = F.authDelete(chPath + "/messages/" + std::to_string(msgId),
                                F.userToken);
    REQUIRE(get_response_status(delResp) == 204);

    // Deleted message should not appear in listing
    auto listResp = F.authGet(chPath + "/messages", F.userToken);
    REQUIRE(get_response_status(listResp) == 200);
    auto j = forge::Json::parse(get_response_body(listResp));
    for (const auto& msg : j["messages"]) {
        REQUIRE(msg["id"].get<int>() != msgId);
    }
}

TEST_CASE("Chat: delete message — admin can delete others", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"msg-admin-del"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    // Admin joins channel
    F.authPost(chPath + "/join", "{}", F.adminToken);

    auto sendResp = F.authPost(chPath + "/messages",
                               R"({"content":"user message"})", F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    auto sent = forge::Json::parse(get_response_body(sendResp));
    int msgId = sent["id"].get<int>();

    auto delResp = F.authDelete(chPath + "/messages/" + std::to_string(msgId),
                                F.adminToken);
    REQUIRE(get_response_status(delResp) == 204);
}

// ─── Read Receipt Tests ─────────────────────────────────────

TEST_CASE("Chat: mark read and verify unread count", "[chat_integration]") {
    CHAT_SETUP();

    // user1 creates channel
    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"unread-test","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(channelId);

    // user2 joins
    auto joinResp = F.authPost(chPath + "/join", "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 200);

    // user1 sends 3 messages
    int lastMsgId = 0;
    for (int i = 1; i <= 3; i++) {
        auto resp = F.authPost(chPath + "/messages",
                               R"({"content":"unread msg )" + std::to_string(i) + R"("})",
                               F.userToken);
        REQUIRE(get_response_status(resp) == 201);
        auto j = forge::Json::parse(get_response_body(resp));
        lastMsgId = j["id"].get<int>();
    }

    // user2 checks unread count via channel info
    auto chanResp = F.authGet(chPath, F.user2Token);
    REQUIRE(get_response_status(chanResp) == 200);
    auto chanJson = forge::Json::parse(get_response_body(chanResp));
    REQUIRE(chanJson["unread_count"].get<int>() == 3);

    // user2 marks read up to last message
    auto readResp = F.authPost(chPath + "/read",
                               R"({"messageId":)" + std::to_string(lastMsgId) + "}",
                               F.user2Token);
    REQUIRE(get_response_status(readResp) == 200);

    // user2 checks unread count again — should be 0
    auto chanResp2 = F.authGet(chPath, F.user2Token);
    REQUIRE(get_response_status(chanResp2) == 200);
    auto chanJson2 = forge::Json::parse(get_response_body(chanResp2));
    REQUIRE(chanJson2["unread_count"].get<int>() == 0);
}

// ─── Public Channel & Member Management Tests ───────────────

TEST_CASE("Chat: create public channel", "[chat_integration]") {
    CHAT_SETUP();

    auto resp = F.authPost("/api/v1/chat/channels",
                            R"({"name":"pub-ch","is_public":true})", F.userToken);
    REQUIRE(get_response_status(resp) == 201);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["is_public"].get<bool>() == true);
    REQUIRE(j["name"].get<std::string>() == "pub-ch");
}

TEST_CASE("Chat: create private channel (default)", "[chat_integration]") {
    CHAT_SETUP();

    auto resp = F.authPost("/api/v1/chat/channels",
                            R"({"name":"priv-ch"})", F.userToken);
    REQUIRE(get_response_status(resp) == 201);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["is_public"].get<bool>() == false);
}

TEST_CASE("Chat: discover public channels", "[chat_integration]") {
    CHAT_SETUP();

    // Create one public, one private
    F.authPost("/api/v1/chat/channels",
               R"({"name":"disc-pub","is_public":true})", F.userToken);
    F.authPost("/api/v1/chat/channels",
               R"({"name":"disc-priv"})", F.userToken);

    // user2 discovers — should only see public
    auto resp = F.authGet("/api/v1/chat/channels/discover", F.user2Token);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("channels"));
    bool foundPub = false;
    bool foundPriv = false;
    for (auto& ch : j["channels"]) {
        if (ch["name"].get<std::string>() == "disc-pub") {
            foundPub = true;
            REQUIRE(ch.contains("member_count"));
            REQUIRE(ch.contains("is_member"));
        }
        if (ch["name"].get<std::string>() == "disc-priv") {
            foundPriv = true;
        }
    }
    REQUIRE(foundPub);
    REQUIRE_FALSE(foundPriv);
}

TEST_CASE("Chat: join public channel — allowed", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"join-pub","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto joinResp = F.authPost("/api/v1/chat/channels/" + std::to_string(chId) + "/join",
                                "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 200);
}

TEST_CASE("Chat: join private channel — forbidden", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"join-priv"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto joinResp = F.authPost("/api/v1/chat/channels/" + std::to_string(chId) + "/join",
                                "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 404);
}

TEST_CASE("Chat: add member — as creator", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"add-mem-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(chId);

    // Creator adds user2
    auto addResp = F.authPost(chPath + "/members",
                               R"({"user_id":)" + std::to_string(F.user2Id) + "}", F.userToken);
    REQUIRE(get_response_status(addResp) == 200);

    // Verify user2 is in members list
    auto memResp = F.authGet(chPath + "/members", F.userToken);
    REQUIRE(get_response_status(memResp) == 200);
    auto members = forge::Json::parse(get_response_body(memResp))["members"];
    REQUIRE(members.size() == 2);
}

TEST_CASE("Chat: add member — as non-creator fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"add-mem-fail"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // user2 tries to add admin — should fail (user2 is not creator/admin)
    auto addResp = F.authPost("/api/v1/chat/channels/" + std::to_string(chId) + "/members",
                               R"({"user_id":)" + std::to_string(F.adminId) + "}",
                               F.user2Token);
    REQUIRE(get_response_status(addResp) == 403);
}

TEST_CASE("Chat: remove member — as creator", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"rem-mem-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(chId);

    // Add user2, then remove
    F.authPost(chPath + "/members",
               R"({"user_id":)" + std::to_string(F.user2Id) + "}", F.userToken);

    auto remResp = F.authDelete(chPath + "/members/" + std::to_string(F.user2Id), F.userToken);
    REQUIRE(get_response_status(remResp) == 204);

    // Verify only 1 member left
    auto memResp = F.authGet(chPath + "/members", F.userToken);
    auto members = forge::Json::parse(get_response_body(memResp))["members"];
    REQUIRE(members.size() == 1);
}

TEST_CASE("Chat: cannot remove channel creator", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"rem-creator-test"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // Admin tries to remove the creator
    auto remResp = F.authDelete("/api/v1/chat/channels/" + std::to_string(chId) +
                                 "/members/" + std::to_string(F.userId), F.adminToken);
    REQUIRE(get_response_status(remResp) == 403);
}

TEST_CASE("Chat: remove member — as non-creator fails", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"rem-mem-fail"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/" + std::to_string(chId);

    // Add user2
    F.authPost(chPath + "/members",
               R"({"user_id":)" + std::to_string(F.user2Id) + "}", F.userToken);

    // user2 tries to remove creator — should fail
    auto remResp = F.authDelete(chPath + "/members/" + std::to_string(F.userId), F.user2Token);
    REQUIRE(get_response_status(remResp) == 403);
}

TEST_CASE("Chat: update channel to public", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"toggle-pub"})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();
    auto created = forge::Json::parse(get_response_body(createResp));
    REQUIRE(created["is_public"].get<bool>() == false);

    auto updResp = F.authPut("/api/v1/chat/channels/" + std::to_string(chId),
                              R"({"name":"toggle-pub","is_public":true})", F.userToken);
    REQUIRE(get_response_status(updResp) == 200);
    auto updated = forge::Json::parse(get_response_body(updResp));
    REQUIRE(updated["is_public"].get<bool>() == true);
}

TEST_CASE("Chat: get public channel as non-member — allowed", "[chat_integration]") {
    CHAT_SETUP();

    auto createResp = F.authPost("/api/v1/chat/channels",
                                  R"({"name":"view-pub","is_public":true})", F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    int chId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // user2 (not a member) can view the public channel
    auto getResp = F.authGet("/api/v1/chat/channels/" + std::to_string(chId), F.user2Token);
    REQUIRE(get_response_status(getResp) == 200);

    // But user2 cannot view a private channel
    auto privResp = F.authPost("/api/v1/chat/channels",
                                R"({"name":"view-priv"})", F.userToken);
    int privId = forge::Json::parse(get_response_body(privResp))["id"].get<int>();
    auto privGet = F.authGet("/api/v1/chat/channels/" + std::to_string(privId), F.user2Token);
    REQUIRE(get_response_status(privGet) == 403);
}

TEST_CASE("Chat: create channel then send message succeeds", "[chat_integration]") {
    CHAT_SETUP();

    // User1 creates channel (triggers wsSubscribe_ if wired)
    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"subscribe-test","is_public":true})",
                                 F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/"
                         + std::to_string(channelId);

    // User2 joins (triggers wsSubscribe_ if wired)
    auto joinResp = F.authPost(chPath + "/join", "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 200);

    // Both users can send and see messages
    auto send1 = F.authPost(chPath + "/messages",
                             R"({"content":"from creator"})", F.userToken);
    REQUIRE(get_response_status(send1) == 201);

    auto send2 = F.authPost(chPath + "/messages",
                             R"({"content":"from joiner"})", F.user2Token);
    REQUIRE(get_response_status(send2) == 201);

    auto list = F.authGet(chPath + "/messages", F.userToken);
    REQUIRE(get_response_status(list) == 200);
    auto msgs = forge::Json::parse(get_response_body(list));
    REQUIRE(msgs["messages"].size() == 2);
}

TEST_CASE("Chat: REST message triggers WS broadcast path", "[chat_integration]") {
    CHAT_SETUP();

    // Create channel, add user2
    auto createResp = F.authPost("/api/v1/chat/channels",
                                 R"({"name":"ws-bcast-test","is_public":true})",
                                 F.userToken);
    REQUIRE(get_response_status(createResp) == 201);
    auto created = forge::Json::parse(get_response_body(createResp));
    int channelId = created["id"].get<int>();
    std::string chPath = "/api/v1/chat/channels/"
                         + std::to_string(channelId);

    auto joinResp = F.authPost(chPath + "/join", "{}", F.user2Token);
    REQUIRE(get_response_status(joinResp) == 200);

    // User1 sends message via REST (triggers wsBroadcast_ callback)
    auto sendResp = F.authPost(chPath + "/messages",
                               R"({"content":"broadcast me"})",
                               F.userToken);
    REQUIRE(get_response_status(sendResp) == 201);
    auto msg = forge::Json::parse(get_response_body(sendResp));
    REQUIRE(msg["content"] == "broadcast me");
    int msgId = msg["id"].get<int>();

    // User2 can see the message via REST (confirms DB write succeeded
    // and the broadcast code path didn't throw/crash)
    auto listResp = F.authGet(chPath + "/messages", F.user2Token);
    REQUIRE(get_response_status(listResp) == 200);
    auto msgs = forge::Json::parse(get_response_body(listResp));
    bool found = false;
    for (const auto& m : msgs["messages"]) {
        if (m["id"].get<int>() == msgId) {
            found = true;
            REQUIRE(m["content"] == "broadcast me");
        }
    }
    REQUIRE(found);
}
