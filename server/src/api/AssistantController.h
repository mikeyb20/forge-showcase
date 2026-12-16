#pragma once

#include "../core/Middleware.h"
#include "../core/HttpResponse.h"

namespace forge {

class AssistantService;
class AssistantUsageService;
class ConversationService;
class LlmSettingsService;
class StorageMapStore;
class LocalModels;
class FolderBrowser;

class AssistantController {
public:
    // usageStore may be null (no summary or feedback then: 503); settings may be null (503);
    // conversations may be null (no saved chats then: 503, and conversation_id is refused).
    AssistantController(AssistantService& service, AssistantUsageService* usageStore = nullptr,
                        LlmSettingsService* settings = nullptr,
                        ConversationService* conversations = nullptr,
                        StorageMapStore* storageMap = nullptr,
                        LocalModels* localModels = nullptr,
                        FolderBrowser* folders = nullptr);

    // POST /api/v1/assistant -> 202 {"job_id", "poll_after_ms", "conversation"?}
    void ask(RequestContext& ctx);
    void job(RequestContext& ctx);      // GET /api/v1/assistant/jobs/:id -> 202 pending | 200 reply
    void confirm(RequestContext& ctx);  // POST /api/v1/assistant/confirm
    void usage(RequestContext& ctx);    // GET /api/v1/assistant/usage (own month; admin: + total)
    void usageSummary(RequestContext& ctx);  // GET /api/v1/assistant/usage/summary?range= (admin)
    void feedback(RequestContext& ctx);      // POST /api/v1/assistant/feedback (own replies)
    void settings(RequestContext& ctx);      // GET /api/v1/assistant/settings (admin)
    void updateSettings(RequestContext& ctx);  // PUT /api/v1/assistant/settings (admin)
    // GET /api/v1/assistant/local-models?refresh=1 (admin): installed local models for the
    // settings page's dropdowns. Answers at once from a cache; "pending" = poll again.
    void localModels(RequestContext& ctx);
    // The where_is storage map (docs/assistant.md "Storage map"), admins only.
    void storageMap(RequestContext& ctx);        // GET /api/v1/assistant/storage-map
    void updateStorageMap(RequestContext& ctx);  // PUT /api/v1/assistant/storage-map
    // Folder picker under the approved roots (fix list 25): 200 page | 202 pending.
    void browseFolders(RequestContext& ctx);     // GET /api/v1/assistant/storage-map/browse

    // Saved conversations (docs/assistant.md "Conversations"); each caller sees only their own.
    void listConversations(RequestContext& ctx);    // GET  /assistant/conversations
    void createConversation(RequestContext& ctx);   // POST /assistant/conversations -> 201
    void updateConversation(RequestContext& ctx);   // PATCH /assistant/conversations/:id
    void deleteConversation(RequestContext& ctx);   // DELETE /assistant/conversations/:id -> 204
    void conversationMessages(RequestContext& ctx); // GET /assistant/conversations/:id/messages

    // The routing and the usage line's provider/model for the current settings (AppContext
    // at start, and after every saved change: applied live, no restart).
    void applySettings();

    static constexpr int POLL_AFTER_MS = 500;

private:
    AssistantService& service_;
    AssistantUsageService* usageStore_;
    LlmSettingsService* settings_;
    ConversationService* conversations_;
    StorageMapStore* storageMap_;
    LocalModels* localModels_;
    FolderBrowser* folders_;
};

} // namespace forge
