#include "SearchService.h"
#include "../util/Logger.h"
#include "../db/SqlTime.h"
#include "TagService.h"

#include <unordered_set>

namespace forge {

SearchService::SearchService(Database& db) : db_(db) {}

SvcResult<JsonValue> SearchService::search(int userId, const std::string& query,
                                         const std::string& type, int limit,
                                         const NoteListFilter& noteFilter,
                                         const std::string& noteCursor) {
    if (query.size() < 2) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Search query must be at least 2 characters"));
    }

    static const std::unordered_set<std::string> validTypes = {
        "all", "projects", "files", "users", "messages", "notes"};
    if (!validTypes.count(type)) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest(
            "Invalid search type. Must be one of: all, projects, files, users, messages, notes"));
    }

    if (limit < 1) limit = 1;
    if (limit > 50) limit = 50;

    JsonValue result;

    if (type == "all") {
        int perTypeLimit = 5;
        result["projects"] = searchProjects(userId, query, perTypeLimit);
        result["files"] = searchFiles(userId, query, perTypeLimit);
        result["users"] = searchUsers(query, perTypeLimit);
        result["messages"] = searchMessages(userId, query, perTypeLimit);
        auto notes = searchNotes(userId, query, perTypeLimit, noteFilter, "", /*paged=*/false);
        if (notes.isErr()) return notes;
        auto notesJson = notes.takeValue();
        result["notes"] = std::move(notesJson["notes"]);
    } else if (type == "notes") {
        return searchNotes(userId, query, limit, noteFilter, noteCursor, /*paged=*/true);
    } else if (type == "projects") {
        result[type] = searchProjects(userId, query, limit);
    } else if (type == "files") {
        result[type] = searchFiles(userId, query, limit);
    } else if (type == "users") {
        result[type] = searchUsers(query, limit);
    } else {
        result[type] = searchMessages(userId, query, limit);
    }

    return SvcResult<JsonValue>::ok(std::move(result));
}

JsonValue SearchService::searchProjects(int userId, const std::string& query, int limit) {
    auto rows = db_.query(
        "SELECT p.id, p.title, p.description_md, p.is_public, p.is_featured, "
        "p.owner_id, u.username AS owner_username, p.created_at, "
        "ts_rank(p.search_vector, plainto_tsquery('forge_english', $1)) AS rank "
        "FROM projects p "
        "JOIN users u ON u.id = p.owner_id "
        "WHERE p.search_vector @@ plainto_tsquery('forge_english', $1) "
        "AND (p.is_public = true OR p.owner_id = $2) "
        "ORDER BY rank DESC LIMIT $3",
        {query, std::to_string(userId), std::to_string(limit)});

    JsonValue results = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue item;
        item["id"] = row.getInt("id");
        item["title"] = row.get("title");
        item["description_md"] = row.getAsJson("description_md");
        item["is_public"] = row.getBool("is_public");
        item["is_featured"] = row.getBool("is_featured");
        item["owner_username"] = row.get("owner_username");
        item["created_at"] = pgToIso(row.get("created_at"));
        results.push_back(std::move(item));
    }
    return results;
}

JsonValue SearchService::searchFiles(int userId, const std::string& query, int limit) {
    // Filenames are indexed with '.', '_', '-' replaced by spaces (see
    // migration 008) so 'regression.txt' tokenizes as 'regress' + 'txt'.
    // Apply the same preprocessing to the query so exact-filename searches
    // still match.
    auto rows = db_.query(
        "SELECT f.id, f.filename, f.mime_type, f.size_bytes, f.created_at, "
        "ts_rank(f.search_vector, plainto_tsquery('forge_english', regexp_replace($1, '[._\\-]+', ' ', 'g'))) AS rank "
        "FROM files f "
        "WHERE f.search_vector @@ plainto_tsquery('forge_english', regexp_replace($1, '[._\\-]+', ' ', 'g')) "
        "AND f.owner_id = $2 "
        "ORDER BY rank DESC LIMIT $3",
        {query, std::to_string(userId), std::to_string(limit)});

    JsonValue results = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue item;
        item["id"] = row.getInt("id");
        item["filename"] = row.get("filename");
        item["mime_type"] = row.get("mime_type");
        item["size_bytes"] = row.getInt64("size_bytes");
        item["created_at"] = pgToIso(row.get("created_at"));
        results.push_back(std::move(item));
    }
    return results;
}

JsonValue SearchService::searchUsers(const std::string& query, int limit) {
    auto rows = db_.query(
        "SELECT id, username, display_name, avatar_path, "
        "ts_rank(search_vector, plainto_tsquery('forge_english', $1)) AS rank "
        "FROM users "
        "WHERE search_vector @@ plainto_tsquery('forge_english', $1) "
        "ORDER BY rank DESC LIMIT $2",
        {query, std::to_string(limit)});

    JsonValue results = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue item;
        item["id"] = row.getInt("id");
        item["username"] = row.get("username");
        item["display_name"] = row.getAsJson("display_name");
        item["avatar_path"] = row.getAsJson("avatar_path");
        results.push_back(std::move(item));
    }
    return results;
}

JsonValue SearchService::searchMessages(int userId, const std::string& query, int limit) {
    auto rows = db_.query(
        "SELECT m.id, m.content, m.channel_id, m.sender_id, u.username AS sender_username, "
        "m.created_at, "
        "ts_rank(m.search_vector, plainto_tsquery('forge_english', $1)) AS rank "
        "FROM messages m "
        "JOIN users u ON u.id = m.sender_id "
        "WHERE m.search_vector @@ plainto_tsquery('forge_english', $1) "
        "AND m.deleted_at IS NULL "
        "AND m.channel_id IN (SELECT channel_id FROM channel_members WHERE user_id = $2) "
        "ORDER BY rank DESC LIMIT $3",
        {query, std::to_string(userId), std::to_string(limit)});

    JsonValue results = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue item;
        item["id"] = row.getInt("id");
        item["content"] = row.get("content");
        item["channel_id"] = row.getInt("channel_id");
        item["sender_username"] = row.get("sender_username");
        item["created_at"] = pgToIso(row.get("created_at"));
        results.push_back(std::move(item));
    }
    return results;
}

SvcResult<JsonValue> SearchService::searchNotes(int userId, const std::string& query, int limit,
                                                const NoteListFilter& filter,
                                                const std::string& cursor, bool paged) {
    // Owner-scoped: notes are private (no sharing model), so only the owner's
    // own notes ever match. Every kind is searched (AC-27); archived notes are
    // hidden unless the filter asks (AC-08). Returns a 200-char snippet of the
    // body rather than the full (unbounded) body_md.
    std::string inner =
        "SELECT n.id, n.title, LEFT(n.body_md, 200) AS snippet, n.created_at, n.kind, "
        "n.state, n.project_id, n.url, " + TagService::noteTagsJsonSql("n.id") + " AS tags_json, "
        "ts_rank(n.search_vector, plainto_tsquery('forge_english', $1)) AS rank "
        "FROM notes n "
        "WHERE n.search_vector @@ plainto_tsquery('forge_english', $1) "
        "AND n.owner_id = $2";
    std::vector<std::string> params = {query, std::to_string(userId)};
    int idx = 3;
    if (auto bad = NoteService::appendFilterSql(filter, "n", inner, params, idx)) {
        return SvcResult<JsonValue>::err(*bad);
    }

    // Keyset on (rank, id), both descending (AC-29). The cursor carries the rank as
    // Postgres printed it (shortest exact float4 text), so the boundary is exact.
    std::string sql = "SELECT * FROM (" + inner + ") s";
    if (paged && !cursor.empty()) {
        const auto sep = cursor.find('_');
        const std::string rank = sep == std::string::npos ? "" : cursor.substr(0, sep);
        const std::string id = sep == std::string::npos ? "" : cursor.substr(sep + 1);
        const bool rankOk = !rank.empty() && rank.size() <= 32 &&
                            rank.find_first_not_of("0123456789.eE+-") == std::string::npos;
        const bool idOk = !id.empty() && id.size() <= 9 &&
                          id.find_first_not_of("0123456789") == std::string::npos;
        if (!rankOk || !idOk) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
        }
        sql += " WHERE (s.rank, s.id) < ($" + std::to_string(idx) + "::real, $" +
               std::to_string(idx + 1) + "::int)";
        params.push_back(rank);
        params.push_back(id);
        idx += 2;
    }
    sql += " ORDER BY s.rank DESC, s.id DESC LIMIT $" + std::to_string(idx);
    params.push_back(std::to_string(paged ? limit + 1 : limit));

    auto rows = db_.query(sql, params);
    const bool hasMore = paged && static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue results = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue item;
        item["id"] = row.getInt("id");
        item["title"] = row.get("title");
        item["snippet"] = row.get("snippet");
        item["kind"] = row.get("kind");
        item["state"] = row.get("state");
        // Bookmarks: the saved link (null for other kinds).
        item["url"] = row.isNull("url") ? JsonValue(nullptr) : JsonValue(row.get("url"));
        item["project_id"] = row.isNull("project_id") ? JsonValue(nullptr) : JsonValue(row.getInt("project_id"));
        item["tags"] = row.isNull("tags_json") ? JsonValue::array() : Json::parse(row.get("tags_json"));
        item["created_at"] = pgToIso(row.get("created_at"));
        results.push_back(std::move(item));
    }
    JsonValue out;
    out["notes"] = std::move(results);
    if (paged) {
        out["has_more"] = hasMore;
        if (hasMore && !rows.empty()) {
            out["next_cursor"] = rows.back().get("rank") + "_" + std::to_string(rows.back().getInt("id"));
        }
    }
    return SvcResult<JsonValue>::ok(std::move(out));
}

} // namespace forge
