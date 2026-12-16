#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/HttpResponse.h"
#include "core/Server.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "util/RangeParser.h"
#include "test_helpers.h"

using namespace forge::test;

// ─── Ensure Crypto is initialized ───────────────────────────

static const bool cryptoInitialized = [] {
    forge::Crypto::init();
    return true;
}();

// ─── Network helpers ────────────────────────────────────────

static const int FILE_TEST_PORT = 18931;

static std::string send_file_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(FILE_TEST_PORT));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return "";
    }

    ssize_t sent = ::send(sock, request.data(), request.size(), 0);
    if (sent < 0) {
        close(sock);
        return "";
    }

    std::string response;
    char buf[4096];
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(timeoutMs);

    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;

        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, static_cast<int>(remaining));
        if (ret <= 0) break;

        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        response.append(buf, static_cast<size_t>(n));

        auto headerEnd = response.find("\r\n\r\n");
        if (headerEnd != std::string::npos) {
            size_t bodyStart = headerEnd + 4;
            std::string headers = response.substr(0, headerEnd);
            std::string clPrefix = "Content-Length: ";
            auto clPos = headers.find(clPrefix);
            if (clPos == std::string::npos) {
                clPrefix = "content-length: ";
                clPos = headers.find(clPrefix);
            }
            if (clPos != std::string::npos) {
                size_t clValStart = clPos + clPrefix.size();
                size_t clValEnd = headers.find("\r\n", clValStart);
                if (clValEnd == std::string::npos) clValEnd = headers.size();
                size_t contentLength = std::stoul(headers.substr(clValStart, clValEnd - clValStart));
                if (response.size() >= bodyStart + contentLength) {
                    break;
                }
            }
        }
    }

    close(sock);
    return response;
}

static bool wait_for_file_server(int port, int maxWaitMs = 5000) {
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(maxWaitMs);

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

static int get_response_status(const std::string& response) {
    auto space1 = response.find(' ');
    if (space1 == std::string::npos) return -1;
    auto space2 = response.find(' ', space1 + 1);
    if (space2 == std::string::npos) return -1;
    try {
        return std::stoi(response.substr(space1 + 1, space2 - space1 - 1));
    } catch (...) {
        return -1;
    }
}

static std::string get_response_body(const std::string& response) {
    auto pos = response.find("\r\n\r\n");
    if (pos == std::string::npos) return "";
    return response.substr(pos + 4);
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

static const std::string FILE_STORAGE_PATH = "/tmp/forge_test_file_storage";

struct FileIntegrationFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    int userId = 0;

    FileIntegrationFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up
        testDb->executeRaw("DELETE FROM folder_permissions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM folder_permissions WHERE folder_id IN (SELECT id FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_filetest%'))");
        testDb->executeRaw("DELETE FROM share_links WHERE created_by IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_filetest%'");

        // Create test user
        std::string hash = forge::Crypto::hashPassword("FilePass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_filetest_user', '_filetest_user@test.com', $1, 'member')",
            {hash});
        auto user = testDb->queryOne("SELECT id FROM users WHERE username = '_filetest_user'");
        if (user) {
            userId = user->getInt("id");
        }

        // Clean storage dir
        std::filesystem::remove_all(FILE_STORAGE_PATH);
        std::filesystem::create_directories(FILE_STORAGE_PATH);

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_file_server.conf");
            f << "port=" << FILE_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_file\n";
            f << "storage_path=" << FILE_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_file\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_file\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_file");
        { std::ofstream f("/tmp/forge_test_dist_file/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_file");

        serverConfig = forge::Config::load("/tmp/forge_test_file_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_file_server(FILE_TEST_PORT);

        if (ready) {
            // Login to get access token
            std::string loginBody = R"({"username_or_email":"_filetest_user","password":"FilePass123!"})";
            std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                   "Host: localhost\r\n"
                                   "Content-Type: application/json\r\n"
                                   "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                                   "Connection: close\r\n"
                                   "\r\n" + loginBody;
            std::string loginResp = send_file_request(loginReq);
            if (!loginResp.empty() && get_response_status(loginResp) == 200) {
                auto j = forge::Json::parse(get_response_body(loginResp));
                accessToken = j["access_token"].get<std::string>();
            }
        }
    }

    ~FileIntegrationFixture() {
        server->shutdown();
        serverThread.join();

        testDb->executeRaw("DELETE FROM folder_permissions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM folder_permissions WHERE folder_id IN (SELECT id FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_filetest%'))");
        testDb->executeRaw("DELETE FROM share_links WHERE created_by IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_filetest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_filetest%'");

        std::filesystem::remove_all("/tmp/forge_test_dist_file");
        std::filesystem::remove_all("/tmp/forge_no_migrations_file");
        std::filesystem::remove_all(FILE_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_file_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

static std::unique_ptr<FileIntegrationFixture> g_file_fixture;

static void ensureFileServer() {
    if (!g_file_fixture) {
        g_file_fixture = std::make_unique<FileIntegrationFixture>();
    }
}

struct FileIntegrationCleanup {
    ~FileIntegrationCleanup() { g_file_fixture.reset(); }
};
static FileIntegrationCleanup g_file_cleanup;

// ─── Tests ──────────────────────────────────────────────────

TEST_CASE("File: upload returns 201 with metadata", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string boundary = "FileBoundary12345";
    std::string fileContent = "Hello, this is a test file content!";
    std::string body = buildMultipartBody(boundary, "file", "test.txt", "text/plain", fileContent);

    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_file_request(req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("id"));
    REQUIRE(j.contains("filename"));
    REQUIRE(j["filename"].get<std::string>() == "test.txt");
    REQUIRE(j["size_bytes"].get<int64_t>() == static_cast<int64_t>(fileContent.size()));
}

TEST_CASE("File: get metadata returns file info", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Upload first
    std::string boundary = "FileBoundary12345";
    std::string fileContent = "Metadata test content";
    std::string body = buildMultipartBody(boundary, "file", "meta.txt", "text/plain", fileContent);

    std::string uploadReq = "POST /api/v1/files/upload HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + body;

    std::string uploadResp = send_file_request(uploadReq);
    REQUIRE(get_response_status(uploadResp) == 201);
    auto uploadJson = forge::Json::parse(get_response_body(uploadResp));
    int fileId = uploadJson["id"].get<int>();

    // Get metadata
    std::string getReq = "GET /api/v1/files/" + std::to_string(fileId) + " HTTP/1.1\r\n"
                         "Host: localhost\r\n"
                         "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                         "Connection: close\r\n"
                         "\r\n";

    std::string getResp = send_file_request(getReq);
    REQUIRE(get_response_status(getResp) == 200);

    auto j = forge::Json::parse(get_response_body(getResp));
    REQUIRE(j["id"].get<int>() == fileId);
    REQUIRE(j["filename"].get<std::string>() == "meta.txt");
}

TEST_CASE("File: download returns file content", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Upload
    std::string boundary = "FileBoundary12345";
    std::string fileContent = "Download test content 12345";
    std::string body = buildMultipartBody(boundary, "file", "download.txt", "text/plain", fileContent);

    std::string uploadReq = "POST /api/v1/files/upload HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + body;

    std::string uploadResp = send_file_request(uploadReq);
    REQUIRE(get_response_status(uploadResp) == 201);
    auto uploadJson = forge::Json::parse(get_response_body(uploadResp));
    int fileId = uploadJson["id"].get<int>();

    // Download
    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 200);

    // Check Content-Disposition header
    std::string headers = dlResp.substr(0, dlResp.find("\r\n\r\n"));
    REQUIRE(headers.find("attachment") != std::string::npos);
    REQUIRE(headers.find("download.txt") != std::string::npos);

    // Check body matches
    std::string dlBody = get_response_body(dlResp);
    REQUIRE(dlBody == fileContent);
}

TEST_CASE("File: delete returns 204, then 404 on re-fetch", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Upload
    std::string boundary = "FileBoundary12345";
    std::string body = buildMultipartBody(boundary, "file", "delete_me.txt", "text/plain", "delete content");

    std::string uploadReq = "POST /api/v1/files/upload HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n"
                            "\r\n" + body;

    std::string uploadResp = send_file_request(uploadReq);
    REQUIRE(get_response_status(uploadResp) == 201);
    auto uploadJson = forge::Json::parse(get_response_body(uploadResp));
    int fileId = uploadJson["id"].get<int>();

    // Delete
    std::string delReq = "DELETE /api/v1/files/" + std::to_string(fileId) + " HTTP/1.1\r\n"
                         "Host: localhost\r\n"
                         "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                         "Connection: close\r\n"
                         "\r\n";

    std::string delResp = send_file_request(delReq);
    REQUIRE(get_response_status(delResp) == 204);

    // Re-fetch should 404
    std::string getReq = "GET /api/v1/files/" + std::to_string(fileId) + " HTTP/1.1\r\n"
                         "Host: localhost\r\n"
                         "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                         "Connection: close\r\n"
                         "\r\n";

    std::string getResp = send_file_request(getReq);
    REQUIRE(get_response_status(getResp) == 404);
}

TEST_CASE("File: upload without auth returns 401", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }

    std::string boundary = "FileBoundary12345";
    std::string body = buildMultipartBody(boundary, "file", "noauth.txt", "text/plain", "content");

    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_file_request(req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
}

TEST_CASE("File: list files returns paginated results", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // List files
    std::string listReq = "GET /api/v1/files?limit=10 HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                          "Connection: close\r\n"
                          "\r\n";

    std::string listResp = send_file_request(listReq);
    REQUIRE(get_response_status(listResp) == 200);

    auto j = forge::Json::parse(get_response_body(listResp));
    REQUIRE(j.contains("files"));
    REQUIRE(j.contains("has_more"));
    REQUIRE(j["files"].is_array());
}

// ─── Header extraction helper ───────────────────────────────

static std::string get_response_header(const std::string& response, const std::string& name) {
    auto headerEnd = response.find("\r\n\r\n");
    if (headerEnd == std::string::npos) return "";
    std::string headers = response.substr(0, headerEnd);

    // Case-insensitive search
    std::string lowerHeaders = headers;
    std::string lowerName = name;
    for (auto& c : lowerHeaders) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    for (auto& c : lowerName) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));

    std::string search = "\r\n" + lowerName + ": ";
    auto pos = lowerHeaders.find(search);
    if (pos == std::string::npos) {
        // Check if it's the first header line
        search = lowerName + ": ";
        if (lowerHeaders.rfind(search, 0) != 0) return "";
        pos = 0;
        auto valStart = pos + search.size();
        auto valEnd = headers.find("\r\n", valStart);
        return headers.substr(valStart, valEnd == std::string::npos ? std::string::npos : valEnd - valStart);
    }

    auto valStart = pos + search.size();
    auto valEnd = headers.find("\r\n", valStart);
    return headers.substr(valStart, valEnd == std::string::npos ? std::string::npos : valEnd - valStart);
}

// ─── Helper: upload a file and return its ID ────────────────

static int uploadTestFile(const std::string& filename, const std::string& content) {
    std::string boundary = "RangeBoundary999";
    std::string body = buildMultipartBody(boundary, "file", filename, "text/plain", content);

    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_file_request(req);
    if (get_response_status(resp) != 201) return -1;
    auto j = forge::Json::parse(get_response_body(resp));
    return j["id"].get<int>();
}

// ─── Streamed downloads (Phase 4 — files > FILE_CHUNK_SIZE) ─

// send() a full request body in a loop — stock send_file_request uses a
// single send() call which is unreliable for >64KB upload payloads.
static std::string sendLargeFileRequest(const std::string& request,
                                            int timeoutMs = 10000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(FILE_TEST_PORT));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return "";
    }

    size_t totalSent = 0;
    while (totalSent < request.size()) {
        ssize_t sent = ::send(sock, request.data() + totalSent,
                              request.size() - totalSent, 0);
        if (sent < 0) { close(sock); return ""; }
        totalSent += static_cast<size_t>(sent);
    }

    std::string response;
    char buf[8192];
    auto deadline = std::chrono::steady_clock::now() +
                    std::chrono::milliseconds(timeoutMs);
    while (true) {
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        if (remaining <= 0) break;
        pollfd pfd{};
        pfd.fd = sock;
        pfd.events = POLLIN;
        int ret = poll(&pfd, 1, static_cast<int>(remaining));
        if (ret <= 0) break;
        ssize_t n = ::recv(sock, buf, sizeof(buf), 0);
        if (n <= 0) break;
        response.append(buf, static_cast<size_t>(n));

        auto headerEnd = response.find("\r\n\r\n");
        if (headerEnd != std::string::npos) {
            auto clPos = response.find("Content-Length: ");
            if (clPos == std::string::npos) clPos = response.find("content-length: ");
            if (clPos != std::string::npos && clPos < headerEnd) {
                size_t clStart = clPos + std::string("Content-Length: ").size();
                size_t clEnd = response.find("\r\n", clStart);
                size_t cl = std::stoul(response.substr(clStart, clEnd - clStart));
                if (response.size() >= headerEnd + 4 + cl) break;
            } else {
                break;
            }
        }
    }
    close(sock);
    return response;
}

static int uploadLargeFile(const std::string& filename, const std::string& content) {
    std::string boundary = "LargeBoundary555";
    std::string body = buildMultipartBody(boundary, "file", filename,
                                           "application/octet-stream", content);
    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = sendLargeFileRequest(req);
    if (get_response_status(resp) != 201) return -1;
    auto j = forge::Json::parse(get_response_body(resp));
    return j["id"].get<int>();
}

TEST_CASE("File: streamed download of >64KB file returns full byte-equal body",
          "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // 200 KB, much larger than FILE_CHUNK_SIZE (64 KB), so serveFile takes
    // the streaming path (fd handed to conn.streamSource).
    std::string content;
    content.reserve(200 * 1024);
    for (size_t i = 0; i < 200 * 1024; ++i) {
        content.push_back(static_cast<char>(i & 0xFF));
    }

    int fileId = uploadLargeFile("stream_full.bin", content);
    REQUIRE(fileId > 0);

    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Connection: close\r\n"
                        "\r\n";
    std::string resp = sendLargeFileRequest(dlReq);
    REQUIRE(get_response_status(resp) == 200);
    std::string body = get_response_body(resp);
    REQUIRE(body.size() == content.size());
    REQUIRE(body == content);
}

TEST_CASE("File: range request on streamed file returns exact slice",
          "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // 150 KB payload — range slice of ~80 KB still takes the streaming path.
    std::string content;
    content.reserve(150 * 1024);
    for (size_t i = 0; i < 150 * 1024; ++i) {
        content.push_back(static_cast<char>((i * 7) & 0xFF));
    }

    int fileId = uploadLargeFile("stream_range.bin", content);
    REQUIRE(fileId > 0);

    const size_t rangeStart = 70 * 1024;
    const size_t rangeEnd = 150 * 1024 - 1;
    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Range: bytes=" + std::to_string(rangeStart) + "-" +
                        std::to_string(rangeEnd) + "\r\n"
                        "Connection: close\r\n"
                        "\r\n";
    std::string resp = sendLargeFileRequest(dlReq);
    REQUIRE(get_response_status(resp) == 206);

    std::string rangeHeader = get_response_header(resp, "Content-Range");
    std::string expected = "bytes " + std::to_string(rangeStart) + "-" +
                           std::to_string(rangeEnd) + "/" + std::to_string(content.size());
    REQUIRE(rangeHeader == expected);

    std::string body = get_response_body(resp);
    REQUIRE(body.size() == rangeEnd - rangeStart + 1);
    REQUIRE(body == content.substr(rangeStart, body.size()));
}

TEST_CASE("File: suffix range and keep-alive reuse on a streamed file (sendfile)",
          "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string content;
    content.reserve(180 * 1024);
    for (size_t i = 0; i < 180 * 1024; ++i) content.push_back(static_cast<char>((i * 31) & 0xFF));
    int fileId = uploadLargeFile("stream_suffix.bin", content);
    REQUIRE(fileId > 0);

    const size_t suffix = 100000;
    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Range: bytes=-" + std::to_string(suffix) + "\r\n"
                        "Connection: close\r\n"
                        "\r\n";
    std::string resp = sendLargeFileRequest(dlReq);
    REQUIRE(get_response_status(resp) == 206);
    CHECK(get_response_header(resp, "Content-Range") ==
          "bytes " + std::to_string(content.size() - suffix) + "-" +
          std::to_string(content.size() - 1) + "/" + std::to_string(content.size()));
    CHECK(get_response_body(resp) == content.substr(content.size() - suffix));
}

// ─── Range parsing unit tests (using shared RangeParser.h) ──

using forge::ByteRange;
using forge::RANGE_UNSATISFIABLE;
using forge::parseRangeHeader;

TEST_CASE("Range: bytes=0-499 on 1000-byte file", "[range_unit]") {
    auto r = parseRangeHeader("bytes=0-499", 1000);
    REQUIRE(r.has_value());
    REQUIRE(r->start == 0);
    REQUIRE(r->end == 499);
}

TEST_CASE("Range: bytes=500- on 1000-byte file (open-ended)", "[range_unit]") {
    auto r = parseRangeHeader("bytes=500-", 1000);
    REQUIRE(r.has_value());
    REQUIRE(r->start == 500);
    REQUIRE(r->end == 999);
}

TEST_CASE("Range: bytes=-200 on 1000-byte file (suffix)", "[range_unit]") {
    auto r = parseRangeHeader("bytes=-200", 1000);
    REQUIRE(r.has_value());
    REQUIRE(r->start == 800);
    REQUIRE(r->end == 999);
}

TEST_CASE("Range: bytes=0-0 single byte", "[range_unit]") {
    auto r = parseRangeHeader("bytes=0-0", 1000);
    REQUIRE(r.has_value());
    REQUIRE(r->start == 0);
    REQUIRE(r->end == 0);
}

TEST_CASE("Range: bytes=999- on 1000-byte file (last byte)", "[range_unit]") {
    auto r = parseRangeHeader("bytes=999-", 1000);
    REQUIRE(r.has_value());
    REQUIRE(r->start == 999);
    REQUIRE(r->end == 999);
}

TEST_CASE("Range: bytes=1000- on 1000-byte file → unsatisfiable", "[range_unit]") {
    auto r = parseRangeHeader("bytes=1000-", 1000);
    REQUIRE(r.has_value());
    REQUIRE(r->start == RANGE_UNSATISFIABLE);
}

TEST_CASE("Range: empty header → no range", "[range_unit]") {
    auto r = parseRangeHeader("", 1000);
    REQUIRE_FALSE(r.has_value());
}

TEST_CASE("Range: malformed header → no range", "[range_unit]") {
    auto r = parseRangeHeader("invalid", 1000);
    REQUIRE_FALSE(r.has_value());
}

// ─── Range integration tests ────────────────────────────────

TEST_CASE("File: download with no Range returns 200 with Accept-Ranges", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "0123456789ABCDEF"; // 16 bytes
    int fileId = uploadTestFile("range_full.txt", fileContent);
    REQUIRE(fileId > 0);

    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 200);
    REQUIRE(get_response_body(dlResp) == fileContent);
    REQUIRE(get_response_header(dlResp, "Accept-Ranges") == "bytes");
}

TEST_CASE("File: download with Range: bytes=0-4 returns 206", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "0123456789ABCDEF"; // 16 bytes
    int fileId = uploadTestFile("range_partial.txt", fileContent);
    REQUIRE(fileId > 0);

    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Range: bytes=0-4\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 206);
    REQUIRE(get_response_body(dlResp) == "01234");
    REQUIRE(get_response_header(dlResp, "Content-Range") == "bytes 0-4/16");
    REQUIRE(get_response_header(dlResp, "Accept-Ranges") == "bytes");
}

TEST_CASE("File: download with Range: bytes=-5 returns last 5 bytes", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "0123456789ABCDEF"; // 16 bytes
    int fileId = uploadTestFile("range_suffix.txt", fileContent);
    REQUIRE(fileId > 0);

    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Range: bytes=-5\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 206);
    REQUIRE(get_response_body(dlResp) == "BCDEF");
}

TEST_CASE("File: download with invalid Range returns 416", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "0123456789ABCDEF"; // 16 bytes
    int fileId = uploadTestFile("range_invalid.txt", fileContent);
    REQUIRE(fileId > 0);

    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                        "Range: bytes=100-200\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 416);
    REQUIRE(get_response_header(dlResp, "Content-Range") == "bytes */16");
}

// ─── Share link integration tests ───────────────────────────

TEST_CASE("File: create share link returns token and expiry", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "Share test content";
    int fileId = uploadTestFile("share_test.txt", fileContent);
    REQUIRE(fileId > 0);

    std::string body = R"({"expires_in_hours": 24})";
    std::string req = "POST /api/v1/files/" + std::to_string(fileId) + "/share HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_file_request(req);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("token"));
    REQUIRE(j.contains("expires_at"));
    REQUIRE(j.contains("file_id"));
    REQUIRE(j["file_id"].get<int>() == fileId);
    REQUIRE(j["token"].get<std::string>().size() == 64); // 32 bytes = 64 hex chars
}

TEST_CASE("File: download via share token returns file content", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "Shared file download content";
    int fileId = uploadTestFile("shared_dl.txt", fileContent);
    REQUIRE(fileId > 0);

    // Create share link
    std::string shareBody = R"({"expires_in_hours": 1})";
    std::string shareReq = "POST /api/v1/files/" + std::to_string(fileId) + "/share HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(shareBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + shareBody;

    std::string shareResp = send_file_request(shareReq);
    REQUIRE(get_response_status(shareResp) == 200);
    auto shareJson = forge::Json::parse(get_response_body(shareResp));
    std::string token = shareJson["token"].get<std::string>();

    // Download via share token (no auth needed)
    std::string dlReq = "GET /api/v1/files/shared/" + token + " HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 200);
    REQUIRE(get_response_body(dlResp) == fileContent);
}

TEST_CASE("File: download via expired share token returns 404", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "Expiry test content";
    int fileId = uploadTestFile("expired_share.txt", fileContent);
    REQUIRE(fileId > 0);

    // Create share link with 1 hour, then manually expire it in DB
    std::string shareBody = R"({"expires_in_hours": 1})";
    std::string shareReq = "POST /api/v1/files/" + std::to_string(fileId) + "/share HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(shareBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + shareBody;

    std::string shareResp = send_file_request(shareReq);
    REQUIRE(get_response_status(shareResp) == 200);
    auto shareJson = forge::Json::parse(get_response_body(shareResp));
    std::string token = shareJson["token"].get<std::string>();

    // Expire the token in DB (the table keeps only its SHA-256, migration 037)
    g_file_fixture->testDb->execute(
        "UPDATE share_links SET expires_at = NOW() - interval '1 hour' WHERE token = $1",
        {forge::Crypto::sha256Hex(token)});

    // Attempt download
    std::string dlReq = "GET /api/v1/files/shared/" + token + " HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 404);
}

TEST_CASE("File: download via invalid share token returns 404", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }

    std::string dlReq = "GET /api/v1/files/shared/nonexistenttoken123 HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 404);
}

TEST_CASE("File: download via share token with Range header returns 206", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent = "0123456789ABCDEF"; // 16 bytes
    int fileId = uploadTestFile("shared_range.txt", fileContent);
    REQUIRE(fileId > 0);

    // Create share link
    std::string shareBody = R"({"expires_in_hours": 1})";
    std::string shareReq = "POST /api/v1/files/" + std::to_string(fileId) + "/share HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(shareBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + shareBody;

    std::string shareResp = send_file_request(shareReq);
    REQUIRE(get_response_status(shareResp) == 200);
    auto shareJson = forge::Json::parse(get_response_body(shareResp));
    std::string token = shareJson["token"].get<std::string>();

    // Download via share token with Range header (no auth needed)
    std::string dlReq = "GET /api/v1/files/shared/" + token + " HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Range: bytes=0-4\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_file_request(dlReq);
    REQUIRE(get_response_status(dlResp) == 206);
    REQUIRE(get_response_body(dlResp) == "01234");
    REQUIRE(get_response_header(dlResp, "Content-Range") == "bytes 0-4/16");
}

TEST_CASE("File: upload with malicious filename gets sanitized", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string boundary = "FileBoundary12345";
    std::string body = buildMultipartBody(boundary, "file", "../../etc/passwd", "text/plain", "malicious");

    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_file_request(req);
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    std::string savedName = j["filename"].get<std::string>();
    // Should not contain path traversal
    REQUIRE(savedName.find("..") == std::string::npos);
    REQUIRE(savedName.find('/') == std::string::npos);
}

// ─── Helper: send JSON request ──────────────────────────────

static std::string sendJson(const std::string& method, const std::string& path,
                             const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\n"
               "Content-Length: " + std::to_string(body.size()) + "\r\n";
    }
    req += "Connection: close\r\n\r\n";
    if (!body.empty()) req += body;
    return send_file_request(req);
}

// ─── Folder integration tests ───────────────────────────────

TEST_CASE("Folder: create folder returns 201", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    auto resp = sendJson("POST", "/api/v1/folders", R"({"name":"Test Folder"})");
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("id"));
    REQUIRE(j["name"].get<std::string>() == "Test Folder");
    REQUIRE(j["parent_folder_id"].is_null());
}

TEST_CASE("Folder: create subfolder returns 201", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create parent
    auto parentResp = sendJson("POST", "/api/v1/folders", R"({"name":"Parent"})");
    REQUIRE(get_response_status(parentResp) == 201);
    auto parentJ = forge::Json::parse(get_response_body(parentResp));
    int parentId = parentJ["id"].get<int>();

    // Create child
    auto childResp = sendJson("POST", "/api/v1/folders",
        R"({"name":"Child","parent_folder_id":)" + std::to_string(parentId) + "}");
    REQUIRE(get_response_status(childResp) == 201);

    auto childJ = forge::Json::parse(get_response_body(childResp));
    REQUIRE(childJ["parent_folder_id"].get<int>() == parentId);
}

TEST_CASE("Folder: list root folders", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    auto resp = sendJson("GET", "/api/v1/folders");
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("folders"));
    REQUIRE(j["folders"].is_array());
}

TEST_CASE("Folder: get folder with breadcrumbs and contents", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create folder
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Browse Me"})");
    REQUIRE(get_response_status(createResp) == 201);
    auto createJ = forge::Json::parse(get_response_body(createResp));
    int folderId = createJ["id"].get<int>();

    // Get folder contents
    auto resp = sendJson("GET", "/api/v1/folders/" + std::to_string(folderId));
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("folder"));
    REQUIRE(j.contains("breadcrumbs"));
    REQUIRE(j.contains("subfolders"));
    REQUIRE(j.contains("files"));
    REQUIRE(j.contains("has_more"));
    REQUIRE(j["breadcrumbs"].is_array());
    REQUIRE(j["breadcrumbs"].size() >= 1);
    REQUIRE(j["breadcrumbs"][0]["name"].get<std::string>() == "Browse Me");
}

TEST_CASE("Folder: upload file to folder, list by folder_id", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create folder
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Upload Target"})");
    REQUIRE(get_response_status(createResp) == 201);
    auto createJ = forge::Json::parse(get_response_body(createResp));
    int folderId = createJ["id"].get<int>();

    // Upload file to folder
    std::string boundary = "FolderUpBoundary";
    std::string fileContent = "file in folder content";
    std::string body = "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
        std::to_string(folderId) + "\r\n"
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"infolder.txt\"\r\n"
        "Content-Type: text/plain\r\n\r\n" +
        fileContent + "\r\n"
        "--" + boundary + "--\r\n";

    std::string uploadReq = "POST /api/v1/files/upload HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n\r\n" + body;

    auto uploadResp = send_file_request(uploadReq);
    REQUIRE(get_response_status(uploadResp) == 201);
    auto uploadJ = forge::Json::parse(get_response_body(uploadResp));
    REQUIRE(uploadJ["folder_id"].get<int>() == folderId);

    // List files in that folder
    auto listResp = sendJson("GET", "/api/v1/files?folder_id=" + std::to_string(folderId));
    REQUIRE(get_response_status(listResp) == 200);
    auto listJ = forge::Json::parse(get_response_body(listResp));
    REQUIRE(listJ["files"].size() >= 1);

    // List root files should NOT include the file
    auto rootResp = sendJson("GET", "/api/v1/files?folder_id=0");
    REQUIRE(get_response_status(rootResp) == 200);
    auto rootJ = forge::Json::parse(get_response_body(rootResp));
    bool found = false;
    for (const auto& f : rootJ["files"]) {
        if (f["id"].get<int>() == uploadJ["id"].get<int>()) found = true;
    }
    REQUIRE_FALSE(found);
}

TEST_CASE("Folder: rename folder", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Old Name"})");
    REQUIRE(get_response_status(createResp) == 201);
    auto createJ = forge::Json::parse(get_response_body(createResp));
    int folderId = createJ["id"].get<int>();

    auto renameResp = sendJson("PUT", "/api/v1/folders/" + std::to_string(folderId),
        R"({"name":"New Name"})");
    REQUIRE(get_response_status(renameResp) == 200);
    auto renameJ = forge::Json::parse(get_response_body(renameResp));
    REQUIRE(renameJ["name"].get<std::string>() == "New Name");
}

TEST_CASE("Folder: move folder rejects circular reference", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create parent
    auto parentResp = sendJson("POST", "/api/v1/folders", R"({"name":"Circ Parent"})");
    REQUIRE(get_response_status(parentResp) == 201);
    int parentId = forge::Json::parse(get_response_body(parentResp))["id"].get<int>();

    // Create child under parent
    auto childResp = sendJson("POST", "/api/v1/folders",
        R"({"name":"Circ Child","parent_folder_id":)" + std::to_string(parentId) + "}");
    REQUIRE(get_response_status(childResp) == 201);
    int childId = forge::Json::parse(get_response_body(childResp))["id"].get<int>();

    // Try to move parent under child → should fail
    auto moveResp = sendJson("PUT", "/api/v1/folders/" + std::to_string(parentId),
        R"({"parent_folder_id":)" + std::to_string(childId) + "}");
    REQUIRE(get_response_status(moveResp) == 400);
    auto errJ = forge::Json::parse(get_response_body(moveResp));
    REQUIRE(errJ["error"].get<std::string>().find("descendant") != std::string::npos);
}

TEST_CASE("Folder: delete folder cascades files", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create folder
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Delete Me"})");
    REQUIRE(get_response_status(createResp) == 201);
    int folderId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // Upload file into folder
    std::string boundary = "DelFolderBoundary";
    std::string body = "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
        std::to_string(folderId) + "\r\n"
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"cascade.txt\"\r\n"
        "Content-Type: text/plain\r\n\r\n"
        "cascade content\r\n"
        "--" + boundary + "--\r\n";

    std::string uploadReq = "POST /api/v1/files/upload HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n\r\n" + body;

    auto uploadResp = send_file_request(uploadReq);
    REQUIRE(get_response_status(uploadResp) == 201);
    int fileId = forge::Json::parse(get_response_body(uploadResp))["id"].get<int>();

    // Delete folder
    auto delResp = sendJson("DELETE", "/api/v1/folders/" + std::to_string(folderId));
    REQUIRE(get_response_status(delResp) == 204);

    // Folder should be gone
    auto getResp = sendJson("GET", "/api/v1/folders/" + std::to_string(folderId));
    REQUIRE(get_response_status(getResp) == 404);

    // File should be gone too
    auto fileResp = sendJson("GET", "/api/v1/files/" + std::to_string(fileId));
    REQUIRE(get_response_status(fileResp) == 404);
}

TEST_CASE("Folder: move file between folders", "[folder_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create two folders
    auto f1Resp = sendJson("POST", "/api/v1/folders", R"({"name":"Src Folder"})");
    REQUIRE(get_response_status(f1Resp) == 201);
    int srcId = forge::Json::parse(get_response_body(f1Resp))["id"].get<int>();

    auto f2Resp = sendJson("POST", "/api/v1/folders", R"({"name":"Dst Folder"})");
    REQUIRE(get_response_status(f2Resp) == 201);
    int dstId = forge::Json::parse(get_response_body(f2Resp))["id"].get<int>();

    // Upload file to src
    std::string boundary = "MoveBoundary";
    std::string body = "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
        std::to_string(srcId) + "\r\n"
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"moveable.txt\"\r\n"
        "Content-Type: text/plain\r\n\r\n"
        "move me\r\n"
        "--" + boundary + "--\r\n";

    std::string uploadReq = "POST /api/v1/files/upload HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                            "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                            "Content-Length: " + std::to_string(body.size()) + "\r\n"
                            "Connection: close\r\n\r\n" + body;

    auto uploadResp = send_file_request(uploadReq);
    REQUIRE(get_response_status(uploadResp) == 201);
    int fileId = forge::Json::parse(get_response_body(uploadResp))["id"].get<int>();

    // Move file to dst
    auto moveResp = sendJson("PATCH", "/api/v1/files/" + std::to_string(fileId),
        R"({"folder_id":)" + std::to_string(dstId) + "}");
    REQUIRE(get_response_status(moveResp) == 200);
    auto moveJ = forge::Json::parse(get_response_body(moveResp));
    REQUIRE(moveJ["folder_id"].get<int>() == dstId);

    // Move to root
    auto rootResp = sendJson("PATCH", "/api/v1/files/" + std::to_string(fileId),
        R"({"folder_id":null})");
    REQUIRE(get_response_status(rootResp) == 200);
    auto rootJ = forge::Json::parse(get_response_body(rootResp));
    REQUIRE(rootJ["folder_id"].is_null());
}

// ─── Helper: send JSON request as specific user ─────────────

static std::string sendJsonAs(const std::string& token, const std::string& method,
                               const std::string& path, const std::string& body = "") {
    std::string req = method + " " + path + " HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n";
    if (!body.empty()) {
        req += "Content-Type: application/json\r\n"
               "Content-Length: " + std::to_string(body.size()) + "\r\n";
    }
    req += "Connection: close\r\n\r\n";
    if (!body.empty()) req += body;
    return send_file_request(req);
}

// Helper: create second test user and return access token
static std::string createSecondUser() {
    std::string hash = forge::Crypto::hashPassword("FilePass123!");
    // Clean up old user if exists
    g_file_fixture->testDb->executeRaw("DELETE FROM folder_permissions WHERE user_id IN (SELECT id FROM users WHERE username = '_filetest_user2')");
    g_file_fixture->testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username = '_filetest_user2')");
    g_file_fixture->testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username = '_filetest_user2')");
    g_file_fixture->testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username = '_filetest_user2')");
    g_file_fixture->testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username = '_filetest_user2')");
    g_file_fixture->testDb->executeRaw("DELETE FROM users WHERE username = '_filetest_user2'");

    g_file_fixture->testDb->execute(
        "INSERT INTO users (username, email, password_hash, role) "
        "VALUES ('_filetest_user2', '_filetest_user2@test.com', $1, 'member')",
        {hash});

    std::string loginBody = R"({"username_or_email":"_filetest_user2","password":"FilePass123!"})";
    std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                           "Host: localhost\r\n"
                           "Content-Type: application/json\r\n"
                           "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                           "Connection: close\r\n"
                           "\r\n" + loginBody;
    std::string loginResp = send_file_request(loginReq);
    if (get_response_status(loginResp) == 200) {
        auto j = forge::Json::parse(get_response_body(loginResp));
        return j["access_token"].get<std::string>();
    }
    return "";
}

namespace {

void expectError(const std::string& resp, const forge::HttpResponse& expected) {
    INFO("response: " << resp.substr(0, 300));
    CHECK(get_response_status(resp) == expected.statusCode);
    CHECK(get_response_body(resp) == expected.body);
}

std::string uploadAs(const std::string& token, int folderId, const std::string& filename) {
    std::string boundary = "ErrBoundary";
    std::string body = "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
        std::to_string(folderId) + "\r\n"
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"file\"; filename=\"" + filename + "\"\r\n"
        "Content-Type: text/plain\r\n\r\n"
        "hello\r\n"
        "--" + boundary + "--\r\n";
    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + token + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n\r\n" + body;
    return send_file_request(req);
}

} // namespace

// ─── Folder sharing integration tests ──────────────────────

TEST_CASE("Sharing: share folder appears in target user root listing", "[sharing_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string token2 = createSecondUser();
    REQUIRE_FALSE(token2.empty());

    // User1 creates a folder
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Shared Folder"})");
    REQUIRE(get_response_status(createResp) == 201);
    auto createJ = forge::Json::parse(get_response_body(createResp));
    int folderId = createJ["id"].get<int>();

    // Get user2's id
    auto user2Row = g_file_fixture->testDb->queryOne(
        "SELECT id FROM users WHERE username = '_filetest_user2'");
    REQUIRE(user2Row.has_value());
    int user2Id = user2Row->getInt("id");

    // User1 shares folder with user2
    auto shareResp = sendJson("POST", "/api/v1/folders/" + std::to_string(folderId) + "/share",
        R"({"user_id":)" + std::to_string(user2Id) + R"(,"permission":"edit"})");
    REQUIRE(get_response_status(shareResp) == 200);

    auto shareJ = forge::Json::parse(get_response_body(shareResp));
    REQUIRE(shareJ["permission_level"].get<std::string>() == "edit");
    REQUIRE(shareJ["user_id"].get<int>() == user2Id);

    // User2 lists root folders — shared folder should appear in "shared" key
    auto listResp = sendJsonAs(token2, "GET", "/api/v1/folders");
    REQUIRE(get_response_status(listResp) == 200);
    auto listJ = forge::Json::parse(get_response_body(listResp));
    REQUIRE(listJ.contains("shared"));
    REQUIRE(listJ["shared"].is_array());

    bool foundShared = false;
    for (const auto& sf : listJ["shared"]) {
        if (sf["id"].get<int>() == folderId) {
            foundShared = true;
            REQUIRE(sf["permission_level"].get<std::string>() == "edit");
        }
    }
    REQUIRE(foundShared);
}

TEST_CASE("Sharing: view permission allows browsing, blocks upload", "[sharing_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string token2 = createSecondUser();
    REQUIRE_FALSE(token2.empty());

    // User1 creates folder
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"View Only"})");
    REQUIRE(get_response_status(createResp) == 201);
    int folderId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // Get user2 id
    auto user2Row = g_file_fixture->testDb->queryOne("SELECT id FROM users WHERE username = '_filetest_user2'");
    int user2Id = user2Row->getInt("id");

    // Share with view permission
    auto shareResp = sendJson("POST", "/api/v1/folders/" + std::to_string(folderId) + "/share",
        R"({"user_id":)" + std::to_string(user2Id) + R"(,"permission":"view"})");
    REQUIRE(get_response_status(shareResp) == 200);

    // User2 can browse the folder
    auto browseResp = sendJsonAs(token2, "GET", "/api/v1/folders/" + std::to_string(folderId));
    REQUIRE(get_response_status(browseResp) == 200);

    // User2 cannot create subfolder (requires edit)
    auto subResp = sendJsonAs(token2, "POST", "/api/v1/folders",
        R"({"name":"Should Fail","parent_folder_id":)" + std::to_string(folderId) + "}");
    REQUIRE(get_response_status(subResp) == 403);

    // ...or upload into it
    REQUIRE(get_response_status(uploadAs(token2, folderId, "view-only.txt")) == 403);
}

TEST_CASE("Sharing: admin permission allows sharing", "[sharing_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // User1 creates folder
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Admin Share Test"})");
    REQUIRE(get_response_status(createResp) == 201);
    int folderId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    // Get folder shares
    auto sharesResp = sendJson("GET", "/api/v1/folders/" + std::to_string(folderId) + "/shares");
    REQUIRE(get_response_status(sharesResp) == 200);
    auto sharesJ = forge::Json::parse(get_response_body(sharesResp));
    REQUIRE(sharesJ.contains("owner_id"));
    REQUIRE(sharesJ.contains("shares"));
}

TEST_CASE("Sharing: remove share revokes access", "[sharing_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string token2 = createSecondUser();
    REQUIRE_FALSE(token2.empty());

    // User1 creates folder and shares with user2
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"Revoke Test"})");
    REQUIRE(get_response_status(createResp) == 201);
    int folderId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto user2Row = g_file_fixture->testDb->queryOne("SELECT id FROM users WHERE username = '_filetest_user2'");
    int user2Id = user2Row->getInt("id");

    sendJson("POST", "/api/v1/folders/" + std::to_string(folderId) + "/share",
        R"({"user_id":)" + std::to_string(user2Id) + R"(,"permission":"view"})");

    // User2 can access
    auto accessResp = sendJsonAs(token2, "GET", "/api/v1/folders/" + std::to_string(folderId));
    REQUIRE(get_response_status(accessResp) == 200);

    // User1 removes share
    auto removeResp = sendJson("DELETE", "/api/v1/folders/" + std::to_string(folderId) + "/share/" + std::to_string(user2Id));
    REQUIRE(get_response_status(removeResp) == 204);

    // User2 can no longer access
    auto deniedResp = sendJsonAs(token2, "GET", "/api/v1/folders/" + std::to_string(folderId));
    REQUIRE(get_response_status(deniedResp) == 404);
}

TEST_CASE("Sharing: non-admin cannot share", "[sharing_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string token2 = createSecondUser();
    REQUIRE_FALSE(token2.empty());

    // User1 creates folder and shares with user2 as edit (not admin)
    auto createResp = sendJson("POST", "/api/v1/folders", R"({"name":"No Admin Share"})");
    REQUIRE(get_response_status(createResp) == 201);
    int folderId = forge::Json::parse(get_response_body(createResp))["id"].get<int>();

    auto user2Row = g_file_fixture->testDb->queryOne("SELECT id FROM users WHERE username = '_filetest_user2'");
    int user2Id = user2Row->getInt("id");

    sendJson("POST", "/api/v1/folders/" + std::to_string(folderId) + "/share",
        R"({"user_id":)" + std::to_string(user2Id) + R"(,"permission":"edit"})");

    // User2 (edit-only) tries to share → should be denied
    auto shareResp = sendJsonAs(token2, "POST", "/api/v1/folders/" + std::to_string(folderId) + "/share",
        R"({"user_id":1,"permission":"view"})");
    REQUIRE(get_response_status(shareResp) == 403);
}

// ─── Versioning integration tests ──────────────────────────

TEST_CASE("Versioning: upload same filename creates version chain", "[versioning_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create a folder for clean version testing
    auto folderResp = sendJson("POST", "/api/v1/folders", R"({"name":"Version Folder"})");
    REQUIRE(get_response_status(folderResp) == 201);
    int folderId = forge::Json::parse(get_response_body(folderResp))["id"].get<int>();

    // Upload first version
    std::string boundary = "VersionBoundary";
    auto uploadFile = [&](const std::string& content) {
        std::string body = "--" + boundary + "\r\n"
            "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
            std::to_string(folderId) + "\r\n"
            "--" + boundary + "\r\n"
            "Content-Disposition: form-data; name=\"file\"; filename=\"versioned.txt\"\r\n"
            "Content-Type: text/plain\r\n\r\n" +
            content + "\r\n"
            "--" + boundary + "--\r\n";

        std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                          "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n\r\n" + body;
        return send_file_request(req);
    };

    auto resp1 = uploadFile("version 1 content");
    REQUIRE(get_response_status(resp1) == 201);
    auto j1 = forge::Json::parse(get_response_body(resp1));
    int file1Id = j1["id"].get<int>();
    REQUIRE(j1["parent_version_id"].is_null());

    auto resp2 = uploadFile("version 2 content - different");
    REQUIRE(get_response_status(resp2) == 201);
    auto j2 = forge::Json::parse(get_response_body(resp2));
    int file2Id = j2["id"].get<int>();
    REQUIRE(j2["parent_version_id"].get<int>() == file1Id);

    // Upload third version
    auto resp3 = uploadFile("version 3 content - even more different");
    REQUIRE(get_response_status(resp3) == 201);
    auto j3 = forge::Json::parse(get_response_body(resp3));
    // parent_version_id should point to the newest existing version (file2)
    REQUIRE(j3["parent_version_id"].get<int>() == file2Id);
}

TEST_CASE("Versioning: get version history returns correct entries", "[versioning_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create folder
    auto folderResp = sendJson("POST", "/api/v1/folders", R"({"name":"History Folder"})");
    REQUIRE(get_response_status(folderResp) == 201);
    int folderId = forge::Json::parse(get_response_body(folderResp))["id"].get<int>();

    // Upload two versions
    std::string boundary = "HistBoundary";
    auto uploadFile = [&](const std::string& content) {
        std::string body = "--" + boundary + "\r\n"
            "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
            std::to_string(folderId) + "\r\n"
            "--" + boundary + "\r\n"
            "Content-Disposition: form-data; name=\"file\"; filename=\"history.txt\"\r\n"
            "Content-Type: text/plain\r\n\r\n" +
            content + "\r\n"
            "--" + boundary + "--\r\n";

        std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                          "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n\r\n" + body;
        return send_file_request(req);
    };

    auto r1 = uploadFile("hist v1");
    REQUIRE(get_response_status(r1) == 201);
    int file1Id = forge::Json::parse(get_response_body(r1))["id"].get<int>();

    auto r2 = uploadFile("hist v2");
    REQUIRE(get_response_status(r2) == 201);
    int file2Id = forge::Json::parse(get_response_body(r2))["id"].get<int>();

    // Get version history
    auto histResp = sendJson("GET", "/api/v1/files/" + std::to_string(file2Id) + "/versions");
    REQUIRE(get_response_status(histResp) == 200);
    auto histJ = forge::Json::parse(get_response_body(histResp));
    REQUIRE(histJ.contains("versions"));
    REQUIRE(histJ["versions"].size() == 2);

    // First entry should be current (newest)
    REQUIRE(histJ["versions"][0]["is_current"].get<bool>() == true);
    REQUIRE(histJ["versions"][0]["id"].get<int>() == file2Id);
    REQUIRE(histJ["versions"][1]["is_current"].get<bool>() == false);
    REQUIRE(histJ["versions"][1]["id"].get<int>() == file1Id);
}

TEST_CASE("Versioning: restore creates new head version", "[versioning_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Create folder
    auto folderResp = sendJson("POST", "/api/v1/folders", R"({"name":"Restore Folder"})");
    REQUIRE(get_response_status(folderResp) == 201);
    int folderId = forge::Json::parse(get_response_body(folderResp))["id"].get<int>();

    // Upload two versions
    std::string boundary = "RestoreBoundary";
    auto uploadFile = [&](const std::string& content) {
        std::string body = "--" + boundary + "\r\n"
            "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n" +
            std::to_string(folderId) + "\r\n"
            "--" + boundary + "\r\n"
            "Content-Disposition: form-data; name=\"file\"; filename=\"restore.txt\"\r\n"
            "Content-Type: text/plain\r\n\r\n" +
            content + "\r\n"
            "--" + boundary + "--\r\n";

        std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                          "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n\r\n" + body;
        return send_file_request(req);
    };

    auto r1 = uploadFile("restore v1");
    REQUIRE(get_response_status(r1) == 201);
    int file1Id = forge::Json::parse(get_response_body(r1))["id"].get<int>();

    auto r2 = uploadFile("restore v2");
    REQUIRE(get_response_status(r2) == 201);
    int file2Id = forge::Json::parse(get_response_body(r2))["id"].get<int>();

    // Restore file1 (old version)
    auto restoreResp = sendJson("POST", "/api/v1/files/" + std::to_string(file1Id) + "/restore");
    REQUIRE(get_response_status(restoreResp) == 201);
    auto restoreJ = forge::Json::parse(get_response_body(restoreResp));
    int restoredId = restoreJ["id"].get<int>();

    // Restored version should be new (different id from both)
    REQUIRE(restoredId != file1Id);
    REQUIRE(restoredId != file2Id);
    // parent_version_id should point to file2 (the head at time of restore)
    REQUIRE(restoreJ["parent_version_id"].get<int>() == file2Id);

    // Version history should now have 3 entries
    auto histResp = sendJson("GET", "/api/v1/files/" + std::to_string(restoredId) + "/versions");
    REQUIRE(get_response_status(histResp) == 200);
    auto histJ = forge::Json::parse(get_response_body(histResp));
    REQUIRE(histJ["versions"].size() == 3);
}

TEST_CASE("Versioning: dedup shares disk path for identical content", "[versioning_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Upload identical content twice with different names
    std::string content = "identical dedup content for test";
    int id1 = uploadTestFile("dedup_a.txt", content);
    REQUIRE(id1 > 0);
    int id2 = uploadTestFile("dedup_b.txt", content);
    REQUIRE(id2 > 0);

    // Both should exist as different DB records
    REQUIRE(id1 != id2);

    // Both should share the same disk path (check via DB)
    auto row1 = g_file_fixture->testDb->queryOne(
        "SELECT filepath FROM files WHERE id = $1", {std::to_string(id1)});
    auto row2 = g_file_fixture->testDb->queryOne(
        "SELECT filepath FROM files WHERE id = $1", {std::to_string(id2)});
    REQUIRE(row1.has_value());
    REQUIRE(row2.has_value());
    REQUIRE(row1->get("filepath") == row2->get("filepath"));
}

// ─── User search integration test ──────────────────────────

TEST_CASE("User search: returns matching users", "[sharing_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    // Ensure second user exists
    createSecondUser();

    auto resp = sendJson("GET", "/api/v1/users/search?q=_filetest");
    REQUIRE(get_response_status(resp) == 200);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.is_array());
    // Should find user2 but not self (user1)
    bool foundUser2 = false;
    bool foundUser1 = false;
    for (const auto& u : j) {
        if (u["username"].get<std::string>() == "_filetest_user2") foundUser2 = true;
        if (u["username"].get<std::string>() == "_filetest_user") foundUser1 = true;
    }
    REQUIRE(foundUser2);
    REQUIRE_FALSE(foundUser1);
}

// ─── Error contract (status + body) ─────────────────────────
// Pins the exact status and body of each file/folder error path, so a change
// to what clients see has to be made here on purpose.

TEST_CASE("File API: error responses keep their status and body", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());
    using forge::HttpResponse;

    const std::string missing = "999999999";

    SECTION("files") {
        expectError(sendJson("GET", "/api/v1/files/" + missing), HttpResponse::notFound("File not found"));
        expectError(sendJson("GET", "/api/v1/files/" + missing + "/download"),
                    HttpResponse::notFound("File not found"));
        expectError(sendJson("DELETE", "/api/v1/files/" + missing), HttpResponse::notFound("File not found"));
        expectError(sendJson("POST", "/api/v1/files/" + missing + "/share"),
                    HttpResponse::notFound("File not found"));
        expectError(sendJson("GET", "/api/v1/files/shared/doesnotexist"),
                    HttpResponse::notFound("Share link not found or expired"));
        expectError(sendJson("PATCH", "/api/v1/files/" + missing, R"({"folder_id":null})"),
                    HttpResponse::notFound("File not found"));
        expectError(sendJson("PATCH", "/api/v1/files/" + missing, R"({"folder_id":)" + missing + "}"),
                    HttpResponse::notFound("File not found"));
        expectError(sendJson("GET", "/api/v1/files/" + missing + "/versions"),
                    HttpResponse::notFound("File not found"));
        expectError(sendJson("POST", "/api/v1/files/" + missing + "/restore"),
                    HttpResponse::notFound("File not found"));
    }

    SECTION("folders") {
        expectError(sendJson("GET", "/api/v1/folders/" + missing), HttpResponse::notFound("Folder not found"));
        expectError(sendJson("PUT", "/api/v1/folders/" + missing, R"({"name":"x"})"),
                    HttpResponse::notFound("Folder not found"));
        expectError(sendJson("DELETE", "/api/v1/folders/" + missing),
                    HttpResponse::notFound("Folder not found"));
        // No edit permission on the parent (here: it does not exist).
        expectError(sendJson("POST", "/api/v1/folders",
                             R"({"name":"orphan","parent_folder_id":)" + missing + "}"),
                    HttpResponse::forbidden("Permission denied"));

        auto created = sendJson("POST", "/api/v1/folders", R"({"name":"Err Contract"})");
        REQUIRE(get_response_status(created) == 201);
        std::string id = std::to_string(forge::Json::parse(get_response_body(created))["id"].get<int>());

        expectError(sendJson("PUT", "/api/v1/folders/" + id, R"({"parent_folder_id":)" + id + "}"),
                    HttpResponse::badRequest("Cannot move folder into itself"));
        expectError(sendJson("PUT", "/api/v1/folders/" + id, R"({"parent_folder_id":)" + missing + "}"),
                    HttpResponse::notFound("Folder not found"));
        expectError(sendJson("POST", "/api/v1/folders/" + id + "/share",
                             R"({"user_id":)" + missing + R"(,"permission":"view"})"),
                    HttpResponse::notFound("User not found"));
        expectError(sendJson("DELETE", "/api/v1/folders/" + id + "/share/" + missing),
                    HttpResponse::notFound("Share not found"));
        expectError(sendJson("GET", "/api/v1/folders/" + missing + "/shares"), HttpResponse::forbidden());

        auto me = g_file_fixture->testDb->queryOne("SELECT id FROM users WHERE username = '_filetest_user'");
        REQUIRE(me.has_value());
        std::string myId = std::to_string(me->getInt("id"));
        expectError(sendJson("POST", "/api/v1/folders/" + id + "/share",
                             R"({"user_id":)" + myId + R"(,"permission":"view"})"),
                    HttpResponse::badRequest("Cannot share folder with yourself"));

        std::string token2 = createSecondUser();
        REQUIRE_FALSE(token2.empty());
        auto u2 = g_file_fixture->testDb->queryOne("SELECT id FROM users WHERE username = '_filetest_user2'");
        REQUIRE(u2.has_value());
        std::string u2Id = std::to_string(u2->getInt("id"));
        expectError(sendJson("POST", "/api/v1/folders/" + id + "/share",
                             R"({"user_id":)" + u2Id + R"(,"permission":"owner"})"),
                    HttpResponse::badRequest("Invalid permission level"));

        // A stranger to the folder.
        expectError(sendJsonAs(token2, "POST", "/api/v1/folders/" + id + "/share",
                               R"({"user_id":)" + myId + R"(,"permission":"view"})"),
                    HttpResponse::forbidden());
        expectError(sendJsonAs(token2, "PUT", "/api/v1/folders/" + id + "/permissions",
                               R"({"user_id":)" + myId + R"(,"permission":"view"})"),
                    HttpResponse::forbidden());
        expectError(sendJsonAs(token2, "DELETE", "/api/v1/folders/" + id + "/share/" + myId),
                    HttpResponse::forbidden());
        expectError(sendJsonAs(token2, "GET", "/api/v1/folders/" + id + "/shares"), HttpResponse::forbidden());
        // Uploading into a folder without edit permission.
        expectError(uploadAs(token2, std::stoi(id), "nope.txt"), HttpResponse::forbidden("Permission denied"));
    }

    SECTION("chunked uploads") {
        expectError(sendJson("POST", "/api/v1/files/upload/init", R"({"filename":"a.bin","total_size":0})"),
                    HttpResponse::badRequest("total_size must be positive"));
        expectError(sendJson("POST", "/api/v1/files/upload/init",
                             R"({"filename":"a.bin","total_size":20000000000})"),
                    HttpResponse::payloadTooLarge("Upload exceeds max_upload_bytes"));
        expectError(sendJson("GET", "/api/v1/files/upload/nosuchupload/status"),
                    HttpResponse::notFound("Upload not found"));
        expectError(sendJson("POST", "/api/v1/files/upload/nosuchupload/complete"),
                    HttpResponse::notFound("Upload not found"));

        std::string chunkReq = "POST /api/v1/files/upload/nosuchupload/chunk HTTP/1.1\r\n"
                               "Host: localhost\r\n"
                               "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                               "X-Chunk-Index: 0\r\n"
                               "Content-Type: application/octet-stream\r\n"
                               "Content-Length: 3\r\n"
                               "Connection: close\r\n\r\nabc";
        expectError(send_file_request(chunkReq), HttpResponse::notFound("Upload not found"));

        auto init = sendJson("POST", "/api/v1/files/upload/init", R"({"filename":"b.bin","total_size":10})");
        REQUIRE(get_response_status(init) == 201);
        std::string uploadId = forge::Json::parse(get_response_body(init))["upload_id"].get<std::string>();
        expectError(sendJson("POST", "/api/v1/files/upload/" + uploadId + "/complete"),
                    HttpResponse::badRequest("Missing chunks: received 0 of 1"));
    }
}

TEST_CASE("File: download sends an ETag and answers a repeat with 304",
          "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string content(100 * 1024, 'e');  // streaming path (> 64 KB)
    int fileId = uploadLargeFile("etag_dl.bin", content);
    REQUIRE(fileId > 0);

    const std::string base = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                             "Host: localhost\r\n"
                             "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n";
    std::string first = sendLargeFileRequest(base + "Connection: close\r\n\r\n");
    REQUIRE(get_response_status(first) == 200);
    auto at = first.find("ETag: ");
    REQUIRE(at != std::string::npos);
    auto eol = first.find("\r\n", at);
    std::string etag = first.substr(at + 6, eol - at - 6);
    REQUIRE(etag.size() > 2);
    REQUIRE(first.find("Cache-Control: private, no-cache") != std::string::npos);

    std::string again = sendLargeFileRequest(base + "If-None-Match: " + etag +
                                             "\r\nConnection: close\r\n\r\n");
    REQUIRE(get_response_status(again) == 304);
    REQUIRE(get_response_body(again).empty());

    // A stale tag still gets the file.
    std::string stale = sendLargeFileRequest(base + "If-None-Match: \"nope\"\r\nConnection: close\r\n\r\n");
    REQUIRE(get_response_status(stale) == 200);
    REQUIRE(get_response_body(stale).size() == content.size());
}

// Fix-list item 30: a single-shot upload streams to a temp file under storage_path and is
// moved into place; the bytes on download match, and no temp file is left behind.
TEST_CASE("File: large single-shot upload streams to disk intact", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    std::string fileContent;
    fileContent.reserve(9u * 1024u * 1024u);
    uint32_t x = 12345;
    while (fileContent.size() < 9u * 1024u * 1024u) {
        x = x * 1103515245u + 12345u;
        fileContent += static_cast<char>(x >> 24);
    }
    std::string boundary = "StreamBoundary777";
    std::string body =
        "--" + boundary + "\r\n"
        "Content-Disposition: form-data; name=\"folder_id\"\r\n\r\n0\r\n" +
        buildMultipartBody(boundary, "file", "stream.bin", "application/octet-stream", fileContent);

    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_file_request(req);
    REQUIRE(get_response_status(resp) == 201);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["size_bytes"].get<int64_t>() == static_cast<int64_t>(fileContent.size()));
    int id = j["id"].get<int>();

    std::string dl = send_file_request(
        "GET /api/v1/files/" + std::to_string(id) + "/download HTTP/1.1\r\n"
        "Host: localhost\r\n"
        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
        "Connection: close\r\n\r\n");
    REQUIRE(get_response_status(dl) == 200);
    CHECK(get_response_body(dl) == fileContent);

    auto spool = std::filesystem::path(FILE_STORAGE_PATH) / "tmp" / "uploads";
    int left = 0;
    std::error_code ec;
    for (auto& e : std::filesystem::directory_iterator(spool, ec)) { (void)e; left++; }
    CHECK(left == 0);
}

TEST_CASE("File: unauthenticated streamed upload leaves no temp file", "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }

    std::string boundary = "NoAuthBoundary";
    std::string body = buildMultipartBody(boundary, "file", "x.bin", "application/octet-stream",
                                          std::string(200000, 'z'));
    std::string req = "POST /api/v1/files/upload HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;
    std::string resp = send_file_request(req);
    CHECK(get_response_status(resp) == 401);

    // The server drops the temp file as it closes the connection, just after the reply.
    auto spool = std::filesystem::path(FILE_STORAGE_PATH) / "tmp" / "uploads";
    int left = -1;
    for (int tries = 0; tries < 50 && left != 0; ++tries) {
        if (tries) std::this_thread::sleep_for(std::chrono::milliseconds(20));
        left = 0;
        std::error_code ec;
        for (auto& e : std::filesystem::directory_iterator(spool, ec)) { (void)e; left++; }
    }
    CHECK(left == 0);
}

// ─── Round 3 (2026-12-15 debug pass) ────────────────────────

static std::string uploadReq(const std::string& filename, const std::string& data) {
    const std::string boundary = "Round3Boundary";
    std::string body = buildMultipartBody(boundary, "file", filename, "application/octet-stream", data);
    return "POST /api/v1/files/upload HTTP/1.1\r\n"
           "Host: localhost\r\n"
           "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
           "Content-Type: multipart/form-data; boundary=" + boundary + "\r\n"
           "Content-Length: " + std::to_string(body.size()) + "\r\n"
           "Connection: close\r\n"
           "\r\n" + body;
}

TEST_CASE("File: a UTF-8 name survives upload and download (E10)",
          "[file_integration][names]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    const std::string name = "\xC3\xA9t\xC3\xA9 \xF0\x9F\x98\x80.jpg";  // "été 😀.jpg"
    std::string resp = send_file_request(uploadReq(name, "utf8 name bytes"));
    REQUIRE(get_response_status(resp) == 201);
    auto j = forge::Json::parse(get_response_body(resp));
    CHECK(j["filename"].get<std::string>() == name);
    const int id = j["id"].get<int>();

    std::string dl = send_file_request(
        "GET /api/v1/files/" + std::to_string(id) + "/download HTTP/1.1\r\n"
        "Host: localhost\r\n"
        "Authorization: Bearer " + g_file_fixture->accessToken + "\r\n"
        "Connection: close\r\n\r\n");
    REQUIRE(get_response_status(dl) == 200);
    const std::string headers = dl.substr(0, dl.find("\r\n\r\n"));
    CHECK(headers.find("attachment; filename=\"_t_ _.jpg\"; "
                       "filename*=UTF-8''%C3%A9t%C3%A9%20%F0%9F%98%80.jpg") != std::string::npos);
    CHECK(get_response_body(dl) == "utf8 name bytes");

    // Invalid UTF-8 is refused with a reason, not stored mangled.
    std::string bad = send_file_request(uploadReq("caf\xE9.txt", "x"));
    CHECK(get_response_status(bad) == 400);
}

TEST_CASE("File: a simple upload that exactly fills the quota is accepted (E11)",
          "[file_integration]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureFileServer();
    if (!g_file_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_file_fixture->accessToken.empty());

    auto& db = *g_file_fixture->testDb;
    const std::string uid = std::to_string(g_file_fixture->userId);
    db.execute("DELETE FROM chunked_uploads WHERE owner_id = $1", {uid});
    const int64_t used = db.queryOne("SELECT storage_used_bytes FROM users WHERE id = $1",
                                     {uid})->getInt64("storage_used_bytes");
    const int64_t room = 4096;
    db.execute("UPDATE users SET storage_quota_bytes = $1 WHERE id = $2",
               {std::to_string(used + room), uid});

    // One byte over: refused. Exactly the room left: accepted. Then full: refused.
    CHECK(get_response_status(send_file_request(uploadReq("over.bin", std::string(room + 1, 'o'))))
          == 400);
    CHECK(get_response_status(send_file_request(uploadReq("exact.bin", std::string(room, 'e'))))
          == 201);
    CHECK(get_response_status(send_file_request(uploadReq("one.bin", "1"))) == 400);

    db.execute("UPDATE users SET storage_quota_bytes = 2147483648 WHERE id = $1", {uid});
}
