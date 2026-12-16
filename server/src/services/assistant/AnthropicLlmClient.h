#pragma once

#include "LlmClient.h"
#include "SpendLedger.h"
#include "../../util/HttpClient.h"

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace forge {

class Config;

// USD per million tokens.
struct ClaudePrices {
    double input = 0;
    double output = 0;
    double cacheRead = 0;
    double cacheWrite = 0;  // 5-minute cache writes
};

// Defaults by model id (Anthropic list prices, 2026-12); nullopt for an unknown model.
std::optional<ClaudePrices> defaultClaudePrices(const std::string& model);

// The model ids with built-in prices, in table order (the LLM settings page's choices).
std::vector<std::string> knownClaudeModels();

// "claude-opus-5-5" -> "Claude Opus 5.5"; other ids are returned as they are.
std::string claudeModelLabel(const std::string& model);

// The registry's pick schema rewritten for Anthropic structured outputs: drops keywords
// the API rejects (minimum/maximum/exclusive*, multipleOf, minLength/maxLength,
// minItems/maxItems/uniqueItems) and gives every object schema
// additionalProperties:false and a required list. Forge still validates the answer
// against the original schema.
OrderedJson toClaudeSchema(const OrderedJson& schema);

// Anthropic compiles a strict schema into a grammar with a size cap. The registry's pick
// schema (one anyOf branch per skill) passed it at 14 skills and failed every request at 24
// ("The compiled grammar is too large"). So Claude gets a flat schema whose size does not
// grow with the skills' arguments: {"skill": <enum of names>, "args_json": <string>}.
// argsGuide is a short line per skill that takes arguments, added to the system prompt;
// Forge parses args_json and validates it against the skill's own schema as before.
// A schema that is not a pick schema is passed through toClaudeSchema unchanged.
struct ClaudePickSchema {
    OrderedJson schema;
    std::string argsGuide;  // empty when the schema was not flattened
    bool flattened = false;
};
ClaudePickSchema toClaudePickSchema(const OrderedJson& pickSchema);

struct ClaudeConfig {
    std::string apiKey;                      // from ANTHROPIC_API_KEY, never logged
    std::string model = "claude-opus-5-5";
    std::string baseUrl = "https://api.anthropic.com";  // tests only
    int maxTokens = 4096;
    std::string effort = "low";              // low | medium | high | xhigh | max
    int timeoutSeconds = 60;
    // Monthly budgets (F-38): assistant_claude_admin_cap_usd (falls back to the PR 47 key
    // assistant_claude_monthly_cap_usd), assistant_claude_user_cap_usd,
    // assistant_claude_total_cap_usd.
    SpendLedger::Caps caps;
    std::optional<ClaudePrices> prices;      // nullopt = unknown model without overrides
    std::string error;                       // why Claude can't be used, empty if it can

    // assistant_claude_* keys (docs/server_config.md). The key comes from
    // assistant_claude_api_key, which defaults to the ANTHROPIC_API_KEY environment variable.
    static ClaudeConfig fromConfig(const Config& config);
    bool usable() const { return error.empty(); }
};

// Claude through the Messages API (raw HTTPS; C++ has no official SDK). One request per
// pick, with structured outputs constraining the answer to the pick schema.
//
// Each request sends: the system prompt (Forge's skill catalog, today's date and a 14-day
// calendar) and the user/assistant turns (the user's question plus up to 6 earlier turns
// of this conversation). Nothing else: no file contents, other people's chats or config.
class AnthropicLlmClient : public LlmClient {
public:
    using PostFn = std::function<HttpClientResponse(
        const std::string& url, const std::string& body,
        const std::vector<std::pair<std::string, std::string>>& headers, int timeoutSeconds)>;
    using SleepFn = std::function<void(int ms)>;

    static constexpr const char* kApiVersion = "2026-10-21";
    static constexpr const char* kFallbackBeta = "server-side-fallback-2026-07-01";
    static constexpr int kMaxRetryAfterSeconds = 5;

    AnthropicLlmClient(ClaudeConfig config, std::shared_ptr<SpendLedger> ledger,
                       PostFn post = nullptr, SleepFn sleep = nullptr);

    using LlmClient::completeJson;
    // Reserves estimateCost() in the ledger for call.userId (admin budget when
    // call.userRole is "admin") before sending, and settles to the billed cost after.
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages,
                                          const OrderedJson& schema, LlmCall& call) override;

    // What a request body of this many bytes can cost at most: every byte as one input token
    // (a token is never shorter than a byte) plus kInputOverheadTokens for what the API adds,
    // at the dearer of the input and cache-write prices, plus max_tokens of output.
    double estimateCost(std::size_t requestBytes) const;
    static constexpr long long kInputOverheadTokens = 1000;

    // The request body for these messages (exposed for tests and docs).
    OrderedJson buildRequest(const JsonValue& messages, const OrderedJson& schema) const;
    // USD for one response's usage block, priced for the model that answered.
    double costOf(const JsonValue& usage, const std::string& answeredBy) const;

    const ClaudeConfig& config() const { return config_; }

private:
    ClaudeConfig config_;
    std::shared_ptr<SpendLedger> ledger_;
    PostFn post_;
    SleepFn sleep_;
};

} // namespace forge
