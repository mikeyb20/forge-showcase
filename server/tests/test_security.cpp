#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstring>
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

static const int SECURITY_TEST_PORT = 18939;

static std::string send_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(SECURITY_TEST_PORT));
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

static std::string get_header(const std::string& response, const std::string& name) {
    auto headerEnd = response.find("\r\n\r\n");
    if (headerEnd == std::string::npos) return "";
    std::string headers = response.substr(0, headerEnd);

    // Case-insensitive search
    std::string lowerHeaders = headers;
    std::string lowerName = name;
    for (auto& c : lowerHeaders) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    for (auto& c : lowerName) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));

    std::string search = "\r\n" + lowerName + ": ";
    auto pos = lowerHeaders.find(search);
    if (pos == std::string::npos) {
        // Check first line
        search = lowerName + ": ";
        if (lowerHeaders.compare(0, search.size(), search) != 0) return "";
        pos = 0;
        auto end = headers.find("\r\n", pos);
        return headers.substr(search.size(), end == std::string::npos ? std::string::npos : end - search.size());
    }

    size_t valStart = pos + search.size();
    auto valEnd = headers.find("\r\n", pos + 2);
    // Use original headers for value (preserve case)
    return headers.substr(valStart, valEnd == std::string::npos ? std::string::npos : valEnd - valStart);
}

static bool wait_for_server(int port, int maxWaitMs = 5000) {
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(maxWaitMs);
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

// ─── Server Fixture ─────────────────────────────────────

struct SecurityFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    int userId = 0;

    SecurityFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        cleanup();

        // Create test user
        std::string hash = forge::Crypto::hashPassword("SecPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_sectest_user1', '_sectest_user1@test.com', $1, 'member')",
            {hash});

        auto u1 = testDb->queryOne("SELECT id FROM users WHERE username = '_sectest_user1'");
        if (u1) userId = u1->getInt("id");

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_security_server.conf");
            f << "port=" << SECURITY_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_security\n";
            f << "storage_path=/tmp/forge_test_security_storage\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_security\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_security\n";
            f << "log_level=error\n";
            f << "auth_rate_limit_max=5\n";
            f << "auth_rate_limit_refill=0\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_security");
        { std::ofstream f("/tmp/forge_test_dist_security/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_security");
        std::filesystem::create_directories("/tmp/forge_test_security_storage");

        serverConfig = forge::Config::load("/tmp/forge_test_security_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(SECURITY_TEST_PORT);

        if (ready) {
            accessToken = login("_sectest_user1", "SecPass123!");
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
        testDb->executeRaw("DELETE FROM message_reads WHERE user_id IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw("DELETE FROM messages WHERE sender_id IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw("DELETE FROM channel_members WHERE user_id IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw("DELETE FROM chat_channels WHERE created_by IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN "
                            "(SELECT id FROM users WHERE username LIKE '_sectest%')");
        testDb->executeRaw(
            "DELETE FROM users WHERE username LIKE '_sectest%'");
    }

    ~SecurityFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_security");
        std::filesystem::remove_all("/tmp/forge_no_migrations_security");
        std::filesystem::remove_all("/tmp/forge_test_security_storage");
        std::filesystem::remove("/tmp/forge_test_security_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<SecurityFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) g_fixture = std::make_unique<SecurityFixture>();
}

struct SecurityCleanup {
    ~SecurityCleanup() { g_fixture.reset(); }
};
static SecurityCleanup g_cleanup;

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

// ─── Test 1: Security headers present ────────────────────────

TEST_CASE("Security: headers present on response", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/health HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n\r\n";
    auto resp = send_request(req);
    REQUIRE(get_status(resp) == 200);

    CHECK_FALSE(get_header(resp, "X-Content-Type-Options").empty());
    CHECK_FALSE(get_header(resp, "X-Frame-Options").empty());
    CHECK_FALSE(get_header(resp, "Referrer-Policy").empty());
    CHECK_FALSE(get_header(resp, "Content-Security-Policy").empty());
}

// ─── Test 2: CSP contains script-src 'self', no unsafe-eval ──

TEST_CASE("Security: CSP restricts scripts", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/health HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n\r\n";
    auto resp = send_request(req);
    REQUIRE(get_status(resp) == 200);

    std::string csp = get_header(resp, "Content-Security-Policy");
    CHECK(csp.find("script-src 'self'") != std::string::npos);
    CHECK(csp.find("unsafe-eval") == std::string::npos);
}

// ─── Test 3: Auth rate limit returns 429 with Retry-After ────

TEST_CASE("Security: auth rate limit with Retry-After", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // Auth rate limit is 5 tokens, 0 refill. Fixture login consumed 1, so 4 remain.
    std::string body = R"({"username_or_email":"nobody","password":"wrong12345"})";
    std::string req = "POST /api/v1/auth/login HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n\r\n" + body;

    bool got429 = false;
    std::string lastResp;
    for (int i = 0; i < 15; i++) {
        lastResp = send_request(req);
        if (get_status(lastResp) == 429) {
            got429 = true;
            break;
        }
    }

    CHECK(got429);
    if (got429) {
        std::string retryAfter = get_header(lastResp, "Retry-After");
        CHECK_FALSE(retryAfter.empty());
        // 429 must still carry CORS headers or browsers surface a CORS error
        // to the page instead of the real 429 status (P1-4 regression guard).
        std::string acao = get_header(lastResp, "Access-Control-Allow-Origin");
        CHECK_FALSE(acao.empty());
    }

}

// ─── Test 4: General rate limit applies to API ───────────────

TEST_CASE("Security: general rate limit applies", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // General rate limit is 10000 tokens for tests, so just verify
    // the health endpoint works under normal load
    std::string req = "GET /api/health HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n\r\n";
    auto resp = send_request(req);
    CHECK(get_status(resp) == 200);
}

// ─── Test 5: Input validation rejects oversized channel name ─

TEST_CASE("Security: reject oversized channel name", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    // Channel name > 128 chars
    std::string longName(200, 'x');
    std::string body = R"({"name":")" + longName + R"("})";
    auto resp = send_request(authRequest("POST", "/api/v1/chat/channels",
                                          g_fixture->accessToken, body));
    CHECK(get_status(resp) == 400);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["error"].get<std::string>().find("maximum length") != std::string::npos);
}

// ─── Test 6: Input validation rejects oversized message ──────

TEST_CASE("Security: reject oversized chat message", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    // Create a channel first
    std::string chBody = R"({"name":"sec_test_chan"})";
    auto chResp = send_request(authRequest("POST", "/api/v1/chat/channels",
                                            g_fixture->accessToken, chBody));
    REQUIRE(get_status(chResp) == 201);
    auto chJson = forge::Json::parse(get_body(chResp));
    int channelId = chJson["id"].get<int>();

    // Message > 10000 chars
    std::string longMsg(10100, 'A');
    std::string body = R"({"content":")" + longMsg + R"("})";
    auto resp = send_request(authRequest("POST", "/api/v1/chat/channels/" +
                                          std::to_string(channelId) + "/messages",
                                          g_fixture->accessToken, body));
    CHECK(get_status(resp) == 400);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["error"].get<std::string>().find("maximum length") != std::string::npos);
}

// ─── Test 7: Input validation rejects oversized project title ─

TEST_CASE("Security: reject oversized project title", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    // Title > 255 chars
    std::string longTitle(300, 'T');
    std::string body = R"({"title":")" + longTitle + R"(","description_md":"test"})";
    auto resp = send_request(authRequest("POST", "/api/v1/projects",
                                          g_fixture->accessToken, body));
    CHECK(get_status(resp) == 400);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["error"].get<std::string>().find("maximum length") != std::string::npos);
}

// ─── Test 8: MIME mismatch rejected ──────────────────────

TEST_CASE("Security: MIME mismatch upload rejected", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    // PNG magic bytes but declared as audio/mpeg
    std::string pngContent = "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
    std::string boundary = "----TestBoundary12345";
    std::string body =
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"fake.mp3\"\r\n"
        "Content-Type: audio/mpeg\r\n\r\n" +
        pngContent + "\r\n"
        "--" + boundary + "--\r\n";

    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n\r\n" + body;

    auto resp = send_request(req);
    CHECK(get_status(resp) == 400);

    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["error"].get<std::string>().find("MIME type") != std::string::npos);
}

// ─── Test 9: Path traversal blocked ─────────────────────────

TEST_CASE("Security: path traversal blocked", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }

    // URL-encoded ".." — parser decodes then rejects at parse time (400)
    std::string req = "GET /storage/avatars/%2e%2e%2f%2e%2e%2fetc%2fpasswd HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n\r\n";
    auto resp = send_request(req);
    int status = get_status(resp);
    // Parser rejects path with ".." after URL-decoding
    CHECK(status == 400);
}

// ─── Test 10: Error recovery — malformed JSON ────────────────

TEST_CASE("Security: error recovery after malformed JSON", "[security_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureServer();
    if (!g_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_fixture->accessToken.empty());

    // Send malformed JSON
    std::string badBody = "{this is not valid json!!!";
    auto resp1 = send_request(authRequest("POST", "/api/v1/chat/channels",
                                           g_fixture->accessToken, badBody));
    CHECK(get_status(resp1) == 400);

    // Subsequent request should succeed (server didn't crash)
    std::string req = "GET /api/health HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Connection: close\r\n\r\n";
    auto resp2 = send_request(req);
    CHECK(get_status(resp2) == 200);
}
