#include <catch2/catch_test_macros.hpp>

#include <string>

#include "api/FileController.h"
#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/HttpResponse.h"
#include "core/Middleware.h"
#include "db/Database.h"
#include "services/FileService.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "util/StringUtil.h"

// ─── Ensure Crypto is initialized ───────────────────────────

static const bool cryptoInitialized = [] {
    forge::Crypto::init();
    return true;
}();

// ─── sanitizeFilename Tests ─────────────────────────────────

TEST_CASE("FileService: sanitizeFilename neutralises path traversal", "[file_service][names]") {
    (void)cryptoInitialized;
    // No separator survives, so no name can climb out of its directory.
    for (const char* in : {"../../etc/passwd", "..\\..\\windows\\system32", "../x", "a/b\\c"}) {
        INFO(in);
        auto out = forge::FileService::sanitizeFilename(in);
        CHECK(out.find('/') == std::string::npos);
        CHECK(out.find('\\') == std::string::npos);
        CHECK(out != "..");
        CHECK(out != ".");
    }
    CHECK(forge::FileService::sanitizeFilename("../../etc/passwd") == "etcpasswd");
    CHECK(forge::FileService::sanitizeFilename("../x") == "x");
    CHECK(forge::FileService::sanitizeFilename("a/./b/..") == "ab");
    CHECK(forge::FileService::sanitizeFilename("..") == "unnamed");
    CHECK(forge::FileService::sanitizeFilename(".") == "unnamed");
    CHECK(forge::FileService::sanitizeFilename(" .. ") == "unnamed");
}

TEST_CASE("FileService: sanitizeFilename strips null bytes and control characters",
          "[file_service][names]") {
    (void)cryptoInitialized;
    auto result = forge::FileService::sanitizeFilename(std::string("test\0evil.txt", 13));
    CHECK(result == "testevil.txt");
    CHECK(forge::FileService::sanitizeFilename("a\tb\r\nc\x7f.txt") == "abc.txt");
    // C1 control U+0085 and the right-to-left override U+202E (hides a real extension).
    CHECK(forge::FileService::sanitizeFilename("x\xC2\x85y.txt") == "xy.txt");
    CHECK(forge::FileService::sanitizeFilename("photo\xE2\x80\xAEgpj.exe") == "photogpj.exe");
}

TEST_CASE("FileService: sanitizeFilename keeps UTF-8 names (E10)", "[file_service][names]") {
    (void)cryptoInitialized;
    using forge::FileService;
    CHECK(FileService::sanitizeFilename("caf\xC3\xA9.txt") == "caf\xC3\xA9.txt");
    CHECK(FileService::sanitizeFilename("caf\xC3\xA9 cr\xC3\xA8me.jpg") == "caf\xC3\xA9 cr\xC3\xA8me.jpg");
    CHECK(FileService::sanitizeFilename("\xF0\x9F\x98\x80 emoji.txt") == "\xF0\x9F\x98\x80 emoji.txt");
    // Japanese, only non-Latin letters before the extension.
    const std::string jp = "\xE5\x86\x99\xE7\x9C\x9F.png";
    CHECK(FileService::sanitizeFilename(jp) == jp);
    CHECK(FileService::sanitizeFilename("a..b.txt") == "a..b.txt");
    CHECK(FileService::sanitizeFilename(".hidden") == ".hidden");
    CHECK(FileService::sanitizeFilename("file<>|:name.txt") == "file<>|:name.txt");
}

TEST_CASE("FileService: isValidUtf8 refuses broken, overlong and surrogate sequences (E10)",
          "[file_service][names]") {
    (void)cryptoInitialized;
    using forge::StringUtil;
    CHECK(StringUtil::isValidUtf8("caf\xC3\xA9"));
    CHECK(StringUtil::isValidUtf8("\xF0\x9F\x98\x80"));
    CHECK(StringUtil::isValidUtf8(""));
    CHECK_FALSE(StringUtil::isValidUtf8("caf\xE9"));            // Latin-1 byte
    CHECK_FALSE(StringUtil::isValidUtf8("\xC3"));               // cut short
    CHECK_FALSE(StringUtil::isValidUtf8("\xC0\xAF"));           // overlong '/'
    CHECK_FALSE(StringUtil::isValidUtf8("\xE0\x80\xAF"));       // overlong '/'
    CHECK_FALSE(StringUtil::isValidUtf8("\xED\xA0\x80"));       // surrogate
    CHECK_FALSE(StringUtil::isValidUtf8("\xF4\x90\x80\x80"));   // past U+10FFFF
}

TEST_CASE("FileService: sanitizeFilename truncates long names", "[file_service][names]") {
    (void)cryptoInitialized;
    std::string longName(300, 'a');
    longName += ".txt";
    auto result = forge::FileService::sanitizeFilename(longName);
    CHECK(result.size() <= 200);
    // Should preserve extension
    CHECK(result.find(".txt") != std::string::npos);
}

TEST_CASE("FileService: sanitizeFilename cuts a long UTF-8 name on a character boundary (E10)",
          "[file_service][names]") {
    (void)cryptoInitialized;
    std::string name;
    for (int i = 0; i < 100; ++i) name += "\xC3\xA9";  // 200 bytes of e-acute
    name += "x\xF0\x9F\x98\x80.txt";                 // pushes it past 200
    auto result = forge::FileService::sanitizeFilename(name);
    CHECK(result.size() <= 200);
    CHECK(forge::StringUtil::isValidUtf8(result));
    CHECK(result.size() >= 4);
    CHECK(result.substr(result.size() - 4) == ".txt");
    // No extension: plain cut, still whole characters.
    std::string noExt;
    for (int i = 0; i < 101; ++i) noExt += "\xE5\x86\x99";  // 303 bytes
    auto cut = forge::FileService::sanitizeFilename(noExt);
    CHECK(cut.size() <= 200);
    CHECK(cut.size() % 3 == 0);
    CHECK(forge::StringUtil::isValidUtf8(cut));
}

TEST_CASE("FileService: sanitizeFilename handles empty string", "[file_service][names]") {
    (void)cryptoInitialized;
    CHECK(forge::FileService::sanitizeFilename("") == "unnamed");
    CHECK(forge::FileService::sanitizeFilename("   ") == "unnamed");
    CHECK(forge::FileService::sanitizeFilename("///") == "unnamed");
}

TEST_CASE("FileService: sanitizeFilename preserves valid filenames", "[file_service][names]") {
    (void)cryptoInitialized;
    CHECK(forge::FileService::sanitizeFilename("document.pdf") == "document.pdf");
    CHECK(forge::FileService::sanitizeFilename("my-file_v2.txt") == "my-file_v2.txt");
    CHECK(forge::FileService::sanitizeFilename("photo 2024.jpg") == "photo 2024.jpg");
}

// ─── Content-Disposition (E10) ──────────────────────────────

TEST_CASE("HttpResponse: Content-Disposition carries an ASCII fallback and RFC 5987 name (E10)",
          "[file_service][names]") {
    using forge::HttpResponse;
    CHECK(HttpResponse::contentDisposition("attachment", "report.pdf") ==
          "attachment; filename=\"report.pdf\"");
    // Non-ASCII: fallback has only safe ASCII, filename* has the exact UTF-8 bytes.
    CHECK(HttpResponse::contentDisposition("attachment", "caf\xC3\xA9 cr\xC3\xA8me.jpg") ==
          "attachment; filename=\"caf_ cr_me.jpg\"; filename*=UTF-8''caf%C3%A9%20cr%C3%A8me.jpg");
    CHECK(HttpResponse::contentDisposition("inline", "\xF0\x9F\x98\x80.txt") ==
          "inline; filename=\"_.txt\"; filename*=UTF-8''%F0%9F%98%80.txt");
    // Quotes, backslashes and control bytes never reach the quoted form.
    const auto q = HttpResponse::contentDisposition("attachment", "a\"b\\c\r\nd.txt");
    CHECK(q.find("\r") == std::string::npos);
    CHECK(q.find("\n") == std::string::npos);
    CHECK(q.rfind("attachment; filename=\"a_b_c__d.txt\"", 0) == 0);
    CHECK(q.find("filename*=UTF-8''a%22b%5Cc%0D%0Ad.txt") != std::string::npos);
}

// ─── SHA-256 Test Vector ────────────────────────────────────

TEST_CASE("Crypto: sha256Hex known test vector", "[file_service]") {
    (void)cryptoInitialized;
    // SHA-256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
    auto hash = forge::Crypto::sha256Hex("hello");
    CHECK(hash == "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
}

TEST_CASE("Crypto: sha256Hex empty string", "[file_service]") {
    (void)cryptoInitialized;
    // SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    auto hash = forge::Crypto::sha256Hex("");
    CHECK(hash == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
}

// ─── Download error mapping ─────────────────────────────────

TEST_CASE("FileController: download answers a database failure with 500, not 404",
          "[file_service]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Config cfg;               // no db_connection: every query throws
    cfg.set("db_acquire_timeout_ms", "1");
    forge::Database db(cfg);
    forge::FileService fs(db, "/tmp/forge_test_download_nodb");
    forge::FileController controller(fs);

    forge::HttpParser parser;
    std::string req = "GET /api/v1/files/1/download HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    forge::Connection conn(-1);      // dummy fd: respond() only buffers
    forge::RequestContext ctx{parser.request(), conn};
    ctx.pathParams["id"] = "1";
    ctx.userId = 1;

    controller.download(ctx);
    CHECK(ctx.responseStatus == 500);
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}

// ─── Folder error mapping ───────────────────────────────────

TEST_CASE("FileService: createFolder/shareFolder map a database failure to Internal",
          "[file_service]") {
    forge::Logger::setLevel(forge::Logger::Level::ERROR);
    forge::Config cfg;               // no db_connection: every query throws
    cfg.set("db_acquire_timeout_ms", "1");
    forge::Database db(cfg);
    forge::FileService fs(db, "/tmp/forge_test_folder_nodb");

    SECTION("createFolder") {
        auto r = fs.createFolder(1, "Docs", 0);
        REQUIRE_FALSE(r);
        CHECK(r.error().code == forge::ErrorCode::Internal);
    }
    SECTION("createFolder in a parent folder") {
        auto r = fs.createFolder(1, "Docs", 7);
        REQUIRE_FALSE(r);
        CHECK(r.error().code == forge::ErrorCode::Internal);
    }
    SECTION("shareFolder") {
        auto r = fs.shareFolder(1, 7, 2, "view");
        REQUIRE_FALSE(r);
        CHECK(r.error().code == forge::ErrorCode::Internal);
    }
    SECTION("over HTTP: 500 for the DB failure, 400 for a bad name") {
        forge::FileController controller(fs);
        auto post = [&](const std::string& body) {
            forge::HttpParser parser;
            std::string req = "POST /api/v1/folders HTTP/1.1\r\nHost: localhost\r\n"
                              "Content-Type: application/json\r\n"
                              "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n" + body;
            parser.feed({req.data(), req.size()});
            forge::Connection conn(-1);      // dummy fd: respond() only buffers
            forge::RequestContext ctx{parser.request(), conn};
            ctx.userId = 1;
            ctx.parsedBody = forge::Json::parse(body);
            controller.createFolder(ctx);
            return ctx.responseStatus;
        };
        CHECK(post(R"({"name":"Docs"})") == 500);
        CHECK(post(R"({"name":""})") == 400);
    }
    forge::Logger::setLevel(forge::Logger::Level::DEBUG);
}
