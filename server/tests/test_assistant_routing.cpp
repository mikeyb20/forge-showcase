// Fix 6/7: route like MoE (skill groups, a router call, then only that group's skills), per-group
// model routing, the admin LLM settings (validation, storage, live routing) and the local
// model's options. docs/assistant.md "Routing" and "LLM settings".
#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include "db/Database.h"
#include "services/AssistantService.h"
#include "services/assistant/AssistantSkills.h"
#include "services/assistant/LlmSettings.h"
#include "services/assistant/SkillGroups.h"
#include "util/Config.h"
#include "util/Logger.h"
#include "test_helpers.h"

#include <chrono>
#include <deque>
#include <optional>
#include <thread>
#include <mutex>
#include <set>

using namespace forge;

namespace {

// Answers from a script (the last answer repeats) and records every call.
class ScriptedLlm : public LlmClient {
public:
    ScriptedLlm(std::string label, std::vector<JsonValue> answers)
        : label_(std::move(label)), answers_(answers.begin(), answers.end()) {}
    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages, const OrderedJson& schema,
                                          LlmCall& call) override {
        std::lock_guard<std::mutex> lock(mu);
        call.provider = provider;
        call.model = label_;
        call.inputTokens += 10;
        call.outputTokens += 2;
        call.costUsd += cost;
        seen.push_back({messages, schema});
        if (failNext) {
            failNext = false;
            return SvcResult<LlmCompletion>::err(ServiceError::badGateway("broken"));
        }
        JsonValue a = answers_.front();
        if (answers_.size() > 1) answers_.pop_front();
        LlmCompletion c;
        c.json = a;
        c.model = label_;
        c.provider = "local";
        return SvcResult<LlmCompletion>::ok(std::move(c));
    }
    struct Seen {
        JsonValue messages;
        OrderedJson schema;
        std::string system() const { return messages[0]["content"].get<std::string>(); }
    };
    std::mutex mu;
    std::vector<Seen> seen;
    bool failNext = false;
    std::string provider = "local";
    double cost = 0.0;  // added to the call's cost on every call

private:
    std::string label_;
    std::deque<JsonValue> answers_;
};

Skill skill(const std::string& name, const std::string& group) {
    Skill s;
    s.name = name;
    s.description = "does " + name;
    s.group = group;
    s.run = [name](const SkillCall&) {
        SkillOutput o;
        o.message = "ran " + name;
        return SvcResult<SkillOutput>::ok(o);
    };
    return s;
}

// help + answer (site), list_events (calendar), tune + skip_song (music), sum (numbers).
SkillRegistry groupedRegistry() {
    SkillRegistry reg;
    reg.add(skill("help", "site"));
    reg.add(skill("answer", "site"));
    reg.add(skill("navigate", "site"));
    reg.add(skill("list_events", "calendar"));
    reg.add(skill("tune", "music"));
    reg.add(skill("skip_song", "music"));
    reg.add(skill("sum", "numbers"));
    return reg;
}

JsonValue pick(const std::string& name) { return {{"skill", name}, {"args", JsonValue::object()}}; }
JsonValue route(const std::string& group) { return {{"group", group}}; }

AssistantService::Request request(const std::string& message = "what's on tomorrow?") {
    AssistantService::Request r;
    r.userId = 5;
    r.message = message;
    r.timezone = "America/Toronto";
    r.nowLocal = "2026-12-08T09:00";
    return r;
}

std::shared_ptr<ModelRouting> routingWith(std::shared_ptr<LlmClient> def, bool enabled = true) {
    auto r = std::make_shared<ModelRouting>();
    r->enabled = enabled;
    r->defaultRoute.client = std::move(def);
    r->defaultRoute.generalAnswers = true;
    return r;
}

bool has(const std::string& hay, const std::string& needle) {
    return hay.find(needle) != std::string::npos;
}

} // namespace

// ─── Groups ─────────────────────────────────────────────────

TEST_CASE("Fix 6: every skill gets a group from the one table", "[assistant][routing]") {
    // Every service "wired" (the pointers are only captured, never used here), so every skill
    // AppContext can register is in the registry.
    alignas(64) static unsigned char dummy[64];
    void* p = dummy;
    AssistantServices all;
    all.notes = static_cast<NoteService*>(p);
    all.events = static_cast<EventService*>(p);
    all.search = static_cast<SearchService*>(p);
    all.notifications = static_cast<NotificationService*>(p);
    all.files = static_cast<FileService*>(p);
    all.media = static_cast<MediaService*>(p);
    all.todos = static_cast<TodoService*>(p);
    all.rates = static_cast<ExchangeRateService*>(p);
    all.projects = static_cast<ProjectService*>(p);
    all.automation = static_cast<AutomationStateService*>(p);
    all.stats = static_cast<SystemStatsService*>(p);
    all.db = static_cast<Database*>(p);
    all.weather = static_cast<WeatherService*>(p);
    all.dashboard = static_cast<DashboardService*>(p);
    all.storageMap = static_cast<StorageMapStore*>(p);
    all.generalAnswers = true;
    auto reg = buildAssistantSkills(all);
    REQUIRE(reg.skills().size() == 33);

    const std::set<std::string> site = {"help", "explain", "answer", "navigate", "search",
                                        "unread_notifications", "mark_notifications_read"};
    std::set<std::string> used;
    for (const auto& s : reg.skills()) {
        INFO(s.name);
        CHECK(isSkillGroup(s.group));
        // Only the site skills may be in site: anything else there fell through the table.
        if (s.group == "site") CHECK(site.count(s.name) == 1);
        used.insert(s.group);
    }
    // Every group has skills, and the groups stay small.
    for (const auto& g : skillGroups()) {
        INFO(g.name);
        CHECK(used.count(g.name) == 1);
        CHECK(g.name.size() <= 32);
        CHECK_FALSE(g.description.empty());
        CHECK_FALSE(g.summary.empty());
        int n = 0;
        for (const auto& s : reg.skills()) n += s.group == g.name ? 1 : 0;
        CHECK(n <= 7);
    }
    CHECK(skillGroupOf("some_new_skill") == "site");
    CHECK(reg.find("calculate")->group == "numbers");
    CHECK(reg.find("play_music")->group == "music");
    CHECK(reg.find("create_event")->group == "calendar");

    // Fix list 38: "what can you do?" gets one plain line per group, in the groups' order,
    // and none of the model-facing skill text (dates as YYYY-MM-DD, word limits).
    SkillCall call;
    call.userId = 1;
    call.args = JsonValue::object();
    auto help = reg.find("help")->run(call);
    REQUIRE(help.isOk());
    const auto& lines = help.value().data["groups"];
    REQUIRE(lines.size() == skillGroups().size());
    bool modelTextHasFormats = false;
    for (const auto& s : reg.skills()) {
        if (s.description.find("YYYY") != std::string::npos) modelTextHasFormats = true;
    }
    CHECK(modelTextHasFormats);  // the skills still carry them; help must not show them
    for (size_t i = 0; i < lines.size(); ++i) {
        const auto line = lines[i]["summary"].get<std::string>();
        INFO(line);
        CHECK(lines[i]["group"] == skillGroups()[i].name);
        CHECK(line == skillGroups()[i].summary);
        CHECK(line.find("YYYY") == std::string::npos);
        CHECK(line.find("under 500 words") == std::string::npos);
        for (const auto& s : reg.skills()) CHECK(line != s.description);
    }
}

TEST_CASE("Fix 6: a group's registry holds its skills plus help and answer", "[assistant][routing]") {
    auto reg = groupedRegistry();
    CHECK(reg.groups() == std::vector<std::string>{"site", "calendar", "music", "numbers"});
    auto music = reg.forGroup("music");
    std::vector<std::string> names;
    for (const auto& s : music.skills()) names.push_back(s.name);
    CHECK(names == std::vector<std::string>{"help", "answer", "tune", "skip_song"});
    CHECK(reg.forGroup("music", false).find("answer") == nullptr);
    CHECK(reg.forGroup("music", false).find("help") != nullptr);
}

// ─── Routed requests ────────────────────────────────────────

TEST_CASE("Fix 6: routing on makes two calls and stage 2 sees only the group's skills",
          "[assistant][routing]") {
    auto llm = std::make_shared<ScriptedLlm>(
        "Fake (local)", std::vector<JsonValue>{route("calendar"), pick("list_events")});
    AssistantService svc(groupedRegistry(), nullptr);
    svc.setRouting(routingWith(llm));
    std::vector<AssistantUsageRow> rows;
    svc.setUsageSink([&rows](const AssistantUsageRow& r) { rows.push_back(r); });

    auto r = svc.handle(request());
    REQUIRE(r.isOk());
    CHECK(r.value()["status"] == "done");
    CHECK(r.value()["skill"] == "list_events");
    REQUIRE(r.value()["request_id"].is_string());
    CHECK(r.value()["request_id"].get<std::string>().size() == 32);

    REQUIRE(llm->seen.size() == 2);
    // 1: the router: groups only, answer is {"group": enum}.
    const auto& router = llm->seen[0];
    CHECK(has(router.system(), "- calendar:"));
    CHECK(has(router.system(), "- music:"));
    CHECK(router.schema["properties"]["group"]["enum"].size() == 4);
    CHECK(router.schema["required"] == OrderedJson::array({"group"}));
    CHECK(router.schema["additionalProperties"] == false);
    CHECK(router.messages.back()["content"] == "what's on tomorrow?");
    // 2: calendar's own prompt and schema: no other group's skill anywhere.
    const auto& stage2 = llm->seen[1];
    const std::string sys = stage2.system();
    const std::string schema = stage2.schema.dump();
    CHECK(has(sys, "- list_events:"));
    CHECK(has(sys, "- help:"));
    CHECK(has(sys, "- answer:"));
    for (const char* other : {"tune", "skip_song", "sum", "navigate"}) {
        INFO(other);
        CHECK_FALSE(has(sys, std::string("- ") + other + ":"));
        CHECK_FALSE(has(schema, std::string("\"") + other + "\""));
    }
    CHECK(stage2.schema["anyOf"].size() == 3);  // help, answer, list_events
    CHECK(has(sys, "Now: 2026-12-08T09:00 (America/Toronto)"));

    // One usage row per call (item 19): the router's, then the pick's, each with its own
    // tokens, both with the routed group and the reply's id.
    REQUIRE(rows.size() == 2);
    const std::string requestId = r.value()["request_id"].get<std::string>();
    CHECK(rows[0].stage == "router");
    CHECK(rows[0].skill.empty());
    CHECK(rows[0].ok);
    CHECK(rows[1].stage == "pick");
    CHECK(rows[1].skill == "list_events");
    CHECK(rows[1].ok);
    for (const auto& row : rows) {
        CHECK(row.skillGroup == "calendar");
        CHECK(row.requestId == requestId);
        CHECK(row.inputTokens == 10);
        CHECK(row.outputTokens == 2);
    }
}

TEST_CASE("Item 19: the router's cost is booked under the router's model",
          "[assistant][routing]") {
    auto router = std::make_shared<ScriptedLlm>("Claude Haiku", std::vector<JsonValue>{route("music")});
    router->provider = "claude";
    router->cost = 0.001;
    auto big = std::make_shared<ScriptedLlm>("Claude Opus", std::vector<JsonValue>{pick("tune")});
    big->provider = "claude";
    big->cost = 0.05;
    auto routing = routingWith(big);
    routing->router.client = router;
    routing->groups["music"] = ModelRoute{big, true, "claude", "Claude Opus"};
    AssistantService svc(groupedRegistry(), nullptr);
    svc.setRouting(routing);
    std::vector<AssistantUsageRow> rows;
    svc.setUsageSink([&rows](const AssistantUsageRow& r) { rows.push_back(r); });

    SECTION("through handle()") {
        REQUIRE(svc.handle(request("play some jazz")).isOk());
    }
    SECTION("through the worker queue") {
        auto job = svc.submit(request("play some jazz"));
        REQUIRE(job.isOk());
        const std::string id = job.value()["job_id"].get<std::string>();
        std::optional<JsonValue> reply;
        for (int i = 0; i < 500 && !reply; ++i) {
            auto p = svc.poll(5, id);
            REQUIRE(p.isOk());
            reply = p.value();
            if (!reply) std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        REQUIRE(reply);
    }
    REQUIRE(rows.size() == 2);
    CHECK(rows[0].stage == "router");
    CHECK(rows[0].provider == "claude");
    CHECK(rows[0].model == "Claude Haiku");
    CHECK(rows[0].costUsd == Catch::Approx(0.001));
    CHECK(rows[1].stage == "pick");
    CHECK(rows[1].model == "Claude Opus");
    CHECK(rows[1].costUsd == Catch::Approx(0.05));
    CHECK(rows[1].skill == "tune");
    CHECK(rows[0].requestId == rows[1].requestId);
    CHECK(rows[0].atEpochMs > 0);
    CHECK(rows[1].atEpochMs >= rows[0].atEpochMs);
}

TEST_CASE("Item 19: a failed router call still gets its own row", "[assistant][routing]") {
    auto router = std::make_shared<ScriptedLlm>("Router", std::vector<JsonValue>{route("music")});
    router->failNext = true;
    auto def = std::make_shared<ScriptedLlm>("Default", std::vector<JsonValue>{pick("navigate")});
    auto routing = routingWith(def);
    routing->router.client = router;
    AssistantService svc(groupedRegistry(), nullptr);
    svc.setRouting(routing);
    std::vector<AssistantUsageRow> rows;
    svc.setUsageSink([&rows](const AssistantUsageRow& r) { rows.push_back(r); });
    REQUIRE(svc.handle(request()).isOk());
    REQUIRE(rows.size() == 2);
    CHECK(rows[0].stage == "router");
    CHECK(rows[0].model == "Router");
    CHECK_FALSE(rows[0].ok);
    CHECK(rows[1].stage == "pick");
    CHECK(rows[1].model == "Default");
    CHECK(rows[1].ok);
    CHECK(rows[1].skillGroup == "site");
}

TEST_CASE("Fix 6: a bad router answer falls back to the site group", "[assistant][routing]") {
    SECTION("unknown group") {
        auto llm = std::make_shared<ScriptedLlm>(
            "Fake (local)", std::vector<JsonValue>{route("weather"), pick("help")});
        AssistantService svc(groupedRegistry(), nullptr);
        svc.setRouting(routingWith(llm));
        auto r = svc.handle(request());
        REQUIRE(r.isOk());
        CHECK(r.value()["skill"] == "help");
        REQUIRE(llm->seen.size() == 2);
        const std::string sys = llm->seen[1].system();
        CHECK(has(sys, "- navigate:"));
        CHECK_FALSE(has(sys, "- list_events:"));
    }
    SECTION("no group at all, or the router call failed") {
        auto llm = std::make_shared<ScriptedLlm>(
            "Fake (local)", std::vector<JsonValue>{JsonValue{{"skill", "tune"}}, pick("navigate")});
        AssistantService svc(groupedRegistry(), nullptr);
        svc.setRouting(routingWith(llm));
        std::vector<AssistantUsageRow> rows;
        svc.setUsageSink([&rows](const AssistantUsageRow& r) { rows.push_back(r); });
        REQUIRE(svc.handle(request()).isOk());
        CHECK(rows.back().skillGroup == "site");

        llm->failNext = true;  // the router call itself fails
        auto r = svc.handle(request());
        REQUIRE(r.isOk());
        CHECK(r.value()["skill"] == "navigate");
        CHECK(rows.back().skillGroup == "site");
    }
    SECTION("stage 2 can't reach a skill of another group") {
        auto llm = std::make_shared<ScriptedLlm>(
            "Fake (local)", std::vector<JsonValue>{route("calendar"), pick("tune")});
        AssistantService svc(groupedRegistry(), nullptr);
        svc.setRouting(routingWith(llm));
        auto r = svc.handle(request());
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadGateway);
    }
}

TEST_CASE("Fix 6: each group can have its own model; local routes get no answer skill",
          "[assistant][routing]") {
    auto def = std::make_shared<ScriptedLlm>("Default", std::vector<JsonValue>{pick("help")});
    auto router = std::make_shared<ScriptedLlm>("Router", std::vector<JsonValue>{route("music")});
    auto small = std::make_shared<ScriptedLlm>("Small", std::vector<JsonValue>{pick("tune")});
    auto routing = routingWith(def);
    routing->router.client = router;
    routing->groups["music"] = ModelRoute{small, false, "local", "Small"};
    AssistantService svc(groupedRegistry(), nullptr);
    svc.setRouting(routing);

    auto r = svc.handle(request("play some jazz"));
    REQUIRE(r.isOk());
    CHECK(r.value()["skill"] == "tune");
    CHECK(router->seen.size() == 1);
    CHECK(small->seen.size() == 1);
    CHECK(def->seen.empty());
    CHECK_FALSE(has(small->seen[0].system(), "- answer:"));
    CHECK_FALSE(has(small->seen[0].schema.dump(), "\"answer\""));
    CHECK(has(small->seen[0].system(), "- help:"));
}

TEST_CASE("Fix 6: routing off sends every skill in one call; a swap applies to the next request",
          "[assistant][routing]") {
    auto llm = std::make_shared<ScriptedLlm>("Fake", std::vector<JsonValue>{pick("sum")});
    AssistantService svc(groupedRegistry(), nullptr);
    svc.setRouting(routingWith(llm, false));
    std::vector<AssistantUsageRow> rows;
    svc.setUsageSink([&rows](const AssistantUsageRow& r) { rows.push_back(r); });
    REQUIRE(svc.handle(request("2+2")).isOk());
    REQUIRE(llm->seen.size() == 1);
    CHECK(llm->seen[0].schema["anyOf"].size() == 7);
    REQUIRE(rows.size() == 1);  // routing off: one call, one row
    CHECK(rows.back().stage == "pick");
    CHECK(rows.back().skillGroup == "numbers");  // the picked skill's group

    // Swapped on: the next request is routed. Through the queue (worker threads) too.
    auto llm2 = std::make_shared<ScriptedLlm>(
        "Fake2", std::vector<JsonValue>{route("numbers"), pick("sum")});
    svc.setRouting(routingWith(llm2, true));
    auto job = svc.submit(request("2+2"));
    REQUIRE(job.isOk());
    const std::string id = job.value()["job_id"].get<std::string>();
    std::optional<JsonValue> reply;
    for (int i = 0; i < 500 && !reply; ++i) {
        auto p = svc.poll(5, id);
        REQUIRE(p.isOk());
        reply = p.value();
        if (!reply) std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    REQUIRE(reply);
    CHECK((*reply)["skill"] == "sum");
    CHECK((*reply)["request_id"].is_string());
    CHECK(llm2->seen.size() == 2);
    CHECK(llm->seen.size() == 1);
    CHECK(rows.back().skillGroup == "numbers");
    CHECK(rows.back().requestId == (*reply)["request_id"].get<std::string>());
}

// ─── Local model options ────────────────────────────────────

TEST_CASE("Fix 7: the local model gets the settings' sampling, stops and system prompt",
          "[assistant][routing]") {
    HttpLlmClient::Options o;
    o.baseUrl = "http://127.0.0.1:9";
    o.model = "qwen3-8b";
    o.temperature = 0.7;
    o.topP = 0.9;
    o.maxTokens = 300;
    o.stop = {"</s>", "###"};
    o.systemPrompt = "Be brief.";
    HttpLlmClient client(o);
    CHECK(client.label() == "qwen3-8b (local)");
    JsonValue msgs = JsonValue::array({{{"role", "system"}, {"content", "Forge rules"}},
                                       {{"role", "user"}, {"content", "hi"}}});
    auto req = client.buildRequest(msgs, OrderedJson{{"type", "object"}});
    CHECK(req["temperature"] == 0.7);
    CHECK(req["top_p"] == 0.9);
    CHECK(req["max_tokens"] == 300);
    CHECK(req["stop"] == OrderedJson::array({"</s>", "###"}));
    CHECK(req["messages"][0]["content"] == "Be brief.\n\nForge rules");
    CHECK(req["model"] == "qwen3-8b");

    // The old constructor sends what it always did: temperature 0, no top_p or stop.
    HttpLlmClient old("http://127.0.0.1:9", "m", 20, 256, "M (local)");
    auto oldReq = old.buildRequest(msgs, OrderedJson{{"type", "object"}});
    CHECK(oldReq["temperature"] == 0.0);
    CHECK_FALSE(oldReq.contains("top_p"));
    CHECK_FALSE(oldReq.contains("stop"));
    CHECK(oldReq["messages"][0]["content"] == "Forge rules");
}

TEST_CASE("Fix 7: history is trimmed, oldest first, to the context length", "[assistant][routing]") {
    JsonValue msgs = JsonValue::array();
    msgs.push_back({{"role", "system"}, {"content", std::string(400, 's')}});
    for (int i = 0; i < 6; ++i) {
        msgs.push_back({{"role", i % 2 ? "assistant" : "user"}, {"content", std::string(400, 'a' + i)}});
    }
    msgs.push_back({{"role", "user"}, {"content", "now"}});
    // No limit: as is.
    CHECK(HttpLlmClient::trimToContext(msgs, 0, 0, 100) == msgs);
    // Room for the system message, the question and about two history turns.
    auto trimmed = HttpLlmClient::trimToContext(msgs, 0, 100 + 1300 / 4, 100);
    REQUIRE(trimmed.size() < msgs.size());
    CHECK(trimmed[0] == msgs[0]);
    CHECK(trimmed.back()["content"] == "now");
    CHECK(trimmed[1]["role"] == "user");  // never starts with an assistant turn
    CHECK(trimmed[trimmed.size() - 2] == msgs[msgs.size() - 2]);  // the newest turns stay
    // Far too small: system + question remain.
    auto bare = HttpLlmClient::trimToContext(msgs, 0, 120, 100);
    REQUIRE(bare.size() == 2);
    CHECK(bare[0]["role"] == "system");
    CHECK(bare[1]["content"] == "now");
}

// ─── Settings ───────────────────────────────────────────────

TEST_CASE("Fix 7: LLM settings default to server.conf and validate every field",
          "[assistant][routing]") {
    Config c;
    c.set("assistant_provider", "claude");
    c.set("assistant_llm_url", "http://127.0.0.1:8091");
    c.set("assistant_max_tokens", "300");
    c.set("assistant_claude_effort", "medium");
    auto d = LlmSettings::fromConfig(c);
    CHECK(d.routing);
    CHECK(d.defaultModel.provider == "claude");
    CHECK(d.local.maxTokens == 300);
    CHECK(d.local.label == "Qwen3-4B (local)");
    CHECK(d.local.contextLength == 4096);
    CHECK(d.claude.effort == "medium");
    CHECK_FALSE(d.validate());

    auto bad = [&d](JsonValue body) {
        auto r = LlmSettings::fromJson(body, d);
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadRequest);
        return r.error().message;
    };
    CHECK(has(bad({{"local", {{"temperature", 2.5}}}}), "local.temperature"));
    CHECK(has(bad({{"local", {{"temperature", "hot"}}}}), "local.temperature"));
    CHECK(has(bad({{"local", {{"top_p", 1.1}}}}), "local.top_p"));
    CHECK(has(bad({{"local", {{"max_tokens", 15}}}}), "local.max_tokens"));
    CHECK(has(bad({{"local", {{"max_tokens", 32001}}}}), "local.max_tokens"));
    CHECK(has(bad({{"local", {{"context_length", 511}}}}), "local.context_length"));
    CHECK(has(bad({{"local", {{"context_length", 1000001}}}}), "local.context_length"));
    CHECK(has(bad({{"local", {{"stop", {"a", "b", "c", "d", "e"}}}}}), "local.stop"));
    CHECK(has(bad({{"local", {{"stop", {std::string(33, 'x')}}}}}), "local.stop"));
    CHECK(has(bad({{"local", {{"system_prompt", std::string(2001, 'x')}}}}), "local.system_prompt"));
    CHECK(has(bad({{"local", {{"url", "ftp://box/"}}}}), "local.url"));
    CHECK(has(bad({{"local", {{"url", "file:///etc/passwd"}}}}), "local.url"));
    CHECK(has(bad({{"local", {{"timeout_seconds", 0}}}}), "local.timeout_seconds"));
    CHECK(has(bad({{"local", {{"timeout_seconds", 301}}}}), "local.timeout_seconds"));
    CHECK(has(bad({{"claude", {{"model", "gpt-9"}}}}), "claude.model"));
    CHECK(has(bad({{"claude", {{"effort", "extreme"}}}}), "claude.effort"));
    CHECK(has(bad({{"claude", {{"max_tokens", 40000}}}}), "claude.max_tokens"));
    CHECK(has(bad({{"default", {{"provider", "openai"}}}}), "default.provider"));
    CHECK(has(bad({{"groups", {{"weather", {{"provider", "local"}}}}}}), "groups.weather"));
    CHECK(has(bad({{"groups", {{"music", {{"provider", "claude"}, {"model", "claude-x"}}}}}}),
              "groups.music.model"));
    CHECK(has(bad({{"routing", "yes"}}), "routing"));
    CHECK(has(bad(JsonValue::array()), "object"));

    // A good change: keys left out keep their values; an override equal to the default drops.
    auto ok = LlmSettings::fromJson(
        {{"routing", false},
         {"router", {{"provider", "local"}, {"model", ""}}},
         {"groups", {{"music", {{"provider", "local"}, {"model", "qwen3-1.7b"}}},
                     {"site", {{"provider", "claude"}, {"model", ""}}}}},
         {"local", {{"temperature", 0.2}, {"top_p", 0.95}, {"stop", {"###"}},
                    {"system_prompt", "Short answers."}, {"context_length", 8192}}},
         {"claude", {{"model", "claude-sonnet-5-5"}, {"effort", "high"}, {"max_tokens", 2000}}}},
        d);
    REQUIRE(ok.isOk());
    const auto& s = ok.value();
    CHECK_FALSE(s.routing);
    CHECK(s.groups.size() == 1);
    CHECK(s.groups.at("music").model == "qwen3-1.7b");
    CHECK(s.local.maxTokens == 300);  // kept
    CHECK(s.local.url == "http://127.0.0.1:8091");
    CHECK(s.claude.model == "claude-sonnet-5-5");
    CHECK(s.labelFor(s.defaultModel) == "Claude Sonnet 5.5");
    CHECK(s.labelFor(s.groups.at("music")) == "qwen3-1.7b (local)");
    CHECK(s.labelFor(*s.router) == "Qwen3-4B (local)");

    // JSON round trip.
    auto again = LlmSettings::fromJson(s.toJson(), LlmSettings{});
    REQUIRE(again.isOk());
    CHECK(again.value().toJson() == s.toJson());
    // router null = the default model routes.
    auto noRouter = LlmSettings::fromJson({{"router", nullptr}}, s);
    REQUIRE(noRouter.isOk());
    CHECK_FALSE(noRouter.value().router.has_value());
    // The API key is never part of the settings.
    CHECK_FALSE(has(s.toJson().dump(), "key"));
}

TEST_CASE("Fix 7: settings become routes; every Claude route shares the budgets",
          "[assistant][routing]") {
    LlmSettings s;
    s.local.url = "";  // no local fallback: a budget refusal comes back as it is
    s.defaultModel = {"claude", ""};
    s.groups["music"] = {"local", "qwen3-1.7b"};
    s.groups["numbers"] = {"claude", "claude-haiku-5-5"};
    s.groups["todos"] = {"claude", "claude-haiku-5-5"};
    s.router = ModelChoice{"claude", "claude-haiku-5-5"};
    ClaudeConfig base;
    base.apiKey = "sk-test-not-real";
    base.baseUrl = "http://127.0.0.1:9";
    base.prices = defaultClaudePrices(base.model);
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{});
    LlmSettingsService svc(nullptr, s, base, ledger);

    auto routing = svc.buildRouting(s);
    CHECK(routing->enabled);
    CHECK(routing->defaultRoute.model == "Claude Opus 5.5");
    CHECK(routing->defaultRoute.generalAnswers);
    CHECK(routing->groups.at("numbers").client == routing->groups.at("todos").client);  // shared
    CHECK(routing->groups.at("numbers").client == routing->router.client);
    CHECK(routing->groups.at("numbers").client != routing->defaultRoute.client);
    // Local with no URL: no client, so the group falls back to the default route.
    CHECK(routing->groups.at("music").client == nullptr);
    CHECK(routing->forGroup("music").client == routing->defaultRoute.client);
    CHECK_FALSE(routing->groups.at("music").generalAnswers);
    CHECK(routing->forGroup("calendar").client == routing->defaultRoute.client);

    // Haiku gets its own prices; Opus keeps server.conf's.
    CHECK(svc.claudeConfigFor("claude-haiku-5-5", s).prices->input == 0.10);
    CHECK(svc.claudeConfigFor("claude-haiku-5-5", s).usable());
    CHECK(svc.claudeConfigured(s));

    // A member at their $10 cap is refused by every Claude route, before any request is sent.
    ledger->record(7, 10.0);
    LlmCall call;
    call.userId = 7;
    JsonValue msgs = JsonValue::array({{{"role", "user"}, {"content", "hi"}}});
    for (const auto* r : {&routing->defaultRoute, &routing->groups.at("numbers")}) {
        auto out = r->client->completeJson(msgs, OrderedJson{{"type", "object"}}, call);
        REQUIRE(out.isErr());
        CHECK(out.error().message == "Your Claude budget for this month is used up");
    }

    // No key: not configured.
    ClaudeConfig noKey = base;
    noKey.apiKey.clear();
    LlmSettingsService svc2(nullptr, s, noKey, ledger);
    CHECK_FALSE(svc2.claudeConfigured(s));
}

TEST_CASE("Fix 7: LLM settings save to runtime_config and load back", "[assistant][routing][db_required]") {
    if (!test::canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Logger::setLevel(Logger::Level::ERROR);
    Database db{test::makeTestDbConfig(1)};
    auto saved = db.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                             {LlmSettings::kRuntimeKey});
    db.execute("DELETE FROM runtime_config WHERE key = $1", {LlmSettings::kRuntimeKey});

    LlmSettings defaults;
    ClaudeConfig base;
    auto ledger = std::make_shared<SpendLedger>(SpendLedger::Caps{});
    {
        LlmSettingsService svc(&db, defaults, base, ledger);
        svc.load();  // nothing saved: the defaults
        CHECK(svc.current().toJson() == defaults.toJson());
        auto bad = svc.update({{"local", {{"top_p", 3}}}}, 0);
        REQUIRE(bad.isErr());
        CHECK(svc.current().toJson() == defaults.toJson());  // nothing changed
        CHECK_FALSE(db.queryOne("SELECT 1 FROM runtime_config WHERE key = $1",
                                {LlmSettings::kRuntimeKey}));
        auto ok = svc.update({{"groups", {{"music", {{"provider", "local"}, {"model", "tiny"}}}}},
                              {"local", {{"temperature", 0.4}}}},
                             0);
        REQUIRE(ok.isOk());
        CHECK(svc.current().local.temperature == 0.4);
    }
    {
        LlmSettingsService svc(&db, defaults, base, ledger);
        svc.load();
        CHECK(svc.current().local.temperature == 0.4);
        CHECK(svc.current().groups.at("music").model == "tiny");
        auto view = svc.view(groupedRegistry());
        CHECK(view["settings"]["local"]["temperature"] == 0.4);
        CHECK(view["defaults_from_config"]["local"]["temperature"] == 0.0);
        CHECK(view["claude_models"].size() == 3);
        CHECK(view["budgets"]["admin_usd"] == 150.0);
        CHECK(view["budgets"]["user_usd"] == 10.0);
        CHECK(view["budgets"]["total_usd"] == 200.0);
        REQUIRE(view["groups"].size() == 4);
        CHECK(view["groups"][0]["name"] == "site");
        CHECK(view["groups"][0]["skills"].size() == 3);
    }
    // A broken saved value is ignored.
    db.execute("UPDATE runtime_config SET value = '{\"local\":{\"top_p\":9}}' WHERE key = $1",
               {LlmSettings::kRuntimeKey});
    {
        LlmSettingsService svc(&db, defaults, base, ledger);
        svc.load();
        CHECK(svc.current().local.topP == 1.0);
    }

    db.execute("DELETE FROM runtime_config WHERE key = $1", {LlmSettings::kRuntimeKey});
    if (saved) {
        db.execute("INSERT INTO runtime_config (key, value) VALUES ($1, $2)",
                   {LlmSettings::kRuntimeKey, saved->get("value")});
    }
    Logger::setLevel(Logger::Level::DEBUG);
}
