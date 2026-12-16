#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include "db/Database.h"
#include "services/AssistantService.h"
#include "services/assistant/AnthropicLlmClient.h"
#include "services/assistant/AssistantSkills.h"
#include "services/assistant/SpendLedger.h"
#include "util/Config.h"
#include "util/Logger.h"
#include "test_helpers.h"

#include <deque>
#include <memory>
#include <mutex>

using namespace forge;
using Catch::Matchers::WithinAbs;

namespace {

// Stands in for api.anthropic.com: scripted replies, records every request.
struct FakeApi {
    struct Call {
        std::string url;
        JsonValue body;
        std::vector<std::pair<std::string, std::string>> headers;
        int timeout = 0;
    };
    std::mutex mu;
    std::deque<HttpClientResponse> replies;
    std::vector<Call> calls;
    std::vector<int> sleeps;

    void push(int status, std::string body, std::unordered_map<std::string, std::string> headers = {}) {
        HttpClientResponse r;
        r.statusCode = status;
        r.body = std::move(body);
        r.headers = std::move(headers);
        replies.push_back(std::move(r));
    }
    AnthropicLlmClient::PostFn post() {
        return [this](const std::string& url, const std::string& body,
                      const std::vector<std::pair<std::string, std::string>>& headers, int timeout) {
            std::lock_guard<std::mutex> lock(mu);
            calls.push_back({url, Json::parse(body), headers, timeout});
            if (replies.empty()) return HttpClientResponse{};
            auto r = replies.front();
            replies.pop_front();
            return r;
        };
    }
    AnthropicLlmClient::SleepFn sleep() {
        return [this](int ms) { sleeps.push_back(ms); };
    }
    std::string header(std::size_t call, const std::string& name) const {
        for (const auto& [k, v] : calls.at(call).headers) {
            if (k == name) return v;
        }
        return "<missing>";
    }
};

ClaudeConfig testConfig() {
    ClaudeConfig c;
    c.apiKey = "sk-test-not-real";
    c.baseUrl = "http://fake.invalid";
    c.prices = defaultClaudePrices(c.model);
    return c;
}

// A Messages API response: thinking + fallback blocks before the text, like a real one can be.
std::string okBody(const std::string& text, const std::string& model = "claude-opus-5-5",
                   const std::string& stop = "end_turn", JsonValue usage = nullptr) {
    if (usage.is_null()) {
        usage = {{"input_tokens", 1000}, {"output_tokens", 200},
                 {"cache_read_input_tokens", 0}, {"cache_creation_input_tokens", 0}};
    }
    JsonValue body = {
        {"id", "msg_1"}, {"type", "message"}, {"role", "assistant"}, {"model", model},
        {"content", JsonValue::array({
             {{"type", "thinking"}, {"thinking", ""}, {"signature", "sig"}},
             {{"type", "fallback"}, {"from", {{"model", "claude-opus-5-5"}}}, {"to", {{"model", model}}}},
             {{"type", "text"}, {"text", text}},
         })},
        {"stop_reason", stop}, {"stop_details", nullptr}, {"usage", usage},
    };
    return body.dump();
}

const std::string kPick = R"({"skill":"echo","args":{"text":"hi"}})";

JsonValue chatMessages() {
    return JsonValue::array({
        {{"role", "system"}, {"content", "stable part"}},
        {{"role", "system"}, {"content", "Now: today"}},
        {{"role", "assistant"}, {"content", "orphan reply"}},
        {{"role", "user"}, {"content", "earlier question"}},
        {{"role", "assistant"}, {"content", "earlier answer"}},
        {{"role", "user"}, {"content", "what is 2+2?"}},
    });
}

OrderedJson echoSchema() {
    SkillRegistry reg;
    Skill s;
    s.name = "echo";
    s.description = "echo";
    s.argsSchema = {{"type", "object"},
                    {"properties", {{"text", {{"type", "string"}, {"minLength", 1}, {"maxLength", 10}}},
                                    {"n", {{"type", "integer"}, {"minimum", 1}, {"maximum", 5}}}}},
                    {"required", {"text"}},
                    {"additionalProperties", false}};
    s.run = [](const SkillCall& c) {
        SkillOutput o;
        o.data = {{"args", c.args}};
        o.message = "ran";
        return SvcResult<SkillOutput>::ok(o);
    };
    reg.add(std::move(s));
    return reg.pickSchema();
}

bool containsKeyword(const OrderedJson& j, const std::string& key) {
    if (j.is_object()) {
        for (auto it = j.begin(); it != j.end(); ++it) {
            if (it.key() == key && key != "properties") return true;
            if (containsKeyword(it.value(), key)) return true;
        }
    } else if (j.is_array()) {
        for (const auto& v : j) if (containsKeyword(v, key)) return true;
    }
    return false;
}

// Every object schema has additionalProperties:false and a required list.
bool objectsClosed(const OrderedJson& j) {
    if (j.is_array()) {
        for (const auto& v : j) if (!objectsClosed(v)) return false;
        return true;
    }
    if (!j.is_object()) return true;
    if (j.value("type", "") == "object" &&
        (!j.contains("required") || j.value("additionalProperties", true) != false)) {
        return false;
    }
    for (auto it = j.begin(); it != j.end(); ++it) {
        if (it.key() == "properties") {
            for (auto p = it.value().begin(); p != it.value().end(); ++p) {
                if (!objectsClosed(p.value())) return false;
            }
        } else if (!objectsClosed(it.value())) {
            return false;
        }
    }
    return true;
}

// Local model stand-in for fallback tests.
class FakeLocal : public LlmClient {
public:
    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue&, const OrderedJson&, LlmCall& call) override {
        ++calls;
        call.provider = "local";
        call.model = "Qwen3-4B (local)";
        LlmCompletion c;
        c.json = Json::parse(kPick);
        c.model = "Qwen3-4B (local)";
        c.provider = "local";
        return SvcResult<LlmCompletion>::ok(c);
    }
    int calls = 0;
};

} // namespace

TEST_CASE("Claude client: request shape", "[assistant_claude]") {
    FakeApi api;
    api.push(200, okBody(kPick));
    auto cfg = testConfig();
    AnthropicLlmClient client(cfg, nullptr, api.post(), api.sleep());

    auto r = client.completeJson(chatMessages(), echoSchema());
    REQUIRE(r.isOk());
    REQUIRE(api.calls.size() == 1);

    CHECK(api.calls[0].url == "http://fake.invalid/v1/messages");
    CHECK(api.calls[0].timeout == 60);
    CHECK(api.header(0, "x-api-key") == "sk-test-not-real");
    CHECK(api.header(0, "anthropic-version") == "2026-10-21");
    CHECK(api.header(0, "anthropic-beta") == "server-side-fallback-2026-07-01");
    CHECK(api.header(0, "content-type") == "application/json");

    const JsonValue& body = api.calls[0].body;
    CHECK(body["model"] == "claude-opus-5-5");
    CHECK(body["max_tokens"] == 4096);
    CHECK(body["fallbacks"] == "default");
    // The flattened pick schema's argument guide follows the caller's system text.
    const std::string system = body["system"];
    CHECK(system.rfind("stable part\n\nNow: today\n\nReply format:", 0) == 0);
    CHECK(system.find("- echo: text (string), n? (integer)\n") != std::string::npos);
    CHECK(body["output_config"]["effort"] == "low");
    CHECK(body["output_config"]["format"]["type"] == "json_schema");
    const auto& schema = body["output_config"]["format"]["schema"];
    CHECK_FALSE(schema.contains("anyOf"));
    CHECK(schema["properties"]["skill"]["enum"] == JsonValue::array({"echo"}));
    CHECK(schema["properties"]["args_json"]["type"] == "string");
    for (const char* banned : {"thinking", "temperature", "top_p", "top_k", "response_format"}) {
        CHECK_FALSE(body.contains(banned));
    }
    // user/assistant turns only, starting with the user; the leading orphan is dropped.
    const auto& msgs = body["messages"];
    REQUIRE(msgs.size() == 3);
    CHECK(msgs[0]["role"] == "user");
    CHECK(msgs[0]["content"] == "earlier question");
    CHECK(msgs[2]["content"] == "what is 2+2?");
    CHECK(msgs.back()["role"] == "user");  // never an assistant prefill
}

TEST_CASE("Claude client: schema sanitizer", "[assistant_claude]") {
    OrderedJson in = {{"type", "object"},
                      {"properties", {{"a", {{"type", "string"}, {"minLength", 1}, {"maxLength", 5},
                                             {"enum", {"x", "y"}}}},
                                      {"b", {{"type", "integer"}, {"minimum", 0}, {"maximum", 9},
                                             {"multipleOf", 3}}},
                                      {"c", {{"type", "object"},
                                             {"properties", {{"d", {{"type", "boolean"}}}}}}},
                                      {"e", {{"type", "array"}, {"minItems", 2}, {"maxItems", 4},
                                             {"uniqueItems", true},
                                             {"items", {{"type", "object"}}}}}}}};
    auto out = toClaudeSchema(in);
    for (const char* k : {"minLength", "maxLength", "minimum", "maximum", "multipleOf", "minItems",
                          "maxItems", "uniqueItems"}) {
        CHECK_FALSE(containsKeyword(out, k));
    }
    CHECK(objectsClosed(out));
    CHECK(out["properties"]["a"]["enum"].size() == 2);              // enums stay
    CHECK(out["properties"]["c"]["required"].empty());              // added
    CHECK(out["properties"]["e"]["items"]["additionalProperties"] == false);
    // Property order is kept (skill before args).
    CHECK(out["properties"].begin().key() == "a");

    // The real registry's pick schema comes out compliant, and the original is untouched.
    AssistantServices none;
    none.generalAnswers = true;
    auto pick = buildAssistantSkills(none).pickSchema();
    auto claude = toClaudeSchema(pick);
    CHECK(containsKeyword(pick, "maxLength"));
    CHECK_FALSE(containsKeyword(claude, "maxLength"));
    CHECK_FALSE(containsKeyword(claude, "minLength"));
    CHECK(objectsClosed(claude));
    CHECK(claude["anyOf"][0]["properties"].begin().key() == "skill");
}

TEST_CASE("Claude client: answer text comes from the first text block; label from the "
          "model that answered", "[assistant_claude]") {
    FakeApi api;
    api.push(200, okBody(kPick, "claude-opus-5"));  // a server-side fallback answered
    AnthropicLlmClient client(testConfig(), nullptr, api.post(), api.sleep());
    auto r = client.completeJson(chatMessages(), echoSchema());
    REQUIRE(r.isOk());
    CHECK(r.value().json["skill"] == "echo");
    CHECK(r.value().model == "Claude Opus 5");
    CHECK(r.value().provider == "claude");

    CHECK(claudeModelLabel("claude-opus-5-5") == "Claude Opus 5.5");
    CHECK(claudeModelLabel("claude-sonnet-5-5") == "Claude Sonnet 5.5");
    CHECK(claudeModelLabel("claude-haiku-4-5-20251001") == "Claude Haiku 4.5");
    CHECK(claudeModelLabel("qwen3") == "qwen3");

    SECTION("no text block, or text that is not a JSON object") {
        api.push(200, JsonValue{{"model", "claude-opus-5-5"}, {"stop_reason", "end_turn"},
                                {"content", JsonValue::array({{{"type", "thinking"}, {"thinking", ""}}})},
                                {"usage", JsonValue::object()}}.dump());
        auto none = client.completeJson(chatMessages(), echoSchema());
        REQUIRE(none.isErr());
        CHECK(none.error().code == ErrorCode::BadGateway);
        api.push(200, okBody("[1,2]"));
        CHECK(client.completeJson(chatMessages(), echoSchema()).error().code == ErrorCode::BadGateway);
    }
}

TEST_CASE("Claude client: refusal and max_tokens", "[assistant_claude]") {
    FakeApi api;
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{}, [] { return std::string("2026-12"); });
    AnthropicLlmClient client(testConfig(), ledger, api.post(), api.sleep());

    JsonValue refusal = Json::parse(okBody(""));
    refusal["stop_reason"] = "refusal";
    refusal["stop_details"] = {{"type", "refusal"}, {"category", "cyber"}, {"explanation", "x"}};
    refusal["content"] = JsonValue::array();
    api.push(200, refusal.dump());
    auto r = client.completeJson(chatMessages(), echoSchema());
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::BadRequest);
    CHECK(r.error().message == "Claude declined (cyber)");

    api.push(200, okBody(R"({"skill":"ec)", "claude-opus-5-5", "max_tokens"));
    auto cut = client.completeJson(chatMessages(), echoSchema());
    REQUIRE(cut.isErr());
    CHECK(cut.error().code == ErrorCode::BadGateway);

    // Both were billed: 2 x (1000 in x $4 + 200 out x $20) / 1M.
    CHECK_THAT(ledger->snapshot().totalUsd, WithinAbs(2 * 0.008, 1e-9));
    CHECK(ledger->snapshot().reservedUsd == 0.0);  // both holds settled

    // A refusal is not a reason to hand the request to the local model.
    api.push(200, refusal.dump());
    auto local = std::make_unique<FakeLocal>();
    FakeLocal* localPtr = local.get();
    FallbackLlmClient both(std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api.post(), api.sleep()),
                           std::move(local));
    CHECK(both.completeJson(chatMessages(), echoSchema()).isErr());
    CHECK(localPtr->calls == 0);
}

TEST_CASE("Claude client: cost from all four usage fields", "[assistant_claude]") {
    AnthropicLlmClient opus(testConfig(), nullptr, [](auto&&...) { return HttpClientResponse{}; });
    JsonValue usage = {{"input_tokens", 1000}, {"output_tokens", 2000},
                       {"cache_read_input_tokens", 3000}, {"cache_creation_input_tokens", 4000}};
    // (1000*4 + 2000*20 + 3000*0.20 + 4000*5) / 1e6
    CHECK_THAT(opus.costOf(usage, "claude-opus-5-5"), WithinAbs(0.0646, 1e-12));
    // Priced for whoever answered: Sonnet 5.5 (2 / 10 / 0.10 / 2.50).
    CHECK_THAT(opus.costOf(usage, "claude-sonnet-5-5"), WithinAbs(0.0323, 1e-12));
    // Unknown answering model: the configured prices.
    CHECK_THAT(opus.costOf(usage, "claude-new-9"), WithinAbs(0.0646, 1e-12));
    CHECK(opus.costOf(JsonValue::object(), "claude-opus-5-5") == 0.0);

    SECTION("config: defaults by model, overrides, unknown model") {
        Config c;
        c.set("assistant_claude_api_key", "k");
        auto def = ClaudeConfig::fromConfig(c);
        CHECK(def.usable());
        CHECK(def.model == "claude-opus-5-5");
        CHECK(def.caps.adminUsd == 150.0);
        CHECK(def.caps.userUsd == 10.0);
        CHECK(def.caps.totalUsd == 200.0);
        CHECK(def.effort == "low");
        CHECK(def.maxTokens == 4096);
        CHECK(def.timeoutSeconds == 60);
        CHECK(def.prices->output == 20.0);

        c.set("assistant_claude_model", "claude-haiku-5-5");
        c.set("assistant_claude_price_output", "0.75");
        auto haiku = ClaudeConfig::fromConfig(c);
        CHECK(haiku.usable());
        CHECK(haiku.prices->input == 0.10);
        CHECK(haiku.prices->output == 0.75);

        c.set("assistant_claude_model", "claude-future-9");
        auto unknown = ClaudeConfig::fromConfig(c);
        CHECK_FALSE(unknown.usable());
        CHECK(unknown.error.find("assistant_claude_price_") != std::string::npos);
        c.set("assistant_claude_price_input", "1");
        c.set("assistant_claude_price_cache_read", "0.1");
        c.set("assistant_claude_price_cache_write", "1.25");
        CHECK(ClaudeConfig::fromConfig(c).usable());

        c.set("assistant_claude_effort", "turbo");
        CHECK_FALSE(ClaudeConfig::fromConfig(c).usable());

        Config noKey;
        noKey.set("assistant_claude_api_key", "");
        CHECK_FALSE(ClaudeConfig::fromConfig(noKey).usable());
    }
}

// Budget tests (F-38) live in test_assistant_usage.cpp.

TEST_CASE("Claude client: retry rules", "[assistant_claude]") {
    FakeApi api;
    AnthropicLlmClient client(testConfig(), nullptr, api.post(), api.sleep());
    auto ask = [&] { return client.completeJson(chatMessages(), echoSchema()); };

    SECTION("429 waits for retry-after, then succeeds") {
        api.push(429, R"({"type":"error","error":{"type":"rate_limit_error","message":"slow"}})",
                 {{"retry-after", "3"}});
        api.push(200, okBody(kPick));
        CHECK(ask().isOk());
        CHECK(api.calls.size() == 2);
        CHECK(api.sleeps == std::vector<int>{3000});
    }
    SECTION("retry-after is capped at 5 s") {
        api.push(429, "{}", {{"retry-after", "30"}});
        api.push(200, okBody(kPick));
        CHECK(ask().isOk());
        CHECK(api.sleeps == std::vector<int>{5000});
    }
    SECTION("529 twice: one retry after 1 s, then bad gateway") {
        api.push(529, R"({"type":"error","error":{"type":"overloaded_error","message":"busy"}})");
        api.push(529, "{}");
        auto r = ask();
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
        CHECK(api.calls.size() == 2);
        CHECK(api.sleeps == std::vector<int>{1000});
    }
    SECTION("network failure and 500 are retried once") {
        api.push(0, "");
        api.push(500, "{}");
        CHECK(ask().error().code == ErrorCode::BadGateway);
        CHECK(api.calls.size() == 2);
    }
    SECTION("Anthropic-side spend limit: no retry") {
        api.push(429, R"({"type":"error","error":{"type":"rate_limit_error","message":"limit",)"
                      R"("details":{"error_code":"enforced_spend_limit_reached"}}})");
        auto r = ask();
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::ServiceUnavailable);
        CHECK(api.calls.size() == 1);
        CHECK(api.sleeps.empty());
    }
    SECTION("401 and 403: key rejected, no retry") {
        api.push(401, R"({"type":"error","error":{"type":"authentication_error","message":"bad key"}})");
        auto r = ask();
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::ServiceUnavailable);
        CHECK(r.error().message == "Claude API key rejected");
        api.push(403, "{}");
        CHECK(ask().error().message == "Claude API key rejected");
        CHECK(api.calls.size() == 2);
    }
    SECTION("400: bad request, no retry") {
        api.push(400, R"({"type":"error","error":{"type":"invalid_request_error","message":"x"}})");
        CHECK(ask().error().code == ErrorCode::BadRequest);
        CHECK(api.calls.size() == 1);
    }
}

TEST_CASE("Assistant over Claude: model label, fallback to local, usage", "[assistant_claude]") {
    auto registry = [] {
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
    };
    AssistantService::Request req;
    req.userId = 3;
    req.message = "hi";
    req.timezone = "America/Toronto";
    req.nowLocal = "2026-12-08T09:00";

    auto api = std::make_shared<FakeApi>();
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{}, [] { return std::string("2026-12"); });

    SECTION("Claude answers") {
        api->push(200, okBody(kPick));
        AssistantService svc(registry(),
                             std::make_unique<FallbackLlmClient>(
                                 std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api->post(), api->sleep()),
                                 std::make_unique<FakeLocal>()));
        int hookRuns = 0;
        svc.setEventLoopHook([&] { ++hookRuns; });
        auto r = svc.handle(req);
        REQUIRE(r.isOk());
        CHECK(r.value()["model"] == "Claude Opus 5.5");
        CHECK(r.value()["provider"] == "claude");
        CHECK(r.value()["fell_back"] == false);
        CHECK(hookRuns == 1);

        // Stable instructions first, the date after them.
        const std::string system = api->calls[0].body["system"].get<std::string>();
        CHECK(system.rfind("You are the assistant inside Forge", 0) == 0);
        CHECK(system.find("Skills:") < system.find("Now: 2026-12-08T09:00"));

        AssistantService::ProviderInfo info;
        info.provider = "claude";
        info.model = "Claude Opus 5.5";
        info.claudeConfigured = true;
        info.ledger = ledger;
        svc.setProviderInfo(info);
        auto u = svc.usage(3, "member");
        CHECK(u["month"] == "2026-12");
        CHECK_THAT(u["spent_usd"].get<double>(), WithinAbs(0.008, 1e-9));  // user 3 asked
        CHECK(u["budget_usd"] == 10.0);
        CHECK_FALSE(u.contains("total_usd"));
        CHECK_FALSE(u.contains("ceiling_usd"));
        auto a = svc.usage(1, "admin");
        CHECK(a["spent_usd"] == 0.0);
        CHECK(a["budget_usd"] == 150.0);
        CHECK_THAT(a["total_usd"].get<double>(), WithinAbs(0.008, 1e-9));
        CHECK(a["ceiling_usd"] == 200.0);
        CHECK(u["provider"] == "claude");
        CHECK(u["model"] == "Claude Opus 5.5");
        CHECK(u["claude_configured"] == true);
    }

    SECTION("no key: the local model answers and the reply says so") {
        auto cfg = testConfig();
        cfg.apiKey.clear();
        cfg.error = "Claude is not set up (no ANTHROPIC_API_KEY)";
        AssistantService svc(registry(),
                             std::make_unique<FallbackLlmClient>(
                                 std::make_unique<AnthropicLlmClient>(cfg, ledger, api->post(), api->sleep()),
                                 std::make_unique<FakeLocal>()));
        auto r = svc.handle(req);
        REQUIRE(r.isOk());
        CHECK(r.value()["model"] == "Qwen3-4B (local)");
        CHECK(r.value()["provider"] == "local");
        CHECK(r.value()["fell_back"] == true);
        CHECK(api->calls.empty());
    }

    SECTION("Anthropic down after a retry: local answers; without a local model the error stays") {
        api->push(503, "{}");
        api->push(503, "{}");
        AssistantService svc(registry(),
                             std::make_unique<FallbackLlmClient>(
                                 std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api->post(), api->sleep()),
                                 std::make_unique<FakeLocal>()));
        auto r = svc.handle(req);
        REQUIRE(r.isOk());
        CHECK(r.value()["fell_back"] == true);

        api->push(503, "{}");
        api->push(503, "{}");
        AssistantService alone(registry(),
                               std::make_unique<FallbackLlmClient>(
                                   std::make_unique<AnthropicLlmClient>(testConfig(), ledger, api->post(), api->sleep()),
                                   nullptr));
        auto e = alone.handle(req);
        REQUIRE(e.isErr());
        CHECK(e.error().code == ErrorCode::BadGateway);
    }

    SECTION("the answer skill exists only with generalAnswers") {
        AssistantServices off;
        CHECK(buildAssistantSkills(off).find("answer") == nullptr);
        AssistantServices on;
        on.generalAnswers = true;
        auto reg = buildAssistantSkills(on);
        const Skill* answer = reg.find("answer");
        REQUIRE(answer);
        SkillCall call{1, "member", {{"text", "Paris is the capital of France."}}, "UTC",
                       "2026-12-08T09:00"};
        auto out = answer->run(call);
        REQUIRE(out.isOk());
        CHECK(out.value().data["kind"] == "answer");
        CHECK(out.value().message == "Paris is the capital of France.");
    }
}

TEST_CASE("Claude client: pick schema is flat, so its grammar does not grow with the skills' "
          "arguments", "[assistant_claude]") {
    AssistantServices none;
    none.generalAnswers = true;
    auto pick = buildAssistantSkills(none).pickSchema();
    auto claude = toClaudePickSchema(pick);
    REQUIRE(claude.flattened);
    CHECK(objectsClosed(claude.schema));
    CHECK_FALSE(containsKeyword(claude.schema, "anyOf"));
    CHECK_FALSE(containsKeyword(claude.schema, "const"));
    CHECK(claude.schema["properties"].begin().key() == "skill");
    CHECK(claude.schema["properties"]["skill"]["enum"].size() == pick["anyOf"].size());
    CHECK(claude.schema["required"].size() == 2);
    // The guide names each skill's arguments; skills with none are left out.
    CHECK(claude.argsGuide.find("- help:") == std::string::npos);
    CHECK(claude.argsGuide.find("- navigate: page (home|calendar|") !=
          std::string::npos);

    // Not a pick schema: sanitized as before, not flattened.
    OrderedJson plain = {{"type", "object"}, {"properties", {{"a", {{"type", "string"}}}}}};
    auto passed = toClaudePickSchema(plain);
    CHECK_FALSE(passed.flattened);
    CHECK(passed.argsGuide.empty());
    CHECK(passed.schema == toClaudeSchema(plain));
}

TEST_CASE("Claude client: args_json comes back as args", "[assistant_claude]") {
    FakeApi api;
    api.push(200, okBody(R"({"skill":"echo","args_json":"{\"text\":\"hi\",\"n\":2}"})"));
    api.push(200, okBody(R"({"skill":"echo","args_json":"not json"})"));
    api.push(200, okBody(R"({"skill":"echo","args_json":"[1]"})"));
    AnthropicLlmClient client(testConfig(), nullptr, api.post(), api.sleep());

    auto r = client.completeJson(chatMessages(), echoSchema());
    REQUIRE(r.isOk());
    CHECK(r.value().json["skill"] == "echo");
    CHECK(r.value().json["args"]["text"] == "hi");
    CHECK(r.value().json["args"]["n"] == 2);
    CHECK_FALSE(r.value().json.contains("args_json"));

    for (int i = 0; i < 2; ++i) {
        auto bad = client.completeJson(chatMessages(), echoSchema());
        REQUIRE(bad.isErr());
        CHECK(bad.error().message == "Claude gave an unreadable answer");
    }
}
