// Fix list 54 (layout lane L2): saved placeholder-cover shades, migration 033.
#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <memory>
#include <set>
#include <string>
#include <thread>

#include "core/Server.h"
#include "db/Database.h"
#include "services/CoverShadeService.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"
#include "http_test_helpers.h"

using namespace forge::test;

namespace {

constexpr int kCoverPort = 18952;
const char* const kConf = "/tmp/forge_test_covers_server.conf";
const char* const kDist = "/tmp/forge_test_dist_covers";
const char* const kNoMigrations = "/tmp/forge_no_migrations_covers";
const char* const kStorage = "/tmp/forge_test_covers_storage";

struct CoverFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> db;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    int user1 = 0;
    int user2 = 0;
    std::string token1;
    std::string token2;

    CoverFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        dbConfig = makeTestDbConfig(2);
        db = std::make_unique<forge::Database>(dbConfig);
        cleanup();
        std::string hash = forge::Crypto::hashPassword("CoverPass123!");
        for (const char* name : {"_covertest_user1", "_covertest_user2"}) {
            db->execute("INSERT INTO users (username, email, password_hash, role) "
                        "VALUES ($1::varchar, $1::varchar || '@test.com', $2, 'member')",
                        {name, hash});
        }
        user1 = db->queryOne("SELECT id FROM users WHERE username = '_covertest_user1'")->getInt("id");
        user2 = db->queryOne("SELECT id FROM users WHERE username = '_covertest_user2'")->getInt("id");

        {
            std::ofstream f(kConf);
            f << "port=" << kCoverPort << "\n"
              << "listen_address=127.0.0.1\n"
              << "connection_timeout_seconds=10\n"
              << "max_connections=10\n"
              << "frontend_dist_path=" << kDist << "\n"
              << "storage_path=" << kStorage << "\n"
              << "db_connection=" << TEST_DB_CONN << "\n"
              << "db_pool_size=2\n"
              << "jwt_secret=test_jwt_secret_covers\n"
              << "jwt_access_ttl_seconds=900\n"
              << "jwt_refresh_ttl_seconds=604800\n"
              << "migrations_path=" << kNoMigrations << "\n"
              << "log_level=error\n"
              << "general_rate_limit_max=10000\n"
              << "general_rate_limit_refill=1000\n";
        }
        std::filesystem::create_directories(kDist);
        { std::ofstream f(std::string(kDist) + "/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories(kNoMigrations);
        std::filesystem::create_directories(kStorage);

        serverConfig = forge::Config::load(kConf);
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });
        ready = wait_for_server(kCoverPort);
        if (ready) {
            token1 = login("_covertest_user1");
            token2 = login("_covertest_user2");
        }
    }

    std::string login(const std::string& username) {
        std::string body = R"({"username_or_email":")" + username + R"(","password":"CoverPass123!"})";
        auto resp = send_http_request(kCoverPort,
                                      "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                                      "Content-Type: application/json\r\nContent-Length: " +
                                          std::to_string(body.size()) +
                                          "\r\nConnection: close\r\n\r\n" + body);
        if (get_response_status(resp) != 200) return "";
        return forge::Json::parse(get_response_body(resp))["access_token"].get<std::string>();
    }

    void cleanup() {
        db->executeRaw("DELETE FROM users WHERE username LIKE '_covertest%'");
    }

    ~CoverFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        std::filesystem::remove_all(kDist);
        std::filesystem::remove_all(kNoMigrations);
        std::filesystem::remove_all(kStorage);
        std::filesystem::remove(kConf);
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

std::unique_ptr<CoverFixture> g_covers;
struct CoverCleanup {
    ~CoverCleanup() { g_covers.reset(); }
} g_coverCleanup;

CoverFixture& fixture() {
    if (!g_covers) g_covers = std::make_unique<CoverFixture>();
    return *g_covers;
}

std::string request(const std::string& method, const std::string& path, const std::string& token,
                    const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n";
    if (!token.empty()) req += "Authorization: Bearer " + token + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
    }
    req += "Connection: close\r\n\r\n" + body;
    return send_http_request(kCoverPort, req);
}

// Clear one owner's saved shades of a type, so each case starts from "nothing used".
void clearShades(int owner) {
    g_covers->db->execute("DELETE FROM cover_shades WHERE owner_id = $1", {std::to_string(owner)});
}

} // namespace

#define COVER_SETUP()                                                   \
    if (!canConnectToTestDb()) { SKIP("DB not available"); }            \
    auto& fx = fixture();                                               \
    if (!fx.ready) { SKIP("Server failed to start"); }                  \
    REQUIRE_FALSE(fx.token1.empty());                                   \
    REQUIRE_FALSE(fx.token2.empty())

TEST_CASE("Fix 54: twelve new items get twelve different shades, in order", "[covers]") {
    COVER_SETUP();
    clearShades(fx.user1);
    auto resp = request("GET", "/api/v1/covers?type=project&keys=1,2,3,4,5,6,7,8,9,10,11,12", fx.token1);
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    CHECK(j["type"] == "project");
    std::set<int> seen;
    for (int i = 1; i <= 12; ++i) {
        // Least used, ties to the lowest index: creation order walks 0..11.
        CHECK(j["shades"][std::to_string(i)].get<int>() == i - 1);
        seen.insert(j["shades"][std::to_string(i)].get<int>());
    }
    CHECK(seen.size() == 12);

    // The 13th takes the least used again (all at one: lowest index).
    auto next = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=project&keys=13", fx.token1)));
    CHECK(next["shades"]["13"] == 0);
}

TEST_CASE("Fix 54: assignment spreads across shades and fills the gaps", "[covers]") {
    COVER_SETUP();
    clearShades(fx.user1);
    // Repick three items onto shade 0, so 0 is the most used and 1 the least.
    for (const char* k : {"a", "b", "c"}) {
        REQUIRE(get_response_status(request("PUT", std::string("/api/v1/covers/album/") + k,
                                            fx.token1, R"({"shade":0})")) == 200);
    }
    auto j = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=album&keys=d&keys=e", fx.token1)));
    CHECK(j["shades"]["d"] == 1);
    CHECK(j["shades"]["e"] == 2);
    // Types count apart: a playlist starts at 0 even though albums use it.
    auto p = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=playlist&keys=d", fx.token1)));
    CHECK(p["shades"]["d"] == 0);
}

TEST_CASE("Fix 54: a saved shade never changes on its own", "[covers]") {
    COVER_SETUP();
    clearShades(fx.user1);
    auto first = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=folder&keys=7,8", fx.token1)));
    // More items arrive and the counts move; 7 and 8 keep their shades.
    request("GET", "/api/v1/covers?type=folder&keys=1,2,3,4,5", fx.token1);
    auto again = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=folder&keys=8,7,7", fx.token1)));
    CHECK(again["shades"]["7"] == first["shades"]["7"]);
    CHECK(again["shades"]["8"] == first["shades"]["8"]);
    CHECK(again["shades"].size() == 2);
}

TEST_CASE("Fix 54: repick saves the user's shade", "[covers]") {
    COVER_SETUP();
    clearShades(fx.user1);
    request("GET", "/api/v1/covers?type=project&keys=42", fx.token1);
    auto put = request("PUT", "/api/v1/covers/project/42", fx.token1, R"({"shade":9})");
    REQUIRE(get_response_status(put) == 200);
    auto pj = forge::Json::parse(get_response_body(put));
    CHECK(pj["key"] == "42");
    CHECK(pj["shade"] == 9);
    auto j = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=project&keys=42", fx.token1)));
    CHECK(j["shades"]["42"] == 9);
    // A repick of an item never seen before saves it too.
    REQUIRE(get_response_status(request("PUT", "/api/v1/covers/project/a1b2c3d4e5f60718",
                                        fx.token1, R"({"shade":11})")) == 200);
}

TEST_CASE("Fix 54: bad type, key, shade and key count are refused", "[covers]") {
    COVER_SETUP();
    CHECK(get_response_status(request("GET", "/api/v1/covers?type=song&keys=1", fx.token1)) == 400);
    CHECK(get_response_status(request("GET", "/api/v1/covers?type=project", fx.token1)) == 400);
    CHECK(get_response_status(request("GET", "/api/v1/covers?type=project&keys=a%20b", fx.token1)) == 400);
    CHECK(get_response_status(request("GET", "/api/v1/covers?type=project&keys=" + std::string(65, 'k'), fx.token1)) == 400);
    std::string many;
    for (int i = 0; i < 201; ++i) many += (i ? "," : "") + std::to_string(i);
    CHECK(get_response_status(request("GET", "/api/v1/covers?type=project&keys=" + many, fx.token1)) == 400);

    CHECK(get_response_status(request("PUT", "/api/v1/covers/project/1", fx.token1, R"({"shade":12})")) == 400);
    CHECK(get_response_status(request("PUT", "/api/v1/covers/project/1", fx.token1, R"({"shade":-1})")) == 400);
    CHECK(get_response_status(request("PUT", "/api/v1/covers/project/1", fx.token1, R"({"shade":"3"})")) == 400);
    CHECK(get_response_status(request("PUT", "/api/v1/covers/project/1", fx.token1, R"({"shade":2.5})")) == 400);
    CHECK(get_response_status(request("PUT", "/api/v1/covers/song/1", fx.token1, R"({"shade":1})")) == 400);
    CHECK(get_response_status(request("PUT", "/api/v1/covers/project/a%20b", fx.token1, R"({"shade":1})")) == 400);

    // Auth is required for both.
    CHECK(get_response_status(request("GET", "/api/v1/covers?type=project&keys=1", "")) == 401);
    CHECK(get_response_status(request("PUT", "/api/v1/covers/project/1", "", R"({"shade":1})")) == 401);
}

TEST_CASE("Fix 54: another owner can't read or change my shades", "[covers]") {
    COVER_SETUP();
    clearShades(fx.user1);
    clearShades(fx.user2);
    request("GET", "/api/v1/covers?type=playlist&keys=1,2", fx.token1);
    REQUIRE(get_response_status(request("PUT", "/api/v1/covers/playlist/2", fx.token1, R"({"shade":7})")) == 200);

    // User 2 asking for the same keys gets their own fresh shades, not user 1's.
    auto other = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=playlist&keys=2", fx.token2)));
    CHECK(other["shades"]["2"] == 0);
    REQUIRE(get_response_status(request("PUT", "/api/v1/covers/playlist/1", fx.token2, R"({"shade":5})")) == 200);

    auto mine = forge::Json::parse(get_response_body(
        request("GET", "/api/v1/covers?type=playlist&keys=1,2", fx.token1)));
    CHECK(mine["shades"]["1"] == 0);
    CHECK(mine["shades"]["2"] == 7);
}

TEST_CASE("Fix 54: concurrent first loads don't hand out the same shade", "[covers]") {
    COVER_SETUP();
    clearShades(fx.user1);
    forge::CoverShadeService svc(*fx.db);
    std::vector<std::thread> threads;
    for (int t = 0; t < 4; ++t) {
        threads.emplace_back([&svc, &fx, t]() {
            (void)svc.getOrAssign(fx.user1, "project", {"t" + std::to_string(t)});
        });
    }
    for (auto& th : threads) th.join();
    auto rows = fx.db->query("SELECT shade FROM cover_shades WHERE owner_id = $1 AND item_type = 'project'",
                             {std::to_string(fx.user1)});
    std::set<int> shades;
    for (const auto& r : rows) shades.insert(r.getInt("shade"));
    CHECK(rows.size() == 4);
    CHECK(shades.size() == 4);
}
