#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <chrono>
#include <map>
#include <set>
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

static const int NOTE_TEST_PORT = 18945;

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(NOTE_TEST_PORT));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return "";
    }

    size_t totalSent = 0;
    while (totalSent < request.size()) {
        ssize_t sent = ::send(sock, request.data() + totalSent, request.size() - totalSent, 0);
        if (sent < 0) { close(sock); return ""; }
        totalSent += static_cast<size_t>(sent);
    }

    std::string response;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);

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
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(maxWaitMs);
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

struct NoteFixture {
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

    NoteFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        std::string hash = forge::Crypto::hashPassword("NotePass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_notetest_user1', '_notetest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_notetest_user2', '_notetest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_notetest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_notetest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        {
            std::ofstream f("/tmp/forge_test_note_server.conf");
            f << "port=" << NOTE_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_note\n";
            f << "storage_path=/tmp/forge_test_note_storage\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_note\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_note\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_note");
        { std::ofstream f("/tmp/forge_test_dist_note/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_note");
        std::filesystem::create_directories("/tmp/forge_test_note_storage");

        serverConfig = forge::Config::load("/tmp/forge_test_note_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(NOTE_TEST_PORT);

        if (ready) {
            accessToken = login("_notetest_user1", "NotePass123!");
            accessToken2 = login("_notetest_user2", "NotePass123!");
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
        testDb->executeRaw("DELETE FROM notes WHERE owner_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_notetest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_notetest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_notetest%'");
    }

    ~NoteFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_note");
        std::filesystem::remove_all("/tmp/forge_no_migrations_note");
        std::filesystem::remove_all("/tmp/forge_test_note_storage");
        std::filesystem::remove("/tmp/forge_test_note_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<NoteFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<NoteFixture>();
}

struct NoteCleanup {
    ~NoteCleanup() { g_fixture.reset(); }
};
static NoteCleanup g_cleanup;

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

TEST_CASE("Note: create note", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    std::string body = R"({"title":"My Note","body_md":"# Hello"})";
    auto resp = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 201);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["title"].get<std::string>() == "My Note");
    CHECK(j["body_md"].get<std::string>() == "# Hello");
    CHECK(j.contains("id"));
    CHECK(j.contains("created_at"));
    CHECK(j.contains("updated_at"));
    // Hub fields (migration 020): a plain note is kind note, filed, unlinked.
    CHECK(j["kind"].get<std::string>() == "note");
    CHECK(j["state"].get<std::string>() == "filed");
    CHECK(j["url"].is_null());
    CHECK(j["source"].is_null());
    CHECK(j["project_id"].is_null());
}

TEST_CASE("Note: create rejects empty and oversized title", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto empty = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                                           R"({"title":""})"));
    CHECK(get_status(empty) == 400);

    std::string longTitle(256, 'x');
    auto big = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                                        R"({"title":")" + longTitle + R"("})"));
    CHECK(get_status(big) == 400);
}

TEST_CASE("Note: list notes", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                             R"({"title":"List Me"})"));

    auto resp = send_request(authRequest("GET", "/api/v1/notes", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j.contains("notes"));
    CHECK(j["notes"].is_array());
    CHECK(j["notes"].size() >= 1);
    CHECK(j.contains("has_more"));
}

TEST_CASE("Note: get owned, missing, and foreign", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    auto createResp = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                                               R"({"title":"Owned","body_md":"secret"})"));
    REQUIRE(get_status(createResp) == 201);
    int id = forge::Json::parse(get_body(createResp))["id"].get<int>();

    auto owned = send_request(authRequest("GET", "/api/v1/notes/" + std::to_string(id),
                                          g_fixture->accessToken));
    CHECK(get_status(owned) == 200);

    auto missing = send_request(authRequest("GET", "/api/v1/notes/99999999",
                                            g_fixture->accessToken));
    CHECK(get_status(missing) == 404);

    auto foreign = send_request(authRequest("GET", "/api/v1/notes/" + std::to_string(id),
                                            g_fixture->accessToken2));
    // AC-09: another user's note answers like a missing one.
    CHECK(get_status(foreign) == 404);
}

TEST_CASE("Note: update partial, no-fields, and foreign", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    auto createResp = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                                               R"({"title":"Original","body_md":"body stays"})"));
    REQUIRE(get_status(createResp) == 201);
    int id = forge::Json::parse(get_body(createResp))["id"].get<int>();

    // Partial update: title only; body_md unchanged.
    auto upd = send_request(authRequest("PUT", "/api/v1/notes/" + std::to_string(id),
                                        g_fixture->accessToken, R"({"title":"Renamed"})"));
    REQUIRE(get_status(upd) == 200);
    auto j = forge::Json::parse(get_body(upd));
    CHECK(j["title"].get<std::string>() == "Renamed");
    CHECK(j["body_md"].get<std::string>() == "body stays");

    // No updatable fields → 400.
    auto noFields = send_request(authRequest("PUT", "/api/v1/notes/" + std::to_string(id),
                                             g_fixture->accessToken, R"({"foo":"bar"})"));
    CHECK(get_status(noFields) == 400);

    // Foreign user → 404, same as missing (AC-09).
    auto foreign = send_request(authRequest("PUT", "/api/v1/notes/" + std::to_string(id),
                                            g_fixture->accessToken2, R"({"title":"Hacked"})"));
    CHECK(get_status(foreign) == 404);
}

TEST_CASE("Note: delete owned and missing", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    auto createResp = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                                               R"({"title":"Delete Me"})"));
    REQUIRE(get_status(createResp) == 201);
    int id = forge::Json::parse(get_body(createResp))["id"].get<int>();

    auto del = send_request(authRequest("DELETE", "/api/v1/notes/" + std::to_string(id),
                                        g_fixture->accessToken));
    CHECK(get_status(del) == 204);

    auto getResp = send_request(authRequest("GET", "/api/v1/notes/" + std::to_string(id),
                                            g_fixture->accessToken));
    CHECK(get_status(getResp) == 404);

    auto delMissing = send_request(authRequest("DELETE", "/api/v1/notes/99999999",
                                               g_fixture->accessToken));
    CHECK(get_status(delMissing) == 404);
}

TEST_CASE("Note: endpoints require authentication", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string getReq = "GET /api/v1/notes HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    CHECK(get_status(send_request(getReq)) == 401);

    std::string postReq = "POST /api/v1/notes HTTP/1.1\r\nHost: localhost\r\n"
                          "Content-Type: application/json\r\nContent-Length: 16\r\n"
                          "Connection: close\r\n\r\n{\"title\":\"nope\"}";
    CHECK(get_status(send_request(postReq)) == 401);
}

TEST_CASE("Note: cursor-based pagination", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    for (int i = 0; i < 3; i++) {
        std::string body = R"({"title":"Page )" + std::to_string(i) + R"("})";
        auto r = send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken, body));
        REQUIRE(get_status(r) == 201);
    }

    auto resp1 = send_request(authRequest("GET", "/api/v1/notes?limit=2", g_fixture->accessToken));
    REQUIRE(get_status(resp1) == 200);
    auto j1 = forge::Json::parse(get_body(resp1));
    CHECK(j1["notes"].size() == 2);
    CHECK(j1["has_more"].get<bool>() == true);
    REQUIRE(j1.contains("next_cursor"));

    // URL-encode the cursor ('+' in the timezone offset).
    std::string cursor = j1["next_cursor"].get<std::string>();
    std::string encoded;
    for (char c : cursor) {
        if (c == '+') encoded += "%2B";
        else encoded += c;
    }
    auto resp2 = send_request(authRequest("GET", "/api/v1/notes?limit=2&cursor=" + encoded,
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    CHECK(j2["notes"].size() >= 1);
}

// AC-52: the list can be opened pre-filtered by kind (Reports = kind report).
TEST_CASE("Note: list filters by kind, owner-scoped, unknown kind is 400", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Reports only come from the importer, so seed them in SQL (two users).
    auto ownerOf = [](const std::string& username) {
        auto row = g_fixture->testDb->queryOne("SELECT id FROM users WHERE username = $1",
                                               {username});
        REQUIRE(row);
        return std::to_string(row->getInt("id"));
    };
    const std::string u1 = ownerOf("_notetest_user1");
    const std::string u2 = ownerOf("_notetest_user2");
    g_fixture->testDb->execute(
        "INSERT INTO notes (owner_id, title, body_md, kind, source, external_key) VALUES "
        "($1, 'Brief A', '# A', 'report', 'automation:brief', '_kindtest_a'), "
        "($1, 'Brief B', '# B', 'report', 'automation:brief', '_kindtest_b'), "
        "($2, 'Other user brief', '# C', 'report', 'automation:brief', '_kindtest_c')",
        {u1, u2});
    send_request(authRequest("POST", "/api/v1/notes", g_fixture->accessToken,
                             R"({"title":"Plain note"})"));

    auto resp = send_request(authRequest("GET", "/api/v1/notes?kind=report&limit=100",
                                         g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["notes"].is_array());
    int reports = 0;
    for (const auto& n : j["notes"]) {
        CHECK(n["kind"].get<std::string>() == "report");
        CHECK(n["title"].get<std::string>() != "Other user brief");
        reports++;
    }
    CHECK(reports == 2);

    // Paging keeps the filter.
    auto p1 = forge::Json::parse(get_body(send_request(
        authRequest("GET", "/api/v1/notes?kind=report&limit=1", g_fixture->accessToken))));
    REQUIRE(p1["has_more"].get<bool>());
    std::string cursor = p1["next_cursor"].get<std::string>();
    std::string encoded;
    for (char c : cursor) encoded += (c == '+') ? std::string("%2B") : std::string(1, c);
    auto p2 = forge::Json::parse(get_body(send_request(authRequest(
        "GET", "/api/v1/notes?kind=report&limit=1&cursor=" + encoded, g_fixture->accessToken))));
    REQUIRE(p2["notes"].size() == 1);
    CHECK(p2["notes"][0]["kind"].get<std::string>() == "report");
    CHECK(p2["notes"][0]["id"] != p1["notes"][0]["id"]);
    CHECK(p2["has_more"].get<bool>() == false);

    auto bad = send_request(authRequest("GET", "/api/v1/notes?kind=nonsense",
                                        g_fixture->accessToken));
    CHECK(get_status(bad) == 400);
    auto sqlish = send_request(authRequest("GET", "/api/v1/notes?kind=report%27%20OR%201=1--",
                                           g_fixture->accessToken));
    CHECK(get_status(sqlish) == 400);
}

// ─── M-03: kinds, states, links, project links ────────────────

namespace {

forge::JsonValue postNote(const std::string& token, const std::string& body, int* status = nullptr) {
    auto resp = send_request(authRequest("POST", "/api/v1/notes", token, body));
    if (status) *status = get_status(resp);
    auto b = get_body(resp);
    return b.empty() ? forge::JsonValue() : forge::Json::parse(b);
}

int putStatus(const std::string& token, int id, const std::string& body) {
    return get_status(send_request(
        authRequest("PUT", "/api/v1/notes/" + std::to_string(id), token, body)));
}

forge::JsonValue getJson(const std::string& token, const std::string& path) {
    auto resp = send_request(authRequest("GET", path, token));
    REQUIRE(get_status(resp) == 200);
    return forge::Json::parse(get_body(resp));
}

bool listHas(const forge::JsonValue& list, int id) {
    for (const auto& n : list["notes"]) {
        if (n["id"].get<int>() == id) return true;
    }
    return false;
}

int userId(const std::string& username) {
    auto row = g_fixture->testDb->queryOne("SELECT id FROM users WHERE username = $1", {username});
    REQUIRE(row);
    return row->getInt("id");
}

int makeProject(int ownerId, const std::string& title) {
    auto row = g_fixture->testDb->queryOne(
        "INSERT INTO projects (owner_id, title) VALUES ($1, $2) RETURNING id",
        {std::to_string(ownerId), title});
    REQUIRE(row);
    return row->getInt("id");
}

} // namespace

TEST_CASE("Note kinds: default note, unknown kind refused (AC-02, AC-04)", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto plain = postNote(tok, R"({"title":"No kind"})", &st);
    REQUIRE(st == 201);
    CHECK(plain["kind"] == "note");
    CHECK(plain["state"] == "filed");

    auto idea = postNote(tok, R"({"title":"Idea","kind":"idea"})", &st);
    REQUIRE(st == 201);
    CHECK(idea["kind"] == "idea");

    postNote(tok, R"({"title":"Bad","kind":"poem"})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"Bad","kind":7})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"Bad","state":"deleted"})", &st);
    CHECK(st == 400);
    CHECK(putStatus(tok, plain["id"].get<int>(), R"({"kind":"poem"})") == 400);
    CHECK(putStatus(tok, plain["id"].get<int>(), R"({"state":"gone"})") == 400);

    auto changed = send_request(authRequest("PUT", "/api/v1/notes/" + std::to_string(idea["id"].get<int>()),
                                            tok, R"({"kind":"howto"})"));
    REQUIRE(get_status(changed) == 200);
    CHECK(forge::Json::parse(get_body(changed))["kind"] == "howto");
}

TEST_CASE("Note kinds: a bookmark needs an http or https link (AC-03)", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    postNote(tok, R"({"title":"B","kind":"bookmark"})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"B","kind":"bookmark","url":""})", &st);
    CHECK(st == 400);
    for (const char* bad : {"ftp://x.org/a", "javascript:alert(1)", "https://", "http:///x",
                            "https://a b.com", "example.com"}) {
        postNote(tok, std::string(R"({"title":"B","kind":"bookmark","url":")") + bad + R"("})", &st);
        CHECK(st == 400);
    }
    std::string longUrl = "https://example.com/" + std::string(2048, 'a');
    postNote(tok, R"({"title":"B","kind":"bookmark","url":")" + longUrl + R"("})", &st);
    CHECK(st == 400);

    auto ok = postNote(tok, R"({"title":"B","kind":"bookmark","url":"HTTPS://Example.com/a?b=1"})", &st);
    REQUIRE(st == 201);
    CHECK(ok["url"] == "HTTPS://Example.com/a?b=1");
    const int id = ok["id"].get<int>();
    // Clearing the link of a bookmark is refused; so is making a link-less note a bookmark.
    CHECK(putStatus(tok, id, R"({"url":null})") == 400);
    auto plain = postNote(tok, R"({"title":"P"})", &st);
    CHECK(putStatus(tok, plain["id"].get<int>(), R"({"kind":"bookmark"})") == 400);
    CHECK(putStatus(tok, plain["id"].get<int>(),
                    R"({"kind":"bookmark","url":"http://example.org"})") == 200);
    // Turning the bookmark into a note lets the link be cleared.
    CHECK(putStatus(tok, id, R"({"kind":"note","url":null})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["url"].is_null());
}

TEST_CASE("Note states: inbox, count, file, archive (AC-05 to AC-08 API)", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    const int before = getJson(tok, "/api/v1/notes/inbox/count")["count"].get<int>();
    int st = 0;
    auto a = postNote(tok, R"({"title":"Inbox A","state":"inbox"})", &st);
    REQUIRE(st == 201);
    CHECK(a["state"] == "inbox");
    auto b = postNote(tok, R"({"title":"Inbox B","state":"inbox"})", &st);
    auto filed = postNote(tok, R"({"title":"Filed"})", &st);
    const int ida = a["id"].get<int>(), idb = b["id"].get<int>(), idf = filed["id"].get<int>();
    // Another user's inbox note never counts or lists for this user.
    postNote(g_fixture->accessToken2, R"({"title":"Theirs","state":"inbox"})", &st);
    CHECK(getJson(tok, "/api/v1/notes/inbox/count")["count"].get<int>() == before + 2);

    // AC-06: the Inbox view lists only inbox notes, newest first, paged.
    auto inbox = getJson(tok, "/api/v1/notes?state=inbox&limit=100");
    for (const auto& n : inbox["notes"]) CHECK(n["state"] == "inbox");
    CHECK(listHas(inbox, ida));
    CHECK(listHas(inbox, idb));
    CHECK_FALSE(listHas(inbox, idf));
    REQUIRE(inbox["notes"].size() >= 2);
    CHECK(inbox["notes"][0]["id"].get<int>() == idb);
    auto page1 = getJson(tok, "/api/v1/notes?state=inbox&limit=1");
    CHECK(page1["has_more"].get<bool>());

    // AC-07: filing and archiving take notes out of the inbox, the count drops.
    CHECK(putStatus(tok, ida, R"({"state":"filed"})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/inbox/count")["count"].get<int>() == before + 1);
    CHECK(putStatus(tok, idb, R"({"state":"archived"})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/inbox/count")["count"].get<int>() == before);
    CHECK_FALSE(listHas(getJson(tok, "/api/v1/notes?state=inbox&limit=100"), ida));

    // AC-08: archived is hidden by default and shown when asked for.
    CHECK_FALSE(listHas(getJson(tok, "/api/v1/notes?limit=100"), idb));
    CHECK(listHas(getJson(tok, "/api/v1/notes?limit=100&include_archived=true"), idb));
    CHECK(listHas(getJson(tok, "/api/v1/notes?limit=100&state=archived"), idb));
    CHECK(listHas(getJson(tok, "/api/v1/notes?limit=100"), ida));

    CHECK(get_status(send_request(authRequest("GET", "/api/v1/notes?state=nope", tok))) == 400);
    std::string noAuth = "GET /api/v1/notes/inbox/count HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    CHECK(get_status(send_request(noAuth)) == 401);
}

TEST_CASE("Note projects: set, filter, clear; foreign project refused (AC-15 API, AC-18)",
          "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;
    const int mine = makeProject(userId("_notetest_user1"), "Mine");
    const int theirs = makeProject(userId("_notetest_user2"), "Theirs");

    int st = 0;
    auto n = postNote(tok, R"({"title":"Linked","project_id":)" + std::to_string(mine) + "}", &st);
    REQUIRE(st == 201);
    CHECK(n["project_id"].get<int>() == mine);
    const int id = n["id"].get<int>();
    auto other = postNote(tok, R"({"title":"Unlinked"})", &st);

    postNote(tok, R"({"title":"X","project_id":)" + std::to_string(theirs) + "}", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"X","project_id":999999999})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"X","project_id":"1"})", &st);
    CHECK(st == 400);
    CHECK(putStatus(tok, id, R"({"project_id":)" + std::to_string(theirs) + "}") == 400);

    auto byProject = getJson(tok, "/api/v1/notes?limit=100&project_id=" + std::to_string(mine));
    CHECK(listHas(byProject, id));
    CHECK_FALSE(listHas(byProject, other["id"].get<int>()));
    CHECK(getJson(tok, "/api/v1/notes?project_id=" + std::to_string(theirs))["notes"].empty());
    CHECK(get_status(send_request(authRequest("GET", "/api/v1/notes?project_id=abc", tok))) == 400);

    // Clear the link, set it again, then delete the project: the note stays, unlinked.
    CHECK(putStatus(tok, id, R"({"project_id":null})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["project_id"].is_null());
    CHECK(putStatus(tok, id, R"({"project_id":)" + std::to_string(mine) + "}") == 200);
    g_fixture->testDb->execute("DELETE FROM projects WHERE id = $1", {std::to_string(mine)});
    auto after = getJson(tok, "/api/v1/notes/" + std::to_string(id));
    CHECK(after["title"] == "Linked");
    CHECK(after["project_id"].is_null());
}

TEST_CASE("Note privacy: another user's note is not found for every verb (AC-09)",
          "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int st = 0;
    auto n = postNote(g_fixture->accessToken, R"({"title":"Private","state":"inbox"})", &st);
    REQUIRE(st == 201);
    const std::string path = "/api/v1/notes/" + std::to_string(n["id"].get<int>());
    const std::string missing = "/api/v1/notes/999999999";
    const auto& other = g_fixture->accessToken2;

    for (const auto& p : {path, missing}) {
        auto g = send_request(authRequest("GET", p, other));
        auto u = send_request(authRequest("PUT", p, other, R"({"state":"filed"})"));
        auto d = send_request(authRequest("DELETE", p, other));
        CHECK(get_status(g) == 404);
        CHECK(get_status(u) == 404);
        CHECK(get_status(d) == 404);
        CHECK(get_body(g) == get_body(send_request(authRequest("GET", missing, other))));
    }
    // Still there, unchanged, for its owner.
    auto mine = getJson(g_fixture->accessToken, path);
    CHECK(mine["state"] == "inbox");
    CHECK_FALSE(listHas(getJson(other, "/api/v1/notes?limit=100&state=inbox"), n["id"].get<int>()));
}

TEST_CASE("Automation check: admin only, and says when the import is off",
          "[note_integration][automation]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // No login: 401. A member: 403.
    std::string anon = "POST /api/v1/admin/automation/check HTTP/1.1\r\nHost: localhost\r\n"
                       "Content-Length: 0\r\nConnection: close\r\n\r\n";
    CHECK(get_status(send_request(anon)) == 401);
    CHECK(get_status(send_request(authRequest("POST", "/api/v1/admin/automation/check",
                                              g_fixture->accessToken))) == 403);

    // An admin on a server with no automation_repo: 503 with a pointer to the docs.
    g_fixture->testDb->execute("UPDATE users SET role = 'admin' WHERE username = '_notetest_user2'");
    std::string adminToken = g_fixture->login("_notetest_user2", "NotePass123!");
    g_fixture->testDb->execute("UPDATE users SET role = 'member' WHERE username = '_notetest_user2'");
    REQUIRE_FALSE(adminToken.empty());
    auto resp = send_request(authRequest("POST", "/api/v1/admin/automation/check", adminToken));
    CHECK(get_status(resp) == 503);
    CHECK(get_body(resp).find("Briefs import is off") != std::string::npos);
}

// ─── M-07: tags ───────────────────────────────────────────────

namespace {

std::vector<std::string> tagNames(const forge::JsonValue& note) {
    std::vector<std::string> out;
    for (const auto& t : note["tags"]) out.push_back(t.get<std::string>());
    // Order follows the database collation (as project tags always did).
    std::sort(out.begin(), out.end());
    return out;
}

} // namespace

TEST_CASE("Note tags: set on create, replace on update, trimmed and case-merged (AC-10 API)",
          "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto n = postNote(tok, R"({"title":"Tagged","tags":["  Rust ","rust","cli"]})", &st);
    REQUIRE(st == 201);
    CHECK(tagNames(n) == std::vector<std::string>{"Rust", "cli"});
    const int id = n["id"].get<int>();

    // A note with no tags returns an empty list, never null.
    auto plain = postNote(tok, R"({"title":"Plain"})", &st);
    CHECK(plain["tags"].is_array());
    CHECK(plain["tags"].empty());

    // Update replaces the set; the existing spelling of a tag is kept.
    CHECK(putStatus(tok, id, R"({"tags":["RUST","web"]})") == 200);
    CHECK(tagNames(getJson(tok, "/api/v1/notes/" + std::to_string(id))) ==
          std::vector<std::string>{"Rust", "web"});
    // Updating other fields leaves tags alone; [] removes them all.
    CHECK(putStatus(tok, id, R"({"title":"Renamed"})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["tags"].size() == 2);
    CHECK(putStatus(tok, id, R"({"tags":[]})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["tags"].empty());

    // Bad input is refused, not silently dropped.
    postNote(tok, R"({"title":"X","tags":"rust"})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"X","tags":[1]})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"X","tags":["   "]})", &st);
    CHECK(st == 400);
    postNote(tok, R"({"title":"X","tags":[")" + std::string(65, 'a') + R"("]})", &st);
    CHECK(st == 400);
    std::string many = R"({"title":"X","tags":[)";
    for (int i = 0; i < 33; ++i) many += (i ? "," : "") + std::string("\"t") + std::to_string(i) + "\"";
    postNote(tok, many + "]}", &st);
    CHECK(st == 400);
    CHECK(putStatus(tok, id, R"({"tags":null})") == 400);
}

TEST_CASE("Note tags: filter needs every tag, any case (AC-11 API)", "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    const int both = postNote(tok, R"({"title":"Both","tags":["f-alpha","f-beta"]})", &st)["id"].get<int>();
    const int one = postNote(tok, R"({"title":"One","tags":["f-alpha"]})", &st)["id"].get<int>();

    auto a = getJson(tok, "/api/v1/notes?limit=100&tag=F-ALPHA");
    CHECK(listHas(a, both));
    CHECK(listHas(a, one));
    auto ab = getJson(tok, "/api/v1/notes?limit=100&tag=f-alpha&tag=%20f-Beta%20");
    CHECK(listHas(ab, both));
    CHECK_FALSE(listHas(ab, one));
    CHECK(getJson(tok, "/api/v1/notes?limit=100&tag=f-nothing")["notes"].empty());
    // Combines with the other filters.
    CHECK(listHas(getJson(tok, "/api/v1/notes?limit=100&kind=note&tag=f-beta"), both));
}

TEST_CASE("Note tags: two users with the same tag never see each other's (AC-13)",
          "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& t1 = g_fixture->accessToken;
    const auto& t2 = g_fixture->accessToken2;

    int st = 0;
    const int mine = postNote(t1, R"({"title":"Mine","tags":["shared-name"]})", &st)["id"].get<int>();
    const int theirs = postNote(t2, R"({"title":"Theirs","tags":["Shared-Name"]})", &st)["id"].get<int>();

    // Each keeps its own spelling: the tags are separate rows.
    CHECK(tagNames(getJson(t1, "/api/v1/notes/" + std::to_string(mine))) ==
          std::vector<std::string>{"shared-name"});
    CHECK(tagNames(getJson(t2, "/api/v1/notes/" + std::to_string(theirs))) ==
          std::vector<std::string>{"Shared-Name"});

    auto l1 = getJson(t1, "/api/v1/notes?limit=100&tag=shared-name");
    CHECK(listHas(l1, mine));
    CHECK_FALSE(listHas(l1, theirs));
    auto l2 = getJson(t2, "/api/v1/notes?limit=100&tag=shared-name");
    CHECK(listHas(l2, theirs));
    CHECK_FALSE(listHas(l2, mine));

    auto tags1 = getJson(t1, "/api/v1/tags?limit=100");
    for (const auto& t : tags1["tags"]) {
        if (t["name"].get<std::string>() == "shared-name") CHECK(t["count"].get<int>() == 1);
        CHECK(t["name"].get<std::string>() != "Shared-Name");
    }
}

TEST_CASE("Tags list: the caller's tags with use counts, cursor paged (AC-14)",
          "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;
    const int uid = userId("_notetest_user1");

    int st = 0;
    postNote(tok, R"({"title":"c1","tags":["zz-count","zz-solo"]})", &st);
    postNote(tok, R"({"title":"c2","tags":["ZZ-Count"]})", &st);
    // A project tag counts too, and shares the tag with notes.
    const int pid = makeProject(uid, "Counted");
    g_fixture->testDb->execute(
        "INSERT INTO project_tags (project_id, tag_id) SELECT $1, id FROM tags"
        " WHERE owner_id = $2 AND lower(name) = 'zz-count'",
        {std::to_string(pid), std::to_string(uid)});

    // Walk every page two at a time; names come back in order, no repeats.
    std::vector<std::string> seen;
    std::map<std::string, int> counts;
    std::string cursor;
    for (int page = 0; page < 50; ++page) {
        auto j = getJson(tok, "/api/v1/tags?limit=2" + (cursor.empty() ? "" : "&cursor=" + cursor));
        CHECK(j["tags"].size() <= 2);
        for (const auto& t : j["tags"]) {
            seen.push_back(t["name"].get<std::string>());
            counts[t["name"].get<std::string>()] = t["count"].get<int>();
        }
        if (!j["has_more"].get<bool>()) break;
        cursor = j["next_cursor"].get<std::string>();
    }
    std::set<std::string> unique(seen.begin(), seen.end());
    CHECK(unique.size() == seen.size());
    CHECK(counts["zz-count"] == 3);
    CHECK(counts["zz-solo"] == 1);
    for (size_t i = 1; i < seen.size(); ++i) {
        std::string a = seen[i - 1], b = seen[i];
        std::transform(a.begin(), a.end(), a.begin(), ::tolower);
        std::transform(b.begin(), b.end(), b.begin(), ::tolower);
        CHECK(a < b);
    }

    // Removing the last use removes the tag from the list.
    auto note = postNote(tok, R"({"title":"c3","tags":["zz-gone"]})", &st);
    CHECK(putStatus(tok, note["id"].get<int>(), R"({"tags":[]})") == 200);
    bool gone = true;
    const auto afterList = getJson(tok, "/api/v1/tags?limit=100");
    for (const auto& t : afterList["tags"])
        if (t["name"].get<std::string>() == "zz-gone") gone = false;
    CHECK(gone);

    CHECK(get_status(send_request(authRequest("GET", "/api/v1/tags?cursor=abc", tok))) == 400);
    auto noAuth = send_request("GET /api/v1/tags HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    CHECK(get_status(noAuth) == 401);
}

TEST_CASE("Note source: a signed-in capture may say share or web, nothing else (D-58)",
          "[note_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto shared = postNote(tok, R"({"title":"From phone","state":"inbox","source":"share"})", &st);
    REQUIRE(st == 201);
    CHECK(shared["source"] == "share");
    CHECK(postNote(tok, R"({"title":"From web","source":"web"})", &st)["source"] == "web");
    CHECK(postNote(tok, R"({"title":"None"})", &st)["source"].is_null());
    CHECK(postNote(tok, R"({"title":"Null","source":null})", &st)["source"].is_null());

    for (const char* bad : {R"("automation")", R"("token:x")", R"("SHARE")", R"("")", "1"}) {
        postNote(tok, std::string(R"({"title":"X","source":)") + bad + "}", &st);
        CHECK(st == 400);
    }
    // Source is set once, at capture: an update cannot change it.
    const int id = shared["id"].get<int>();
    putStatus(tok, id, R"({"title":"Renamed","source":"web"})");
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["source"] == "share");
}

namespace {

std::string putNote(const std::string& token, int id, const forge::JsonValue& body) {
    return send_request(
        authRequest("PUT", "/api/v1/notes/" + std::to_string(id), token, body.dump()));
}

} // namespace

TEST_CASE("Note conflict: a save on a stale base is refused 409, nothing written (E14)",
          "[note_integration][conflict]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto n = postNote(tok, R"({"title":"Shared","body_md":"v0","tags":["keep"]})", &st);
    REQUIRE(st == 201);
    const int id = n["id"].get<int>();
    const std::string base = n["updated_at"].get<std::string>();

    // Device A saves on the base it loaded: 200, and a new updated_at comes back.
    auto a = putNote(tok, id, {{"body_md", "from A"}, {"base_updated_at", base}});
    REQUIRE(get_status(a) == 200);
    auto aj = forge::Json::parse(get_body(a));
    CHECK(aj["body_md"].get<std::string>() == "from A");
    const std::string baseA = aj["updated_at"].get<std::string>();
    CHECK(baseA != base);

    // Device B still holds the old base: 409 with the current note in the body.
    auto b = putNote(tok, id, {{"body_md", "from B"}, {"tags", {"lost"}}, {"base_updated_at", base}});
    REQUIRE(get_status(b) == 409);
    auto bj = forge::Json::parse(get_body(b));
    CHECK(bj["error_code"].get<std::string>() == "note_conflict");
    CHECK(bj["note"]["body_md"].get<std::string>() == "from A");
    CHECK(bj["note"]["updated_at"].get<std::string>() == baseA);

    // Nothing of B's save was written: body and tags unchanged.
    auto now = getJson(tok, "/api/v1/notes/" + std::to_string(id));
    CHECK(now["body_md"].get<std::string>() == "from A");
    CHECK(tagNames(now) == std::vector<std::string>{"keep"});
    CHECK(now["updated_at"].get<std::string>() == baseA);

    // "Keep mine": B saves again on the base the 409 returned, and wins.
    auto keep = putNote(tok, id, {{"body_md", "from B"}, {"base_updated_at", baseA}});
    CHECK(get_status(keep) == 200);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["body_md"].get<std::string>() ==
          "from B");
}

TEST_CASE("Note conflict: back-to-back saves on each returned base never conflict (E14)",
          "[note_integration][conflict]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto n = postNote(tok, R"({"title":"Fast"})", &st);
    REQUIRE(st == 201);
    const int id = n["id"].get<int>();
    std::string base = n["updated_at"].get<std::string>();
    for (int i = 0; i < 5; ++i) {
        auto r = putNote(tok, id, {{"body_md", "edit " + std::to_string(i)},
                                   {"tags", {"t" + std::to_string(i)}},
                                   {"base_updated_at", base}});
        REQUIRE(get_status(r) == 200);
        auto j = forge::Json::parse(get_body(r));
        CHECK(tagNames(j) == std::vector<std::string>{"t" + std::to_string(i)});
        base = j["updated_at"].get<std::string>();
    }
}

TEST_CASE("Note conflict: no base keeps the old last-save-wins behaviour (E14)",
          "[note_integration][conflict]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto n = postNote(tok, R"({"title":"Old phone"})", &st);
    REQUIRE(st == 201);
    const int id = n["id"].get<int>();
    CHECK(putStatus(tok, id, R"({"body_md":"web"})") == 200);
    // The old phone APK sends no base: its save still lands.
    CHECK(putStatus(tok, id, R"({"body_md":"phone"})") == 200);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["body_md"].get<std::string>() ==
          "phone");
}

TEST_CASE("Note conflict: a malformed base is 400, a foreign note stays 404 (E14)",
          "[note_integration][conflict]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    const auto& tok = g_fixture->accessToken;

    int st = 0;
    auto n = postNote(tok, R"({"title":"Base check"})", &st);
    REQUIRE(st == 201);
    const int id = n["id"].get<int>();
    CHECK(get_status(putNote(tok, id, {{"title", "x"}, {"base_updated_at", "yesterday"}})) == 400);
    CHECK(get_status(putNote(tok, id, {{"title", "x"}, {"base_updated_at", 12}})) == 400);
    // Another user's note: 404 (AC-09), never a 409 that would leak the note.
    CHECK(get_status(putNote(g_fixture->accessToken2, id,
                             {{"title", "x"}, {"base_updated_at", n["updated_at"]}})) == 404);
    CHECK(getJson(tok, "/api/v1/notes/" + std::to_string(id))["title"].get<std::string>() ==
          "Base check");
}
