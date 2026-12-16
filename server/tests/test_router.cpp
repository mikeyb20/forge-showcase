#include <catch2/catch_test_macros.hpp>

#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/Middleware.h"
#include "core/Router.h"

#include "http_test_helpers.h"

using namespace forge::test;

TEST_CASE("Router basic GET route", "[router]") {
    forge::Router router;
    router.get("/api/test", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({"ok":true})"));
    });

    auto req = makeRequest("GET", "/api/test");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 200);
    std::string resp(conn.writeBuffer.begin(), conn.writeBuffer.end());
    REQUIRE(resp.find("\"ok\":true") != std::string::npos);
}

TEST_CASE("Router single path param", "[router]") {
    forge::Router router;
    std::string capturedId;
    router.get("/api/users/:id", [&capturedId](forge::RequestContext& ctx) {
        capturedId = ctx.pathParams.at("id");
        ctx.respond(forge::HttpResponse::ok(R"({"found":true})"));
    });

    auto req = makeRequest("GET", "/api/users/42");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 200);
    REQUIRE(capturedId == "42");
}

TEST_CASE("Router multiple path params", "[router]") {
    forge::Router router;
    std::string capturedUid, capturedFid;
    router.get("/users/:uid/files/:fid", [&](forge::RequestContext& ctx) {
        capturedUid = ctx.pathParams.at("uid");
        capturedFid = ctx.pathParams.at("fid");
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });

    auto req = makeRequest("GET", "/users/alice/files/99");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 200);
    REQUIRE(capturedUid == "alice");
    REQUIRE(capturedFid == "99");
}

TEST_CASE("Router method not allowed", "[router]") {
    forge::Router router;
    router.get("/api/x", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });

    auto req = makeRequest("DELETE", "/api/x");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 405);
}

TEST_CASE("Router API not found", "[router]") {
    forge::Router router;
    router.get("/api/health", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });

    auto req = makeRequest("GET", "/api/nonexistent");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 404);
}

TEST_CASE("Router non-API path returns 404 without fallback", "[router]") {
    forge::Router router;
    router.get("/api/health", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });

    auto req = makeRequest("GET", "/page");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 404);
}

TEST_CASE("Router multiple methods same path", "[router]") {
    forge::Router router;
    bool getCalled = false, postCalled = false;
    router.get("/api/items", [&getCalled](forge::RequestContext& ctx) {
        getCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({"method":"GET"})"));
    });
    router.post("/api/items", [&postCalled](forge::RequestContext& ctx) {
        postCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({"method":"POST"})"));
    });

    auto req = makeRequest("POST", "/api/items");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 200);
    REQUIRE_FALSE(getCalled);
    REQUIRE(postCalled);
}

TEST_CASE("Router specific route before param", "[router]") {
    forge::Router router;
    bool specificCalled = false, paramCalled = false;
    router.get("/users/me", [&specificCalled](forge::RequestContext& ctx) {
        specificCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({"user":"me"})"));
    });
    router.get("/users/:id", [&paramCalled](forge::RequestContext& ctx) {
        paramCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({"user":"other"})"));
    });

    auto req = makeRequest("GET", "/users/me");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 200);
    REQUIRE(specificCalled);
    REQUIRE_FALSE(paramCalled);
}

TEST_CASE("Router no partial match", "[router]") {
    forge::Router router;
    router.get("/api/health", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });

    auto req = makeRequest("GET", "/api/healthcheck");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 404);
}

TEST_CASE("Router root path", "[router]") {
    forge::Router router;
    router.get("/", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({"root":true})"));
    });

    auto req = makeRequest("GET", "/");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    router.dispatch(ctx);
    REQUIRE(ctx.responseStatus == 200);
    std::string resp(conn.writeBuffer.begin(), conn.writeBuffer.end());
    REQUIRE(resp.find("\"root\":true") != std::string::npos);
}

TEST_CASE("Router route count", "[router]") {
    forge::Router router;
    REQUIRE(router.routeCount() == 0);
    router.get("/a", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });
    router.post("/b", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });
    router.del("/c", [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    });
    REQUIRE(router.routeCount() == 3);
}

TEST_CASE("Router empty router dispatch", "[router]") {
    forge::Router router;

    auto req1 = makeRequest("GET", "/api/anything");
    forge::Connection conn1(-1);
    forge::RequestContext ctx1{req1, conn1};
    router.dispatch(ctx1);
    REQUIRE(ctx1.responseStatus == 404);

    auto req2 = makeRequest("GET", "/page");
    forge::Connection conn2(-1);
    forge::RequestContext ctx2{req2, conn2};
    router.dispatch(ctx2);
    REQUIRE(ctx2.responseStatus == 404);
}
