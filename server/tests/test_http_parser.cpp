#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include "util/MultipartStream.h"

#include "core/HttpParser.h"

TEST_CASE("HttpParser simple GET parse", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /api/health HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().method == "GET");
    REQUIRE(parser.request().path == "/api/health");
    REQUIRE(parser.request().httpVersion == "HTTP/1.1");
    REQUIRE(parser.request().getHeader("Host") == "localhost");
    REQUIRE(parser.request().getHeader("host") == "localhost");
}

TEST_CASE("HttpParser query string parsing", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /search?q=hello&page=2 HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().path == "/search");
    REQUIRE(parser.request().queryString == "q=hello&page=2");
    REQUIRE(parser.request().queryParams.at("q") == "hello");
    REQUIRE(parser.request().queryParams.at("page") == "2");
}

TEST_CASE("HttpParser multiple headers case-insensitive", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET / HTTP/1.1\r\n"
                      "Host: example.com\r\n"
                      "Accept: text/html\r\n"
                      "X-Custom: value1\r\n"
                      "Content-Type: application/json\r\n"
                      "\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().getHeader("HOST") == "example.com");
    REQUIRE(parser.request().getHeader("accept") == "text/html");
    REQUIRE(parser.request().getHeader("x-custom") == "value1");
    REQUIRE(parser.request().getHeader("Content-Type") == "application/json");
    REQUIRE(parser.request().hasHeader("host"));
    REQUIRE_FALSE(parser.request().hasHeader("nonexistent"));
}

TEST_CASE("HttpParser URL decode path", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /hello%20world/foo%2Fbar HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().path == "/hello world/foo/bar");
    REQUIRE(parser.request().rawUri == "/hello%20world/foo%2Fbar");
}

TEST_CASE("HttpParser URL decode query plus as space", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /search?q=hello+world&sym=%2B HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().queryParams.at("q") == "hello world");
    REQUIRE(parser.request().queryParams.at("sym") == "+");
}

TEST_CASE("HttpParser content-length body", "[http_parser]") {
    forge::HttpParser parser;
    std::string body = R"({"key":"value"})";
    std::string req = "POST /api/data HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "\r\n" + body;
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().method == "POST");
    REQUIRE(parser.request().body == body);
    REQUIRE(parser.request().contentLength() == static_cast<int64_t>(body.size()));
}

TEST_CASE("HttpParser partial feeds across chunks", "[http_parser]") {
    forge::HttpParser parser;
    std::string full = "GET /path HTTP/1.1\r\nHost: localhost\r\nContent-Length: 5\r\n\r\nhello";

    std::string chunk1 = full.substr(0, 15);
    std::string chunk2 = full.substr(15, 30);
    std::string chunk3 = full.substr(45);

    parser.feed({chunk1.data(), chunk1.size()});
    REQUIRE_FALSE(parser.isComplete());
    REQUIRE_FALSE(parser.isError());

    parser.feed({chunk2.data(), chunk2.size()});
    REQUIRE_FALSE(parser.isComplete());
    REQUIRE_FALSE(parser.isError());

    parser.feed({chunk3.data(), chunk3.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().method == "GET");
    REQUIRE(parser.request().path == "/path");
    REQUIRE(parser.request().body == "hello");
}

// Regression for the "netcat: Invalid JSON body" report (docs/manual_testing):
// when the request body arrives in a separate recv() AFTER the headers are
// fully parsed, the parser must hold state and assemble the complete body.
// Proven here by completing the headers in one feed, then delivering the JSON
// body across two later feeds.
TEST_CASE("HttpParser assembles a body that arrives after the headers", "[http_parser]") {
    forge::HttpParser parser;
    std::string body = R"({"username":"alice","note":"split across recv"})";
    std::string headers = "POST /api/v1/auth/login HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "\r\n";

    // Feed #1: headers only (mirrors recv() returning just the header bytes).
    parser.feed({headers.data(), headers.size()});
    REQUIRE_FALSE(parser.isComplete());
    REQUIRE_FALSE(parser.isError());

    // Feed #2 + #3: body delivered in two later recv() calls.
    std::string part1 = body.substr(0, 10);
    std::string part2 = body.substr(10);
    parser.feed({part1.data(), part1.size()});
    REQUIRE_FALSE(parser.isComplete());
    REQUIRE_FALSE(parser.isError());

    parser.feed({part2.data(), part2.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().body == body);
}

TEST_CASE("HttpParser byte-at-a-time feed", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET / HTTP/1.1\r\nHost: x\r\n\r\n";
    for (size_t i = 0; i < req.size(); ++i) {
        parser.feed({&req[i], 1});
        if (parser.isError()) break;
    }
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().method == "GET");
    REQUIRE(parser.request().path == "/");
}

TEST_CASE("HttpParser malformed request line error", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /path\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE((parser.errorMessage().find("version") != std::string::npos ||
             parser.errorMessage().find("Malformed") != std::string::npos));
}

TEST_CASE("HttpParser oversized request line error", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /" + std::string(9000, 'a') + " HTTP/1.1\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("too long") != std::string::npos);
}

TEST_CASE("HttpParser too many headers error", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET / HTTP/1.1\r\n";
    for (int i = 0; i < 101; ++i) {
        req += "X-Header-" + std::to_string(i) + ": value\r\n";
    }
    req += "\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("Too many") != std::string::npos);
}

TEST_CASE("HttpParser null bytes in path error", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /path%00evil HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("Null byte") != std::string::npos);
}

TEST_CASE("HttpParser path traversal error", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "GET /static/%2e%2e/etc/passwd HTTP/1.1\r\nHost: localhost\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isError());
    REQUIRE(parser.errorMessage().find("traversal") != std::string::npos);
}

TEST_CASE("HttpParser empty body with CL zero", "[http_parser]") {
    forge::HttpParser parser;
    std::string req = "POST /api HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n";
    parser.feed({req.data(), req.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().body.empty());
    REQUIRE(parser.request().contentLength() == 0);
}

TEST_CASE("HttpParser keep-alive detection", "[http_parser]") {
    SECTION("HTTP/1.1 default: keep-alive") {
        forge::HttpParser p;
        std::string req = "GET / HTTP/1.1\r\nHost: x\r\n\r\n";
        p.feed({req.data(), req.size()});
        REQUIRE(p.isComplete());
        REQUIRE(p.request().isKeepAlive() == true);
    }
    SECTION("HTTP/1.1 + Connection: close") {
        forge::HttpParser p;
        std::string req = "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n";
        p.feed({req.data(), req.size()});
        REQUIRE(p.isComplete());
        REQUIRE(p.request().isKeepAlive() == false);
    }
    SECTION("HTTP/1.0 default: not keep-alive") {
        forge::HttpParser p;
        std::string req = "GET / HTTP/1.0\r\nHost: x\r\n\r\n";
        p.feed({req.data(), req.size()});
        REQUIRE(p.isComplete());
        REQUIRE(p.request().isKeepAlive() == false);
    }
    SECTION("HTTP/1.0 + Connection: keep-alive") {
        forge::HttpParser p;
        std::string req = "GET / HTTP/1.0\r\nHost: x\r\nConnection: keep-alive\r\n\r\n";
        p.feed({req.data(), req.size()});
        REQUIRE(p.isComplete());
        REQUIRE(p.request().isKeepAlive() == true);
    }
}

TEST_CASE("HttpParser reset and reuse", "[http_parser]") {
    forge::HttpParser parser;

    std::string req1 = "GET /first HTTP/1.1\r\nHost: a\r\n\r\n";
    parser.feed({req1.data(), req1.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().path == "/first");

    parser.reset();
    REQUIRE(parser.state() == forge::HttpParser::State::RequestLine);
    REQUIRE_FALSE(parser.isComplete());

    std::string req2 = "POST /second HTTP/1.1\r\nHost: b\r\nContent-Length: 3\r\n\r\nabc";
    parser.feed({req2.data(), req2.size()});
    REQUIRE(parser.isComplete());
    REQUIRE(parser.request().method == "POST");
    REQUIRE(parser.request().path == "/second");
    REQUIRE(parser.request().body == "abc");
    REQUIRE(parser.request().getHeader("host") == "b");
}

TEST_CASE("HttpParser body cap: 8 MiB in general, 50 MB for single-shot upload", "[http_parser]") {
    using forge::HttpParser;
    REQUIRE(HttpParser::bodyCapFor("POST", "/api/v1/files/upload") == HttpParser::MAX_UPLOAD_BODY_SIZE);
    REQUIRE(HttpParser::bodyCapFor("POST", "/api/v1/notes") == HttpParser::MAX_BODY_SIZE);
    REQUIRE(HttpParser::bodyCapFor("PUT", "/api/v1/files/upload") == HttpParser::MAX_BODY_SIZE);
    // A 5 MB chunk plus room still fits the general cap.
    REQUIRE(HttpParser::MAX_BODY_SIZE > 5u * 1024u * 1024u + 64u * 1024u);

    auto tooBig = [](const std::string& path) {
        HttpParser p;
        std::string req = "POST " + path + " HTTP/1.1\r\nHost: x\r\nContent-Length: " +
                          std::to_string(HttpParser::MAX_BODY_SIZE + 1) + "\r\n\r\n";
        p.feed({req.data(), req.size()});
        return p.isError();
    };
    REQUIRE(tooBig("/api/v1/notes"));
    // The upload route streams only a multipart body; anything else keeps the small cap.
    REQUIRE(tooBig("/api/v1/files/upload"));

    auto uploadFits = [](int64_t len) {
        HttpParser p;
        std::string req = "POST /api/v1/files/upload HTTP/1.1\r\nHost: x\r\n"
                          "Content-Type: multipart/form-data; boundary=zz\r\nContent-Length: " +
                          std::to_string(len) + "\r\n\r\n";
        p.feed({req.data(), req.size()});
        return !p.isError();
    };
    REQUIRE(uploadFits(static_cast<int64_t>(HttpParser::MAX_UPLOAD_BODY_SIZE)));
    REQUIRE_FALSE(uploadFits(static_cast<int64_t>(HttpParser::MAX_UPLOAD_BODY_SIZE) + 1));
}

TEST_CASE("HttpParser streams a single-shot upload instead of holding the body", "[http_parser]") {
    using forge::HttpParser;
    std::string content(300000, 'q');
    std::string body = "--zz\r\nContent-Disposition: form-data; name=\"file\"; filename=\"q.txt\"\r\n\r\n" +
                       content + "\r\n--zz--\r\n";
    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\nHost: x\r\n"
                      "Content-Type: multipart/form-data; boundary=zz\r\nContent-Length: " +
                      std::to_string(body.size()) + "\r\n\r\n" + body +
                      "GET /next HTTP/1.1\r\n\r\n";

    HttpParser p;
    size_t used = 0;
    for (size_t off = 0; off < req.size() && !p.isComplete(); off += 8192) {
        used += p.feed({req.data() + off, std::min<size_t>(8192, req.size() - off)});
    }
    REQUIRE(p.isComplete());
    // Stops at the end of the body: the pipelined request after it is not eaten.
    CHECK(req.substr(used) == "GET /next HTTP/1.1\r\n\r\n");
    CHECK(p.request().body.empty());
    REQUIRE(p.request().upload);
    CHECK(p.request().upload->size == static_cast<int64_t>(content.size()));
    std::string path = p.request().upload->tempPath();
    CHECK(std::filesystem::exists(path));
    p.reset();  // the next request: the unused temp file goes
    CHECK_FALSE(std::filesystem::exists(path));
}

TEST_CASE("HttpParser: a malformed upload body is a parse error", "[http_parser]") {
    using forge::HttpParser;
    std::string body = "no boundary here";
    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\nHost: x\r\n"
                      "Content-Type: multipart/form-data; boundary=zz\r\nContent-Length: " +
                      std::to_string(body.size()) + "\r\n\r\n" + body;
    HttpParser p;
    p.feed({req.data(), req.size()});
    CHECK(p.isError());
    CHECK(p.errorMessage() == "Malformed multipart body");
}
