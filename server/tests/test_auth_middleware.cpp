#include <catch2/catch_test_macros.hpp>

#include <string>
#include <thread>
#include <vector>

#include "auth/AuthMiddleware.h"
#include "auth/AuthService.h"
#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/HttpResponse.h"
#include "core/Middleware.h"
#include "core/Router.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"

#include "test_helpers.h"

using namespace forge::test;

// ─── Auth Middleware Tests (DB required) ─────────────────────

TEST_CASE("AuthMiddleware: valid token passes", "[auth_middleware]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_mw_secret");
    forge::Database db(config);
    forge::AuthService auth(db, config);

    auto token = auth.createAccessToken(42, "admin");

    auto mw = forge::makeAuthMiddleware(auth);

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n"
                      "\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext& c) {
        handlerCalled = true;
        REQUIRE(c.userId == 42);
        REQUIRE(c.userRole == "admin");
    });
    REQUIRE(handlerCalled);
}

TEST_CASE("AuthMiddleware: missing header returns 401", "[auth_middleware]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_mw_secret");
    forge::Database db(config);
    forge::AuthService auth(db, config);

    auto mw = forge::makeAuthMiddleware(auth);

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext&) { handlerCalled = true; });
    REQUIRE_FALSE(handlerCalled);
    REQUIRE(ctx.responseStatus == 401);
}

TEST_CASE("AuthMiddleware: malformed bearer returns 401", "[auth_middleware]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_mw_secret");
    forge::Database db(config);
    forge::AuthService auth(db, config);

    auto mw = forge::makeAuthMiddleware(auth);

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\nHost: localhost\r\nAuthorization: Basic abc123\r\n\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext&) { handlerCalled = true; });
    REQUIRE_FALSE(handlerCalled);
    REQUIRE(ctx.responseStatus == 401);
}

TEST_CASE("AuthMiddleware: expired token returns 401", "[auth_middleware]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_mw_secret", 0);
    forge::Database db(config);
    forge::AuthService auth(db, config);

    auto token = auth.createAccessToken(1, "member");
    std::this_thread::sleep_for(std::chrono::milliseconds(1100));

    auto mw = forge::makeAuthMiddleware(auth);

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n"
                      "\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext&) { handlerCalled = true; });
    REQUIRE_FALSE(handlerCalled);
    REQUIRE(ctx.responseStatus == 401);
}

TEST_CASE("AuthMiddleware: invalid signature returns 401", "[auth_middleware]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }

    auto config = makeAuthTestConfig("test_mw_secret");
    forge::Database db(config);
    forge::AuthService auth(db, config);

    auto token = auth.createAccessToken(1, "member");
    std::string tampered = token;
    tampered.back() = (tampered.back() == 'a') ? 'b' : 'a';

    auto mw = forge::makeAuthMiddleware(auth);

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + tampered + "\r\n"
                      "\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext&) { handlerCalled = true; });
    REQUIRE_FALSE(handlerCalled);
    REQUIRE(ctx.responseStatus == 401);
}

// ─── Admin Middleware Tests (no DB needed) ───────────────────

TEST_CASE("AdminMiddleware: admin role passes", "[auth_middleware]") {
    ensureCryptoInit();

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};
    ctx.userRole = "admin";

    auto mw = forge::makeAdminMiddleware();

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext&) { handlerCalled = true; });
    REQUIRE(handlerCalled);
}

TEST_CASE("AdminMiddleware: member role blocked", "[auth_middleware]") {
    ensureCryptoInit();

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};
    ctx.userRole = "member";

    auto mw = forge::makeAdminMiddleware();

    bool handlerCalled = false;
    mw(ctx, [&handlerCalled](forge::RequestContext&) { handlerCalled = true; });
    REQUIRE_FALSE(handlerCalled);
    REQUIRE(ctx.responseStatus == 403);
}

// ─── Router Per-Route Middleware Tests (no DB needed) ────────

TEST_CASE("Router: per-route middleware runs before handler", "[auth_middleware]") {
    ensureCryptoInit();

    forge::Router router;
    bool mwCalled = false;
    bool handlerCalled = false;

    forge::MiddlewareFn mw = [&mwCalled](forge::RequestContext& ctx, forge::MiddlewareNext next) {
        mwCalled = true;
        ctx.userId = 99;
        next(ctx);
    };

    router.get("/test", {mw}, [&handlerCalled](forge::RequestContext& ctx) {
        handlerCalled = true;
        REQUIRE(ctx.userId == 99);
        ctx.respond(forge::HttpResponse::ok(R"({"ok":true})"));
    });

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    router.dispatch(ctx);
    REQUIRE(mwCalled);
    REQUIRE(handlerCalled);
}

TEST_CASE("Router: multi-middleware chain ordering", "[auth_middleware]") {
    ensureCryptoInit();

    forge::Router router;
    std::vector<int> order;

    forge::MiddlewareFn mw1 = [&order](forge::RequestContext& ctx, forge::MiddlewareNext next) {
        order.push_back(1);
        ctx.userId = 42;
        next(ctx);
    };

    forge::MiddlewareFn mw2 = [&order](forge::RequestContext& ctx, forge::MiddlewareNext next) {
        order.push_back(2);
        ctx.userRole = "admin";
        next(ctx);
    };

    router.get("/test", {mw1, mw2}, [&order](forge::RequestContext& ctx) {
        order.push_back(3);
        REQUIRE(ctx.userId == 42);
        REQUIRE(ctx.userRole == "admin");
        ctx.respond(forge::HttpResponse::ok(R"({"ok":true})"));
    });

    forge::HttpParser parser;
    std::string req = "GET /test HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});

    forge::Connection conn(-1);  // dummy fd — middleware tests don't do socket I/O
    forge::RequestContext ctx{parser.request(), conn};

    router.dispatch(ctx);
    REQUIRE(order.size() == 3);
    REQUIRE(order[0] == 1);
    REQUIRE(order[1] == 2);
    REQUIRE(order[2] == 3);
}

// ─── Media token (public-Forge L2 PR 3): the only token meant for URLs ─────

namespace {
struct MwRun { bool passed = false; int status = 0; int userId = 0; };

MwRun runAuth(forge::AuthService& auth, const std::string& method, const std::string& target,
              const std::string& bearer = "") {
    auto mw = forge::makeAuthMiddleware(auth);
    forge::HttpParser parser;
    std::string req = method + " " + target + " HTTP/1.1\r\nHost: localhost\r\n";
    if (!bearer.empty()) req += "Authorization: Bearer " + bearer + "\r\n";
    req += "\r\n";
    parser.feed({req.data(), req.size()});
    forge::Connection conn(-1);
    forge::RequestContext ctx{parser.request(), conn};
    MwRun r;
    mw(ctx, [&r](forge::RequestContext& c) { r.passed = true; r.userId = c.userId; });
    r.status = ctx.responseStatus;
    return r;
}
}  // namespace

TEST_CASE("Media token: works in ?token= on GET/HEAD, nowhere else", "[auth_middleware][media_token]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_mw_secret");
    forge::Database db(config);
    forge::AuthService auth(db, config);
    const std::string media = auth.createMediaToken(77, "member");

    auto get = runAuth(auth, "GET", "/api/v1/media/1/stream?token=" + media);
    CHECK(get.passed);
    CHECK(get.userId == 77);
    CHECK(runAuth(auth, "HEAD", "/api/v1/media/1/stream?token=" + media).passed);

    // Read-only: no writes with it, even through the query.
    for (const char* m : {"POST", "PUT", "DELETE", "PATCH"}) {
        INFO(m);
        auto w = runAuth(auth, m, "/api/v1/files/1?token=" + media);
        CHECK_FALSE(w.passed);
        CHECK(w.status == 401);
    }
    // Never a login: refused as a Bearer header and by validateAccessToken.
    CHECK_FALSE(runAuth(auth, "GET", "/api/v1/users/me", media).passed);
    CHECK_FALSE(auth.validateAccessToken(media));
    // And an access token is not a media token.
    CHECK_FALSE(auth.validateMediaToken(auth.createAccessToken(77, "member")));
    CHECK_FALSE(auth.validateMediaToken(auth.createGamePass(77, "member")));
}

TEST_CASE("Media token: query_access_token=false refuses a login token in the URL",
          "[auth_middleware][media_token]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_mw_secret");
    forge::Database db(config);
    {
        forge::AuthService auth(db, config);  // default: old clients still work
        CHECK(auth.allowQueryAccessToken());
        CHECK(runAuth(auth, "GET", "/x?token=" + auth.createAccessToken(5, "member")).passed);
    }
    config.set("query_access_token", "false");
    forge::AuthService strict(db, config);
    const std::string access = strict.createAccessToken(5, "member");
    auto r = runAuth(strict, "GET", "/x?token=" + access);
    CHECK_FALSE(r.passed);
    CHECK(r.status == 401);
    CHECK(runAuth(strict, "GET", "/api/v1/media/1/stream?token=" + strict.createMediaToken(5, "member")).passed);
    CHECK(runAuth(strict, "GET", "/x", access).passed);  // the header is unaffected
}

TEST_CASE("Media token: accepted only on the five media routes (T2)",
          "[auth_middleware][media_token]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    auto config = makeAuthTestConfig("test_mw_secret");
    config.set("query_access_token", "false");
    forge::Database db(config);
    forge::AuthService auth(db, config);
    const std::string media = auth.createMediaToken(77, "admin");

    for (const char* path : {"/api/v1/files/12/download", "/api/v1/files/12/thumbnail",
                             "/api/v1/media/12/stream", "/api/v1/media/12/cover",
                             "/api/v1/projects/12/cover"}) {
        INFO(path);
        auto r = runAuth(auth, "GET", std::string(path) + "?token=" + media);
        CHECK(r.passed);
        CHECK(r.userId == 77);
    }
    // Even an admin's media token opens nothing else.
    for (const char* path : {"/api/v1/admin/users", "/api/v1/files/12", "/api/v1/users/me",
                             "/api/v1/files/12/download/x", "/api/v1/files/abc/download",
                             "/api/v1/files//download", "/api/v1/notes/12/cover",
                             "/api/v1/projects/12/screenshots"}) {
        INFO(path);
        auto r = runAuth(auth, "GET", std::string(path) + "?token=" + media);
        CHECK_FALSE(r.passed);
        CHECK(r.status == 401);
    }
    CHECK(forge::mediaTokenAllowedOn("/api/v1/media/5/stream"));
    CHECK_FALSE(forge::mediaTokenAllowedOn("/api/v2/media/5/stream"));
    CHECK_FALSE(forge::mediaTokenAllowedOn("/api/v1/media/5/stream/"));
}
