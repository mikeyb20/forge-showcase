#include "LlmSettings.h"

#include "SkillGroups.h"
#include "../../db/Database.h"
#include "../../util/Config.h"
#include "../../util/Logger.h"

#include <cmath>

namespace forge {

namespace {

const std::vector<std::string> kEfforts = {"low", "medium", "high", "xhigh", "max"};

bool oneOf(const std::string& v, const std::vector<std::string>& list) {
    for (const auto& e : list) {
        if (e == v) return true;
    }
    return false;
}

// Printable ASCII only (names, labels, URLs): no control characters or spaces at the ends.
bool plainText(const std::string& s, bool allowSpaces) {
    for (const char raw : s) {
        const auto c = static_cast<unsigned char>(raw);
        if (c < 0x20 || c == 0x7f) return false;
        if (!allowSpaces && c == ' ') return false;
    }
    return true;
}

bool validUrl(const std::string& url) {
    if (url.size() > 200 || !plainText(url, false)) return false;
    auto rest = [&](const std::string& scheme) {
        return url.rfind(scheme, 0) == 0 && url.size() > scheme.size();
    };
    return rest("http://") || rest("https://");
}

JsonValue choiceJson(const ModelChoice& c) {
    return {{"provider", c.provider}, {"model", c.model}};
}

// Reads one JSON field into `out` when present; a wrong type is an error naming the field.
struct Reader {
    std::string error;

    bool fail(const std::string& path, const char* what) {
        if (error.empty()) error = path + " must be " + what;
        return false;
    }
    void str(const JsonValue& o, const char* key, const std::string& path, std::string& out) {
        if (!o.contains(key) || o[key].is_null()) return;
        if (!o[key].is_string()) { fail(path + key, "a string"); return; }
        out = o[key].get<std::string>();
    }
    void integer(const JsonValue& o, const char* key, const std::string& path, int& out) {
        if (!o.contains(key) || o[key].is_null()) return;
        const auto& v = o[key];
        if (v.is_number_integer()) {
            auto n = v.get<long long>();
            if (n < -1'000'000'000LL || n > 1'000'000'000LL) { fail(path + key, "a smaller number"); return; }
            out = static_cast<int>(n);
        } else if (v.is_number_float() && std::floor(v.get<double>()) == v.get<double>() &&
                   std::fabs(v.get<double>()) < 1e9) {
            out = static_cast<int>(v.get<double>());
        } else {
            fail(path + key, "a whole number");
        }
    }
    void number(const JsonValue& o, const char* key, const std::string& path, double& out) {
        if (!o.contains(key) || o[key].is_null()) return;
        if (!o[key].is_number() || !std::isfinite(o[key].get<double>())) {
            fail(path + key, "a number");
            return;
        }
        out = o[key].get<double>();
    }
    void boolean(const JsonValue& o, const char* key, const std::string& path, bool& out) {
        if (!o.contains(key) || o[key].is_null()) return;
        if (!o[key].is_boolean()) { fail(path + key, "true or false"); return; }
        out = o[key].get<bool>();
    }
    std::optional<ModelChoice> choice(const JsonValue& v, const std::string& path) {
        if (!v.is_object()) { fail(path, "an object"); return std::nullopt; }
        ModelChoice c;
        c.model.clear();
        if (!v.contains("provider") || !v["provider"].is_string()) {
            fail(path + ".provider", "\"claude\" or \"local\"");
            return std::nullopt;
        }
        c.provider = v["provider"].get<std::string>();
        str(v, "model", path + ".", c.model);
        return c;
    }
};

std::optional<std::string> checkChoice(const ModelChoice& c, const std::string& path,
                                       const std::string& confClaudeModel) {
    if (c.provider != "claude" && c.provider != "local") {
        return path + ".provider must be \"claude\" or \"local\"";
    }
    if (c.provider == "claude" && !c.model.empty() && !oneOf(c.model, knownClaudeModels()) &&
        c.model != confClaudeModel) {
        return path + ".model is not a known Claude model";
    }
    if (c.provider == "local" && (c.model.size() > 100 || !plainText(c.model, false))) {
        return path + ".model must be a model name of at most 100 characters, no spaces";
    }
    return std::nullopt;
}

} // namespace

LlmSettings LlmSettings::fromConfig(const Config& config) {
    LlmSettings s;
    s.routing = config.getBool("assistant_routing", true);
    s.defaultModel.provider = config.get("assistant_provider", "local") == "claude" ? "claude" : "local";
    s.local.url = config.get("assistant_llm_url", s.local.url);
    s.local.model = config.get("assistant_llm_model", s.local.model);
    s.local.label = config.get("assistant_llm_label", "");
    if (s.local.label.empty() && s.local.model == "qwen3-4b-instruct-2507") {
        s.local.label = "Qwen3-4B (local)";
    }
    s.local.timeoutSeconds = config.getInt("assistant_timeout_seconds", s.local.timeoutSeconds);
    s.local.maxTokens = config.getInt("assistant_max_tokens", s.local.maxTokens);
    s.local.contextLength = config.getInt("assistant_llm_context_length", s.local.contextLength);
    s.claude.model = config.get("assistant_claude_model", s.claude.model);
    s.claude.maxTokens = config.getInt("assistant_claude_max_tokens", s.claude.maxTokens);
    s.claude.effort = config.get("assistant_claude_effort", s.claude.effort);
    return s;
}

JsonValue LlmSettings::toJson() const {
    JsonValue groupsJson = JsonValue::object();
    for (const auto& [g, c] : groups) groupsJson[g] = choiceJson(c);
    JsonValue stops = JsonValue::array();
    for (const auto& st : local.stop) stops.push_back(st);
    return {
        {"routing", routing},
        {"default", choiceJson(defaultModel)},
        {"router", router ? choiceJson(*router) : JsonValue(nullptr)},
        {"groups", std::move(groupsJson)},
        {"local",
         {{"url", local.url}, {"model", local.model}, {"label", local.label},
          {"timeout_seconds", local.timeoutSeconds}, {"max_tokens", local.maxTokens},
          {"temperature", local.temperature}, {"top_p", local.topP},
          {"context_length", local.contextLength}, {"system_prompt", local.systemPrompt},
          {"stop", std::move(stops)}}},
        {"claude",
         {{"model", claude.model}, {"max_tokens", claude.maxTokens}, {"effort", claude.effort}}},
    };
}

std::optional<std::string> LlmSettings::validate(const std::string& confClaudeModel) const {
    if (auto e = checkChoice(defaultModel, "default", confClaudeModel)) return e;
    if (router) {
        if (auto e = checkChoice(*router, "router", confClaudeModel)) return e;
    }
    for (const auto& [g, c] : groups) {
        if (!isSkillGroup(g)) return "groups." + g + " is not a skill group";
        if (auto e = checkChoice(c, "groups." + g, confClaudeModel)) return e;
    }
    // Local model. An empty URL means there is no local model (and no fallback for Claude).
    if (!local.url.empty() && !validUrl(local.url)) {
        return std::string("local.url must be an http:// or https:// URL");
    }
    if (local.model.empty() || local.model.size() > 100 || !plainText(local.model, false)) {
        return std::string("local.model must be a model name of at most 100 characters, no spaces");
    }
    if (local.label.size() > 60 || !plainText(local.label, true)) {
        return std::string("local.label must be at most 60 characters");
    }
    if (local.timeoutSeconds < kMinTimeout || local.timeoutSeconds > kMaxTimeout) {
        return std::string("local.timeout_seconds must be between 1 and 300");
    }
    if (local.maxTokens < kMinMaxTokens || local.maxTokens > kMaxMaxTokens) {
        return std::string("local.max_tokens must be between 16 and 32000");
    }
    if (local.temperature < 0.0 || local.temperature > kMaxTemperature) {
        return std::string("local.temperature must be between 0 and 2");
    }
    if (local.topP < 0.0 || local.topP > 1.0) {
        return std::string("local.top_p must be between 0 and 1");
    }
    if (local.contextLength < kMinContext || local.contextLength > kMaxContext) {
        return std::string("local.context_length must be between 512 and 1000000");
    }
    if (local.maxTokens >= local.contextLength) {
        return std::string("local.max_tokens must be smaller than local.context_length");
    }
    if (local.systemPrompt.size() > kMaxSystemPrompt) {
        return std::string("local.system_prompt must be at most 2000 characters");
    }
    if (local.stop.size() > kMaxStops) return std::string("local.stop takes at most 4 sequences");
    for (const auto& st : local.stop) {
        if (st.empty() || st.size() > kMaxStopChars) {
            return std::string("local.stop sequences must be 1 to 32 characters");
        }
    }
    // Claude.
    if (!oneOf(claude.model, knownClaudeModels()) && claude.model != confClaudeModel) {
        return std::string("claude.model is not a known Claude model");
    }
    if (claude.maxTokens < kMinMaxTokens || claude.maxTokens > kMaxMaxTokens) {
        return std::string("claude.max_tokens must be between 16 and 32000");
    }
    if (!oneOf(claude.effort, kEfforts)) {
        return std::string("claude.effort must be low, medium, high, xhigh or max");
    }
    return std::nullopt;
}

SvcResult<LlmSettings> LlmSettings::fromJson(const JsonValue& body, const LlmSettings& base,
                                             const std::string& confClaudeModel) {
    using R = SvcResult<LlmSettings>;
    if (!body.is_object()) return R::err(ServiceError::badRequest("settings must be an object"));
    LlmSettings s = base;
    Reader rd;
    rd.boolean(body, "routing", "", s.routing);
    if (body.contains("default")) {
        if (auto c = rd.choice(body["default"], "default")) s.defaultModel = *c;
    }
    if (body.contains("router")) {
        if (body["router"].is_null()) {
            s.router.reset();
        } else if (auto c = rd.choice(body["router"], "router")) {
            s.router = *c;
        }
    }
    if (body.contains("groups")) {
        // The whole map is replaced: a group left out has no override.
        if (!body["groups"].is_object()) {
            rd.fail("groups", "an object");
        } else {
            s.groups.clear();
            for (auto it = body["groups"].begin(); it != body["groups"].end(); ++it) {
                if (it.value().is_null()) continue;
                if (auto c = rd.choice(it.value(), "groups." + it.key())) s.groups[it.key()] = *c;
            }
        }
    }
    if (body.contains("local")) {
        const auto& l = body["local"];
        if (!l.is_object()) {
            rd.fail("local", "an object");
        } else {
            rd.str(l, "url", "local.", s.local.url);
            rd.str(l, "model", "local.", s.local.model);
            rd.str(l, "label", "local.", s.local.label);
            rd.integer(l, "timeout_seconds", "local.", s.local.timeoutSeconds);
            rd.integer(l, "max_tokens", "local.", s.local.maxTokens);
            rd.number(l, "temperature", "local.", s.local.temperature);
            rd.number(l, "top_p", "local.", s.local.topP);
            rd.integer(l, "context_length", "local.", s.local.contextLength);
            rd.str(l, "system_prompt", "local.", s.local.systemPrompt);
            if (l.contains("stop") && !l["stop"].is_null()) {
                if (!l["stop"].is_array()) {
                    rd.fail("local.stop", "a list of strings");
                } else {
                    s.local.stop.clear();
                    for (const auto& st : l["stop"]) {
                        if (!st.is_string()) { rd.fail("local.stop", "a list of strings"); break; }
                        s.local.stop.push_back(st.get<std::string>());
                    }
                }
            }
        }
    }
    if (body.contains("claude")) {
        const auto& c = body["claude"];
        if (!c.is_object()) {
            rd.fail("claude", "an object");
        } else {
            rd.str(c, "model", "claude.", s.claude.model);
            rd.integer(c, "max_tokens", "claude.", s.claude.maxTokens);
            rd.str(c, "effort", "claude.", s.claude.effort);
        }
    }
    if (!rd.error.empty()) return R::err(ServiceError::badRequest(rd.error));
    // A group override equal to the default is no override.
    for (auto it = s.groups.begin(); it != s.groups.end();) {
        it = it->second == s.defaultModel ? s.groups.erase(it) : std::next(it);
    }
    if (auto e = s.validate(confClaudeModel)) return R::err(ServiceError::badRequest(*e));
    return R::ok(std::move(s));
}

std::string LlmSettings::labelFor(const ModelChoice& choice) const {
    if (choice.provider == "claude") {
        return claudeModelLabel(choice.model.empty() ? claude.model : choice.model);
    }
    if (choice.model.empty() || choice.model == local.model) {
        return local.label.empty() ? local.model + " (local)" : local.label;
    }
    return choice.model + " (local)";
}

// ─── LlmSettingsService ─────────────────────────────────────

LlmSettingsService::LlmSettingsService(Database* db, LlmSettings defaults, ClaudeConfig claudeBase,
                                       std::shared_ptr<SpendLedger> ledger, ClientFactory factory)
    : db_(db), defaults_(std::move(defaults)), current_(defaults_),
      claudeBase_(std::move(claudeBase)), ledger_(std::move(ledger)), factory_(std::move(factory)) {}

void LlmSettingsService::load() {
    if (!db_) return;
    try {
        auto row = db_->queryOne("SELECT value FROM runtime_config WHERE key = $1",
                                 {LlmSettings::kRuntimeKey});
        if (!row) return;
        auto parsed = LlmSettings::fromJson(Json::parse(row->get("value")), defaults_,
                                            claudeBase_.model);
        if (parsed.isErr()) {
            Logger::warn("assistant", "Saved LLM settings are invalid; using server.conf",
                         {{"error", parsed.error().message}});
            return;
        }
        current_ = parsed.takeValue();
    } catch (const std::exception& e) {
        Logger::warn("assistant", "Saved LLM settings unreadable; using server.conf",
                     {{"error", std::string(e.what())}});
    }
}

SvcResult<LlmSettings> LlmSettingsService::update(const JsonValue& body, int userId) {
    using R = SvcResult<LlmSettings>;
    auto parsed = LlmSettings::fromJson(body, current_, claudeBase_.model);
    if (parsed.isErr()) return parsed;
    if (db_) {
        try {
            db_->execute(
                "INSERT INTO runtime_config (key, value, updated_at, updated_by) "
                "VALUES ($1, $2, NOW(), (SELECT id FROM users WHERE id = $3::int)) "
                "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), "
                "  updated_by = (SELECT id FROM users WHERE id = $3::int)",
                {LlmSettings::kRuntimeKey, Json::serialize(parsed.value().toJson()),
                 std::to_string(userId)});
        } catch (const std::exception& e) {
            Logger::error("assistant", "LLM settings not saved", {{"error", std::string(e.what())}});
            return R::err(ServiceError::internal("Could not save the LLM settings"));
        }
    }
    current_ = parsed.value();
    Logger::info("assistant", "LLM settings changed",
                 {{"user_id", userId}, {"default", current_.labelFor(current_.defaultModel)},
                  {"routing", current_.routing}});
    return parsed;
}

ClaudeConfig LlmSettingsService::claudeConfigFor(const std::string& model,
                                                 const LlmSettings& s) const {
    ClaudeConfig c = claudeBase_;
    c.model = model;
    c.maxTokens = s.claude.maxTokens;
    c.effort = s.claude.effort;
    // server.conf's price keys belong to server.conf's model; the others use the built-in table.
    if (model != claudeBase_.model) c.prices = defaultClaudePrices(model);
    if (c.apiKey.empty()) {
        c.error = "Claude is not set up (no ANTHROPIC_API_KEY)";
    } else if (!c.prices) {
        c.error = "No prices known for " + model;
    } else if (c.timeoutSeconds <= 0) {
        c.error = "assistant_claude_timeout_seconds must be > 0";
    } else {
        c.error.clear();
    }
    return c;
}

bool LlmSettingsService::claudeConfigured(const LlmSettings& s) const {
    const std::string model = s.defaultModel.provider == "claude" && !s.defaultModel.model.empty()
                                  ? s.defaultModel.model : s.claude.model;
    return claudeConfigFor(model, s).usable();
}

std::shared_ptr<LlmClient> LlmSettingsService::makeClient(const ModelChoice& choice,
                                                          const LlmSettings& s) const {
    if (factory_) return factory_(choice, s);
    auto local = [&s](const std::string& model) -> std::unique_ptr<LlmClient> {
        if (s.local.url.empty()) return nullptr;
        HttpLlmClient::Options o;
        o.baseUrl = s.local.url;
        o.model = s.local.model;
        o.label = s.local.label;
        if (!model.empty() && model != s.local.model) {
            o.model = model;
            o.label = model + " (local)";
        }
        o.timeoutSeconds = s.local.timeoutSeconds;
        o.maxTokens = s.local.maxTokens;
        o.temperature = s.local.temperature;
        o.topP = s.local.topP;
        o.stop = s.local.stop;
        o.systemPrompt = s.local.systemPrompt;
        o.contextLength = s.local.contextLength;
        return std::make_unique<HttpLlmClient>(std::move(o));
    };
    if (choice.provider == "claude") {
        const std::string model = choice.model.empty() ? s.claude.model : choice.model;
        // Every Claude client shares the one ledger: the admin/user/total budgets cover all of
        // them together. When Claude can't answer, the default local model does.
        return std::make_shared<FallbackLlmClient>(
            std::make_unique<AnthropicLlmClient>(claudeConfigFor(model, s), ledger_), local(""));
    }
    auto client = local(choice.model);
    return client ? std::shared_ptr<LlmClient>(std::move(client)) : nullptr;
}

std::shared_ptr<ModelRouting> LlmSettingsService::buildRouting(const LlmSettings& s) const {
    auto routing = std::make_shared<ModelRouting>();
    routing->enabled = s.routing;
    // One client per distinct choice (provider + resolved model), shared between routes.
    std::map<std::string, std::shared_ptr<LlmClient>> made;
    auto route = [&](const ModelChoice& c) {
        ModelRoute r;
        r.provider = c.provider;
        r.model = s.labelFor(c);
        const std::string key = c.provider + ":" + r.model;
        auto it = made.find(key);
        if (it == made.end()) it = made.emplace(key, makeClient(c, s)).first;
        r.client = it->second;
        r.generalAnswers = c.provider == "claude";
        return r;
    };
    routing->defaultRoute = route(s.defaultModel);
    if (s.router) {
        routing->router = route(*s.router);
    } else if (s.defaultModel.provider == "claude") {
        // No router picked: the small Claude model picks the group, so routing doesn't
        // double the cost of every question on the big model.
        routing->router = route(ModelChoice{"claude", "claude-haiku-5-5"});
    }
    for (const auto& [g, c] : s.groups) routing->groups[g] = route(c);
    return routing;
}

JsonValue LlmSettingsService::view(const SkillRegistry& registry) const {
    JsonValue models = JsonValue::array();
    for (const auto& id : knownClaudeModels()) {
        models.push_back({{"id", id}, {"label", claudeModelLabel(id)}});
    }
    if (!oneOf(claudeBase_.model, knownClaudeModels()) && claudeBase_.prices) {
        models.push_back({{"id", claudeBase_.model}, {"label", claudeModelLabel(claudeBase_.model)}});
    }
    JsonValue groups = JsonValue::array();
    const auto present = registry.groups();
    for (const auto& info : skillGroups()) {
        if (!oneOf(info.name, present)) continue;
        JsonValue skills = JsonValue::array();
        for (const auto& sk : registry.skills()) {
            if (SkillRegistry::groupOf(sk) == info.name) skills.push_back(sk.name);
        }
        groups.push_back({{"name", info.name}, {"description", info.description},
                          {"skills", std::move(skills)}});
    }
    return {
        {"settings", current_.toJson()},
        {"defaults_from_config", defaults_.toJson()},
        {"claude_models", std::move(models)},
        {"efforts", kEfforts},
        {"groups", std::move(groups)},
        {"claude_configured", !claudeBase_.apiKey.empty()},
        {"budgets",
         {{"admin_usd", claudeBase_.caps.adminUsd},
          {"user_usd", claudeBase_.caps.userUsd},
          {"total_usd", claudeBase_.caps.totalUsd}}},
    };
}

} // namespace forge
