#pragma once

#include "AssistantService.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <cstdint>
#include <optional>
#include <string>

namespace forge {

class Database;

// GET /api/v1/assistant/conversations query.
struct ConversationListQuery {
    std::string q;          // title search (case-insensitive substring), ≤ 120 chars
    bool archived = false;  // false: active chats only; true: archived only
    std::string cursor;     // opaque, from the previous page's next_cursor
    int limit = 30;
};

// GET /api/v1/assistant/conversations/:id/messages query.
struct MessageListQuery {
    std::string cursor;  // opaque, from the previous page's next_cursor
    int limit = 50;
};

// Saved assistant conversations (migration 027, docs/assistant.md "Conversations").
// Every query is owner scoped: another user's conversation id looks exactly like a missing
// one (404).
//
// Conversation: {id, title, created_at, updated_at, archived, preview}; preview is the last
//   message's text (≤ 120 chars) or "" for an empty chat.
// Message: {id, conversation_id, role, content, reply|null, request_id|null, created_at}.
// Lists: {items, has_more, next_cursor?}.
//
// Page order: conversations newest updated first. Messages: each page holds the newest
// `limit` messages older than the cursor, oldest→newest inside the page; next_cursor asks for
// the page before it (a chat opens at its latest messages and loads earlier ones on demand).
class ConversationService {
public:
    static constexpr std::size_t kMaxTitleChars = 120;
    static constexpr std::size_t kAutoTitleChars = 60;
    static constexpr std::size_t kPreviewChars = 120;

    explicit ConversationService(Database& db) : db_(db) {}

    SvcResult<JsonValue> list(int userId, const ConversationListQuery& query);
    // title may be empty (untitled; the first message names it).
    SvcResult<JsonValue> create(int userId, const std::string& title);
    SvcResult<JsonValue> get(int userId, int id);
    // Either may be absent; a present title must be 1 to 120 characters, one line.
    SvcResult<JsonValue> update(int userId, int id, const std::optional<std::string>& title,
                                std::optional<bool> archived);
    SvcResult<void> remove(int userId, int id);
    SvcResult<JsonValue> messages(int userId, int id, const MessageListQuery& query);

    // The last `maxTurns` stored turns, oldest first, as [{"role", "content"}] for the
    // model; failed requests are left out. notFound when it is not the caller's.
    SvcResult<JsonValue> history(int userId, int id, std::size_t maxTurns);
    // Store one turn and bump updated_at. A user turn on an untitled conversation names it
    // (autoTitle). reply is stored for assistant turns only, with every confirm_token removed.
    SvcResult<JsonValue> append(int userId, int id, const std::string& role,
                                const std::string& content, const JsonValue& reply,
                                const std::string& requestId);

    // POST /api/v1/assistant with a conversation_id: history from the stored turns (the
    // client's is ignored), queue the turn, then store the user's words. Returns submit()'s
    // {"job_id"} plus "conversation" (the conversation after the store, title included).
    SvcResult<JsonValue> submitTurn(AssistantService& assistant, AssistantService::Request req);
    // AssistantService's reply sink: store the reply (or the error) of a turn that named a
    // conversation. A conversation deleted meanwhile is skipped quietly.
    void recordReply(const AssistantService::Request& req, const SvcResult<JsonValue>& reply);

    // "Plan the garden for spring" from the first message: whitespace collapsed, at most 60
    // characters, cut at the last word break when there is one, "…" when cut.
    static std::string autoTitle(const std::string& message);
    // A reply safe to store: every "confirm_token" removed at any depth, and "expires_in".
    static JsonValue storableReply(const JsonValue& reply);

private:
    Database& db_;
};

} // namespace forge
