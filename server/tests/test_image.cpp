#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/Server.h"
#include "db/Database.h"
#include "services/FileService.h"
#include "services/ImageService.h"
#include "util/BackgroundWorker.h"
#include "util/ImageHelper.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "test_helpers.h"

using namespace forge::test;

static const bool cryptoInitialized = [] {
    forge::Crypto::init();
    return true;
}();

static const int IMAGE_TEST_PORT = 18946;
static const std::string IMAGE_STORAGE_PATH = "/tmp/forge_test_image_storage";

// ─── Socket helpers ──────────────────────────────────────────

static std::string send_image_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(IMAGE_TEST_PORT));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return "";
    }

    size_t totalSent = 0;
    while (totalSent < request.size()) {
        ssize_t sent = ::send(sock, request.data() + totalSent, request.size() - totalSent, 0);
        if (sent < 0) { close(sock); return ""; }
        totalSent += static_cast<size_t>(sent);
    }

    std::string response;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;

        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        if (poll(&pfd, 1, static_cast<int>(remaining)) <= 0) break;

        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        response.append(buf, static_cast<size_t>(n));

        auto headerEnd = response.find("\r\n\r\n");
        if (headerEnd != std::string::npos) {
            size_t bodyStart = headerEnd + 4;
            std::string headers = response.substr(0, headerEnd);
            std::string clPrefix = "Content-Length: ";
            auto clPos = headers.find(clPrefix);
            if (clPos == std::string::npos) { clPrefix = "content-length: "; clPos = headers.find(clPrefix); }
            if (clPos != std::string::npos) {
                size_t s = clPos + clPrefix.size();
                size_t e = headers.find("\r\n", s);
                if (e == std::string::npos) e = headers.size();
                size_t contentLength = std::stoul(headers.substr(s, e - s));
                if (response.size() >= bodyStart + contentLength) break;
            }
        }
    }
    close(sock);
    return response;
}

static bool wait_for_image_server(int port, int maxWaitMs = 5000) {
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(maxWaitMs);
    while (std::chrono::steady_clock::now() < deadline) {
        int sock = socket(AF_INET, SOCK_STREAM, 0);
        if (sock < 0) return false;
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_port = htons(static_cast<uint16_t>(port));
        inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
        if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0) {
            close(sock);
            return true;
        }
        close(sock);
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return false;
}

static int get_status(const std::string& response) {
    auto s1 = response.find(' ');
    if (s1 == std::string::npos) return -1;
    auto s2 = response.find(' ', s1 + 1);
    if (s2 == std::string::npos) return -1;
    try { return std::stoi(response.substr(s1 + 1, s2 - s1 - 1)); } catch (...) { return -1; }
}

static std::string get_body(const std::string& response) {
    auto pos = response.find("\r\n\r\n");
    return pos == std::string::npos ? "" : response.substr(pos + 4);
}

static std::string get_header(const std::string& response, const std::string& name) {
    std::string search = name + ": ";
    auto pos = response.find(search);
    if (pos == std::string::npos) {
        std::string lower = name;
        for (auto& c : lower) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        search = lower + ": ";
        pos = response.find(search);
        if (pos == std::string::npos) return "";
    }
    size_t valStart = pos + search.size();
    size_t valEnd = response.find("\r\n", valStart);
    if (valEnd == std::string::npos) return "";
    return response.substr(valStart, valEnd - valStart);
}

static std::string buildMultipart(const std::string& boundary, const std::string& filename,
                                  const std::string& contentType, const std::string& data) {
    std::string body;
    body += "--" + boundary + "\r\n";
    body += "Content-Disposition: form-data; name=\"file\"; filename=\"" + filename + "\"\r\n";
    body += "Content-Type: " + contentType + "\r\n\r\n";
    body += data;
    body += "\r\n--" + boundary + "--\r\n";
    return body;
}

// A minimal valid 1×1 JPEG that stb_image can decode (shared fixture style).
static const uint8_t TINY_JPEG[] = {
    0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43,
    0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0x07, 0x07, 0x07, 0x09,
    0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B, 0x0C, 0x19, 0x12,
    0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20,
    0x24, 0x2E, 0x27, 0x20, 0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29,
    0x2C, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1F, 0x27, 0x39, 0x3D, 0x38, 0x32,
    0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x01,
    0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00, 0x1F, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08,
    0x09, 0x0A, 0x0B, 0xFF, 0xC4, 0x00, 0xB5, 0x10, 0x00, 0x02, 0x01, 0x03,
    0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00, 0x00, 0x01, 0x7D,
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06,
    0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xA1, 0x08,
    0x23, 0x42, 0xB1, 0xC1, 0x15, 0x52, 0xD1, 0xF0, 0x24, 0x33, 0x62, 0x72,
    0x82, 0x09, 0x0A, 0x16, 0x17, 0x18, 0x19, 0x1A, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2A, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3A, 0x43, 0x44, 0x45,
    0x46, 0x47, 0x48, 0x49, 0x4A, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
    0x5A, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6A, 0x73, 0x74, 0x75,
    0x76, 0x77, 0x78, 0x79, 0x7A, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8A, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9A, 0xA2, 0xA3,
    0xA4, 0xA5, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xB2, 0xB3, 0xB4, 0xB5, 0xB6,
    0xB7, 0xB8, 0xB9, 0xBA, 0xC2, 0xC3, 0xC4, 0xC5, 0xC6, 0xC7, 0xC8, 0xC9,
    0xCA, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8, 0xD9, 0xDA, 0xE1, 0xE2,
    0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xE9, 0xEA, 0xF1, 0xF2, 0xF3, 0xF4,
    0xF5, 0xF6, 0xF7, 0xF8, 0xF9, 0xFA, 0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01,
    0x00, 0x00, 0x3F, 0x00, 0x7B, 0x94, 0x11, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xD9
};

// ─── Server fixture (two users for the permission case) ──────

struct ImageIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string tokenA;
    std::string tokenB;

    static void cleanupDb(forge::Database& db) {
        db.executeRaw(
            "DELETE FROM image_metadata WHERE file_id IN ("
            "SELECT id FROM files WHERE owner_id IN ("
            "SELECT id FROM users WHERE username LIKE '_imgtest%'))");
        db.executeRaw(
            "DELETE FROM media_metadata WHERE file_id IN ("
            "SELECT id FROM files WHERE owner_id IN ("
            "SELECT id FROM users WHERE username LIKE '_imgtest%'))");
        db.executeRaw(
            "DELETE FROM activity_log WHERE user_id IN ("
            "SELECT id FROM users WHERE username LIKE '_imgtest%')");
        db.executeRaw(
            "DELETE FROM files WHERE owner_id IN ("
            "SELECT id FROM users WHERE username LIKE '_imgtest%')");
        db.executeRaw(
            "DELETE FROM sessions WHERE user_id IN ("
            "SELECT id FROM users WHERE username LIKE '_imgtest%')");
        db.executeRaw("DELETE FROM users WHERE username LIKE '_imgtest%'");
    }

    std::string login(const std::string& username, const std::string& password) {
        std::string body = R"({"username_or_email":")" + username + R"(","password":")" + password + R"("})";
        std::string req = "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                          "Content-Type: application/json\r\nContent-Length: " +
                          std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body;
        std::string resp = send_image_request(req);
        if (resp.empty() || get_status(resp) != 200) return "";
        return forge::Json::parse(get_body(resp))["access_token"].get<std::string>();
    }

    ImageIntegrationFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);
        cleanupDb(*testDb);

        std::string hash = forge::Crypto::hashPassword("ImagePass123!");
        testDb->execute("INSERT INTO users (username, email, password_hash, role) "
                        "VALUES ('_imgtest_user', '_imgtest_user@test.com', $1, 'member')", {hash});
        testDb->execute("INSERT INTO users (username, email, password_hash, role) "
                        "VALUES ('_imgtest_other', '_imgtest_other@test.com', $1, 'member')", {hash});

        std::filesystem::remove_all(IMAGE_STORAGE_PATH);
        std::filesystem::create_directories(IMAGE_STORAGE_PATH);
        std::filesystem::create_directories("/tmp/forge_test_dist_image");
        { std::ofstream f("/tmp/forge_test_dist_image/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_image");

        {
            std::ofstream f("/tmp/forge_test_image_server.conf");
            f << "port=" << IMAGE_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_image\n";
            f << "storage_path=" << IMAGE_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_image\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_image\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        serverConfig = forge::Config::load("/tmp/forge_test_image_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });
        ready = wait_for_image_server(IMAGE_TEST_PORT);

        if (ready) {
            tokenA = login("_imgtest_user", "ImagePass123!");
            tokenB = login("_imgtest_other", "ImagePass123!");
        }
    }

    ~ImageIntegrationFixture() {
        server->shutdown();
        serverThread.join();
        cleanupDb(*testDb);
        std::filesystem::remove_all("/tmp/forge_test_dist_image");
        std::filesystem::remove_all("/tmp/forge_no_migrations_image");
        std::filesystem::remove_all(IMAGE_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_image_server.conf");
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<ImageIntegrationFixture> g_image_fixture;

static void ensureImageServer() {
    if (!g_image_fixture) g_image_fixture = std::make_unique<ImageIntegrationFixture>();
}

struct ImageCleanup {
    ~ImageCleanup() { g_image_fixture.reset(); }
};
static ImageCleanup g_image_cleanup;

static int uploadFile(const std::string& token, const std::string& filename,
                      const std::string& contentType, const std::string& data) {
    std::string boundary = "ImgBoundary12345";
    std::string body = buildMultipart(boundary, filename, contentType, data);
    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\nHost: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n\r\n" + body;
    std::string resp = send_image_request(req);
    if (resp.empty() || get_status(resp) != 201) return -1;
    return forge::Json::parse(get_body(resp))["id"].get<int>();
}

static std::string getReq(const std::string& path, const std::string& token) {
    std::string req = "GET " + path + " HTTP/1.1\r\nHost: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\nConnection: close\r\n\r\n";
    return send_image_request(req);
}

static std::string delReq(const std::string& path, const std::string& token) {
    std::string req = "DELETE " + path + " HTTP/1.1\r\nHost: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\nConnection: close\r\n\r\n";
    return send_image_request(req);
}

// ─── Tests ───────────────────────────────────────────────────

TEST_CASE("Image: upload generates image metadata", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int fileId = uploadFile(g_image_fixture->tokenA, "photo.jpg", "image/jpeg", data);
    REQUIRE(fileId > 0);

    std::this_thread::sleep_for(std::chrono::milliseconds(150));  // post-upload callback is async

    std::string resp = getReq("/api/v1/files/" + std::to_string(fileId) + "/image-meta",
                              g_image_fixture->tokenA);
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    CHECK(j["file_id"].get<int>() == fileId);
    CHECK(j["width"].get<int>() == 1);
    CHECK(j["height"].get<int>() == 1);
    CHECK(j["thumbnail_url"].get<std::string>() ==
          "/api/v1/files/" + std::to_string(fileId) + "/thumbnail");
}

TEST_CASE("Image: thumbnail is served", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int fileId = uploadFile(g_image_fixture->tokenA, "photo2.jpg", "image/jpeg", data);
    REQUIRE(fileId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));

    std::string resp = getReq("/api/v1/files/" + std::to_string(fileId) + "/thumbnail",
                              g_image_fixture->tokenA);
    REQUIRE(get_status(resp) == 200);
    CHECK(get_header(resp, "Content-Type").rfind("image/", 0) == 0);
}

TEST_CASE("Image: metadata forbidden for another user", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenB.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int fileId = uploadFile(g_image_fixture->tokenA, "private.jpg", "image/jpeg", data);
    REQUIRE(fileId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));

    std::string resp = getReq("/api/v1/files/" + std::to_string(fileId) + "/image-meta",
                              g_image_fixture->tokenB);
    int status = get_status(resp);
    CHECK((status == 403 || status == 404));  // permission denied surfaces as not-found
}

TEST_CASE("Image: image-meta 404 for non-image file", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    int fileId = uploadFile(g_image_fixture->tokenA, "notes.txt", "text/plain", "just text");
    REQUIRE(fileId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(100));

    std::string resp = getReq("/api/v1/files/" + std::to_string(fileId) + "/image-meta",
                              g_image_fixture->tokenA);
    CHECK(get_status(resp) == 404);
}

// ─── GET /api/v1/images (list) ───────────────────────────────

TEST_CASE("Image: list requires auth", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }

    std::string req = "GET /api/v1/images HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n";
    std::string resp = send_image_request(req);
    CHECK(get_status(resp) == 401);
}

TEST_CASE("Image: list returns uploaded images with metadata", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int fileId = uploadFile(g_image_fixture->tokenA, "listed.jpg", "image/jpeg", data);
    REQUIRE(fileId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));

    std::string resp = getReq("/api/v1/images?limit=50", g_image_fixture->tokenA);
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    REQUIRE(j["images"].is_array());
    CHECK(j["has_more"].get<bool>() == false);

    bool found = false;
    for (const auto& img : j["images"]) {
        if (img["file_id"].get<int>() == fileId) {
            found = true;
            CHECK(img["filename"].get<std::string>() == "listed.jpg");
            CHECK(img["width"].get<int>() == 1);
            CHECK(img["height"].get<int>() == 1);
            CHECK(img["thumbnail_url"].get<std::string>() ==
                  "/api/v1/files/" + std::to_string(fileId) + "/thumbnail");
            CHECK(img.contains("created_at"));
        }
    }
    CHECK(found);
}

TEST_CASE("Image: list paginates with cursor", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int firstId = uploadFile(g_image_fixture->tokenA, "page1.jpg", "image/jpeg", data);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    int secondId = uploadFile(g_image_fixture->tokenA, "page2.jpg", "image/jpeg", data);
    REQUIRE(firstId > 0);
    REQUIRE(secondId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));

    std::string resp1 = getReq("/api/v1/images?limit=1", g_image_fixture->tokenA);
    REQUIRE(get_status(resp1) == 200);
    auto j1 = forge::Json::parse(get_body(resp1));
    REQUIRE(j1["images"].size() == 1);
    CHECK(j1["has_more"].get<bool>() == true);
    REQUIRE(j1.contains("next_cursor"));
    // Fix 64: the first page carries the user's photo count for the Photos header.
    REQUIRE(j1.contains("total"));
    CHECK(j1["total"].get<int>() >= 2);
    int firstPageId = j1["images"][0]["file_id"].get<int>();

    std::string cursor = j1["next_cursor"].get<std::string>();
    // URLSearchParams-style: encode the comma so the raw cursor round-trips.
    std::string encoded;
    for (char c : cursor) {
        if (c == ',') encoded += "%2C";
        else encoded += c;
    }
    std::string resp2 = getReq("/api/v1/images?limit=1&cursor=" + encoded, g_image_fixture->tokenA);
    REQUIRE(get_status(resp2) == 200);
    auto j2 = forge::Json::parse(get_body(resp2));
    REQUIRE(j2["images"].size() >= 1);
    CHECK_FALSE(j2.contains("total"));  // later pages skip the count
    int secondPageId = j2["images"][0]["file_id"].get<int>();
    CHECK(secondPageId != firstPageId);  // no overlap across the page boundary
}

TEST_CASE("Image: list is owner-scoped", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());
    REQUIRE_FALSE(g_image_fixture->tokenB.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int fileId = uploadFile(g_image_fixture->tokenA, "ascoped.jpg", "image/jpeg", data);
    REQUIRE(fileId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));

    std::string resp = getReq("/api/v1/images?limit=100", g_image_fixture->tokenB);
    REQUIRE(get_status(resp) == 200);
    auto j = forge::Json::parse(get_body(resp));
    for (const auto& img : j["images"]) {
        CHECK(img["file_id"].get<int>() != fileId);  // user B never sees user A's image
    }
}

TEST_CASE("Image: list rejects a malformed cursor", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    // A cursor with no comma separator throws in listImages → controller maps to 400.
    std::string resp = getReq("/api/v1/images?cursor=garbage", g_image_fixture->tokenA);
    CHECK(get_status(resp) == 400);
}

TEST_CASE("Image: deleting a file removes its thumbnail from disk", "[image_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureImageServer();
    if (!g_image_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_image_fixture->tokenA.empty());

    std::string data(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
    int fileId = uploadFile(g_image_fixture->tokenA, "todelete.jpg", "image/jpeg", data);
    REQUIRE(fileId > 0);
    std::this_thread::sleep_for(std::chrono::milliseconds(150));  // async thumbnail generation

    namespace fs = std::filesystem;
    fs::path thumbDir = fs::path(IMAGE_STORAGE_PATH) / "thumbnails";
    auto thumbExists = [&]() {
        if (!fs::exists(thumbDir)) return false;
        for (const auto& e : fs::directory_iterator(thumbDir)) {
            if (e.path().stem() == std::to_string(fileId)) return true;
        }
        return false;
    };
    REQUIRE(thumbExists());  // thumbnail was generated on upload

    std::string resp = delReq("/api/v1/files/" + std::to_string(fileId), g_image_fixture->tokenA);
    REQUIRE(get_status(resp) == 204);

    CHECK_FALSE(thumbExists());  // delete must not orphan the thumbnail on disk
}

// ─── Thumbnails on the image worker (fix-list item 21, PR 1e) ─────────────────

namespace {

const std::string kWorkerStorage = "/tmp/forge_test_image_worker";

struct ImageWorkerFixture {
    forge::Config cfg;
    std::unique_ptr<forge::Database> db;
    std::unique_ptr<forge::FileService> files;
    std::unique_ptr<forge::ImageService> images;
    int userId = 0;

    // Holds the worker busy until release(), so a test can look at the state between
    // "upload answered" and "thumbnail made".
    std::mutex m;
    std::condition_variable cv;
    bool open = false;

    ImageWorkerFixture() {
        cfg.set("db_connection", TEST_DB_CONN);
        cfg.set("db_pool_size", "3");
        db = std::make_unique<forge::Database>(cfg);
        cleanup();
        std::filesystem::remove_all(kWorkerStorage);
        std::filesystem::create_directories(kWorkerStorage);
        auto row = db->queryOne(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_imgtest_worker', '_imgtest_worker@test.com', 'x', 'member') RETURNING id", {});
        userId = row->getInt("id");
        files = std::make_unique<forge::FileService>(*db, kWorkerStorage);
        images = std::make_unique<forge::ImageService>(*db, *files, kWorkerStorage);
    }
    ~ImageWorkerFixture() {
        release();
        cleanup();
        std::filesystem::remove_all(kWorkerStorage);
    }
    void cleanup() {
        db->executeRaw("DELETE FROM image_metadata WHERE file_id IN (SELECT id FROM files WHERE owner_id IN "
                       "(SELECT id FROM users WHERE username = '_imgtest_worker'))");
        db->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username = '_imgtest_worker')");
        db->executeRaw("DELETE FROM users WHERE username = '_imgtest_worker'");
    }
    // A file row + bytes on disk, as an upload leaves them.
    std::pair<int, std::string> addFile(const std::string& name, const std::string& bytes) {
        std::string path = kWorkerStorage + "/" + name;
        { std::ofstream f(path, std::ios::binary); f << bytes; }
        auto row = db->queryOne(
            "INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes) "
            "VALUES ($1, $2, $3, 'image/jpeg', $4) RETURNING id",
            {std::to_string(userId), name, path, std::to_string(bytes.size())});
        return {row->getInt("id"), path};
    }
    void hold(forge::BackgroundWorker& w) {
        open = false;
        w.submit("gate", [this] {
            std::unique_lock<std::mutex> lk(m);
            // Bounded, so a failed REQUIRE (worker destroyed first) can't hang the run.
            cv.wait_for(lk, std::chrono::seconds(5), [this] { return open; });
        });
        // Wait until the gate is running, so it no longer takes a queue slot.
        for (int i = 0; i < 500 && w.queued() > 0; ++i)
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    void release() {
        { std::lock_guard<std::mutex> lk(m); open = true; }
        cv.notify_all();
    }
    static bool waitIdle(forge::BackgroundWorker& w) {
        for (int i = 0; i < 500 && !w.idle(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(10));
        return w.idle();
    }
    bool hasRow(int fileId) {
        return db->queryOne("SELECT 1 FROM image_metadata WHERE file_id = $1", {std::to_string(fileId)}).has_value();
    }
    static bool thumbOnDisk(int fileId) {
        namespace fs = std::filesystem;
        fs::path dir = fs::path(kWorkerStorage) / "thumbnails";
        if (!fs::exists(dir)) return false;
        for (const auto& e : fs::directory_iterator(dir))
            if (e.path().stem() == std::to_string(fileId)) return true;
        return false;
    }
};

std::string tinyJpeg() { return std::string(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG)); }

}  // namespace

TEST_CASE("Image worker: upload returns before the thumbnail exists, then it appears", "[image_worker]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ImageWorkerFixture fx;
    forge::BackgroundWorker worker("images-test");
    fx.images->setWorker(&worker);
    fx.hold(worker);

    auto [fileId, path] = fx.addFile("a.jpg", tinyJpeg());
    auto t0 = std::chrono::steady_clock::now();
    fx.images->queueImage(fileId, fx.userId, path, "image/jpeg");
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    CHECK(ms < 100);  // only a placeholder insert on the caller's thread

    // Listed at once (placeholder row), but no thumbnail yet: the GET answers 404.
    CHECK(fx.hasRow(fileId));
    auto list = fx.images->listImages(fx.userId, "", 50);
    REQUIRE(list["images"].size() == 1);
    CHECK(fx.images->getThumbnailPath(fileId, fx.userId).empty());
    CHECK(worker.busy("thumb|" + std::to_string(fileId)));

    fx.release();
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    std::string thumb = fx.images->getThumbnailPath(fileId, fx.userId);
    CHECK_FALSE(thumb.empty());
    auto meta = fx.images->getImageMeta(fileId, fx.userId);
    CHECK(meta["width"].get<int>() == 1);
    worker.stop();
}

TEST_CASE("Image worker: a file deleted while its thumbnail is made leaves nothing behind", "[image_worker]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ImageWorkerFixture fx;
    forge::BackgroundWorker worker("images-test");
    fx.images->setWorker(&worker);
    fx.hold(worker);

    auto [fileId, path] = fx.addFile("gone.jpg", tinyJpeg());
    fx.images->queueImage(fileId, fx.userId, path, "image/jpeg");

    SECTION("row deleted, bytes still on disk") {
        fx.db->execute("DELETE FROM files WHERE id = $1", {std::to_string(fileId)});
    }
    SECTION("row and bytes deleted") {
        fx.db->execute("DELETE FROM files WHERE id = $1", {std::to_string(fileId)});
        std::filesystem::remove(path);
    }
    fx.release();
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    CHECK_FALSE(fx.hasRow(fileId));
    CHECK_FALSE(ImageWorkerFixture::thumbOnDisk(fileId));
    worker.stop();
}

TEST_CASE("Image worker: an undecodable image keeps no row", "[image_worker]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ImageWorkerFixture fx;
    forge::BackgroundWorker worker("images-test");
    fx.images->setWorker(&worker);

    auto [fileId, path] = fx.addFile("junk.jpg", std::string(512, 'x'));
    fx.images->queueImage(fileId, fx.userId, path, "image/jpeg");
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    CHECK_FALSE(fx.hasRow(fileId));
    CHECK(fx.images->listImages(fx.userId, "", 50)["images"].size() == 0);
    worker.stop();
}

TEST_CASE("Image worker: a full queue makes the thumbnail on first view instead", "[image_worker]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ImageWorkerFixture fx;
    forge::BackgroundWorker worker("images-test", 1);
    fx.images->setWorker(&worker);
    fx.hold(worker);  // running, so the one queue slot is free

    auto [first, p1] = fx.addFile("one.jpg", tinyJpeg());
    auto [second, p2] = fx.addFile("two.jpg", tinyJpeg());
    fx.images->queueImage(first, fx.userId, p1, "image/jpeg");   // takes the slot
    fx.images->queueImage(second, fx.userId, p2, "image/jpeg");  // full: placeholder only
    CHECK(fx.hasRow(second));
    CHECK_FALSE(worker.busy("thumb|" + std::to_string(second)));

    fx.release();
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    CHECK_FALSE(fx.images->getThumbnailPath(first, fx.userId).empty());

    // First view: 404 now, queued, and there on the next ask.
    CHECK(fx.images->getThumbnailPath(second, fx.userId).empty());
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    CHECK_FALSE(fx.images->getThumbnailPath(second, fx.userId).empty());
    worker.stop();
}

TEST_CASE("Image worker: without a worker the thumbnail is made right away", "[image_worker]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ImageWorkerFixture fx;
    auto [fileId, path] = fx.addFile("sync.jpg", tinyJpeg());
    fx.images->queueImage(fileId, fx.userId, path, "image/jpeg");
    CHECK_FALSE(fx.images->getThumbnailPath(fileId, fx.userId).empty());
}

TEST_CASE("Image worker: a decoder crash keeps no row and the next image still gets a thumbnail (S-07)",
          "[image_worker]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ImageWorkerFixture fx;
    forge::BackgroundWorker worker("images-test");
    fx.images->setWorker(&worker);

    auto fake = std::filesystem::path(kWorkerStorage) / "crashing-helper";
    { std::ofstream f(fake); f << "#!/bin/sh\nkill -SEGV $$\n"; }
    std::filesystem::permissions(fake, std::filesystem::perms::owner_all);
    forge::ImageHelper::setPath(fake.string());
    auto [crashed, p1] = fx.addFile("crash.jpg", tinyJpeg());
    fx.images->queueImage(crashed, fx.userId, p1, "image/jpeg");
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    forge::ImageHelper::setPath("");
    CHECK_FALSE(fx.hasRow(crashed));
    CHECK_FALSE(ImageWorkerFixture::thumbOnDisk(crashed));

    auto [fine, p2] = fx.addFile("fine.jpg", tinyJpeg());
    fx.images->queueImage(fine, fx.userId, p2, "image/jpeg");
    REQUIRE(ImageWorkerFixture::waitIdle(worker));
    CHECK_FALSE(fx.images->getThumbnailPath(fine, fx.userId).empty());
    worker.stop();
}
