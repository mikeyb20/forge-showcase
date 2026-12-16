#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>

#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/HttpResponse.h"
#include "core/Middleware.h"
#include "core/RateLimiter.h"
#include "util/Config.h"
#include "core/Router.h"
#include "services/GitHubService.h"
#include "services/WeatherService.h"
#include "util/Constants.h"
#include "util/Logger.h"

#include "http_test_helpers.h"

using namespace forge::test;

TEST_CASE("Middleware chain ordering", "[middleware]") {
    std::vector<int> order;

    forge::MiddlewareFn mw1 = [&order](forge::RequestContext& ctx, forge::MiddlewareNext next) {
        order.push_back(1);
        next(ctx);
        order.push_back(11);
    };
    forge::MiddlewareFn mw2 = [&order](forge::RequestContext& ctx, forge::MiddlewareNext next) {
        order.push_back(2);
        next(ctx);
        order.push_back(22);
    };

    forge::Handler handler = [&order](forge::RequestContext& ctx) {
        order.push_back(99);
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    };

    auto chain = forge::buildMiddlewareChain(handler, {mw1, mw2});

    auto req = makeRequest("GET", "/test");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    chain(ctx);

    REQUIRE(order.size() == 5);
    REQUIRE(order[0] == 1);
    REQUIRE(order[1] == 2);
    REQUIRE(order[2] == 99);
    REQUIRE(order[3] == 22);
    REQUIRE(order[4] == 11);
}

TEST_CASE("Middleware short-circuit", "[middleware]") {
    bool handlerCalled = false;

    forge::MiddlewareFn blocker = [](forge::RequestContext& ctx, forge::MiddlewareNext) {
        ctx.respond(forge::HttpResponse::forbidden());
    };

    forge::Handler handler = [&handlerCalled](forge::RequestContext& ctx) {
        handlerCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    };

    auto chain = forge::buildMiddlewareChain(handler, {blocker});

    auto req = makeRequest("GET", "/test");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    chain(ctx);

    REQUIRE(ctx.responseStatus == 403);
    REQUIRE_FALSE(handlerCalled);
}

TEST_CASE("CORS sets headers on GET", "[middleware]") {
    bool handlerCalled = false;
    forge::MiddlewareNext handler = [&handlerCalled](forge::RequestContext& ctx) {
        handlerCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    };

    auto corsMw = forge::makeCorsMiddleware("http://localhost:3000");

    auto req = makeRequest("GET", "/api/test");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    corsMw(ctx, handler);

    REQUIRE(handlerCalled);
    REQUIRE(ctx.responseHeaders["Access-Control-Allow-Origin"] == "http://localhost:3000");
    REQUIRE(ctx.responseHeaders["Access-Control-Allow-Credentials"] == "true");
}

// AC-264 (F-40): the Library page frames kiwix-serve, which lives on Forge's own origin under
// /kiwix/. Forge's own pages still refuse to be framed by anyone, and their CSP lets them frame
// only their own origin (frame-src falls back to default-src 'self').
TEST_CASE("AC-264 security headers: Forge is never framed, it frames only its own origin", "[middleware]") {
    forge::MiddlewareNext handler = [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok("<!doctype html>"));
    };
    for (const char* path : {"/library", "/library/read/wikipedia_en_all/A/Water", "/api/health"}) {
        auto req = makeRequest("GET", path);
        forge::Connection conn(-1);
        forge::RequestContext ctx{req, conn};
        forge::SecurityHeadersMiddleware(ctx, handler);

        INFO(path);
        CHECK(ctx.responseHeaders["X-Frame-Options"] == "DENY");
        const std::string csp = ctx.responseHeaders["Content-Security-Policy"];
        CHECK(csp.find("frame-ancestors 'none'") != std::string::npos);
        CHECK(csp.rfind("default-src 'self';", 0) == 0);
        // No frame-src/child-src that would widen what Forge may frame beyond 'self'.
        CHECK(csp.find("frame-src") == std::string::npos);
        CHECK(csp.find("child-src") == std::string::npos);
    }
}

// Fix list 80: game builds under /games/ may compile WebAssembly and be framed by
// Forge's own pages; nothing else changes.
TEST_CASE("Security headers: the app may connect only to its own origin (S-13)", "[middleware]") {
    forge::MiddlewareNext handler = [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok("<!doctype html>"));
    };
    auto req = makeRequest("GET", "/files");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    forge::SecurityHeadersMiddleware(ctx, handler);
    const std::string csp = ctx.responseHeaders["Content-Security-Policy"];
    // 'self' covers the app's own ws:/wss: /ws (CSP Level 3); no other WebSocket host.
    CHECK(csp.find("connect-src 'self';") != std::string::npos);
    CHECK(csp.find("ws:") == std::string::npos);
    CHECK(csp.find("wss:") == std::string::npos);
}

TEST_CASE("Logging: share-link tokens never reach the log path (S-12)", "[middleware]") {
    auto path = [](const std::string& p) {
        auto req = makeRequest("GET", p);
        return req.pathForLog();
    };
    CHECK(path("/api/v1/files/shared/AbC123secret") == "/api/v1/files/shared/<token>");
    CHECK(path("/api/v1/files/shared/AbC123secret/extra") == "/api/v1/files/shared/<token>/extra");
    CHECK(path("/api/v1/files/shared/") == "/api/v1/files/shared/");
    CHECK(path("/api/v1/files/12/download") == "/api/v1/files/12/download");
}

TEST_CASE("Logging: the request-completed line redacts a share token (S-12)", "[middleware]") {
    const std::string logPath = "/tmp/forge_test_s12.log";
    std::filesystem::remove(logPath);
    forge::Logger::setLevel(forge::Logger::Level::INFO);
    forge::Logger::setEnabledCategories("all");
    forge::Logger::setOutputFile(logPath);
    std::stringstream devnull;
    auto* oldBuf = std::cerr.rdbuf(devnull.rdbuf());
    auto req = makeRequest("GET", "/api/v1/files/shared/TopSecretToken42");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    ctx.responseStatus = 404;
    forge::logRequestCompleted(ctx);
    forge::Logger::flush();
    std::cerr.rdbuf(oldBuf);
    forge::Logger::closeOutputFile();
    std::ifstream f(logPath);
    std::string all((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
    CHECK(all.find("TopSecretToken42") == std::string::npos);
    CHECK(all.find("/api/v1/files/shared/<token>") != std::string::npos);
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
}

TEST_CASE("Security headers: /games/* allows wasm and same-origin framing only", "[middleware][games]") {
    forge::MiddlewareNext handler = [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok("{}"));
    };
    CHECK(forge::isGamesPath("/games/arcane_bastion/manifest.json"));
    CHECK_FALSE(forge::isGamesPath("/games"));
    CHECK_FALSE(forge::isGamesPath("/gamesx/a"));
    CHECK_FALSE(forge::isGamesPath("/api/v1/games"));

    auto req = makeRequest("GET", "/games/arcane_bastion/b/abc1234/index.html");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    forge::SecurityHeadersMiddleware(ctx, handler);
    CHECK(ctx.responseHeaders["X-Frame-Options"] == "SAMEORIGIN");
    const std::string csp = ctx.responseHeaders["Content-Security-Policy"];
    CHECK(csp.rfind("default-src 'self';", 0) == 0);
    CHECK(csp.find("'wasm-unsafe-eval'") != std::string::npos);
    CHECK(csp.find("frame-ancestors 'self'") != std::string::npos);
    CHECK(csp.find("frame-ancestors 'none'") == std::string::npos);
    CHECK(csp.find("'unsafe-eval'") == std::string::npos);

    for (const char* path : {"/api/v1/games", "/projects/1/play", "/gamesx"}) {
        auto other = makeRequest("GET", path);
        forge::RequestContext octx{other, conn};
        forge::SecurityHeadersMiddleware(octx, handler);
        INFO(path);
        CHECK(octx.responseHeaders["X-Frame-Options"] == "DENY");
        CHECK(octx.responseHeaders["Content-Security-Policy"].find("wasm-unsafe-eval") == std::string::npos);
    }
}

TEST_CASE("CORS OPTIONS preflight 204", "[middleware]") {
    bool handlerCalled = false;
    forge::MiddlewareNext handler = [&handlerCalled](forge::RequestContext&) {
        handlerCalled = true;
    };

    auto corsMw = forge::makeCorsMiddleware("http://localhost:3000");

    auto req = makeRequest("OPTIONS", "/api/test");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    corsMw(ctx, handler);

    REQUIRE(ctx.responseStatus == 204);
    REQUIRE_FALSE(handlerCalled);
}

TEST_CASE("JSON body parse valid", "[middleware]") {
    bool handlerCalled = false;
    forge::MiddlewareNext handler = [&handlerCalled](forge::RequestContext& ctx) {
        handlerCalled = true;
        REQUIRE(ctx.parsedBody.has_value());
        REQUIRE((*ctx.parsedBody)["key"] == "value");
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    };

    auto req = makeRequest("POST", "/api/test");
    req.headers["content-type"] = "application/json";
    req.body = R"({"key":"value"})";
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    forge::JsonBodyMiddleware(ctx, handler);

    REQUIRE(handlerCalled);
}

TEST_CASE("JSON body parse invalid returns 400", "[middleware]") {
    bool handlerCalled = false;
    forge::MiddlewareNext handler = [&handlerCalled](forge::RequestContext&) {
        handlerCalled = true;
    };

    auto req = makeRequest("POST", "/api/test");
    req.headers["content-type"] = "application/json";
    req.body = "not valid json";
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    forge::JsonBodyMiddleware(ctx, handler);

    REQUIRE(ctx.responseStatus == 400);
    REQUIRE_FALSE(handlerCalled);
}

TEST_CASE("JSON body skip non-JSON content type", "[middleware]") {
    bool handlerCalled = false;
    forge::MiddlewareNext handler = [&handlerCalled](forge::RequestContext& ctx) {
        handlerCalled = true;
        ctx.respond(forge::HttpResponse::ok(R"({})"));
    };

    auto req = makeRequest("POST", "/api/test");
    req.headers["content-type"] = "text/plain";
    req.body = "hello world";
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    forge::JsonBodyMiddleware(ctx, handler);

    REQUIRE(handlerCalled);
    REQUIRE_FALSE(ctx.parsedBody.has_value());
}

TEST_CASE("respond sets X-Request-Id and X-Response-Time", "[middleware]") {
    auto req = makeRequest("GET", "/test");
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};
    ctx.requestId = "abc123";
    ctx.startTime = std::chrono::steady_clock::now();

    ctx.respond(forge::HttpResponse::ok(R"({})"));

    std::string resp(conn.writeBuffer.begin(), conn.writeBuffer.end());
    REQUIRE(resp.find("X-Request-Id: abc123") != std::string::npos);
    REQUIRE(resp.find("X-Response-Time:") != std::string::npos);
}

TEST_CASE("Middleware: respondStreamingFile inlines small files into writeBuffer",
          "[middleware]") {
    std::string path = "/tmp/forge_test_respond_stream_small.txt";
    std::string content = "hello streaming world";
    { std::ofstream f(path); f << content; }

    forge::HttpRequest req;
    req.method = "GET";
    req.path = "/foo";
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};

    forge::HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setHeader("Content-Type", "text/plain");

    std::ifstream file(path, std::ios::binary);
    REQUIRE(file);
    ctx.respondStreamingFile(std::move(resp), std::move(file),
                             static_cast<int64_t>(content.size()));

    std::string written(conn.writeBuffer.data(), conn.writeBuffer.size());
    CHECK(written.find("HTTP/1.1 200 OK\r\n") != std::string::npos);
    CHECK(written.find("Content-Length: " +
                       std::to_string(content.size())) != std::string::npos);
    CHECK(written.find("\r\n\r\n" + content) != std::string::npos);
    CHECK(conn.state == forge::ConnectionState::Writing);
    CHECK_FALSE(conn.streamSource.active());

    std::filesystem::remove(path);
}

TEST_CASE("Middleware: respondStreamingFile hands >64KB file off to streamSource",
          "[middleware]") {
    std::string path = "/tmp/forge_test_respond_stream_large.bin";
    const size_t total = 70 * 1024;
    std::string content(total, 'x');
    { std::ofstream f(path, std::ios::binary); f.write(content.data(), total); }

    forge::HttpRequest req;
    req.method = "GET";
    req.path = "/foo";
    forge::Connection conn(-1);
    forge::RequestContext ctx{req, conn};

    forge::HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setHeader("Content-Type", "application/octet-stream");

    std::ifstream file(path, std::ios::binary);
    REQUIRE(file);
    ctx.respondStreamingFile(std::move(resp), std::move(file),
                             static_cast<int64_t>(total));

    CHECK(conn.streamSource.active());
    CHECK(conn.streamSource.remaining ==
          total - forge::constants::FILE_CHUNK_SIZE);
    CHECK(conn.state == forge::ConnectionState::Writing);

    std::filesystem::remove(path);
}

TEST_CASE("effectiveClientIp honours X-Forwarded-For only from trusted proxies", "[middleware]") {
    std::vector<std::string> trusted{"10.0.0.1"};

    SECTION("untrusted peer ignores XFF and returns the socket peer") {
        auto req = makeRequest("GET", "/x");
        req.headers["x-forwarded-for"] = "1.2.3.4";
        forge::Connection conn(-1);
        conn.clientIp = "203.0.113.9";  // not in trusted list
        forge::RequestContext ctx{req, conn};
        REQUIRE(forge::effectiveClientIp(ctx, trusted) == "203.0.113.9");
    }

    SECTION("trusted peer with single XFF entry returns the real client") {
        auto req = makeRequest("GET", "/x");
        req.headers["x-forwarded-for"] = "1.2.3.4";
        forge::Connection conn(-1);
        conn.clientIp = "10.0.0.1";
        forge::RequestContext ctx{req, conn};
        REQUIRE(forge::effectiveClientIp(ctx, trusted) == "1.2.3.4");
    }

    SECTION("trusted peer with a chain returns the last (trimmed) entry") {
        auto req = makeRequest("GET", "/x");
        req.headers["x-forwarded-for"] = "9.9.9.9, 8.8.8.8 , 1.2.3.4";
        forge::Connection conn(-1);
        conn.clientIp = "10.0.0.1";
        forge::RequestContext ctx{req, conn};
        REQUIRE(forge::effectiveClientIp(ctx, trusted) == "1.2.3.4");
    }

    SECTION("trusted peer with no XFF falls back to the socket peer") {
        auto req = makeRequest("GET", "/x");
        forge::Connection conn(-1);
        conn.clientIp = "10.0.0.1";
        forge::RequestContext ctx{req, conn};
        REQUIRE(forge::effectiveClientIp(ctx, trusted) == "10.0.0.1");
    }
}

TEST_CASE("makeRateLimitMiddleware limits per trusted-proxy XFF identity", "[middleware]") {
    forge::RateLimiter::Config cfg;
    cfg.maxTokens = 2;
    cfg.refillRate = 1;  // 1/s — no refill within the test's microseconds
    forge::RateLimiter limiter(cfg);

    auto mw = forge::makeRateLimitMiddleware(limiter, {"10.0.0.1"});  // trust the proxy
    int handlerCalls = 0;
    forge::Handler handler = [&handlerCalls](forge::RequestContext& ctx) {
        ++handlerCalls;
        ctx.respond(forge::HttpResponse::ok("{}"));
    };
    auto chain = forge::buildMiddlewareChain(handler, {mw});

    auto run = [&](const std::string& xff) {
        auto req = makeRequest("GET", "/t");
        req.headers["x-forwarded-for"] = xff;
        forge::Connection conn(-1);
        conn.clientIp = "10.0.0.1";  // the trusted proxy is the socket peer
        forge::RequestContext ctx{req, conn};
        chain(ctx);
        return ctx.responseStatus;
    };

    REQUIRE(run("1.1.1.1") == 200);
    REQUIRE(run("1.1.1.1") == 200);
    REQUIRE(run("1.1.1.1") == 429);  // 1.1.1.1 exhausted (keyed on the real client, not the proxy)
    REQUIRE(handlerCalls == 2);
    REQUIRE(run("2.2.2.2") == 200);  // a different real client still has tokens
    REQUIRE(handlerCalls == 3);
}

TEST_CASE("mapServiceError adds Retry-After only when the error carries one", "[middleware]") {
    auto plain = forge::mapServiceError(forge::ServiceError::serviceUnavailable("Down"));
    CHECK(plain.statusCode == 503);
    CHECK(plain.headers.count("Retry-After") == 0);

    auto retry = forge::mapServiceError(
        forge::ServiceError::serviceUnavailable("Busy").withRetryAfter(7));
    CHECK(retry.statusCode == 503);
    REQUIRE(retry.headers.count("Retry-After") == 1);
    CHECK(retry.headers.at("Retry-After") == "7");
    CHECK(retry.body == forge::HttpResponse::serviceUnavailable("Busy").body);

    auto notFound = forge::mapServiceError(forge::ServiceError::notFound("Nope"));
    CHECK(notFound.statusCode == 404);
    CHECK(notFound.headers.count("Retry-After") == 0);
}

TEST_CASE("mapServiceError maps PayloadTooLarge to 413", "[middleware]") {
    auto r = forge::mapServiceError(forge::ServiceError::payloadTooLarge("Too big"));
    CHECK(r.statusCode == 413);
    CHECK(r.body == forge::HttpResponse::payloadTooLarge("Too big").body);
}

TEST_CASE("mapServiceError maps Unauthorized to 401", "[middleware]") {
    auto r = forge::mapServiceError(forge::ServiceError::unauthorized("Invalid credentials"));
    CHECK(r.statusCode == 401);
    CHECK(r.body == forge::HttpResponse::unauthorized("Invalid credentials").body);
}

TEST_CASE("WeatherService reports local failures as typed errors", "[middleware][weather]") {
    // No API key any more (Open-Meteo); only an empty location is a local
    // failure. Port 1 on loopback refuses, so a stray network call would show
    // up as BadGateway rather than reaching the internet.
    forge::WeatherService weather(1800, "http://127.0.0.1:1/forecast", "http://127.0.0.1:1/search");
    for (const char* loc : {"", "   ", ", CA"}) {
        auto r = weather.getWeather(loc);
        REQUIRE(r.isErr());
        CHECK(r.error().code == forge::ErrorCode::BadRequest);
        CHECK(r.error().message == "Location is required");
    }
}

TEST_CASE("GitHubService rejects bad URLs without a network call", "[middleware][github]") {
    forge::GitHubService gh("");
    auto readme = gh.fetchReadme("");
    REQUIRE(readme.isErr());
    CHECK(readme.error().code == forge::ErrorCode::Internal);
    CHECK(readme.error().message == "No GitHub URL provided");

    auto stats = gh.fetchRepoStats("https://example.com/not-github");
    REQUIRE(stats.isErr());
    CHECK(stats.error().code == forge::ErrorCode::Internal);
    CHECK(stats.error().message == "Invalid GitHub URL");
    // 500 is what the HTTP API has always returned for these.
    CHECK(forge::mapServiceError(stats.error()).statusCode == 500);
}

TEST_CASE("GitHubService: a 404 from GitHub is NotFound (404)", "[middleware][github]") {
    int calls = 0;
    forge::GitHubService gh("", 3600,
        [&calls](const std::string&, const std::vector<std::pair<std::string, std::string>>&,
                 int) {
            ++calls;
            forge::HttpClientResponse r;
            r.statusCode = 404;
            r.body = R"({"message":"Not Found"})";
            return r;
        });

    auto readme = gh.fetchReadme("https://github.com/owner/missing");
    REQUIRE(readme.isErr());
    CHECK(readme.error().code == forge::ErrorCode::NotFound);
    CHECK(readme.error().message == "README not found");
    CHECK(forge::mapServiceError(readme.error()).statusCode == 404);

    auto stats = gh.fetchRepoStats("https://github.com/owner/missing");
    REQUIRE(stats.isErr());
    CHECK(stats.error().code == forge::ErrorCode::NotFound);
    CHECK(stats.error().message == "Repository not found");
    CHECK(forge::mapServiceError(stats.error()).statusCode == 404);
    CHECK(calls == 2);
}

TEST_CASE("etagMatches: exact, list, weak and star", "[middleware]") {
    const std::string tag = "\"123\"";
    REQUIRE(forge::etagMatches("\"123\"", tag));
    REQUIRE(forge::etagMatches("\"a\", \"123\"", tag));
    REQUIRE(forge::etagMatches("W/\"123\"", tag));
    REQUIRE(forge::etagMatches("*", tag));
    REQUIRE_FALSE(forge::etagMatches("\"124\"", tag));
    REQUIRE_FALSE(forge::etagMatches("", tag));
    REQUIRE_FALSE(forge::etagMatches("\"123\"", ""));
}

// ─── Public-Forge front door (lane L2): origins list, HSTS, direct-loopback ───

TEST_CASE("N7 CORS: a request Origin in the list is echoed, others get the first entry", "[middleware][cors]") {
    forge::MiddlewareNext handler = [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok("{}"));
    };
    auto corsMw = forge::makeCorsMiddleware(std::vector<std::string>{
        "https://forge.example.com", "https://box.tail1234.ts.net"});
    forge::Connection conn(-1);

    auto viaTailnet = makeRequest("GET", "/api/test");
    viaTailnet.headers["origin"] = "https://box.tail1234.ts.net";
    forge::RequestContext a{viaTailnet, conn};
    corsMw(a, handler);
    CHECK(a.responseHeaders["Access-Control-Allow-Origin"] == "https://box.tail1234.ts.net");
    CHECK(a.responseHeaders["Vary"] == "Origin");

    auto evil = makeRequest("GET", "/api/test");
    evil.headers["origin"] = "https://evil.example";
    forge::RequestContext b{evil, conn};
    corsMw(b, handler);
    CHECK(b.responseHeaders["Access-Control-Allow-Origin"] == "https://forge.example.com");

    auto none = makeRequest("GET", "/api/test");
    forge::RequestContext c{none, conn};
    corsMw(c, handler);
    CHECK(c.responseHeaders["Access-Control-Allow-Origin"] == "https://forge.example.com");

    CHECK(forge::corsOriginFor({"https://a.example"}, "https://a.example") == "https://a.example");
    CHECK(forge::corsOriginFor({"https://a.example"}, "https://a.example.evil") == "https://a.example");
}

TEST_CASE("HSTS: default one year, configurable, off at 0", "[middleware]") {
    forge::MiddlewareNext handler = [](forge::RequestContext& ctx) {
        ctx.respond(forge::HttpResponse::ok("{}"));
    };
    forge::Connection conn(-1);
    for (const char* path : {"/", "/api/health", "/games/x/manifest.json"}) {
        auto req = makeRequest("GET", path);
        forge::RequestContext ctx{req, conn};
        forge::SecurityHeadersMiddleware(ctx, handler);
        INFO(path);
        CHECK(ctx.responseHeaders["Strict-Transport-Security"] == "max-age=31536000");
    }

    forge::Config cfg;
    CHECK(forge::hstsValueFromConfig(cfg) == "max-age=31536000");
    cfg.set("hsts_max_age", "600");
    cfg.set("hsts_include_subdomains", "true");
    CHECK(forge::hstsValueFromConfig(cfg) == "max-age=600; includeSubDomains");
    cfg.set("hsts_max_age", "0");
    CHECK(forge::hstsValueFromConfig(cfg).empty());

    auto off = forge::makeSecurityHeadersMiddleware("");
    auto req = makeRequest("GET", "/");
    forge::RequestContext ctx{req, conn};
    off(ctx, handler);
    CHECK(ctx.responseHeaders.count("Strict-Transport-Security") == 0);
    CHECK(ctx.responseHeaders["X-Frame-Options"] == "DENY");
}

TEST_CASE("N8 isDirectLoopbackRequest: loopback peer without proxy headers only", "[middleware]") {
    auto check = [](const std::string& peer, const char* header) {
        auto req = makeRequest("GET", "/readyz");
        if (header) req.headers[header] = "203.0.113.9";
        forge::Connection conn(-1);
        conn.clientIp = peer;
        forge::RequestContext ctx{req, conn};
        return forge::isDirectLoopbackRequest(ctx);
    };
    CHECK(check("127.0.0.1", nullptr));
    CHECK(check("::1", nullptr));
    CHECK(check("::ffff:127.0.0.1", nullptr));
    CHECK_FALSE(check("100.64.1.2", nullptr));
    CHECK_FALSE(check("192.168.1.5", nullptr));
    CHECK_FALSE(check("", nullptr));
    for (const char* h : {"x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host"}) {
        INFO(h);
        CHECK_FALSE(check("127.0.0.1", h));
    }
}

TEST_CASE("A-21 trustedForwardedProto: X-Forwarded-Proto only from a trusted proxy", "[middleware]") {
    forge::RateLimiter limiter({1000, 1000, 60});
    auto rl = forge::makeRateLimitMiddleware(limiter, {"127.0.0.1"});
    auto run = [&](const std::string& peer) {
        auto req = makeRequest("POST", "/api/v1/auth/login");
        req.headers["x-forwarded-proto"] = "https";
        forge::Connection conn(-1);
        conn.clientIp = peer;
        forge::RequestContext ctx{req, conn};
        std::string proto;
        rl(ctx, [&proto](forge::RequestContext& c) { proto = forge::trustedForwardedProto(c); });
        return proto;
    };
    CHECK(run("127.0.0.1") == "https");
    CHECK(run("203.0.113.9").empty());   // a client claiming https for itself
}
