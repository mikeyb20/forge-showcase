// API tokens with scopes (Forge Hub F-08, F-09; M-10): AC-31 to AC-34, AC-36 to AC-39.
//
// Requests run in-process through the real router: AppContext::create +
// registerRoutes, the same wiring the server uses, dispatched on a dummy
// Connection whose clientIp each test picks (so rate-limit buckets don't mix).

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

#include "auth/ApiTokenService.h"
#include "auth/AuthMiddleware.h"
#include "auth/AuthService.h"
#include "core/AppContext.h"
#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/Middleware.h"
#include "core/RateLimiter.h"
#include "core/Router.h"
#include "core/WebSocket.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"

using namespace forge::test;

namespace {

const char* const kStorage = "/tmp/forge_test_tokens_storage";
const char* const kNoMigrations = "/tmp/forge_test_tokens_no_migrations";
const char* const kLogFile = "/tmp/forge_test_tokens.log";

struct Resp {
    int status = 0;
    std::string body;
    forge::JsonValue json() const {
        try { return forge::Json::parse(body); } catch (...) { return {}; }
    }
};

// One app (services + routes) for the whole file; built on first use.
struct TokenApp {
    forge::Config config;
    forge::AppContext app;
    forge::Router router;
    int userId = 0;
    int userId2 = 0;
    std::string jwt;
    std::string jwt2;

    TokenApp() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        std::filesystem::create_directories(kStorage);
        std::filesystem::create_directories(kNoMigrations);

        config = makeAuthTestConfig("test_jwt_secret_tokens");
        config.set("storage_path", kStorage);
        config.set("migrations_path", kNoMigrations);
        config.set("general_rate_limit_max", "100000");
        config.set("general_rate_limit_refill", "10000");
        config.set("auth_rate_limit_max", "5");
        config.set("auth_rate_limit_refill", "1");
        config.set("allowed_origin", "http://localhost:3000");

        {
            forge::Database db(makeTestDbConfig());
            cleanup(db);
        }
        app = forge::AppContext::create(config);
        REQUIRE(app.db);
        REQUIRE(app.authService);
        REQUIRE(app.apiTokenService);
        // The server builds this in Server::initialize; built here so /ws is registered too.
        app.wsManager = std::make_unique<forge::WebSocketManager>(
            [](int) -> forge::Connection* { return nullptr; }, [](int) {}, [](int) {},
            *app.authService);
        forge::registerRoutes(router, config, app);

        const std::string hash = forge::Crypto::hashPassword("TokenPass123!");
        app.db->execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                        "('_tokentest_user1', '_tokentest_user1@test.com', $1, 'admin'), "
                        "('_tokentest_user2', '_tokentest_user2@test.com', $1, 'member')",
                        {hash});
        userId = app.db->queryOne("SELECT id FROM users WHERE username = '_tokentest_user1'")->getInt("id");
        userId2 = app.db->queryOne("SELECT id FROM users WHERE username = '_tokentest_user2'")->getInt("id");
        jwt = app.authService->createAccessToken(userId, "admin");
        jwt2 = app.authService->createAccessToken(userId2, "member");
    }

    // Runs at exit: reuse the open pool (a new libpq connection after
    // OpenSSL's own exit handlers would crash).
    ~TokenApp() {
        if (app.db) cleanup(*app.db);
        std::filesystem::remove_all(kStorage);
        std::filesystem::remove_all(kNoMigrations);
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }

    static void cleanup(forge::Database& db) {
        db.executeRaw("DELETE FROM notes WHERE owner_id IN "
                      "(SELECT id FROM users WHERE username LIKE '_tokentest%')");
        db.executeRaw("DELETE FROM users WHERE username LIKE '_tokentest%'");
    }

    // pathAndQuery may carry a query string; bearer may be empty (no header).
    Resp call(const std::string& method, const std::string& pathAndQuery,
              const std::string& bearer, const std::string& body = "",
              const std::string& ip = "10.0.0.1") {
        std::string raw = method + " " + pathAndQuery + " HTTP/1.1\r\nHost: localhost\r\n";
        if (!bearer.empty()) raw += "Authorization: Bearer " + bearer + "\r\n";
        if (!body.empty()) {
            raw += "Content-Type: application/json\r\nContent-Length: " +
                   std::to_string(body.size()) + "\r\n";
        }
        raw += "\r\n" + body;
        forge::HttpParser parser;
        parser.feed({raw.data(), raw.size()});
        forge::Connection conn(-1);
        conn.clientIp = ip;
        forge::RequestContext ctx{parser.request(), conn};
        ctx.requestId = "test";
        router.dispatch(ctx);
        Resp r;
        r.status = ctx.responseStatus;
        std::string out(conn.writeBuffer.begin(), conn.writeBuffer.end());
        auto pos = out.find("\r\n\r\n");
        if (pos != std::string::npos) r.body = out.substr(pos + 4);
        return r;
    }

    // Create a token for userId through the service; returns {id, secret}.
    std::pair<int, std::string> makeToken(int owner, const std::string& name,
                                          const std::vector<std::string>& scopes) {
        forge::JsonValue body;
        body["name"] = name;
        body["scopes"] = scopes;
        auto res = app.apiTokenService->create(owner, body);
        REQUIRE(res.isOk());
        return {res.value()["token"]["id"].get<int>(), res.value()["secret"].get<std::string>()};
    }

    int makeNote(int owner, const std::string& title, const std::string& state = "filed") {
        auto row = app.db->queryOne(
            "INSERT INTO notes (owner_id, title, body_md, state) VALUES ($1, $2, 'token body text', $3) "
            "RETURNING id",
            {std::to_string(owner), title, state});
        REQUIRE(row);
        return row->getInt("id");
    }
};

TokenApp* g_app = nullptr;
struct TokenAppCleanup {
    ~TokenAppCleanup() { delete g_app; }
} g_tokenAppCleanup;

TokenApp& tokenApp() {
    if (!g_app) g_app = new TokenApp();
    return *g_app;
}

const std::vector<std::string> kAllScopes = {"notes:read", "inbox:write"};

// The routes the Interfaces table opts in (03-technical.md); every other
// signed-in route must refuse every token (D-17, AC-36).
const std::set<std::string> kOptedIn = {
    "GET /api/v1/notes",
    "POST /api/v1/notes",
    "GET /api/v1/notes/:id",
    "GET /api/v1/notes/inbox/count",
    "GET /api/v1/tags",
    "GET /api/v1/search",
};

std::string fillParams(const std::string& pattern) {
    std::string out;
    std::stringstream ss(pattern);
    std::string seg;
    while (std::getline(ss, seg, '/')) {
        if (seg.empty()) continue;
        out += "/" + (seg[0] == ':' ? std::string("1") : seg);
    }
    return out.empty() ? "/" : out;
}

} // namespace

// ─── Service ─────────────────────────────────────────────────

TEST_CASE("AC-31: only the token's hash is stored, never the secret", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto [id, secret] = t.makeToken(t.userId, "ac31", kAllScopes);
    REQUIRE(secret.rfind("forge_pat_", 0) == 0);
    // 32 random bytes in URL-safe base64, no padding: 43 characters.
    const std::string random = secret.substr(10);
    CHECK(random.size() == 43);
    CHECK(random.find_first_not_of(
              "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") == std::string::npos);

    auto row = t.app.db->queryOne(
        "SELECT token_hash, token_prefix, row_to_json(api_tokens)::text AS whole "
        "FROM api_tokens WHERE id = $1", {std::to_string(id)});
    REQUIRE(row);
    CHECK(row->get("token_hash") == forge::Crypto::sha256Hex(secret));
    CHECK(row->get("token_prefix") == secret.substr(0, 16));
    // No column holds the secret or its random part.
    const std::string whole = row->get("whole");
    CHECK(whole.find(secret) == std::string::npos);
    CHECK(whole.find(random) == std::string::npos);
    CHECK(whole.find(random.substr(10)) == std::string::npos);

    // Two tokens never share a secret.
    auto [id2, secret2] = t.makeToken(t.userId, "ac31-b", kAllScopes);
    CHECK(secret2 != secret);
    CHECK(id2 != id);
}

TEST_CASE("Tokens: create validates name and scopes; names are unique per user",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto post = [&](const std::string& body) {
        return t.call("POST", "/api/v1/tokens", t.jwt, body);
    };
    CHECK(post(R"({"scopes":["notes:read"]})").status == 400);
    CHECK(post(R"({"name":"  ","scopes":["notes:read"]})").status == 400);
    CHECK(post(R"({"name":")" + std::string(59, 'n') + R"(","scopes":["notes:read"]})").status == 400);
    CHECK(post(R"({"name":"v1","scopes":[]})").status == 400);
    CHECK(post(R"({"name":"v1"})").status == 400);
    CHECK(post(R"({"name":"v1","scopes":["notes:write"]})").status == 400);
    CHECK(post(R"({"name":"v1","scopes":[1]})").status == 400);

    auto ok = post(R"({"name":" dup ","scopes":["notes:read","notes:read"]})");
    REQUIRE(ok.status == 201);
    auto j = ok.json();
    CHECK(j["token"]["name"] == "dup");
    CHECK(j["token"]["scopes"] == forge::JsonValue::array({"notes:read"}));
    CHECK(j["token"]["last_used_at"].is_null());
    CHECK(j["token"]["revoked_at"].is_null());
    CHECK(j["token"]["token_prefix"] == j["secret"].get<std::string>().substr(0, 16));
    CHECK_FALSE(j["token"].contains("token_hash"));

    CHECK(post(R"({"name":"dup","scopes":["inbox:write"]})").status == 409);
    // Another user may use the same name.
    CHECK(t.call("POST", "/api/v1/tokens", t.jwt2, R"({"name":"dup","scopes":["notes:read"]})").status == 201);
}

TEST_CASE("Tokens: list is own tokens, newest first, cursor paged, no secrets",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    std::vector<std::string> secrets;
    for (int i = 0; i < 3; i++) secrets.push_back(t.makeToken(t.userId2, "list-" + std::to_string(i), kAllScopes).second);

    std::set<int> seen;
    std::string cursor;
    int pages = 0;
    std::string all;
    while (true) {
        auto r = t.call("GET", "/api/v1/tokens?limit=2" + (cursor.empty() ? "" : "&cursor=" + cursor), t.jwt2);
        REQUIRE(r.status == 200);
        all += r.body;
        auto j = r.json();
        int prev = 1 << 30;
        for (const auto& tok : j["tokens"]) {
            int id = tok["id"].get<int>();
            CHECK(id < prev);  // newest first
            prev = id;
            CHECK(seen.insert(id).second);  // no repeats across pages
            CHECK_FALSE(tok.contains("secret"));
        }
        pages++;
        if (!j["has_more"].get<bool>()) break;
        cursor = j["next_cursor"].get<std::string>();
        REQUIRE(pages < 10);
    }
    CHECK(pages >= 2);
    auto count = t.app.db->queryOne("SELECT count(*)::int AS n FROM api_tokens WHERE user_id = $1",
                                    {std::to_string(t.userId2)});
    CHECK(static_cast<int>(seen.size()) == count->getInt("n"));
    for (const auto& s : secrets) CHECK(all.find(s) == std::string::npos);

    CHECK(t.call("GET", "/api/v1/tokens?cursor=abc", t.jwt2).status == 400);
}

// ─── AC-32 ───────────────────────────────────────────────────

TEST_CASE("AC-32: a token works on routes whose scope it holds, as its user; else forbidden",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    const int mine = t.makeNote(t.userId, "ac32 mine");
    const int theirs = t.makeNote(t.userId2, "ac32 theirs");
    auto readOnly = t.makeToken(t.userId, "ac32-read", {"notes:read"}).second;
    auto writeOnly = t.makeToken(t.userId, "ac32-write", {"inbox:write"}).second;

    // As that user: own note readable, another user's note is not found.
    auto got = t.call("GET", "/api/v1/notes/" + std::to_string(mine), readOnly);
    REQUIRE(got.status == 200);
    CHECK(got.json()["title"] == "ac32 mine");
    CHECK(t.call("GET", "/api/v1/notes/" + std::to_string(theirs), readOnly).status == 404);

    // Scope missing: forbidden.
    auto noRead = t.call("GET", "/api/v1/notes", writeOnly);
    CHECK(noRead.status == 403);
    CHECK(noRead.body.find("lacks scope notes:read") != std::string::npos);
    CHECK(t.call("POST", "/api/v1/notes", readOnly, R"({"title":"x"})").status == 403);
    CHECK(t.call("POST", "/api/v1/notes", writeOnly, R"({"title":"ac32 write"})").status == 201);

    // A login still works on the same routes.
    CHECK(t.call("GET", "/api/v1/notes", t.jwt).status == 200);
}

TEST_CASE("AC-32: last_used_at is written at most once a minute", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto [id, secret] = t.makeToken(t.userId, "lastused", {"notes:read"});
    const std::string sql = "SELECT last_used_at::text AS t FROM api_tokens WHERE id = $1";
    const std::string sid = std::to_string(id);
    REQUIRE(t.app.db->queryOne(sql, {sid})->isNull("t"));

    REQUIRE(t.call("GET", "/api/v1/notes/inbox/count", secret).status == 200);
    const std::string first = t.app.db->queryOne(sql, {sid})->get("t");
    CHECK_FALSE(first.empty());
    REQUIRE(t.call("GET", "/api/v1/notes/inbox/count", secret).status == 200);
    CHECK(t.app.db->queryOne(sql, {sid})->get("t") == first);  // within the minute: untouched

    t.app.db->execute("UPDATE api_tokens SET last_used_at = NOW() - INTERVAL '2 minutes' WHERE id = $1", {sid});
    const std::string aged = t.app.db->queryOne(sql, {sid})->get("t");
    REQUIRE(t.call("GET", "/api/v1/notes/inbox/count", secret).status == 200);
    CHECK(t.app.db->queryOne(sql, {sid})->get("t") != aged);
}

// ─── AC-33 ───────────────────────────────────────────────────

TEST_CASE("AC-33: a token in the query string is refused", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto secret = t.makeToken(t.userId, "ac33-query", kAllScopes).second;
    // Header works; the same token as ?token= does not, on an opted-in route.
    CHECK(t.call("GET", "/api/v1/notes", secret, "", "10.0.33.1").status == 200);
    auto r = t.call("GET", "/api/v1/notes?token=" + secret, "", "", "10.0.33.1");
    CHECK(r.status == 401);
    CHECK(r.body.find("Authorization header") != std::string::npos);
    // ...nor on a route that uses the query fallback for logins (media stream).
    CHECK(t.call("GET", "/api/v1/media/1/stream?token=" + secret, "", "", "10.0.33.1").status == 401);
    // A login JWT in the query string still works (the fallback is unchanged).
    CHECK(t.call("GET", "/api/v1/notes?token=" + t.jwt, "", "", "10.0.33.1").status == 200);
}

TEST_CASE("AC-33: a token cannot open the WebSocket", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto secret = t.makeToken(t.userId, "ac33-ws", kAllScopes).second;
    for (const int via : {0, 1, 2}) {
        const bool asHeader = via == 1;
        forge::HttpRequest req;
        req.method = "GET";
        req.path = "/ws";
        req.headers["upgrade"] = "websocket";
        req.headers["connection"] = "Upgrade";
        req.headers["sec-websocket-version"] = "13";
        req.headers["sec-websocket-key"] = "dGhlIHNhbXBsZSBub25jZQ==";
        if (via == 2) req.headers["sec-websocket-protocol"] = "forge.v1, forge.auth." + secret;
        else if (asHeader) req.headers["authorization"] = "Bearer " + secret;
        else req.queryParams["token"] = secret;
        forge::Connection conn(-1);
        forge::RequestContext ctx(req, conn);
        t.app.wsManager->handleUpgrade(ctx);
        CHECK(ctx.responseStatus == 401);
        CHECK(conn.state != forge::ConnectionState::WebSocket);
        CHECK_FALSE(conn.wsState);
    }
}

// ─── AC-34 ───────────────────────────────────────────────────

TEST_CASE("AC-34: revoked or unknown tokens are unauthorized", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto [id, secret] = t.makeToken(t.userId, "ac34-revoke", kAllScopes);
    REQUIRE(t.call("GET", "/api/v1/notes", secret, "", "10.0.34.1").status == 200);

    // Another user cannot revoke it; the owner can (twice is fine).
    CHECK(t.call("DELETE", "/api/v1/tokens/" + std::to_string(id), t.jwt2).status == 404);
    CHECK(t.call("DELETE", "/api/v1/tokens/" + std::to_string(id), t.jwt).status == 204);
    CHECK(t.call("DELETE", "/api/v1/tokens/" + std::to_string(id), t.jwt).status == 204);
    CHECK(t.call("DELETE", "/api/v1/tokens/999999999", t.jwt).status == 404);

    CHECK(t.call("GET", "/api/v1/notes", secret, "", "10.0.34.2").status == 401);
    auto list = t.call("GET", "/api/v1/tokens?limit=100", t.jwt).json();
    bool found = false;
    for (const auto& tok : list["tokens"]) {
        if (tok["id"] == id) { found = true; CHECK_FALSE(tok["revoked_at"].is_null()); }
    }
    CHECK(found);

    // Unknown: well-formed but never issued, and malformed.
    const std::string unknown = "forge_pat_" + forge::Crypto::base64urlEncode(forge::Crypto::randomBytes(32));
    CHECK(t.call("GET", "/api/v1/notes", unknown, "", "10.0.34.3").status == 401);
    CHECK(t.call("GET", "/api/v1/notes", "forge_pat_", "", "10.0.34.4").status == 401);
    // On a route with no scope, an unknown token is unauthorized too (not forbidden).
    CHECK(t.call("GET", "/api/v1/files", unknown, "", "10.0.34.5").status == 401);
}

TEST_CASE("AC-34: repeated bad tries are rate limited per client", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto good = t.makeToken(t.userId, "ac34-limit", {"notes:read"}).second;
    const std::string bad = "forge_pat_" + forge::Crypto::base64urlEncode(forge::Crypto::randomBytes(32));
    const std::string ip = "10.0.34.100";

    // The fixture allows 5 failures per client (auth_rate_limit_max=5).
    int unauthorized = 0, limited = 0;
    for (int i = 0; i < 12; i++) {
        int s = t.call("GET", "/api/v1/notes", bad, "", ip).status;
        if (s == 401) unauthorized++;
        if (s == 429) limited++;
    }
    CHECK(unauthorized >= 5);
    CHECK(unauthorized <= 6);  // refill is 1/s; the loop is far faster
    CHECK(limited >= 6);
    // Query-string tries count as failures too.
    CHECK(t.call("GET", "/api/v1/notes?token=" + bad, "", "", ip).status == 429);
    // While limited, this client is refused before any lookup, even with a good token.
    CHECK(t.call("GET", "/api/v1/notes", good, "", ip).status == 429);
    // Another client is unaffected.
    CHECK(t.call("GET", "/api/v1/notes", bad, "", "10.0.34.101").status == 401);
    CHECK(t.call("GET", "/api/v1/notes", good, "", "10.0.34.101").status == 200);
    // Successful token requests never use up the bucket.
    for (int i = 0; i < 10; i++) {
        REQUIRE(t.call("GET", "/api/v1/notes/inbox/count", good, "", "10.0.34.102").status == 200);
    }
    // Logins are not counted by the token limiter.
    CHECK(t.call("GET", "/api/v1/notes", t.jwt, "", ip).status == 200);
}

TEST_CASE("RateLimiter::wouldAllow peeks without consuming", "[api_tokens][rate_limiter]") {
    forge::RateLimiter::Config cfg;
    cfg.maxTokens = 2;
    cfg.refillRate = 0;
    forge::RateLimiter rl(cfg);
    CHECK(rl.wouldAllow("a"));
    CHECK(rl.wouldAllow("a"));
    CHECK(rl.allow("a"));
    CHECK(rl.wouldAllow("a"));
    CHECK(rl.allow("a"));
    CHECK_FALSE(rl.wouldAllow("a"));
    CHECK_FALSE(rl.allow("a"));
    CHECK(rl.wouldAllow("b"));
}

// ─── AC-36 ───────────────────────────────────────────────────

TEST_CASE("AC-36: every registered route refuses a full-scope token except the opted-in ones",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto secret = t.makeToken(t.userId, "ac36-full", kAllScopes).second;  // admin's token
    const auto routes = t.router.routeList();
    REQUIRE(routes.size() > 100);

    std::set<std::string> accepted, refused, publicRoutes;
    for (const auto& [method, pattern] : routes) {
        const std::string key = method + " " + pattern;
        const std::string path = fillParams(pattern);
        // Signed-in routes answer a bare request with the auth middleware's 401.
        auto anon = t.call(method, path, "", "", "10.0.36.1");
        const bool signedIn = anon.status == 401 &&
                              anon.body.find("Missing or invalid Authorization header") != std::string::npos;
        if (!signedIn) { publicRoutes.insert(key); continue; }

        auto r = t.call(method, path, secret, "", "10.0.36.2");
        if (kOptedIn.count(key)) {
            INFO(key << " -> " << r.status << " " << r.body);
            CHECK(r.status != 401);
            CHECK(r.status != 403);
            CHECK(r.status != 429);
            accepted.insert(key);
        } else {
            INFO(key << " -> " << r.status << " " << r.body);
            CHECK(r.status == 403);
            CHECK(r.body.find("API tokens cannot call this route") != std::string::npos);
            refused.insert(key);
        }
    }
    // Every opted-in route exists and was reached; the token routes are login only.
    CHECK(accepted == kOptedIn);
    CHECK(refused.count("GET /api/v1/tokens"));
    CHECK(refused.count("POST /api/v1/tokens"));
    CHECK(refused.count("DELETE /api/v1/tokens/:id"));
    CHECK(refused.size() > 100);
    // Public routes take no credentials at all; none of them is a token or notes route.
    for (const auto& key : publicRoutes) {
        INFO(key);
        CHECK(key.find("/tokens") == std::string::npos);
        CHECK(key.find("/notes") == std::string::npos);
    }
}

// ─── AC-37 ───────────────────────────────────────────────────

TEST_CASE("AC-37: Claude's token can list, search and read items and tags",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto claude = t.makeToken(t.userId, "claude-ac37", kAllScopes).second;
    const int noteId = t.makeNote(t.userId, "Zebracorn findings", "inbox");
    REQUIRE(t.call("PUT", "/api/v1/notes/" + std::to_string(noteId), t.jwt,
                   R"({"tags":["ac37tag"]})").status == 200);
    t.makeNote(t.userId2, "Zebracorn other user");

    auto list = t.call("GET", "/api/v1/notes?state=inbox&tag=ac37tag", claude);
    REQUIRE(list.status == 200);
    auto lj = list.json();
    REQUIRE(lj["notes"].size() == 1);
    CHECK(lj["notes"][0]["id"] == noteId);

    auto read = t.call("GET", "/api/v1/notes/" + std::to_string(noteId), claude);
    REQUIRE(read.status == 200);
    CHECK(read.json()["tags"] == forge::JsonValue::array({"ac37tag"}));

    auto count = t.call("GET", "/api/v1/notes/inbox/count", claude);
    REQUIRE(count.status == 200);
    CHECK(count.json()["count"].get<int>() >= 1);

    auto tags = t.call("GET", "/api/v1/tags", claude);
    REQUIRE(tags.status == 200);
    bool hasTag = false;
    const auto tagsJson = tags.json();
    for (const auto& tag : tagsJson["tags"]) hasTag = hasTag || tag["name"] == "ac37tag";
    CHECK(hasTag);

    // Search: own notes only; the type is forced to notes whatever is asked.
    for (const std::string type : {"", "&type=all", "&type=users", "&type=files", "&type=bogus"}) {
        auto s = t.call("GET", "/api/v1/search?q=Zebracorn" + type, claude);
        INFO(type);
        REQUIRE(s.status == 200);
        auto sj = s.json();
        // Notes only (paged since M-12: notes, has_more, next_cursor when there is more).
        for (const char* other : {"projects", "files", "users", "messages"}) CHECK_FALSE(sj.contains(other));
        CHECK(sj.contains("has_more"));
        REQUIRE(sj.contains("notes"));
        REQUIRE(sj["notes"].size() == 1);
        CHECK(sj["notes"][0]["id"] == noteId);
    }
    // A login keeps the full search.
    auto loginSearch = t.call("GET", "/api/v1/search?q=Zebracorn", t.jwt).json();
    CHECK(loginSearch.contains("projects"));
}

// ─── AC-38 ───────────────────────────────────────────────────

TEST_CASE("AC-38: an item created with a token lands in the inbox, source token:{name}",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto claude = t.makeToken(t.userId, "claude", kAllScopes).second;
    auto project = t.app.db->queryOne(
        "INSERT INTO projects (owner_id, title) VALUES ($1, '_tokentest project') RETURNING id",
        {std::to_string(t.userId)});
    REQUIRE(project);
    const std::string pid = std::to_string(project->getInt("id"));

    auto r = t.call("POST", "/api/v1/notes", claude,
                    R"({"title":"From Claude","body_md":"hi","kind":"bookmark","url":"https://example.com",)"
                    R"("state":"filed","source":"web","project_id":)" + pid + R"(,"tags":["fromclaude"]})");
    REQUIRE(r.status == 201);
    auto j = r.json();
    CHECK(j["state"] == "inbox");
    CHECK(j["source"] == "token:claude");
    CHECK(j["project_id"].is_null());
    CHECK(j["kind"] == "bookmark");
    CHECK(j["url"] == "https://example.com");
    CHECK(j["tags"] == forge::JsonValue::array({"fromclaude"}));

    auto row = t.app.db->queryOne("SELECT owner_id, state, source FROM notes WHERE id = $1",
                                  {std::to_string(j["id"].get<int>())});
    REQUIRE(row);
    CHECK(row->getInt("owner_id") == t.userId);
    CHECK(row->get("source") == "token:claude");

    // A name at the 58-character limit still fits notes.source.
    auto longName = t.makeToken(t.userId, std::string(58, 'L'), {"inbox:write"}).second;
    auto r2 = t.call("POST", "/api/v1/notes", longName, R"({"title":"long name"})");
    REQUIRE(r2.status == 201);
    CHECK(r2.json()["source"] == "token:" + std::string(58, 'L'));

    // Validation still applies to token captures.
    CHECK(t.call("POST", "/api/v1/notes", claude, R"({"title":""})").status == 400);
    CHECK(t.call("POST", "/api/v1/notes", claude, "").status == 400);

    // A login create is unchanged: its state and source are kept.
    auto login = t.call("POST", "/api/v1/notes", t.jwt, R"({"title":"login","source":"web"})");
    REQUIRE(login.status == 201);
    CHECK(login.json()["state"] == "filed");
    CHECK(login.json()["source"] == "web");
    CHECK(t.call("POST", "/api/v1/notes", t.jwt, R"({"title":"x","source":"token:claude"})").status == 400);

    t.app.db->execute("DELETE FROM projects WHERE id = $1", {pid});
}

// ─── AC-39 ───────────────────────────────────────────────────

TEST_CASE("AC-39: Claude's token cannot edit, delete, or reach files, chat, media, users or settings",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto claude = t.makeToken(t.userId, "claude-ac39", kAllScopes).second;
    const int noteId = t.makeNote(t.userId, "keep me");
    const std::string n = std::to_string(noteId);

    const std::vector<std::pair<std::string, std::string>> calls = {
        {"PUT", "/api/v1/notes/" + n},
        {"DELETE", "/api/v1/notes/" + n},
        {"GET", "/api/v1/files"},
        {"POST", "/api/v1/files/upload"},
        {"GET", "/api/v1/folders"},
        {"GET", "/api/v1/chat/channels"},
        {"POST", "/api/v1/chat/channels"},
        {"GET", "/api/v1/media/tracks"},
        {"GET", "/api/v1/playlists"},
        {"GET", "/api/v1/users/me"},
        {"PUT", "/api/v1/users/me"},
        {"GET", "/api/v1/users/search?q=a"},
        {"GET", "/api/v1/admin/users"},
        {"GET", "/api/v1/admin/config"},
        {"PUT", "/api/v1/admin/config"},
        {"GET", "/api/v1/notifications/preferences"},
        {"GET", "/api/v1/dashboard/widgets"},
        {"GET", "/api/v1/tokens"},
        {"POST", "/api/v1/tokens"},
    };
    for (const auto& [method, path] : calls) {
        auto r = t.call(method, path, claude, method == "GET" || method == "DELETE" ? "" : R"({"title":"x"})");
        INFO(method << " " << path << " -> " << r.status << " " << r.body);
        CHECK(r.status == 403);
    }
    auto still = t.app.db->queryOne("SELECT title FROM notes WHERE id = $1", {n});
    REQUIRE(still);
    CHECK(still->get("title") == "keep me");
}

// ─── NF-02 ───────────────────────────────────────────────────

TEST_CASE("NF-02: token secrets never appear in the log output", "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    std::filesystem::remove(kLogFile);
    forge::Logger::setOutputFile(kLogFile);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    forge::Logger::setEnabledCategories("all");

    // Every token path at full log level: create, use, scope refusal,
    // query-string refusal, revoke, revoked use, unknown, rate limited.
    auto created = t.call("POST", "/api/v1/tokens", t.jwt, R"({"name":"logcheck","scopes":["notes:read"]})");
    REQUIRE(created.status == 201);
    const std::string secret = created.json()["secret"].get<std::string>();
    const int id = created.json()["token"]["id"].get<int>();
    const std::string unknown = "forge_pat_" + forge::Crypto::base64urlEncode(forge::Crypto::randomBytes(32));

    t.call("GET", "/api/v1/notes", secret, "", "10.0.2.1");
    t.call("POST", "/api/v1/notes", secret, R"({"title":"x"})", "10.0.2.1");
    t.call("GET", "/api/v1/files", secret, "", "10.0.2.1");
    t.call("GET", "/api/v1/notes?token=" + secret, "", "", "10.0.2.1");
    for (int i = 0; i < 8; i++) t.call("GET", "/api/v1/notes", unknown, "", "10.0.2.2");
    {
        forge::HttpRequest req;
        req.method = "GET";
        req.path = "/ws";
        req.headers["upgrade"] = "websocket";
        req.headers["connection"] = "Upgrade";
        req.headers["sec-websocket-version"] = "13";
        req.headers["sec-websocket-key"] = "dGhlIHNhbXBsZSBub25jZQ==";
        req.queryParams["token"] = secret;
        forge::Connection conn(-1);
        forge::RequestContext ctx(req, conn);
        t.app.wsManager->handleUpgrade(ctx);
    }
    t.call("DELETE", "/api/v1/tokens/" + std::to_string(id), t.jwt);
    t.call("GET", "/api/v1/notes", secret, "", "10.0.2.3");

    forge::Logger::closeOutputFile();
    forge::Logger::setLevel(forge::Logger::Level::ERROR);

    std::ifstream in(kLogFile);
    std::stringstream buf;
    buf << in.rdbuf();
    const std::string log = buf.str();
    REQUIRE_FALSE(log.empty());
    // The log did record the token events, by prefix and id.
    CHECK(log.find("API token created") != std::string::npos);
    CHECK(log.find("API token refused") != std::string::npos);
    CHECK(log.find(secret.substr(0, 16)) != std::string::npos);
    // ...but never a secret, nor the random part past the logged prefix.
    CHECK(log.find(secret) == std::string::npos);
    CHECK(log.find(secret.substr(16)) == std::string::npos);
    CHECK(log.find(unknown) == std::string::npos);
    CHECK(log.find(unknown.substr(16)) == std::string::npos);
    std::filesystem::remove(kLogFile);
}

TEST_CASE("Audit A-22: tokens expire; 1-365 days, default 90; old tokens without a date still work",
          "[api_tokens][db_required]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto& t = tokenApp();

    auto post = [&](const std::string& body) {
        return t.call("POST", "/api/v1/tokens", t.jwt, body);
    };
    CHECK(post(R"({"name":"a22-zero","scopes":["notes:read"],"expires_in_days":0})").status == 400);
    CHECK(post(R"({"name":"a22-big","scopes":["notes:read"],"expires_in_days":366})").status == 400);
    CHECK(post(R"({"name":"a22-text","scopes":["notes:read"],"expires_in_days":"30"})").status == 400);

    auto def = post(R"({"name":"a22-default","scopes":["notes:read"]})");
    REQUIRE(def.status == 201);
    const int defId = def.json()["token"]["id"].get<int>();
    auto days = t.app.db->queryOne(
        "SELECT round(extract(epoch FROM expires_at - created_at) / 86400)::int AS d FROM api_tokens WHERE id = $1",
        {std::to_string(defId)});
    REQUIRE(days);
    CHECK(days->getInt("d") == 90);
    CHECK(def.json()["token"]["expires_at"].is_string());

    auto week = post(R"({"name":"a22-week","scopes":["notes:read"],"expires_in_days":7})");
    REQUIRE(week.status == 201);
    const std::string secret = week.json()["secret"].get<std::string>();
    const std::string weekId = std::to_string(week.json()["token"]["id"].get<int>());
    CHECK(t.call("GET", "/api/v1/notes", secret, "", "10.0.22.1").status == 200);

    // Past its date: refused like a revoked token.
    t.app.db->execute("UPDATE api_tokens SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1", {weekId});
    CHECK(t.call("GET", "/api/v1/notes", secret, "", "10.0.22.2").status == 401);

    // Made before migration 037 (no date): still accepted.
    t.app.db->execute("UPDATE api_tokens SET expires_at = NULL WHERE id = $1", {weekId});
    CHECK(t.call("GET", "/api/v1/notes", secret, "", "10.0.22.3").status == 200);
}
