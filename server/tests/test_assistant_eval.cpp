// Fix list 24 (step 3c): the MoE guard (runs every time) and the skill-accuracy eval (hidden).
// docs/assistant-eval.md says how to run the eval and holds the results.
#include <catch2/catch_test_macros.hpp>

#include "services/AssistantService.h"
#include "services/assistant/SkillGroups.h"
#include "assistant_eval_services.h"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <map>
#include <string>
#include <vector>

using namespace forge;
using namespace forge::test;

namespace {

// Never called: the guard and the eval don't run skills.
class NoModel : public LlmClient {
public:
    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue&, const OrderedJson&, LlmCall&) override {
        return SvcResult<LlmCompletion>::err(ServiceError::serviceUnavailable("no model"));
    }
};

std::string lower(std::string s) {
    for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

std::vector<std::string> splitList(const std::string& s) {
    std::vector<std::string> out;
    std::size_t p = 0;
    while (p <= s.size()) {
        auto c = s.find(',', p);
        if (c == std::string::npos) c = s.size();
        if (c > p) out.push_back(s.substr(p, c - p));
        p = c + 1;
    }
    return out;
}

std::string envOr(const char* name, const std::string& fallback) {
    const char* v = std::getenv(name);
    return v && *v ? v : fallback;
}

// One expected-argument check from assistant_eval.jsonl: {"eq": v} exact (strings compared
// without case), {"contains": "s"} substring without case, {"prefix": "s"}, {"one_of": [..]}.
bool argMatches(const JsonValue& got, const JsonValue& check) {
    auto str = [](const JsonValue& v) { return v.is_string() ? lower(v.get<std::string>()) : v.dump(); };
    if (check.contains("eq")) {
        const auto& want = check["eq"];
        if (want.is_string()) return got.is_string() && str(got) == str(want);
        if (want.is_number() && got.is_number()) return got.get<double>() == want.get<double>();
        return got == want;
    }
    if (check.contains("contains")) {
        if (got.is_array()) {
            for (const auto& g : got) if (str(g).find(str(check["contains"])) != std::string::npos) return true;
            return false;
        }
        return got.is_string() && str(got).find(str(check["contains"])) != std::string::npos;
    }
    if (check.contains("prefix")) return got.is_string() && str(got).rfind(str(check["prefix"]), 0) == 0;
    if (check.contains("one_of")) {
        for (const auto& w : check["one_of"]) if (argMatches(got, {{"eq", w}})) return true;
        return false;
    }
    return false;
}

struct Tally {
    int cases = 0, routerOk = 0, skillOk = 0, argsValid = 0, argsOk = 0, errors = 0;
    std::vector<long long> ms;
    long long routerTokens = 0, pickTokens = 0;

    void add(bool r, bool s, bool v, bool a, bool err, long long t, long long rt, long long pt) {
        ++cases;
        routerOk += r;
        skillOk += s;
        argsValid += v;
        argsOk += a;
        errors += err;
        ms.push_back(t);
        routerTokens += rt;
        pickTokens += pt;
    }
    long long pct(int n) const { return cases ? (100LL * n + cases / 2) / cases : 0; }
    long long quantile(double q) const {
        if (ms.empty()) return 0;
        auto v = ms;
        std::sort(v.begin(), v.end());
        return v[std::min(v.size() - 1, static_cast<std::size_t>(q * static_cast<double>(v.size() - 1) + 0.5))];
    }
    JsonValue json() const {
        return {{"cases", cases},
                {"router_accuracy_pct", pct(routerOk)},
                {"skill_accuracy_pct", pct(skillOk)},
                {"valid_args_pct", pct(argsValid)},
                {"args_correct_pct", pct(argsOk)},
                {"errors", errors},
                {"p50_ms", quantile(0.5)},
                {"p95_ms", quantile(0.95)},
                {"avg_router_prompt_tokens", cases ? routerTokens / cases : 0},
                {"avg_pick_prompt_tokens", cases ? pickTokens / cases : 0}};
    }
};

} // namespace

// Route like MoE (Michael, 2026-12-08): a skill added to one group may only grow that
// group's requests and its one line in the router prompt. Every other group's request stays
// exactly the same size.
TEST_CASE("Fix 24: MoE guard - a new skill grows only its own group's prompt",
          "[assistant][fix24][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    EvalServices s;
    for (bool answers : {false, true}) {
        AssistantService base(buildAssistantSkills(s.all(true)), std::make_unique<NoModel>(),
                              [] { return std::chrono::steady_clock::now(); }, 0);
        const auto groups = base.groupNames();
        REQUIRE(groups.size() == skillGroups().size());  // every group has a skill

        for (const auto& target : groups) {
            SkillRegistry reg = buildAssistantSkills(s.all(true));
            Skill extra;
            extra.name = "zz_guard_skill";
            extra.description = "A skill that only exists in this test.";
            extra.group = target;
            extra.argsSchema = OrderedJson::parse(
                R"({"type":"object","properties":{"x":{"type":"string"}},"required":["x"],"additionalProperties":false})");
            extra.run = [](const SkillCall&) { return SvcResult<SkillOutput>::ok({}); };
            reg.add(std::move(extra));
            AssistantService grown(std::move(reg), std::make_unique<NoModel>(),
                                   [] { return std::chrono::steady_clock::now(); }, 0);

            for (const auto& g : groups) {
                INFO("added to " << target << ", checking " << g << (answers ? " (+answer)" : ""));
                if (g == target) {
                    CHECK(grown.promptChars(g, answers) > base.promptChars(g, answers));
                } else {
                    CHECK(grown.promptChars(g, answers) == base.promptChars(g, answers));
                }
            }
            // The router prompt grows by the skill's name in its group's line, nothing else.
            INFO("router, added to " << target);
            CHECK(grown.routerPromptChars() == base.routerPromptChars() + std::string(", zz_guard_skill").size());
        }
    }
}

TEST_CASE("Fix 24: the golden set covers every group with at least 8 requests",
          "[assistant][fix24][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    EvalServices s;
    auto reg = buildAssistantSkills(s.all(false));
    std::ifstream in(std::string(FORGE_SOURCE_DIR) + "/tests/data/assistant_eval.jsonl");
    REQUIRE(in.good());
    std::map<std::string, int> perGroup;
    std::string line;
    int n = 0;
    while (std::getline(in, line)) {
        if (line.empty()) continue;
        auto c = Json::parse(line);
        ++n;
        INFO(c.dump());
        const Skill* sk = reg.find(c["skill"].get<std::string>());
        REQUIRE(sk);  // the expected skill exists...
        CHECK(SkillRegistry::groupOf(*sk) == c["group"].get<std::string>());  // ...in that group
        for (const auto& alt : c.value("also_ok", JsonValue::array())) CHECK(reg.find(alt.get<std::string>()));
        if (c.contains("args")) {
            for (auto it = c["args"].begin(); it != c["args"].end(); ++it) {
                CHECK(sk->argsSchema["properties"].contains(it.key()));  // checks name real args
            }
        }
        perGroup[c["group"].get<std::string>()]++;
    }
    CHECK(n >= 88);
    for (const auto& g : skillGroups()) {
        INFO(g.name);
        CHECK(perGroup[g.name] >= 8);
    }
}

// The skill-accuracy eval: every request in tests/data/assistant_eval.jsonl through the real
// router and group prompts of each local model, without running any skill.
//   FORGE_EVAL_MODELS=qwen3-4b-instruct-2507,qwen3.5-9b ./forge-tests "[assistant_eval]"
// FORGE_EVAL_URL (default http://127.0.0.1:8091), FORGE_EVAL_ROUTER (a model that routes for
// every model; default: each model routes for itself), FORGE_EVAL_OUT (JSON results, default
// /tmp/assistant-eval.json). scripts/assistant_eval.sh wraps it and prints a table.
TEST_CASE("Fix 24: skill-accuracy eval of local models", "[.][assistant_eval]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    const std::string url = envOr("FORGE_EVAL_URL", "http://127.0.0.1:8091");
    const auto models = splitList(envOr("FORGE_EVAL_MODELS", ""));
    if (models.empty()) { SKIP("FORGE_EVAL_MODELS not set"); }
    const std::string routerModel = envOr("FORGE_EVAL_ROUTER", "");
    const std::string outPath = envOr("FORGE_EVAL_OUT", "/tmp/assistant-eval.json");

    std::vector<JsonValue> cases;
    {
        std::ifstream in(std::string(FORGE_SOURCE_DIR) + "/tests/data/assistant_eval.jsonl");
        REQUIRE(in.good());
        std::string line;
        while (std::getline(in, line)) if (!line.empty()) cases.push_back(Json::parse(line));
    }

    EvalServices s;
    auto client = [&](const std::string& model) {
        HttpLlmClient::Options o;
        o.baseUrl = url;
        o.model = model;
        o.label = model;
        o.timeoutSeconds = 60;
        o.loadTimeoutSeconds = 300;
        o.maxTokens = 256;
        o.contextLength = 4096;
        return std::shared_ptr<LlmClient>(std::make_shared<HttpLlmClient>(o));
    };

    JsonValue results = {{"endpoint", url},
                         {"router", routerModel.empty() ? "each model" : routerModel},
                         {"cases", cases.size()},
                         {"now_local", "2026-11-22T11:30 America/Toronto"},
                         {"models", JsonValue::object()}};
    for (const auto& model : models) {
        // Local routes: no free-text answer skill (generalAnswers off), as on the settings page.
        AssistantService assistant(buildAssistantSkills(s.all(false)), std::make_unique<NoModel>(),
                                   [] { return std::chrono::steady_clock::now(); }, 0);
        auto routing = std::make_shared<ModelRouting>();
        routing->enabled = true;
        routing->defaultRoute.client = client(model);
        routing->defaultRoute.generalAnswers = false;
        routing->defaultRoute.provider = "local";
        routing->defaultRoute.model = model;
        if (!routerModel.empty()) {
            routing->router.client = client(routerModel);
            routing->router.generalAnswers = false;
            routing->router.provider = "local";
            routing->router.model = routerModel;
        }
        assistant.setRouting(routing);

        Tally all;
        std::map<std::string, Tally> byGroup;
        JsonValue misses = JsonValue::array();
        for (const auto& c : cases) {
            AssistantService::Request req;
            req.userId = 0;
            req.userRole = "member";
            req.message = c["message"].get<std::string>();
            req.timezone = "America/Toronto";
            req.nowLocal = "2026-11-22T11:30";  // a Sunday
            auto r = assistant.dryRun(req);
            REQUIRE(r.isOk());
            const JsonValue& d = r.value();
            const std::string wantGroup = c["group"].get<std::string>();
            const std::string wantSkill = c["skill"].get<std::string>();
            const std::string got = d["skill"].get<std::string>();
            bool skillOk = got == wantSkill;
            for (const auto& alt : c.value("also_ok", JsonValue::array())) skillOk = skillOk || alt == got;
            bool argsOk = got == wantSkill && d["args_valid"] == true;
            if (argsOk && c.contains("args")) {
                for (auto it = c["args"].begin(); it != c["args"].end(); ++it) {
                    const JsonValue& v = d["args"].contains(it.key()) ? d["args"][it.key()] : JsonValue();
                    argsOk = argsOk && argMatches(v, it.value());
                }
            }
            if (got != wantSkill) argsOk = skillOk && d["args_valid"] == true;  // an also_ok pick
            const bool routerOk = d["group"] == wantGroup;
            const bool err = !d["error"].is_null();
            const long long t = d["router_ms"].get<long long>() + d["pick_ms"].get<long long>();
            const long long rt = d["router_prompt_tokens"].get<long long>();
            const long long pt = d["pick_prompt_tokens"].get<long long>();
            const bool valid = d["args_valid"] == true;
            all.add(routerOk, skillOk, valid, argsOk, err, t, rt, pt);
            byGroup[wantGroup].add(routerOk, skillOk, valid, argsOk, err, t, rt, pt);
            if (!(routerOk && skillOk && argsOk)) {
                misses.push_back({{"id", c["id"]}, {"message", c["message"]}, {"want", wantGroup + "/" + wantSkill},
                                  {"got", d["group"].get<std::string>() + "/" + got},
                                  {"args", d["args"]}, {"error", d["error"]}});
            }
            std::printf("%s %-8s %-48s want %-28s got %s/%s%s\n",
                        routerOk && skillOk && argsOk ? "PASS" : "FAIL", model.substr(0, 8).c_str(),
                        req.message.substr(0, 48).c_str(), (wantGroup + "/" + wantSkill).c_str(),
                        d["group"].get<std::string>().c_str(), got.c_str(),
                        err ? (" ERROR " + d["error"].get<std::string>()).c_str() : "");
        }
        JsonValue groups = JsonValue::object();
        for (const auto& [g, t] : byGroup) groups[g] = t.json();
        results["models"][model] = {{"all", all.json()}, {"groups", groups}, {"misses", misses}};
    }
    std::ofstream(outPath) << results.dump(2) << "\n";
    std::printf("Results: %s\n", outPath.c_str());
}
