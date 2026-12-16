#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <ctime>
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
#include "services/EventService.h"
#include "services/NotificationService.h"
#include "services/ReminderService.h"
#include "services/SchedulerService.h"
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

static const int REMINDER_TEST_PORT = 18948;

// UTC calendar date `days` from today as "YYYY-MM-DD". Event times are built from this so
// "future" events stay in the future no matter when the suite runs.
static std::string dayFromNow(int days) {
    auto t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now() +
                                                  std::chrono::hours(24 * days));
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[11];
    std::strftime(buf, sizeof buf, "%Y-%m-%d", &tm);
    return buf;
}

// True once the full HTTP response body has arrived (per Content-Length), or when there is no
// Content-Length (nothing more to wait for).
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
    if (clPos == std::string::npos) return true;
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
    addr.sin_port = htons(static_cast<uint16_t>(REMINDER_TEST_PORT));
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

struct ReminderFixture {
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

    ReminderFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "3");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        std::string hash = forge::Crypto::hashPassword("RemPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_remtest_user1', '_remtest_user1@test.com', $1, 'member')",
            {hash});
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_remtest_user2', '_remtest_user2@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_remtest_user1'");
        auto u2 = testDb->queryOne("SELECT id FROM users WHERE username = '_remtest_user2'");
        if (u1) userId = u1->getInt("id");
        if (u2) userId2 = u2->getInt("id");

        {
            std::ofstream f("/tmp/forge_test_reminder_server.conf");
            f << "port=" << REMINDER_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_reminder\n";
            f << "storage_path=/tmp/forge_test_reminder_storage\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=3\n";
            f << "jwt_secret=test_jwt_secret_reminder\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_reminder\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
            // Huge scheduler tick so the worker never claims our future-dated jobs mid-test.
            f << "scheduler_tick_seconds=86400\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_reminder");
        { std::ofstream f("/tmp/forge_test_dist_reminder/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_reminder");
        std::filesystem::create_directories("/tmp/forge_test_reminder_storage");

        serverConfig = forge::Config::load("/tmp/forge_test_reminder_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(REMINDER_TEST_PORT);
        if (ready) {
            accessToken = login("_remtest_user1", "RemPass123!");
            accessToken2 = login("_remtest_user2", "RemPass123!");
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
        testDb->executeRaw(
            "DELETE FROM scheduled_jobs WHERE job_type = 'event_reminder' AND "
            "(payload->>'user_id')::int IN (SELECT id FROM users WHERE username LIKE '_remtest%')");
        testDb->executeRaw("DELETE FROM notifications WHERE user_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_remtest%')");
        testDb->executeRaw("DELETE FROM events WHERE owner_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_remtest%')"); // cascades reminders
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN "
                           "(SELECT id FROM users WHERE username LIKE '_remtest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_remtest%'");
    }

    ~ReminderFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_reminder");
        std::filesystem::remove_all("/tmp/forge_no_migrations_reminder");
        std::filesystem::remove_all("/tmp/forge_test_reminder_storage");
        std::filesystem::remove("/tmp/forge_test_reminder_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<ReminderFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<ReminderFixture>();
}

struct ReminderCleanup {
    ~ReminderCleanup() { g_fixture.reset(); }
};
static ReminderCleanup g_cleanup;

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

// Count pending reminder jobs for an event (via the JSONB payload event_id).
static int pendingJobCount(forge::Database& db, int eventId) {
    auto row = db.queryOne(
        "SELECT count(*) AS n FROM scheduled_jobs WHERE job_type = 'event_reminder' "
        "AND status = 'pending' AND (payload->>'event_id')::int = $1",
        {std::to_string(eventId)});
    return row ? row->getInt("n") : -1;
}

static int reminderRowCount(forge::Database& db, int eventId) {
    auto row = db.queryOne("SELECT count(*) AS n FROM event_reminders WHERE event_id = $1",
                           {std::to_string(eventId)});
    return row ? row->getInt("n") : -1;
}

static int notificationCount(forge::Database& db, int userId, const std::string& type) {
    auto row = db.queryOne("SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND type = $2",
                           {std::to_string(userId), type});
    return row ? row->getInt("n") : -1;
}

// ─── normalizeOffsets unit tests ─────────────────────────────

TEST_CASE("reminders: normalizeOffsets valid sorts", "[reminders]") {
    auto r = forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":[1440,10]})"));
    REQUIRE(r.isOk());
    std::vector<int> expected = {10, 1440};
    CHECK(r.value() == expected);
}

TEST_CASE("reminders: normalizeOffsets dedupes", "[reminders]") {
    auto r = forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":[10,10,0]})"));
    REQUIRE(r.isOk());
    std::vector<int> expected = {0, 10};
    CHECK(r.value() == expected);
}

TEST_CASE("reminders: normalizeOffsets missing/!array errors", "[reminders]") {
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({})")).isErr());
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":5})")).isErr());
}

TEST_CASE("reminders: normalizeOffsets negative errors", "[reminders]") {
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":[-5]})")).isErr());
}

TEST_CASE("reminders: normalizeOffsets range boundaries", "[reminders]") {
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":[40321]})")).isErr());
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":[40320]})")).isOk());
}

TEST_CASE("reminders: normalizeOffsets too many errors", "[reminders]") {
    auto r = forge::ReminderService::normalizeOffsets(
        forge::Json::parse(R"({"offsets":[1,2,3,4,5,6]})"));
    CHECK(r.isErr());
}

TEST_CASE("reminders: normalizeOffsets non-integer errors", "[reminders]") {
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":[10.5]})")).isErr());
    CHECK(forge::ReminderService::normalizeOffsets(forge::Json::parse(R"({"offsets":["x"]})")).isErr());
}

// ─── REST integration ────────────────────────────────────────

TEST_CASE("reminders: set on single future event schedules job", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Standup","start_local":")" + dayFromNow(30) + R"(T09:00:00","end_local":")" + dayFromNow(30) + R"(T09:15:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);

    auto resp = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[10,1440]})"));
    REQUIRE(get_status(resp) == 200);

    CHECK(reminderRowCount(*g_fixture->testDb, id) == 2);
    CHECK(pendingJobCount(*g_fixture->testDb, id) == 2);

    // run_at must equal occurrence start_utc − offset for the 10-minute reminder.
    auto chk = g_fixture->testDb->queryOne(
        "SELECT bool_and(run_at = (SELECT start_utc FROM events WHERE id=$1) "
        "  - make_interval(mins => (j.payload->>'reminder_id')::int * 0 + 10)) AS ok10 "
        "FROM scheduled_jobs j WHERE job_type='event_reminder' AND (payload->>'event_id')::int=$1 "
        "  AND run_at = (SELECT start_utc FROM events WHERE id=$1) - make_interval(mins => 10)",
        {std::to_string(id)});
    REQUIRE(chk);
    CHECK(chk->getBool("ok10"));
}

TEST_CASE("reminders: get echoes set ascending", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"E","start_local":")" + dayFromNow(31) + R"(T09:00:00","end_local":")" + dayFromNow(31) + R"(T10:00:00"})");
    REQUIRE(id > 0);
    send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[1440,10]})"));

    auto resp = send_request(authRequest("GET", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken));
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["offsets"].is_array());
    REQUIRE(j["offsets"].size() == 2);
    CHECK(j["offsets"][0].get<int>() == 10);
    CHECK(j["offsets"][1].get<int>() == 1440);
}

TEST_CASE("reminders: set replaces prior set", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"E","start_local":")" + dayFromNow(32) + R"(T09:00:00","end_local":")" + dayFromNow(32) + R"(T10:00:00"})");
    REQUIRE(id > 0);
    send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[10]})"));
    send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[30]})"));

    CHECK(reminderRowCount(*g_fixture->testDb, id) == 1);
    auto resp = send_request(authRequest("GET", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken));
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["offsets"].size() == 1);
    CHECK(j["offsets"][0].get<int>() == 30);
}

TEST_CASE("reminders: set empty clears", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"E","start_local":")" + dayFromNow(33) + R"(T09:00:00","end_local":")" + dayFromNow(33) + R"(T10:00:00"})");
    REQUIRE(id > 0);
    send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[10]})"));
    auto resp = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[]})"));
    REQUIRE(get_status(resp) == 200);
    CHECK(reminderRowCount(*g_fixture->testDb, id) == 0);
}

TEST_CASE("reminders: foreign and missing event errors", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken2.empty());

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Owned","start_local":")" + dayFromNow(34) + R"(T09:00:00","end_local":")" + dayFromNow(34) + R"(T10:00:00"})");
    REQUIRE(id > 0);

    auto foreignGet = send_request(authRequest("GET",
        "/api/v1/events/" + std::to_string(id) + "/reminders", g_fixture->accessToken2));
    CHECK(get_status(foreignGet) == 403);
    auto foreignSet = send_request(authRequest("PUT",
        "/api/v1/events/" + std::to_string(id) + "/reminders", g_fixture->accessToken2,
        R"({"offsets":[10]})"));
    CHECK(get_status(foreignSet) == 403);

    auto missingGet = send_request(authRequest("GET", "/api/v1/events/99999999/reminders",
        g_fixture->accessToken));
    CHECK(get_status(missingGet) == 404);
}

TEST_CASE("reminders: invalid offsets rejected", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"E","start_local":")" + dayFromNow(35) + R"(T09:00:00","end_local":")" + dayFromNow(35) + R"(T10:00:00"})");
    REQUIRE(id > 0);
    auto resp = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[99999]})"));
    CHECK(get_status(resp) == 400);
}

TEST_CASE("reminders: past single event schedules no job", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Past","start_local":"2020-01-01T09:00:00","end_local":"2020-01-01T10:00:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);
    auto resp = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[10]})"));
    REQUIRE(get_status(resp) == 200);
    CHECK(reminderRowCount(*g_fixture->testDb, id) == 1); // row persisted
    CHECK(pendingJobCount(*g_fixture->testDb, id) == 0);   // but nothing upcoming → no job
}

TEST_CASE("reminders: event time edit reschedules job", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Move","start_local":")" + dayFromNow(40) + R"(T09:00:00","end_local":")" + dayFromNow(40) + R"(T10:00:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);
    send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id) + "/reminders",
        g_fixture->accessToken, R"({"offsets":[10]})"));

    auto before = g_fixture->testDb->queryOne(
        "SELECT run_at::text AS t FROM scheduled_jobs WHERE job_type='event_reminder' "
        "AND (payload->>'event_id')::int=$1", {std::to_string(id)});
    REQUIRE(before);

    // Move the event a month later via PUT → hook re-arms the pending job.
    auto upd = send_request(authRequest("PUT", "/api/v1/events/" + std::to_string(id),
        g_fixture->accessToken,
        R"({"start_local":")" + dayFromNow(70) + R"(T09:00:00","end_local":")" + dayFromNow(70) + R"(T10:00:00","timezone":"UTC"})"));
    REQUIRE(get_status(upd) == 200);

    CHECK(pendingJobCount(*g_fixture->testDb, id) == 1); // still exactly one (dedupe update)
    auto after = g_fixture->testDb->queryOne(
        "SELECT run_at::text AS t FROM scheduled_jobs WHERE job_type='event_reminder' "
        "AND (payload->>'event_id')::int=$1", {std::to_string(id)});
    REQUIRE(after);
    CHECK(after->get("t") != before->get("t")); // run_at moved
}

TEST_CASE("reminders: endpoints require authentication", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string getReq = "GET /api/v1/events/1/reminders HTTP/1.1\r\nHost: localhost\r\n"
                         "Connection: close\r\n\r\n";
    CHECK(get_status(send_request(getReq)) == 401);
}

// ─── Direct handler tests (worker-thread path, deterministic) ─

// Build a standalone ReminderService bundle sharing the fixture's test DB. No push service is
// set, so createScheduled inserts the notification row and skips the push. SchedulerService is
// never started, so no background thread interferes.
struct DirectReminderBundle {
    forge::NotificationService notif;
    forge::EventService events;
    forge::SchedulerService scheduler;
    forge::ReminderService reminders;
    explicit DirectReminderBundle(forge::Database& db)
        : notif(db), events(db), scheduler(db, 86400, 50, 60), reminders(db, scheduler, notif, events) {}
};

static int insertReminder(forge::Database& db, int eventId, int offsetMinutes) {
    auto row = db.queryOne(
        "INSERT INTO event_reminders (event_id, offset_minutes) VALUES ($1, $2) RETURNING id",
        {std::to_string(eventId), std::to_string(offsetMinutes)});
    return row ? row->getInt("id") : -1;
}

static forge::JsonValue reminderPayload(int eventId, int reminderId, int userId) {
    forge::JsonValue p;
    p["event_id"] = eventId;
    p["reminder_id"] = reminderId;
    p["user_id"] = userId;
    p["occurrence_utc"] = "";
    return p;
}

TEST_CASE("reminders: handler delivers a notification", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Deliver","start_local":")" + dayFromNow(41) + R"(T09:00:00","end_local":")" + dayFromNow(41) + R"(T10:00:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);
    int rid = insertReminder(*g_fixture->testDb, id, 10);
    REQUIRE(rid > 0);

    int before = notificationCount(*g_fixture->testDb, g_fixture->userId, "event_reminder");
    DirectReminderBundle bundle(*g_fixture->testDb);
    auto r = bundle.reminders.handleReminderJob(reminderPayload(id, rid, g_fixture->userId));
    CHECK(r.isOk());
    CHECK(notificationCount(*g_fixture->testDb, g_fixture->userId, "event_reminder") == before + 1);

    auto row = g_fixture->testDb->queryOne(
        "SELECT target_url FROM notifications WHERE user_id=$1 AND type='event_reminder' "
        "ORDER BY id DESC LIMIT 1", {std::to_string(g_fixture->userId)});
    REQUIRE(row);
    CHECK(row->get("target_url") == "/events/" + std::to_string(id));
}

TEST_CASE("reminders: handler no-op when event deleted", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Gone","start_local":")" + dayFromNow(42) + R"(T09:00:00","end_local":")" + dayFromNow(42) + R"(T10:00:00"})");
    REQUIRE(id > 0);
    int rid = insertReminder(*g_fixture->testDb, id, 10);
    REQUIRE(rid > 0);
    g_fixture->testDb->execute("DELETE FROM events WHERE id=$1", {std::to_string(id)});

    int before = notificationCount(*g_fixture->testDb, g_fixture->userId, "event_reminder");
    DirectReminderBundle bundle(*g_fixture->testDb);
    auto r = bundle.reminders.handleReminderJob(reminderPayload(id, rid, g_fixture->userId));
    CHECK(r.isOk());
    CHECK(notificationCount(*g_fixture->testDb, g_fixture->userId, "event_reminder") == before);
}

TEST_CASE("reminders: handler no-op when reminder removed", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"NoRem","start_local":")" + dayFromNow(43) + R"(T09:00:00","end_local":")" + dayFromNow(43) + R"(T10:00:00"})");
    REQUIRE(id > 0);
    int rid = insertReminder(*g_fixture->testDb, id, 10);
    REQUIRE(rid > 0);
    g_fixture->testDb->execute("DELETE FROM event_reminders WHERE id=$1", {std::to_string(rid)});

    int before = notificationCount(*g_fixture->testDb, g_fixture->userId, "event_reminder");
    DirectReminderBundle bundle(*g_fixture->testDb);
    auto r = bundle.reminders.handleReminderJob(reminderPayload(id, rid, g_fixture->userId));
    CHECK(r.isOk());
    CHECK(notificationCount(*g_fixture->testDb, g_fixture->userId, "event_reminder") == before);
}

TEST_CASE("reminders: recurring event re-arms next occurrence", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Weekly event whose DTSTART is two weeks back so a future occurrence still exists.
    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Weekly","start_local":")" + dayFromNow(-14) + R"(T09:00:00","end_local":")" + dayFromNow(-14) + R"(T09:30:00",)"
        R"("timezone":"UTC","rrule":"FREQ=WEEKLY"})");
    REQUIRE(id > 0);
    int rid = insertReminder(*g_fixture->testDb, id, 10);
    REQUIRE(rid > 0);
    CHECK(pendingJobCount(*g_fixture->testDb, id) == 0); // nothing scheduled yet

    DirectReminderBundle bundle(*g_fixture->testDb);
    auto r = bundle.reminders.handleReminderJob(reminderPayload(id, rid, g_fixture->userId));
    CHECK(r.isOk());
    // Recurring → re-armed: exactly one pending future job for this reminder.
    CHECK(pendingJobCount(*g_fixture->testDb, id) == 1);
    auto fut = g_fixture->testDb->queryOne(
        "SELECT (run_at > NOW()) AS future FROM scheduled_jobs WHERE job_type='event_reminder' "
        "AND status='pending' AND (payload->>'event_id')::int=$1", {std::to_string(id)});
    REQUIRE(fut);
    CHECK(fut->getBool("future"));
}

TEST_CASE("reminders: single event does not re-arm", "[reminders]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    int id = createEvent(g_fixture->accessToken,
        R"({"title":"Once","start_local":")" + dayFromNow(45) + R"(T09:00:00","end_local":")" + dayFromNow(45) + R"(T10:00:00",)"
        R"("timezone":"UTC"})");
    REQUIRE(id > 0);
    int rid = insertReminder(*g_fixture->testDb, id, 10);
    REQUIRE(rid > 0);

    DirectReminderBundle bundle(*g_fixture->testDb);
    auto r = bundle.reminders.handleReminderJob(reminderPayload(id, rid, g_fixture->userId));
    CHECK(r.isOk());
    CHECK(pendingJobCount(*g_fixture->testDb, id) == 0); // single → no new job
}
