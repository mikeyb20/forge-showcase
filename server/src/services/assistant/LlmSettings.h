#pragma once

#include "AnthropicLlmClient.h"
#include "ModelRouting.h"
#include "SkillRegistry.h"
#include "SpendLedger.h"
#include "../../util/Json.h"
#include "../../util/ServiceError.h"

#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace forge {

class Config;
class Database;

// Which model: provider "claude" or "local"; model empty = that provider's own default
// (LlmSettings::claude.model or local.model). For local, a model name other than the default
// is sent to the same endpoint (Ollama serves many models at one URL; llama-server ignores it).
struct ModelChoice {
    std::string provider = "local";
    std::string model;
    bool operator==(const ModelChoice& o) const { return provider == o.provider && model == o.model; }
};

// The admin LLM settings page (docs/assistant.md "LLM settings"). Stored as JSON in
// runtime_config under kRuntimeKey; server.conf's assistant_* keys are the defaults while
// nothing is saved. The Anthropic API key is never part of it.
struct LlmSettings {
    bool routing = true;                       // route like MoE: group first, then its skills
    ModelChoice defaultModel;                  // groups without an override, and routing off
    std::optional<ModelChoice> router;         // nullopt = the default model routes
    std::map<std::string, ModelChoice> groups; // per-group overrides

    struct Local {
        std::string url = "http://127.0.0.1:8091";
        std::string model = "qwen3-4b-instruct-2507";
        std::string label;                     // empty = "<model> (local)"
        int timeoutSeconds = 20;
        int maxTokens = 256;
        double temperature = 0.0;
        double topP = 1.0;
        int contextLength = 4096;              // per slot: llama-server's -c / --parallel
        std::string systemPrompt;
        std::vector<std::string> stop;
    } local;

    struct Claude {
        std::string model = "claude-opus-5-5";
        int maxTokens = 4096;
        std::string effort = "low";
    } claude;

    // server.conf: assistant_provider, assistant_routing, assistant_llm_*, assistant_timeout_seconds,
    // assistant_max_tokens, assistant_claude_model / _max_tokens / _effort.
    static LlmSettings fromConfig(const Config& config);

    JsonValue toJson() const;
    // Reads `body` over `base` (keys left out keep base's values) and validates the result.
    // badRequest names the first bad field.
    // confClaudeModel (server.conf's assistant_claude_model) is accepted as a Claude model
    // besides the built-in ones, since server.conf may give it prices.
    static SvcResult<LlmSettings> fromJson(const JsonValue& body, const LlmSettings& base,
                                           const std::string& confClaudeModel = "");
    // The whole value checked (ranges in docs/assistant.md); an error message or nullopt.
    std::optional<std::string> validate(const std::string& confClaudeModel = "") const;

    // Label replies show for this choice ("Claude Sonnet 5.5", "Qwen3-4B (local)").
    std::string labelFor(const ModelChoice& choice) const;

    static constexpr const char* kRuntimeKey = "assistant_llm_settings";
    static constexpr double kMaxTemperature = 2.0;
    static constexpr int kMinMaxTokens = 16, kMaxMaxTokens = 32000;
    static constexpr int kMinContext = 512, kMaxContext = 1'000'000;
    static constexpr std::size_t kMaxStops = 4, kMaxStopChars = 32, kMaxSystemPrompt = 2000;
    static constexpr int kMinTimeout = 1, kMaxTimeout = 300;
};

// Holds the current settings, saves them, and turns them into a ModelRouting.
// Event loop only (the controller and AppContext); the routing it builds is what workers use.
class LlmSettingsService {
public:
    // Makes the client for one choice; the default builds real clients (tests swap it).
    using ClientFactory = std::function<std::shared_ptr<LlmClient>(
        const ModelChoice& choice, const LlmSettings& settings)>;

    LlmSettingsService(Database* db, LlmSettings defaults, ClaudeConfig claudeBase,
                       std::shared_ptr<SpendLedger> ledger, ClientFactory factory = nullptr);

    // Reads the saved settings (runtime_config). A missing row keeps the defaults; an
    // unreadable or invalid one is logged and ignored.
    void load();

    const LlmSettings& current() const { return current_; }
    const LlmSettings& defaults() const { return defaults_; }

    // Validates `body` (over the current settings), saves it and makes it current.
    SvcResult<LlmSettings> update(const JsonValue& body, int userId);

    // Clients for every distinct choice (one Claude client per model, all sharing the
    // spend ledger and so its budgets; each falls back to the local model).
    std::shared_ptr<ModelRouting> buildRouting(const LlmSettings& settings) const;

    // The ClaudeConfig a Claude client for `model` gets: server.conf's key, URL, timeout and
    // budgets, the settings' max tokens and effort, and that model's prices.
    ClaudeConfig claudeConfigFor(const std::string& model, const LlmSettings& settings) const;
    // Claude can answer for the default model (key set, prices known).
    bool claudeConfigured(const LlmSettings& settings) const;

    // GET /assistant/settings body (docs/api_reference.md).
    JsonValue view(const SkillRegistry& registry) const;

private:
    std::shared_ptr<LlmClient> makeClient(const ModelChoice& choice, const LlmSettings& s) const;

    Database* db_;
    LlmSettings defaults_;
    LlmSettings current_;
    ClaudeConfig claudeBase_;
    std::shared_ptr<SpendLedger> ledger_;
    ClientFactory factory_;
};

} // namespace forge
