// Fix list 80 (game demos, lane A): game builds served under /games/, the games
// pass cookie, and the games API (list, builds, admin request files).
#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "auth/AuthService.h"
#include "core/Server.h"
#include "db/Database.h"
#include "services/GamesService.h"
#include "api/GamesController.h"
#include "core/HttpParser.h"
#include "util/Config.h"
#include "util/CookieUtil.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"
#include "http_test_helpers.h"

using namespace forge::test;
namespace fs = std::filesystem;

namespace {

constexpr int kGamesPort = 18954;
const char* const kConf = "/tmp/forge_test_games_server.conf";
const char* const kDist = "/tmp/forge_test_dist_games";
const char* const kNoMigrations = "/tmp/forge_no_migrations_games";
const char* const kStorage = "/tmp/forge_test_games_storage";
const char* const kGames = "/tmp/forge_test_games_root";
const char* const kJwtSecret = "test_jwt_secret_games";

const std::string kLive = "aaaaaaaaaaaa";
const std::string kOld = "bbbbbbbbbbbb";
const std::string kWaiting = "cccccccccccc";

void writeFile(const fs::path& path, const std::string& body) {
    fs::create_directories(path.parent_path());
    std::ofstream f(path, std::ios::binary | std::ios::trunc);
    f << body;
}

std::string manifest(const std::string& slug, const std::string& commit, const std::string& builtAt,
                     const std::string& saveVersion = "\"3\"") {
    return R"({"slug":")" + slug + R"(","title":"Arcane Bastion","repo":"mikeyb20/arcane_bastion",)"
           R"("commit":")" + commit + R"(","built_at":")" + builtAt +
           R"(","size_bytes":1234,"save_version":)" + saveVersion + R"(,"live":false})";
}

// 100 KB of a repeating byte pattern: bigger than one 64 KB chunk, so the
// streamed (sendfile) path is used, and every offset has a known byte.
std::string bigBody() {
    std::string s(100 * 1024, '\0');
    for (size_t i = 0; i < s.size(); ++i) s[i] = static_cast<char>('a' + (i % 26));
    return s;
}

// games_path with one game (live, an older build, a build waiting for OK, an
// unfinished dot-folder), one folder without builds, and a requests/ folder.
void makeGamesTree(const fs::path& root) {
    fs::remove_all(root);
    const fs::path game = root / "arcane_bastion";
    writeFile(game / "manifest.json", manifest("arcane_bastion", kLive, "2026-12-13T10:00:00Z"));
    for (const auto& [commit, at] : {std::pair{kLive, "2026-12-13T10:00:00Z"},
                                     std::pair{kOld, "2026-12-12T10:00:00Z"},
                                     std::pair{kWaiting, "2026-12-13T11:00:00Z"}}) {
        const fs::path b = game / "builds" / commit;
        writeFile(b / "manifest.json", manifest("arcane_bastion", commit, at,
                                                commit == kWaiting ? "\"4\"" : "\"3\""));
        writeFile(b / "index.html", "<!doctype html><title>" + commit + "</title>");
        writeFile(b / "arcane_bastion.wasm", std::string("\0asm\1\0\0\0", 8) + "wasm-" + commit);
        writeFile(b / "arcane_bastion.data", bigBody());
        writeFile(b / ".secret", "hidden");
    }
    writeFile(game / "builds" / ".incoming-dddddddddddd" / "manifest.json",
              manifest("arcane_bastion", "dddddddddddd", "2026-12-14T00:00:00Z"));
    writeFile(game / "status.json",
              R"({"at":"2026-12-13T11:05:00Z","ok":true,"commit":")" + kWaiting +
                  R"(","step":"waiting","log_tail":"line 1\nline 2","waiting":")" + kWaiting +
                  R"(","waiting_reason":"save version 3 -> 4",)"
                  R"("done_requests":[{"id":"1-arcane_bastion-rebuild","action":"rebuild","commit":null,)"
                  R"("at":"2026-12-13T09:00:00Z","done_at":"2026-12-13T09:05:00Z","ok":true,"message":"built"}]})");
    fs::create_directories(root / "empty_game");
    fs::create_directories(root / "requests");
    // A symlink inside a build that points outside it must never be served.
    writeFile(root / "outside.txt", "outside");
    fs::create_symlink(root / "outside.txt", game / "builds" / kLive / "escape.txt");
}

std::string readAll(const fs::path& p) {
    std::ifstream f(p, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(f), {});
}

int countRequestFiles(const fs::path& dir) {
    int n = 0;
    for (const auto& de : fs::directory_iterator(dir)) {
        if (de.path().filename().string()[0] != '.') ++n;
    }
    return n;
}

} // namespace

// ─── Names ──────────────────────────────────────────────────

TEST_CASE("Games: slug, commit and file name checks", "[games]") {
    using forge::GamesService;
    CHECK(GamesService::isValidSlug("arcane_bastion"));
    CHECK(GamesService::isValidSlug("stub-game2"));
    CHECK_FALSE(GamesService::isValidSlug(""));
    CHECK_FALSE(GamesService::isValidSlug("_hidden"));
    CHECK_FALSE(GamesService::isValidSlug("Arcane"));
    CHECK_FALSE(GamesService::isValidSlug("a/b"));
    CHECK_FALSE(GamesService::isValidSlug(".."));
    CHECK_FALSE(GamesService::isValidSlug(std::string(65, 'a')));

    CHECK(GamesService::isValidCommit("abc1234"));
    CHECK(GamesService::isValidCommit(std::string(40, 'f')));
    CHECK_FALSE(GamesService::isValidCommit("abc123"));
    CHECK_FALSE(GamesService::isValidCommit("ABC1234"));
    CHECK_FALSE(GamesService::isValidCommit("abc123g"));
    CHECK_FALSE(GamesService::isValidCommit(std::string(41, 'a')));

    CHECK(GamesService::isValidFileName("arcane_bastion.wasm"));
    CHECK_FALSE(GamesService::isValidFileName(".secret"));
    CHECK_FALSE(GamesService::isValidFileName("../manifest.json"));
    CHECK_FALSE(GamesService::isValidFileName("a/b.js"));
    CHECK_FALSE(GamesService::isValidFileName(std::string("a\0b", 3)));
}

// ─── GamesService on a folder ───────────────────────────────

TEST_CASE("Games: list shows games with a live or waiting build", "[games]") {
    const fs::path root = "/tmp/forge_test_games_unit_list";
    makeGamesTree(root);
    forge::GamesService svc(root.string() + "/");

    auto result = svc.listGames();
    REQUIRE(result.isOk());
    const auto& body = result.value();
    CHECK(body["next_cursor"].is_null());
    REQUIRE(body["games"].size() == 1);  // empty_game and requests/ are not games
    const auto& g = body["games"][0];
    CHECK(g["slug"] == "arcane_bastion");
    CHECK(g["title"] == "Arcane Bastion");
    CHECK(g["repo"] == "mikeyb20/arcane_bastion");
    CHECK(g["live"]["commit"] == kLive);
    CHECK(g["live"]["live"] == true);
    CHECK(g["live"]["save_version"] == "3");
    CHECK(g["waiting"]["commit"] == kWaiting);
    CHECK(g["waiting"]["live"] == false);

    // No live build yet, only one waiting: still listed, live is null.
    fs::remove(root / "arcane_bastion" / "manifest.json");
    auto again = svc.listGames();
    REQUIRE(again.value()["games"].size() == 1);
    CHECK(again.value()["games"][0]["live"].is_null());
    CHECK(again.value()["games"][0]["title"] == "Arcane Bastion");

    // A broken manifest is skipped, not an error.
    writeFile(root / "arcane_bastion" / "manifest.json", "{not json");
    fs::remove(root / "arcane_bastion" / "status.json");
    CHECK(svc.listGames().value()["games"].empty());

    // Feature off: an empty list, and every read is a 404.
    forge::GamesService off("");
    CHECK_FALSE(off.enabled());
    CHECK(off.listGames().value()["games"].empty());
    CHECK(off.builds("arcane_bastion").error().code == forge::ErrorCode::NotFound);
    CHECK(off.liveManifest("arcane_bastion").error().code == forge::ErrorCode::NotFound);
    fs::remove_all(root);
}

TEST_CASE("Games: builds view for admins", "[games]") {
    const fs::path root = "/tmp/forge_test_games_unit_builds";
    makeGamesTree(root);
    forge::GamesService svc(root.string());

    auto result = svc.builds("arcane_bastion");
    REQUIRE(result.isOk());
    const auto& b = result.value();
    CHECK(b["live"]["commit"] == kLive);
    CHECK(b["waiting"]["commit"] == kWaiting);
    CHECK(b["next_cursor"].is_null());
    // Newest built_at first; the dot-folder is not a build.
    REQUIRE(b["builds"].size() == 3);
    CHECK(b["builds"][0]["commit"] == kWaiting);
    CHECK(b["builds"][1]["commit"] == kLive);
    CHECK(b["builds"][1]["live"] == true);
    CHECK(b["builds"][2]["commit"] == kOld);
    CHECK(b["builds"][2]["live"] == false);
    CHECK(b["last_build"]["ok"] == true);
    CHECK(b["last_build"]["step"] == "waiting");
    CHECK(b["last_build"]["log_tail"] == "line 1\nline 2");
    REQUIRE(b["requests"].size() == 1);
    CHECK(b["requests"][0]["action"] == "rebuild");
    CHECK(b["requests"][0]["ok"] == true);

    CHECK(svc.builds("empty_game").value()["builds"].empty());
    CHECK(svc.builds("no_such_game").error().code == forge::ErrorCode::NotFound);
    CHECK(svc.builds("../etc").error().code == forge::ErrorCode::NotFound);

    // A nested last_build with a long log: capped at 8 KB, still valid UTF-8.
    std::string log = "\xC3\xA9" + std::string(9000, 'x');
    forge::JsonValue status = {{"last_build", {{"at", "2026-12-13T12:00:00Z"}, {"ok", false},
                                               {"commit", kLive}, {"log_tail", log}}}};
    writeFile(root / "arcane_bastion" / "status.json", status.dump());
    auto nested = svc.builds("arcane_bastion").value();
    CHECK(nested["last_build"]["ok"] == false);
    CHECK(nested["last_build"]["log_tail"].get<std::string>().size() == forge::GamesService::kMaxLogTailBytes);
    CHECK(nested["waiting"].is_null());
    fs::remove_all(root);
}

TEST_CASE("Games: admin requests become files for the build script", "[games]") {
    const fs::path root = "/tmp/forge_test_games_unit_requests";
    makeGamesTree(root);
    forge::GamesService svc(root.string());
    const fs::path requests = root / "requests";

    auto r = svc.request("arcane_bastion", "rebuild", "ignored", 7);
    REQUIRE(r.isOk());
    const auto& req = r.value()["request"];
    CHECK(req["action"] == "rebuild");
    CHECK(req["slug"] == "arcane_bastion");
    CHECK(req["commit"].is_null());
    CHECK(req["requested_by"] == 7);
    const std::string id = req["id"].get<std::string>();
    const fs::path file = requests / (id + ".json");
    REQUIRE(fs::is_regular_file(file));
    // 0640 whatever the umask: the build user reads it through the group.
    CHECK((fs::status(file).permissions() & fs::perms::all) ==
          (fs::perms::owner_read | fs::perms::owner_write | fs::perms::group_read));
    auto onDisk = forge::Json::parse(readAll(file));
    CHECK(onDisk == req);
    CHECK(countRequestFiles(requests) == 1);

    // Pending requests show in the builds view, before the done ones.
    auto view = svc.builds("arcane_bastion").value();
    REQUIRE(view["requests"].size() == 2);
    CHECK(view["requests"][0]["id"] == id);
    CHECK(view["requests"][0]["done_at"].is_null());

    // Same action again while it waits: refused, nothing new written.
    CHECK(svc.request("arcane_bastion", "rebuild", "", 7).error().code == forge::ErrorCode::Conflict);
    CHECK(countRequestFiles(requests) == 1);

    auto live = svc.request("arcane_bastion", "make-live", kWaiting, 7);
    REQUIRE(live.isOk());
    CHECK(live.value()["request"]["commit"] == kWaiting);
    CHECK(svc.request("arcane_bastion", "make-live", "eeeeeeeeeeee", 7).error().code ==
          forge::ErrorCode::NotFound);
    CHECK(svc.request("arcane_bastion", "make-live", "not-hex", 7).error().code ==
          forge::ErrorCode::BadRequest);
    CHECK(svc.request("arcane_bastion", "rollback", "", 7).isOk());
    CHECK(svc.request("arcane_bastion", "delete", "", 7).error().code == forge::ErrorCode::BadRequest);
    CHECK(svc.request("no_such_game", "rebuild", "", 7).error().code == forge::ErrorCode::NotFound);
    CHECK(countRequestFiles(requests) == 3);
    for (const auto& de : fs::directory_iterator(requests)) {
        CHECK(de.path().filename().string().rfind(".tmp-", 0) != 0);  // no half files left
    }

    // Rollback needs a build other than the live one.
    fs::remove_all(root / "arcane_bastion" / "builds" / kOld);
    fs::remove_all(root / "arcane_bastion" / "builds" / kWaiting);
    fs::remove_all(requests);
    CHECK(svc.request("arcane_bastion", "rollback", "", 7).error().code == forge::ErrorCode::Conflict);
    // The requests folder is made when missing (the setup paste normally makes it).
    CHECK(svc.request("arcane_bastion", "rebuild", "", 7).isOk());
    fs::remove_all(root);
}

TEST_CASE("Games: build file paths never leave their build folder", "[games]") {
    const fs::path root = "/tmp/forge_test_games_unit_paths";
    makeGamesTree(root);
    forge::GamesService svc(root.string());
    CHECK_FALSE(svc.buildFilePath("arcane_bastion", kLive, "index.html").empty());
    CHECK(svc.buildFilePath("arcane_bastion", kLive, "escape.txt").empty());  // symlink out
    CHECK(svc.buildFilePath("arcane_bastion", kLive, ".secret").empty());
    CHECK(svc.buildFilePath("arcane_bastion", kLive, "../manifest.json").empty());
    CHECK(svc.buildFilePath("arcane_bastion", kLive, "missing.js").empty());
    CHECK(svc.buildFilePath("arcane_bastion", "dddddddddddd", "manifest.json").empty());
    CHECK(svc.buildFilePath("../arcane_bastion", kLive, "index.html").empty());
    fs::remove_all(root);
}

// ─── Games pass ─────────────────────────────────────────────

TEST_CASE("Games pass: its own token, refused as a login and vice versa", "[games][auth]") {
    ensureCryptoInit();
    auto config = makeTestDbConfig(1);
    config.set("jwt_secret", kJwtSecret);
    forge::Database db(config);
    forge::AuthService auth(db, config);

    std::string pass = auth.createGamePass(42, "member");
    auto claims = auth.validateGamePass(pass);
    REQUIRE(claims);
    CHECK(claims->userId == 42);
    CHECK(claims->role == "member");
    auto now = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    CHECK(claims->expiresAt >= now + forge::AuthService::kGamePassTtlSeconds - 5);
    CHECK(claims->expiresAt <= now + forge::AuthService::kGamePassTtlSeconds + 5);

    // A pass never logs in to the API, and a login token is not a pass.
    CHECK_FALSE(auth.validateAccessToken(pass));
    std::string access = auth.createAccessToken(42, "admin");
    CHECK(auth.validateAccessToken(access));
    CHECK_FALSE(auth.validateGamePass(access));

    // Tampered payload (role raised) fails the signature.
    auto dot1 = pass.find('.');
    auto dot2 = pass.find('.', dot1 + 1);
    auto payload = forge::Json::parse(forge::Crypto::base64urlDecode(pass.substr(dot1 + 1, dot2 - dot1 - 1)));
    CHECK(payload["aud"] == "games");
    payload["role"] = "admin";
    std::string forged = pass.substr(0, dot1 + 1) + forge::Crypto::base64urlEncode(payload.dump()) +
                         pass.substr(dot2);
    CHECK_FALSE(auth.validateGamePass(forged));
    CHECK_FALSE(auth.validateGamePass(""));
    CHECK_FALSE(auth.validateGamePass("a.b.c"));
}

TEST_CASE("Games pass cookie: HttpOnly, Strict, only for /games/", "[games][cookie]") {
    auto c = forge::CookieUtil::buildGamePassCookie("tok", 43200, true);
    CHECK(c.rfind("forge_game_pass=tok;", 0) == 0);
    CHECK(c.find("; HttpOnly") != std::string::npos);
    CHECK(c.find("; Secure") != std::string::npos);
    CHECK(c.find("; SameSite=Strict") != std::string::npos);
    CHECK(c.find("; Path=/games/") != std::string::npos);
    CHECK(c.find("; Max-Age=43200") != std::string::npos);
    CHECK(forge::CookieUtil::buildGamePassCookie("tok", 1, false).find("Secure") == std::string::npos);
    CHECK(forge::CookieUtil::isSecureProto("HTTPS"));
    CHECK_FALSE(forge::CookieUtil::isSecureProto("http"));
    CHECK_FALSE(forge::CookieUtil::isSecureProto(""));
}

// ─── Over HTTP ──────────────────────────────────────────────

namespace {

struct GamesFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> db;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string memberToken;
    std::string adminToken;

    int port = kGamesPort;
    std::string conf = kConf;

    // `extra`: more server.conf lines (the games-origin fixture); `confPath` its own file.
    explicit GamesFixture(int listenPort = kGamesPort, const std::string& extra = "",
                          const std::string& confPath = kConf)
        : port(listenPort), conf(confPath) {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        dbConfig = makeTestDbConfig(2);
        db = std::make_unique<forge::Database>(dbConfig);
        cleanup();
        std::string hash = forge::Crypto::hashPassword("GamesPass123!");
        db->execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                    "('_gamestest_member', '_gamestest_member@test.com', $1, 'member'), "
                    "('_gamestest_admin', '_gamestest_admin@test.com', $1, 'admin')",
                    {hash});
        makeGamesTree(kGames);
        {
            std::ofstream f(conf);
            f << extra
              << "port=" << port << "\n"
              << "listen_address=127.0.0.1\n"
              << "trusted_proxies=127.0.0.1\n"
              << "connection_timeout_seconds=10\n"
              << "max_connections=10\n"
              << "frontend_dist_path=" << kDist << "\n"
              << "storage_path=" << kStorage << "\n"
              << "games_path=" << kGames << "\n"
              << "db_connection=" << TEST_DB_CONN << "\n"
              << "db_pool_size=2\n"
              << "jwt_secret=" << kJwtSecret << "\n"
              << "migrations_path=" << kNoMigrations << "\n"
              << "log_level=error\n"
              << "general_rate_limit_max=10000\n"
              << "general_rate_limit_refill=1000\n"
              << "auth_rate_limit_max=1000\n"
              << "auth_rate_limit_refill=100\n";
        }
        fs::create_directories(kDist);
        { std::ofstream f(std::string(kDist) + "/index.html"); f << "<html>spa</html>"; }
        fs::create_directories(kNoMigrations);
        fs::create_directories(kStorage);

        serverConfig = forge::Config::load(conf);
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });
        ready = wait_for_server(port);
        if (ready) {
            memberToken = login("_gamestest_member");
            adminToken = login("_gamestest_admin");
        }
    }

    std::string login(const std::string& username) {
        std::string body = R"({"username_or_email":")" + username + R"(","password":"GamesPass123!"})";
        auto resp = send_http_request(port,
                                      "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                                      "Content-Type: application/json\r\nContent-Length: " +
                                          std::to_string(body.size()) +
                                          "\r\nConnection: close\r\n\r\n" + body);
        if (get_response_status(resp) != 200) return "";
        return forge::Json::parse(get_response_body(resp))["access_token"].get<std::string>();
    }

    void cleanup() {
        db->executeRaw("DELETE FROM sessions WHERE user_id IN "
                       "(SELECT id FROM users WHERE username LIKE '_gamestest%')");
        db->executeRaw("DELETE FROM users WHERE username LIKE '_gamestest%'");
    }

    ~GamesFixture() {
        server->shutdown();
        serverThread.join();
        cleanup();
        for (const char* p : {kDist, kNoMigrations, kStorage, kGames}) fs::remove_all(p);
        fs::remove(conf);
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

std::unique_ptr<GamesFixture> g_games;
struct GamesCleanup {
    ~GamesCleanup() { g_games.reset(); }
} g_gamesCleanup;

void resetSplitFixture();

GamesFixture& fixture() {
    resetSplitFixture();  // one server at a time: they share the games tree and users
    if (!g_games) g_games = std::make_unique<GamesFixture>();
    REQUIRE(g_games->ready);
    REQUIRE_FALSE(g_games->memberToken.empty());
    REQUIRE_FALSE(g_games->adminToken.empty());
    return *g_games;
}

std::string request(const std::string& method, const std::string& path,
                    const std::string& bearer = "", const std::string& extraHeaders = "",
                    int port = kGamesPort, const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n";
    if (!bearer.empty()) req += "Authorization: Bearer " + bearer + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
    } else if (method == "POST") {
        req += "Content-Length: 0\r\n";
    }
    req += extraHeaders + "Connection: close\r\n\r\n" + body;
    return send_http_request(port, req);
}

std::string header(const std::string& resp, const std::string& name) {
    auto end = resp.find("\r\n\r\n");
    std::string head = resp.substr(0, end);
    std::string key = "\r\n" + name + ": ";
    auto pos = head.find(key);
    if (pos == std::string::npos) return "";
    pos += key.size();
    return head.substr(pos, head.find("\r\n", pos) - pos);
}

const std::string kTicketBody =
    R"({"commit":")" + std::string("aaaaaaaaaaaa") + R"(","data":"forge-7-arcane-bastion","built_at":"2026-12-13T10:00:00Z"})";

// POST /ticket as this user; returns the start URL it gives.
std::string getTicketUrl(const std::string& bearer, int port = kGamesPort) {
    auto resp = request("POST", "/api/v1/games/arcane_bastion/ticket", bearer, "", port, kTicketBody);
    REQUIRE(get_response_status(resp) == 200);
    return forge::Json::parse(get_response_body(resp))["url"].get<std::string>();
}

// The path part of a start URL ("/games/<slug>/start?ticket=...").
std::string pathOf(const std::string& url) {
    auto p = url.find("/games/");
    REQUIRE(p != std::string::npos);
    return url.substr(p);
}

// Ticket + start page as this user; returns "forge_game_pass=<token>" for a Cookie header.
std::string getPass(const std::string& bearer, const std::string& extra = "") {
    auto resp = request("GET", pathOf(getTicketUrl(bearer)), "", extra);
    REQUIRE(get_response_status(resp) == 200);
    std::string setCookie = header(resp, "Set-Cookie");
    return setCookie.substr(0, setCookie.find(';'));
}

} // namespace

TEST_CASE("Games HTTP: /games/* needs the games pass, set by a one-use start ticket",
          "[games][integration]") {
    auto& f = fixture();
    const std::string url = "/games/arcane_bastion/b/" + kLive + "/index.html";

    auto none = request("GET", url);
    CHECK(get_response_status(none) == 401);
    CHECK(header(none, "Cache-Control") == "no-store");
    // A login token, as a header or smuggled into the cookie, is not a pass.
    CHECK(get_response_status(request("GET", url, f.memberToken)) == 401);
    CHECK(get_response_status(request("GET", url, "", "Cookie: forge_game_pass=" + f.memberToken + "\r\n")) == 401);
    CHECK(get_response_status(request("GET", "/games/arcane_bastion/manifest.json")) == 401);
    // The old route that set the pass from Forge's own origin is gone (audit S-03).
    CHECK(get_response_status(request("POST", "/api/v1/games/arcane_bastion/pass", f.memberToken)) == 404);

    // A ticket needs a login and a well-formed build to open.
    CHECK(get_response_status(request("POST", "/api/v1/games/arcane_bastion/ticket", "", "",
                                      kGamesPort, kTicketBody)) == 401);
    for (const std::string& bad : std::vector<std::string>{
             R"({"commit":"aaaaaaaaaaaa"})",
             R"({"commit":"../etc","data":"forge-7-x","built_at":""})",
             R"({"commit":"aaaaaaaaaaaa","data":"x\" onload=\"y","built_at":""})",
             R"({"commit":"aaaaaaaaaaaa","data":"forge-7-x","built_at":"<script>"})"}) {
        INFO(bad);
        CHECK(get_response_status(request("POST", "/api/v1/games/arcane_bastion/ticket", f.memberToken,
                                          "", kGamesPort, bad)) == 400);
    }
    CHECK(get_response_status(request("POST", "/api/v1/games/Bad!/ticket", f.memberToken, "",
                                      kGamesPort, kTicketBody)) == 404);

    // No games origin here: the start page is on Forge's own origin.
    const std::string startUrl = getTicketUrl(f.memberToken);
    CHECK(startUrl.rfind("/games/arcane_bastion/start?ticket=", 0) == 0);
    auto start = request("GET", startUrl);
    REQUIRE(get_response_status(start) == 200);
    CHECK(header(start, "Content-Type").find("text/html") == 0);
    CHECK(header(start, "Cache-Control") == "no-store");
    const std::string page = get_response_body(start);
    CHECK(page.find(R"(data-next="/games/arcane_bastion/b/aaaaaaaaaaaa/index.html?data=forge-7-arcane-bastion")") !=
          std::string::npos);
    CHECK(page.find(R"(data-built="2026-12-13T10:00:00Z")") != std::string::npos);
    CHECK(page.find(R"(src="/games/_forge/start.js")") != std::string::npos);
    std::string setCookie = header(start, "Set-Cookie");
    CHECK(setCookie.find("forge_game_pass=") == 0);
    CHECK(setCookie.find("; HttpOnly") != std::string::npos);
    CHECK(setCookie.find("; SameSite=Strict") != std::string::npos);
    CHECK(setCookie.find("; Path=/games/") != std::string::npos);
    CHECK(setCookie.find("; Secure") == std::string::npos);  // plain HTTP here

    // One use only; an unknown ticket or another game's is refused, with no cookie.
    auto again = request("GET", startUrl);
    CHECK(get_response_status(again) == 401);
    CHECK(header(again, "Set-Cookie").empty());
    CHECK(get_response_status(request("GET", "/games/arcane_bastion/start?ticket=nope")) == 401);
    CHECK(get_response_status(request("GET", "/games/arcane_bastion/start")) == 401);
    const std::string other = getTicketUrl(f.memberToken);
    CHECK(get_response_status(request("GET", "/games/empty_game/start?ticket=" +
                                                 other.substr(other.find('=') + 1))) == 401);
    CHECK(get_response_status(request("GET", other)) == 401);  // spent by the wrong-game try

    auto viaProxy = request("GET", getTicketUrl(f.memberToken), "", "X-Forwarded-Proto: https\r\n");
    CHECK(header(viaProxy, "Set-Cookie").find("; Secure") != std::string::npos);

    // The pass is never accepted as a login.
    std::string cookie = setCookie.substr(0, setCookie.find(';'));
    std::string passToken = cookie.substr(cookie.find('=') + 1);
    CHECK(get_response_status(request("GET", "/api/v1/games", passToken)) == 401);

    auto ok = request("GET", url, "", "Cookie: other=1; " + cookie + "\r\n");
    CHECK(get_response_status(ok) == 200);
    CHECK(get_response_body(ok) == "<!doctype html><title>" + kLive + "</title>");

    // The start page's script: the dist copy when there is one, else a plain redirect.
    auto script = request("GET", "/games/_forge/start.js");
    REQUIRE(get_response_status(script) == 200);
    CHECK(header(script, "Content-Type").find("text/javascript") == 0);
    CHECK(get_response_body(script).find("location.replace") != std::string::npos);

    // The live manifest over the API (Bearer login), for the play page's update check.
    CHECK(get_response_status(request("GET", "/api/v1/games/arcane_bastion/manifest")) == 401);
    auto m = request("GET", "/api/v1/games/arcane_bastion/manifest", f.memberToken);
    REQUIRE(get_response_status(m) == 200);
    CHECK(forge::Json::parse(get_response_body(m))["commit"] == kLive);
    CHECK(header(m, "Cache-Control") == "no-store");
}

TEST_CASE("Games HTTP: manifest uncached, build files cached for good with exact bytes", "[games][integration]") {
    auto& f = fixture();
    const std::string cookie = "Cookie: " + getPass(f.memberToken) + "\r\n";

    auto m = request("GET", "/games/arcane_bastion/manifest.json", "", cookie);
    REQUIRE(get_response_status(m) == 200);
    CHECK(header(m, "Cache-Control") == "no-store");
    auto mj = forge::Json::parse(get_response_body(m));
    CHECK(mj["commit"] == kLive);
    CHECK(mj["live"] == true);

    const std::string base = "/games/arcane_bastion/b/" + kLive + "/";
    auto wasm = request("GET", base + "arcane_bastion.wasm", "", cookie);
    REQUIRE(get_response_status(wasm) == 200);
    CHECK(header(wasm, "Content-Type") == "application/wasm");
    CHECK(header(wasm, "Cache-Control") == "private, max-age=31536000, immutable");
    CHECK(get_response_body(wasm) == std::string("\0asm\1\0\0\0", 8) + "wasm-" + kLive);
    std::string etag = header(wasm, "ETag");
    REQUIRE_FALSE(etag.empty());
    auto again = request("GET", base + "arcane_bastion.wasm", "", cookie + "If-None-Match: " + etag + "\r\n");
    CHECK(get_response_status(again) == 304);
    CHECK(header(again, "Cache-Control") == "private, max-age=31536000, immutable");

    // A large file streams whole, with an exact Content-Length.
    const std::string big = bigBody();
    auto data = request("GET", base + "arcane_bastion.data", "", cookie);
    REQUIRE(get_response_status(data) == 200);
    CHECK(header(data, "Content-Type") == "application/octet-stream");
    CHECK(header(data, "Content-Length") == std::to_string(big.size()));
    CHECK(get_response_body(data) == big);

    // Range: exact bytes and Content-Range, inside one chunk and across the 64 KB line.
    auto small = request("GET", base + "arcane_bastion.data", "", cookie + "Range: bytes=2-5\r\n");
    REQUIRE(get_response_status(small) == 206);
    CHECK(header(small, "Content-Range") == "bytes 2-5/" + std::to_string(big.size()));
    CHECK(get_response_body(small) == big.substr(2, 4));
    auto wide = request("GET", base + "arcane_bastion.data", "", cookie + "Range: bytes=1000-80999\r\n");
    REQUIRE(get_response_status(wide) == 206);
    CHECK(header(wide, "Content-Length") == "80000");
    CHECK(get_response_body(wide) == big.substr(1000, 80000));
    auto past = request("GET", base + "arcane_bastion.data", "", cookie + "Range: bytes=999999-\r\n");
    CHECK(get_response_status(past) == 416);

    // Not served: dotfiles, symlinks out, unfinished builds, bad names, other paths.
    for (const std::string& path : std::vector<std::string>{base + ".secret", base + "escape.txt", base + "missing.js",
          "/games/arcane_bastion/b/dddddddddddd/manifest.json",
          "/games/arcane_bastion/b/.incoming-dddddddddddd/manifest.json",
          "/games/arcane_bastion/b/" + kLive + "/..%2Fmanifest.json",
          "/games/no_such_game/manifest.json", "/games/empty_game/manifest.json"}) {
        INFO(path);
        int status = get_response_status(request("GET", path, "", cookie));
        CHECK((status == 404 || status == 400));  // ".." is refused by the parser (400)
    }
}

TEST_CASE("Games HTTP: /games/* may run wasm and be framed by Forge only", "[games][integration]") {
    auto& f = fixture();
    const std::string cookie = "Cookie: " + getPass(f.memberToken) + "\r\n";
    auto game = request("GET", "/games/arcane_bastion/b/" + kLive + "/index.html", "", cookie);
    std::string csp = header(game, "Content-Security-Policy");
    CHECK(csp.find("'wasm-unsafe-eval'") != std::string::npos);
    CHECK(csp.find("frame-ancestors 'self'") != std::string::npos);
    CHECK(csp.find("ws:") == std::string::npos);
    CHECK(header(game, "X-Frame-Options") == "SAMEORIGIN");
    CHECK(header(game, "X-Content-Type-Options") == "nosniff");
    // A 401 from /games/ carries the same rules (it's what an iframe would show).
    CHECK(header(request("GET", "/games/arcane_bastion/manifest.json"), "X-Frame-Options") == "SAMEORIGIN");

    // Everything else is unchanged: never framed, no wasm.
    for (const char* path : {"/", "/api/health", "/api/v1/games", "/gamesx/a"}) {
        auto resp = request("GET", path, f.memberToken);
        INFO(path);
        CHECK(header(resp, "X-Frame-Options") == "DENY");
        CHECK(header(resp, "Content-Security-Policy").find("frame-ancestors 'none'") != std::string::npos);
        CHECK(header(resp, "Content-Security-Policy").find("wasm-unsafe-eval") == std::string::npos);
    }
}

TEST_CASE("Games HTTP: list for everyone signed in, builds and requests for admins", "[games][integration]") {
    auto& f = fixture();
    CHECK(get_response_status(request("GET", "/api/v1/games")) == 401);
    auto list = request("GET", "/api/v1/games", f.memberToken);
    REQUIRE(get_response_status(list) == 200);
    auto lj = forge::Json::parse(get_response_body(list));
    REQUIRE(lj["games"].size() == 1);
    CHECK(lj["games"][0]["live"]["commit"] == kLive);
    CHECK(lj["next_cursor"].is_null());

    const std::string g = "/api/v1/games/arcane_bastion";
    for (const auto& [method, path] :
         {std::pair<std::string, std::string>{"GET", g + "/builds"}, {"POST", g + "/rebuild"},
          {"POST", g + "/builds/" + kWaiting + "/make-live"}, {"POST", g + "/rollback"}}) {
        INFO(method << " " << path);
        CHECK(get_response_status(request(method, path, f.memberToken)) == 403);
    }
    CHECK(countRequestFiles(fs::path(kGames) / "requests") == 0);

    auto builds = request("GET", g + "/builds", f.adminToken);
    REQUIRE(get_response_status(builds) == 200);
    auto bj = forge::Json::parse(get_response_body(builds));
    CHECK(bj["builds"].size() == 3);
    CHECK(bj["waiting"]["commit"] == kWaiting);

    auto rebuild = request("POST", g + "/rebuild", f.adminToken);
    REQUIRE(get_response_status(rebuild) == 202);
    auto rj = forge::Json::parse(get_response_body(rebuild));
    CHECK(rj["request"]["action"] == "rebuild");
    CHECK(fs::is_regular_file(fs::path(kGames) / "requests" /
                              (rj["request"]["id"].get<std::string>() + ".json")));
    CHECK(get_response_status(request("POST", g + "/rebuild", f.adminToken)) == 409);
    CHECK(get_response_status(request("POST", g + "/builds/" + kWaiting + "/make-live", f.adminToken)) == 202);
    CHECK(get_response_status(request("POST", g + "/builds/eeeeeeeeeeee/make-live", f.adminToken)) == 404);
    CHECK(get_response_status(request("POST", g + "/rollback", f.adminToken)) == 202);
    CHECK(get_response_status(request("POST", "/api/v1/games/nope/rebuild", f.adminToken)) == 404);
    CHECK(countRequestFiles(fs::path(kGames) / "requests") == 3);
}

// ─── Games origin (audit S-03) ──────────────────────────────

namespace {

constexpr int kSplitPort = 18985;
constexpr int kSplitGamesPort = 18986;
const std::string kGamesOriginUrl = "http://127.0.0.1:" + std::to_string(kSplitGamesPort);

std::unique_ptr<GamesFixture> g_split;
struct SplitCleanup {
    ~SplitCleanup() { g_split.reset(); }
} g_splitCleanup;

void resetSplitFixture() { g_split.reset(); }

GamesFixture& splitFixture() {
    // One server at a time: both fixtures share the games tree and test users.
    g_games.reset();
    if (!g_split) {
        g_split = std::make_unique<GamesFixture>(
            kSplitPort,
            "games_listen_port=" + std::to_string(kSplitGamesPort) + "\n" +
                "games_origin=" + kGamesOriginUrl + "/\n" +
                "allowed_origins=http://127.0.0.1:" + std::to_string(kSplitPort) + "\n",
            "/tmp/forge_test_games_split.conf");
    }
    REQUIRE(g_split->ready);
    REQUIRE(wait_for_server(kSplitGamesPort));
    REQUIRE_FALSE(g_split->memberToken.empty());
    return *g_split;
}

} // namespace

TEST_CASE("Games origin: game code only on its own listener, and nothing else there",
          "[games][integration][security]") {
    auto& f = splitFixture();
    const std::string build = "/games/arcane_bastion/b/" + kLive + "/index.html";

    // The ticket points at the games origin.
    auto t = request("POST", "/api/v1/games/arcane_bastion/ticket", f.memberToken, "", kSplitPort, kTicketBody);
    REQUIRE(get_response_status(t) == 200);
    auto tj = forge::Json::parse(get_response_body(t));
    const std::string url = tj["url"].get<std::string>();
    CHECK(url.rfind(kGamesOriginUrl + "/games/arcane_bastion/start?ticket=", 0) == 0);
    CHECK(tj["origin"] == kGamesOriginUrl);

    // Forge's own origin serves no game code at all, pass or not.
    CHECK(get_response_status(request("GET", pathOf(url), "", "", kSplitPort)) == 404);
    CHECK(get_response_status(request("GET", "/games/_forge/start.js", "", "", kSplitPort)) == 404);

    // The games origin: start page sets the pass there, then the build is served.
    auto start = request("GET", pathOf(url), "", "", kSplitGamesPort);
    REQUIRE(get_response_status(start) == 200);
    std::string setCookie = header(start, "Set-Cookie");
    const std::string cookie = "Cookie: " + setCookie.substr(0, setCookie.find(';')) + "\r\n";
    auto game = request("GET", build, "", cookie, kSplitGamesPort);
    REQUIRE(get_response_status(game) == 200);
    CHECK(get_response_status(request("GET", build, "", cookie, kSplitPort)) == 404);

    // Only Forge's pages may frame it; X-Frame-Options can't name them, so it's left out.
    const std::string csp = header(game, "Content-Security-Policy");
    CHECK(csp.find("frame-ancestors http://127.0.0.1:" + std::to_string(kSplitPort)) != std::string::npos);
    CHECK(csp.find("frame-ancestors 'self'") == std::string::npos);
    CHECK(header(game, "X-Frame-Options").empty());
    // Forge's pages may frame the games origin, and are still never framed themselves.
    auto app = request("GET", "/", "", "", kSplitPort);
    CHECK(header(app, "Content-Security-Policy").find("frame-src 'self' " + kGamesOriginUrl + ";") !=
          std::string::npos);
    CHECK(header(app, "X-Frame-Options") == "DENY");

    // The games origin answers nothing but /games/*: no API, no app, no login, no WebSocket.
    for (const auto& [method, path] : std::vector<std::pair<std::string, std::string>>{
             {"GET", "/"}, {"GET", "/index.html"}, {"GET", "/api/health"}, {"GET", "/api/v1/users/me"},
             {"POST", "/api/v1/auth/refresh"}, {"POST", "/api/v1/auth/login"}, {"GET", "/ws"},
             {"GET", "/downloads/"}, {"GET", "/kiwix/"}, {"GET", "/gamesx/a"}}) {
        INFO(method << " " << path);
        CHECK(get_response_status(request(method, path, f.memberToken, "", kSplitGamesPort)) == 404);
    }
    // A ticket can't be had from the games origin either.
    CHECK(get_response_status(request("POST", "/api/v1/games/arcane_bastion/ticket", f.memberToken,
                                      "", kSplitGamesPort, kTicketBody)) == 404);
}

TEST_CASE("Library: book scripts open on the games origin when there is one (audit S-04)",
          "[games][library][integration][security]") {
    {
        auto& f = fixture();
        auto r = request("GET", "/api/v1/library/frame-origin", f.memberToken);
        REQUIRE(get_response_status(r) == 200);
        CHECK(forge::Json::parse(get_response_body(r))["scripts_origin"].is_null());
        CHECK(get_response_status(request("GET", "/api/v1/library/frame-origin")) == 401);
    }
    auto& f = splitFixture();
    auto r = request("GET", "/api/v1/library/frame-origin", f.memberToken, "", kSplitPort);
    REQUIRE(get_response_status(r) == 200);
    CHECK(forge::Json::parse(get_response_body(r))["scripts_origin"] == kGamesOriginUrl);
    CHECK(get_response_status(request("GET", "/api/v1/library/frame-origin", f.memberToken, "",
                                      kSplitGamesPort)) == 404);
}

TEST_CASE("Games pass: sign out everywhere ends it (audit S-09)", "[games][auth]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    forge::Config config;
    config.set("db_connection", TEST_DB_CONN);
    config.set("db_pool_size", "1");
    config.set("jwt_secret", kJwtSecret);
    forge::Database db(config);
    forge::AuthService auth(db, config);
    const std::string pass = auth.createGamePass(424242, "member");
    REQUIRE(auth.validateGamePass(pass));
    auth.revokeAllSessions(424242);
    CHECK_FALSE(auth.validateGamePass(pass));
    CHECK(auth.validateGamePass(auth.createGamePass(424242, "member")));
}

TEST_CASE("Games tickets: one use, 60 seconds, for one game", "[games][security]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    g_games.reset();
    g_split.reset();
    makeGamesTree(kGames);
    forge::Config config;
    config.set("db_connection", TEST_DB_CONN);
    config.set("db_pool_size", "1");
    config.set("jwt_secret", kJwtSecret);
    forge::Database db(config);
    forge::AuthService auth(db, config);
    forge::GamesService games(kGames);
    forge::GamesController gc(games, auth);
    auto now = forge::GamesController::Clock::time_point{} + std::chrono::hours(1);
    gc.setClockForTesting([&] { return now; });

    auto call = [&](const std::string& method, const std::string& target, const std::string& slug,
                    const std::string& body = "") {
        forge::HttpParser parser;
        std::string raw = method + " " + target + " HTTP/1.1\r\nHost: localhost\r\n";
        if (!body.empty()) raw += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
        raw += "\r\n" + body;
        parser.feed(std::span<const char>(raw.data(), raw.size()));
        auto conn = std::make_unique<forge::Connection>(-1);
        auto ctx = std::make_unique<forge::RequestContext>(parser.request(), *conn);
        ctx->userId = 7;
        ctx->userRole = "member";
        ctx->pathParams["slug"] = slug;
        if (!body.empty()) ctx->parsedBody = forge::Json::parse(body);
        if (method == "POST") gc.ticket(*ctx); else gc.start(*ctx);
        const std::string out(conn->writeBuffer.begin(), conn->writeBuffer.end());
        return std::make_pair(ctx->responseStatus, get_response_body(out));
    };
    auto ticketPath = [&] {
        auto [status, body] = call("POST", "/api/v1/games/arcane_bastion/ticket", "arcane_bastion", kTicketBody);
        REQUIRE(status == 200);
        return forge::Json::parse(body)["url"].get<std::string>();
    };

    const std::string fresh = ticketPath();
    CHECK(call("GET", fresh, "arcane_bastion").first == 200);
    CHECK(call("GET", fresh, "arcane_bastion").first == 401);  // used

    const std::string late = ticketPath();
    now += std::chrono::seconds(forge::GamesController::kTicketSeconds);
    CHECK(call("GET", late, "arcane_bastion").first == 401);    // expired at 60 s

    const std::string justInTime = ticketPath();
    now += std::chrono::seconds(forge::GamesController::kTicketSeconds - 1);
    CHECK(call("GET", justInTime, "arcane_bastion").first == 200);
}
