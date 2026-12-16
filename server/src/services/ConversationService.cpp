#include "ConversationService.h"

#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/Logger.h"
#include "../util/StringUtil.h"

#include <algorithm>
#include <exception>
#include <utility>

namespace forge {

namespace {

constexpr const char* kLog = "assistant";

// The last message's text, cut in SQL so a long answer never leaves the database whole.
constexpr const char* kConversationColumns =
    "c.id, c.title, c.created_at, c.updated_at, c.archived, "
    "COALESCE(left((SELECT m.content FROM assistant_messages m WHERE m.conversation_id = c.id "
    "ORDER BY m.created_at DESC, m.id DESC LIMIT 1), 120), '') AS preview";

constexpr const char* kMessageColumns =
    "id, conversation_id, role, content, reply, request_id, created_at";

ServiceError notFound() { return ServiceError::notFound("Conversation not found"); }

JsonValue conversationJson(const Row& row) {
    JsonValue c = JsonValue::object();
    c["id"] = row.getInt("id");
    c["title"] = row.get("title");
    c["created_at"] = pgToIso(row.get("created_at"));
    c["updated_at"] = pgToIso(row.get("updated_at"));
    c["archived"] = row.getBool("archived");
    c["preview"] = row.get("preview");
    return c;
}

JsonValue messageJson(const Row& row) {
    JsonValue m = JsonValue::object();
    m["id"] = row.getInt64("id");
    m["conversation_id"] = row.getInt("conversation_id");
    m["role"] = row.get("role");
    m["content"] = row.get("content");
    m["reply"] = nullptr;
    if (!row.isNull("reply")) {
        try {
            m["reply"] = Json::parse(row.get("reply"));
        } catch (const std::exception&) {
            m["reply"] = nullptr;
        }
    }
    m["request_id"] = row.getAsJson("request_id");
    // Fix list 36: the user's thumbs on this reply (1, -1), null when not rated. Only the
    // message list joins it; a freshly stored message has no rating yet.
    m["rating"] = row.columns.count("rating") ? row.getIntAsJson("rating") : JsonValue(nullptr);
    m["created_at"] = pgToIso(row.get("created_at"));
    return m;
}

// Keyset cursor "timestamp,id" (the raw timestamp with 'T' for the space).
struct Cursor {
    std::string ts;
    std::string id;
};

std::optional<Cursor> parseCursor(const std::string& cursor) {
    if (cursor.empty() || cursor.size() > 64) return std::nullopt;
    auto comma = cursor.rfind(',');
    if (comma == std::string::npos) return std::nullopt;
    Cursor c{cursor.substr(0, comma), cursor.substr(comma + 1)};
    if (c.ts.size() < 19 || c.ts.find_first_not_of("0123456789-:.+T") != std::string::npos) {
        return std::nullopt;
    }
    auto id = StringUtil::toInt64(c.id);
    if (!id || *id <= 0 || std::to_string(*id) != c.id) return std::nullopt;
    return c;
}

std::string cursorFor(const Row& row, const char* tsColumn) {
    // Raw timestamp, not pgToIso: ms truncation would move the keyset boundary.
    std::string ts = row.get(tsColumn);
    std::replace(ts.begin(), ts.end(), ' ', 'T');
    return ts + "," + row.get("id");
}

// UTF-8 code points (lead bytes); the input is already valid or Postgres refuses it.
std::size_t codePoints(const std::string& s) {
    std::size_t n = 0;
    for (const char c : s) n += (static_cast<unsigned char>(c) & 0xC0) != 0x80;
    return n;
}

// Trimmed, 1 to 120 characters, no control characters.
SvcResult<std::string> normalizeTitle(const std::string& in) {
    using Res = SvcResult<std::string>;
    std::string title = StringUtil::trim(in);
    if (title.empty()) return Res::err(ServiceError::badRequest("Title is required"));
    for (const char raw : title) {
        const auto c = static_cast<unsigned char>(raw);
        if (c < 0x20 || c == 0x7F) {
            return Res::err(ServiceError::badRequest("Title must be one line"));
        }
    }
    if (codePoints(title) > ConversationService::kMaxTitleChars) {
        return Res::err(ServiceError::badRequest("Title must be at most 120 characters"));
    }
    return Res::ok(std::move(title));
}

// ILIKE pattern for a literal substring (ESCAPE '\').
std::string likePattern(const std::string& q) {
    std::string out = "%";
    for (char c : q) {
        if (c == '\\' || c == '%' || c == '_') out += '\\';
        out += c;
    }
    return out + "%";
}

void stripTokens(JsonValue& v) {
    if (v.is_object()) {
        v.erase("confirm_token");
        for (auto& [_, child] : v.items()) stripTokens(child);
    } else if (v.is_array()) {
        for (auto& child : v) stripTokens(child);
    }
}

} // namespace

std::string ConversationService::autoTitle(const std::string& message) {
    // Collapse every run of whitespace or control characters to one space.
    std::string flat;
    for (const char raw : message) {
        const auto c = static_cast<unsigned char>(raw);
        if (c <= 0x20 || c == 0x7F) {
            if (!flat.empty() && flat.back() != ' ') flat += ' ';
        } else {
            flat += static_cast<char>(c);
        }
    }
    flat = StringUtil::trim(flat);
    if (codePoints(flat) <= kAutoTitleChars) return flat;

    // The first 60 code points, then back to the last space if one is far enough in.
    std::size_t bytes = 0, points = 0;
    while (bytes < flat.size()) {
        if ((static_cast<unsigned char>(flat[bytes]) & 0xC0) != 0x80) {
            if (points == kAutoTitleChars) break;
            ++points;
        }
        ++bytes;
    }
    std::string cut = flat.substr(0, bytes);
    auto space = cut.rfind(' ');
    if (space != std::string::npos && space >= 20) cut = cut.substr(0, space);
    cut = StringUtil::trim(cut);
    while (!cut.empty() && (cut.back() == ',' || cut.back() == '.' || cut.back() == ';' ||
                            cut.back() == ':' || cut.back() == '-')) {
        cut.pop_back();
    }
    return cut + "\xE2\x80\xA6";  // …
}

JsonValue ConversationService::storableReply(const JsonValue& reply) {
    JsonValue out = reply;
    stripTokens(out);
    if (out.is_object()) out.erase("expires_in");
    return out;
}

SvcResult<JsonValue> ConversationService::list(int userId, const ConversationListQuery& q) {
    using Res = SvcResult<JsonValue>;
    if (codePoints(q.q) > kMaxTitleChars) return Res::err(ServiceError::badRequest("q is too long"));
    std::string sql = std::string("SELECT ") + kConversationColumns +
                      " FROM assistant_conversations c WHERE c.owner_id = $1 AND c.archived = $2";
    std::vector<std::string> params = {std::to_string(userId), q.archived ? "true" : "false"};
    const std::string search = StringUtil::trim(q.q);
    if (!search.empty()) {
        params.push_back(likePattern(search));
        sql += " AND c.title ILIKE $" + std::to_string(params.size()) + " ESCAPE '\\'";
    }
    if (!q.cursor.empty()) {
        auto c = parseCursor(q.cursor);
        if (!c) return Res::err(ServiceError::badRequest("Invalid cursor"));
        params.push_back(c->ts);
        const std::string ts = "$" + std::to_string(params.size()) + "::timestamptz";
        params.push_back(c->id);
        const std::string id = "$" + std::to_string(params.size());
        sql += " AND (c.updated_at < " + ts + " OR (c.updated_at = " + ts + " AND c.id < " + id + "))";
    }
    params.push_back(std::to_string(q.limit + 1));
    sql += " ORDER BY c.updated_at DESC, c.id DESC LIMIT $" + std::to_string(params.size());

    std::vector<Row> rows;
    try {
        rows = db_.query(sql, params);
    } catch (const std::exception& e) {
        Logger::warn(kLog, "Conversation list query failed", {{"error", std::string(e.what())}});
        return Res::err(q.cursor.empty() && search.empty()
                            ? ServiceError::internal("Could not read the conversations")
                            : ServiceError::badRequest("Invalid cursor or search"));
    }
    const bool hasMore = static_cast<int>(rows.size()) > q.limit;
    if (hasMore) rows.pop_back();

    JsonValue out = {{"items", JsonValue::array()}, {"has_more", hasMore}};
    for (const auto& r : rows) out["items"].push_back(conversationJson(r));
    if (hasMore && !rows.empty()) out["next_cursor"] = cursorFor(rows.back(), "updated_at");
    return Res::ok(std::move(out));
}

SvcResult<JsonValue> ConversationService::get(int userId, int id) {
    auto row = db_.queryOne(std::string("SELECT ") + kConversationColumns +
                                " FROM assistant_conversations c WHERE c.id = $1 AND c.owner_id = $2",
                            {std::to_string(id), std::to_string(userId)});
    if (!row) return SvcResult<JsonValue>::err(notFound());
    return SvcResult<JsonValue>::ok(conversationJson(*row));
}

SvcResult<JsonValue> ConversationService::create(int userId, const std::string& titleIn) {
    using Res = SvcResult<JsonValue>;
    std::string title;
    if (!StringUtil::trim(titleIn).empty()) {
        auto clean = normalizeTitle(titleIn);
        if (clean.isErr()) return Res::err(clean.error());
        title = clean.value();
    }
    std::optional<Row> row;
    try {
        row = db_.queryOne("INSERT INTO assistant_conversations (owner_id, title) VALUES ($1, $2) "
                           "RETURNING id",
                           {std::to_string(userId), title});
    } catch (const std::exception& e) {
        Logger::warn(kLog, "Conversation create failed", {{"error", std::string(e.what())}});
        return Res::err(ServiceError::badRequest("Title must be valid text"));
    }
    if (!row) return Res::err(ServiceError::internal("Could not create the conversation"));
    Logger::info(kLog, "Conversation created", {{"user_id", userId}, {"conversation_id", row->getInt("id")}});
    return get(userId, row->getInt("id"));
}

SvcResult<JsonValue> ConversationService::update(int userId, int id,
                                                 const std::optional<std::string>& titleIn,
                                                 std::optional<bool> archived) {
    using Res = SvcResult<JsonValue>;
    std::string title;
    if (titleIn) {
        auto clean = normalizeTitle(*titleIn);
        if (clean.isErr()) return Res::err(clean.error());
        title = clean.value();
    }
    // Renaming doesn't move a chat to the top of the list: updated_at is the last message.
    std::optional<Row> row;
    try {
        row = db_.queryOne(
            "UPDATE assistant_conversations SET "
            "title = CASE WHEN $3 THEN $4 ELSE title END, "
            "archived = CASE WHEN $5 THEN $6::boolean ELSE archived END "
            "WHERE id = $1 AND owner_id = $2 RETURNING id",
            {std::to_string(id), std::to_string(userId), titleIn ? "true" : "false", title,
             archived ? "true" : "false", archived.value_or(false) ? "true" : "false"});
    } catch (const std::exception& e) {
        Logger::warn(kLog, "Conversation update failed", {{"error", std::string(e.what())}});
        return Res::err(ServiceError::badRequest("Title must be valid text"));
    }
    if (!row) return Res::err(notFound());
    return get(userId, id);
}

SvcResult<void> ConversationService::remove(int userId, int id) {
    // Its messages go with it (ON DELETE CASCADE).
    int n = db_.execute("DELETE FROM assistant_conversations WHERE id = $1 AND owner_id = $2",
                        {std::to_string(id), std::to_string(userId)});
    if (n == 0) return SvcResult<void>::err(notFound());
    Logger::info(kLog, "Conversation deleted", {{"user_id", userId}, {"conversation_id", id}});
    return SvcResult<void>::ok();
}

SvcResult<JsonValue> ConversationService::messages(int userId, int id, const MessageListQuery& q) {
    using Res = SvcResult<JsonValue>;
    if (!db_.queryOne("SELECT 1 FROM assistant_conversations WHERE id = $1 AND owner_id = $2",
                      {std::to_string(id), std::to_string(userId)})) {
        return Res::err(notFound());
    }
    // Fix list 36: each reply's thumbs come from the caller's own pick-stage usage row
    // (one per request_id, idx_assistant_usage_request_stage). Rolled-up rows lose request_id.
    std::string sql =
        "SELECT m.id, m.conversation_id, m.role, m.content, m.reply, m.request_id, m.created_at, "
        "u.rating FROM assistant_messages m "
        "LEFT JOIN assistant_usage u ON u.request_id = m.request_id AND u.stage = 'pick' "
        "AND u.user_id = $2::int "
        "WHERE m.conversation_id = $1";
    std::vector<std::string> params = {std::to_string(id), std::to_string(userId)};
    if (!q.cursor.empty()) {
        auto c = parseCursor(q.cursor);
        if (!c) return Res::err(ServiceError::badRequest("Invalid cursor"));
        sql += " AND (m.created_at < $3::timestamptz OR (m.created_at = $3::timestamptz AND m.id < $4))";
        params.push_back(c->ts);
        params.push_back(c->id);
    }
    params.push_back(std::to_string(q.limit + 1));
    sql += " ORDER BY m.created_at DESC, m.id DESC LIMIT $" + std::to_string(params.size());

    std::vector<Row> rows;
    try {
        rows = db_.query(sql, params);
    } catch (const std::exception& e) {
        Logger::warn(kLog, "Message list query failed", {{"error", std::string(e.what())}});
        return Res::err(q.cursor.empty() ? ServiceError::internal("Could not read the messages")
                                         : ServiceError::badRequest("Invalid cursor"));
    }
    const bool hasMore = static_cast<int>(rows.size()) > q.limit;
    if (hasMore) rows.pop_back();

    JsonValue out = {{"items", JsonValue::array()}, {"has_more", hasMore}};
    // Newest first from the query; the page reads oldest→newest. The cursor is the oldest.
    if (hasMore && !rows.empty()) out["next_cursor"] = cursorFor(rows.back(), "created_at");
    for (auto it = rows.rbegin(); it != rows.rend(); ++it) out["items"].push_back(messageJson(*it));
    return Res::ok(std::move(out));
}

SvcResult<JsonValue> ConversationService::history(int userId, int id, std::size_t maxTurns) {
    using Res = SvcResult<JsonValue>;
    if (!db_.queryOne("SELECT 1 FROM assistant_conversations WHERE id = $1 AND owner_id = $2",
                      {std::to_string(id), std::to_string(userId)})) {
        return Res::err(notFound());
    }
    auto rows = db_.query(
        "SELECT role, content FROM (SELECT role, content, created_at, id FROM assistant_messages "
        "WHERE conversation_id = $1 AND NOT (role = 'assistant' AND reply->>'status' = 'error') "
        "ORDER BY created_at DESC, id DESC LIMIT $2) t ORDER BY created_at, id",
        {std::to_string(id), std::to_string(maxTurns)});
    JsonValue out = JsonValue::array();
    for (const auto& r : rows) {
        out.push_back({{"role", r.get("role")}, {"content", r.get("content")}});
    }
    return Res::ok(std::move(out));
}

SvcResult<JsonValue> ConversationService::append(int userId, int id, const std::string& role,
                                                 const std::string& contentIn,
                                                 const JsonValue& reply,
                                                 const std::string& requestId) {
    using Res = SvcResult<JsonValue>;
    if (role != "user" && role != "assistant") return Res::err(ServiceError::badRequest("invalid role"));
    std::string content = contentIn;
    if (role == "user" && content.size() > AssistantService::MAX_MESSAGE) {
        return Res::err(ServiceError::badRequest("message is too long"));
    }
    std::string replyText;
    if (role == "assistant" && !reply.is_null()) {
        replyText = storableReply(reply).dump(-1, ' ', false, JsonValue::error_handler_t::replace);
    }
    const std::string title = role == "user" ? autoTitle(content) : "";

    try {
        auto tx = db_.beginTransaction();
        if (tx.isErr()) return Res::err(ServiceError::internal("Could not save the message"));
        Transaction t = tx.takeValue();
        // Owner check, the bump and (for a user turn on an untitled chat) the title in one go.
        auto conv = t.query(
            "UPDATE assistant_conversations SET updated_at = NOW(), "
            "title = CASE WHEN title = '' AND $3 <> '' THEN $3 ELSE title END "
            "WHERE id = $1 AND owner_id = $2 RETURNING id",
            {std::to_string(id), std::to_string(userId), title});
        if (conv.empty()) return Res::err(notFound());
        auto rows = t.query(std::string("INSERT INTO assistant_messages "
                                        "(conversation_id, role, content, reply, request_id) "
                                        "VALUES ($1, $2, $3, NULLIF($4, '')::jsonb, NULLIF($5, '')) "
                                        "RETURNING ") + kMessageColumns,
                            {std::to_string(id), role, content, replyText, requestId.substr(0, 40)});
        if (rows.empty()) return Res::err(ServiceError::internal("Could not save the message"));
        if (t.commit().isErr()) return Res::err(ServiceError::internal("Could not save the message"));
        return Res::ok(messageJson(rows.front()));
    } catch (const std::exception& e) {
        Logger::warn(kLog, "Message store failed", {{"error", std::string(e.what())}});
        return Res::err(ServiceError::badRequest("The message could not be saved"));
    }
}

SvcResult<JsonValue> ConversationService::submitTurn(AssistantService& assistant,
                                                     AssistantService::Request req) {
    using Res = SvcResult<JsonValue>;
    // Earlier turns answered while nobody polled are stored first, so they are in the history.
    assistant.settleSavedTurns();
    auto past = history(req.userId, req.conversationId, AssistantService::MAX_HISTORY);
    if (past.isErr()) return Res::err(past.error());
    req.history = past.value();  // the stored turns, never the client's

    auto submitted = assistant.submit(req);
    if (submitted.isErr()) return submitted;
    JsonValue out = submitted.value();

    // Stored after submit() accepted it, so a refused turn (busy, bad input) leaves nothing.
    // The message was validated there; StringUtil::trim matches what the user sees.
    auto stored = append(req.userId, req.conversationId, "user", StringUtil::trim(req.message),
                         nullptr, "");
    if (stored.isErr()) {
        Logger::warn(kLog, "User turn not stored",
                     {{"conversation_id", req.conversationId}, {"error", stored.error().message}});
    }
    if (auto conv = get(req.userId, req.conversationId); conv.isOk()) out["conversation"] = conv.value();
    return Res::ok(std::move(out));
}

void ConversationService::recordReply(const AssistantService::Request& req,
                                      const SvcResult<JsonValue>& reply) {
    if (req.conversationId <= 0) return;
    SvcResult<JsonValue> stored = SvcResult<JsonValue>::err(ServiceError::internal(""));
    if (reply.isOk()) {
        const JsonValue& r = reply.value();
        std::string message = r.contains("message") && r["message"].is_string()
                                  ? r["message"].get<std::string>() : "";
        std::string requestId = r.contains("request_id") && r["request_id"].is_string()
                                    ? r["request_id"].get<std::string>() : "";
        stored = append(req.userId, req.conversationId, "assistant", message, r, requestId);
    } else {
        JsonValue r = {{"status", "error"}, {"message", reply.error().message}};
        stored = append(req.userId, req.conversationId, "assistant", reply.error().message, r, "");
    }
    if (stored.isErr()) {
        Logger::debug(kLog, "Reply not stored (conversation gone?)",
                      {{"conversation_id", req.conversationId}, {"error", stored.error().message}});
    }
}

} // namespace forge
