#include <catch2/catch_test_macros.hpp>

#include <filesystem>

#include "util/FileUtil.h"

TEST_CASE("FileUtil MIME common types", "[fileutil]") {
    REQUIRE(forge::FileUtil::getMimeType("/index.html") == "text/html; charset=utf-8");
    REQUIRE(forge::FileUtil::getMimeType("/style.css") == "text/css; charset=utf-8");
    REQUIRE(forge::FileUtil::getMimeType("/app.js") == "application/javascript; charset=utf-8");
    REQUIRE(forge::FileUtil::getMimeType("/data.json") == "application/json; charset=utf-8");
    REQUIRE(forge::FileUtil::getMimeType("/logo.png") == "image/png");
    REQUIRE(forge::FileUtil::getMimeType("/photo.jpg") == "image/jpeg");
    REQUIRE(forge::FileUtil::getMimeType("/video.mp4") == "video/mp4");
    REQUIRE(forge::FileUtil::getMimeType("/font.woff2") == "font/woff2");
}

TEST_CASE("FileUtil MIME case insensitive", "[fileutil]") {
    REQUIRE(forge::FileUtil::getMimeType("/photo.JPG") == "image/jpeg");
    REQUIRE(forge::FileUtil::getMimeType("/page.HTML") == "text/html; charset=utf-8");
}

TEST_CASE("FileUtil MIME unknown extension", "[fileutil]") {
    REQUIRE(forge::FileUtil::getMimeType("/data.xyz") == "application/octet-stream");
    REQUIRE(forge::FileUtil::getMimeType("/noextension") == "application/octet-stream");
}

TEST_CASE("FileUtil sanitize valid path", "[fileutil]") {
    std::filesystem::create_directories("/tmp/forge_sanitize_test");
    std::string result = forge::FileUtil::sanitizePath("/index.html", "/tmp/forge_sanitize_test");
    REQUIRE(result == "/tmp/forge_sanitize_test/index.html");
    std::filesystem::remove_all("/tmp/forge_sanitize_test");
}

TEST_CASE("FileUtil sanitize rejects traversal", "[fileutil]") {
    REQUIRE(forge::FileUtil::sanitizePath("/../../../etc/passwd", "/tmp/forge_root") == "");
    REQUIRE(forge::FileUtil::sanitizePath("/foo/../../../etc/passwd", "/tmp/forge_root") == "");
}

TEST_CASE("FileUtil writeChunked creates parent dirs", "[fileutil]") {
    std::string path = "/tmp/forge_chunked_test/sub/file.bin";
    std::filesystem::remove_all("/tmp/forge_chunked_test");
    unsigned char data[] = {0x01, 0x02, 0x03};
    REQUIRE(forge::FileUtil::writeChunked(path, data, sizeof(data)));
    REQUIRE(std::filesystem::exists(path));
    REQUIRE(std::filesystem::file_size(path) == 3);
    std::filesystem::remove_all("/tmp/forge_chunked_test");
}

TEST_CASE("Audit S-1: only media and raster images are inline-safe", "[fileutil][security]") {
    CHECK(forge::FileUtil::isInlineSafeMime("audio/mpeg"));
    CHECK(forge::FileUtil::isInlineSafeMime("video/mp4"));
    CHECK(forge::FileUtil::isInlineSafeMime("image/png"));
    CHECK(forge::FileUtil::isInlineSafeMime("image/jpeg"));
    CHECK(forge::FileUtil::isInlineSafeMime("application/pdf"));
    CHECK_FALSE(forge::FileUtil::isInlineSafeMime("text/html"));
    CHECK_FALSE(forge::FileUtil::isInlineSafeMime("text/html; charset=utf-8"));
    CHECK_FALSE(forge::FileUtil::isInlineSafeMime("image/svg+xml"));
    CHECK_FALSE(forge::FileUtil::isInlineSafeMime("application/xhtml+xml"));
    CHECK_FALSE(forge::FileUtil::isInlineSafeMime("text/xml"));
    CHECK_FALSE(forge::FileUtil::isInlineSafeMime(""));
}

TEST_CASE("Audit S-8: MIME tokens with parameters or control bytes are refused",
          "[fileutil][security]") {
    CHECK(forge::FileUtil::isValidMimeToken("audio/mpeg"));
    CHECK(forge::FileUtil::isValidMimeToken("application/vnd.android.package-archive"));
    CHECK(forge::FileUtil::isValidMimeToken("image/svg+xml"));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken(""));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken("text/html; charset=utf-8"));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken("text/plain\r\nSet-Cookie: x=1"));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken("audio"));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken("/mpeg"));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken("a/b/c"));
    CHECK_FALSE(forge::FileUtil::isValidMimeToken(std::string(200, 'a') + "/b"));
}
