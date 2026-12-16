#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <future>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "db/Database.h"
#include "services/ApnsPushProvider.h"
#include "services/ExpoPushProvider.h"
#include "services/FcmPushProvider.h"
#include "services/NotificationService.h"
#include "services/PushService.h"
#include "util/Crypto.h"
#include "util/HttpClient.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "test_helpers.h"

using forge::ApnsPushProvider;
using forge::ExpoPushProvider;
using forge::FcmPushProvider;
using forge::HttpClientResponse;
using forge::JsonValue;
using forge::NotImplementedError;
using forge::NotificationService;
using forge::PushService;

using namespace forge::test;

namespace {

void cleanupPushFixture(forge::Database& db) {
    db.executeRaw(
        "DELETE FROM device_tokens WHERE user_id IN "
        "(SELECT id FROM users WHERE username LIKE '_pushtest_%')");
    db.executeRaw(
        "DELETE FROM notifications WHERE user_id IN "
        "(SELECT id FROM users WHERE username LIKE '_pushtest_%')");
    db.executeRaw("DELETE FROM users WHERE username LIKE '_pushtest_%'");
}

int seedPushUser(forge::Database& db, const std::string& username) {
    std::string hash = forge::Crypto::hashPassword("Pass123!");
    std::string email = username + "@test.com";
    db.execute(
        "INSERT INTO users (username, email, password_hash, role) VALUES "
        "($1, $2, $3, 'member')",
        {username, email, hash});
    auto row = db.queryOne(
        "SELECT id FROM users WHERE username = $1", {username});
    return row ? row->getInt("id") : 0;
}

void insertExpoToken(forge::Database& db, int userId, const std::string& token) {
    db.execute(
        "INSERT INTO device_tokens (user_id, token, provider, platform) "
        "VALUES ($1, $2, 'expo', 'android') "
        "ON CONFLICT (user_id, token) DO NOTHING",
        {std::to_string(userId), token});
}

void insertFcmToken(forge::Database& db, int userId, const std::string& token) {
    db.execute(
        "INSERT INTO device_tokens (user_id, token, provider, platform) "
        "VALUES ($1, $2, 'fcm', 'android') "
        "ON CONFLICT (user_id, token) DO NOTHING",
        {std::to_string(userId), token});
}

struct MockState {
    std::atomic<int> callCount{0};
    std::mutex mu;
    std::vector<std::string> urls;
    std::vector<std::string> bodies;
    std::vector<std::vector<std::pair<std::string, std::string>>> headersList;
    HttpClientResponse defaultResponse;
    std::vector<HttpClientResponse> sequence;
    size_t seqIdx = 0;
};

ExpoPushProvider::HttpPostFn makeMockFn(std::shared_ptr<MockState> mock) {
    return [mock](const std::string& url, const std::string& body,
                  const std::vector<std::pair<std::string, std::string>>& headers,
                  int /*timeoutSeconds*/) -> HttpClientResponse {
        std::lock_guard<std::mutex> lg(mock->mu);
        mock->callCount.fetch_add(1);
        mock->urls.push_back(url);
        mock->bodies.push_back(body);
        mock->headersList.push_back(headers);
        if (mock->seqIdx < mock->sequence.size()) {
            return mock->sequence[mock->seqIdx++];
        }
        return mock->defaultResponse;
    };
}

HttpClientResponse okResponse(const std::string& body) {
    HttpClientResponse r;
    r.statusCode = 200;
    r.body = body;
    return r;
}

HttpClientResponse statusResponse(int status, const std::string& body = "") {
    HttpClientResponse r;
    r.statusCode = status;
    r.body = body;
    return r;
}

std::string okReceiptsForCount(size_t n) {
    std::string out = R"({"data":[)";
    for (size_t i = 0; i < n; ++i) {
        if (i > 0) out += ",";
        out += R"({"status":"ok","id":"r)" + std::to_string(i) + "\"}";
    }
    out += "]}";
    return out;
}

struct PushDb {
    std::unique_ptr<forge::Database> db;
    bool ok = false;

    PushDb() {
        ensureCryptoInit();
        forge::Logger::setLevel(forge::Logger::Level::ERROR);
        try {
            forge::Config cfg = makeTestDbConfig(2);
            db = std::make_unique<forge::Database>(cfg);
            ok = db->isConnected();
            if (ok) cleanupPushFixture(*db);
        } catch (...) { ok = false; }
    }

    ~PushDb() {
        if (db && ok) cleanupPushFixture(*db);
        forge::Logger::setLevel(forge::Logger::Level::DEBUG);
    }
};

// Recorder push service for NotificationService integration tests.
class RecorderPushService : public PushService {
public:
    std::atomic<int> callCount{0};
    int lastUserId = 0;
    std::string lastTitle;
    std::string lastBody;
    JsonValue lastData;
    std::mutex mu;

    std::future<void> send(int userId,
                           const std::string& title,
                           const std::string& body,
                           const JsonValue& data) override {
        {
            std::lock_guard<std::mutex> lg(mu);
            callCount.fetch_add(1);
            lastUserId = userId;
            lastTitle = title;
            lastBody = body;
            lastData = data;
        }
        std::promise<void> p;
        p.set_value();
        return p.get_future();
    }
};

} // anonymous namespace

// ─── ExpoPushProvider tests ─────────────────────────────────

TEST_CASE("ExpoPushProvider: empty access token skips network call", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_emptytoken");
    REQUIRE(uid > 0);
    insertExpoToken(*fx.db, uid, "ExponentPushToken[empty-1]");

    auto mock = std::make_shared<MockState>();
    mock->defaultResponse = okResponse(okReceiptsForCount(1));

    ExpoPushProvider provider(*fx.db, "", makeMockFn(mock));
    auto fut = provider.send(uid, "T", "B", JsonValue::object());
    fut.get();

    REQUIRE(mock->callCount.load() == 0);
}

TEST_CASE("ExpoPushProvider: no tokens for user skips dispatch", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_notokens");
    REQUIRE(uid > 0);

    auto mock = std::make_shared<MockState>();
    mock->defaultResponse = okResponse(okReceiptsForCount(0));

    ExpoPushProvider provider(*fx.db, "test-access", makeMockFn(mock));
    provider.send(uid, "T", "B", JsonValue::object()).get();

    REQUIRE(mock->callCount.load() == 0);
}

TEST_CASE("ExpoPushProvider: sends correct payload + auth header", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_payload");
    REQUIRE(uid > 0);
    insertExpoToken(*fx.db, uid, "ExponentPushToken[p1]");

    auto mock = std::make_shared<MockState>();
    mock->defaultResponse = okResponse(okReceiptsForCount(1));

    ExpoPushProvider provider(*fx.db, "secret-token", makeMockFn(mock));
    JsonValue data = JsonValue::object();
    data["target_url"] = "/chat/5";
    provider.send(uid, "Hello", "World", data).get();

    REQUIRE(mock->callCount.load() == 1);
    REQUIRE(mock->urls[0] == "https://exp.host/--/api/v2/push/send");

    bool hasAuth = false;
    bool hasJsonContentType = false;
    for (const auto& [k, v] : mock->headersList[0]) {
        if (k == "Authorization" && v == "Bearer secret-token") hasAuth = true;
        if (k == "Content-Type" && v == "application/json") hasJsonContentType = true;
    }
    REQUIRE(hasAuth);
    REQUIRE(hasJsonContentType);

    auto parsed = JsonValue::parse(mock->bodies[0]);
    REQUIRE(parsed.is_array());
    REQUIRE(parsed.size() == 1);
    REQUIRE(parsed[0]["to"].get<std::string>() == "ExponentPushToken[p1]");
    REQUIRE(parsed[0]["title"].get<std::string>() == "Hello");
    REQUIRE(parsed[0]["body"].get<std::string>() == "World");
    REQUIRE(parsed[0]["data"]["target_url"].get<std::string>() == "/chat/5");
}

TEST_CASE("ExpoPushProvider: 150 tokens split into two batches", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_batch");
    REQUIRE(uid > 0);
    for (int i = 0; i < 150; ++i) {
        insertExpoToken(*fx.db, uid, "ExponentPushToken[batch-" + std::to_string(i) + "]");
    }

    auto mock = std::make_shared<MockState>();
    mock->sequence.push_back(okResponse(okReceiptsForCount(100)));
    mock->sequence.push_back(okResponse(okReceiptsForCount(50)));

    ExpoPushProvider provider(*fx.db, "secret", makeMockFn(mock));
    provider.send(uid, "T", "B", JsonValue::object()).get();

    REQUIRE(mock->callCount.load() == 2);

    auto first = JsonValue::parse(mock->bodies[0]);
    auto second = JsonValue::parse(mock->bodies[1]);
    REQUIRE(first.size() == 100);
    REQUIRE(second.size() == 50);
}

TEST_CASE("ExpoPushProvider: DeviceNotRegistered receipt prunes token", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_prune");
    REQUIRE(uid > 0);
    insertExpoToken(*fx.db, uid, "ExponentPushToken[dead]");
    insertExpoToken(*fx.db, uid, "ExponentPushToken[live]");

    auto mock = std::make_shared<MockState>();
    mock->defaultResponse = okResponse(R"({"data":[
        {"status":"error","message":"...","details":{"error":"DeviceNotRegistered"}},
        {"status":"ok","id":"abc"}
    ]})");

    ExpoPushProvider provider(*fx.db, "secret", makeMockFn(mock));
    provider.send(uid, "T", "B", JsonValue::object()).get();

    auto rows = fx.db->query(
        "SELECT token FROM device_tokens WHERE user_id = $1 ORDER BY token",
        {std::to_string(uid)});
    // dead pruned, live remains
    REQUIRE(rows.size() == 1);
    REQUIRE(rows[0].get("token") == "ExponentPushToken[live]");
}

TEST_CASE("ExpoPushProvider: 5xx then success (retry)", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_retry5");
    REQUIRE(uid > 0);
    insertExpoToken(*fx.db, uid, "ExponentPushToken[r5]");

    auto mock = std::make_shared<MockState>();
    mock->sequence.push_back(statusResponse(500, "boom"));
    mock->sequence.push_back(statusResponse(503, "boom"));
    mock->sequence.push_back(okResponse(okReceiptsForCount(1)));

    ExpoPushProvider provider(*fx.db, "secret", makeMockFn(mock));
    provider.setRetryBackoffMsForTesting(0);
    provider.send(uid, "T", "B", JsonValue::object()).get();

    REQUIRE(mock->callCount.load() == 3);
}

TEST_CASE("ExpoPushProvider: 4xx response does not retry", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_no4");
    REQUIRE(uid > 0);
    insertExpoToken(*fx.db, uid, "ExponentPushToken[n4]");

    auto mock = std::make_shared<MockState>();
    mock->defaultResponse = statusResponse(400, "{\"errors\":[]}");

    ExpoPushProvider provider(*fx.db, "secret", makeMockFn(mock));
    provider.setRetryBackoffMsForTesting(0);
    provider.send(uid, "T", "B", JsonValue::object()).get();

    REQUIRE(mock->callCount.load() == 1);
}

TEST_CASE("ExpoPushProvider: only provider='expo' tokens are queried", "[push]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_filter");
    REQUIRE(uid > 0);
    insertExpoToken(*fx.db, uid, "ExponentPushToken[only-expo]");
    insertFcmToken(*fx.db, uid, "fcm-token-ignored");

    auto mock = std::make_shared<MockState>();
    mock->defaultResponse = okResponse(okReceiptsForCount(1));

    ExpoPushProvider provider(*fx.db, "secret", makeMockFn(mock));
    provider.send(uid, "T", "B", JsonValue::object()).get();

    REQUIRE(mock->callCount.load() == 1);
    auto parsed = JsonValue::parse(mock->bodies[0]);
    REQUIRE(parsed.size() == 1);
    REQUIRE(parsed[0]["to"].get<std::string>() == "ExponentPushToken[only-expo]");
}

// ─── HttpClient::post direct tests ──────────────────────────

TEST_CASE("HttpClient::post: unreachable host returns statusCode 0", "[push]") {
    forge::HttpClient client;
    auto resp = client.post(
        "http://127.0.0.1:1/unreachable",
        R"({"hello":"world"})",
        {{"Content-Type", "application/json"}},
        2);
    REQUIRE(resp.statusCode == 0);
}

TEST_CASE("HttpClient::post: invalid URL returns statusCode 0", "[push]") {
    forge::HttpClient client;
    auto resp = client.post("not-a-valid-url", "{}", {}, 2);
    REQUIRE(resp.statusCode == 0);
}

// ─── Stub provider tests ────────────────────────────────────

TEST_CASE("FcmPushProvider::send returns NotImplementedError", "[push]") {
    FcmPushProvider provider;
    auto fut = provider.send(1, "T", "B", JsonValue::object());
    REQUIRE_THROWS_AS(fut.get(), NotImplementedError);
}

TEST_CASE("ApnsPushProvider::send returns NotImplementedError", "[push]") {
    ApnsPushProvider provider;
    auto fut = provider.send(1, "T", "B", JsonValue::object());
    REQUIRE_THROWS_AS(fut.get(), NotImplementedError);
}

// ─── NotificationService offline-fallback integration ───────

namespace {

// Wait briefly for an async push fan-out to complete.
void waitForRecorder(RecorderPushService& rec, int expected, int maxMs = 1000) {
    auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(maxMs);
    while (std::chrono::steady_clock::now() < deadline) {
        if (rec.callCount.load() >= expected) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
}

} // anonymous namespace

TEST_CASE("NotificationService: offline user triggers PushService::send",
          "[notif_push_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_offfan");
    REQUIRE(uid > 0);

    NotificationService notif(*fx.db);
    notif.setSendToUser([](int, const std::string&) {});
    notif.setIsUserOnline([](int) { return false; });

    RecorderPushService rec;
    notif.setPushService(&rec);

    notif.create(uid, "system", "Hello", "Body", "/x/1");
    waitForRecorder(rec, 1);

    REQUIRE(rec.callCount.load() == 1);
    REQUIRE(rec.lastUserId == uid);
    REQUIRE(rec.lastTitle == "Hello");
    REQUIRE(rec.lastBody == "Body");
    REQUIRE(rec.lastData["target_url"].get<std::string>() == "/x/1");
    REQUIRE(rec.lastData["type"].get<std::string>() == "system");
}

TEST_CASE("NotificationService: online user does NOT trigger PushService::send",
          "[notif_push_integration]") {
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    PushDb fx;
    if (!fx.ok) { SKIP("DB connection failed"); }

    int uid = seedPushUser(*fx.db, "_pushtest_online");
    REQUIRE(uid > 0);

    NotificationService notif(*fx.db);
    notif.setSendToUser([](int, const std::string&) {});
    notif.setIsUserOnline([](int) { return true; });

    RecorderPushService rec;
    notif.setPushService(&rec);

    notif.create(uid, "system", "Hello", "Body", "/x/2");

    // Give async dispatch a moment (it shouldn't fire — but check after).
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    REQUIRE(rec.callCount.load() == 0);
}
