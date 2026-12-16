#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

#include <arpa/inet.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/Server.h"
#include "util/Config.h"
#include "util/Logger.h"

#include "http_test_helpers.h"
#include "test_ports.h"

using namespace forge::test;

// ─── Fixture ────────────────────────────────────────────────

struct ServerFixture {
    forge::Config config;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;

    ServerFixture() {
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        {
            std::ofstream f("/tmp/forge_test_server.conf");
            f << "port=18923\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=2\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist\n";
            f << "downloads_path=/tmp/forge_test_downloads\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist");
        {
            std::ofstream f("/tmp/forge_test_dist/index.html");
            f << "<html><body>Forge Test Index</body></html>";
        }
        {
            std::ofstream f("/tmp/forge_test_dist/style.css");
            f << "body{margin:0}";
        }
        // Phone APK download folder: two builds, the newer one last-written.
        std::filesystem::create_directories("/tmp/forge_test_downloads/sub");
        {
            std::ofstream f("/tmp/forge_test_downloads/forge-aaaaaaa.apk");
            f << "old-apk";
        }
        {
            std::ofstream f("/tmp/forge_test_downloads/forge-bbbbbbb.apk");
            f << "new-apk";
        }
        {
            std::ofstream f("/tmp/forge_test_downloads/.hidden");
            f << "secret";
        }
        std::filesystem::last_write_time("/tmp/forge_test_downloads/forge-aaaaaaa.apk",
            std::filesystem::file_time_type::clock::now() - std::chrono::hours(24));

        config = forge::Config::load("/tmp/forge_test_server.conf");
        server = std::make_unique<forge::Server>(config);
        serverThread = std::thread([this]() { server->run(); });

        if (!wait_for_server(SERVER_TEST_PORT)) {
            throw std::runtime_error("Server failed to start");
        }
    }

    ~ServerFixture() {
        server->shutdown();
        serverThread.join();
        std::filesystem::remove_all("/tmp/forge_test_dist");
        std::filesystem::remove_all("/tmp/forge_test_downloads");
        std::filesystem::remove("/tmp/forge_test_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

// Use a single shared fixture to avoid port conflicts
static std::unique_ptr<ServerFixture> g_fixture;

static void ensureServer() {
    if (!g_fixture) {
        g_fixture = std::make_unique<ServerFixture>();
    }
}

// Clean up at program exit
struct FixtureCleanup {
    ~FixtureCleanup() { g_fixture.reset(); }
};
static FixtureCleanup g_cleanup;

// ─── Tests ──────────────────────────────────────────────────

TEST_CASE("Integration: health endpoint", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    // This server has no database: health says so with 503 (E7).
    REQUIRE(get_response_status(resp) == 503);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("\"status\":\"degraded\"") != std::string::npos);
    REQUIRE(body.find("\"database\":\"error\"") != std::string::npos);
}

TEST_CASE("Integration: API not found", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /api/nonexistent HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 404);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("\"error\"") != std::string::npos);
}

TEST_CASE("Integration: root serves index.html", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("Forge Test Index") != std::string::npos);
}

TEST_CASE("Integration: static file serving", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /style.css HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    REQUIRE(resp.find("text/css") != std::string::npos);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("body{margin:0}") != std::string::npos);
}

TEST_CASE("Integration: SPA fallback", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /no/such/path HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("Forge Test Index") != std::string::npos);
}

TEST_CASE("Integration: path traversal blocked", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /../../etc/passwd HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    int status = get_response_status(resp);
    REQUIRE((status == 400 || status == 403));
}

TEST_CASE("Integration: response headers with CORS and timing", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(resp.find("Content-Length:") != std::string::npos);
    REQUIRE(resp.find("Content-Type:") != std::string::npos);
    REQUIRE(resp.find("Connection: close") != std::string::npos);
    REQUIRE(resp.find("X-Request-Id:") != std::string::npos);
    REQUIRE(resp.find("X-Response-Time:") != std::string::npos);
    REQUIRE(resp.find("Access-Control-Allow-Origin:") != std::string::npos);
}

TEST_CASE("Integration: concurrent requests", "[integration]") {
    ensureServer();
    const size_t NUM_THREADS = 5;
    std::vector<std::thread> threads;
    std::vector<std::string> responses(NUM_THREADS);

    for (size_t i = 0; i < NUM_THREADS; i++) {
        threads.emplace_back([&responses, i]() {
            responses[i] = send_http_request(SERVER_TEST_PORT,
                "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
        });
    }

    for (auto& t : threads) t.join();

    for (size_t i = 0; i < NUM_THREADS; i++) {
        REQUIRE_FALSE(responses[i].empty());
        REQUIRE(get_response_status(responses[i]) == 200);
    }
}

TEST_CASE("Integration: connection timeout", "[integration]") {
    ensureServer();
    int sock = connect_to_server(SERVER_TEST_PORT);
    REQUIRE(sock >= 0);

    pollfd pfd{};
    pfd.fd = sock;
    pfd.events = POLLIN;
    int ret = poll(&pfd, 1, 5000);
    REQUIRE(ret > 0);

    char buf[1];
    ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
    REQUIRE(n == 0);

    close(sock);
}

TEST_CASE("Integration: immediate disconnect", "[integration]") {
    ensureServer();
    {
        int sock = connect_to_server(SERVER_TEST_PORT);
        REQUIRE(sock >= 0);
        close(sock);
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(100));

    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);
}

TEST_CASE("Integration: health with X-Request-Id", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 503);  // no database here (E7)
    std::string body = get_response_body(resp);
    REQUIRE(body.find("\"database\"") != std::string::npos);
    REQUIRE(resp.find("X-Request-Id:") != std::string::npos);
    REQUIRE(resp.find("Content-Type: application/json") != std::string::npos);
}

TEST_CASE("Integration: 404 API", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /api/nonexistent HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 404);
    std::string body = get_response_body(resp);
    REQUIRE(body.find("\"error\"") != std::string::npos);
}

TEST_CASE("Integration: 405 method", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "DELETE /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 405);
}

TEST_CASE("Integration: keep-alive", "[integration]") {
    ensureServer();
    int sock = connect_to_server(SERVER_TEST_PORT);
    REQUIRE(sock >= 0);

    std::string resp1;
    int r1 = send_http_request_keepalive(sock,
        "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n", resp1);
    REQUIRE(r1 == 0);
    REQUIRE(get_response_status(resp1) == 200);
    REQUIRE(resp1.find("Connection: keep-alive") != std::string::npos);

    std::string resp2;
    int r2 = send_http_request_keepalive(sock,
        "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n", resp2);
    REQUIRE(r2 == 0);
    REQUIRE(get_response_status(resp2) == 200);

    close(sock);
}

TEST_CASE("Integration: CORS preflight returns 204", "[integration]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "OPTIONS /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 204);
    REQUIRE(resp.find("Access-Control-Allow-Methods:") != std::string::npos);
    REQUIRE(resp.find("Access-Control-Allow-Headers:") != std::string::npos);
    REQUIRE(resp.find("Access-Control-Max-Age: 86400") != std::string::npos);
}

TEST_CASE("Integration: invalid JSON body returns 400", "[integration]") {
    ensureServer();
    std::string body = "not valid json";
    std::string req = "POST /api/health HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_http_request(SERVER_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

// Fix-list item 29: several requests in one packet (HTTP pipelining) all get answered, in
// order. Before the fix the bytes after the first request were dropped.
static std::string recv_until_count(int sock, const std::string& needle, int count,
                                    int timeoutMs = 5000) {
    std::string all;
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    auto occurrences = [&] {
        int n = 0;
        for (size_t p = all.find(needle); p != std::string::npos; p = all.find(needle, p + 1)) n++;
        return n;
    };
    char buf[4096];
    while (occurrences() < count && std::chrono::steady_clock::now() < deadline) {
        pollfd pfd{sock, POLLIN, 0};
        if (poll(&pfd, 1, 100) <= 0) continue;
        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        all.append(buf, static_cast<size_t>(n));
    }
    return all;
}

TEST_CASE("Integration: pipelined requests in one packet all get answers", "[integration]") {
    ensureServer();
    int sock = connect_to_server(SERVER_TEST_PORT);
    REQUIRE(sock >= 0);

    std::string batch;
    for (int i = 0; i < 3; ++i) {
        batch += "GET / HTTP/1.1\r\nHost: localhost\r\nX-Request-Id: pipe-" +
                 std::to_string(i) + "\r\n\r\n";
    }
    batch += "GET /api/nope HTTP/1.1\r\nHost: localhost\r\n\r\n";
    REQUIRE(::send(sock, batch.data(), batch.size(), 0) == static_cast<ssize_t>(batch.size()));

    std::string all = recv_until_count(sock, "HTTP/1.1 ", 4);
    int answers = 0;
    for (size_t p = all.find("HTTP/1.1 "); p != std::string::npos; p = all.find("HTTP/1.1 ", p + 1)) {
        answers++;
    }
    CHECK(answers == 4);
    // In order: three 200s, then the 404.
    size_t last200 = all.rfind("HTTP/1.1 200");
    size_t first404 = all.find("HTTP/1.1 404");
    REQUIRE(first404 != std::string::npos);
    CHECK(last200 < first404);

    // The connection still works afterwards.
    std::string resp;
    REQUIRE(send_http_request_keepalive(sock,
        "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n", resp) == 0);
    CHECK(get_response_status(resp) == 200);
    close(sock);
}

TEST_CASE("Integration: a request split across packets after a pipelined one", "[integration]") {
    ensureServer();
    int sock = connect_to_server(SERVER_TEST_PORT);
    REQUIRE(sock >= 0);

    // First request whole plus the start of the second; the rest of the second later.
    std::string part1 = "GET / HTTP/1.1\r\nHost: localhost\r\n\r\nGET /ind";
    std::string part2 = "ex.html HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    REQUIRE(::send(sock, part1.data(), part1.size(), 0) == static_cast<ssize_t>(part1.size()));
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    REQUIRE(::send(sock, part2.data(), part2.size(), 0) == static_cast<ssize_t>(part2.size()));

    std::string all = recv_until_count(sock, "HTTP/1.1 200", 2);
    int ok = 0;
    for (size_t p = all.find("HTTP/1.1 200"); p != std::string::npos; p = all.find("HTTP/1.1 200", p + 1)) {
        ok++;
    }
    CHECK(ok == 2);
    close(sock);
}

// ─── Fix list 31: Expect: 100-continue ──────────────────────

namespace {

// Reads until `needle` shows up or the connection is quiet for `quietMs`.
std::string recv_for(int sock, const std::string& needle, int quietMs = 1500) {
    std::string all;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(quietMs);
    while (std::chrono::steady_clock::now() < deadline && all.find(needle) == std::string::npos) {
        pollfd pfd{sock, POLLIN, 0};
        if (poll(&pfd, 1, 50) <= 0) continue;
        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        all.append(buf, static_cast<size_t>(n));
    }
    return all;
}

void send_all(int sock, const std::string& s) {
    REQUIRE(::send(sock, s.data(), s.size(), MSG_NOSIGNAL) == static_cast<ssize_t>(s.size()));
}

} // namespace

TEST_CASE("Fix list 31: headers that pass get 100 Continue at once, then the final answer",
          "[integration][expect_continue]") {
    ensureServer();
    int sock = connect_to_server(SERVER_TEST_PORT);
    REQUIRE(sock >= 0);
    const std::string body = R"({"x":1})";
    auto start = std::chrono::steady_clock::now();
    send_all(sock, "POST /api/v1/nothing-here HTTP/1.1\r\nHost: localhost\r\n"
                   "Authorization: Bearer some.login.token\r\nContent-Type: application/json\r\n"
                   "Expect: 100-continue\r\nContent-Length: " + std::to_string(body.size()) + "\r\n\r\n");
    std::string first = recv_for(sock, "\r\n\r\n");
    auto waited = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start);
    CHECK(first == "HTTP/1.1 100 Continue\r\n\r\n");
    CHECK(waited.count() < 500);  // not the client's 1 s timeout

    send_all(sock, body);
    std::string rest = recv_full_response(sock);
    CHECK(get_response_status(rest) == 404);  // the route's own answer (no such route here)
    CHECK(rest.find("100 Continue") == std::string::npos);  // only once

    // Keep-alive: the next request on the same connection gets its own 100.
    send_all(sock, "POST /api/v1/nothing-here HTTP/1.1\r\nHost: localhost\r\n"
                   "Authorization: Bearer t\r\nExpect: 100-Continue\r\nContent-Length: 2\r\n\r\n");
    CHECK(recv_for(sock, "\r\n\r\n") == "HTTP/1.1 100 Continue\r\n\r\n");
    send_all(sock, "{}");
    CHECK(get_response_status(recv_full_response(sock)) == 404);
    close(sock);
}

TEST_CASE("Fix list 31: headers that fail get the final error, never 100 Continue",
          "[integration][expect_continue]") {
    ensureServer();
    SECTION("no login on an /api route: 401 before the body") {
        int sock = connect_to_server(SERVER_TEST_PORT);
        REQUIRE(sock >= 0);
        send_all(sock, "POST /api/v1/files/upload HTTP/1.1\r\nHost: localhost\r\n"
                       "Content-Type: multipart/form-data; boundary=b\r\n"
                       "Expect: 100-continue\r\nContent-Length: 2000000\r\n\r\n");
        std::string resp = recv_for(sock, "}");
        CHECK(resp.find("100 Continue") == std::string::npos);
        CHECK(get_response_status(resp) == 401);
        CHECK(resp.find("Connection: close") != std::string::npos);
        close(sock);
    }
    SECTION("a body over the cap: 413 from the Content-Length") {
        int sock = connect_to_server(SERVER_TEST_PORT);
        REQUIRE(sock >= 0);
        send_all(sock, "POST /api/v1/notes HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer t\r\n"
                       "Expect: 100-continue\r\nContent-Length: 99999999\r\n\r\n");
        std::string resp = recv_for(sock, "}");
        CHECK(resp.find("100 Continue") == std::string::npos);
        CHECK(get_response_status(resp) == 413);
        close(sock);
    }
}

TEST_CASE("Fix list 31: no 100 Continue unless an HTTP/1.1 client asks", "[integration][expect_continue]") {
    ensureServer();
    for (const std::string head : {"POST /api/v1/x HTTP/1.1\r\nHost: l\r\nAuthorization: Bearer t\r\n",
                                    "POST /api/v1/x HTTP/1.0\r\nHost: l\r\nAuthorization: Bearer t\r\nExpect: 100-continue\r\n"}) {
        int sock = connect_to_server(SERVER_TEST_PORT);
        REQUIRE(sock >= 0);
        send_all(sock, head + "Content-Length: 2\r\n\r\n");
        CHECK(recv_for(sock, "\r\n\r\n", 300).empty());
        send_all(sock, "{}");
        std::string resp = recv_full_response(sock);
        CHECK(resp.find("100 Continue") == std::string::npos);
        CHECK(get_response_status(resp) == 404);
        close(sock);
    }
}

TEST_CASE("Fix list 31: expectContinueRefusal rules", "[expect_continue]") {
    using forge::Server;
    auto req = [](std::string path, std::string auth = "") {
        forge::HttpRequest r;
        r.method = "POST";
        r.path = std::move(path);
        if (!auth.empty()) r.headers["authorization"] = std::move(auth);
        return r;
    };
    CHECK_FALSE(Server::expectContinueRefusal(req("/upload-page"), nullptr));          // not /api
    CHECK_FALSE(Server::expectContinueRefusal(req("/api/v1/auth/login"), nullptr));    // public
    CHECK(Server::expectContinueRefusal(req("/api/v1/files/upload"), nullptr)->statusCode == 401);
    CHECK(Server::expectContinueRefusal(req("/api/v1/files/upload", "Basic x"), nullptr)->statusCode == 401);
    CHECK_FALSE(Server::expectContinueRefusal(req("/api/v1/files/upload", "Bearer forge_pat_abc"), nullptr));
    auto q = req("/api/v1/files/upload");
    q.queryParams["token"] = "jwt";
    CHECK_FALSE(Server::expectContinueRefusal(q, nullptr));
}

// ─── Phone APK downloads (/downloads) ──────────────────────

TEST_CASE("Integration: /downloads lists files newest first with a latest link", "[integration][downloads]") {
    ensureServer();
    for (const char* path : {"/downloads", "/downloads/"}) {
        std::string resp = send_http_request(SERVER_TEST_PORT,
            std::string("GET ") + path + " HTTP/1.1\r\nHost: localhost\r\n\r\n");
        INFO(path);
        REQUIRE(get_response_status(resp) == 200);
        REQUIRE(resp.find("text/html") != std::string::npos);
        std::string body = get_response_body(resp);
        CHECK(body.find("Forge downloads") != std::string::npos);
        CHECK(body.find("/downloads/forge-latest.apk") != std::string::npos);
        auto newer = body.find(">forge-bbbbbbb.apk<");
        auto older = body.find(">forge-aaaaaaa.apk<");
        REQUIRE(newer != std::string::npos);
        REQUIRE(older != std::string::npos);
        CHECK(newer < older);
        CHECK(body.find(".hidden") == std::string::npos);
        CHECK(body.find(">sub<") == std::string::npos);
        CHECK(body.find("Forge Test Index") == std::string::npos);
    }
}

TEST_CASE("Integration: /downloads/forge-latest.apk redirects to the newest build", "[integration][downloads]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /downloads/forge-latest.apk HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE(get_response_status(resp) == 302);
    CHECK(resp.find("Location: /downloads/forge-bbbbbbb.apk") != std::string::npos);
}

TEST_CASE("Integration: /downloads/<name> serves the APK as an attachment", "[integration][downloads]") {
    ensureServer();
    std::string resp = send_http_request(SERVER_TEST_PORT,
        "GET /downloads/forge-bbbbbbb.apk HTTP/1.1\r\nHost: localhost\r\n\r\n");
    REQUIRE(get_response_status(resp) == 200);
    CHECK(resp.find("application/vnd.android.package-archive") != std::string::npos);
    CHECK(resp.find("attachment; filename=\"forge-bbbbbbb.apk\"") != std::string::npos);
    CHECK(get_response_body(resp) == "new-apk");
}

TEST_CASE("Integration: /downloads refuses missing, hidden and escaping names", "[integration][downloads]") {
    ensureServer();
    auto status = [](const std::string& path) {
        return get_response_status(send_http_request(SERVER_TEST_PORT,
            "GET " + path + " HTTP/1.1\r\nHost: localhost\r\n\r\n"));
    };
    CHECK(status("/downloads/nope.apk") == 404);
    CHECK(status("/downloads/.hidden") == 400);
    CHECK(status("/downloads/..") == 400);
    CHECK(status("/downloads/sub") == 404);
    CHECK(status("/downloads/%2e%2e") != 200);
}
