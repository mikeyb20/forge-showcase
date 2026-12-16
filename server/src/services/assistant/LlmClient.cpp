#include "LlmClient.h"

#include "../../util/HttpClient.h"
#include "../../util/Logger.h"

#include <algorithm>
#include <chrono>
#include <map>
#include <mutex>

namespace forge {

HttpLlmClient::HttpLlmClient(Options options) : opt_(std::move(options)) {
    if (opt_.label.empty()) opt_.label = opt_.model + " (local)";
}

HttpLlmClient::HttpLlmClient(std::string baseUrl, std::string model, int timeoutSeconds,
                             int maxTokens, std::string label)
    : HttpLlmClient([&] {
          Options o;
          o.baseUrl = std::move(baseUrl);
          o.model = std::move(model);
          o.label = std::move(label);
          o.timeoutSeconds = timeoutSeconds;
          o.maxTokens = maxTokens;
          return o;
      }()) {}

namespace {

// Which model each endpoint last answered for. Router mode keeps one model in memory, so a
// different name means a load (seconds to tens of seconds) before the first token.
struct AnsweredModels {
    std::mutex mu;
    std::map<std::string, std::string> byUrl;
};
AnsweredModels& answered() {
    static AnsweredModels a;
    return a;
}

} // namespace

void HttpLlmClient::noteAnswered(const std::string& baseUrl, const std::string& model) {
    auto& a = answered();
    std::lock_guard<std::mutex> lock(a.mu);
    a.byUrl[baseUrl] = model;
}

void HttpLlmClient::forgetAnswered() {
    auto& a = answered();
    std::lock_guard<std::mutex> lock(a.mu);
    a.byUrl.clear();
}

int HttpLlmClient::effectiveTimeout() const {
    auto& a = answered();
    std::lock_guard<std::mutex> lock(a.mu);
    auto it = a.byUrl.find(opt_.baseUrl);
    if (it != a.byUrl.end() && it->second == opt_.model) return opt_.timeoutSeconds;
    return std::max(opt_.timeoutSeconds, opt_.loadTimeoutSeconds);
}

JsonValue HttpLlmClient::trimToContext(const JsonValue& messages, std::size_t schemaChars,
                                       int contextLength, int maxTokens) {
    if (contextLength <= 0 || !messages.is_array() || messages.size() < 2) return messages;
    auto chars = [](const JsonValue& m) -> std::size_t {
        return m.contains("content") && m["content"].is_string()
                   ? m["content"].get_ref<const std::string&>().size() + 16 : 16;
    };
    std::size_t total = schemaChars;
    for (const auto& m : messages) total += chars(m);
    const std::size_t budget =
        static_cast<std::size_t>(std::max(0, contextLength - std::max(0, maxTokens))) *
        kCharsPerToken;
    // Leading system messages and the final message are kept; turns in between are history.
    std::size_t first = 0;
    while (first < messages.size() - 1 && messages[first].value("role", "") == "system") ++first;
    std::size_t drop = 0;
    const std::size_t last = messages.size() - 1;
    while (total > budget && first + drop < last) {
        total -= chars(messages[first + drop]);
        ++drop;
    }
    // Never start the kept history with an assistant turn.
    while (first + drop < last && messages[first + drop].value("role", "") == "assistant") ++drop;
    if (drop == 0) return messages;
    JsonValue out = JsonValue::array();
    for (std::size_t i = 0; i < messages.size(); ++i) {
        if (i >= first && i < first + drop) continue;
        out.push_back(messages[i]);
    }
    return out;
}

OrderedJson HttpLlmClient::buildRequest(const JsonValue& messagesIn,
                                        const OrderedJson& schema) const {
    JsonValue messages = messagesIn;
    if (!opt_.systemPrompt.empty() && messages.is_array()) {
        // The owner's text first, Forge's own instructions after it.
        if (!messages.empty() && messages[0].value("role", "") == "system" &&
            messages[0]["content"].is_string()) {
            messages[0]["content"] =
                opt_.systemPrompt + "\n\n" + messages[0]["content"].get<std::string>();
        } else {
            messages.insert(messages.begin(),
                            JsonValue{{"role", "system"}, {"content", opt_.systemPrompt}});
        }
    }
    messages = trimToContext(messages, schema.dump().size(), opt_.contextLength, opt_.maxTokens);
    OrderedJson req = {
        {"model", opt_.model},
        {"messages", OrderedJson::parse(messages.dump())},
        {"temperature", opt_.temperature},
        {"max_tokens", opt_.maxTokens},
        {"stream", false},
        {"response_format",
         OrderedJson{{"type", "json_schema"},
                     {"json_schema", OrderedJson{{"name", "skill_pick"}, {"schema", schema}}}}},
    };
    if (opt_.topP < 1.0) req["top_p"] = opt_.topP;
    if (!opt_.stop.empty()) req["stop"] = opt_.stop;
    return req;
}

SvcResult<LlmCompletion> HttpLlmClient::completeJson(const JsonValue& messages,
                                                     const OrderedJson& schema, LlmCall& call) {
    using R = SvcResult<LlmCompletion>;
    call.provider = "local";
    call.model = opt_.label;
    OrderedJson req = buildRequest(messages, schema);

    // A fresh client per call: HttpClient holds a CURL handle and is not thread-safe.
    HttpClient http;
    const int timeout = effectiveTimeout();
    const auto started = std::chrono::steady_clock::now();
    auto resp = http.post(opt_.baseUrl + "/v1/chat/completions", req.dump(),
                          {{"Content-Type", "application/json"}}, timeout);
    if (resp.statusCode == 0) {
        const auto waited = std::chrono::duration_cast<std::chrono::seconds>(
            std::chrono::steady_clock::now() - started).count();
        if (waited >= timeout - 1) {
            Logger::warn("assistant", "LLM timed out", {{"url", opt_.baseUrl}, {"seconds", timeout}});
            return R::err(ServiceError::serviceUnavailable(
                "The local model didn't answer in time; it may still be loading. Try again in a moment"));
        }
        Logger::warn("assistant", "LLM unreachable", {{"url", opt_.baseUrl}});
        return R::err(ServiceError::serviceUnavailable("The assistant's model is not running"));
    }
    if (resp.statusCode != 200) {
        // llama-server router mode: 400 {"error":{"message":"model 'x' not found"}} for a name
        // that isn't in its preset.
        std::string apiMessage;
        try {
            auto err = Json::parse(resp.body);
            if (err.contains("error") && err["error"].is_object() && err["error"].contains("message") &&
                err["error"]["message"].is_string()) {
                apiMessage = err["error"]["message"].get<std::string>();
            }
        } catch (const std::exception&) {}
        Logger::warn("assistant", "LLM error", {{"status", resp.statusCode}, {"message", apiMessage}});
        if ((resp.statusCode == 400 || resp.statusCode == 404) &&
            apiMessage.find("not found") != std::string::npos) {
            return R::err(ServiceError::badGateway("The local model \"" + opt_.model +
                                                   "\" isn't on the model server"));
        }
        return R::err(ServiceError::badGateway("The assistant's model failed"));
    }
    noteAnswered(opt_.baseUrl, opt_.model);

    try {
        auto body = Json::parse(resp.body);
        // OpenAI-style usage block (llama-server and Ollama send it); the local model is free.
        if (body.contains("usage") && body["usage"].is_object()) {
            const auto& u = body["usage"];
            if (u.contains("prompt_tokens") && u["prompt_tokens"].is_number_integer()) {
                call.inputTokens += u["prompt_tokens"].get<long long>();
            }
            if (u.contains("completion_tokens") && u["completion_tokens"].is_number_integer()) {
                call.outputTokens += u["completion_tokens"].get<long long>();
            }
        }
        const auto& content = body.at("choices").at(0).at("message").at("content");
        auto parsed = Json::parse(content.get<std::string>());
        if (!parsed.is_object()) throw std::runtime_error("not an object");
        LlmCompletion out;
        out.json = std::move(parsed);
        out.model = opt_.label;
        out.provider = "local";
        return R::ok(std::move(out));
    } catch (const std::exception& e) {
        Logger::warn("assistant", "LLM answer not JSON", {{"error", e.what()}});
        return R::err(ServiceError::badGateway("The assistant's model gave an unreadable answer"));
    }
}

FallbackLlmClient::FallbackLlmClient(std::unique_ptr<LlmClient> primary,
                                     std::unique_ptr<LlmClient> fallback)
    : primary_(std::move(primary)), fallback_(std::move(fallback)) {}

SvcResult<LlmCompletion> FallbackLlmClient::completeJson(const JsonValue& messages,
                                                         const OrderedJson& schema, LlmCall& call) {
    auto first = primary_->completeJson(messages, schema, call);
    if (first.isOk() || !fallback_) return first;
    const auto code = first.error().code;
    if (code != ErrorCode::ServiceUnavailable && code != ErrorCode::BadGateway) return first;

    Logger::warn("assistant", "Preferred model unavailable, using the fallback",
                 {{"reason", first.error().message}});
    auto second = fallback_->completeJson(messages, schema, call);
    if (second.isErr()) return second;
    LlmCompletion out = second.takeValue();
    out.fellBack = true;
    out.fallbackReason = first.error().message;
    return SvcResult<LlmCompletion>::ok(std::move(out));
}

} // namespace forge
