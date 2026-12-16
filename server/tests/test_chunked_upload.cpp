#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include "core/Server.h"
#include "db/Database.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Json.h"
#include "util/Logger.h"
#include "test_helpers.h"

using namespace forge::test;

// ─── Ensure Crypto is initialized ───────────────────────────

static const bool cryptoInitialized = [] {
    forge::Crypto::init();
    return true;
}();

// ─── Network helpers ────────────────────────────────────────

static const int CHUNK_TEST_PORT = 18941;
// Above the 15 MiB used by the multi-chunk tests, small enough to test the limit.
static const long long CHUNK_TEST_MAX_UPLOAD = 20LL * 1024 * 1024;

static std::string send_chunk_request(const std::string& request, int timeoutMs = 5000) {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return "";

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(CHUNK_TEST_PORT));
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (connect(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
        close(sock);
        return "";
    }

    // Loop to handle partial sends (important for large bodies like 5MB chunks)
    size_t totalSent = 0;
    while (totalSent < request.size()) {
        ssize_t sent = ::send(sock, request.data() + totalSent,
                              request.size() - totalSent, MSG_NOSIGNAL);
        if (sent < 0) {
            close(sock);
            return "";
        }
        totalSent += static_cast<size_t>(sent);
    }

    std::string response;
    char buf[65536];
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

static bool wait_for_chunk_server(int port, int maxWaitMs = 5000) {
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

// ─── Server Fixture ─────────────────────────────────────────

static const std::string CHUNK_STORAGE_PATH = "/tmp/forge_test_chunk_storage";

struct ChunkedUploadFixture {
    forge::Config dbConfig;
    std::unique_ptr<forge::Database> testDb;
    forge::Config serverConfig;
    std::unique_ptr<forge::Server> server;
    std::thread serverThread;
    bool ready = false;
    std::string accessToken;
    std::string accessToken2;
    int userId = 0;
    int userId2 = 0;

    ChunkedUploadFixture() {
        (void)cryptoInitialized;
        forge::Logger::setLevel(forge::Logger::Level::ERROR);

        dbConfig.set("db_connection", TEST_DB_CONN);
        dbConfig.set("db_pool_size", "2");
        testDb = std::make_unique<forge::Database>(dbConfig);

        // Clean up
        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM chunked_uploads WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_chunktest%'");

        // Create test users
        std::string hash = forge::Crypto::hashPassword("ChunkPass123!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_chunktest_user', '_chunktest_user@test.com', $1, 'member')",
            {hash});
        auto user = testDb->queryOne("SELECT id FROM users WHERE username = '_chunktest_user'");
        if (user) userId = user->getInt("id");

        std::string hash2 = forge::Crypto::hashPassword("ChunkPass456!");
        testDb->execute(
            "INSERT INTO users (username, email, password_hash, role) "
            "VALUES ('_chunktest_user2', '_chunktest_user2@test.com', $1, 'member')",
            {hash2});
        auto user2 = testDb->queryOne("SELECT id FROM users WHERE username = '_chunktest_user2'");
        if (user2) userId2 = user2->getInt("id");

        // Clean storage dir
        std::filesystem::remove_all(CHUNK_STORAGE_PATH);
        std::filesystem::create_directories(CHUNK_STORAGE_PATH);

        // Write server config
        {
            std::ofstream f("/tmp/forge_test_chunk_server.conf");
            f << "port=" << CHUNK_TEST_PORT << "\n";
            f << "listen_address=127.0.0.1\n";
            f << "connection_timeout_seconds=10\n";
            f << "max_connections=10\n";
            f << "frontend_dist_path=/tmp/forge_test_dist_chunk\n";
            f << "storage_path=" << CHUNK_STORAGE_PATH << "\n";
            f << "db_connection=" << TEST_DB_CONN << "\n";
            f << "db_pool_size=2\n";
            f << "jwt_secret=test_jwt_secret_chunk\n";
            f << "jwt_access_ttl_seconds=900\n";
            f << "jwt_refresh_ttl_seconds=604800\n";
            f << "migrations_path=/tmp/forge_no_migrations_chunk\n";
            f << "log_level=error\n";
            f << "general_rate_limit_max=10000\n";
            f << "general_rate_limit_refill=1000\n";
            f << "max_upload_bytes=" << CHUNK_TEST_MAX_UPLOAD << "\n";
        }

        std::filesystem::create_directories("/tmp/forge_test_dist_chunk");
        { std::ofstream f("/tmp/forge_test_dist_chunk/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_chunk");

        serverConfig = forge::Config::load("/tmp/forge_test_chunk_server.conf");
        server = std::make_unique<forge::Server>(serverConfig);
        serverThread = std::thread([this]() { server->run(); });

        ready = wait_for_chunk_server(CHUNK_TEST_PORT);

        if (ready) {
            // Login user 1
            std::string loginBody = R"({"username_or_email":"_chunktest_user","password":"ChunkPass123!"})";
            std::string loginReq = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                   "Host: localhost\r\n"
                                   "Content-Type: application/json\r\n"
                                   "Content-Length: " + std::to_string(loginBody.size()) + "\r\n"
                                   "Connection: close\r\n"
                                   "\r\n" + loginBody;
            std::string loginResp = send_chunk_request(loginReq);
            if (!loginResp.empty() && get_response_status(loginResp) == 200) {
                auto j = forge::Json::parse(get_response_body(loginResp));
                accessToken = j["access_token"].get<std::string>();
            }

            // Login user 2
            std::string loginBody2 = R"({"username_or_email":"_chunktest_user2","password":"ChunkPass456!"})";
            std::string loginReq2 = "POST /api/v1/auth/login HTTP/1.1\r\n"
                                    "Host: localhost\r\n"
                                    "Content-Type: application/json\r\n"
                                    "Content-Length: " + std::to_string(loginBody2.size()) + "\r\n"
                                    "Connection: close\r\n"
                                    "\r\n" + loginBody2;
            std::string loginResp2 = send_chunk_request(loginReq2);
            if (!loginResp2.empty() && get_response_status(loginResp2) == 200) {
                auto j2 = forge::Json::parse(get_response_body(loginResp2));
                accessToken2 = j2["access_token"].get<std::string>();
            }
        }
    }

    ~ChunkedUploadFixture() {
        server->shutdown();
        serverThread.join();

        testDb->executeRaw("DELETE FROM activity_log WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM files WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM chunked_uploads WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM folders WHERE owner_id IN (SELECT id FROM users WHERE username LIKE '_chunktest%')");
        testDb->executeRaw("DELETE FROM users WHERE username LIKE '_chunktest%'");

        std::filesystem::remove_all("/tmp/forge_test_dist_chunk");
        std::filesystem::remove_all("/tmp/forge_no_migrations_chunk");
        std::filesystem::remove_all(CHUNK_STORAGE_PATH);
        std::filesystem::remove("/tmp/forge_test_chunk_server.conf");

        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }

    // Helper: init a chunked upload, returns parsed JSON response
    forge::JsonValue initUpload(int64_t totalSize, const std::string& filename = "testfile.bin",
                                 const std::string& token = "") {
        const std::string& tok = token.empty() ? accessToken : token;
        forge::JsonValue body;
        body["filename"] = filename;
        body["total_size"] = totalSize;
        body["mime_type"] = "application/octet-stream";
        std::string bodyStr = body.dump();

        std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + tok + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(bodyStr.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + bodyStr;
        std::string resp = send_chunk_request(req);
        return forge::Json::parse(get_response_body(resp));
    }

    // Helper: init a chunked upload into a folder, returns the raw response
    std::string initUploadInFolder(int folderId, int64_t totalSize, const std::string& filename,
                                   const std::string& token) {
        forge::JsonValue body;
        body["filename"] = filename;
        body["total_size"] = totalSize;
        body["folder_id"] = folderId;
        std::string bodyStr = body.dump();
        std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + token + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(bodyStr.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + bodyStr;
        return send_chunk_request(req);
    }

    // Helper: complete an upload, returns the raw response
    std::string completeUpload(const std::string& uploadId, const std::string& token) {
        std::string body = "{}";
        std::string req = "POST /api/v1/files/upload/" + uploadId + "/complete HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + token + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        return send_chunk_request(req);
    }

    // Helper: create a folder owned by ownerId, optionally shared with
    // shareWith at the given level ("" = not shared). Returns the folder id.
    int createFolder(int ownerId, const std::string& name, int shareWith = 0,
                     const std::string& level = "") {
        auto row = testDb->queryOne(
            "INSERT INTO folders (owner_id, name) VALUES ($1, $2) RETURNING id",
            {std::to_string(ownerId), name});
        int folderId = row ? row->getInt("id") : 0;
        if (folderId > 0 && shareWith > 0 && !level.empty()) {
            setShare(folderId, shareWith, level);
        }
        return folderId;
    }

    void setShare(int folderId, int targetUserId, const std::string& level) {
        testDb->execute(
            "INSERT INTO folder_permissions (folder_id, user_id, permission_level) "
            "VALUES ($1, $2, $3) ON CONFLICT (folder_id, user_id) "
            "DO UPDATE SET permission_level = EXCLUDED.permission_level",
            {std::to_string(folderId), std::to_string(targetUserId), level});
    }

    int countFilesInFolder(int folderId) {
        auto row = testDb->queryOne("SELECT COUNT(*) AS n FROM files WHERE folder_id = $1",
                                    {std::to_string(folderId)});
        return row ? row->getInt("n") : -1;
    }

    // Helper: send a chunk
    int sendChunk(const std::string& uploadId, int chunkIndex,
                  const std::string& data, const std::string& token = "") {
        const std::string& tok = token.empty() ? accessToken : token;
        std::string req = "POST /api/v1/files/upload/" + uploadId + "/chunk HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + tok + "\r\n"
                          "Content-Type: application/octet-stream\r\n"
                          "X-Chunk-Index: " + std::to_string(chunkIndex) + "\r\n"
                          "Content-Length: " + std::to_string(data.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + data;
        std::string resp = send_chunk_request(req);
        return get_response_status(resp);
    }
};

static std::unique_ptr<ChunkedUploadFixture> g_chunk_fixture;

static void ensureChunkServer() {
    if (!g_chunk_fixture) {
        g_chunk_fixture = std::make_unique<ChunkedUploadFixture>();
    }
}

struct ChunkedUploadCleanup {
    ~ChunkedUploadCleanup() { g_chunk_fixture.reset(); }
};
static ChunkedUploadCleanup g_chunk_cleanup;

// ─── Tests ──────────────────────────────────────────────────

TEST_CASE("Chunked: init returns 201 with upload_id, chunk_size, total_chunks", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    std::string body = R"({"filename":"bigfile.bin","total_size":15728640,"mime_type":"application/octet-stream"})";

    std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_chunk_request(req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("upload_id"));
    REQUIRE(j.contains("chunk_size"));
    REQUIRE(j.contains("total_chunks"));
    REQUIRE(j["upload_id"].get<std::string>().size() == 32);
    REQUIRE(j["chunk_size"].get<int>() == 5242880);
    REQUIRE(j["total_chunks"].get<int>() == 3);
}

TEST_CASE("Chunked: init without auth returns 401", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }

    std::string body = R"({"filename":"noauth.bin","total_size":1024})";

    std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_chunk_request(req);
    REQUIRE_FALSE(resp.empty());
    REQUIRE(get_response_status(resp) == 401);
}

TEST_CASE("Chunked: init with missing filename returns 400", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    std::string body = R"({"total_size":1024})";

    std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Audit S-8: init refuses a mime_type that could split a header", "[chunked_upload][security]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }

    for (const char* bad : {R"("text/plain\r\nSet-Cookie: a=b")", R"("text/html; charset=utf-8")", "42"}) {
        std::string body = std::string(R"({"filename":"a.txt","total_size":10,"mime_type":)") + bad + "}";
        std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        CHECK(get_response_status(send_chunk_request(req)) == 400);
    }
}

TEST_CASE("Chunked: upload chunk returns 200", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    // Init: 2 chunks of 5MB each = 10MB total
    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize) * 2;
    auto initJ = g_chunk_fixture->initUpload(totalSize);
    REQUIRE(initJ.contains("upload_id"));
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // Send chunk 0 (must be exactly chunkSize)
    std::string chunkData(static_cast<size_t>(chunkSize), 'A');
    int status = g_chunk_fixture->sendChunk(uploadId, 0, chunkData);
    REQUIRE(status == 200);
}

TEST_CASE("Chunked: upload with invalid chunk index returns 400", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    // Init a small upload: 1 chunk
    auto initJ = g_chunk_fixture->initUpload(1024);
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // Try chunk index 5 (only 1 chunk exists: index 0)
    std::string chunkData(1024, 'X');
    int status = g_chunk_fixture->sendChunk(uploadId, 5, chunkData);
    REQUIRE(status == 400);
}

TEST_CASE("Chunked: status returns received chunk indices", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize) * 3;
    auto initJ = g_chunk_fixture->initUpload(totalSize);
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // Send chunks 0 and 2 (skip 1)
    std::string chunkData(static_cast<size_t>(chunkSize), 'B');
    g_chunk_fixture->sendChunk(uploadId, 0, chunkData);
    g_chunk_fixture->sendChunk(uploadId, 2, chunkData);

    // Check status
    std::string req = "GET /api/v1/files/upload/" + uploadId + "/status HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 200);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["upload_id"] == uploadId);
    REQUIRE(j["status"] == "active");
    REQUIRE(j["total_chunks"].get<int>() == 3);

    auto& received = j["received_chunks"];
    REQUIRE(received.is_array());
    REQUIRE(received.size() == 2);
}

TEST_CASE("Chunked: complete with all chunks returns 201 with file metadata", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    // Use small chunk size: the protocol uses DEFAULT_UPLOAD_CHUNK_SIZE (5MB)
    // So create a file of exactly 2 * 5MB
    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize) * 2;
    auto initJ = g_chunk_fixture->initUpload(totalSize, "complete_test.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // Send both chunks
    std::string chunk0(static_cast<size_t>(chunkSize), 'C');
    std::string chunk1(static_cast<size_t>(chunkSize), 'D');
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 0, chunk0) == 200);
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 1, chunk1) == 200);

    // Complete
    std::string body = "{}";
    std::string req = "POST /api/v1/files/upload/" + uploadId + "/complete HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 201);

    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j.contains("id"));
    REQUIRE(j["filename"].get<std::string>() == "complete_test.bin");
    REQUIRE(j["size_bytes"].get<int64_t>() == totalSize);
    REQUIRE(j.contains("created_at"));
}

TEST_CASE("Chunked: complete with missing chunks returns 400", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize) * 3;
    auto initJ = g_chunk_fixture->initUpload(totalSize, "incomplete.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // Only send 1 of 3 chunks
    std::string chunkData(static_cast<size_t>(chunkSize), 'E');
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 0, chunkData) == 200);

    // Try to complete
    std::string body = "{}";
    std::string req = "POST /api/v1/files/upload/" + uploadId + "/complete HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Chunked: download assembled file matches original content", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    // Create file with known content across 2 chunks
    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize) + 1000;  // last chunk is 1000 bytes
    auto initJ = g_chunk_fixture->initUpload(totalSize, "download_check.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // Build content
    std::string chunk0(static_cast<size_t>(chunkSize), 'F');
    std::string chunk1(1000, 'G');

    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 0, chunk0) == 200);
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 1, chunk1) == 200);

    // Complete
    std::string body = "{}";
    std::string completeReq = "POST /api/v1/files/upload/" + uploadId + "/complete HTTP/1.1\r\n"
                              "Host: localhost\r\n"
                              "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                              "Content-Type: application/json\r\n"
                              "Content-Length: " + std::to_string(body.size()) + "\r\n"
                              "Connection: close\r\n"
                              "\r\n" + body;

    std::string completeResp = send_chunk_request(completeReq);
    REQUIRE(get_response_status(completeResp) == 201);

    auto fileJson = forge::Json::parse(get_response_body(completeResp));
    int fileId = fileJson["id"].get<int>();

    // Download the file — use a longer timeout for the large body
    std::string dlReq = "GET /api/v1/files/" + std::to_string(fileId) + "/download HTTP/1.1\r\n"
                        "Host: localhost\r\n"
                        "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                        "Connection: close\r\n"
                        "\r\n";

    std::string dlResp = send_chunk_request(dlReq, 10000);
    REQUIRE(get_response_status(dlResp) == 200);

    std::string dlBody = get_response_body(dlResp);
    std::string expected = chunk0 + chunk1;
    REQUIRE(dlBody.size() == expected.size());
    REQUIRE(dlBody == expected);
}

TEST_CASE("Chunked: duplicate chunk upload is idempotent", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize);
    auto initJ = g_chunk_fixture->initUpload(totalSize, "idempotent.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    std::string chunkData(static_cast<size_t>(chunkSize), 'H');

    // Send same chunk twice
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 0, chunkData) == 200);
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 0, chunkData) == 200);

    // Status should show only 1 received chunk (not 2)
    std::string req = "GET /api/v1/files/upload/" + uploadId + "/status HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";

    std::string resp = send_chunk_request(req);
    auto j = forge::Json::parse(get_response_body(resp));
    REQUIRE(j["received_chunks"].size() == 1);
}

TEST_CASE("Chunked: non-owner cannot access upload (404)", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());
    REQUIRE_FALSE(g_chunk_fixture->accessToken2.empty());

    // User 1 inits upload
    auto initJ = g_chunk_fixture->initUpload(5242880, "private.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // User 2 tries to get status
    std::string req = "GET /api/v1/files/upload/" + uploadId + "/status HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken2 + "\r\n"
                      "Connection: close\r\n"
                      "\r\n";

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 404);
}

TEST_CASE("Chunked: complete sets status to completed, re-complete fails", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    int chunkSize = 5242880;
    int64_t totalSize = static_cast<int64_t>(chunkSize);
    auto initJ = g_chunk_fixture->initUpload(totalSize, "once_only.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    std::string chunkData(static_cast<size_t>(chunkSize), 'I');
    REQUIRE(g_chunk_fixture->sendChunk(uploadId, 0, chunkData) == 200);

    // First complete
    std::string body = "{}";
    std::string completeReq = "POST /api/v1/files/upload/" + uploadId + "/complete HTTP/1.1\r\n"
                              "Host: localhost\r\n"
                              "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                              "Content-Type: application/json\r\n"
                              "Content-Length: " + std::to_string(body.size()) + "\r\n"
                              "Connection: close\r\n"
                              "\r\n" + body;

    std::string resp1 = send_chunk_request(completeReq);
    REQUIRE(get_response_status(resp1) == 201);

    // Check status shows completed
    std::string statusReq = "GET /api/v1/files/upload/" + uploadId + "/status HTTP/1.1\r\n"
                            "Host: localhost\r\n"
                            "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                            "Connection: close\r\n"
                            "\r\n";

    std::string statusResp = send_chunk_request(statusReq);
    REQUIRE(get_response_status(statusResp) == 200);
    auto statusJ = forge::Json::parse(get_response_body(statusResp));
    REQUIRE(statusJ["status"] == "completed");

    // Re-complete should fail
    std::string resp2 = send_chunk_request(completeReq);
    REQUIRE(get_response_status(resp2) == 400);
}

TEST_CASE("Chunked: init with zero total_size returns 400", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    std::string body = R"({"filename":"empty.bin","total_size":0})";

    std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Content-Type: application/json\r\n"
                      "Content-Length: " + std::to_string(body.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + body;

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Chunked: chunk upload without X-Chunk-Index header returns 400", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    auto initJ = g_chunk_fixture->initUpload(5242880, "noheader.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    std::string chunkData(5242880, 'J');
    // Intentionally omit X-Chunk-Index
    std::string req = "POST /api/v1/files/upload/" + uploadId + "/chunk HTTP/1.1\r\n"
                      "Host: localhost\r\n"
                      "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                      "Content-Type: application/octet-stream\r\n"
                      "Content-Length: " + std::to_string(chunkData.size()) + "\r\n"
                      "Connection: close\r\n"
                      "\r\n" + chunkData;

    std::string resp = send_chunk_request(req);
    REQUIRE(get_response_status(resp) == 400);
}

TEST_CASE("Chunked: init above max_upload_bytes returns 413", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    REQUIRE_FALSE(g_chunk_fixture->accessToken.empty());

    auto initWithSize = [](long long size) {
        std::string body = R"({"filename":"limit.bin","total_size":)" + std::to_string(size) + "}";
        std::string req = "POST /api/v1/files/upload/init HTTP/1.1\r\n"
                          "Host: localhost\r\n"
                          "Authorization: Bearer " + g_chunk_fixture->accessToken + "\r\n"
                          "Content-Type: application/json\r\n"
                          "Content-Length: " + std::to_string(body.size()) + "\r\n"
                          "Connection: close\r\n"
                          "\r\n" + body;
        return send_chunk_request(req);
    };

    SECTION("one byte over the limit is rejected") {
        REQUIRE(get_response_status(initWithSize(CHUNK_TEST_MAX_UPLOAD + 1)) == 413);
    }
    SECTION("exactly the limit is accepted") {
        REQUIRE(get_response_status(initWithSize(CHUNK_TEST_MAX_UPLOAD)) == 201);
    }
}

// ─── Folder permission and session ownership ────────────────

TEST_CASE("Chunked: init into another user's folder needs edit permission (403)", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    auto& f = *g_chunk_fixture;
    REQUIRE_FALSE(f.accessToken2.empty());

    const int64_t size = 5242880;
    std::string chunk(static_cast<size_t>(size), 'P');

    // Try the whole flow as user 2 so a missing check shows up end to end.
    auto attempt = [&](int folderId, const std::string& name) {
        std::string initResp = f.initUploadInFolder(folderId, size, name, f.accessToken2);
        int status = get_response_status(initResp);
        if (status == 201) {
            auto j = forge::Json::parse(get_response_body(initResp));
            std::string uploadId = j["upload_id"].get<std::string>();
            f.sendChunk(uploadId, 0, chunk, f.accessToken2);
            f.completeUpload(uploadId, f.accessToken2);
        }
        return initResp;
    };

    SECTION("folder not shared") {
        int folderId = f.createFolder(f.userId, "chunk_private");
        REQUIRE(folderId > 0);
        std::string resp = attempt(folderId, "intruder.bin");
        CHECK(get_response_status(resp) == 403);
        CHECK(get_response_body(resp).find("Permission denied") != std::string::npos);
        CHECK(f.countFilesInFolder(folderId) == 0);
    }
    SECTION("folder shared view-only") {
        int folderId = f.createFolder(f.userId, "chunk_viewonly", f.userId2, "view");
        REQUIRE(folderId > 0);
        std::string resp = attempt(folderId, "viewer.bin");
        CHECK(get_response_status(resp) == 403);
        CHECK(get_response_body(resp).find("Permission denied") != std::string::npos);
        CHECK(f.countFilesInFolder(folderId) == 0);
    }
    SECTION("folder shared with edit is allowed") {
        int folderId = f.createFolder(f.userId, "chunk_editable", f.userId2, "edit");
        REQUIRE(folderId > 0);
        std::string initResp = f.initUploadInFolder(folderId, size, "editor.bin", f.accessToken2);
        REQUIRE(get_response_status(initResp) == 201);
        auto j = forge::Json::parse(get_response_body(initResp));
        std::string uploadId = j["upload_id"].get<std::string>();
        REQUIRE(f.sendChunk(uploadId, 0, chunk, f.accessToken2) == 200);
        REQUIRE(get_response_status(f.completeUpload(uploadId, f.accessToken2)) == 201);
        CHECK(f.countFilesInFolder(folderId) == 1);
    }
}

TEST_CASE("Chunked: complete re-checks folder permission (403 after downgrade)", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    auto& f = *g_chunk_fixture;
    REQUIRE_FALSE(f.accessToken2.empty());

    const int64_t size = 5242880;
    int folderId = f.createFolder(f.userId, "chunk_downgrade", f.userId2, "edit");
    REQUIRE(folderId > 0);

    std::string initResp = f.initUploadInFolder(folderId, size, "late.bin", f.accessToken2);
    REQUIRE(get_response_status(initResp) == 201);
    std::string uploadId = forge::Json::parse(get_response_body(initResp))["upload_id"].get<std::string>();
    REQUIRE(f.sendChunk(uploadId, 0, std::string(static_cast<size_t>(size), 'Q'), f.accessToken2) == 200);

    // Owner downgrades the share between init and complete.
    f.setShare(folderId, f.userId2, "view");

    std::string resp = f.completeUpload(uploadId, f.accessToken2);
    CHECK(get_response_status(resp) == 403);
    CHECK(get_response_body(resp).find("Permission denied") != std::string::npos);
    CHECK(f.countFilesInFolder(folderId) == 0);

    // The session is left active, so it completes once edit access is back.
    f.setShare(folderId, f.userId2, "edit");
    CHECK(get_response_status(f.completeUpload(uploadId, f.accessToken2)) == 201);
    CHECK(f.countFilesInFolder(folderId) == 1);
}

TEST_CASE("Chunked: only the starting user can send chunks or complete (404)", "[chunked_upload]") {
    (void)cryptoInitialized;
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    ensureChunkServer();
    if (!g_chunk_fixture->ready) { SKIP("Server failed to start"); }
    auto& f = *g_chunk_fixture;
    REQUIRE_FALSE(f.accessToken.empty());
    REQUIRE_FALSE(f.accessToken2.empty());

    const int64_t size = 5242880;
    std::string chunk(static_cast<size_t>(size), 'R');
    auto initJ = f.initUpload(size, "owned.bin");
    std::string uploadId = initJ["upload_id"].get<std::string>();

    // User 2 cannot add a chunk to user 1's session...
    CHECK(f.sendChunk(uploadId, 0, chunk, f.accessToken2) == 404);
    // ...nor complete it once user 1 has sent every chunk.
    REQUIRE(f.sendChunk(uploadId, 0, chunk) == 200);
    CHECK(get_response_status(f.completeUpload(uploadId, f.accessToken2)) == 404);

    // The session is untouched and user 1 can still finish it.
    CHECK(get_response_status(f.completeUpload(uploadId, f.accessToken)) == 201);
}
