#pragma once

#include "SkillRegistry.h"
#include "../../util/Json.h"
#include "../../util/ServiceError.h"

#include <memory>
#include <string>
#include <vector>

namespace forge {

// One model answer plus who wrote it and what it cost.
struct LlmCompletion {
    JsonValue json;              // the parsed JSON object the model produced
    std::string model;           // human label shown under the reply: "Claude Opus 5.5",
                                 // "Qwen3-4B (local)"
    std::string provider;        // "claude" | "local"
    double costUsd = 0.0;        // 0 for the local model
    bool fellBack = false;       // the preferred provider failed and another one answered
    std::string fallbackReason;  // why, when fellBack
};

// One assistant request as it goes down the client chain: who asks (set by the caller) and
// what the request used (added to by every client that is tried). FallbackLlmClient hands
// the same LlmCall to both clients, so it covers every attempt. AssistantService turns it
// into the request's assistant_usage row (docs/assistant.md); costUsd is exactly what the
// SpendLedger was charged for this request.
struct LlmCall {
    int userId = 0;
    std::string userRole;        // "admin" gets the admin budget (SpendLedger)

    std::string provider;        // last provider tried: "claude" | "local"
    std::string model;           // label of the last model tried
    long long inputTokens = 0;   // all input kinds (plain, cache read, cache write)
    long long outputTokens = 0;
    double costUsd = 0.0;
};

// A chat model that answers with one JSON object constrained to a schema. Implementations
// are called from the assistant's worker threads, two at a time: they must not share a
// CURL handle and must not touch Forge state (DB, services, WebSocket maps).
//
// Errors: ServiceUnavailable = the provider can't be used right now (not running, no key,
// budget used up); BadGateway = it failed or gave an unusable answer; BadRequest = it
// rejected this request. FallbackLlmClient falls back on the first two.
class LlmClient {
public:
    virtual ~LlmClient() = default;

    // messages: [{"role": "system"|"user"|"assistant", "content": "..."}].
    virtual SvcResult<LlmCompletion> completeJson(const JsonValue& messages,
                                                  const OrderedJson& schema, LlmCall& call) = 0;
    // Anonymous call (tests, tools): user 0, a member.
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages, const OrderedJson& schema) {
        LlmCall call;
        return completeJson(messages, schema, call);
    }
};

// Talks to an OpenAI-compatible chat endpoint (llama-server, Ollama). The answer is
// constrained to a JSON schema, so the content is always parseable JSON on success.
class HttpLlmClient : public LlmClient {
public:
    // Everything the LLM settings page can set for a local model (docs/assistant.md).
    struct Options {
        std::string baseUrl;           // "http://127.0.0.1:8091"
        std::string model;             // sent as-is (llama-server ignores it, Ollama needs it)
        std::string label;             // what replies show; empty means "<model> (local)"
        int timeoutSeconds = 20;
        int maxTokens = 256;
        double temperature = 0.0;
        double topP = 1.0;             // sent only when below 1
        std::vector<std::string> stop; // sent only when not empty
        std::string systemPrompt;      // put before Forge's own system message
        // The server's context window in tokens; 0 = unknown. Forge does not set it (llama-server
        // fixes it at start, divided by --parallel); it drops the oldest history turns until
        // the request (estimated at 4 characters a token) plus maxTokens fits.
        int contextLength = 0;
        // llama-server router mode loads a model on its first request (and after another model
        // took its place: one model in memory). When this model may need loading (it isn't the
        // last one this endpoint answered for), the timeout is at least this long.
        int loadTimeoutSeconds = kDefaultLoadTimeoutSeconds;
    };
    static constexpr int kDefaultLoadTimeoutSeconds = 90;

    explicit HttpLlmClient(Options options);
    // The pre-settings constructor (server.conf only): temperature 0, no trimming.
    HttpLlmClient(std::string baseUrl, std::string model, int timeoutSeconds, int maxTokens,
                  std::string label = "");

    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages,
                                          const OrderedJson& schema, LlmCall& call) override;

    const std::string& label() const { return opt_.label; }
    const Options& options() const { return opt_; }

    // The request body for these messages (exposed for tests): system prompt applied, history
    // trimmed to contextLength.
    OrderedJson buildRequest(const JsonValue& messages, const OrderedJson& schema) const;

    // Messages with the oldest turns between the system message(s) and the last message
    // dropped until the estimate fits; the system messages and the last message always stay.
    static JsonValue trimToContext(const JsonValue& messages, std::size_t schemaChars,
                                   int contextLength, int maxTokens);
    static constexpr int kCharsPerToken = 4;

    // The timeout the next call uses: timeoutSeconds when `model` is the last one `baseUrl`
    // answered for, else at least loadTimeoutSeconds. Shared by every client (thread-safe).
    int effectiveTimeout() const;
    static void noteAnswered(const std::string& baseUrl, const std::string& model);
    static void forgetAnswered();  // tests

private:
    Options opt_;
};

// Tries `primary`; when it is unusable (ServiceUnavailable or BadGateway) and a fallback
// exists, asks the fallback instead and marks the answer fellBack. Other errors (the
// provider refused this request) are returned as they are.
class FallbackLlmClient : public LlmClient {
public:
    FallbackLlmClient(std::unique_ptr<LlmClient> primary, std::unique_ptr<LlmClient> fallback);

    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages,
                                          const OrderedJson& schema, LlmCall& call) override;

private:
    std::unique_ptr<LlmClient> primary_;
    std::unique_ptr<LlmClient> fallback_;
};

} // namespace forge
