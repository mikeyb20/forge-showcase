// Fix list 59 (layout lane L3): per-user UI preferences (menu folders), migration 034.
#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <memory>
#include <set>
#include <string>
#include <thread>

#include "core/Server.h"
#include "db/Database.h"
#include "services/UiPrefsService.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"
#include "http_test_helpers.h"

using namespace forge::test;

namespace {

constexpr int kPrefsPort = 18953;
const char* const kConf = "/tmp/forge_test_uiprefs_server.conf";
const char* const kDist = "/tmp/forge_test_dist_uiprefs";
const char* const kNoMigrations = "/tmp/forge_no_migrations_uiprefs";
const char* const kStorage = "/tmp/forge_test_uiprefs_storage";

struct PrefsFixture {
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

    PrefsFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        dbConfig = makeTestDbConfig(2);
        db = std::make_unique<forge::Database>(dbConfig);
        cleanup();
        std::string hash = forge::Crypto::hashPassword("PrefsPass123!");
        for (const char* name : {"_uipreftest_user1", "_uipreftest_user2"}) {
            db->execute("INSERT INTO users (username, email, password_hash, role) "
                        "VALUES ($1::varchar, $1::varchar || '@test.com', $2, 'member')",
                        {name, hash});
        }
        user1 = db->queryOne("SELECT id FROM users WHERE username = '_uipreftest_user1'")->getInt("id");
        user2 = db->queryOne("SELECT id FROM users WHERE username = '_uipreftest_user2'")->getInt("id");

        {
            std::ofstream f(kConf);
            f << "port=" << kPrefsPort << "\n"
              << "listen_address=127.0.0.1\n"
              << "connection_timeout_seconds=10\n"
              << "max_connections=10\n"
              << "frontend_dist_path=" << kDist << "\n"
              << "storage_path=" << kStorage << "\n"
              << "db_connection=" << TEST_DB_CONN << "\n"
              << "db_pool_size=2\n"
              << "jwt_secret=test_jwt_secret_uiprefs\n"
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
        ready = wait_for_server(kPrefsPort);
        if (ready) {
            token1 = login("_uipreftest_user1");
            token2 = login("_uipreftest_user2");
        }
    }

    std::string login(const std::string& username) {
        std::string body = R"({"username_or_email":")" + username + R"(","password":"PrefsPass123!"})";
        auto resp = send_http_request(kPrefsPort,
                                      "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                                      "Content-Type: application/json\r\nContent-Length: " +
                                          std::to_string(body.size()) +
                                          "\r\nConnection: close\r\n\r\n" + body);
        if (get_response_status(resp) != 200) return "";
        return forge::Json::parse(get_response_body(resp))["access_token"].get<std::string>();
    }

    void cleanup() {
        db->executeRaw("DELETE FROM users WHERE username LIKE '_uipreftest%'");
    }

    ~PrefsFixture() {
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

std::unique_ptr<PrefsFixture> g_prefs;
struct PrefsCleanup {
    ~PrefsCleanup() { g_prefs.reset(); }
} g_prefsCleanup;

PrefsFixture& fixture() {
    if (!g_prefs) g_prefs = std::make_unique<PrefsFixture>();
    return *g_prefs;
}

std::string request(const std::string& method, const std::string& path, const std::string& token,
                    const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n";
    if (!token.empty()) req += "Authorization: Bearer " + token + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
    }
    req += "Connection: close\r\n\r\n" + body;
    return send_http_request(kPrefsPort, req);
}


forge::JsonValue menuValue(const std::string& resp) {
    return forge::Json::parse(get_response_body(resp))["value"];
}

std::string putMenu(const std::string& token, const std::string& valueJson) {
    return request("PUT", "/api/v1/me/ui-prefs/nav_menu", token, R"({"value":)" + valueJson + "}");
}

void clearPrefs(int user) {
    g_prefs->db->execute("DELETE FROM user_ui_prefs WHERE user_id = $1", {std::to_string(user)});
}

const char* const kTwoFolders = R"({"folders":[
  {"id":"daily","name":"  Daily  ","items":["/","/notes","/calendar","/assistant","/chat"]},
  {"id":"rest","name":"Rest","items":["/files","/photos","/music","/library","/projects","/calculator","/activity"]}]})";

} // namespace

#define PREFS_SETUP()                                                   \
    if (!canConnectToTestDb()) { SKIP("DB not available"); }            \
    auto& fx = fixture();                                               \
    if (!fx.ready) { SKIP("Server failed to start"); }                  \
    REQUIRE_FALSE(fx.token1.empty());                                   \
    REQUIRE_FALSE(fx.token2.empty())

TEST_CASE("Fix 59: an unsaved menu reads as null", "[ui_prefs]") {
    PREFS_SETUP();
    clearPrefs(fx.user1);
    auto resp = request("GET", "/api/v1/me/ui-prefs/nav_menu", fx.token1);
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    CHECK(j["key"] == "nav_menu");
    CHECK(j["value"].is_null());
    CHECK(j["updated_at"].is_null());
}

TEST_CASE("Fix 59: a saved menu survives and is the same on every read", "[ui_prefs]") {
    PREFS_SETUP();
    clearPrefs(fx.user1);
    auto put = putMenu(fx.token1, kTwoFolders);
    REQUIRE(get_response_status(put) == 200);
    auto saved = menuValue(put);
    CHECK(saved["folders"].size() == 2);
    CHECK(saved["folders"][0]["name"] == "Daily");  // trimmed
    CHECK(saved["folders"][0]["items"].size() == 5);

    auto got = request("GET", "/api/v1/me/ui-prefs/nav_menu", fx.token1);
    REQUIRE(get_response_status(got) == 200);
    CHECK(menuValue(got) == saved);
    CHECK(forge::Json::parse(get_response_body(got))["updated_at"].is_string());

    // Saving again replaces it (reset to default is just another save).
    auto again = putMenu(fx.token1, R"({"folders":[{"id":"all","name":"All","items":[]}]})");
    REQUIRE(get_response_status(again) == 200);
    CHECK(menuValue(again)["folders"].size() == 1);
    CHECK(menuValue(again)["folders"][0]["items"].size() == forge::UiPrefsService::navPaths().size());
}

TEST_CASE("Fix 59: every menu page appears exactly once", "[ui_prefs]") {
    PREFS_SETUP();
    clearPrefs(fx.user1);
    // A repeat, an unknown path and a missing page.
    auto put = putMenu(fx.token1, R"({"folders":[
      {"id":"a","name":"A","items":["/notes","/notes","/nope","/"]},
      {"id":"b","name":"B","items":["/files"]},
      {"id":"empty","name":"Empty","items":[]}]})");
    REQUIRE(get_response_status(put) == 200);
    auto v = menuValue(put);
    CHECK(v["folders"][0]["items"] == forge::JsonValue::array({"/notes", "/"}));
    CHECK(v["folders"][1]["items"] == forge::JsonValue::array({"/files"}));
    // The pages left out land at the end of the last folder, in menu order.
    std::set<std::string> all;
    std::size_t count = 0;
    for (const auto& f : v["folders"]) {
        for (const auto& p : f["items"]) {
            all.insert(p.get<std::string>());
            ++count;
        }
    }
    CHECK(count == forge::UiPrefsService::navPaths().size());
    CHECK(all.size() == count);
    CHECK(v["folders"][2]["items"][0] == "/calendar");
}

TEST_CASE("Fix 59: bad shapes are refused with 400", "[ui_prefs]") {
    PREFS_SETUP();
    for (const char* bad : {
             R"([])",
             R"({"folders":[]})",
             R"({"folders":"x"})",
             R"({"folders":[{"id":"A B","name":"x","items":[]}]})",
             R"({"folders":[{"id":"a","name":"   ","items":[]}]})",
             R"({"folders":[{"id":"a","name":"x","items":[]},{"id":"a","name":"y","items":[]}]})",
             R"({"folders":[{"id":"a","name":"x","items":[1]}]})",
             R"({"folders":[{"id":"a","name":"0123456789012345678901234567890123456789x","items":[]}]})",
         }) {
        INFO(bad);
        CHECK(get_response_status(putMenu(fx.token1, bad)) == 400);
    }
    // 21 folders is one too many.
    std::string many = R"({"folders":[)";
    for (int i = 0; i < 21; ++i) {
        if (i) many += ",";
        many += R"({"id":"f)" + std::to_string(i) + R"(","name":"F","items":[]})";
    }
    many += "]}";
    CHECK(get_response_status(putMenu(fx.token1, many)) == 400);
    CHECK(get_response_status(request("PUT", "/api/v1/me/ui-prefs/nav_menu", fx.token1, R"({"folders":[]})")) == 400);
}

TEST_CASE("Fix 59: only known keys, only with a login", "[ui_prefs]") {
    PREFS_SETUP();
    CHECK(get_response_status(request("GET", "/api/v1/me/ui-prefs/theme", fx.token1)) == 404);
    CHECK(get_response_status(request("PUT", "/api/v1/me/ui-prefs/theme", fx.token1, R"({"value":1})")) == 404);
    CHECK(get_response_status(request("GET", "/api/v1/me/ui-prefs/nav_menu", "")) == 401);
    CHECK(get_response_status(putMenu("", kTwoFolders)) == 401);
}

TEST_CASE("Fix 59: each user has their own menu", "[ui_prefs]") {
    PREFS_SETUP();
    clearPrefs(fx.user1);
    clearPrefs(fx.user2);
    REQUIRE(get_response_status(putMenu(fx.token1, kTwoFolders)) == 200);
    CHECK(menuValue(request("GET", "/api/v1/me/ui-prefs/nav_menu", fx.token2)).is_null());
}
