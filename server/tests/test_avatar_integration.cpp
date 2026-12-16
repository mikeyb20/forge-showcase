#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

#include "core/Server.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Constants.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"
#include "test_ports.h"
#include "http_test_helpers.h"

using namespace forge::test;

// ─── Build a minimal valid JPEG for testing ─────────────────

static std::string buildMinimalJpeg() {
    // 4x4 red JPEG generated with Pillow — 634 bytes
    static const unsigned char TINY_JPEG[] = {
        0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01,
        0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43,
        0x00, 0x05, 0x03, 0x04, 0x04, 0x04, 0x03, 0x05, 0x04, 0x04, 0x04, 0x05,
        0x05, 0x05, 0x06, 0x07, 0x0C, 0x08, 0x07, 0x07, 0x07, 0x07, 0x0F, 0x0B,
        0x0B, 0x09, 0x0C, 0x11, 0x0F, 0x12, 0x12, 0x11, 0x0F, 0x11, 0x11, 0x13,
        0x16, 0x1C, 0x17, 0x13, 0x14, 0x1A, 0x15, 0x11, 0x11, 0x18, 0x21, 0x18,
        0x1A, 0x1D, 0x1D, 0x1F, 0x1F, 0x1F, 0x13, 0x17, 0x22, 0x24, 0x22, 0x1E,
        0x24, 0x1C, 0x1E, 0x1F, 0x1E, 0xFF, 0xDB, 0x00, 0x43, 0x01, 0x05, 0x05,
        0x05, 0x07, 0x06, 0x07, 0x0E, 0x08, 0x08, 0x0E, 0x1E, 0x14, 0x11, 0x14,
        0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E,
        0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E,
        0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E,
        0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E,
        0x1E, 0x1E, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x04, 0x00, 0x04, 0x03,
        0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xC4, 0x00,
        0x1F, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05,
        0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0xFF, 0xC4, 0x00, 0xB5, 0x10, 0x00,
        0x02, 0x01, 0x03, 0x03, 0x02, 0x04, 0x03, 0x05, 0x05, 0x04, 0x04, 0x00,
        0x00, 0x01, 0x7D, 0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21,
        0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81,
        0x91, 0xA1, 0x08, 0x23, 0x42, 0xB1, 0xC1, 0x15, 0x52, 0xD1, 0xF0, 0x24,
        0x33, 0x62, 0x72, 0x82, 0x09, 0x0A, 0x16, 0x17, 0x18, 0x19, 0x1A, 0x25,
        0x26, 0x27, 0x28, 0x29, 0x2A, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3A,
        0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4A, 0x53, 0x54, 0x55, 0x56,
        0x57, 0x58, 0x59, 0x5A, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6A,
        0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x83, 0x84, 0x85, 0x86,
        0x87, 0x88, 0x89, 0x8A, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99,
        0x9A, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xB2, 0xB3,
        0xB4, 0xB5, 0xB6, 0xB7, 0xB8, 0xB9, 0xBA, 0xC2, 0xC3, 0xC4, 0xC5, 0xC6,
        0xC7, 0xC8, 0xC9, 0xCA, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8, 0xD9,
        0xDA, 0xE1, 0xE2, 0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xE9, 0xEA, 0xF1,
        0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xF8, 0xF9, 0xFA, 0xFF, 0xC4, 0x00,
        0x1F, 0x01, 0x00, 0x03, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01,
        0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05,
        0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0xFF, 0xC4, 0x00, 0xB5, 0x11, 0x00,
        0x02, 0x01, 0x02, 0x04, 0x04, 0x03, 0x04, 0x07, 0x05, 0x04, 0x04, 0x00,
        0x01, 0x02, 0x77, 0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31,
        0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08,
        0x14, 0x42, 0x91, 0xA1, 0xB1, 0xC1, 0x09, 0x23, 0x33, 0x52, 0xF0, 0x15,
        0x62, 0x72, 0xD1, 0x0A, 0x16, 0x24, 0x34, 0xE1, 0x25, 0xF1, 0x17, 0x18,
        0x19, 0x1A, 0x26, 0x27, 0x28, 0x29, 0x2A, 0x35, 0x36, 0x37, 0x38, 0x39,
        0x3A, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4A, 0x53, 0x54, 0x55,
        0x56, 0x57, 0x58, 0x59, 0x5A, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
        0x6A, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x82, 0x83, 0x84,
        0x85, 0x86, 0x87, 0x88, 0x89, 0x8A, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97,
        0x98, 0x99, 0x9A, 0xA2, 0xA3, 0xA4, 0xA5, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA,
        0xB2, 0xB3, 0xB4, 0xB5, 0xB6, 0xB7, 0xB8, 0xB9, 0xBA, 0xC2, 0xC3, 0xC4,
        0xC5, 0xC6, 0xC7, 0xC8, 0xC9, 0xCA, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7,
        0xD8, 0xD9, 0xDA, 0xE2, 0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xE9, 0xEA,
        0xF2, 0xF3, 0xF4, 0xF5, 0xF6, 0xF7, 0xF8, 0xF9, 0xFA, 0xFF, 0xDA, 0x00,
        0x0C, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00, 0xF2,
        0xCA, 0x28, 0xA2, 0xBF, 0x3A, 0x3F, 0xB2, 0xCF, 0xFF, 0xD9,
    };
    return std::string(reinterpret_cast<const char*>(TINY_JPEG), sizeof(TINY_JPEG));
}

static std::string buildMultipartBody(const std::string& boundary,
                                       const std::string& fieldName,
                                       const std::string& filename,
                                       const std::string& contentType,
                                       const std::string& data) {
    std::string body;
    body += "--" + boundary + "\r\n";
    body += "Content-Disposition: form-data; name=\"" + fieldName + "\"; filename=\"" + filename + "\"\r\n";
    body += "Content-Type: " + contentType + "\r\n";
    body += "\r\n";
    body += data;
    body += "\r\n";
    body += "--" + boundary + "--\r\n";
    return body;
}

// ─── Server Fixture ─────────────────────────────────────────

static const std::string AVATAR_STORAGE_PATH = "/tmp/forge_test_avatar_storage";

struct AvatarIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    int userId = 0;

    AvatarIntegrationFixture() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig = makeTestDbConfig(2);
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up first
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_avatest%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_AVATEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_avatest%'");

        // Create test user
        std::string hash = forge::Crypto::hashPassword("AvaPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_avatest_user', '_avatest_user@test.com', $1, 'member')",
            {hash});
        auto user = testDb->queryOne("SELECT id FROM users WHERE username = '_avatest_user'");
        if (user) {
            userId = user->getInt("id");
        }

        // Clean up storage dir
        std::filesystem::remove_all(AVATAR_STORAGE_PATH);
        std::filesystem::create_directories(AVATAR_STORAGE_PATH);

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_avatar_server.conf");
            f << "port=" << AVATAR_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_avatar\n";
            f << "storage_path=" << AVATAR_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_avatar\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_avatar\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_avatar");
        { std::ofstream f("/tmp/forge_test_dist_avatar/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_avatar");

        serverConfig = forge::Config::load("/tmp/forge_test_avatar_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_server(AVATAR_TEST_PORT);

        if (ready) {
            // Login to get access token
            std::string loginBody = R"({"username_or_email":"_avatest_user","password":"AvaPass123!"})";
            std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                   "Host: localhost\r\n"
                                   "Content-Type: application/json\r\n"
                                   "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                                   "Connection: close\r\n"
                                   "\r\n" + loginBody;
            std::string loginResp = send_http_request(AVATAR_TEST_PORT, loginReq);
            if (!loginResp.empty() && get_response_status(loginResp) == 200) {
                auto j = forge::Json::parse(get_response_body(loginResp));
                accessToken = j["access_token"].get<std::string>();
            }
        }
    }

    ~AvatarIntegrationFixture() {
        server->shutdown();
        serverThread.join();

        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_avatest%')");
        testDb->executeRaw("DELETE FROM invite_codes WHERE code LIKE '_AVATEST%'");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_avatest%'");

        std::filesystem::remove_all("/tmp/forge_test_dist_avatar");
        std::filesystem::remove_all("/tmp/forge_no_migrations_avatar");
        std::filesystem::remove_all(AVATAR_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_avatar_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<AvatarIntegrationFixture> g_avatar_fixture;

static void ensureAvatarServer() {
    if (!g_avatar_fixture) {
        g_avatar_fixture = std::make_unique<AvatarIntegrationFixture>();
    }
}

struct AvatarIntegrationCleanup {
    ~AvatarIntegrationCleanup() { g_avatar_fixture.reset(); }
};
static AvatarIntegrationCleanup g_avatar_cleanup;

// ─── Tests ──────────────────────────────────────────────────

TEST_CASE("Avatar: upload valid JPEG returns 200 with avatar_path", "[avatar_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAvatarServer();
    if (!g_avatar_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_avatar_fixture->accessToken.empty());

    std::string boundary = "TestBoundary12345";
    std::string jpegData = buildMinimalJpeg();
    std::string body = buildMultipartBody(boundary, "avatar", "test.jpg", "image/jpeg", jpegData);

    std::string req = "POST /api/v1/users/me/avatar HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_avatar_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_http_request(AVATAR_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("avatar_path"));
    std::string avatarPath = j["avatar_path"].get<std::string>();
    REQUIRE(avatarPath.find("/storage/avatars/") != std::string::npos);
}

TEST_CASE("Audit: avatar file names are not guessable and replace the old file",
          "[avatar_integration][security]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAvatarServer();
    if (!g_avatar_fixture->ready) { SKIP("Server failed to start"); }

    auto upload = [] {
        std::string boundary = "TestBoundary12345";
        std::string body = buildMultipartBody(boundary, "avatar", "a.jpg", "image/jpeg",
                                              buildMinimalJpeg());
        std::string req = "POST /api/v1/users/me/avatar HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_avatar_fixture->accessToken + "\r\n"
                          "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        std::string resp = send_http_request(AVATAR_TEST_PORT, req);
        REQUIRE(get_response_status(resp) == 200);
        return forge::Json::parse(get_response_body(resp))["avatar_path"].get<std::string>();
    };
    auto status = [](const std::string& path) {
        return get_response_status(send_http_request(AVATAR_TEST_PORT,
            "GET " + path + " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));
    };

    std::string first = upload();
    std::string name = first.substr(first.rfind('/') + 1);
    // "<id>-<24 hex>.jpg": the id alone no longer finds the file.
    REQUIRE(name.find('-') != std::string::npos);
    CHECK(name.size() >= name.find('-') + 1 + 24 + 4);
    CHECK(status(first) == 200);
    CHECK(status("/storage/avatars/" + name.substr(0, name.find('-')) + ".jpg") == 404);

    std::string second = upload();
    CHECK(second != first);
    CHECK(status(second) == 200);
    CHECK(status(first) == 404);  // the old file is gone
}

TEST_CASE("Avatar: upload non-image returns 400", "[avatar_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAvatarServer();
    if (!g_avatar_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_avatar_fixture->accessToken.empty());

    std::string boundary = "TestBoundary12345";
    std::string textData = "This is not an image file, just some random text data";
    std::string body = buildMultipartBody(boundary, "avatar", "test.txt", "text/plain", textData);

    std::string req = "POST /api/v1/users/me/avatar HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_avatar_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_http_request(AVATAR_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Avatar: upload without auth returns 401", "[avatar_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAvatarServer();
    if (!g_avatar_fixture->ready) { SKIP("Server failed to start"); }

    std::string boundary = "TestBoundary12345";
    std::string jpegData = buildMinimalJpeg();
    std::string body = buildMultipartBody(boundary, "avatar", "test.jpg", "image/jpeg", jpegData);

    std::string req = "POST /api/v1/users/me/avatar HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_http_request(AVATAR_TEST_PORT, req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
}

TEST_CASE("Avatar: GET served avatar returns file with correct MIME", "[avatar_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAvatarServer();
    if (!g_avatar_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_avatar_fixture->accessToken.empty());

    // Upload first
    std::string boundary = "TestBoundary12345";
    std::string jpegData = buildMinimalJpeg();
    std::string body = buildMultipartBody(boundary, "avatar", "photo.jpg", "image/jpeg", jpegData);

    std::string uploadReq = "POST /api/v1/users/me/avatar HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_avatar_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + body;

    std::string uploadResp = send_http_request(AVATAR_TEST_PORT, uploadReq);
    REQUIRE(get_response_status(uploadResp) == 200);

    auto j = forge::Json::parse(get_response_body(uploadResp));
    std::string avatarPath = j["avatar_path"].get<std::string>();

    // Now GET the avatar
    std::string getReq = "GET " + avatarPath + " HTTP/1.1\r\n"
                         "Host: localhost\r\n"
                         "Connection: close\r\n"
                         "\r\n";

    std::string getResp = send_http_request(AVATAR_TEST_PORT, getReq);
    REQUIRE_FALSE(getResp.empty());
    REQUIRE(get_response_status(getResp) == 200);

    // Check content-type header
    std::string headers = getResp.substr(0, getResp.find("\r\n\r\n"));
    // Should have image/jpeg content type
    bool hasImageType = (headers.find("image/jpeg") != std::string::npos ||
                         headers.find("image/png") != std::string::npos);
    REQUIRE(hasImageType);

    // Avatars carry their own cache lifetime, independent of the CORS
    // preflight max-age.
    std::string expectedCache = "Cache-Control: public, max-age=" +
        std::to_string(forge::constants::AVATAR_CACHE_MAX_AGE_SECONDS);
    CHECK(headers.find(expectedCache) != std::string::npos);
}

TEST_CASE("Avatar: avatar_path appears in GET /users/me after upload", "[avatar_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureAvatarServer();
    if (!g_avatar_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_avatar_fixture->accessToken.empty());

    // Upload avatar
    std::string boundary = "TestBoundary12345";
    std::string jpegData = buildMinimalJpeg();
    std::string body = buildMultipartBody(boundary, "avatar", "test.jpg", "image/jpeg", jpegData);

    std::string uploadReq = "POST /api/v1/users/me/avatar HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_avatar_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + body;

    send_http_request(AVATAR_TEST_PORT, uploadReq);

    // GET /users/me
    std::string getReq = "GET /api/v1/users/me HTTP/1.1\r\n"
                         "Host: localhost\r\n"
                         "Authorization: Bearer " + g_avatar_fixture->accessToken + "\r\n"
                         "Connection: close\r\n"
                         "\r\n";

    std::string getResp = send_http_request(AVATAR_TEST_PORT, getReq);
    REQUIRE(get_response_status(getResp) == 200);

    auto j = forge::Json::parse(get_response_body(getResp));
    REQUIRE(j.contains("avatar_path"));
    REQUIRE_FALSE(j["avatar_path"].is_null());
    std::string avatarPath = j["avatar_path"].get<std::string>();
    REQUIRE(avatarPath.find("/storage/avatars/") != std::string::npos);
}
