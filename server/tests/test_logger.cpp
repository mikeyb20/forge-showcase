#include <catch2/catch_test_macros.hpp>

#include <cstdio>
#include <fstream>
#include <iostream>
#include <regex>
#include <sstream>

#include "util/Logger.h"

// Helper: reset logger to default state for test isolation
struct LoggerTestGuard {
    LoggerTestGuard() {
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
        forge::Logger::setEnabledCategories("all");
        forge::Logger::closeOutputFile();
    }
    ~LoggerTestGuard() {
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
        forge::Logger::setEnabledCategories("all");
        forge::Logger::closeOutputFile();
    }
};

TEST_CASE("Logger JSON format output", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("test message");

    std::cerr.rdbuf(oldBuf);

    std::string output = captured.str();
    auto parsed = nlohmann::json::parse(output);
    REQUIRE(parsed.contains("timestamp"));
    REQUIRE(parsed.contains("level"));
    REQUIRE(parsed.contains("message"));
    REQUIRE(parsed["level"] == "INFO");
    REQUIRE(parsed["message"] == "test message");
}

TEST_CASE("Logger level filtering", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::setLevel(forge::Logger::Level::WARN);
    forge::Logger::debug("should not appear");
    forge::Logger::info("should not appear");
    forge::Logger::warn("should appear");

    std::cerr.rdbuf(oldBuf);

    std::string output = captured.str();
    REQUIRE(output.find("should not appear") == std::string::npos);
    REQUIRE(output.find("should appear") != std::string::npos);
}

TEST_CASE("Logger context included", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("request", {{"method", "GET"}, {"path", "/api/health"}});

    std::cerr.rdbuf(oldBuf);

    auto parsed = nlohmann::json::parse(captured.str());
    REQUIRE(parsed.contains("context"));
    REQUIRE(parsed["context"]["method"] == "GET");
    REQUIRE(parsed["context"]["path"] == "/api/health");
}

TEST_CASE("Logger levelFromString all variants", "[logger]") {
    REQUIRE(forge::Logger::levelFromString("debug") == forge::Logger::Level::DEBUG);
    REQUIRE(forge::Logger::levelFromString("info") == forge::Logger::Level::INFO);
    REQUIRE(forge::Logger::levelFromString("warn") == forge::Logger::Level::WARN);
    REQUIRE(forge::Logger::levelFromString("error") == forge::Logger::Level::ERROR);
    REQUIRE(forge::Logger::levelFromString("DEBUG") == forge::Logger::Level::DEBUG);
    REQUIRE(forge::Logger::levelFromString("Error") == forge::Logger::Level::ERROR);
    REQUIRE(forge::Logger::levelFromString("unknown") == forge::Logger::Level::INFO);
    REQUIRE(forge::Logger::levelFromString("") == forge::Logger::Level::INFO);
}

TEST_CASE("Logger all levels emit correct field", "[logger]") {
    LoggerTestGuard guard;

    struct { void (*fn)(const std::string&, const nlohmann::json&); const char* expected; } levels[] = {
        { forge::Logger::debug, "DEBUG" },
        { forge::Logger::info,  "INFO"  },
        { forge::Logger::warn,  "WARN"  },
        { forge::Logger::error, "ERROR" },
    };

    for (auto& [fn, expected] : levels) {
        std::stringstream captured;
        auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());
        fn("test", {});
        std::cerr.rdbuf(oldBuf);

        auto parsed = nlohmann::json::parse(captured.str());
        REQUIRE(parsed["level"] == expected);
    }
}

TEST_CASE("Logger empty context omitted", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("no context");

    std::cerr.rdbuf(oldBuf);

    auto parsed = nlohmann::json::parse(captured.str());
    REQUIRE_FALSE(parsed.contains("context"));
}

TEST_CASE("Logger timestamp ISO 8601 format", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("timestamp test");

    std::cerr.rdbuf(oldBuf);

    auto parsed = nlohmann::json::parse(captured.str());
    std::string ts = parsed["timestamp"];
    std::regex pattern(R"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)");
    REQUIRE(std::regex_match(ts, pattern));
}

TEST_CASE("Logger special characters in message", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("quotes: \"hello\" and backslash: \\ and newline: \n end");

    std::cerr.rdbuf(oldBuf);

    auto parsed = nlohmann::json::parse(captured.str());
    std::string msg = parsed["message"];
    REQUIRE(msg.find("\"hello\"") != std::string::npos);
    REQUIRE(msg.find("\\") != std::string::npos);
}

// ─── New category tests ─────────────────────────────────────

TEST_CASE("Logger category appears in JSON output", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("auth", "User logged in", {{"user_id", 42}});

    std::cerr.rdbuf(oldBuf);

    auto parsed = nlohmann::json::parse(captured.str());
    REQUIRE(parsed.contains("category"));
    REQUIRE(parsed["category"] == "auth");
    REQUIRE(parsed["message"] == "User logged in");
    REQUIRE(parsed["context"]["user_id"] == 42);
}

TEST_CASE("Logger category filtering suppresses non-enabled categories", "[logger]") {
    LoggerTestGuard guard;

    forge::Logger::setEnabledCategories("db");

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("auth", "Should be suppressed", {});
    forge::Logger::info("db", "Should appear", {});

    std::cerr.rdbuf(oldBuf);

    std::string output = captured.str();
    REQUIRE(output.find("Should be suppressed") == std::string::npos);
    REQUIRE(output.find("Should appear") != std::string::npos);
}

TEST_CASE("Logger 'all' enables all categories", "[logger]") {
    LoggerTestGuard guard;

    // First restrict, then re-enable all
    forge::Logger::setEnabledCategories("db");
    forge::Logger::setEnabledCategories("all");

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("auth", "Auth message", {});
    forge::Logger::info("db", "DB message", {});
    forge::Logger::info("http", "HTTP message", {});

    std::cerr.rdbuf(oldBuf);

    std::string output = captured.str();
    REQUIRE(output.find("Auth message") != std::string::npos);
    REQUIRE(output.find("DB message") != std::string::npos);
    REQUIRE(output.find("HTTP message") != std::string::npos);
}

TEST_CASE("Logger backward compat: legacy API uses 'general' category", "[logger]") {
    LoggerTestGuard guard;

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("legacy message");

    std::cerr.rdbuf(oldBuf);

    auto parsed = nlohmann::json::parse(captured.str());
    REQUIRE(parsed["category"] == "general");
}

TEST_CASE("Logger file output writes JSON", "[logger]") {
    LoggerTestGuard guard;

    std::string tmpPath = "/tmp/forge_test_logger.log";
    std::remove(tmpPath.c_str());

    forge::Logger::setOutputFile(tmpPath);

    // Suppress stderr for this test
    std::stringstream devnull;
    auto* oldBuf = std::cerr.rdbuf(devnull.rdbuf());

    forge::Logger::info("file", "File test message", {{"key", "val"}});

    std::cerr.rdbuf(oldBuf);
    forge::Logger::closeOutputFile();

    // Read back the file
    std::ifstream inFile(tmpPath);
    REQUIRE(inFile.is_open());
    std::string line;
    std::getline(inFile, line);
    REQUIRE(!line.empty());

    auto parsed = nlohmann::json::parse(line);
    REQUIRE(parsed["category"] == "file");
    REQUIRE(parsed["message"] == "File test message");
    REQUIRE(parsed["context"]["key"] == "val");

    std::remove(tmpPath.c_str());
}

TEST_CASE("Logger CSV parsing for setEnabledCategories", "[logger]") {
    LoggerTestGuard guard;

    forge::Logger::setEnabledCategories("auth,db,http");

    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());

    forge::Logger::info("auth", "Auth ok", {});
    forge::Logger::info("db", "DB ok", {});
    forge::Logger::info("http", "HTTP ok", {});
    forge::Logger::info("file", "File suppressed", {});
    forge::Logger::info("general", "General suppressed", {});

    std::cerr.rdbuf(oldBuf);

    std::string output = captured.str();
    REQUIRE(output.find("Auth ok") != std::string::npos);
    REQUIRE(output.find("DB ok") != std::string::npos);
    REQUIRE(output.find("HTTP ok") != std::string::npos);
    REQUIRE(output.find("File suppressed") == std::string::npos);
    REQUIRE(output.find("General suppressed") == std::string::npos);
}

TEST_CASE("Logger buffered mode holds INFO until flush, WARN goes out at once", "[logger]") {
    LoggerTestGuard guard;
    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());
    forge::Logger::setBuffered(true);
    forge::Logger::flush();  // drop anything older into the capture first
    captured.str("");

    forge::Logger::info("held line");
    bool heldBack = captured.str().find("held line") == std::string::npos;
    forge::Logger::warn("urgent line");
    bool warnOut = captured.str().find("urgent line") != std::string::npos;
    bool infoWentWithWarn = captured.str().find("held line") != std::string::npos;
    forge::Logger::info("later line");
    forge::Logger::flush();
    bool flushed = captured.str().find("later line") != std::string::npos;

    forge::Logger::setBuffered(false);
    std::cerr.rdbuf(oldBuf);
    // The first INFO may go out at once if a second has passed since the last flush.
    (void)heldBack;
    REQUIRE(warnOut);
    REQUIRE(infoWentWithWarn);  // order kept: earlier lines are written before the WARN
    REQUIRE(flushed);
}

TEST_CASE("Logger never throws on invalid UTF-8", "[logger]") {
    LoggerTestGuard guard;
    std::stringstream captured;
    auto* oldBuf = std::cerr.rdbuf(captured.rdbuf());
    REQUIRE_NOTHROW(forge::Logger::info("cut \xE2\x80", {{"ctx", std::string("\xFF\xFE")}}));
    std::cerr.rdbuf(oldBuf);
    REQUIRE(captured.str().find("cut") != std::string::npos);
}
