#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/HttpParser.h"
#include "core/Server.h"
#include "util/Config.h"
#include "util/Logger.h"
#include "util/Result.h"

#include "http_test_helpers.h"
#include "test_ports.h"

using namespace forge::test;

// ─── Fixture ────────────────────────────────────────────────

struct EdgeFixture {
    forge::Config config;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;

    EdgeFixture() {
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        {
            std::ofstream f("/tmp/forge_edge_test.conf");
            f << "port=" << EDGE_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=2\n";
            f << "max_connections=5\n";
            f << "frontend_dist_path=/tmp/forge_edge_dist\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_edge_dist");
        {
            std::ofstream f("/tmp/forge_edge_dist/index.html");
            f << "<html><body>Edge Test</body></html>";
        }
        // Create a large file for streaming test (128KB+)
        {
            std::ofstream f("/tmp/forge_edge_dist/large.bin", std::ios::binary);
            std::string pattern =
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789\n";
            for (int i = 0; i < 2048; ++i) {
                f.write(pattern.data(),
                        static_cast<std::streamsize>(pattern.size()));
            }
        }

        config = forge::Config::load("/tmp/forge_edge_test.conf");
        server = std::make_unique<forge::Server>(config);
        serverThread = std::thread([this]() { server->run(); });

        if (!wait_for_server(EDGE_TEST_PORT)) {
            throw std::runtime_error("Edge test server failed to start");
        }
    }

    ~EdgeFixture() {
        server->shutdown();
        serverThread.join();
        std::filesystem::remove_all("/tmp/forge_edge_dist");
        std::filesystem::remove("/tmp/forge_edge_test.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<EdgeFixture> g_edge_fixture;

static void ensureEdgeServer() {
    if (!g_edge_fixture) {
        g_edge_fixture = std::make_unique<EdgeFixture>();
    }
}

struct EdgeCleanup {
    ~EdgeCleanup() { g_edge_fixture.reset(); }
};
static EdgeCleanup g_edge_cleanup;

// ─── Parser-level Edge Cases ────────────────────────────────

TEST_CASE("Edge: Transfer-Encoding rejected", "[edge]") {
    forge::HttpParser parser;
    std::string req = "POST /api/data HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Transfer-Encoding: chunked\r\n"
                      "\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("Transfer-Encoding") != std::string::npos);
}

TEST_CASE("Edge: negative Content-Length rejected", "[edge]") {
    forge::HttpParser parser;
    std::string req = "POST /api/data HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Length: -1\r\n"
                      "\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("Content-Length") != std::string::npos);
}

TEST_CASE("Edge: invalid HTTP version rejected", "[edge]") {
    forge::HttpParser parser;
    std::string req = "GET / HTTP/2.0\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("HTTP version") != std::string::npos);
}

// ─── Integration Edge Cases ─────────────────────────────────

TEST_CASE("Edge: read buffer full closes connection", "[edge]") {
    ensureEdgeServer();

    int sock = connect_to_server(EDGE_TEST_PORT);
    REQUIRE(sock >= 0);

    // Build request data exceeding 8192-byte read buffer
    // without completing the request (no final \r\n)
    std::string data = "GET / HTTP/1.1\r\n";
    for (int i = 0; i < 100; ++i) {
        char name[32];
        std::snprintf(name, sizeof(name), "X-Pad-%03d", i);
        data += std::string(name) + ": " + std::string(70, 'A') + "\r\n";
    }
    // Total ~8318 bytes, exceeds 8192-byte read buffer
    // Request is intentionally incomplete (no empty line to end headers)

    ssize_t sent = ::send(sock, data.data(), data.size(), MSG_NOSIGNAL);
    REQUIRE(sent > 0);

    // Server should close the connection because the read buffer filled
    pollfd pfd{};
    pfd.fd = sock;
    pfd.events = POLLIN;
    int ret = poll(&pfd, 1, 3000);
    REQUIRE(ret > 0);

    char buf[4096];
    ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
    // n == 0: clean close, n == -1: connection reset
    REQUIRE(n <= 0);

    close(sock);
}

TEST_CASE("Edge: large file streamed completely", "[edge]") {
    ensureEdgeServer();

    int sock = connect_to_server(EDGE_TEST_PORT);
    REQUIRE(sock >= 0);

    std::string request = "GET /large.bin HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Connection: close\r\n"
                          "\r\n";
    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    REQUIRE(sent > 0);

    std::string response = recv_full_response(sock, 10000);
    close(sock);

    REQUIRE_FALSE(response.empty());
    REQUIRE(get_response_status(response) == 200);

    // Verify Content-Length header
    auto headerEnd = response.find("\r\n\r\n");
    REQUIRE(headerEnd != std::string::npos);
    std::string body = response.substr(headerEnd + 4);

    // File: 2048 repetitions of 63-byte pattern = 129024 bytes
    size_t expectedSize = 2048 * 63;
    REQUIRE(body.size() == expectedSize);

    // Verify content matches
    std::string pattern =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789\n";
    REQUIRE(body.substr(0, pattern.size()) == pattern);
    REQUIRE(body.substr(body.size() - pattern.size()) == pattern);
}

TEST_CASE("Edge: max connections rejection", "[edge]") {
    ensureEdgeServer();

    // Fill up all 5 connection slots
    std::vector<int> sockets;
    for (int i = 0; i < 5; ++i) {
        int sock = connect_to_server(EDGE_TEST_PORT);
        REQUIRE(sock >= 0);
        sockets.push_back(sock);
    }

    // Give the server time to accept all connections
    std::this_thread::sleep_for(std::chrono::milliseconds(200));

    // Open one more — server should accept at TCP level then close immediately
    int extra = connect_to_server(EDGE_TEST_PORT);
    if (extra >= 0) {
        pollfd pfd{};
        pfd.fd = extra;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, 3000);
        if (ret > 0) {
            char buf[1];
            ssize_t n = ::recv(extra, buf, sizeof(buf), 0);
            REQUIRE(n == 0);  // Server closed the connection
        }
        close(extra);
    }

    // Release the held connections
    for (int s : sockets) {
        close(s);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(200));

    // Verify server is still healthy
    int sock = connect_to_server(EDGE_TEST_PORT);
    REQUIRE(sock >= 0);
    std::string request = "GET / HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Connection: close\r\n"
                          "\r\n";
    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    REQUIRE(sent > 0);
    std::string resp = recv_full_response(sock);
    close(sock);
    REQUIRE(get_response_status(resp) == 200);
}

TEST_CASE("Edge: HTTP/1.0 connection closes after response", "[edge]") {
    ensureEdgeServer();

    int sock = connect_to_server(EDGE_TEST_PORT);
    REQUIRE(sock >= 0);

    std::string request = "GET / HTTP/1.0\r\nHost: localhost\r\n\r\n";
    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    REQUIRE(sent > 0);

    std::string response = recv_full_response(sock, 3000);
    REQUIRE_FALSE(response.empty());
    REQUIRE(get_response_status(response) == 200);
    REQUIRE(response.find("Connection: close") != std::string::npos);

    // Server should close connection after response (HTTP/1.0 default)
    char buf[1];
    ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
    REQUIRE(n == 0);

    close(sock);
}

TEST_CASE("Edge: graceful shutdown", "[edge]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    static const int SHUTDOWN_PORT = 18925;

    std::filesystem::create_directories("/tmp/forge_shutdown_dist");
    {
        std::ofstream f("/tmp/forge_shutdown_dist/index.html");
        f << "<html><body>Shutdown Test</body></html>";
    }
    {
        std::ofstream f("/tmp/forge_shutdown_test.conf");
        f << "port=" << SHUTDOWN_PORT << "\n";
        f << "listen_address=127.0.0.1\n";
        f << "connection_timeout_seconds=5\n";
        f << "max_connections=10\n";
        f << "frontend_dist_path=/tmp/forge_shutdown_dist\n";
        f << "log_level=error\n";
        f << "general_rate_limit_max=10000\n";
        f << "general_rate_limit_refill=1000\n";
    }

    auto config = forge::Config::load("/tmp/forge_shutdown_test.conf");
    auto server = std::make_unique<forge::Server>(config);
    std::thread serverThread([&server]() { server->run(); });

    REQUIRE(wait_for_server(SHUTDOWN_PORT));

    // Send a request and verify it completes
    int sock = connect_to_server(SHUTDOWN_PORT);
    REQUIRE(sock >= 0);

    std::string request = "GET /api/health HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Connection: close\r\n"
                          "\r\n";
    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    REQUIRE(sent > 0);

    std::string response = recv_full_response(sock, 3000);
    close(sock);
    REQUIRE_FALSE(response.empty());
    // No database configured: health answers, with 503 (E7).
    REQUIRE(get_response_status(response) == 503);

    // Trigger graceful shutdown
    server->shutdown();
    serverThread.join();  // Should exit cleanly

    std::filesystem::remove_all("/tmp/forge_shutdown_dist");
    std::filesystem::remove("/tmp/forge_shutdown_test.conf");
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── Result<T> safety ───────────────────────────────────────

TEST_CASE("Edge: Result::value() throws on error result", "[edge]") {
    auto r = forge::Result<int>::err("something went wrong");
    REQUIRE_THROWS_AS(r.value(), std::logic_error);
}

TEST_CASE("Edge: Result::takeValue() throws on error result", "[edge]") {
    auto r = forge::Result<int>::err("something went wrong");
    REQUIRE_THROWS_AS(r.takeValue(), std::logic_error);
}
