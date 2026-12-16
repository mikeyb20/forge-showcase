// M-24: per-user Claude budgets under a total ceiling (F-38), one assistant_usage row per
// request (F-32 AC-134, AC-138), the usage endpoints (AC-137, AC-157) and the NF-15 roll-up.
#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include "core/Server.h"
#include "db/Database.h"
#include "services/AssistantService.h"
#include "services/assistant/AnthropicLlmClient.h"
#include "services/assistant/AssistantUsage.h"
#include "services/assistant/LlmSettings.h"
#include "services/assistant/StorageMap.h"
#include "services/assistant/SpendLedger.h"
#include "util/Config.h"
#include "util/Crypto.h"
#include "util/Logger.h"
#include "http_test_helpers.h"
#include "test_helpers.h"

#include <atomic>
#include <chrono>
#include <deque>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <random>
#include <set>
#include <thread>

using namespace forge;
using Catch::Matchers::WithinAbs;

namespace {

const std::string kPick = R"({"skill":"echo","args":{"text":"hi"}})";

// Stands in for api.anthropic.com: scripted replies (thread-safe), optional delay per call.
struct FakeApi {
    std::mutex mu;
    std::deque<HttpClientResponse> replies;
    std::atomic<int> calls{0};
    int delayMs = 0;

    void push(int status, std::string body) {
        std::lock_guard<std::mutex> lock(mu);
        HttpClientResponse r;
        r.statusCode = status;
        r.body = std::move(body);
        replies.push_back(std::move(r));
    }
    AnthropicLlmClient::PostFn post() {
        return [this](const std::string&, const std::string&,
                      const std::vector<std::pair<std::string, std::string>>&, int) {
            ++calls;
            if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs));
            std::lock_guard<std::mutex> lock(mu);
            if (replies.empty()) return HttpClientResponse{};
            auto r = replies.front();
            replies.pop_front();
            return r;
        };
    }
    AnthropicLlmClient::SleepFn sleep() {
        return [](int) {};
    }
};

ClaudeConfig testConfig() {
    ClaudeConfig c;
    c.apiKey = "sk-test-not-real";
    c.baseUrl = "http://fake.invalid";
    c.prices = defaultClaudePrices(c.model);
    return c;
}

// Default usage: 1000 in x $4 + 200 out x $20 per million = $0.008 on Opus 5.5.
std::string okBody(const std::string& text, const std::string& model = "claude-opus-5-5",
                   const std::string& stop = "end_turn", long long in = 1000, long long out = 200) {
    JsonValue body = {
        {"id", "msg_1"}, {"type", "message"}, {"role", "assistant"}, {"model", model},
        {"content", JsonValue::array({{{"type", "text"}, {"text", text}}})},
        {"stop_reason", stop},
        {"usage", {{"input_tokens", in}, {"output_tokens", out},
                   {"cache_read_input_tokens", 0}, {"cache_creation_input_tokens", 0}}},
    };
    return body.dump();
}

std::string refusalBody() {
    JsonValue r = Json::parse(okBody(""));
    r["stop_reason"] = "refusal";
    r["content"] = JsonValue::array();
    return r.dump();
}

SkillRegistry echoRegistry() {
    SkillRegistry reg;
    Skill s;
    s.name = "echo";
    s.description = "echo";
    s.argsSchema = {{"type", "object"},
                    {"properties", {{"text", {{"type", "string"}, {"maxLength", 10}}}}},
                    {"required", {"text"}},
                    {"additionalProperties", false}};
    s.run = [](const SkillCall&) {
        SkillOutput o;
        o.message = "ran";
        return SvcResult<SkillOutput>::ok(o);
    };
    reg.add(std::move(s));
    return reg;
}

JsonValue chatMessages() {
    return JsonValue::array({
        {{"role", "system"}, {"content", "stable part"}},
        {{"role", "user"}, {"content", "what is 2+2?"}},
    });
}

class FakeLocal : public LlmClient {
public:
    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue&, const OrderedJson&, LlmCall& call) override {
        ++calls;
        call.provider = "local";
        call.model = "Qwen3-4B (local)";
        call.inputTokens += 50;
        call.outputTokens += 5;
        LlmCompletion c;
        c.json = Json::parse(kPick);
        c.model = "Qwen3-4B (local)";
        c.provider = "local";
        return SvcResult<LlmCompletion>::ok(c);
    }
    std::atomic<int> calls{0};
};

LlmCall caller(int userId, const std::string& role = "member") {
    LlmCall c;
    c.userId = userId;
    c.userRole = role;
    return c;
}

std::function<std::string()> fixedMonth(std::string m) {
    return [m] { return m; };
}

} // namespace

// ─── Budgets (F-38) ─────────────────────────────────────────

TEST_CASE("Claude budgets: the config keys and their defaults (AC-156)", "[assistant_usage]") {
    Config c;
    c.set("assistant_claude_api_key", "k");
    auto def = ClaudeConfig::fromConfig(c);
    CHECK(def.caps.adminUsd == 150.0);
    CHECK(def.caps.userUsd == 10.0);
    CHECK(def.caps.totalUsd == 200.0);

    // The PR 47 key is read as the admin amount when the new one is absent...
    c.set("assistant_claude_monthly_cap_usd", "120");
    CHECK(ClaudeConfig::fromConfig(c).caps.adminUsd == 120.0);
    // ...and the new key wins when both are set.
    c.set("assistant_claude_admin_cap_usd", "90");
    c.set("assistant_claude_user_cap_usd", "5");
    c.set("assistant_claude_total_cap_usd", "100");
    auto set = ClaudeConfig::fromConfig(c);
    CHECK(set.caps.adminUsd == 90.0);
    CHECK(set.caps.userUsd == 5.0);
    CHECK(set.caps.totalUsd == 100.0);
}

TEST_CASE("Claude budgets: a member is stopped at $10 while the admin still runs (AC-152, AC-153)",
          "[assistant_usage]") {
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{}, fixedMonth("2026-12"));
    FakeApi api;
    AnthropicLlmClient claude(testConfig(), ledger, api.post(), api.sleep());

    ledger->record(7, 9.99);   // member 7 is at the edge of $10
    ledger->record(1, 100.0);  // the admin has spent 100 of 150

    SECTION("ledger verdicts") {
        std::uint64_t hold = 0;
        CHECK(ledger->reserve(7, false, 0.02, hold) == SpendLedger::Verdict::UserCapReached);
        CHECK(ledger->reserve(8, false, 0.02, hold) == SpendLedger::Verdict::Ok);  // others unaffected
        ledger->settle(hold, 0.0);
        CHECK(ledger->reserve(1, true, 0.02, hold) == SpendLedger::Verdict::Ok);
        ledger->settle(hold, 0.0);
        ledger->record(1, 49.99);  // admin now at 149.99
        CHECK(ledger->reserve(1, true, 0.02, hold) == SpendLedger::Verdict::UserCapReached);
        CHECK(ledger->snapshot().reservedUsd == 0.0);
    }

    SECTION("through the client: the member's question goes to the local model and says so") {
        auto local = std::make_unique<FakeLocal>();
        FakeLocal* localPtr = local.get();
        FallbackLlmClient both(std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api.post(),
                                                                    api.sleep()),
                               std::move(local));
        auto member = caller(7);
        auto r = both.completeJson(chatMessages(), echoRegistry().pickSchema(), member);
        REQUIRE(r.isOk());
        CHECK(r.value().provider == "local");
        CHECK(r.value().model == "Qwen3-4B (local)");
        CHECK(r.value().fellBack);
        CHECK(r.value().fallbackReason == "Your Claude budget for this month is used up");
        CHECK(api.calls == 0);
        CHECK(localPtr->calls == 1);

        // Another member and the admin still get Claude.
        api.push(200, okBody(kPick));
        api.push(200, okBody(kPick));
        auto other = caller(8);
        auto admin = caller(1, "admin");
        auto r2 = both.completeJson(chatMessages(), echoRegistry().pickSchema(), other);
        auto r3 = both.completeJson(chatMessages(), echoRegistry().pickSchema(), admin);
        REQUIRE(r2.isOk());
        REQUIRE(r3.isOk());
        CHECK(r2.value().provider == "claude");
        CHECK(r3.value().provider == "claude");
        CHECK(api.calls == 2);
        auto snap = ledger->snapshot();
        CHECK_THAT(snap.userSpent(8), WithinAbs(0.008, 1e-12));
        CHECK_THAT(snap.userSpent(1), WithinAbs(100.008, 1e-9));
        CHECK_THAT(snap.userSpent(7), WithinAbs(9.99, 1e-12));
        CHECK(other.costUsd == snap.userSpent(8));
    }
}

TEST_CASE("Claude budgets: everyone is stopped at the $200 ceiling (AC-154)", "[assistant_usage]") {
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{}, fixedMonth("2026-12"));
    ledger->record(1, 140.55);
    for (int u = 11; u <= 16; ++u) ledger->record(u, 9.9);  // total 199.95
    CHECK_THAT(ledger->snapshot().totalUsd, WithinAbs(199.95, 1e-9));

    std::uint64_t hold = 0;
    // The admin has 9.45 of room and a fresh member has $10, but the total says no.
    CHECK(ledger->reserve(1, true, 0.2, hold) == SpendLedger::Verdict::TotalCapReached);
    CHECK(ledger->reserve(20, false, 0.2, hold) == SpendLedger::Verdict::TotalCapReached);

    FakeApi api;
    auto local = std::make_unique<FakeLocal>();
    FallbackLlmClient both(std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api.post(), api.sleep()),
                           std::move(local));
    auto admin = caller(1, "admin");
    auto r = both.completeJson(chatMessages(), echoRegistry().pickSchema(), admin);
    REQUIRE(r.isOk());
    CHECK(r.value().fellBack);
    CHECK(r.value().fallbackReason == "This month's Claude budget for everyone is used up");
    CHECK(api.calls == 0);
}

TEST_CASE("Claude budgets: two workers racing at the ceiling never pass it (AC-155)",
          "[assistant_usage]") {
    SECTION("two real worker calls with room for one estimate") {
        auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{}, fixedMonth("2026-12"));
        FakeApi api;
        api.delayMs = 150;  // both are in flight at once
        AnthropicLlmClient client(testConfig(), ledger, api.post(), api.sleep());
        const auto schema = echoRegistry().pickSchema();
        const double est =
            client.estimateCost(client.buildRequest(chatMessages(), schema).dump().size());
        REQUIRE(est > 0.008);  // the estimate covers the real cost of a reply

        // Room for 1.5 estimates under $200 (no user is near their own budget).
        const double fill = 200.0 - 1.5 * est;
        ledger->record(1, 140.0);
        for (int u = 21; u <= 26; ++u) ledger->record(u, (fill - 140.0) / 6);
        // A reply that costs the whole estimate's worth of output still fits only once.
        api.push(200, okBody(kPick));
        api.push(200, okBody(kPick));

        std::atomic<int> ok{0}, refused{0};
        auto worker = [&](int userId) {
            auto call = caller(userId);
            auto r = client.completeJson(chatMessages(), schema, call);
            if (r.isOk()) ++ok;
            else if (r.error().code == ErrorCode::ServiceUnavailable) ++refused;
        };
        std::thread a(worker, 31), b(worker, 32);
        a.join();
        b.join();
        CHECK(ok == 1);
        CHECK(refused == 1);
        CHECK(api.calls == 1);  // the second call was never sent
        auto snap = ledger->snapshot();
        CHECK(snap.totalUsd <= 200.0);
        CHECK(snap.reservedUsd == 0.0);
    }

    SECTION("many threads reserving and settling at random never pass the total") {
        SpendLedger ledger(SpendLedger::Caps{1000.0, 1000.0, 50.0}, fixedMonth("2026-12"));
        std::atomic<bool> over{false};
        std::vector<std::thread> threads;
        for (int t = 0; t < 8; ++t) {
            threads.emplace_back([&ledger, &over, t] {
                std::mt19937 rng(static_cast<unsigned>(t * 7919 + 1));
                std::uniform_real_distribution<double> estD(0.01, 0.1), share(0.0, 1.0);
                for (int i = 0; i < 2000; ++i) {
                    std::uint64_t hold = 0;
                    const double est = estD(rng);
                    if (ledger.reserve(t, false, est, hold) != SpendLedger::Verdict::Ok) continue;
                    std::this_thread::yield();
                    ledger.settle(hold, share(rng) < 0.1 ? 0.0 : est * share(rng));  // ≤ estimate
                    if (ledger.snapshot().totalUsd > 50.0 + 1e-9) over = true;
                }
            });
        }
        for (auto& th : threads) th.join();
        auto snap = ledger.snapshot();
        CHECK_FALSE(over);
        CHECK(snap.totalUsd <= 50.0 + 1e-9);
        CHECK(snap.totalUsd > 49.8);  // they really ran into the ceiling
        CHECK(snap.reservedUsd == 0.0);
        double sum = 0;
        for (const auto& [_, usd] : snap.users) sum += usd;
        CHECK_THAT(sum, WithinAbs(snap.totalUsd, 1e-9));
    }
}

TEST_CASE("Claude budgets: a new month starts every budget at zero (AC-158)", "[assistant_usage]") {
    std::string month = "2026-12";
    SpendLedger ledger(SpendLedger::Caps{}, [&month] { return month; });
    ledger.record(7, 10.0);
    ledger.record(1, 150.0);
    std::uint64_t hold = 0;
    CHECK(ledger.reserve(7, false, 0.1, hold) == SpendLedger::Verdict::UserCapReached);
    CHECK(ledger.reserve(1, true, 0.1, hold) == SpendLedger::Verdict::UserCapReached);

    // A call held at the end of December...
    REQUIRE(ledger.reserve(8, false, 0.1, hold) == SpendLedger::Verdict::Ok);
    month = "2027-01";
    auto snap = ledger.snapshot();
    CHECK(snap.month == "2027-01");
    CHECK(snap.totalUsd == 0.0);
    CHECK(snap.users.empty());
    std::uint64_t h2 = 0;
    CHECK(ledger.reserve(7, false, 0.1, h2) == SpendLedger::Verdict::Ok);
    ledger.settle(h2, 0.0);
    // ...settles into January, when it was billed.
    ledger.settle(hold, 0.05);
    CHECK_THAT(ledger.snapshot().userSpent(8), WithinAbs(0.05, 1e-12));
    CHECK(ledger.toJson()["month"] == "2027-01");

    // A record saved in an earlier month loads as zero.
    SpendLedger later(SpendLedger::Caps{}, fixedMonth("2027-02"));
    later.fromJson(ledger.toJson());
    CHECK(later.snapshot().totalUsd == 0.0);
    CHECK(later.takeDirty());
}

TEST_CASE("Claude budgets: persistence shape and the PR 47 record", "[assistant_usage]") {
    SpendLedger a(SpendLedger::Caps{}, fixedMonth("2026-12"));
    CHECK_FALSE(a.takeDirty());
    a.record(3, 1.25);
    a.record(5, 0.5);
    a.record(5, 0.0);  // ignored
    CHECK(a.takeDirty());
    auto j = a.toJson();
    CHECK(j["month"] == "2026-12");
    CHECK(j["total_usd"] == 1.75);
    CHECK(j["users"]["3"] == 1.25);
    CHECK(j["users"]["5"] == 0.5);

    SpendLedger b(SpendLedger::Caps{}, fixedMonth("2026-12"));
    b.fromJson(j);
    CHECK(b.snapshot().users == std::map<int, double>{{3, 1.25}, {5, 0.5}});
    CHECK(b.snapshot().totalUsd == 1.75);
    // Malformed records are ignored.
    b.fromJson(JsonValue{{"month", 5}});
    b.fromJson(JsonValue{{"month", "2026-12"}, {"users", {{"x", 1.0}}}});
    b.fromJson(JsonValue{{"month", "2026-12"}, {"users", {{"3", "1"}}}});
    CHECK(b.snapshot().totalUsd == 1.75);

    // {"month", "spent_usd"} (PR 47) is the admin's spend.
    SpendLedger old(SpendLedger::Caps{}, fixedMonth("2026-12"));
    old.fromJson(JsonValue{{"month", "2026-12"}, {"spent_usd", 12.5}}, 4);
    CHECK(old.snapshot().totalUsd == 12.5);
    CHECK(old.snapshot().userSpent(4) == 12.5);
    CHECK_FALSE(old.takeDirty());

    SECTION("saved to and loaded from runtime_config, old shape included") {
        Logger::setLevel(Logger::Level::ERROR);
        Database db{test::makeTestDbConfig(1)};
        db.execute("DELETE FROM runtime_config WHERE key = $1", {SpendLedger::kRuntimeKey});
        db.execute("DELETE FROM users WHERE username = '_asledger_admin'", {});
        db.execute("INSERT INTO users (username, email, password_hash, role) "
                   "VALUES ('_asledger_admin', '_asledger_admin@test.com', 'x', 'admin')", {});
        auto admin = db.queryOne("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1", {});
        REQUIRE(admin);
        const int adminId = admin->getInt("id");
        const std::string month = SpendLedger::localMonth();

        db.execute("INSERT INTO runtime_config (key, value) VALUES ($1, $2)",
                   {SpendLedger::kRuntimeKey,
                    JsonValue{{"month", month}, {"spent_usd", 42.0}}.dump()});
        SpendLedger loaded(SpendLedger::Caps{});
        loaded.load(db);
        CHECK(loaded.snapshot().userSpent(adminId) == 42.0);
        CHECK(loaded.snapshot().totalUsd == 42.0);

        loaded.record(adminId, 1.0);
        loaded.save(db);  // rewritten in the new shape
        auto row = db.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                               {SpendLedger::kRuntimeKey});
        REQUIRE(row);
        auto saved = Json::parse(row->get("value"));
        CHECK(saved["total_usd"] == 43.0);
        CHECK(saved["users"][std::to_string(adminId)] == 43.0);
        CHECK_FALSE(saved.contains("spent_usd"));

        SpendLedger again(SpendLedger::Caps{});
        again.load(db);
        CHECK(again.snapshot().userSpent(adminId) == 43.0);

        db.execute("DELETE FROM runtime_config WHERE key = $1", {SpendLedger::kRuntimeKey});
        db.execute("DELETE FROM users WHERE username = '_asledger_admin'", {});
        Logger::setLevel(Logger::Level::DEBUG);
    }
}

// ─── Usage rows (F-32) ──────────────────────────────────────

namespace {

struct UsageDb {
    Database db{test::makeTestDbConfig(2)};
    int adminId = 0;
    int memberId = 0;

    UsageDb() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        db.execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                   "('_asusage_admin', '_asusage_admin@test.com', 'x', 'admin'),"
                   "('_asusage_member', '_asusage_member@test.com', 'x', 'member')", {});
        adminId = db.queryOne("SELECT id FROM users WHERE username = '_asusage_admin'")->getInt("id");
        memberId = db.queryOne("SELECT id FROM users WHERE username = '_asusage_member'")->getInt("id");
    }
    ~UsageDb() {
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }
    void cleanup() {
        db.execute("DELETE FROM assistant_usage WHERE model LIKE 'TestModel-%' OR user_id IN "
                   "(SELECT id FROM users WHERE username LIKE '_asusage_%')", {});
        db.execute("DELETE FROM users WHERE username LIKE '_asusage_%'", {});
    }
    int count(const std::string& sql, const std::vector<std::string>& params = {}) {
        auto r = db.queryOne(sql, params);
        return r ? r->getInt("n") : -1;
    }
};

SvcResult<std::optional<JsonValue>> waitFor(AssistantService& svc, int userId, const std::string& id) {
    for (int i = 0; i < 500; ++i) {
        auto r = svc.poll(userId, id);
        if (r.isErr() || r.value()) return r;
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    return SvcResult<std::optional<JsonValue>>::err(ServiceError::internal("timeout"));
}

std::int64_t nowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
               std::chrono::system_clock::now().time_since_epoch()).count();
}

} // namespace

TEST_CASE("Assistant usage: one row per request, and rows sum to the ledger (AC-134, AC-138)",
          "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{});
    auto api = std::make_shared<FakeApi>();
    AssistantService svc(echoRegistry(),
                         std::make_unique<FallbackLlmClient>(
                             std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api->post(),
                                                                  api->sleep()),
                             std::make_unique<FakeLocal>()));
    std::atomic<int> sunk{0};
    svc.setUsageSink([&](const AssistantUsageRow& row) {
        ++sunk;
        REQUIRE(store.record(row).isOk());
    });

    auto ask = [&](int userId, const std::string& role, const std::string& text) {
        AssistantService::Request req;
        req.userId = userId;
        req.userRole = role;
        req.message = text;
        auto sub = svc.submit(req);
        REQUIRE(sub.isOk());
        return sub.value()["job_id"].get<std::string>();
    };

    // 1-2: the admin, Claude Opus then a reply answered by Sonnet (priced as Sonnet).
    api->push(200, okBody(kPick));
    REQUIRE(waitFor(svc, u.adminId, ask(u.adminId, "admin", "secret question one")).isOk());
    api->push(200, okBody(kPick, "claude-sonnet-5-5", "end_turn", 3000, 400));
    REQUIRE(waitFor(svc, u.adminId, ask(u.adminId, "admin", "secret question two")).isOk());
    // 3: the member, refused by Claude: billed, failed, no fallback.
    api->push(200, refusalBody());
    CHECK(waitFor(svc, u.memberId, ask(u.memberId, "member", "secret question three")).isErr());
    // 4: the member, Anthropic down: the local model answers for free.
    api->push(503, "{}");
    api->push(503, "{}");
    auto local = waitFor(svc, u.memberId, ask(u.memberId, "member", "secret question four"));
    REQUIRE(local.isOk());
    CHECK((*local.value())["fell_back"] == true);
    // 5: the member asks and never polls: the row is still written.
    api->push(200, okBody(kPick));
    ask(u.memberId, "member", "secret question five");
    for (int i = 0; i < 500 && sunk < 5; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
        svc.flushUsage();
    }
    REQUIRE(sunk == 5);
    svc.flushUsage();
    CHECK(sunk == 5);  // each row once

    const std::string users = std::to_string(u.adminId) + "," + std::to_string(u.memberId);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE user_id = $1", {std::to_string(u.adminId)}) == 2);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE user_id = $1", {std::to_string(u.memberId)}) == 3);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE user_id = $1 AND NOT ok",
                  {std::to_string(u.memberId)}) == 1);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE user_id = $1 "
                  "AND provider = 'local' AND model = 'Qwen3-4B (local)' AND cost_usd = 0 AND ok "
                  "AND skill = 'echo' AND input_tokens = 50 AND output_tokens = 5",
                  {std::to_string(u.memberId)}) == 1);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE user_id = $1 "
                  "AND provider = 'claude' AND model = 'Claude Sonnet 5.5' AND input_tokens = 3000 "
                  "AND output_tokens = 400 AND requests = 1 AND NOT rolled_up",
                  {std::to_string(u.adminId)}) == 1);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE user_id IN (" + users +
                  ") AND duration_ms >= 0 AND created_at > NOW() - INTERVAL '1 minute'") == 5);

    // No question text and no answer text anywhere in the rows.
    for (const auto& row : u.db.query("SELECT row_to_json(a)::text AS j FROM assistant_usage a "
                                      "WHERE user_id IN (" + users + ")")) {
        CHECK(row.get("j").find("secret") == std::string::npos);
        CHECK(row.get("j").find("ran") == std::string::npos);
    }
    std::set<std::string> cols;
    for (const auto& row : u.db.query("SELECT column_name FROM information_schema.columns "
                                      "WHERE table_name = 'assistant_usage' AND table_schema = 'public'")) {
        cols.insert(row.get("column_name"));
    }
    CHECK(cols == std::set<std::string>{"id", "created_at", "user_id", "provider", "model", "skill",
                                        "input_tokens", "output_tokens", "cost_usd", "duration_ms",
                                        "ok", "requests", "rolled_up",
                                        // migration 026: routing group, reply id, thumbs
                                        "skill_group", "request_id", "rating",
                                        // migration 029: router or pick call
                                        "stage"});

    // AC-138: the month's rows sum to the ledger, per user and overall.
    auto snap = ledger->snapshot();
    auto totals = store.monthTotals(snap.month);
    REQUIRE(totals.isOk());
    auto rowsBy = totals.value().users;
    const double tol = 5 * 5e-7;  // cost_usd is numeric(10,6)
    CHECK_THAT(rowsBy[u.adminId], WithinAbs(snap.userSpent(u.adminId), tol));
    CHECK_THAT(rowsBy[u.memberId], WithinAbs(snap.userSpent(u.memberId), tol));
    CHECK_THAT(rowsBy[u.adminId] + rowsBy[u.memberId],
               WithinAbs(snap.totalUsd, tol));
    // 0.008 + (3000 x 2 + 400 x 10) / 1M for the admin; two billed Opus replies for the member.
    CHECK_THAT(snap.userSpent(u.adminId), WithinAbs(0.018, 1e-12));
    CHECK_THAT(snap.userSpent(u.memberId), WithinAbs(0.016, 1e-12));
    CHECK(snap.reservedUsd == 0.0);
    CHECK(store.monthTotals("2026-1").isErr());
}

TEST_CASE("Assistant usage: summary by day, model, skill and user", "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    const std::int64_t day = 86'400'000;
    auto row = [&](int userId, const std::string& model, const std::string& skill, double cost,
                   bool ok, std::int64_t at, long long ms) {
        AssistantUsageRow r;
        r.atEpochMs = at;
        r.userId = userId;
        r.provider = cost > 0 ? "claude" : "local";
        r.model = model;
        r.skill = skill;
        r.inputTokens = 100;
        r.outputTokens = 10;
        r.costUsd = cost;
        r.durationMs = ms;
        r.ok = ok;
        REQUIRE(store.record(r).isOk());
    };
    const auto now = nowMs();
    row(u.adminId, "TestModel-a", "answer", 0.5, true, now, 1000);
    row(u.adminId, "TestModel-a", "answer", 0.25, true, now - 2 * day, 3000);
    row(u.memberId, "TestModel-b", "navigate", 0.0, false, now - 3 * day, 500);
    row(u.memberId, "TestModel-a", "navigate", 0.1, true, now - 20 * day, 100);

    CHECK(store.summary("1y").isErr());
    CHECK(store.summary("").error().code == ErrorCode::BadRequest);

    auto week = store.summary("7d");
    REQUIRE(week.isOk());
    const auto& w = week.value();
    REQUIRE(w["days"].size() == 7);
    CHECK(w["days"][6]["day"] == w["to"]);
    CHECK(w["days"][0]["day"] == w["from"]);
    for (const auto& d : w["days"]) CHECK(d["requests"].is_number_integer());

    auto findUser = [](const JsonValue& list, int id) {
        for (const auto& e : list) if (e["user_id"].is_number() && e["user_id"] == id) return e;
        return JsonValue();
    };
    auto findKey = [](const JsonValue& list, const char* key, const std::string& v) {
        for (const auto& e : list) if (e[key] == v) return e;
        return JsonValue();
    };
    auto adminW = findUser(w["by_user"], u.adminId);
    REQUIRE(adminW.is_object());
    CHECK(adminW["requests"] == 2);
    CHECK(adminW["username"] == "_asusage_admin");
    CHECK_THAT(adminW["cost_usd"].get<double>(), WithinAbs(0.75, 1e-9));
    auto memberW = findUser(w["by_user"], u.memberId);
    CHECK(memberW["requests"] == 1);  // the 20-day-old row is outside 7 days
    auto modelB = findKey(w["by_model"], "model", "TestModel-b");
    CHECK(modelB["requests"] == 1);
    CHECK(modelB["provider"] == "local");
    CHECK(w["totals"]["failures"].get<long long>() >= 1);

    auto month = store.summary("30d");
    REQUIRE(month.isOk());
    CHECK(month.value()["days"].size() == 30);
    CHECK(findUser(month.value()["by_user"], u.memberId)["requests"] == 2);
    auto a = findKey(month.value()["by_model"], "model", "TestModel-a");
    CHECK(a["requests"] == 3);
    CHECK_THAT(a["cost_usd"].get<double>(), WithinAbs(0.85, 1e-9));
    CHECK(findKey(month.value()["by_skill"], "skill", "navigate")["requests"].get<long long>() >= 2);

    auto year = store.summary("12m");
    REQUIRE(year.isOk());
    CHECK(year.value()["days"].size() >= 365);
    CHECK(year.value()["days"].size() <= 366);
    CHECK(store.summary("3m").value()["days"].size() >= 89);
}

TEST_CASE("Assistant usage: requests today and this month for the widget (AC-135)",
          "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    auto before = store.requestCounts();
    REQUIRE(before.isOk());
    auto row = [&](std::int64_t at) {
        AssistantUsageRow r;
        r.atEpochMs = at;
        r.userId = u.memberId;
        r.provider = "local";
        r.model = "TestModel-count";
        r.skill = "answer";
        r.ok = true;
        REQUIRE(store.record(r).isOk());
    };
    const auto now = nowMs();
    row(now);
    row(now);
    row(now - 40LL * 86'400'000);  // last month or earlier: in neither count
    auto after = store.requestCounts();
    REQUIRE(after.isOk());
    CHECK(after.value().today - before.value().today == 2);
    CHECK(after.value().month - before.value().month == 2);
    CHECK(after.value().month >= after.value().today);
}

TEST_CASE("Assistant usage: rows older than 400 days roll up per day, model and skill (NF-15)",
          "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    const std::int64_t day = 86'400'000;
    // Noon, 500 days ago, in the server's own time zone: three rows on that one day.
    auto noon = u.db.queryOne(
        "SELECT (EXTRACT(EPOCH FROM ((((NOW() AT TIME ZONE $1)::date - 500) + TIME '12:00') "
        "AT TIME ZONE $1)) * 1000)::bigint AS ms",
        {store.timezone()});
    REQUIRE(noon);
    const std::int64_t old = noon->getInt64("ms");
    auto row = [&](int userId, const std::string& skill, double cost, bool ok, std::int64_t at,
                   long long ms) {
        AssistantUsageRow r;
        r.atEpochMs = at;
        r.userId = userId;
        r.provider = "claude";
        r.model = "TestModel-old";
        r.skill = skill;
        r.inputTokens = 100;
        r.outputTokens = 10;
        r.costUsd = cost;
        r.durationMs = ms;
        r.ok = ok;
        REQUIRE(store.record(r).isOk());
    };
    row(u.adminId, "answer", 0.1, true, old, 1000);
    row(u.memberId, "answer", 0.2, true, old + 60'000, 2000);
    row(u.adminId, "answer", 0.3, false, old + 120'000, 3000);   // a failure stays apart
    row(u.adminId, "navigate", 0.4, true, old - 3600'000, 500);  // other skill
    row(u.adminId, "answer", 0.5, true, nowMs() - 399 * day, 100);  // too young

    auto n = store.rollUp();
    REQUIRE(n.isOk());
    CHECK(n.value() >= 3);
    const std::string q = "SELECT count(*)::int AS n FROM assistant_usage WHERE model = 'TestModel-old' ";
    CHECK(u.count(q + "AND rolled_up") == 3);
    CHECK(u.count(q + "AND NOT rolled_up") == 1);
    CHECK(u.count(q + "AND rolled_up AND user_id IS NULL AND skill = 'answer' AND ok "
                      "AND requests = 2 AND cost_usd = 0.3 AND duration_ms = 3000 "
                      "AND input_tokens = 200 AND output_tokens = 20") == 1);
    CHECK(u.count(q + "AND rolled_up AND skill = 'answer' AND NOT ok AND requests = 1") == 1);
    // The roll-up row sits on that local day.
    CHECK(u.count(q + "AND rolled_up AND skill = 'answer' AND ok AND "
                      "(created_at AT TIME ZONE $1)::date = (NOW() AT TIME ZONE $1)::date - 500",
                  {store.timezone()}) == 1);
    // Running it again changes nothing.
    auto again = store.rollUp();
    REQUIRE(again.isOk());
    CHECK(u.count(q + "AND rolled_up") == 3);
    CHECK(u.count("SELECT COALESCE(SUM(requests), 0)::int AS n FROM assistant_usage "
                  "WHERE model = 'TestModel-old'") == 5);
}

// ─── Endpoints (AC-137, AC-157) ─────────────────────────────

namespace {

constexpr int kUsagePort = 18977;

int statusOf(const std::string& resp) {
    auto sp = resp.find(' ');
    return sp == std::string::npos ? 0 : std::atoi(resp.c_str() + sp + 1);
}
std::string bodyOf(const std::string& resp) {
    auto p = resp.find("\r\n\r\n");
    return p == std::string::npos ? "" : resp.substr(p + 4);
}

struct UsageServer {
    Database db{test::makeTestDbConfig(2)};
    std::unique_ptr<Server> server;
    std::thread thread;
    bool ready = false;
    std::string adminToken, memberToken;
    int adminId = 0, memberId = 0;

    // extraConf: more server.conf lines (e.g. storage_browse_roots=...).
    explicit UsageServer(const std::string& extraConf = "") {
        test::ensureCryptoInit();
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        const std::string hash = Crypto::hashPassword("UsagePass123!");
        db.execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                   "('_asusagehttp_admin', '_asusagehttp_admin@test.com', $1, 'admin'),"
                   "('_asusagehttp_member', '_asusagehttp_member@test.com', $1, 'member')", {hash});
        adminId = db.queryOne("SELECT id FROM users WHERE username = '_asusagehttp_admin'")->getInt("id");
        memberId = db.queryOne("SELECT id FROM users WHERE username = '_asusagehttp_member'")->getInt("id");

        std::filesystem::create_directories("/tmp/forge_test_dist_asusage");
        { std::ofstream f("/tmp/forge_test_dist_asusage/index.html"); f << "<html></html>"; }
        std::filesystem::create_directories("/tmp/forge_no_migrations_asusage");
        std::filesystem::create_directories("/tmp/forge_test_asusage_storage");
        {
            std::ofstream f("/tmp/forge_test_asusage_server.conf");
            f << "port=" << kUsagePort << "\n"
              << "listen_address=127.0.0.1\n"
              << "frontend_dist_path=/tmp/forge_test_dist_asusage\n"
              << "storage_path=/tmp/forge_test_asusage_storage\n"
              << "db_connection=" << test::TEST_DB_CONN << "\n"
              << "db_pool_size=2\n"
              << "jwt_secret=test_jwt_secret_asusage\n"
              << "migrations_path=/tmp/forge_no_migrations_asusage\n"
              << "log_level=error\n"
              << "general_rate_limit_max=10000\n"
              << "general_rate_limit_refill=1000\n"
              << "assistant_enabled=true\n"
              << "assistant_provider=local\n"
              << "assistant_llm_url=http://127.0.0.1:9\n"
              << "assistant_models_dir=/tmp/forge_test_asusage_models\n"
              << extraConf;
        }
        auto config = Config::load("/tmp/forge_test_asusage_server.conf");
        server = std::make_unique<Server>(config);
        thread = std::thread([this] { server->run(); });
        ready = test::wait_for_server(kUsagePort);
        if (ready) {
            adminToken = login("_asusagehttp_admin");
            memberToken = login("_asusagehttp_member");
        }
    }
    ~UsageServer() {
        server->shutdown();
        thread.join();
        cleanup();
        std::filesystem::remove_all("/tmp/forge_test_dist_asusage");
        std::filesystem::remove_all("/tmp/forge_no_migrations_asusage");
        std::filesystem::remove_all("/tmp/forge_test_asusage_storage");
        std::filesystem::remove_all("/tmp/forge_test_asusage_models");
        std::filesystem::remove("/tmp/forge_test_asusage_server.conf");
        Logger::setLevel(Logger::Level::DEBUG);
    }
    void cleanup() {
        db.execute("DELETE FROM sessions WHERE user_id IN "
                   "(SELECT id FROM users WHERE username LIKE '_asusagehttp_%')", {});
        db.execute("DELETE FROM users WHERE username LIKE '_asusagehttp_%'", {});
    }
    std::string login(const std::string& username) {
        std::string body = R"({"username_or_email":")" + username + R"(","password":"UsagePass123!"})";
        auto resp = test::send_http_request(
            kUsagePort, "POST /api/v1/auth/login HTTP/1.1\r\nHost: localhost\r\n"
                        "Content-Type: application/json\r\nContent-Length: " +
                            std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body);
        if (statusOf(resp) != 200) return "";
        return Json::parse(bodyOf(resp))["access_token"].get<std::string>();
    }
    std::string get(const std::string& path, const std::string& token) {
        return test::send_http_request(kUsagePort, "GET " + path + " HTTP/1.1\r\nHost: localhost\r\n"
                                                   "Authorization: Bearer " + token +
                                                   "\r\nConnection: close\r\n\r\n");
    }
    std::string send(const std::string& method, const std::string& path, const std::string& token,
                     const std::string& body) {
        return test::send_http_request(
            kUsagePort, method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n"
                        "Authorization: Bearer " + token + "\r\nContent-Type: application/json\r\n"
                        "Content-Length: " + std::to_string(body.size()) +
                        "\r\nConnection: close\r\n\r\n" + body);
    }
};

} // namespace

TEST_CASE("Assistant usage endpoints: own month for everyone, the summary for admins only",
          "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageServer s;
    REQUIRE(s.ready);
    REQUIRE_FALSE(s.adminToken.empty());
    REQUIRE_FALSE(s.memberToken.empty());

    // A member sees their own month and budget, never the total.
    auto mine = s.get("/api/v1/assistant/usage", s.memberToken);
    REQUIRE(statusOf(mine) == 200);
    auto m = Json::parse(bodyOf(mine));
    CHECK(m["month"] == SpendLedger::localMonth());
    CHECK(m["spent_usd"] == 0.0);
    CHECK(m["budget_usd"] == 10.0);
    CHECK(m["provider"] == "local");
    CHECK_FALSE(m.contains("total_usd"));
    CHECK_FALSE(m.contains("ceiling_usd"));

    auto adm = s.get("/api/v1/assistant/usage", s.adminToken);
    REQUIRE(statusOf(adm) == 200);
    auto a = Json::parse(bodyOf(adm));
    CHECK(a["budget_usd"] == 150.0);
    CHECK(a["ceiling_usd"] == 200.0);
    CHECK(a.contains("total_usd"));
    // The widget's counts (AC-135): admins only.
    CHECK(a["requests_today"].is_number_integer());
    CHECK(a["requests_month"].is_number_integer());
    CHECK(a["requests_month"].get<long long>() >= a["requests_today"].get<long long>());
    CHECK_FALSE(m.contains("requests_today"));
    CHECK_FALSE(m.contains("requests_month"));

    // The summary: 403 for members, 200 for the admin, 400 for a bad range.
    CHECK(statusOf(s.get("/api/v1/assistant/usage/summary", s.memberToken)) == 403);
    CHECK(statusOf(s.get("/api/v1/assistant/usage/summary?range=7d", s.memberToken)) == 403);
    CHECK(statusOf(s.get("/api/v1/assistant/usage/summary", "")) == 401);
    auto sum = s.get("/api/v1/assistant/usage/summary?range=7d", s.adminToken);
    REQUIRE(statusOf(sum) == 200);
    auto j = Json::parse(bodyOf(sum));
    CHECK(j["range"] == "7d");
    CHECK(j["days"].size() == 7);
    CHECK(j.contains("by_model"));
    CHECK(j.contains("by_skill"));
    CHECK(j.contains("by_user"));
    CHECK(j["totals"].contains("avg_duration_ms"));
    CHECK(Json::parse(bodyOf(s.get("/api/v1/assistant/usage/summary", s.adminToken)))["range"] == "30d");
    CHECK(statusOf(s.get("/api/v1/assistant/usage/summary?range=5y", s.adminToken)) == 400);
}

// ─── Quality: feedback and the per-group table (Fix 7, migration 026) ─────

TEST_CASE("Fix 7: thumbs update only the caller's own reply; by_group sums them",
          "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    auto row = [&](int userId, const std::string& group, const std::string& model,
                   const std::string& requestId, bool ok, long long ms, double cost) {
        AssistantUsageRow r;
        r.atEpochMs = nowMs();
        r.userId = userId;
        r.provider = cost > 0 ? "claude" : "local";
        r.model = model;
        r.skill = "x";
        r.skillGroup = group;
        r.requestId = requestId;
        r.ok = ok;
        r.durationMs = ms;
        r.costUsd = cost;
        REQUIRE(store.record(r).isOk());
    };
    const std::string a = Crypto::randomHex(16), b = Crypto::randomHex(16),
                      c = Crypto::randomHex(16), d = Crypto::randomHex(16);
    row(u.memberId, "music", "TestModel-small", a, true, 400, 0.0);
    row(u.memberId, "music", "TestModel-small", b, false, 800, 0.0);
    row(u.adminId, "music", "TestModel-small", c, true, 600, 0.0);
    row(u.adminId, "calendar", "TestModel-big", d, true, 2000, 0.02);

    CHECK(store.rate(u.memberId, a, 1).isOk());
    CHECK(store.rate(u.memberId, b, -1).isOk());
    CHECK(store.rate(u.adminId, c, -1).isOk());
    // Someone else's reply looks missing, and stays as it was.
    auto other = store.rate(u.memberId, d, 1);
    REQUIRE(other.isErr());
    CHECK(other.error().code == ErrorCode::NotFound);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE request_id = $1 "
                  "AND rating IS NULL", {d}) == 1);
    CHECK(store.rate(u.memberId, "nope", 1).error().code == ErrorCode::NotFound);
    CHECK(store.rate(u.memberId, a, 2).error().code == ErrorCode::BadRequest);
    // 0 clears; rating again sets it back.
    CHECK(store.rate(u.adminId, c, 0).isOk());
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE request_id = $1 "
                  "AND rating IS NULL", {c}) == 1);
    CHECK(store.rate(u.adminId, c, 1).isOk());

    auto sum = store.summary("7d");
    REQUIRE(sum.isOk());
    JsonValue music, calendar;
    for (const auto& g : sum.value()["by_group"]) {
        if (g["model"] == "TestModel-small") music = g;
        if (g["model"] == "TestModel-big") calendar = g;
    }
    REQUIRE(music.is_object());
    CHECK(music["group"] == "music");
    CHECK(music["provider"] == "local");
    CHECK(music["requests"] == 3);
    CHECK(music["failures"] == 1);
    CHECK(music["avg_duration_ms"] == 600);
    CHECK(music["good"] == 2);
    CHECK(music["bad"] == 1);
    REQUIRE(calendar.is_object());
    CHECK(calendar["group"] == "calendar");
    CHECK(calendar["good"] == 0);
    CHECK_THAT(calendar["cost_usd"].get<double>(), WithinAbs(0.02, 1e-9));
}

TEST_CASE("Item 19: router rows add cost but not requests; thumbs rate the pick row",
          "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    auto before = store.requestCounts();
    REQUIRE(before.isOk());
    auto row = [&](const std::string& stage, const std::string& model, const std::string& skill,
                   const std::string& requestId, bool ok, double cost) {
        AssistantUsageRow r;
        r.atEpochMs = nowMs();
        r.userId = u.memberId;
        r.provider = "claude";
        r.model = model;
        r.skill = skill;
        r.skillGroup = "music";
        r.requestId = requestId;
        r.stage = stage;
        r.ok = ok;
        r.durationMs = stage == "router" ? 100 : 900;
        r.costUsd = cost;
        r.inputTokens = 50;
        REQUIRE(store.record(r).isOk());
    };
    const std::string a = Crypto::randomHex(16), b = Crypto::randomHex(16);
    row("router", "TestModel-router", "", a, true, 0.001);
    row("pick", "TestModel-pick", "tune", a, true, 0.05);
    row("router", "TestModel-router", "", b, false, 0.001);  // router named no known group
    row("pick", "TestModel-pick", "help", b, true, 0.04);
    // Two rows share each request id (the unique index is per stage).
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE request_id = $1", {a}) == 2);

    // Request counts: two turns, not four.
    auto after = store.requestCounts();
    REQUIRE(after.isOk());
    CHECK(after.value().today - before.value().today == 2);
    CHECK(after.value().month - before.value().month == 2);

    // Feedback finds the pick row; the router row is never rated.
    REQUIRE(store.rate(u.memberId, a, 1).isOk());
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE request_id = $1 "
                  "AND stage = 'pick' AND rating = 1", {a}) == 1);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE request_id = $1 "
                  "AND stage = 'router' AND rating IS NULL", {a}) == 1);

    auto sum = store.summary("7d");
    REQUIRE(sum.isOk());
    const JsonValue& s = sum.value();
    // by_model: each model's own calls and cost.
    JsonValue routerModel, pickModel;
    for (const auto& m : s["by_model"]) {
        if (m["model"] == "TestModel-router") routerModel = m;
        if (m["model"] == "TestModel-pick") pickModel = m;
    }
    REQUIRE(routerModel.is_object());
    CHECK(routerModel["requests"] == 2);
    CHECK_THAT(routerModel["cost_usd"].get<double>(), WithinAbs(0.002, 1e-9));
    REQUIRE(pickModel.is_object());
    CHECK_THAT(pickModel["cost_usd"].get<double>(), WithinAbs(0.09, 1e-9));
    // by_group: one Router line (group "") and the music line, kept apart.
    JsonValue routerLine, musicLine;
    for (const auto& g : s["by_group"]) {
        if (g["model"] == "TestModel-router") routerLine = g;
        if (g["model"] == "TestModel-pick") musicLine = g;
    }
    REQUIRE(routerLine.is_object());
    CHECK(routerLine["stage"] == "router");
    CHECK(routerLine["group"] == "");
    CHECK(routerLine["requests"] == 2);
    CHECK(routerLine["failures"] == 1);
    CHECK(routerLine["avg_duration_ms"] == 100);
    REQUIRE(musicLine.is_object());
    CHECK(musicLine["stage"] == "pick");
    CHECK(musicLine["group"] == "music");
    CHECK(musicLine["requests"] == 2);
    CHECK(musicLine["failures"] == 0);
    CHECK(musicLine["good"] == 1);
    // by_skill holds picks only: no empty-skill entry from router rows of this test.
    for (const auto& k : s["by_skill"]) {
        if (k["skill"] == "tune") CHECK_THAT(k["cost_usd"].get<double>(), WithinAbs(0.05, 1e-9));
    }
    // by_user: the member's two turns, with the router's cost included.
    for (const auto& usr : s["by_user"]) {
        if (usr["user_id"] == u.memberId) {
            CHECK(usr["requests"] == 2);
            CHECK_THAT(usr["cost_usd"].get<double>(), WithinAbs(0.092, 1e-9));
        }
    }
}

TEST_CASE("Item 19: the roll-up keeps router and pick rows apart", "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    UsageDb u;
    AssistantUsageService store(u.db);
    const std::int64_t old = nowMs() - 500LL * 86400 * 1000;
    for (const char* stage : {"router", "pick", "router", "pick"}) {
        AssistantUsageRow r;
        r.atEpochMs = old;
        r.userId = u.memberId;
        r.provider = "local";
        r.model = "TestModel-rollup";
        r.skill = std::string(stage) == "pick" ? "tune" : "";
        r.stage = stage;
        r.ok = true;
        REQUIRE(store.record(r).isOk());
    }
    REQUIRE(store.rollUp().isOk());
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE model = 'TestModel-rollup' "
                  "AND rolled_up AND stage = 'router' AND requests = 2") == 1);
    CHECK(u.count("SELECT count(*)::int AS n FROM assistant_usage WHERE model = 'TestModel-rollup' "
                  "AND rolled_up AND stage = 'pick' AND requests = 2") == 1);
}

TEST_CASE("Fix 5: storage map endpoints are admin-only, validated and saved",
          "[assistant_usage][fix5][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Database db{test::makeTestDbConfig(1)};
    auto saved = db.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                             {StorageMap::kRuntimeKey});
    db.execute("DELETE FROM runtime_config WHERE key = $1", {StorageMap::kRuntimeKey});
    {
        UsageServer s;
        REQUIRE(s.ready);
        CHECK(statusOf(s.get("/api/v1/assistant/storage-map", "")) == 401);
        CHECK(statusOf(s.get("/api/v1/assistant/storage-map", s.memberToken)) == 403);
        CHECK(statusOf(s.send("PUT", "/api/v1/assistant/storage-map", s.memberToken,
                              R"({"entries":[]})")) == 403);
        auto empty = Json::parse(bodyOf(s.get("/api/v1/assistant/storage-map", s.adminToken)));
        CHECK(empty["entries"].empty());
        CHECK(empty["limits"]["max_entries"] == 50);
        CHECK(empty["limits"]["max_path"] == 200);

        auto bad = s.send("PUT", "/api/v1/assistant/storage-map", s.adminToken,
                          R"({"entries":[{"name":"Up","path":"/srv/../etc"}]})");
        CHECK(statusOf(bad) == 400);
        CHECK(bodyOf(bad).find("entries[0].path") != std::string::npos);
        CHECK(statusOf(s.send("PUT", "/api/v1/assistant/storage-map", s.adminToken, "{}")) == 400);
        CHECK_FALSE(db.queryOne("SELECT 1 FROM runtime_config WHERE key = $1", {StorageMap::kRuntimeKey}));

        auto put = s.send("PUT", "/api/v1/assistant/storage-map", s.adminToken,
                          R"({"entries":[{"name":" Library packs ","path":"/mnt/storage/library",)"
                          R"("note":"ZIM files"},{"name":"Backups","path":"/var/backups/forge",)"
                          R"("admin_only":true}]})");
        REQUIRE(statusOf(put) == 200);
        auto after = Json::parse(bodyOf(put));
        CHECK(after["entries"].size() == 2);
        CHECK(after["entries"][0]["name"] == "Library packs");  // trimmed
        CHECK(after["entries"][1]["admin_only"] == true);
        CHECK(after["entries"][1]["note"] == "");
        auto again = Json::parse(bodyOf(s.get("/api/v1/assistant/storage-map", s.adminToken)));
        CHECK(again["entries"] == after["entries"]);
    }
    db.execute("DELETE FROM runtime_config WHERE key = $1", {StorageMap::kRuntimeKey});
    if (saved) {
        db.execute("INSERT INTO runtime_config (key, value, updated_at) VALUES ($1, $2, NOW())",
                   {StorageMap::kRuntimeKey, saved->get("value")});
    }
}

TEST_CASE("Fix 25: folder picker endpoint is admin-only and stays inside the roots",
          "[assistant_usage][db_required][fix25]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    const std::filesystem::path base = "/tmp/forge_fb_http";
    std::filesystem::remove_all(base);
    std::filesystem::create_directories(base / "models" / "qwen");
    std::filesystem::create_directories(base / "library" / "zim");
    std::filesystem::create_directories(base / "outside");
    std::filesystem::create_directory_symlink(base / "outside", base / "models" / "trap");
    const std::string models = (base / "models").string(), library = (base / "library").string();
    {
        UsageServer off;
        REQUIRE(off.ready);
        auto map = Json::parse(bodyOf(off.get("/api/v1/assistant/storage-map", off.adminToken)));
        CHECK(map["browse_enabled"] == false);
        CHECK(statusOf(off.get("/api/v1/assistant/storage-map/browse", off.adminToken)) == 503);
    }
    {
        UsageServer s("storage_browse_roots=" + models + "," + library + "\n");
        REQUIRE(s.ready);
        // Folder reads run on the background worker: 202 pending first, then the answer.
        auto browse = [&s](const std::string& query) {
            auto r = s.get("/api/v1/assistant/storage-map/browse" + query, s.adminToken);
            for (int i = 0; i < 200 && statusOf(r) == 202; ++i) {
                CHECK(Json::parse(bodyOf(r))["pending"] == true);
                std::this_thread::sleep_for(std::chrono::milliseconds(20));
                r = s.get("/api/v1/assistant/storage-map/browse" + query, s.adminToken);
            }
            return r;
        };
        CHECK(statusOf(s.get("/api/v1/assistant/storage-map/browse", "")) == 401);
        CHECK(statusOf(s.get("/api/v1/assistant/storage-map/browse?path=" + models, s.memberToken)) == 403);
        auto map = Json::parse(bodyOf(s.get("/api/v1/assistant/storage-map", s.adminToken)));
        CHECK(map["browse_enabled"] == true);

        auto roots = s.get("/api/v1/assistant/storage-map/browse", s.adminToken);
        REQUIRE(statusOf(roots) == 200);
        auto r = Json::parse(bodyOf(roots));
        REQUIRE(r["folders"].size() == 2);
        CHECK(r["folders"][0]["path"] == models);

        auto page = browse("?path=" + models);
        REQUIRE(statusOf(page) == 200);
        auto p = Json::parse(bodyOf(page));
        REQUIRE(p["folders"].size() == 1);  // the trap symlink is not listed
        CHECK(p["folders"][0]["name"] == "qwen");

        // Encoded ".." is decoded first, then refused.
        CHECK(statusOf(s.get("/api/v1/assistant/storage-map/browse?path=" + models + "%2F..%2Foutside",
                             s.adminToken)) == 400);
        CHECK(statusOf(browse("?path=" + models + "/trap")) == 403);
        CHECK(statusOf(s.get("/api/v1/assistant/storage-map/browse?path=/etc", s.adminToken)) == 403);
        CHECK(statusOf(browse("?path=" + models + "/gone")) == 404);
    }
    std::filesystem::remove_all(base);
}

TEST_CASE("Fix 7: LLM settings and feedback endpoints", "[assistant_usage][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Database db{test::makeTestDbConfig(1)};
    auto saved = db.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                             {LlmSettings::kRuntimeKey});
    db.execute("DELETE FROM runtime_config WHERE key = $1", {LlmSettings::kRuntimeKey});
    {
        UsageServer s;
        REQUIRE(s.ready);

        // Admins only.
        CHECK(statusOf(s.get("/api/v1/assistant/settings", s.memberToken)) == 403);
        CHECK(statusOf(s.get("/api/v1/assistant/settings", "")) == 401);
        CHECK(statusOf(s.send("PUT", "/api/v1/assistant/settings", s.memberToken, "{}")) == 403);
        auto got = s.get("/api/v1/assistant/settings", s.adminToken);
        REQUIRE(statusOf(got) == 200);
        auto view = Json::parse(bodyOf(got));
        CHECK(view["settings"]["routing"] == true);
        CHECK(view["settings"]["default"]["provider"] == "local");
        CHECK(view["defaults_from_config"]["local"]["url"] == "http://127.0.0.1:9");
        CHECK(view["claude_models"].size() >= 3);
        CHECK(view["groups"].size() >= 5);
        CHECK(view["budgets"]["total_usd"] == 200.0);
        CHECK(bodyOf(got).find("api_key") == std::string::npos);

        // Invalid: 400 with the field, nothing saved.
        auto bad = s.send("PUT", "/api/v1/assistant/settings", s.adminToken,
                          R"({"local":{"temperature":3}})");
        CHECK(statusOf(bad) == 400);
        CHECK(bodyOf(bad).find("local.temperature") != std::string::npos);

        // Valid: saved and live; the usage line names the new default model.
        auto put = s.send("PUT", "/api/v1/assistant/settings", s.adminToken,
                          R"J({"local":{"model":"qwen3-8b","label":"Qwen3-8B (local)"},)J"
                          R"J("groups":{"music":{"provider":"local","model":"qwen3-1.7b"}}})J");
        REQUIRE(statusOf(put) == 200);
        auto after = Json::parse(bodyOf(put));
        CHECK(after["settings"]["local"]["model"] == "qwen3-8b");
        CHECK(after["settings"]["groups"]["music"]["model"] == "qwen3-1.7b");
        auto usage = Json::parse(bodyOf(s.get("/api/v1/assistant/usage", s.memberToken)));
        CHECK(usage["model"] == "Qwen3-8B (local)");
        CHECK(db.queryOne("SELECT 1 FROM runtime_config WHERE key = $1", {LlmSettings::kRuntimeKey}));

        // Feedback: signed in; own rows only; rating must be 1, -1 or 0.
        AssistantUsageService store(s.db);
        AssistantUsageRow r;
        r.atEpochMs = nowMs();
        r.userId = s.memberId;
        r.provider = "local";
        r.model = "TestModel-fb";
        r.requestId = Crypto::randomHex(16);
        r.ok = true;
        REQUIRE(store.record(r).isOk());
        const std::string body = R"({"request_id":")" + r.requestId + R"(","rating":1})";
        CHECK(statusOf(s.send("POST", "/api/v1/assistant/feedback", "", body)) == 401);
        CHECK(statusOf(s.send("POST", "/api/v1/assistant/feedback", s.adminToken, body)) == 404);
        CHECK(statusOf(s.send("POST", "/api/v1/assistant/feedback", s.memberToken,
                              R"({"request_id":")" + r.requestId + R"(","rating":5})")) == 400);
        CHECK(statusOf(s.send("POST", "/api/v1/assistant/feedback", s.memberToken,
                              R"({"rating":1})")) == 400);
        CHECK(statusOf(s.send("POST", "/api/v1/assistant/feedback", s.memberToken, body)) == 200);
        CHECK(db.queryOne("SELECT rating FROM assistant_usage WHERE request_id = $1",
                          {r.requestId})->getInt("rating") == 1);
        db.execute("DELETE FROM assistant_usage WHERE model = 'TestModel-fb'", {});
    }
    db.execute("DELETE FROM runtime_config WHERE key = $1", {LlmSettings::kRuntimeKey});
    if (saved) {
        db.execute("INSERT INTO runtime_config (key, value) VALUES ($1, $2)",
                   {LlmSettings::kRuntimeKey, saved->get("value")});
    }
}

TEST_CASE("Fix 24: local-models is admin-only and lists the folder when the endpoint is down",
          "[assistant_usage][fix24][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    std::filesystem::remove_all("/tmp/forge_test_asusage_models");
    std::filesystem::create_directories("/tmp/forge_test_asusage_models/sub");
    { std::ofstream f("/tmp/forge_test_asusage_models/Qwen3-8B-Q4_K_M.gguf"); f << "12345"; }
    { std::ofstream f("/tmp/forge_test_asusage_models/readme.txt"); f << "x"; }
    { std::ofstream f("/tmp/forge_test_asusage_models/sub/nested.gguf"); f << "x"; }
    UsageServer s;
    REQUIRE(s.ready);
    CHECK(statusOf(s.get("/api/v1/assistant/local-models", "")) == 401);
    CHECK(statusOf(s.get("/api/v1/assistant/local-models", s.memberToken)) == 403);

    // The first call answers at once (pending); the refresh runs off the event loop.
    JsonValue body;
    for (int i = 0; i < 100; ++i) {
        auto resp = s.get("/api/v1/assistant/local-models", s.adminToken);
        REQUIRE(statusOf(resp) == 200);
        body = Json::parse(bodyOf(resp));
        if (body["pending"] == false) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    REQUIRE(body["pending"] == false);
    CHECK(body["endpoint_url"] == "http://127.0.0.1:9");
    CHECK(body["endpoint_reachable"] == false);
    CHECK(body["models_dir"] == "/tmp/forge_test_asusage_models");
    REQUIRE(body["models"].size() == 1);
    CHECK(body["models"][0]["id"] == "Qwen3-8B-Q4_K_M");
    CHECK(body["models"][0]["file"] == "Qwen3-8B-Q4_K_M.gguf");
    CHECK(body["models"][0]["on_disk"] == true);
    CHECK(body["models"][0]["served"] == false);
    CHECK(body["models"][0]["size_bytes"] == 5);

    // refresh=1 starts a new look and says so.
    auto again = Json::parse(bodyOf(s.get("/api/v1/assistant/local-models?refresh=1", s.adminToken)));
    CHECK(again["pending"] == true);
}
