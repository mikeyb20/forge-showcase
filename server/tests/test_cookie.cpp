#include <catch2/catch_test_macros.hpp>

#include <string>

#include "util/CookieUtil.h"

TEST_CASE("CookieUtil refresh cookie marks Secure only when requested", "[cookie]") {
    auto secure = forge::CookieUtil::buildRefreshCookie("tok123", 3600, true);
    REQUIRE(secure.find("refresh_token=tok123") != std::string::npos);
    REQUIRE(secure.find("; Secure") != std::string::npos);
    REQUIRE(secure.find("HttpOnly") != std::string::npos);
    REQUIRE(secure.find("SameSite=Strict") != std::string::npos);
    REQUIRE(secure.find("Path=/api/v1/auth") != std::string::npos);
    REQUIRE(secure.find("Max-Age=3600") != std::string::npos);

    auto insecure = forge::CookieUtil::buildRefreshCookie("tok123", 3600, false);
    REQUIRE(insecure.find("; Secure") == std::string::npos);  // dropped over plain HTTP
    REQUIRE(insecure.find("HttpOnly") != std::string::npos);   // other attrs unchanged
    REQUIRE(insecure.find("SameSite=Strict") != std::string::npos);
}

TEST_CASE("CookieUtil clear cookie expires and respects secure flag", "[cookie]") {
    auto cleared = forge::CookieUtil::clearRefreshCookie(true);
    REQUIRE(cleared.find("refresh_token=;") != std::string::npos);  // empty value
    REQUIRE(cleared.find("Max-Age=0") != std::string::npos);
    REQUIRE(cleared.find("; Secure") != std::string::npos);

    REQUIRE(forge::CookieUtil::clearRefreshCookie(false).find("; Secure") == std::string::npos);
}

TEST_CASE("CookieUtil extractCookie pulls a named value", "[cookie]") {
    std::string header = "foo=bar; refresh_token=abc123; baz=qux";
    REQUIRE(forge::CookieUtil::extractCookie(header, "refresh_token") == "abc123");
    REQUIRE(forge::CookieUtil::extractCookie(header, "foo") == "bar");
    REQUIRE(forge::CookieUtil::extractCookie(header, "missing").empty());
}
