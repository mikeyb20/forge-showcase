#include "AnthropicLlmClient.h"

#include "../../util/Config.h"
#include "../../util/Logger.h"

#include <cctype>
#include <chrono>
#include <cstdlib>
#include <thread>

namespace forge {

namespace {

struct PriceRow {
    const char* model;
    ClaudePrices prices;
};

// USD per million tokens: input, output, cache read, cache write (5-minute, 1.25x input).
constexpr PriceRow kPrices[] = {
    {"claude-opus-5-5", {4.00, 20.00, 0.20, 5.00}},
    {"claude-sonnet-5-5", {2.00, 10.00, 0.10, 2.50}},
    // Haiku 5.5 cache prices are estimates (0.1x / 1.25x input); check before relying on them.
    {"claude-haiku-5-5", {0.10, 0.50, 0.01, 0.125}},
};

const std::vector<std::string> kUnsupportedKeywords = {
    "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
    "minLength", "maxLength", "minItems", "maxItems", "uniqueItems",
};

std::optional<double> parsePrice(const Config& config, const std::string& key) {
    auto raw = config.get(key, "");
    if (raw.empty()) return std::nullopt;
    try {
        std::size_t used = 0;
        double v = std::stod(raw, &used);
        if (used != raw.size() || v < 0) return std::nullopt;
        return v;
    } catch (const std::exception&) {
        return std::nullopt;
    }
}

int retryDelayMs(const HttpClientResponse& resp) {
    auto it = resp.headers.find("retry-after");
    if (it != resp.headers.end()) {
        try {
            int s = std::stoi(it->second);
            if (s < 0) s = 0;
            if (s > AnthropicLlmClient::kMaxRetryAfterSeconds) s = AnthropicLlmClient::kMaxRetryAfterSeconds;
            return s * 1000;
        } catch (const std::exception&) {
        }
    }
    return 1000;
}

// {"type":"error","error":{"type","message","details"?:{"error_code"}}}
JsonValue apiError(const std::string& body) {
    try {
        auto j = Json::parse(body);
        if (j.contains("error") && j["error"].is_object()) return j["error"];
    } catch (const std::exception&) {
    }
    return JsonValue::object();
}

std::string errorField(const JsonValue& err, const char* key) {
    return err.contains(key) && err[key].is_string() ? err[key].get<std::string>() : "";
}

long long tokens(const JsonValue& usage, const char* key) {
    return usage.contains(key) && usage[key].is_number_integer() ? usage[key].get<long long>() : 0;
}

} // namespace

std::optional<ClaudePrices> defaultClaudePrices(const std::string& model) {
    for (const auto& row : kPrices) {
        if (model == row.model) return row.prices;
    }
    return std::nullopt;
}

std::vector<std::string> knownClaudeModels() {
    std::vector<std::string> out;
    for (const auto& row : kPrices) out.emplace_back(row.model);
    return out;
}

std::string claudeModelLabel(const std::string& model) {
    if (model.rfind("claude-", 0) != 0) return model;
    std::string out = "Claude";
    std::string version;
    std::size_t pos = 7;
    while (pos <= model.size()) {
        auto end = model.find('-', pos);
        if (end == std::string::npos) end = model.size();
        std::string part = model.substr(pos, end - pos);
        pos = end + 1;
        if (part.empty()) continue;
        bool numeric = std::isdigit(static_cast<unsigned char>(part[0])) != 0;
        if (numeric) {
            if (part.size() >= 8) break;  // a date suffix, not a version
            version += (version.empty() ? "" : ".") + part;
        } else {
            part[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(part[0])));
            out += " " + part;
        }
    }
    if (!version.empty()) out += " " + version;
    return out;
}

OrderedJson toClaudeSchema(const OrderedJson& schema) {
    if (schema.is_array()) {
        OrderedJson out = OrderedJson::array();
        for (const auto& s : schema) out.push_back(toClaudeSchema(s));
        return out;
    }
    if (!schema.is_object()) return schema;

    OrderedJson out = OrderedJson::object();
    for (auto it = schema.begin(); it != schema.end(); ++it) {
        bool drop = false;
        for (const auto& k : kUnsupportedKeywords) {
            if (it.key() == k) { drop = true; break; }
        }
        if (drop) continue;
        if (it.key() == "properties" && it.value().is_object()) {
            OrderedJson props = OrderedJson::object();
            for (auto p = it.value().begin(); p != it.value().end(); ++p) {
                props[p.key()] = toClaudeSchema(p.value());
            }
            out["properties"] = std::move(props);
        } else if (it.key() == "items" || it.key() == "anyOf" || it.key() == "allOf" ||
                   it.key() == "oneOf") {
            out[it.key()] = toClaudeSchema(it.value());
        } else {
            out[it.key()] = it.value();
        }
    }
    if (out.value("type", "") == "object") {
        if (!out.contains("properties")) out["properties"] = OrderedJson::object();
        if (!out.contains("required")) out["required"] = OrderedJson::array();
        out["additionalProperties"] = false;
    }
    return out;
}

namespace {

// "start_local (string, pattern ^...$)", "kind? (note|idea)": '?' marks an optional argument.
std::string describeArg(const std::string& name, const OrderedJson& sch, bool required) {
    std::string out = name + (required ? "" : "?") + " (";
    if (sch.contains("enum") && sch["enum"].is_array()) {
        std::string choices;
        for (const auto& e : sch["enum"]) {
            choices += (choices.empty() ? "" : "|") + (e.is_string() ? e.get<std::string>() : e.dump());
        }
        out += choices;
    } else {
        out += sch.value("type", "any");
        if (sch.contains("pattern") && sch["pattern"].is_string()) {
            out += ", pattern " + sch["pattern"].get<std::string>();
        }
    }
    return out + ")";
}

} // namespace

ClaudePickSchema toClaudePickSchema(const OrderedJson& pickSchema) {
    ClaudePickSchema out;
    const bool isPick = pickSchema.is_object() && pickSchema.contains("anyOf") &&
                        pickSchema["anyOf"].is_array() && !pickSchema["anyOf"].empty();
    OrderedJson names = OrderedJson::array();
    std::string guide;
    if (isPick) {
        for (const auto& branch : pickSchema["anyOf"]) {
            const auto* props = branch.is_object() && branch.contains("properties")
                                    ? &branch["properties"] : nullptr;
            if (!props || !props->contains("skill") || !(*props)["skill"].contains("const") ||
                !(*props)["skill"]["const"].is_string()) {
                names = nullptr;
                break;
            }
            const std::string name = (*props)["skill"]["const"].get<std::string>();
            names.push_back(name);
            if (!props->contains("args")) continue;
            const auto& args = (*props)["args"];
            if (!args.contains("properties") || args["properties"].empty()) continue;
            std::string line;
            for (const auto& [prop, sch] : args["properties"].items()) {
                bool required = false;
                if (args.contains("required")) {
                    for (const auto& r : args["required"]) required = required || r == prop;
                }
                line += (line.empty() ? "" : ", ") + describeArg(prop, sch, required);
            }
            guide += "- " + name + ": " + line + "\n";
        }
    }
    if (!isPick || names.is_null()) {
        out.schema = toClaudeSchema(pickSchema);
        return out;
    }
    out.flattened = true;
    out.schema = {
        {"type", "object"},
        {"properties",
         {{"skill", {{"type", "string"}, {"enum", names}}},
          {"args_json", {{"type", "string"}}}}},
        {"required", {"skill", "args_json"}},
        {"additionalProperties", false},
    };
    out.argsGuide =
        "Reply format: \"skill\" is the skill's name and \"args_json\" is its arguments as a "
        "JSON object in a string, for example \"{}\" or \"{\\\"text\\\":\\\"milk\\\"}\". "
        "Skills not listed below take {}. A name ending in ? is optional.\nArguments:\n" + guide;
    return out;
}

ClaudeConfig ClaudeConfig::fromConfig(const Config& config) {
    ClaudeConfig c;
    const char* envKey = std::getenv("ANTHROPIC_API_KEY");
    c.apiKey = config.get("assistant_claude_api_key", envKey ? envKey : "");
    c.model = config.get("assistant_claude_model", c.model);
    c.baseUrl = config.get("assistant_claude_base_url", c.baseUrl);
    c.maxTokens = config.getInt("assistant_claude_max_tokens", c.maxTokens);
    c.effort = config.get("assistant_claude_effort", c.effort);
    c.timeoutSeconds = config.getInt("assistant_claude_timeout_seconds", c.timeoutSeconds);
    if (auto cap = parsePrice(config, "assistant_claude_admin_cap_usd")) {
        c.caps.adminUsd = *cap;
    } else if (auto old = parsePrice(config, "assistant_claude_monthly_cap_usd")) {
        c.caps.adminUsd = *old;  // the PR 47 key, read as the admin amount
    }
    if (auto cap = parsePrice(config, "assistant_claude_user_cap_usd")) c.caps.userUsd = *cap;
    if (auto cap = parsePrice(config, "assistant_claude_total_cap_usd")) c.caps.totalUsd = *cap;

    auto in = parsePrice(config, "assistant_claude_price_input");
    auto outp = parsePrice(config, "assistant_claude_price_output");
    auto cr = parsePrice(config, "assistant_claude_price_cache_read");
    auto cw = parsePrice(config, "assistant_claude_price_cache_write");
    if (auto def = defaultClaudePrices(c.model)) {
        ClaudePrices p = *def;
        if (in) p.input = *in;
        if (outp) p.output = *outp;
        if (cr) p.cacheRead = *cr;
        if (cw) p.cacheWrite = *cw;
        c.prices = p;
    } else if (in && outp && cr && cw) {
        c.prices = ClaudePrices{*in, *outp, *cr, *cw};
    }

    static const std::vector<std::string> efforts = {"low", "medium", "high", "xhigh", "max"};
    bool effortOk = false;
    for (const auto& e : efforts) effortOk = effortOk || e == c.effort;

    if (c.apiKey.empty()) {
        c.error = "Claude is not set up (no ANTHROPIC_API_KEY)";
    } else if (!c.prices) {
        c.error = "No prices known for " + c.model +
                  ": set all four assistant_claude_price_* keys";
    } else if (!effortOk) {
        c.error = "assistant_claude_effort must be low, medium, high, xhigh or max";
    } else if (c.maxTokens <= 0 || c.timeoutSeconds <= 0) {
        c.error = "assistant_claude_max_tokens and assistant_claude_timeout_seconds must be > 0";
    }
    return c;
}

AnthropicLlmClient::AnthropicLlmClient(ClaudeConfig config, std::shared_ptr<SpendLedger> ledger,
                                       PostFn post, SleepFn sleep)
    : config_(std::move(config)), ledger_(std::move(ledger)), post_(std::move(post)),
      sleep_(std::move(sleep)) {
    if (!post_) {
        // A fresh HttpClient (own CURL handle) per call: safe from two worker threads.
        post_ = [](const std::string& url, const std::string& body,
                   const std::vector<std::pair<std::string, std::string>>& headers, int timeout) {
            HttpClient http;
            return http.post(url, body, headers, timeout);
        };
    }
    if (!sleep_) {
        sleep_ = [](int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); };
    }
}

OrderedJson AnthropicLlmClient::buildRequest(const JsonValue& messages,
                                             const OrderedJson& schema) const {
    const ClaudePickSchema pick = toClaudePickSchema(schema);
    std::string system;
    OrderedJson turns = OrderedJson::array();
    for (const auto& m : messages) {
        auto role = m.value("role", "");
        auto content = m.contains("content") && m["content"].is_string()
                           ? m["content"].get<std::string>() : "";
        if (role == "system") {
            system += (system.empty() ? "" : "\n\n") + content;
        } else if (role == "user" || role == "assistant") {
            if (turns.empty() && role != "user") continue;  // the first turn must be the user's
            turns.push_back({{"role", role}, {"content", content}});
        }
    }
    if (!pick.argsGuide.empty()) system += (system.empty() ? "" : "\n\n") + pick.argsGuide;
    // No thinking (always adaptive on Opus 5.5), no temperature/top_p/top_k (400 on this API
    // version), no assistant prefill (400).
    return {
        {"model", config_.model},
        {"max_tokens", config_.maxTokens},
        {"system", system},
        {"messages", std::move(turns)},
        {"output_config",
         {{"effort", config_.effort},
          {"format", {{"type", "json_schema"}, {"schema", pick.schema}}}}},
        {"fallbacks", "default"},
    };
}

double AnthropicLlmClient::costOf(const JsonValue& usage, const std::string& answeredBy) const {
    std::optional<ClaudePrices> p;
    if (answeredBy != config_.model) p = defaultClaudePrices(answeredBy);
    if (!p) p = config_.prices;
    if (!p || !usage.is_object()) return 0.0;
    double micro = static_cast<double>(tokens(usage, "input_tokens")) * p->input +
                   static_cast<double>(tokens(usage, "output_tokens")) * p->output +
                   static_cast<double>(tokens(usage, "cache_read_input_tokens")) * p->cacheRead +
                   static_cast<double>(tokens(usage, "cache_creation_input_tokens")) * p->cacheWrite;
    return micro / 1'000'000.0;
}

double AnthropicLlmClient::estimateCost(std::size_t requestBytes) const {
    if (!config_.prices) return 0.0;
    const ClaudePrices& p = *config_.prices;
    const double inputPrice = p.input > p.cacheWrite ? p.input : p.cacheWrite;
    const double inputTokens = static_cast<double>(requestBytes) + kInputOverheadTokens;
    return (inputTokens * inputPrice + static_cast<double>(config_.maxTokens) * p.output) /
           1'000'000.0;
}

SvcResult<LlmCompletion> AnthropicLlmClient::completeJson(const JsonValue& messages,
                                                          const OrderedJson& schema,
                                                          LlmCall& call) {
    using R = SvcResult<LlmCompletion>;
    call.provider = "claude";
    call.model = claudeModelLabel(config_.model);
    if (!config_.usable()) return R::err(ServiceError::serviceUnavailable(config_.error));

    const std::string body = buildRequest(messages, schema).dump();

    // Hold the most this call can cost; settled to the billed cost (0 if nothing was billed)
    // on every way out of this function.
    std::uint64_t hold = 0;
    double billed = 0.0;
    if (ledger_) {
        switch (ledger_->reserve(call.userId, call.userRole == "admin",
                                 estimateCost(body.size()), hold)) {
        case SpendLedger::Verdict::Ok:
            break;
        case SpendLedger::Verdict::TotalCapReached:
            return R::err(ServiceError::serviceUnavailable(
                "This month's Claude budget for everyone is used up"));
        case SpendLedger::Verdict::UserCapReached:
            return R::err(ServiceError::serviceUnavailable(
                "Your Claude budget for this month is used up"));
        }
    }
    struct SettleOnExit {
        SpendLedger* ledger;
        std::uint64_t hold;
        double& billed;
        ~SettleOnExit() {
            if (ledger) ledger->settle(hold, billed);
        }
    } settleOnExit{ledger_.get(), hold, billed};
    const std::vector<std::pair<std::string, std::string>> headers = {
        {"x-api-key", config_.apiKey},
        {"anthropic-version", kApiVersion},
        {"anthropic-beta", kFallbackBeta},
        {"content-type", "application/json"},
    };
    const std::string url = config_.baseUrl + "/v1/messages";

    HttpClientResponse resp;
    for (int attempt = 0;; ++attempt) {
        resp = post_(url, body, headers, config_.timeoutSeconds);
        const int status = resp.statusCode;
        if (status == 200) break;

        auto err = apiError(resp.body);
        if (status == 401 || status == 403) {
            Logger::error("assistant", "Anthropic API key rejected", {{"status", status}});
            return R::err(ServiceError::serviceUnavailable("Claude API key rejected"));
        }
        if (status == 400) {
            // The API's message describes our request shape, never the prompt or the key.
            Logger::error("assistant", "Anthropic rejected the request",
                          {{"type", errorField(err, "type")}, {"message", errorField(err, "message")}});
            return R::err(ServiceError::badRequest("Claude rejected the request"));
        }
        if (status == 429 && err.contains("details") && err["details"].is_object() &&
            errorField(err["details"], "error_code") == "enforced_spend_limit_reached") {
            Logger::warn("assistant", "Anthropic spend limit reached", {});
            return R::err(ServiceError::serviceUnavailable("The Anthropic spend limit is reached"));
        }
        const bool retryable = status == 0 || status == 429 || status == 529 || status >= 500;
        if (!retryable) {
            Logger::warn("assistant", "Anthropic error", {{"status", status}});
            return R::err(ServiceError::badGateway("Claude failed"));
        }
        if (attempt >= 1) {
            Logger::warn("assistant", "Anthropic unavailable after a retry", {{"status", status}});
            return R::err(ServiceError::badGateway("Claude is unreachable or overloaded"));
        }
        sleep_(status == 0 ? 1000 : retryDelayMs(resp));
    }

    JsonValue msg;
    try {
        msg = Json::parse(resp.body);
    } catch (const std::exception&) {
        return R::err(ServiceError::badGateway("Claude gave an unreadable answer"));
    }

    const std::string answeredBy =
        msg.contains("model") && msg["model"].is_string() ? msg["model"].get<std::string>()
                                                          : config_.model;
    // Billed whatever the stop reason, so record it first.
    const JsonValue usage = msg.contains("usage") ? msg["usage"] : JsonValue();
    const double cost = costOf(usage, answeredBy);
    billed = cost;
    call.costUsd += cost;
    call.model = claudeModelLabel(answeredBy);
    if (usage.is_object()) {
        call.inputTokens += tokens(usage, "input_tokens") + tokens(usage, "cache_read_input_tokens") +
                            tokens(usage, "cache_creation_input_tokens");
        call.outputTokens += tokens(usage, "output_tokens");
    }

    const std::string stop = msg.value("stop_reason", "");
    if (stop == "refusal") {
        std::string category;
        if (msg.contains("stop_details") && msg["stop_details"].is_object()) {
            category = errorField(msg["stop_details"], "category");
        }
        Logger::info("assistant", "Claude declined", {{"category", category}});
        return R::err(ServiceError::badRequest(
            category.empty() ? "Claude declined" : "Claude declined (" + category + ")"));
    }
    if (stop == "max_tokens") {
        return R::err(ServiceError::badGateway("Claude's answer was cut off (max_tokens)"));
    }

    try {
        const std::string* text = nullptr;
        for (const auto& block : msg.at("content")) {
            if (block.value("type", "") == "text" && block.contains("text") &&
                block["text"].is_string()) {
                text = &block["text"].get_ref<const std::string&>();
                break;
            }
        }
        if (!text) throw std::runtime_error("no text block");
        auto parsed = Json::parse(*text);
        if (!parsed.is_object()) throw std::runtime_error("not an object");
        // A flattened pick (toClaudePickSchema): turn args_json back into args, which Forge
        // then validates against the skill's schema like any other pick.
        if (parsed.contains("args_json")) {
            if (!parsed["args_json"].is_string()) throw std::runtime_error("args_json not a string");
            auto args = Json::parse(parsed["args_json"].get<std::string>());
            if (!args.is_object()) throw std::runtime_error("args_json not an object");
            parsed.erase("args_json");
            parsed["args"] = std::move(args);
        }
        LlmCompletion out;
        out.json = std::move(parsed);
        out.model = claudeModelLabel(answeredBy);
        out.provider = "claude";
        out.costUsd = cost;
        return R::ok(std::move(out));
    } catch (const std::exception& e) {
        Logger::warn("assistant", "Claude answer not JSON", {{"error", e.what()}});
        return R::err(ServiceError::badGateway("Claude gave an unreadable answer"));
    }
}

} // namespace forge
