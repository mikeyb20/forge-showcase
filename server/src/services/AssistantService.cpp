#include "AssistantService.h"

#include "assistant/SkillGroups.h"
#include "../util/StringUtil.h"
#include "../util/Crypto.h"
#include "../util/Logger.h"

#include <cstdio>
#include <ctime>
#include <regex>

namespace forge {

namespace {

bool validNowLocal(const std::string& s) {
    static const std::regex re(R"(^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$)");
    return std::regex_match(s, re);
}

bool validTimezone(const std::string& s) {
    // IANA names: letters, digits, '/', '_', '-', '+'. EventService does the real check.
    static const std::regex re(R"(^[A-Za-z][A-Za-z0-9_/+\-]{0,63}$)");
    return std::regex_match(s, re);
}

std::string serverUtcNow() {
    std::time_t t = std::time(nullptr);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[24];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M", &tm);
    return buf;
}

// "Sunday 2026-11-22" for today and the next 13 days, so the model never does date math
// ("next friday" becomes a lookup). nowLocal is already validated.
std::string upcomingDays(const std::string& nowLocal) {
    std::tm tm{};
    int y = 0, mo = 0, d = 0;
    std::sscanf(nowLocal.c_str(), "%4d-%2d-%2d", &y, &mo, &d);
    tm.tm_year = y - 1900; tm.tm_mon = mo - 1; tm.tm_mday = d; tm.tm_hour = 12;
    std::time_t base = timegm(&tm);
    std::string out;
    for (int i = 0; i < 14; ++i) {
        std::time_t t = base + static_cast<std::time_t>(i) * 86400;
        std::tm day{};
        gmtime_r(&t, &day);
        char buf[40];
        std::strftime(buf, sizeof(buf), "%A %Y-%m-%d", &day);
        out += std::string(i == 0 ? "today " : i == 1 ? "tomorrow " : "") + buf + "\n";
    }
    return out;
}

// Fixed text first and per-request text (date, calendar) last, so every request to a hosted
// model starts with the same prefix (prompt caching) and the local model sees the same
// instructions each time. Only the skills this registry offers are named.
std::string stablePromptFor(const SkillRegistry& reg) {
    std::string uses;
    if (reg.find("explain")) uses += "explain for how-to questions about Forge, ";
    if (reg.find("navigate")) uses += "navigate to open a page, ";
    if (reg.find("answer")) {
        uses += "answer for general questions and conversation (write the full reply in "
                "text: short, plain and helpful), ";
    }
    return "You are the assistant inside Forge, a private web app for files, music, notes, "
           "calendar, chat and projects. For every request you pick exactly one skill and fill "
           "its args. Use " + uses + "and help when nothing fits. Never invent ids.\n"
           "Skills:\n" + reg.catalog() +
           "Answer with JSON only: {\"skill\": <name>, \"args\": {...}}.";
}

std::string variantKey(const std::string& group, bool answers) {
    return answers ? group + "+answer" : group;
}

std::int64_t epochMsNow() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

JsonValue reply(const char* status, const Skill& skill, std::string message) {
    return {{"status", status}, {"skill", skill.name}, {"tier", skillTierName(skill.tier)},
            {"message", std::move(message)}};
}

} // namespace

void AssistantService::buildView(RoleView& view, const SkillRegistry& registry) {
    auto addVariant = [&view](const std::string& group, bool answers, SkillRegistry reg) {
        Variant v;
        v.pickSchema = reg.pickSchema();
        v.stablePrompt = stablePromptFor(reg);
        v.registry = std::move(reg);
        view.variants.emplace(variantKey(group, answers), std::move(v));
    };
    // Every skill (routing off), with and without the free-text answer skill.
    const bool hasAnswer = registry.find("answer") != nullptr;
    addVariant("", true, registry);
    addVariant("", false, hasAnswer
        ? registry.subset([](const Skill& s) { return s.name != "answer"; }) : registry);
    // One per group (routing on).
    view.groupNames = registry.groups();
    for (const auto& g : view.groupNames) {
        addVariant(g, true, registry.forGroup(g, true));
        addVariant(g, false, registry.forGroup(g, false));
    }

    // The router: one line per group, the group's skills named so a small model can match.
    std::string list;
    OrderedJson names = OrderedJson::array();
    for (const auto& g : view.groupNames) {
        std::string desc;
        for (const auto& info : skillGroups()) {
            if (info.name == g) desc = info.description;
        }
        std::string skills;
        for (const auto& sk : registry.skills()) {
            if (SkillRegistry::groupOf(sk) != g) continue;
            skills += (skills.empty() ? "" : ", ") + sk.name;
        }
        list += "- " + g + ": " + (desc.empty() ? "skills" : desc) + " (" + skills + ")\n";
        names.push_back(g);
    }
    view.routerPrompt =
        "You route requests for the assistant inside Forge, a private web app. Pick the one "
        "group of skills that can handle the user's latest message; earlier turns are context. "
        "When unsure, or for general questions and chat, pick " +
        std::string(kDefaultSkillGroup) + ".\nGroups:\n" + list +
        "Answer with JSON only: {\"group\": <name>}.";
    view.routerSchema = {
        {"type", "object"},
        {"properties", OrderedJson{{"group", {{"type", "string"}, {"enum", names}}}}},
        {"required", {"group"}},
        {"additionalProperties", false},
    };
}

AssistantService::AssistantService(SkillRegistry registry, std::unique_ptr<LlmClient> llm,
                                   Clock clock, int workers)
    : registry_(std::move(registry)), clock_(std::move(clock)) {
    buildView(adminView_, registry_);
    buildView(memberView_, registry_.subset([](const Skill& s) { return !s.adminOnly; }));

    auto routing = std::make_shared<ModelRouting>();
    routing->defaultRoute.client = std::shared_ptr<LlmClient>(std::move(llm));
    routing->defaultRoute.generalAnswers = true;  // whatever the registry holds
    routing_ = std::move(routing);

    for (int i = 0; i < workers; ++i) {
        workers_.emplace_back([this] { workerLoop(); });
    }
}

void AssistantService::setRouting(std::shared_ptr<const ModelRouting> routing) {
    if (!routing) return;
    std::lock_guard<std::mutex> lock(routingMutex_);
    routing_ = std::move(routing);
}

std::shared_ptr<const ModelRouting> AssistantService::routing() const {
    std::lock_guard<std::mutex> lock(routingMutex_);
    return routing_;
}

const AssistantService::Variant& AssistantService::variant(const std::string& userRole,
                                                           const std::string& group,
                                                           bool answers) const {
    const auto& variants = view(userRole).variants;
    auto it = variants.find(variantKey(group, answers));
    if (it == variants.end()) it = variants.find(variantKey("", answers));
    return it->second;
}

namespace {
long long msSince(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - t).count();
}
} // namespace

AssistantService::ModelPick AssistantService::callModels(const Request& req,
                                                         const LlmCall& who) const {
    // One snapshot for the whole turn: a settings change applies from the next request on.
    const auto routing = this->routing();
    ModelPick out;
    out.picked.call.userId = who.userId;
    out.picked.call.userRole = who.userRole;
    // The pick call, timed on its own; its LlmCall holds only its own tokens and cost.
    auto runPick = [&](LlmClient& client) {
        const auto t0 = std::chrono::steady_clock::now();
        out.pick = client.completeJson(buildMessages(req, *out.offered), out.offered->pickSchema,
                                       out.picked.call);
        out.picked.durationMs = msSince(t0);
        out.picked.finishedAtMs = epochMsNow();
    };
    if (!routing->enabled) {
        const ModelRoute& route = routing->defaultRoute;
        out.offered = &variant(who.userRole, "", route.generalAnswers);
        if (!route.client) {
            out.pick = SvcResult<LlmCompletion>::err(
                ServiceError::serviceUnavailable("The assistant has no model"));
            out.picked.finishedAtMs = epochMsNow();
            return out;
        }
        runPick(*route.client);
        return out;
    }

    // Stage 1: which group. A bad or failed answer falls back to the default group, which
    // holds help (and answer), so the user still gets a reply.
    const RoleView& roleView = view(who.userRole);
    const auto& groupNames = roleView.groupNames;
    std::string fallbackGroup = groupNames.empty() ? "" : groupNames.front();
    for (const auto& g : groupNames) {
        if (g == kDefaultSkillGroup) fallbackGroup = g;
    }
    std::string group = fallbackGroup;
    const ModelRoute& routerRoute = routing->routerRoute();
    if (routerRoute.client && groupNames.size() > 1) {
        StageCall stage;
        stage.call.userId = who.userId;
        stage.call.userRole = who.userRole;
        const auto t0 = std::chrono::steady_clock::now();
        auto routed = routerRoute.client->completeJson(buildRouterMessages(req), roleView.routerSchema,
                                                       stage.call);
        stage.durationMs = msSince(t0);
        stage.finishedAtMs = epochMsNow();
        if (routed.isOk()) {
            const JsonValue& j = routed.value().json;
            std::string chosen = j.contains("group") && j["group"].is_string()
                                     ? j["group"].get<std::string>() : "";
            bool known = false;
            for (const auto& g : groupNames) known = known || g == chosen;
            if (known) {
                group = chosen;
                stage.ok = true;
            } else {
                Logger::warn("assistant", "Router gave an unknown group",
                             {{"answer", StringUtil::utf8Prefix(j.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace), 200)}});
            }
        } else {
            Logger::warn("assistant", "Router call failed, using the default group",
                         {{"error", routed.error().message}});
        }
        out.router = std::move(stage);
    }

    // Stage 2: the group's own skills, on the group's model.
    const ModelRoute& route = routing->forGroup(group);
    out.group = group;
    out.offered = &variant(who.userRole, group, route.generalAnswers);
    if (!route.client) {
        out.pick = SvcResult<LlmCompletion>::err(
            ServiceError::serviceUnavailable("The assistant has no model"));
        out.picked.finishedAtMs = epochMsNow();
        return out;
    }
    runPick(*route.client);
    return out;
}

AssistantService::~AssistantService() {
    {
        std::lock_guard<std::mutex> lock(jobsMutex_);
        stopping_ = true;
    }
    jobsCv_.notify_all();
    for (auto& t : workers_) t.join();
}

void AssistantService::workerLoop() {
    for (;;) {
        std::shared_ptr<Job> job;
        {
            std::unique_lock<std::mutex> lock(jobsMutex_);
            jobsCv_.wait(lock, [this] { return stopping_ || !queue_.empty(); });
            if (stopping_) return;
            job = std::move(queue_.front());
            queue_.pop_front();
        }
        // Only the model calls happen here: HttpLlmClient makes its own CURL handle per call
        // and touches no Forge state. job->req is not touched by anyone else until pick is set.
        LlmCall who;
        who.userId = job->userId;
        who.userRole = job->req.userRole;
        // Anything thrown here would end the whole server (std::terminate on a worker),
        // so a failure becomes this job's error instead.
        ModelPick result;
        try {
            result = callModels(job->req, who);
        } catch (const std::exception& e) {
            Logger::error("assistant", "Model call threw", {{"error", std::string(e.what())}});
            result.pick = SvcResult<LlmCompletion>::err(
                ServiceError::internal("The assistant hit an internal error"));
        } catch (...) {
            Logger::error("assistant", "Model call threw a non-standard exception", {});
            result.pick = SvcResult<LlmCompletion>::err(
                ServiceError::internal("The assistant hit an internal error"));
        }
        if (result.picked.finishedAtMs == 0) result.picked.finishedAtMs = epochMsNow();
        std::lock_guard<std::mutex> lock(jobsMutex_);
        job->group = std::move(result.group);
        job->offered = result.offered;
        job->router = std::move(result.router);
        job->picked = std::move(result.picked);
        job->pick = std::move(result.pick);
    }
}

void AssistantService::pruneJobs(std::chrono::steady_clock::time_point now) {
    const auto ttl = std::chrono::seconds(JOB_TTL_SECONDS);
    for (auto it = jobs_.begin(); it != jobs_.end();) {
        // Queued jobs stay (a worker still holds or will take them); finished ones expire.
        bool finished = it->second->pick.has_value();
        it = (finished && now - it->second->created > ttl) ? jobs_.erase(it) : std::next(it);
    }
}

std::vector<AssistantUsageRow> AssistantService::usageRows(
    int userId, const SvcResult<LlmCompletion>& pick, const std::optional<StageCall>& router,
    const StageCall& picked, const std::string& group, const Variant* offered,
    const std::string& requestId) const {
    auto base = [&](const StageCall& stage, const char* name) {
        AssistantUsageRow row;
        row.stage = name;
        row.requestId = requestId;
        row.skillGroup = group;
        row.atEpochMs = stage.finishedAtMs;
        row.userId = userId;
        row.provider = stage.call.provider.empty() ? "local" : stage.call.provider;
        row.model = stage.call.model;
        row.inputTokens = stage.call.inputTokens;
        row.outputTokens = stage.call.outputTokens;
        row.costUsd = stage.call.costUsd;
        row.durationMs = stage.durationMs;
        return row;
    };
    std::vector<AssistantUsageRow> rows;
    if (router) {
        // The router picks a group, never a skill; ok = it named a known group.
        AssistantUsageRow r = base(*router, "router");
        r.ok = router->ok;
        rows.push_back(std::move(r));
    }
    AssistantUsageRow row = base(picked, "pick");
    if (pick.isOk()) {
        const JsonValue& p = pick.value().json;
        if (p.contains("skill") && p["skill"].is_string()) row.skill = p["skill"].get<std::string>();
        const Skill* skill = (offered ? offered->registry : registry_).find(row.skill);
        JsonValue args = p.contains("args") ? p["args"] : JsonValue::object();
        row.ok = skill && !SkillRegistry::validateArgs(skill->argsSchema, args);
        // Routing off: count the request in the picked skill's group.
        if (row.skillGroup.empty() && skill) row.skillGroup = SkillRegistry::groupOf(*skill);
    }
    rows.push_back(std::move(row));
    return rows;
}

void AssistantService::flushUsage() {
    std::vector<AssistantUsageRow> rows;
    {
        std::lock_guard<std::mutex> lock(jobsMutex_);
        for (auto& [_, job] : jobs_) {
            if (!job->pick || job->usageTaken) continue;
            job->usageTaken = true;
            for (auto& r : usageRows(job->userId, *job->pick, job->router, job->picked,
                                     job->group, job->offered, job->requestId)) {
                rows.push_back(std::move(r));
            }
        }
    }
    if (!usageSink_) return;
    for (const auto& row : rows) usageSink_(row);
}

void AssistantService::finishJob(Job& job) {
    // Only the event loop sets job.reply, so no lock is needed around it.
    if (job.reply || !job.pick) return;
    job.reply = finish(job.req, *job.pick, job.offered ? *job.offered : variant(job.req.userRole, "", true),
                       job.requestId);
    if (replySink_) replySink_(job.req, *job.reply);
}

void AssistantService::settleSavedTurns() {
    std::vector<std::shared_ptr<Job>> ready;
    {
        std::lock_guard<std::mutex> lock(jobsMutex_);
        for (const auto& [_, job] : jobs_) {
            if (job->pick && !job->reply && job->req.conversationId > 0) ready.push_back(job);
        }
    }
    for (const auto& job : ready) finishJob(*job);
    if (!ready.empty()) runHook();
}

SvcResult<JsonValue> AssistantService::submit(const Request& in) {
    flushUsage();
    settleSavedTurns();
    runHook();
    Request req = in;
    if (auto err = normalize(req)) return SvcResult<JsonValue>::err(*err);

    auto job = std::make_shared<Job>();
    job->userId = req.userId;
    job->requestId = Crypto::randomHex(16);
    job->req = std::move(req);
    job->created = clock_();

    std::string id = Crypto::randomHex(16);
    {
        std::lock_guard<std::mutex> lock(jobsMutex_);
        pruneJobs(job->created);
        std::size_t mine = 0;
        for (const auto& [_, j] : jobs_) {
            if (j->userId == job->userId && !j->reply) ++mine;
        }
        if (mine >= MAX_JOBS_PER_USER) {
            return SvcResult<JsonValue>::err(ServiceError::tooManyRequests(
                "The assistant is still working on your last request"));
        }
        if (queue_.size() >= MAX_QUEUED_JOBS) {
            return SvcResult<JsonValue>::err(
                ServiceError::serviceUnavailable("The assistant is busy, try again in a moment"));
        }
        jobs_[id] = job;
        queue_.push_back(job);
    }
    jobsCv_.notify_one();
    return SvcResult<JsonValue>::ok(JsonValue{{"job_id", id}});
}

SvcResult<std::optional<JsonValue>> AssistantService::poll(int userId, const std::string& jobId) {
    using R = SvcResult<std::optional<JsonValue>>;
    flushUsage();  // before pruning, so no finished job leaves without its row
    settleSavedTurns();
    std::shared_ptr<Job> job;
    {
        std::lock_guard<std::mutex> lock(jobsMutex_);
        pruneJobs(clock_());
        auto it = jobs_.find(jobId);
        if (it == jobs_.end() || it->second->userId != userId) {
            return R::err(ServiceError::notFound("No such assistant request (it may have expired)"));
        }
        job = it->second;
        if (!job->pick) return R::ok(std::nullopt);
    }
    // The skill runs here, on the caller's (event-loop) thread, once; later polls get the
    // same reply.
    if (!job->reply) {
        finishJob(*job);
        runHook();
    }
    if (job->reply->isErr()) return R::err(job->reply->error());
    return R::ok(job->reply->value());
}

JsonValue AssistantService::buildRouterMessages(const Request& req) const {
    JsonValue messages = JsonValue::array();
    messages.push_back({{"role", "system"}, {"content", view(req.userRole).routerPrompt}});
    for (const auto& h : req.history) messages.push_back(h);
    messages.push_back({{"role", "user"}, {"content", req.message}});
    return messages;
}

JsonValue AssistantService::buildMessages(const Request& req, const Variant& v) const {
    std::string system = v.stablePrompt +
        "\nNow: " + req.nowLocal + " (" + req.timezone + "). Use this calendar for dates:\n" +
        upcomingDays(req.nowLocal);

    JsonValue messages = JsonValue::array();
    messages.push_back({{"role", "system"}, {"content", system}});
    for (const auto& h : req.history) messages.push_back(h);
    messages.push_back({{"role", "user"}, {"content", req.message}});
    return messages;
}

JsonValue AssistantService::runSkill(const Skill& skill, const SkillCall& call) const {
    // Members are never offered an admin-only skill; this stops one reached any other way
    // (an old confirm token after a role change, a future code path).
    if (skill.adminOnly && call.userRole != "admin") {
        return reply("failed", skill, "That is only for admins.");
    }
    auto out = skill.run(call);
    if (out.isErr()) {
        return reply("failed", skill, out.error().message);
    }
    JsonValue r = reply("done", skill, out.value().message);
    r["data"] = out.value().data;
    return r;
}

void AssistantService::pruneExpired(std::chrono::steady_clock::time_point now) {
    for (auto it = pending_.begin(); it != pending_.end();) {
        it = it->second.expires <= now ? pending_.erase(it) : std::next(it);
    }
}

std::optional<ServiceError> AssistantService::normalize(Request& req) const {
    if (req.message.empty()) return ServiceError::badRequest("message is required");
    if (req.message.size() > MAX_MESSAGE) return ServiceError::badRequest("message is too long");
    if (req.timezone.empty()) req.timezone = "UTC";
    if (!validTimezone(req.timezone)) return ServiceError::badRequest("invalid timezone");
    if (req.nowLocal.empty()) {
        req.nowLocal = serverUtcNow();
        req.timezone = "UTC";
    } else if (!validNowLocal(req.nowLocal)) {
        return ServiceError::badRequest("now_local must be YYYY-MM-DDTHH:MM");
    }

    // History: last MAX_HISTORY user/assistant turns, plain strings only.
    JsonValue history = JsonValue::array();
    if (req.history.is_array()) {
        std::size_t start = req.history.size() > MAX_HISTORY ? req.history.size() - MAX_HISTORY : 0;
        for (std::size_t i = start; i < req.history.size(); ++i) {
            const auto& h = req.history[i];
            if (!h.is_object() || !h.contains("role") || !h.contains("content") ||
                !h["role"].is_string() || !h["content"].is_string()) {
                return ServiceError::badRequest("invalid history entry");
            }
            auto role = h["role"].get<std::string>();
            if (role != "user" && role != "assistant") {
                return ServiceError::badRequest("invalid history role");
            }
            auto content = StringUtil::utf8Prefix(h["content"].get<std::string>(), MAX_MESSAGE);
            history.push_back({{"role", role}, {"content", content}});
        }
    }
    req.history = std::move(history);
    return std::nullopt;
}

SvcResult<JsonValue> AssistantService::handle(const Request& in) {
    Request req = in;
    if (auto err = normalize(req)) return SvcResult<JsonValue>::err(*err);
    LlmCall who;
    who.userId = req.userId;
    who.userRole = req.userRole;
    const std::string requestId = Crypto::randomHex(16);
    auto result = callModels(req, who);
    if (usageSink_) {
        for (const auto& row : usageRows(req.userId, *result.pick, result.router, result.picked,
                                         result.group, result.offered, requestId)) {
            usageSink_(row);
        }
    }
    auto out = finish(req, *result.pick, *result.offered, requestId);
    if (replySink_) replySink_(req, out);
    runHook();
    return out;
}

std::size_t AssistantService::promptChars(const std::string& group, bool answers) const {
    auto it = adminView_.variants.find(variantKey(group, answers));
    if (it == adminView_.variants.end()) return 0;
    return it->second.stablePrompt.size() + it->second.pickSchema.dump().size();
}

SvcResult<JsonValue> AssistantService::dryRun(const Request& in) const {
    Request req = in;
    if (auto err = normalize(req)) return SvcResult<JsonValue>::err(*err);
    LlmCall who;
    who.userId = req.userId;
    who.userRole = req.userRole;
    auto result = callModels(req, who);
    JsonValue out = {{"group", result.group},
                     {"router_ok", result.router ? result.router->ok : false},
                     {"router_ms", result.router ? result.router->durationMs : 0},
                     {"router_prompt_tokens", result.router ? result.router->call.inputTokens : 0},
                     {"pick_ms", result.picked.durationMs},
                     {"pick_prompt_tokens", result.picked.call.inputTokens},
                     {"skill", ""},
                     {"args", JsonValue::object()},
                     {"args_valid", false},
                     {"args_error", nullptr},
                     {"error", nullptr}};
    if (!result.pick || result.pick->isErr()) {
        out["error"] = result.pick ? result.pick->error().message : "no pick";
        return SvcResult<JsonValue>::ok(std::move(out));
    }
    const JsonValue& p = result.pick->value().json;
    const std::string name = p.contains("skill") && p["skill"].is_string() ? p["skill"].get<std::string>() : "";
    out["skill"] = name;
    JsonValue args = p.contains("args") ? p["args"] : JsonValue::object();
    out["args"] = args;
    const Skill* skill = result.offered ? result.offered->registry.find(name) : nullptr;
    if (!skill) {
        out["args_error"] = "unknown skill";
    } else if (auto err = SkillRegistry::validateArgs(skill->argsSchema, args)) {
        out["args_error"] = *err;
    } else {
        out["args_valid"] = true;
    }
    return SvcResult<JsonValue>::ok(std::move(out));
}

SvcResult<JsonValue> AssistantService::finish(const Request& req,
                                              const SvcResult<LlmCompletion>& pick,
                                              const Variant& offered, const std::string& requestId) {
    if (pick.isErr()) return SvcResult<JsonValue>::err(pick.error());
    const LlmCompletion& completion = pick.value();
    const JsonValue meta = {{"model", completion.model},
                            {"provider", completion.provider},
                            {"fell_back", completion.fellBack},
                            {"request_id", requestId}};
    auto withMeta = [&meta](JsonValue r) {
        for (auto it = meta.begin(); it != meta.end(); ++it) r[it.key()] = it.value();
        return SvcResult<JsonValue>::ok(std::move(r));
    };
    // Never trust the model: re-check the pick even though decoding was constrained, against
    // the skills this request offered (a routed request can't reach another group's skill).
    const JsonValue& p = completion.json;
    const Skill* skill = (p.contains("skill") && p["skill"].is_string())
                             ? offered.registry.find(p["skill"].get<std::string>()) : nullptr;
    if (!skill) {
        Logger::warn("assistant", "Model picked an unknown skill", {{"pick", p.dump()}});
        return SvcResult<JsonValue>::err(ServiceError::badGateway("The assistant picked an unknown skill"));
    }
    JsonValue args = p.contains("args") ? p["args"] : JsonValue::object();
    if (auto err = SkillRegistry::validateArgs(skill->argsSchema, args)) {
        Logger::warn("assistant", "Model gave invalid args",
                     {{"skill", skill->name}, {"error", *err}});
        return SvcResult<JsonValue>::err(ServiceError::badGateway("The assistant gave invalid details: " + *err));
    }

    SkillCall call{req.userId, req.userRole, args, req.timezone, req.nowLocal};
    Logger::info("assistant", "Skill picked",
                 {{"user_id", req.userId}, {"skill", skill->name}, {"tier", skillTierName(skill->tier)}});

    if (skill->tier != SkillTier::Confirm) {
        return withMeta(runSkill(*skill, call));
    }

    auto prepared = skill->prepare(call);
    if (prepared.isErr()) {
        return withMeta(reply("failed", *skill, prepared.error().message));
    }

    const PreparedAction& action = prepared.value();
    auto now = clock_();
    const auto expires = now + std::chrono::seconds(CONFIRM_TTL_SECONDS);
    if (!action.choices.empty()) {
        // Several targets (M-26): no single card. Each choice is parked under its own
        // one-time token, so tapping one confirms exactly that one.
        JsonValue data = action.data.is_object() ? action.data : JsonValue::object();
        data["choices"] = JsonValue::array();
        std::lock_guard<std::mutex> lock(pendingMutex_);
        pruneExpired(now);
        for (const auto& choice : action.choices) {
            std::string token = Crypto::randomHex(16);
            pending_[token] = {req.userId, skill->name, choice.resolvedArgs, req.timezone,
                               req.nowLocal, meta, expires};
            JsonValue item = choice.item.is_object() ? choice.item : JsonValue::object();
            item["confirm_token"] = token;
            data["choices"].push_back(std::move(item));
        }
        JsonValue r = reply("done", *skill, action.summary);
        r["data"] = std::move(data);
        r["expires_in"] = CONFIRM_TTL_SECONDS;
        return withMeta(std::move(r));
    }

    std::string token = Crypto::randomHex(16);
    {
        std::lock_guard<std::mutex> lock(pendingMutex_);
        pruneExpired(now);
        pending_[token] = {req.userId, skill->name, action.resolvedArgs, req.timezone,
                           req.nowLocal, meta, expires};
    }
    JsonValue r = reply("needs_confirmation", *skill, action.summary);
    if (!action.data.is_null()) r["data"] = action.data;
    r["confirm_token"] = token;
    r["expires_in"] = CONFIRM_TTL_SECONDS;
    return withMeta(std::move(r));
}

SvcResult<JsonValue> AssistantService::confirm(int userId, const std::string& userRole,
                                               const std::string& token) {
    Pending action;
    {
        std::lock_guard<std::mutex> lock(pendingMutex_);
        pruneExpired(clock_());
        auto it = pending_.find(token);
        // Another user's token looks exactly like a missing one.
        if (it == pending_.end() || it->second.userId != userId) {
            return SvcResult<JsonValue>::err(
                ServiceError::notFound("Nothing to confirm (it may have expired)"));
        }
        action = std::move(it->second);
        pending_.erase(it);  // one-time
    }
    const Skill* skill = registry_.find(action.skill);
    if (!skill) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Skill no longer exists"));
    }
    Logger::info("assistant", "Confirmed action", {{"user_id", userId}, {"skill", skill->name}});
    SkillCall call{userId, userRole, action.args, action.timezone, action.nowLocal};
    JsonValue r = runSkill(*skill, call);
    for (auto it = action.meta.begin(); it != action.meta.end(); ++it) r[it.key()] = it.value();
    return SvcResult<JsonValue>::ok(std::move(r));
}

JsonValue AssistantService::usage(int userId, const std::string& userRole) const {
    const bool admin = userRole == "admin";
    JsonValue out = {{"provider", providerInfo_.provider},
                     {"model", providerInfo_.model},
                     {"claude_configured", providerInfo_.claudeConfigured}};
    if (providerInfo_.ledger) {
        auto snap = providerInfo_.ledger->snapshot();
        out["month"] = snap.month;
        out["spent_usd"] = snap.userSpent(userId);
        out["budget_usd"] = admin ? snap.caps.adminUsd : snap.caps.userUsd;
        if (admin) {
            out["total_usd"] = snap.totalUsd;
            out["ceiling_usd"] = snap.caps.totalUsd;
        }
    } else {
        out["month"] = SpendLedger::localMonth();
        out["spent_usd"] = 0.0;
        out["budget_usd"] = 0.0;
        if (admin) {
            out["total_usd"] = 0.0;
            out["ceiling_usd"] = 0.0;
        }
    }
    return out;
}

} // namespace forge
