#include <catch2/catch_test_macros.hpp>

#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>

#include "util/Config.h"

static const std::string SERVER_CONF = std::string(FORGE_SOURCE_DIR) + "/config/server.conf";

TEST_CASE("Config reads values from server.conf", "[config]") {
    auto config = forge::Config::load(SERVER_CONF);
    REQUIRE(config.get("port") == "8080");
    REQUIRE(config.get("listen_address") == "127.0.0.1");
    REQUIRE(config.get("log_level") == "debug");
}

TEST_CASE("Config default for missing key", "[config]") {
    auto config = forge::Config::load(SERVER_CONF);
    REQUIRE(config.get("nonexistent", "fallback") == "fallback");
    REQUIRE(config.get("nonexistent") == "");
}

TEST_CASE("Config int getter", "[config]") {
    auto config = forge::Config::load(SERVER_CONF);
    REQUIRE(config.getInt("port") == 8080);
    REQUIRE(config.getInt("max_connections") == 1024);
    REQUIRE(config.getInt("missing_key", 99) == 99);
}

TEST_CASE("Config expands ${VAR} from the environment", "[config]") {
    setenv("FORGE_TEST_SECRET", "s3cr3t-from-env", 1);
    unsetenv("FORGE_TEST_UNDEFINED_XYZ");

    auto tmp = std::filesystem::temp_directory_path() / "forge_cfg_interp_test.conf";
    {
        std::ofstream f(tmp);
        f << "jwt_secret=${FORGE_TEST_SECRET}\n"
          << "plain=literal-value\n"
          << "embedded=host=db password=${FORGE_TEST_SECRET}\n"
          << "missing=${FORGE_TEST_UNDEFINED_XYZ}\n";
    }
    auto config = forge::Config::load(tmp.string());

    REQUIRE(config.get("jwt_secret") == "s3cr3t-from-env");
    REQUIRE(config.get("plain") == "literal-value");
    REQUIRE(config.get("embedded") == "host=db password=s3cr3t-from-env");
    REQUIRE(config.get("missing").empty());  // undefined var → empty

    std::filesystem::remove(tmp);
}

TEST_CASE("Config bool getter", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_bool.conf");
        f << "flag_true=true\n";
        f << "flag_yes=yes\n";
        f << "flag_one=1\n";
        f << "flag_false=false\n";
        f << "flag_no=no\n";
        f << "flag_zero=0\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_bool.conf");
    REQUIRE(config.getBool("flag_true") == true);
    REQUIRE(config.getBool("flag_yes") == true);
    REQUIRE(config.getBool("flag_one") == true);
    REQUIRE(config.getBool("flag_false") == false);
    REQUIRE(config.getBool("flag_no") == false);
    REQUIRE(config.getBool("flag_zero") == false);
    REQUIRE(config.getBool("missing", true) == true);
    REQUIRE(config.getBool("missing", false) == false);
}

TEST_CASE("Config strips comments", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_comments.conf");
        f << "# full line comment\n";
        f << "key1=value1\n";
        f << "key2=value2 # inline comment\n";
        f << "  # indented comment\n";
        f << "key3 = value3\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_comments.conf");
    REQUIRE(config.get("key1") == "value1");
    REQUIRE(config.get("key2") == "value2");
    REQUIRE(config.get("key3") == "value3");
}

TEST_CASE("Config missing file returns empty config", "[config]") {
    auto config = forge::Config::load("/tmp/forge_nonexistent_file.conf");
    REQUIRE(config.get("anything") == "");
    REQUIRE(config.get("anything", "default") == "default");
}

TEST_CASE("Config empty file returns defaults", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_empty.conf");
    }
    auto config = forge::Config::load("/tmp/forge_test_empty.conf");
    REQUIRE(config.get("anything") == "");
    REQUIRE(config.get("anything", "fallback") == "fallback");
    REQUIRE(config.getInt("port", 3000) == 3000);
    REQUIRE(config.getBool("flag", true) == true);
}

TEST_CASE("Config comments and whitespace only", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_comments_only.conf");
        f << "# comment line 1\n";
        f << "  # indented comment\n";
        f << "\n";
        f << "   \n";
        f << "\t\n";
        f << "# another comment\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_comments_only.conf");
    REQUIRE(config.get("anything") == "");
    REQUIRE(config.get("anything", "default") == "default");
}

TEST_CASE("Config malformed lines skipped", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_malformed.conf");
        f << "valid_key=valid_value\n";
        f << "no_equals_sign\n";
        f << "another line without delimiter\n";
        f << "also_valid=works\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_malformed.conf");
    REQUIRE(config.get("valid_key") == "valid_value");
    REQUIRE(config.get("also_valid") == "works");
    REQUIRE(config.get("no_equals_sign") == "");
}

TEST_CASE("Config duplicate keys last wins", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_dup.conf");
        f << "color=red\n";
        f << "color=blue\n";
        f << "color=green\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_dup.conf");
    REQUIRE(config.get("color") == "green");
}

TEST_CASE("Config value contains equals sign", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_equals.conf");
        f << "url=http://example.com?a=1&b=2\n";
        f << "expr=x=y=z\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_equals.conf");
    REQUIRE(config.get("url") == "http://example.com?a=1&b=2");
    REQUIRE(config.get("expr") == "x=y=z");
}

TEST_CASE("Config empty value", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_empty_val.conf");
        f << "empty_key=\n";
        f << "normal_key=hello\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_empty_val.conf");
    REQUIRE(config.get("empty_key") == "");
    REQUIRE(config.get("empty_key", "default") == "");
    REQUIRE(config.get("normal_key") == "hello");
    REQUIRE(config.get("nonexistent", "default") == "default");
}

TEST_CASE("Config getInt non-numeric returns default", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_nonnumeric.conf");
        f << "port=abc\n";
        f << "count=12.5\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_nonnumeric.conf");
    REQUIRE(config.getInt("port", 99) == 99);
    REQUIRE(config.getInt("count", 0) == 0);  // "12.5" is not a valid integer
}

TEST_CASE("Config getInt overflow returns default", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_overflow.conf");
        f << "big=99999999999999999999\n";
        f << "negative=-99999999999999999999\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_overflow.conf");
    REQUIRE(config.getInt("big", 42) == 42);
    REQUIRE(config.getInt("negative", -1) == -1);
}

TEST_CASE("Config getBool edge cases", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_bool_edge.conf");
        f << "upper=TRUE\n";
        f << "mixed=TrUe\n";
        f << "yes_cap=Yes\n";
        f << "unrecognized=maybe\n";
        f << "number_two=2\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_bool_edge.conf");
    REQUIRE(config.getBool("upper") == true);
    REQUIRE(config.getBool("mixed") == true);
    REQUIRE(config.getBool("yes_cap") == true);
    REQUIRE(config.getBool("unrecognized", false) == false);
    REQUIRE(config.getBool("unrecognized", true) == true);
    REQUIRE(config.getBool("number_two", false) == false);
}

// ─── Server mode + startup validation ───────────────────────────

static forge::Config makeConfig(const std::string& mode,
                                const std::string& origin,
                                const std::string& jwt = "9f2c4e7a1b3d5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4") {
    forge::Config c;
    if (!mode.empty()) c.set("mode", mode);
    if (!origin.empty()) c.set("allowed_origin", origin);
    c.set("jwt_secret", jwt);
    return c;
}

TEST_CASE("Config getMode parses development/production", "[config]") {
    forge::Config c;
    REQUIRE(c.getMode() == forge::ServerMode::Development);  // empty -> default
    c.set("mode", "production");
    REQUIRE(c.getMode() == forge::ServerMode::Production);
    c.set("mode", "PROD");
    REQUIRE(c.getMode() == forge::ServerMode::Production);
    c.set("mode", "Development");
    REQUIRE(c.getMode() == forge::ServerMode::Development);
}

TEST_CASE("Config getMode rejects unknown value", "[config]") {
    forge::Config c;
    c.set("mode", "staging");
    REQUIRE_THROWS_AS(c.getMode(), std::runtime_error);
}

TEST_CASE("validateStartupConfig accepts a valid dev config", "[config]") {
    auto c = makeConfig("development", "http://localhost:3000");
    REQUIRE_NOTHROW(forge::validateStartupConfig(c));
}

TEST_CASE("validateStartupConfig accepts a valid production config", "[config]") {
    auto c = makeConfig("production", "https://forge.example.com");
    REQUIRE_NOTHROW(forge::validateStartupConfig(c));
}

TEST_CASE("validateStartupConfig: empty jwt_secret is fatal", "[config]") {
    auto c = makeConfig("development", "http://localhost:3000", "");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
}

TEST_CASE("validateStartupConfig: production wildcard origin is fatal", "[config]") {
    auto c = makeConfig("production", "*");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
}

TEST_CASE("validateStartupConfig: production schemeless origin is fatal", "[config]") {
    auto c = makeConfig("production", "forge.example.com");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
}

TEST_CASE("validateStartupConfig: production empty origin is fatal", "[config]") {
    auto c = makeConfig("production", "");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
}

TEST_CASE("validateStartupConfig: unknown mode is fatal", "[config]") {
    auto c = makeConfig("staging", "http://localhost:3000");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
}

TEST_CASE("validateStartupConfig: dev empty origin is allowed", "[config]") {
    auto c = makeConfig("development", "");
    REQUIRE_NOTHROW(forge::validateStartupConfig(c));
}

TEST_CASE("validateStartupConfig: bundled server.conf is valid", "[config]") {
    auto config = forge::Config::load(SERVER_CONF);
    REQUIRE_NOTHROW(forge::validateStartupConfig(config));
}

TEST_CASE("Config getInt64 reads values above INT_MAX", "[config]") {
    {
        std::ofstream f("/tmp/forge_test_int64.conf");
        f << "max_upload_bytes=10737418240\n";
        f << "bad=ten\n";
    }
    auto config = forge::Config::load("/tmp/forge_test_int64.conf");
    REQUIRE(config.getInt64("max_upload_bytes") == 10737418240LL);
    REQUIRE(config.getInt64("bad", 7) == 7);
    REQUIRE(config.getInt64("missing", 42) == 42);
}

// ─── allowed_origins list (public-Forge N7) ─────────────────────

TEST_CASE("allowedOrigins: list plus legacy key, trimmed, no duplicates", "[config]") {
    forge::Config c;
    CHECK(forge::allowedOrigins(c) == std::vector<std::string>{"http://localhost:3000"});
    c.set("allowed_origin", "https://box.tail1234.ts.net");
    CHECK(forge::allowedOrigins(c) == std::vector<std::string>{"https://box.tail1234.ts.net"});
    c.set("allowed_origins", " https://forge.example.com/ , https://box.tail1234.ts.net,, ");
    CHECK(forge::allowedOrigins(c) ==
          std::vector<std::string>{"https://forge.example.com", "https://box.tail1234.ts.net"});
}

TEST_CASE("validateStartupConfig: production allowed_origins checks every entry", "[config]") {
    auto c = makeConfig("production", "");
    c.set("allowed_origins", "https://forge.example.com,https://box.tail1234.ts.net");
    REQUIRE_NOTHROW(forge::validateStartupConfig(c));
    c.set("allowed_origins", "https://forge.example.com,*");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
    c.set("allowed_origins", "https://forge.example.com,forge.other.com");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
    // Only the legacy key, still valid.
    auto legacy = makeConfig("production", "https://forge.example.com");
    REQUIRE_NOTHROW(forge::validateStartupConfig(legacy));
}

// ─── jwt_secret strength in production (audit A-6) ─────────────

TEST_CASE("validateStartupConfig: production refuses a short or sample jwt_secret", "[config]") {
    for (const char* weak : {"secret-key", "dev-testing-secret-key-change-in-production-32chars!",
                             "<openssl rand -hex 32>", "CHANGE_ME_CHANGE_ME_CHANGE_ME_CHANGE_ME_1234",
                             "this-is-an-example-secret-that-is-long-enough-1234"}) {
        INFO(weak);
        auto c = makeConfig("production", "https://forge.example.com", weak);
        REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
    }
    // Development still accepts the tracked dev secret.
    auto dev = makeConfig("development", "http://localhost:3000",
                          "dev-testing-secret-key-change-in-production-32chars!");
    REQUIRE_NOTHROW(forge::validateStartupConfig(dev));
}

TEST_CASE("validateStartupConfig: totp_key must be 64 hex characters when set (S-06)", "[config]") {
    auto c = makeConfig("production", "https://forge.example.com");
    REQUIRE_NOTHROW(forge::validateStartupConfig(c));  // missing: warning only
    c.set("totp_key", std::string(64, 'a'));
    REQUIRE_NOTHROW(forge::validateStartupConfig(c));
    c.set("totp_key", std::string(63, 'a'));
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
    c.set("totp_key", std::string(63, 'a') + "g");
    REQUIRE_THROWS_AS(forge::validateStartupConfig(c), std::runtime_error);
}
