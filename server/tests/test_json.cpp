#include <catch2/catch_test_macros.hpp>

#include "util/Json.h"

TEST_CASE("JSON parse valid", "[json]") {
    auto val = forge::Json::parse(R"({"key":"value","num":42})");
    REQUIRE(val["key"] == "value");
    REQUIRE(val["num"] == 42);
}

TEST_CASE("JSON parse invalid throws", "[json]") {
    REQUIRE_THROWS_AS(forge::Json::parse("not valid json{{{"), std::runtime_error);
}

TEST_CASE("JSON serialize round-trip", "[json]") {
    forge::JsonValue original;
    original["name"] = "forge";
    original["version"] = 1;

    std::string serialized = forge::Json::serialize(original);
    auto reparsed = forge::Json::parse(serialized);
    REQUIRE(reparsed["name"] == "forge");
    REQUIRE(reparsed["version"] == 1);
}

TEST_CASE("JSON isValid check", "[json]") {
    REQUIRE(forge::Json::isValid(R"({"valid":true})") == true);
    REQUIRE(forge::Json::isValid(R"([1,2,3])") == true);
    REQUIRE(forge::Json::isValid("not json") == false);
    REQUIRE(forge::Json::isValid("{broken") == false);
}


TEST_CASE("JSON parse empty string throws", "[json]") {
    REQUIRE_THROWS_AS(forge::Json::parse(""), std::runtime_error);
}

TEST_CASE("JSON parse various types", "[json]") {
    auto arr = forge::Json::parse("[1, 2, 3]");
    REQUIRE(arr.is_array());
    REQUIRE(arr.size() == 3);
    REQUIRE(arr[0] == 1);

    auto str = forge::Json::parse(R"("hello")");
    REQUIRE(str.is_string());
    REQUIRE(str == "hello");

    auto num = forge::Json::parse("42.5");
    REQUIRE(num.is_number());
    REQUIRE(num == 42.5);

    auto t = forge::Json::parse("true");
    REQUIRE(t.is_boolean());
    REQUIRE(t == true);

    auto n = forge::Json::parse("null");
    REQUIRE(n.is_null());
}

TEST_CASE("JSON nested round-trip", "[json]") {
    forge::JsonValue obj;
    obj["level1"]["level2"]["level3"]["value"] = "deep";
    obj["level1"]["array"] = forge::JsonValue::array({1, 2, 3});

    std::string serialized = forge::Json::serialize(obj);
    auto reparsed = forge::Json::parse(serialized);
    REQUIRE(reparsed["level1"]["level2"]["level3"]["value"] == "deep");
    REQUIRE(reparsed["level1"]["array"].size() == 3);
    REQUIRE(reparsed["level1"]["array"][2] == 3);
}

TEST_CASE("JSON special characters round-trip", "[json]") {
    forge::JsonValue obj;
    obj["emoji"] = "\xF0\x9F\x94\xA5";
    obj["escapes"] = "tab:\t newline:\n quote:\"";
    obj["unicode"] = "\u00E9\u00E8\u00EA";

    std::string serialized = forge::Json::serialize(obj);
    auto reparsed = forge::Json::parse(serialized);
    REQUIRE(reparsed["emoji"] == "\xF0\x9F\x94\xA5");
    REQUIRE(reparsed["escapes"] == "tab:\t newline:\n quote:\"");
    REQUIRE(reparsed["unicode"] == "\u00E9\u00E8\u00EA");
}
