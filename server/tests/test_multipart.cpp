#include <catch2/catch_test_macros.hpp>

#include "util/MultipartParser.h"

using forge::MultipartParser;
using forge::MultipartPart;

// ─── Boundary extraction ────────────────────────────────────

TEST_CASE("MultipartParser: extract boundary unquoted", "[multipart]") {
    std::string ct = "multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW";
    std::string boundary = MultipartParser::extractBoundary(ct);
    REQUIRE(boundary == "----WebKitFormBoundary7MA4YWxkTrZu0gW");
}

TEST_CASE("MultipartParser: extract boundary quoted", "[multipart]") {
    std::string ct = R"(multipart/form-data; boundary="simple-boundary")";
    std::string boundary = MultipartParser::extractBoundary(ct);
    REQUIRE(boundary == "simple-boundary");
}

TEST_CASE("MultipartParser: extract boundary with extra params", "[multipart]") {
    std::string ct = "multipart/form-data; charset=utf-8; boundary=myboundary; other=value";
    std::string boundary = MultipartParser::extractBoundary(ct);
    REQUIRE(boundary == "myboundary");
}

TEST_CASE("MultipartParser: extract boundary missing returns empty", "[multipart]") {
    std::string ct = "application/json";
    std::string boundary = MultipartParser::extractBoundary(ct);
    REQUIRE(boundary.empty());
}

TEST_CASE("MultipartParser: extract boundary case insensitive", "[multipart]") {
    std::string ct = "multipart/form-data; Boundary=TestBound";
    std::string boundary = MultipartParser::extractBoundary(ct);
    REQUIRE(boundary == "TestBound");
}

// ─── Single-part parsing ────────────────────────────────────

TEST_CASE("MultipartParser: single text field", "[multipart]") {
    std::string boundary = "boundary123";
    std::string body =
        "--boundary123\r\n"
        "Content-Disposition: form-data; name=\"field1\"\r\n"
        "\r\n"
        "value1\r\n"
        "--boundary123--\r\n";

    auto parts = MultipartParser::parse(body, boundary);
    REQUIRE(parts.size() == 1);
    REQUIRE(parts[0].name == "field1");
    REQUIRE(parts[0].filename.empty());
    REQUIRE(parts[0].data == "value1");
}

// ─── Multi-part parsing ─────────────────────────────────────

TEST_CASE("MultipartParser: multiple parts with file", "[multipart]") {
    std::string boundary = "----FormBoundary";
    std::string body =
        "------FormBoundary\r\n"
        "Content-Disposition: form-data; name=\"description\"\r\n"
        "\r\n"
        "My avatar\r\n"
        "------FormBoundary\r\n"
        "Content-Disposition: form-data; name=\"avatar\"; filename=\"photo.jpg\"\r\n"
        "Content-Type: image/jpeg\r\n"
        "\r\n"
        "\xFF\xD8\xFF\xE0JFIFDATA\r\n"
        "------FormBoundary--\r\n";

    auto parts = MultipartParser::parse(body, boundary);
    REQUIRE(parts.size() == 2);

    REQUIRE(parts[0].name == "description");
    REQUIRE(parts[0].filename.empty());
    REQUIRE(parts[0].data == "My avatar");

    REQUIRE(parts[1].name == "avatar");
    REQUIRE(parts[1].filename == "photo.jpg");
    REQUIRE(parts[1].contentType == "image/jpeg");
    REQUIRE(parts[1].data.size() > 0);
}

// ─── Binary data ────────────────────────────────────────────

TEST_CASE("MultipartParser: binary data preserved", "[multipart]") {
    std::string boundary = "binbound";
    // Create binary content with null bytes
    std::string binaryData;
    binaryData += '\x89';
    binaryData += '\x50';
    binaryData += '\x4E';
    binaryData += '\x47';
    binaryData += '\x00';  // null byte
    binaryData += '\x01';
    binaryData += '\x02';

    std::string body =
        "--binbound\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"test.png\"\r\n"
        "Content-Type: image/png\r\n"
        "\r\n" + binaryData + "\r\n"
        "--binbound--\r\n";

    auto parts = MultipartParser::parse(body, boundary);
    REQUIRE(parts.size() == 1);
    REQUIRE(parts[0].data.size() == binaryData.size());
    REQUIRE(parts[0].data == binaryData);
}

// ─── Malformed body ─────────────────────────────────────────

TEST_CASE("MultipartParser: empty boundary returns empty", "[multipart]") {
    auto parts = MultipartParser::parse("some body", "");
    REQUIRE(parts.empty());
}

TEST_CASE("MultipartParser: missing boundary in body returns empty", "[multipart]") {
    auto parts = MultipartParser::parse("no boundary here", "myboundary");
    REQUIRE(parts.empty());
}

TEST_CASE("MultipartParser: empty body returns empty", "[multipart]") {
    auto parts = MultipartParser::parse("", "myboundary");
    REQUIRE(parts.empty());
}

// ─── MultipartStream (fix-list item 30) ─────────────────────

#include "util/Crypto.h"
#include "util/MultipartStream.h"

#include <filesystem>
#include <fstream>
#include <sstream>

namespace {

std::string slurp(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    std::ostringstream ss;
    ss << in.rdbuf();
    return ss.str();
}

std::string streamDir() {
    auto dir = std::filesystem::temp_directory_path() / "forge-test-multipart-stream";
    std::filesystem::create_directories(dir);
    return dir.string();
}

// Feed `body` in pieces of `step` bytes.
bool feedAll(forge::MultipartStream& s, const std::string& body, size_t step) {
    for (size_t off = 0; off < body.size(); off += step) {
        if (!s.feed(body.data() + off, std::min(step, body.size() - off))) return false;
    }
    return s.finish();
}

} // namespace

TEST_CASE("MultipartStream: file to temp file, fields in memory, any split", "[multipart]") {
    std::string boundary = "----B0und";
    // Binary content with CRs, LFs, dashes and a near-miss of the delimiter.
    std::string content;
    for (int i = 0; i < 200000; ++i) content += static_cast<char>((i * 31 + 7) & 0xff);
    content += "\r\n------B0un";  // almost the delimiter
    content += std::string("\0\r\n--", 5);
    std::string body =
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n"
        "42\r\n"
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\r\n"
        "Content-Type: application/octet-stream\r\n\r\n" + content + "\r\n"
        "--" + boundary + "--\r\n";

    for (size_t step : {size_t(1), size_t(7), size_t(8192), body.size()}) {
        if (step == 1 && body.size() > 300000) {}  // fine: ~200 KB byte by byte
        forge::MultipartStream s(boundary, streamDir());
        REQUIRE(feedAll(s, body, step));
        auto up = s.take();
        REQUIRE(up);
        REQUIRE(up->hasFile());
        CHECK(up->filename == "a.bin");
        CHECK(up->fieldName == "file");
        CHECK(up->contentType == "application/octet-stream");
        CHECK(up->fields.at("folder_id") == "42");
        CHECK(up->size == static_cast<int64_t>(content.size()));
        CHECK(up->sha256Hex == forge::Crypto::sha256Hex(content));
        CHECK(up->head == content.substr(0, forge::MultipartStream::kHeadBytes));
        CHECK(slurp(up->tempPath()) == content);

        std::string path = up->tempPath();
        up.reset();  // the owner deletes the temp file
        CHECK_FALSE(std::filesystem::exists(path));
    }
}

TEST_CASE("MultipartStream: takeTempPath hands the file on", "[multipart]") {
    std::string body = "--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"x.txt\"\r\n\r\n"
                       "hello\r\n--b--";
    forge::MultipartStream s("b", streamDir());
    REQUIRE(feedAll(s, body, 3));
    auto up = s.take();
    std::string path = up->takeTempPath();
    up.reset();
    REQUIRE(std::filesystem::exists(path));
    CHECK(slurp(path) == "hello");
    std::filesystem::remove(path);
}

TEST_CASE("MultipartStream: malformed bodies fail and leave no temp file", "[multipart]") {
    auto countTemps = [] {
        int n = 0;
        for (auto& e : std::filesystem::directory_iterator(streamDir())) { (void)e; n++; }
        return n;
    };
    int before = countTemps();

    SECTION("no closing boundary") {
        forge::MultipartStream s("b", streamDir());
        std::string body = "--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"x\"\r\n\r\nabc";
        CHECK(s.feed(body.data(), body.size()));
        CHECK_FALSE(s.finish());
        CHECK(s.error() == "Malformed multipart body");
    }
    SECTION("no boundary at all") {
        forge::MultipartStream s("b", streamDir());
        std::string body = "just some bytes";
        CHECK_FALSE(feedAll(s, body, 4));
    }
    SECTION("text field too large") {
        forge::MultipartStream s("b", streamDir());
        std::string body = "--b\r\nContent-Disposition: form-data; name=\"note\"\r\n\r\n" +
                           std::string(forge::MultipartStream::kMaxFieldBytes + 1, 'x') + "\r\n--b--";
        CHECK_FALSE(feedAll(s, body, 4096));
        CHECK(s.error() == "Multipart field too large");
    }
    SECTION("part headers too large") {
        forge::MultipartStream s("b", streamDir());
        std::string body = "--b\r\nX-Pad: " + std::string(forge::MultipartStream::kMaxPartHeaders + 10, 'h');
        CHECK_FALSE(s.feed(body.data(), body.size()));
    }
    CHECK(countTemps() == before);
}

TEST_CASE("MultipartStream: only the first file part is kept; epilogue ignored", "[multipart]") {
    std::string body =
        "preamble text\r\n"
        "--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"one.txt\"\r\n\r\nONE\r\n"
        "--b\r\nContent-Disposition: form-data; name=\"other\"; filename=\"two.txt\"\r\n\r\nTWO\r\n"
        "--b--\r\nepilogue";
    forge::MultipartStream s("b", streamDir());
    REQUIRE(feedAll(s, body, 5));
    auto up = s.take();
    CHECK(up->filename == "one.txt");
    CHECK(slurp(up->tempPath()) == "ONE");
}

TEST_CASE("MultipartStream: no file part gives an upload without a file", "[multipart]") {
    std::string body = "--b\r\nContent-Disposition: form-data; name=\"file\"\r\n\r\nnot a file\r\n--b--\r\n";
    forge::MultipartStream s("b", streamDir());
    REQUIRE(feedAll(s, body, 2));
    auto up = s.take();
    CHECK_FALSE(up->hasFile());
    CHECK(up->fields.at("file") == "not a file");
}
