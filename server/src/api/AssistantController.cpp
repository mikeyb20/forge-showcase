#include "AssistantController.h"
#include "../services/AssistantService.h"
#include "../services/assistant/AssistantUsage.h"
#include "../services/ConversationService.h"
#include "../services/assistant/LlmSettings.h"
#include "../services/assistant/LocalModels.h"
#include "../services/assistant/StorageMap.h"
#include "../services/assistant/FolderBrowser.h"

namespace forge {

AssistantController::AssistantController(AssistantService& service,
                                         AssistantUsageService* usageStore,
                                         LlmSettingsService* settings,
                                         ConversationService* conversations,
                                         StorageMapStore* storageMap,
                                         LocalModels* localModels,
                                         FolderBrowser* folders)
    : service_(service), usageStore_(usageStore), settings_(settings),
      conversations_(conversations), storageMap_(storageMap), localModels_(localModels),
      folders_(folders) {}

namespace {

std::string optionalString(const JsonValue& body, const char* key) {
    return body.contains(key) && body[key].is_string() ? body[key].get<std::string>() : "";
}

// Optional positive "conversation_id": 0 when absent or null; nullopt (400 sent) when bad.
std::optional<int> optionalConversationId(RequestContext& ctx, const JsonValue& body) {
    if (!body.contains("conversation_id") || body["conversation_id"].is_null()) return 0;
    const auto& v = body["conversation_id"];
    if (!v.is_number_integer() || v.get<long long>() <= 0 || v.get<long long>() > 2147483647LL) {
        ctx.respond(HttpResponse::badRequest("conversation_id must be a positive integer"));
        return std::nullopt;
    }
    return static_cast<int>(v.get<long long>());
}

bool requireConversations(RequestContext& ctx, ConversationService* conversations) {
    if (conversations) return true;
    ctx.respond(mapServiceError(
        ServiceError::serviceUnavailable("Saved conversations are not available")));
    return false;
}

} // namespace

// Body: {"message": str, "history"?: [...], "timezone"?: str, "now_local"?: "YYYY-MM-DDTHH:MM",
//        "conversation_id"?: int}. With a conversation_id the stored turns are the history
// (the client's is ignored) and the turn and its reply are saved there.
void AssistantController::ask(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto message = requireBodyString(ctx, "message");
    if (!message) return;
    const JsonValue& body = *ctx.parsedBody;

    AssistantService::Request req;
    req.userId = ctx.userId;
    req.userRole = ctx.userRole;
    req.message = *message;
    req.timezone = optionalString(body, "timezone");
    req.nowLocal = optionalString(body, "now_local");
    if (body.contains("history")) {
        if (!body["history"].is_array()) {
            ctx.respond(HttpResponse::badRequest("history must be an array"));
            return;
        }
        req.history = body["history"];
    }
    auto conversationId = optionalConversationId(ctx, body);
    if (!conversationId) return;
    req.conversationId = *conversationId;
    if (req.conversationId && !requireConversations(ctx, conversations_)) return;

    // The model call runs on a worker; the client polls GET /assistant/jobs/:id.
    auto result = req.conversationId ? conversations_->submitTurn(service_, req)
                                     : service_.submit(req);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    JsonValue body2 = result.value();
    body2["poll_after_ms"] = POLL_AFTER_MS;
    ctx.respond(HttpResponse::accepted(body2.dump()));
}

void AssistantController::job(RequestContext& ctx) {
    auto id = parsePathString(ctx, "id");
    if (!id) return;
    if (!validateMaxLength(ctx, *id, "id", 64)) return;

    auto result = service_.poll(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (!result.value()) {
        ctx.respond(HttpResponse::accepted(
            JsonValue{{"status", "pending"}, {"poll_after_ms", POLL_AFTER_MS}}.dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value()->dump()));
}

// Body: {"token": str, "conversation_id"?: int}. With a conversation_id (the caller's own) the
// outcome is saved there as an assistant turn.
void AssistantController::confirm(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto token = requireBodyString(ctx, "token");
    if (!token) return;
    if (!validateMaxLength(ctx, *token, "token", 64)) return;
    auto conversationId = optionalConversationId(ctx, *ctx.parsedBody);
    if (!conversationId) return;
    if (*conversationId) {
        if (!requireConversations(ctx, conversations_)) return;
        // Checked first, so a wrong id never runs the action.
        if (auto conv = conversations_->get(ctx.userId, *conversationId); conv.isErr()) {
            ctx.respond(mapServiceError(conv.error()));
            return;
        }
    }

    auto result = service_.confirm(ctx.userId, ctx.userRole, *token);
    if (*conversationId) {
        AssistantService::Request req;
        req.userId = ctx.userId;
        req.conversationId = *conversationId;
        conversations_->recordReply(req, result);
    }
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// Any signed-in user: their own month's Claude spend and budget, and which model answers.
// Admins also get everyone's total and the ceiling (AC-157), and everyone's requests today
// and this month for the dashboard widget (AC-135); the counts are left out if unreadable.
void AssistantController::usage(RequestContext& ctx) {
    JsonValue out = service_.usage(ctx.userId, ctx.userRole);
    if (ctx.userRole == "admin" && usageStore_) {
        if (auto counts = usageStore_->requestCounts(); counts.isOk()) {
            out["requests_today"] = counts.value().today;
            out["requests_month"] = counts.value().month;
        }
    }
    ctx.respond(HttpResponse::ok(out.dump()));
}

// Admins only (AC-137). ?range=7d|30d|3m|12m, default 30d.
void AssistantController::usageSummary(RequestContext& ctx) {
    if (ctx.userRole != "admin") {
        ctx.respond(mapServiceError(ServiceError::forbidden("Admin access required")));
        return;
    }
    if (!usageStore_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("Assistant usage is not recorded")));
        return;
    }
    std::string range = ctx.queryParam("range");
    if (range.empty()) range = "30d";
    if (!validateMaxLength(ctx, range, "range", 8)) return;
    auto result = usageStore_->summary(range);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// Body: {"request_id": str, "rating": 1 | -1 | 0}. Only the caller's own reply (any other id
// is 404); 0 clears the rating.
void AssistantController::feedback(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto requestId = requireBodyString(ctx, "request_id");
    if (!requestId) return;
    if (!validateMaxLength(ctx, *requestId, "request_id", 40)) return;
    const JsonValue& body = *ctx.parsedBody;
    if (!body.contains("rating") || !body["rating"].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest("rating must be 1, -1 or 0"));
        return;
    }
    if (!usageStore_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("Assistant usage is not recorded")));
        return;
    }
    const auto rating = body["rating"].get<long long>();
    if (rating != 1 && rating != -1 && rating != 0) {
        ctx.respond(HttpResponse::badRequest("rating must be 1, -1 or 0"));
        return;
    }
    auto result = usageStore_->rate(ctx.userId, *requestId, static_cast<int>(rating));
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(JsonValue{{"request_id", *requestId}, {"rating", rating}}.dump()));
}

void AssistantController::applySettings() {
    if (!settings_) return;
    const LlmSettings& s = settings_->current();
    service_.setRouting(settings_->buildRouting(s));
    auto info = service_.providerInfo();
    info.provider = s.defaultModel.provider;
    info.model = s.labelFor(s.defaultModel);
    info.claudeConfigured = settings_->claudeConfigured(s);
    service_.setProviderInfo(std::move(info));
}

// Admins only. The API key is never part of it.
void AssistantController::settings(RequestContext& ctx) {
    if (ctx.userRole != "admin") {
        ctx.respond(mapServiceError(ServiceError::forbidden("Admin access required")));
        return;
    }
    if (!settings_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("LLM settings are not available")));
        return;
    }
    ctx.respond(HttpResponse::ok(settings_->view(service_.registry()).dump()));
}

// Body: the settings object (keys left out keep their current values). Validated, saved and
// applied at once; the answer is the same as GET's.
void AssistantController::updateSettings(RequestContext& ctx) {
    if (ctx.userRole != "admin") {
        ctx.respond(mapServiceError(ServiceError::forbidden("Admin access required")));
        return;
    }
    if (!settings_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("LLM settings are not available")));
        return;
    }
    if (!requireJsonBody(ctx)) return;
    const JsonValue& body = *ctx.parsedBody;
    const JsonValue& settings = body.contains("settings") ? body["settings"] : body;
    auto result = settings_->update(settings, ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    applySettings();
    ctx.respond(HttpResponse::ok(settings_->view(service_.registry()).dump()));
}

// The saved local endpoint's models plus the models folder's *.gguf files. The endpoint
// call runs on LocalModels' own thread (60 s cache), never here on the event loop.
void AssistantController::localModels(RequestContext& ctx) {
    if (ctx.userRole != "admin") {
        ctx.respond(mapServiceError(ServiceError::forbidden("Admin access required")));
        return;
    }
    if (!settings_ || !localModels_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("Local models are not available")));
        return;
    }
    const bool refresh = ctx.queryParam("refresh") == "1";
    ctx.respond(HttpResponse::ok(localModels_->view(settings_->current().local.url, refresh).dump()));
}

// ─── Storage map ────────────────────────────────────────────

namespace {

// browse_enabled: the folder picker has approved roots (fix list 25).
JsonValue storageMapView(const std::vector<StorageMapEntry>& entries, const FolderBrowser* folders) {
    return {{"entries", StorageMap::toJson(entries)}, {"limits", StorageMap::limits()},
            {"browse_enabled", folders && folders->enabled()}};
}

bool requireStorageMap(RequestContext& ctx, StorageMapStore* store) {
    if (ctx.userRole != "admin") {
        ctx.respond(mapServiceError(ServiceError::forbidden("Admin access required")));
        return false;
    }
    if (!store) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("The storage map is not available")));
        return false;
    }
    return true;
}

} // namespace

// {"entries": [{name, path, note, admin_only}], "limits": {...}}
void AssistantController::storageMap(RequestContext& ctx) {
    if (!requireStorageMap(ctx, storageMap_)) return;
    ctx.respond(HttpResponse::ok(storageMapView(storageMap_->load(), folders_).dump()));
}

// Body: {"entries": [...]}, the whole list (replaces it). 400 names the first bad entry.
void AssistantController::updateStorageMap(RequestContext& ctx) {
    if (!requireStorageMap(ctx, storageMap_)) return;
    if (!requireJsonBody(ctx)) return;
    const JsonValue& body = *ctx.parsedBody;
    if (!body.is_object() || !body.contains("entries")) {
        ctx.respond(mapServiceError(ServiceError::badRequest("entries is required")));
        return;
    }
    auto result = storageMap_->save(body["entries"], ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(storageMapView(result.value(), folders_).dump()));
}

// ?path=&cursor= -> 200 {"path", "root", "parent", "folders": [{name, path}], "next_cursor"}
// (no path: the approved roots), or 202 {"pending": true, "poll_after_ms"} while a slow
// drive opens. Folders only; every path must resolve inside an approved root.
void AssistantController::browseFolders(RequestContext& ctx) {
    if (ctx.userRole != "admin") {
        ctx.respond(mapServiceError(ServiceError::forbidden("Admin access required")));
        return;
    }
    if (!folders_) {
        ctx.respond(mapServiceError(ServiceError::serviceUnavailable("Folder browsing is not available")));
        return;
    }
    auto outcome = folders_->browse(ctx.queryParam("path"), ctx.queryParam("cursor"));
    if (outcome.pending) {
        JsonValue body = {{"pending", true}, {"poll_after_ms", POLL_AFTER_MS}};
        ctx.respond(HttpResponse::accepted(body.dump()));
        return;
    }
    if (outcome.result.isErr()) {
        ctx.respond(mapServiceError(outcome.result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(outcome.result.value().dump()));
}

// ─── Saved conversations ────────────────────────────────────

// ?q=&archived=true|false&cursor=&limit= (default 30, max 100).
void AssistantController::listConversations(RequestContext& ctx) {
    if (!requireConversations(ctx, conversations_)) return;
    ConversationListQuery q;
    q.q = ctx.queryParam("q");
    q.cursor = ctx.queryParam("cursor");
    q.limit = ctx.queryParam("limit").empty() ? 30 : parseLimit(ctx);
    const std::string archived = ctx.queryParam("archived", "false");
    if (archived != "true" && archived != "false") {
        ctx.respond(HttpResponse::badRequest("archived must be true or false"));
        return;
    }
    q.archived = archived == "true";
    if (!validateMaxLength(ctx, q.q, "q", 480)) return;
    if (!validateMaxLength(ctx, q.cursor, "cursor", 64)) return;
    auto result = conversations_->list(ctx.userId, q);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

// Body (optional): {"title"?: str}. No title: untitled until the first message names it.
void AssistantController::createConversation(RequestContext& ctx) {
    if (!requireConversations(ctx, conversations_)) return;
    std::string title;
    if (ctx.parsedBody && ctx.parsedBody->is_object() && ctx.parsedBody->contains("title") &&
        !(*ctx.parsedBody)["title"].is_null()) {
        if (!(*ctx.parsedBody)["title"].is_string()) {
            ctx.respond(HttpResponse::badRequest("title must be a string"));
            return;
        }
        title = (*ctx.parsedBody)["title"].get<std::string>();
        if (!validateMaxLength(ctx, title, "title", 480)) return;
    }
    auto result = conversations_->create(ctx.userId, title);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

// Body: {"title"?: str, "archived"?: bool}, at least one.
void AssistantController::updateConversation(RequestContext& ctx) {
    if (!requireConversations(ctx, conversations_)) return;
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    if (!requireJsonBody(ctx)) return;
    const JsonValue& body = *ctx.parsedBody;
    std::optional<std::string> title;
    std::optional<bool> archived;
    if (body.contains("title")) {
        if (!body["title"].is_string()) {
            ctx.respond(HttpResponse::badRequest("title must be a string"));
            return;
        }
        title = body["title"].get<std::string>();
        if (!validateMaxLength(ctx, *title, "title", 480)) return;
    }
    if (body.contains("archived")) {
        if (!body["archived"].is_boolean()) {
            ctx.respond(HttpResponse::badRequest("archived must be true or false"));
            return;
        }
        archived = body["archived"].get<bool>();
    }
    if (!title && !archived) {
        ctx.respond(HttpResponse::badRequest("Nothing to change: send title or archived"));
        return;
    }
    auto result = conversations_->update(ctx.userId, *id, title, archived);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void AssistantController::deleteConversation(RequestContext& ctx) {
    if (!requireConversations(ctx, conversations_)) return;
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    auto result = conversations_->remove(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

// ?cursor=&limit= (default 50, max 100): the newest messages before the cursor, oldest first.
void AssistantController::conversationMessages(RequestContext& ctx) {
    if (!requireConversations(ctx, conversations_)) return;
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    MessageListQuery q;
    q.cursor = ctx.queryParam("cursor");
    q.limit = parseLimit(ctx);
    if (!validateMaxLength(ctx, q.cursor, "cursor", 64)) return;
    auto result = conversations_->messages(ctx.userId, *id, q);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
