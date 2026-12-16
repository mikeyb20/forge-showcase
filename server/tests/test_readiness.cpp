#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <thread>

#include "core/Server.h"
#include "db/Database.h"
#include "db/Migrations.h"
#include "services/ReadinessService.h"
#include "util/Config.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "http_test_helpers.h"
#include "test_helpers.h"
#include "test_ports.h"

using namespace forge::test;
namespace fs = std::filesystem;

namespace {

const std::string kRealMigrations = std::string(FORGE_SOURCE_DIR) + "/src/db/migrations";

struct QuietLogs {
    QuietLogs() { forge::Logger::setLevel(forge::Logger::Level::ERROR); }
    ~QuietLogs() { forge::Logger::setLevel(forge::Logger::Level::DEBUG); }
};

struct TempDir {
    std::string path;
    explicit TempDir(std::string p) : path(std::move(p)) {
        fs::remove_all(path);
        fs::create_directories(path);
    }
    ~TempDir() { fs::remove_all(path); }
    bool empty() const { return fs::is_empty(path); }
};

std::set<int> appliedVersions(forge::Database& db) {
    forge::Migrations m(db, kRealMigrations);
    return m.getAppliedVersions();
}

// A full server on `port` with the given storage path, against the test DB.
struct ReadyzServer {
    std::string confPath;
    std::string distPath;
    std::unique_ptr<forge::Server> server;
    std::thread thread;

    ReadyzServer(int port, const std::string& storagePath) {
        ensureCryptoInit();
        confPath = "/tmp/forge_test_readyz_" + std::to_string(port) + ".conf";
        distPath = "/tmp/forge_test_readyz_dist_" + std::to_string(port);
        fs::create_directories(distPath);
        { std::ofstream f(distPath + "/index.html"); f << "<html>SPA</html>"; }
        {
            std::ofstream f(confPath);
            f << "port=" << port << "\n"
              << "listen_address=127.0.0.1\n"
              << "connection_timeout_seconds=5\n"
              << "max_connections=10\n"
              << "frontend_dist_path=" << distPath << "\n"
              << "storage_path=" << storagePath << "\n"
              << "db_connection=" << TEST_DB_CONN << "\n"
              << "db_pool_size=2\n"
              << "jwt_secret=test_jwt_secret_readyz\n"
              << "migrations_path=" << kRealMigrations << "\n"
              << "log_level=error\n"
              << "general_rate_limit_max=10000\n"
              << "general_rate_limit_refill=1000\n";
        }
        auto config = forge::Config::load(confPath);
        server = std::make_unique<forge::Server>(config);
        thread = std::thread([this] { server->run(); });
        REQUIRE(wait_for_server(port));
    }
    ~ReadyzServer() {
        server->shutdown();
        thread.join();
        fs::remove_all(distPath);
        fs::remove(confPath);
    }
};

std::string getReadyz(int port, const std::string& extraHeaders = "") {
    return send_http_request(port, "GET /readyz HTTP/1.1\r\nHost: localhost\r\n" +
                                       extraHeaders + "Connection: close\r\n\r\n");
}

}  // namespace

// ─── ReadinessService (unit, real DB) ────────────────────────

TEST_CASE("Readiness: all checks pass on a healthy setup", "[readiness]") {
    QuietLogs q;
    ensureCryptoInit();
    forge::Database db(makeTestDbConfig());
    TempDir storage("/tmp/forge_test_readiness_ok");
    forge::ReadinessService rs(&db, storage.path, appliedVersions(db));

    CHECK(rs.failedChecks().empty());
    // The probe file is removed again.
    CHECK(storage.empty());
}

TEST_CASE("Readiness: unapplied migration fails only the migrations check", "[readiness]") {
    QuietLogs q;
    ensureCryptoInit();
    forge::Database db(makeTestDbConfig());
    TempDir storage("/tmp/forge_test_readiness_mig");
    auto known = appliedVersions(db);
    known.insert(999999);  // shipped with the binary but never applied
    forge::ReadinessService rs(&db, storage.path, known);

    CHECK(rs.failedChecks() == std::vector<std::string>{"migrations"});
}

TEST_CASE("Readiness: missing storage dir fails and is not created", "[readiness]") {
    QuietLogs q;
    ensureCryptoInit();
    forge::Database db(makeTestDbConfig());
    const std::string missing = "/tmp/forge_test_readiness_missing_storage";
    fs::remove_all(missing);
    forge::ReadinessService rs(&db, missing, {});

    CHECK(rs.failedChecks() == std::vector<std::string>{"storage"});
    CHECK_FALSE(fs::exists(missing));
}

TEST_CASE("Readiness: storage path that is a file fails", "[readiness]") {
    QuietLogs q;
    ensureCryptoInit();
    forge::Database db(makeTestDbConfig());
    const std::string file = "/tmp/forge_test_readiness_storage_file";
    { std::ofstream f(file); f << "x"; }
    forge::ReadinessService rs(&db, file, {});

    CHECK_FALSE(rs.checkStorage());
    fs::remove(file);
}

TEST_CASE("Readiness: no database fails db and migrations", "[readiness]") {
    QuietLogs q;
    ensureCryptoInit();
    TempDir storage("/tmp/forge_test_readiness_nodb");
    forge::ReadinessService rs(nullptr, storage.path, {1});

    CHECK(rs.failedChecks() == std::vector<std::string>{"db", "migrations"});
}

// ─── GET /readyz (integration) ───────────────────────────────

TEST_CASE("GET /readyz: 200 ready without auth", "[readiness][integration]") {
    QuietLogs q;
    TempDir storage("/tmp/forge_test_readyz_storage");
    ReadyzServer srv(READYZ_TEST_PORT, storage.path);

    std::string resp = getReadyz(READYZ_TEST_PORT);
    REQUIRE(get_response_status(resp) == 200);
    auto body = forge::Json::parse(get_response_body(resp));
    CHECK(body == forge::Json::parse(R"({"status":"ready"})"));
    CHECK(resp.find("Cache-Control: no-store") != std::string::npos);

    // A bad token is not looked at either (no auth middleware on the route).
    std::string withJunkAuth = getReadyz(READYZ_TEST_PORT, "Authorization: Bearer junk\r\n");
    CHECK(get_response_status(withJunkAuth) == 200);

    // Public-Forge N8: anything that came through a proxy (tailscale serve, Pangolin)
    // carries a forwarding header and gets a plain 404, never the checks.
    for (const char* h : {"X-Forwarded-For: 203.0.113.9\r\n", "Forwarded: for=203.0.113.9\r\n",
                          "X-Real-IP: 203.0.113.9\r\n"}) {
        std::string proxied = getReadyz(READYZ_TEST_PORT, h);
        INFO(h);
        CHECK(get_response_status(proxied) == 404);
        CHECK(get_response_body(proxied).find("ready") == std::string::npos);
    }

    // Not swallowed by the SPA fallback, and /api/health is unchanged.
    CHECK(get_response_body(resp).find("SPA") == std::string::npos);
    std::string health = send_http_request(READYZ_TEST_PORT,
        "GET /api/health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    CHECK(get_response_status(health) == 200);
    CHECK(get_response_body(health) ==
          R"({"status":"ok","message":"Server is running","database":"connected"})");
    CHECK(storage.empty());
}

TEST_CASE("GET /readyz: 503 with storage when the storage dir is missing",
          "[readiness][integration]") {
    QuietLogs q;
    const std::string missing = "/tmp/forge_test_readyz_missing_storage";
    fs::remove_all(missing);
    ReadyzServer srv(READYZ_BAD_TEST_PORT, missing);

    std::string resp = getReadyz(READYZ_BAD_TEST_PORT);
    REQUIRE(get_response_status(resp) == 503);
    auto body = forge::Json::parse(get_response_body(resp));
    CHECK(body == forge::Json::parse(R"({"status":"not_ready","failed":["storage"]})"));
    fs::remove_all(missing);
}
