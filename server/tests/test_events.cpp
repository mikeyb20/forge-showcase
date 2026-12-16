#include <catch2/catch_test_macros.hpp>

#include <chrono>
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

static const int EVENT_TEST_PORT = 18947;

// True once the full HTTP response body has arrived (per Content-Length), or when the
// response has headers but no Content-Length (nothing more to wait for).
static bool responseComplete(const std::string& response) {
    auto headerEnd = response.find("\r\n\r\n");
    if (headerEnd == std::string::npos) return false;
    size_t bodyStart = headerEnd + 4;
    std::string headers = response.substr(0, headerEnd);
    std::string clPrefix = "Content-Length: ";
    auto clPos = headers.find(clPrefix);
    if (clPos == std::string::npos) {
        clPrefix = "content-length: ";
        clPos = headers.find(clPrefix);
    }
    if (clPos == std::string::npos) return true; // no Content-Length → headers are all we get
    size_t clValStart = clPos + clPrefix.size();
    size_t clValEnd = headers.find("\r\n", clValStart);
    if (clValEnd == std::string::npos) clValEnd = headers.size();
    size_t contentLength = std::stoul(headers.substr(clValStart, clValEnd - clValStart));
    return response.size() >= bodyStart + contentLength;
}

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(EVENT_TEST_PORT));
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

        if (responseComplete(response)) break;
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

struct EventFixture {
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

    EventFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        std::string hash = forge::Crypto::hashPassword("EventPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_eventtest_user1', '_eventtest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_eventtest_user2', '_eventtest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_eventtest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_eventtest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        {
            std::ofstream f("/tmp/forge_test_event_server.conf");
            f << "port=" << EVENT_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_event\n";
            f << "storage_path=/tmp/forge_test_event_storage\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_event\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_event\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_event");
        { std::ofstream f("/tmp/forge_test_dist_event/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_event");
        std::filesystem::create_directories("/tmp/forge_test_event_storage");

        serverConfig = forge::Config::load("/tmp/forge_test_event_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(EVENT_TEST_PORT);

        if (ready) {
            accessToken = login("_eventtest_user1", "EventPass123!");
            accessToken2 = login("_eventtest_user2", "EventPass123!");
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
        testDb->executeRaw("DELETE FROM events WHERE owner_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_eventtest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_eventtest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_eventtest%'");
    }

    ~EventFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_event");
        std::filesystem::remove_all("/tmp/forge_no_migrations_event");
        std::filesystem::remove_all("/tmp/forge_test_event_storage");
        std::filesystem::remove("/tmp/forge_test_event_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<EventFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<EventFixture>();
}

struct EventCleanup {
    ~EventCleanup() { g_fixture.reset(); }
};
static EventCleanup g_cleanup;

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

static int createEvent(const std::string& token, const std::string& body) {
    auto resp = send_request(authRequest("POST", "/api/v1/events", token, body));
    if (get_status(resp) != 201) return -1;
    return forge::Json::parse(get_body(resp))["id"].get<int>();
}

// ─── Tests ────────────────────────────────────────────────────

TEST_CASE("Event: create returns 201 with derived start_utc", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    std::string body = R"({"title":"Single","start_local":"2026-06-01T09:00:00",)"
                       R"("end_local":"2026-06-01T10:00:00","timezone":"UTC"})";
    auto resp = send_request(authRequest("POST", "/api/v1/events", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 201);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["title"].get<std::string>() == "Single");
    CHECK(j["start_local"].get<std::string>() == "2026-06-01T09:00:00");
    CHECK(j["timezone"].get<std::string>() == "UTC");
    CHECK(j["rrule"].is_null());
    // UTC tz → start_utc equals the local wall clock with a Z suffix.
    CHECK(j["start_utc"].get<std::string>().rfind("2026-06-01T09:00:00", 0) == 0);
}

TEST_CASE("Event: create validation errors", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Missing title.
    auto noTitle = send_request(authRequest("POST", "/api/v1/events", g_fixture->accessToken,
        R"({"start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00"})"));
    CHECK(get_status(noTitle) == 400);

    // end < start.
    auto badRange = send_request(authRequest("POST", "/api/v1/events", g_fixture->accessToken,
        R"({"title":"X","start_local":"2026-06-01T10:00:00","end_local":"2026-06-01T09:00:00"})"));
    CHECK(get_status(badRange) == 400);

    // Unknown timezone.
    auto badTz = send_request(authRequest("POST", "/api/v1/events", g_fixture->accessToken,
        R"({"title":"X","start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00",)"
        R"("timezone":"Mars/Phobos"})"));
    CHECK(get_status(badTz) == 400);

    // Invalid rrule.
    auto badRule = send_request(authRequest("POST", "/api/v1/events", g_fixture->accessToken,
        R"({"title":"X","start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00",)"
        R"("rrule":"FREQ=NOPE"})"));
    CHECK(get_status(badRule) == 400);
}

TEST_CASE("Event: create recurring stores rrule", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"title":"Standup","start_local":"2026-03-02T09:00:00",)"
                       R"("end_local":"2026-03-02T09:30:00","timezone":"America/New_York",)"
                       R"("rrule":"FREQ=WEEKLY;BYDAY=MO;COUNT=4"})";
    auto resp = send_request(authRequest("POST", "/api/v1/events", g_fixture->accessToken, body));
    REQUIRE(get_status(resp) == 201);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["rrule"].get<std::string>() == "FREQ=WEEKLY;BYDAY=MO;COUNT=4");
}

TEST_CASE("Event: list returns owner events ascending", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    createEvent(g_fixture->accessToken,
        R"({"title":"Later","start_local":"2026-07-10T09:00:00","end_local":"2026-07-10T10:00:00"})");
    createEvent(g_fixture->accessToken,
        R"({"title":"Earlier","start_local":"2026-07-01T09:00:00","end_local":"2026-07-01T10:00:00"})");

    auto resp = send_request(authRequest("GET", "/api/v1/events", g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["events"].is_array());
    REQUIRE(j["events"].size() >= 2);
    // Ascending by start_utc.
    std::string prev;
    for (const auto& e : j["events"]) {
        std::string cur = e["start_utc"].get<std::string>();
        if (!prev.empty()) CHECK(prev <= cur);
        prev = cur;
    }
}

TEST_CASE("Event: cursor pagination", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    for (int i = 1; i <= 3; ++i) {
        std::string d = i < 10 ? "0" + std::to_string(i) : std::to_string(i);
        std::string body = R"({"title":"P)" + std::to_string(i) +
            R"(","start_local":"2026-08-)" + d + R"(T09:00:00",)" +
            R"("end_local":"2026-08-)" + d + R"(T10:00:00"})";
        REQUIRE(createEvent(g_fixture->accessToken, body) > 0);
    }

    auto resp1 = send_request(authRequest("GET", "/api/v1/events?limit=1", g_fixture->accessToken));
    REQUIRE(get_status(resp1) == 200);
    auto j1 = forge::Json::parse(get_body(resp1));
    CHECK(j1["events"].size() == 1);
    CHECK(j1["has_more"].get<bool>() == true);
    REQUIRE(j1.contains("next_cursor"));

    // URL-encode '+' (offset) and any space in the cursor.
    std::string cursor = j1["next_cursor"].get<std::string>();
    std::string encoded;
    for (char c : cursor) {
        if (c == '+') encoded += "%2B";
        else if (c == ' ') encoded += "%20";
        else encoded += c;
    }
    auto resp2 = send_request(authRequest("GET", "/api/v1/events?limit=1&cursor=" + encoded,
                                          g_fixture->accessToken));
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    REQUIRE(j2["events"].size() == 1);
    // Page 2's event differs from page 1's.
    CHECK(j2["events"][0]["id"].get<int>() != j1["events"][0]["id"].get<int>());
}

TEST_CASE("Event: get foreign and missing", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Owned","start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00"})");
    REQUIRE(id > 0);

    auto owned = send_request(authRequest("GET", "/api/v1/events/" + std::to_string(id),
                                          g_fixture->accessToken));
    CHECK(get_status(owned) == 200);

    auto missing = send_request(authRequest("GET", "/api/v1/events/99999999", g_fixture->accessToken));
    CHECK(get_status(missing) == 404);

    auto foreign = send_request(authRequest("GET", "/api/v1/events/" + std::to_string(id),
                                            g_fixture->accessToken2));
    CHECK(get_status(foreign) == 403);
}

TEST_CASE("Event: update recomputes start_utc and rejects foreign", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Mut","start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);

    // Change start + timezone → start_utc must reflect the new tz offset.
    auto upd = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id),
        g_fixture->accessToken,
        R"({"start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00",)"
        R"("timezone":"America/New_York"})"));
    REQUIRE(get_status(upd) == 200);
    auto j = forge::Json::parse(get_body(upd));
    // 09:00 EDT (UTC-4) → 13:00Z.
    CHECK(j["start_utc"].get<std::string>().rfind("2026-06-01T13:00:00", 0) == 0);

    auto foreign = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id),
        g_fixture->accessToken2, R"({"title":"Hacked"})"));
    CHECK(get_status(foreign) == 403);
}

TEST_CASE("Event: delete then get is 404", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Del","start_local":"2026-06-01T09:00:00","end_local":"2026-06-01T10:00:00"})");
    REQUIRE(id > 0);

    auto del = send_request(authRequest("DELETE", "/api/v1/events/" + std::to_string(id),
                                        g_fixture->accessToken));
    CHECK(get_status(del) == 204);
    auto getResp = send_request(authRequest("GET", "/api/v1/events/" + std::to_string(id),
                                            g_fixture->accessToken));
    CHECK(get_status(getResp) == 404);
}

TEST_CASE("Event: instances single in and out of window", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"One","start_local":"2026-09-15T09:00:00","end_local":"2026-09-15T10:00:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);

    auto in = send_request(authRequest("GET",
        "/api/v1/events/instances?from=2026-09-01T00:00:00Z&to=2026-09-30T00:00:00Z",
        g_fixture->accessToken));
    REQUIRE(get_status(in) == 200);
    auto jin = forge::Json::parse(get_body(in));
    bool found = false;
    for (const auto& inst : jin["instances"]) {
        if (inst["event_id"].get<int>() == id) {
            found = true;
            CHECK(inst["start_utc"].get<std::string>().rfind("2026-09-15T09:00:00", 0) == 0);
            CHECK(inst["end_utc"].get<std::string>().rfind("2026-09-15T10:00:00", 0) == 0);
        }
    }
    CHECK(found);

    auto out = send_request(authRequest("GET",
        "/api/v1/events/instances?from=2026-10-01T00:00:00Z&to=2026-10-31T00:00:00Z",
        g_fixture->accessToken));
    REQUIRE(get_status(out) == 200);
    auto jout = forge::Json::parse(get_body(out));
    for (const auto& inst : jout["instances"]) {
        CHECK(inst["event_id"].get<int>() != id);
    }
}

TEST_CASE("Event: instances expand weekly across DST boundary", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"DST","start_local":"2026-03-02T09:00:00","end_local":"2026-03-02T09:30:00",)"
        R"("timezone":"America/New_York","rrule":"FREQ=WEEKLY;BYDAY=MO;COUNT=4"})");
    REQUIRE(id > 0);

    auto resp = send_request(authRequest("GET",
        "/api/v1/events/instances?from=2026-03-01T00:00:00Z&to=2026-03-31T00:00:00Z",
        g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));

    std::string mar2, mar9;
    int n = 0;
    for (const auto& inst : j["instances"]) {
        if (inst["event_id"].get<int>() != id) continue;
        ++n;
        std::string s = inst["start_utc"].get<std::string>();
        if (s.rfind("2026-03-02", 0) == 0) mar2 = s;
        if (s.rfind("2026-03-09", 0) == 0) mar9 = s;
    }
    CHECK(n == 4); // Mar 2, 9, 16, 23
    // Spring-forward is 2026-03-08: Mar 2 is EST (UTC-5) → 14:00Z; Mar 9 is EDT (UTC-4) → 13:00Z.
    REQUIRE_FALSE(mar2.empty());
    REQUIRE_FALSE(mar9.empty());
    CHECK(mar2.rfind("2026-03-02T14:00:00", 0) == 0);
    CHECK(mar9.rfind("2026-03-09T13:00:00", 0) == 0);
}

TEST_CASE("Event: instances bad-window and auth errors", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Missing from/to.
    auto missing = send_request(authRequest("GET", "/api/v1/events/instances",
                                            g_fixture->accessToken));
    CHECK(get_status(missing) == 400);

    // Window too large (> 366 days).
    auto big = send_request(authRequest("GET",
        "/api/v1/events/instances?from=2026-01-01T00:00:00Z&to=2027-06-01T00:00:00Z",
        g_fixture->accessToken));
    CHECK(get_status(big) == 400);

    // No auth.
    std::string noAuth = "GET /api/v1/events/instances?from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z"
                         " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    CHECK(get_status(send_request(noAuth)) == 401);
}

TEST_CASE("Event: instances cap sets truncated flag", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Daily","start_local":"2026-11-01T09:00:00","end_local":"2026-11-01T09:30:00",)"
        R"("timezone":"UTC","rrule":"FREQ=DAILY"})");
    REQUIRE(id > 0);

    auto resp = send_request(authRequest("GET",
        "/api/v1/events/instances?from=2026-11-01T00:00:00Z&to=2026-11-30T00:00:00Z&limit=5",
        g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["instances"].size() == 5);
    CHECK(j["truncated"].get<bool>() == true);
}

TEST_CASE("Event: endpoints require authentication", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string getReq = "GET /api/v1/events HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    CHECK(get_status(send_request(getReq)) == 401);
}

// AC-151: two users never see each other's events, in the list, the instances
// window (Calendar page, calendar widget, My day) or by id.
TEST_CASE("Event: two users never see each other's events (AC-151)", "[event_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    int mine = createEvent(g_fixture->accessToken,
        R"({"title":"AC151 first user","start_local":"2026-08-20T09:00:00","end_local":"2026-08-20T10:00:00","timezone":"UTC"})");
    int theirs = createEvent(g_fixture->accessToken2,
        R"({"title":"AC151 second user","start_local":"2026-08-20T11:00:00","end_local":"2026-08-20T12:00:00","timezone":"UTC"})");
    REQUIRE(mine > 0);
    REQUIRE(theirs > 0);

    auto idsIn = [](const std::string& resp, const char* field, const char* idKey) {
        std::vector<int> ids;
        auto j = forge::Json::parse(get_body(resp));
        for (const auto& e : j[field]) ids.push_back(e[idKey].get<int>());
        return ids;
    };
    auto has = [](const std::vector<int>& v, int id) { return std::find(v.begin(), v.end(), id) != v.end(); };
    const std::string window = "/api/v1/events/instances?from=2026-08-20T00:00:00Z&to=2026-08-22T00:00:00Z";

    for (int pass = 0; pass < 2; ++pass) {
        const std::string& token = pass == 0 ? g_fixture->accessToken : g_fixture->accessToken2;
        int own = pass == 0 ? mine : theirs;
        int other = pass == 0 ? theirs : mine;

        auto inst = send_request(authRequest("GET", window, token));
        REQUIRE(get_status(inst) == 200);
        auto instIds = idsIn(inst, "instances", "event_id");
        CHECK(has(instIds, own));
        CHECK_FALSE(has(instIds, other));

        auto list = send_request(authRequest("GET", "/api/v1/events?limit=100", token));
        REQUIRE(get_status(list) == 200);
        CHECK_FALSE(has(idsIn(list, "events", "id"), other));

        auto byId = send_request(authRequest("GET", "/api/v1/events/" + std::to_string(other), token));
        CHECK(get_status(byId) != 200);
    }
}
