// E7: a server started while Postgres isn't accepting connections retries, then fails the
// start (main exits 1, systemd restarts it); /api/health answers 503 whenever the database
// probe fails, and the pool recovers when Postgres comes back.
//
// Postgres is never stopped here: the server reaches it through a small TCP relay this test
// opens and closes, so "Postgres down" is a closed port.

#include <catch2/catch_test_macros.hpp>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "core/Server.h"
#include "util/Config.h"
#include "util/Logger.h"

#include "http_test_helpers.h"
#include "test_helpers.h"
#include "test_ports.h"

using namespace forge::test;
namespace fs = std::filesystem;

namespace {

struct QuietLogs {
    QuietLogs() { forge::Logger::setLevel(forge::Logger::Level::ERROR); }
    ~QuietLogs() { forge::Logger::setLevel(forge::Logger::Level::DEBUG); }
};

// Relays 127.0.0.1:listenPort to Postgres on 127.0.0.1:5432 while open. close() drops the
// listener and every relayed connection, as a Postgres restart would.
class PgRelay {
public:
    explicit PgRelay(int listenPort) : port_(listenPort) {}
    ~PgRelay() { close(); }

    bool open() {
        listenFd_ = ::socket(AF_INET, SOCK_STREAM, 0);
        int one = 1;
        ::setsockopt(listenFd_, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
        sockaddr_in a = addr(port_);
        if (::bind(listenFd_, reinterpret_cast<sockaddr*>(&a), sizeof(a)) < 0 ||
            ::listen(listenFd_, 16) < 0) {
            ::close(listenFd_);
            listenFd_ = -1;
            return false;
        }
        running_ = true;
        thread_ = std::thread([this] { loop(); });
        return true;
    }

    void close() {
        if (!running_) return;
        running_ = false;
        thread_.join();
        for (auto& [a, b] : pairs_) {
            ::close(a);
            ::close(b);
        }
        pairs_.clear();
        ::close(listenFd_);
        listenFd_ = -1;
    }

private:
    static sockaddr_in addr(int port) {
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_port = htons(static_cast<uint16_t>(port));
        inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
        return a;
    }

    void loop() {
        char buf[16384];
        while (running_) {
            std::vector<pollfd> fds{{listenFd_, POLLIN, 0}};
            for (auto& [a, b] : pairs_) {
                fds.push_back({a, POLLIN, 0});
                fds.push_back({b, POLLIN, 0});
            }
            if (::poll(fds.data(), fds.size(), 50) <= 0) continue;
            if (fds[0].revents & POLLIN) {
                int client = ::accept(listenFd_, nullptr, nullptr);
                int upstream = ::socket(AF_INET, SOCK_STREAM, 0);
                sockaddr_in pg = addr(5432);
                if (client >= 0 &&
                    ::connect(upstream, reinterpret_cast<sockaddr*>(&pg), sizeof(pg)) == 0) {
                    pairs_.push_back({client, upstream});
                } else {
                    if (client >= 0) ::close(client);
                    ::close(upstream);
                }
            }
            for (size_t i = 1; i < fds.size(); ++i) {
                if (!(fds[i].revents & (POLLIN | POLLHUP | POLLERR))) continue;
                auto& pr = pairs_[(i - 1) / 2];
                int from = fds[i].fd, to = from == pr.first ? pr.second : pr.first;
                ssize_t n = ::read(from, buf, sizeof(buf));
                if (n <= 0 || ::send(to, buf, static_cast<size_t>(n), MSG_NOSIGNAL) != n) {
                    ::close(pr.first);
                    ::close(pr.second);
                    pr = {-1, -1};
                }
            }
            std::erase_if(pairs_, [](const auto& p) { return p.first < 0; });
        }
    }

    int port_;
    int listenFd_ = -1;
    std::atomic<bool> running_{false};
    std::thread thread_;
    std::vector<std::pair<int, int>> pairs_;  // touched by loop() only while running
};

std::string writeConf(int port, const std::string& dbConnection, int retrySeconds) {
    const std::string dir = "/tmp/forge_test_startup_db_" + std::to_string(port);
    fs::remove_all(dir);
    fs::create_directories(dir + "/storage");
    fs::create_directories(dir + "/dist");
    { std::ofstream f(dir + "/dist/index.html"); f << "<html>SPA</html>"; }
    const std::string conf = dir + "/server.conf";
    std::ofstream f(conf);
    f << "port=" << port << "\n"
      << "listen_address=127.0.0.1\n"
      << "connection_timeout_seconds=5\n"
      << "max_connections=10\n"
      << "frontend_dist_path=" << dir << "/dist\n"
      << "storage_path=" << dir << "/storage\n"
      << "db_pool_size=2\n"
      << "db_acquire_timeout_ms=500\n"
      << "db_startup_retry_seconds=" << retrySeconds << "\n"
      << "jwt_secret=test_jwt_secret_startup_db\n"
      << "migrations_path=" << FORGE_SOURCE_DIR << "/src/db/migrations\n"
      << "log_level=error\n"
      << "general_rate_limit_max=10000\n"
      << "general_rate_limit_refill=1000\n";
    if (!dbConnection.empty()) f << "db_connection=" << dbConnection << "\n";
    return conf;
}

std::string relayConn(int relayPort) {
    return "host=127.0.0.1 port=" + std::to_string(relayPort) +
           " dbname=forge user=forge password=forge_dev_password connect_timeout=2";
}

std::string health(int port) {
    return send_http_request(port, "GET /api/health HTTP/1.1\r\nHost: localhost\r\n"
                                   "Connection: close\r\n\r\n");
}

// A server thread; run()'s result lands in `started` once run() returns.
struct ServerThread {
    std::unique_ptr<forge::Server> server;
    std::thread thread;
    std::atomic<int> result{-1};  // -1 running, 0 run() returned false, 1 returned true

    explicit ServerThread(const std::string& conf) {
        ensureCryptoInit();
        server = std::make_unique<forge::Server>(forge::Config::load(conf));
        thread = std::thread([this] { result = server->run() ? 1 : 0; });
    }
    ~ServerThread() {
        server->shutdown();
        thread.join();
    }
};

}  // namespace

TEST_CASE("Startup: database unreachable for the whole retry window fails the start (E7)",
          "[readiness][integration]") {
    QuietLogs q;
    // Nothing listens on the relay port: Postgres "not up yet".
    auto conf = writeConf(STARTUP_DB_TEST_PORT, relayConn(STARTUP_DB_RELAY_PORT), 2);
    const auto t0 = std::chrono::steady_clock::now();
    ServerThread st(conf);
    while (st.result == -1 &&
           std::chrono::steady_clock::now() - t0 < std::chrono::seconds(15)) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    const auto took = std::chrono::steady_clock::now() - t0;
    CHECK(st.result == 0);  // run() returned false, so main exits 1
    CHECK(took >= std::chrono::seconds(2));
    CHECK(took < std::chrono::seconds(10));
    CHECK(connect_to_server(STARTUP_DB_TEST_PORT) < 0);  // never served half-started
}

TEST_CASE("Startup: Postgres up late starts normally; health is 503 while it is down (E7)",
          "[readiness][integration]") {
    QuietLogs q;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto conf = writeConf(STARTUP_DB_TEST_PORT, relayConn(STARTUP_DB_RELAY_PORT), 15);
    PgRelay relay(STARTUP_DB_RELAY_PORT);
    ServerThread st(conf);

    // Postgres comes up 2 s after Forge: the retry picks it up.
    std::this_thread::sleep_for(std::chrono::seconds(2));
    CHECK(st.result == -1);
    REQUIRE(relay.open());
    REQUIRE(wait_for_server(STARTUP_DB_TEST_PORT, 15000));
    auto ok = health(STARTUP_DB_TEST_PORT);
    CHECK(get_response_status(ok) == 200);
    CHECK(get_response_body(ok).find(R"("database":"connected")") != std::string::npos);

    // Postgres goes away: health says so with 503 (several times: the pool must not shrink).
    relay.close();
    for (int i = 0; i < 4; ++i) {
        auto down = health(STARTUP_DB_TEST_PORT);
        CHECK(get_response_status(down) == 503);
        CHECK(get_response_body(down).find(R"("database":"error")") != std::string::npos);
    }

    // And back: the same pool reconnects.
    REQUIRE(relay.open());
    CHECK(get_response_status(health(STARTUP_DB_TEST_PORT)) == 200);
}

TEST_CASE("Health: 503 on a server with no database configured (E7)",
          "[readiness][integration]") {
    QuietLogs q;
    auto conf = writeConf(STARTUP_DB_NODB_TEST_PORT, "", 0);
    ServerThread st(conf);
    REQUIRE(wait_for_server(STARTUP_DB_NODB_TEST_PORT));
    auto resp = health(STARTUP_DB_NODB_TEST_PORT);
    CHECK(get_response_status(resp) == 503);
    CHECK(get_response_body(resp).find(R"("status":"degraded")") != std::string::npos);
}
