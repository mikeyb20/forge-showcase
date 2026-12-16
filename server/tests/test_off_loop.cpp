// Audit A-18: password checks run off the event loop. LoopQueue unit tests and
// the parked-request path through a real Server (login, pipelining, hang-ups).

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "core/LoopQueue.h"
#include "core/Server.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "http_test_helpers.h"
#include "test_helpers.h"

using namespace forge::test;

namespace {
constexpr int kOffLoopPort = 18956;
}

TEST_CASE("LoopQueue: tasks posted from other threads run on drain, in order", "[off_loop]") {
    forge::LoopQueue q;
    REQUIRE(q.fd() >= 0);
    std::vector<int> seen;
    std::thread t([&] {
        for (int i = 0; i < 5; ++i) q.post([&seen, i] { seen.push_back(i); });
    });
    t.join();
    CHECK(q.drain() == 5);
    CHECK(seen == std::vector<int>{0, 1, 2, 3, 4});
    CHECK(q.drain() == 0);
}

TEST_CASE("LoopQueue: a task that throws is dropped, the rest still run", "[off_loop]") {
    forge::LoopQueue q;
    int ran = 0;
    q.post([] { throw std::runtime_error("boom"); });
    q.post([&] { ++ran; });
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    CHECK(q.drain() == 2);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    CHECK(ran == 1);
}

// ─── Through a real Server ───────────────────────────────────

namespace {

struct OffLoopServer {
    std::unique_ptr<forge::Database> db;
    std::unique_ptr<forge::Server> server;
    std::thread thread;
    bool ready = false;

    OffLoopServer() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        auto dbConfig = makeTestDbConfig(2);
        db = std::make_unique<forge::Database>(dbConfig);
        cleanup();
        db->execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                    "('_offloop_user', '_offloop_user@test.com', $1, 'member')",
                    {forge::Crypto::hashPassword("OffLoopPass123!")});
        std::filesystem::create_directories("/tmp/forge_test_offloop_dist");
        { std::ofstream f("/tmp/forge_test_offloop_dist/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_test_offloop_nomig");
        {
            std::ofstream f("/tmp/forge_test_offloop.conf");
            f << "port=" << kOffLoopPort << "\n"
              << "listen_address=127.0.0.1\n"
              << "connection_timeout_seconds=10\n"
              << "max_connections=40\n"
              << "frontend_dist_path=/tmp/forge_test_offloop_dist\n"
              << "db_connection=" << TEST_DB_CONN << "\n"
              << "db_pool_size=2\n"
              << "jwt_secret=test_jwt_secret_offloop\n"
              << "migrations_path=/tmp/forge_test_offloop_nomig\n"
              << "log_level=error\n"
              << "general_rate_limit_max=10000\n"
              << "general_rate_limit_refill=1000\n"
              << "auth_rate_limit_max=1000\n"
              << "auth_rate_limit_refill=100\n"
              << "login_lockout_threshold=0\n"
              << "password_checks_per_second=0\n";
        }
        server = std::make_unique<forge::Server>(forge::Config::load("/tmp/forge_test_offloop.conf"));
        thread = std::thread([this] { server->run(); });
        ready = wait_for_server(kOffLoopPort);
    }
    ~OffLoopServer() {
        server->shutdown();
        thread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_offloop_dist");
        std::filesystem::remove_all("/tmp/forge_test_offloop_nomig");
        std::filesystem::remove("/tmp/forge_test_offloop.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
    void cleanup() {
        db->executeRaw("DELETE FROM sessions WHERE user_id IN "
                       "(SELECT id FROM users WHERE username LIKE '_offloop_%')");
        db->executeRaw("DELETE FROM users WHERE username LIKE '_offloop_%'");
    }
};

std::unique_ptr<OffLoopServer> g_offLoop;
struct OffLoopCleanup { ~OffLoopCleanup() { g_offLoop.reset(); } } g_offLoopCleanup;

OffLoopServer& offLoopServer() {
    if (!g_offLoop) g_offLoop = std::make_unique<OffLoopServer>();
    return *g_offLoop;
}

std::string loginRequest(const std::string& password, bool close = true) {
    const std::string body =
        R"({"username_or_email":"_offloop_user","password":")" + password + R"("})";
    return "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
           "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) +
           "\r\n" + (close ? "Connection: close\r\n" : "") + "\r\n" + body;
}

// Send `raw` and read until the server closes the connection (or timeout).
std::string sendAndReadAll(const std::string& raw, int timeoutMs = 5000) {
    int sock = connect_to_server(kOffLoopPort);
    if (sock < 0) return "";
    ::send(sock, raw.data(), raw.size(), 0);
    std::string out;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    while (std::chrono::steady_clock::now() < deadline) {
        pollfd pfd{sock, POLLIN, 0};
        if (poll(&pfd, 1, 100) <= 0) continue;
        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        out.append(buf, static_cast<size_t>(n));
    }
    close(sock);
    return out;
}

int countOf(const std::string& hay, const std::string& needle) {
    int n = 0;
    for (size_t p = hay.find(needle); p != std::string::npos; p = hay.find(needle, p + 1)) ++n;
    return n;
}

} // namespace

TEST_CASE("Off-loop login: right and wrong passwords answer 200 / 401", "[off_loop][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& s = offLoopServer();
    REQUIRE(s.ready);
    auto ok = send_http_request(kOffLoopPort, loginRequest("OffLoopPass123!"));
    REQUIRE(get_response_status(ok) == 200);
    CHECK(forge::Json::parse(get_response_body(ok)).contains("access_token"));
    CHECK(get_response_status(send_http_request(kOffLoopPort, loginRequest("wrong-password-1"))) == 401);
}

TEST_CASE("Off-loop login: a pipelined request behind a parked login is answered after it",
          "[off_loop][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& s = offLoopServer();
    REQUIRE(s.ready);
    const std::string raw = loginRequest("OffLoopPass123!", false) +
        "GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    auto out = sendAndReadAll(raw);
    REQUIRE(countOf(out, "HTTP/1.1 ") == 2);
    const auto first = out.find("access_token");
    const auto second = out.find("HTTP/1.1 ", 1);
    CHECK(out.rfind("HTTP/1.1 200", 0) == 0);
    CHECK(first != std::string::npos);
    CHECK(first < second);  // the login's answer comes first
    CHECK(out.find("HTTP/1.1 200", second) == second);
}

TEST_CASE("Off-loop login: a client that hangs up while parked doesn't upset the server",
          "[off_loop][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& s = offLoopServer();
    REQUIRE(s.ready);
    for (int i = 0; i < 5; ++i) {
        int sock = connect_to_server(kOffLoopPort);
        REQUIRE(sock >= 0);
        const auto raw = loginRequest("OffLoopPass123!");
        ::send(sock, raw.data(), raw.size(), 0);
        close(sock);  // gone before the password check finishes
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    CHECK(get_response_status(send_http_request(kOffLoopPort, loginRequest("OffLoopPass123!"))) == 200);
}

TEST_CASE("Off-loop login: many at once all get their own answer", "[off_loop][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& s = offLoopServer();
    REQUIRE(s.ready);
    constexpr size_t kN = 12;
    std::vector<int> status(kN, 0);
    std::vector<std::thread> threads;
    for (size_t i = 0; i < kN; ++i) {
        threads.emplace_back([i, &status] {
            const bool right = i % 2 == 0;
            status[i] = get_response_status(send_http_request(
                kOffLoopPort, loginRequest(right ? "OffLoopPass123!" : "wrong-password-1"), 10000));
        });
    }
    for (auto& t : threads) t.join();
    for (size_t i = 0; i < kN; ++i) {
        INFO("request " << i);
        CHECK(status[i] == (i % 2 == 0 ? 200 : 401));
    }
}
