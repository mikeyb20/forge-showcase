#pragma once

#include "assistant/AssistantUsage.h"
#include "assistant/LlmClient.h"
#include "assistant/ModelRouting.h"
#include "assistant/SkillRegistry.h"
#include "assistant/SpendLedger.h"

#include <chrono>
#include <condition_variable>
#include <deque>
#include <map>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace forge {

// One assistant turn: the model picks exactly one skill from the registry (schema-constrained),
// Forge validates the args and runs the skill as the calling user. Confirm-tier skills are
// prepared and parked under a one-time token; they run only via confirm() by the same user.
//
// Reply shape (all statuses):
//   {"status": "done"|"needs_confirmation"|"failed", "skill", "tier", "message",
//    "data"?, "confirm_token"?, "expires_in"?}
// Every reply also carries "model" (label of the model that wrote it, e.g. "Claude Opus 5.5"),
// "provider" ("claude"|"local"), "fell_back" (the preferred model was unavailable) and
// "request_id" (random; names the request's assistant_usage row for POST /assistant/feedback).
//
// Routing (docs/assistant.md "Routing"): with ModelRouting::enabled, a turn is two model calls
// on the worker: a router call picks one skill group, then that group's own prompt and pick
// schema (built once, here) go to the group's model. Off, one call carries every skill.
// "failed" carries a skill-level problem the user can act on (no match, several matches).
// Model/transport problems are returned as errors instead.
//
// Threading: the server handles every request on one event loop, and a model call takes
// seconds. So submit() validates and queues the turn; worker threads make only the model
// call (plain HTTP, no Forge state); poll(), on the event loop, validates the pick and runs
// the skill there, because services and the WebSocket maps are not thread-safe.
class AssistantService {
public:
    using Clock = std::function<std::chrono::steady_clock::time_point()>;

    struct Request {
        int userId = 0;
        std::string userRole;
        std::string message;        // the user's words, ≤ MAX_MESSAGE
        JsonValue history;          // optional [{"role":"user"|"assistant","content":...}]
        std::string timezone;       // IANA, "UTC" if empty
        std::string nowLocal;       // "YYYY-MM-DDTHH:MM" in timezone, server UTC if empty
        // The saved conversation the turn belongs to (0: none). Opaque here: it only rides
        // along to the reply sink (ConversationService stores the reply).
        int conversationId = 0;
    };

    AssistantService(SkillRegistry registry, std::unique_ptr<LlmClient> llm,
                     Clock clock = [] { return std::chrono::steady_clock::now(); },
                     int workers = DEFAULT_WORKERS);
    ~AssistantService();
    AssistantService(const AssistantService&) = delete;
    AssistantService& operator=(const AssistantService&) = delete;

    // One turn, start to finish, on the calling thread (tests, tools).
    SvcResult<JsonValue> handle(const Request& req);

    // Queue a turn for the workers. Returns {"job_id"}; bad requests fail here, at once.
    SvcResult<JsonValue> submit(const Request& req);
    // The reply once the model has answered (the skill runs on this call), or nullopt while
    // it is still thinking. Another user's job id looks exactly like a missing one.
    SvcResult<std::optional<JsonValue>> poll(int userId, const std::string& jobId);
    SvcResult<JsonValue> confirm(int userId, const std::string& userRole, const std::string& token);

    const SkillRegistry& registry() const { return registry_; }

    // Which models answer (event loop; workers pick the new routing up with their next job).
    // The constructor's client is the default route, with routing off.
    void setRouting(std::shared_ptr<const ModelRouting> routing);
    std::shared_ptr<const ModelRouting> routing() const;
    // The fixed text of the router's system prompt and its schema (tests, docs).
    // These describe the admin view (every skill); members get the same minus admin-only skills.
    const std::string& routerPrompt() const { return adminView_.routerPrompt; }
    const std::vector<std::string>& groupNames() const { return adminView_.groupNames; }

    // Evals (fix list 24, docs/assistant-eval.md): the model calls of one turn, exactly as a
    // real request makes them, without running any skill. {"group", "router_ok", "router_ms",
    // "router_prompt_tokens", "skill", "args", "args_valid", "args_error", "pick_ms",
    // "pick_prompt_tokens", "error"}; "error" is set (and the pick fields empty) when the
    // pick call failed. Bad requests fail as in handle().
    SvcResult<JsonValue> dryRun(const Request& req) const;
    // What every request of a group carries before the user's words: the fixed system prompt
    // plus the pick schema, in characters (the MoE guard: a skill added to one group must not
    // grow another group's requests). group "" = routing off (every skill).
    std::size_t promptChars(const std::string& group, bool answers) const;
    // The router's fixed prompt plus its schema, in characters.
    std::size_t routerPromptChars() const {
        return adminView_.routerPrompt.size() + adminView_.routerSchema.dump().size();
    }

    // Runs on the event loop after submit() and poll() (AppContext persists the Claude
    // spend ledger here, because workers may not touch the DB).
    void setEventLoopHook(std::function<void()> hook) { eventLoopHook_ = std::move(hook); }

    // Receives one AssistantUsageRow per request that reached the model chain, on the event
    // loop: rows of finished jobs are handed over at the start of every submit() and poll()
    // (whether or not their owner polls), and by handle(). AppContext writes them to
    // assistant_usage; workers never touch the DB.
    using UsageSink = std::function<void(const AssistantUsageRow&)>;
    void setUsageSink(UsageSink sink) { usageSink_ = std::move(sink); }
    // Hand finished jobs' rows to the sink now (event loop).
    void flushUsage();

    // Receives every turn's outcome once, on the event loop, when it is produced: in poll()
    // the first time a job's reply is ready, and in handle(). Re-polls don't call it again.
    // Turns of a saved conversation (conversationId set) don't wait for their owner to poll:
    // every submit() and poll() first finishes any whose model answer is in, so the reply is
    // stored even when the user switched chats or left the page.
    using ReplySink = std::function<void(const Request&, const SvcResult<JsonValue>&)>;
    void setReplySink(ReplySink sink) { replySink_ = std::move(sink); }
    // Finish answered conversation turns nobody polled (event loop; submit/poll call it).
    void settleSavedTurns();

    // What GET /assistant/usage reports.
    struct ProviderInfo {
        std::string provider = "local";     // assistant_provider
        std::string model;                  // label of the preferred model
        bool claudeConfigured = false;
        std::shared_ptr<SpendLedger> ledger;  // may be null
    };
    void setProviderInfo(ProviderInfo info) { providerInfo_ = std::move(info); }
    const ProviderInfo& providerInfo() const { return providerInfo_; }
    // The caller's own month: {"month", "provider", "model", "claude_configured",
    // "spent_usd", "budget_usd"}; an admin also gets "total_usd" and "ceiling_usd".
    JsonValue usage(int userId, const std::string& userRole) const;

    static constexpr std::size_t MAX_MESSAGE = 500;
    static constexpr std::size_t MAX_HISTORY = 6;
    static constexpr int CONFIRM_TTL_SECONDS = 300;
    static constexpr int DEFAULT_WORKERS = 2;         // llama-server --parallel 2
    static constexpr int JOB_TTL_SECONDS = 300;       // results kept for re-polls
    static constexpr std::size_t MAX_JOBS_PER_USER = 2;
    static constexpr std::size_t MAX_QUEUED_JOBS = 16;

private:
    // One prompt + pick schema per skill set: every skill (group ""), or one group's skills;
    // with or without the answer skill. Built in the constructor, never changed after.
    struct Variant {
        SkillRegistry registry;
        OrderedJson pickSchema;
        std::string stablePrompt;  // the system prompt's fixed part, first in every request
    };
    // Everything the model can be offered, for one kind of caller. Admins see every skill;
    // everyone else sees the registry minus admin-only skills (lane L4), so a member's request
    // never names one and never pays the tokens for it.
    struct RoleView {
        std::map<std::string, Variant> variants;  // key: group, "+answer" appended
        std::vector<std::string> groupNames;
        std::string routerPrompt;
        OrderedJson routerSchema;
    };
    static void buildView(RoleView& view, const SkillRegistry& reg);
    const RoleView& view(const std::string& userRole) const {
        return userRole == "admin" ? adminView_ : memberView_;
    }
    const Variant& variant(const std::string& userRole, const std::string& group,
                           bool answers) const;

    // One model call of a turn, for its own usage row: the router's call and the pick call
    // each keep their own provider, model, tokens and cost (fix-list item 19).
    struct StageCall {
        LlmCall call;
        bool ok = false;             // router: answered with a known group
        long long durationMs = 0;
        std::int64_t finishedAtMs = 0;
    };

    // What the worker's model calls produced.
    struct ModelPick {
        std::optional<SvcResult<LlmCompletion>> pick;
        std::string group;                // the routed group; empty when routing is off
        const Variant* offered = nullptr;  // the skills the model could pick from
        std::optional<StageCall> router;  // set when a router call was made
        StageCall picked;                 // the pick call (ok is unused; usageRow decides)
    };
    // who: the caller's user id and role, copied into each stage's LlmCall.
    ModelPick callModels(const Request& req, const LlmCall& who) const;

    struct Job {
        int userId = 0;
        Request req;
        std::string requestId;
        std::string group;
        const Variant* offered = nullptr;
        std::optional<SvcResult<LlmCompletion>> pick;  // set by a worker
        std::optional<SvcResult<JsonValue>> reply;  // set by poll() on the event loop
        std::chrono::steady_clock::time_point created;
        // Set by the worker with pick: what each call used, for the usage rows.
        std::optional<StageCall> router;
        StageCall picked;
        bool usageTaken = false;  // its rows went to the sink
    };

    // The turn's usage rows: the router's (stage "router") when one was made, then the
    // pick's (stage "pick").
    std::vector<AssistantUsageRow> usageRows(int userId, const SvcResult<LlmCompletion>& pick,
                                             const std::optional<StageCall>& router,
                                             const StageCall& picked, const std::string& group,
                                             const Variant* offered,
                                             const std::string& requestId) const;

    std::optional<ServiceError> normalize(Request& req) const;
    SvcResult<JsonValue> finish(const Request& req, const SvcResult<LlmCompletion>& pick,
                                const Variant& offered, const std::string& requestId);
    void runHook() const { if (eventLoopHook_) eventLoopHook_(); }
    void workerLoop();
    void pruneJobs(std::chrono::steady_clock::time_point now);
    void finishJob(Job& job);
    struct Pending {
        int userId = 0;
        std::string skill;
        JsonValue args;
        std::string timezone;
        std::string nowLocal;
        JsonValue meta;  // model/provider/fell_back of the pick that parked it
        std::chrono::steady_clock::time_point expires;
    };

    JsonValue buildMessages(const Request& req, const Variant& v) const;
    JsonValue buildRouterMessages(const Request& req) const;
    JsonValue runSkill(const Skill& skill, const SkillCall& call) const;
    void pruneExpired(std::chrono::steady_clock::time_point now);

    SkillRegistry registry_;
    Clock clock_;
    RoleView adminView_;
    RoleView memberView_;
    mutable std::mutex routingMutex_;
    std::shared_ptr<const ModelRouting> routing_;
    std::function<void()> eventLoopHook_;
    ProviderInfo providerInfo_;
    UsageSink usageSink_;
    ReplySink replySink_;

    std::mutex pendingMutex_;
    std::unordered_map<std::string, Pending> pending_;

    std::mutex jobsMutex_;
    std::condition_variable jobsCv_;
    std::unordered_map<std::string, std::shared_ptr<Job>> jobs_;
    std::deque<std::shared_ptr<Job>> queue_;
    bool stopping_ = false;
    std::vector<std::thread> workers_;
};

} // namespace forge
