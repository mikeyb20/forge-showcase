#include <catch2/catch_test_macros.hpp>

#include "core/HttpResponse.h"

TEST_CASE("HttpResponse serialize basic", "[http_response]") {
    forge::HttpResponse resp;
    resp.statusCode = 200;
    resp.statusText = "OK";
    resp.setBody("hello");
    std::string s = resp.serialize();
    REQUIRE(s.find("HTTP/1.1 200 OK\r\n") != std::string::npos);
    REQUIRE(s.find("Content-Length: 5\r\n") != std::string::npos);
    REQUIRE(s.find("\r\n\r\nhello") != std::string::npos);
}

TEST_CASE("HttpResponse ok factory", "[http_response]") {
    auto resp = forge::HttpResponse::ok(R"({"key":"val"})");
    REQUIRE(resp.statusCode == 200);
    REQUIRE(resp.headers["Content-Type"] == "application/json");
    REQUIRE(resp.headers["Content-Length"] == "13");
    std::string s = resp.serialize();
    REQUIRE(s.find(R"({"key":"val"})") != std::string::npos);
}

TEST_CASE("HttpResponse notFound factory", "[http_response]") {
    auto resp = forge::HttpResponse::notFound();
    REQUIRE(resp.statusCode == 404);
    std::string s = resp.serialize();
    REQUIRE(s.find("404 Not Found") != std::string::npos);
    REQUIRE(resp.body.find("\"error\"") != std::string::npos);
}

TEST_CASE("HttpResponse badRequest factory", "[http_response]") {
    auto resp = forge::HttpResponse::badRequest("invalid input");
    REQUIRE(resp.statusCode == 400);
    REQUIRE(resp.body.find("invalid input") != std::string::npos);
}

TEST_CASE("HttpResponse methodNotAllowed factory", "[http_response]") {
    auto resp = forge::HttpResponse::methodNotAllowed();
    REQUIRE(resp.statusCode == 405);
    std::string s = resp.serialize();
    REQUIRE(s.find("405 Method Not Allowed") != std::string::npos);
}

TEST_CASE("HttpResponse noContent factory", "[http_response]") {
    auto resp = forge::HttpResponse::noContent();
    REQUIRE(resp.statusCode == 204);
    REQUIRE(resp.body.empty());
    REQUIRE(resp.headers["Content-Length"] == "0");
}

TEST_CASE("HttpResponse fileContent factory", "[http_response]") {
    auto resp = forge::HttpResponse::fileContent("body{margin:0}", "text/css; charset=utf-8");
    REQUIRE(resp.statusCode == 200);
    REQUIRE(resp.headers["Content-Type"] == "text/css; charset=utf-8");
    REQUIRE(resp.headers["Content-Length"] == "14");
}

TEST_CASE("HttpResponse custom headers", "[http_response]") {
    forge::HttpResponse resp;
    resp.setHeader("X-Custom", "value123");
    resp.setBody("");
    std::string s = resp.serialize();
    REQUIRE(s.find("X-Custom: value123\r\n") != std::string::npos);
}
