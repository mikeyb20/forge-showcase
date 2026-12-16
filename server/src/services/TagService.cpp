#include "TagService.h"
#include "../util/Logger.h"

#include <algorithm>
#include <cctype>
#include <unordered_set>

namespace forge {

TagService::TagService(Database& db) : db_(db) {}

namespace {

std::string trimSpace(const std::string& s) {
    auto isSpace = [](unsigned char c) { return std::isspace(c) != 0; };
    std::size_t b = 0, e = s.size();
    while (b < e && isSpace(static_cast<unsigned char>(s[b]))) b++;
    while (e > b && isSpace(static_cast<unsigned char>(s[e - 1]))) e--;
    return s.substr(b, e - b);
}

// ASCII lower-case for the duplicate check; Postgres lower() is the real
// rule (unique index), this only avoids sending obvious duplicates.
std::string asciiLower(std::string s) {
    for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

std::string tagsJsonSql(const char* joinTable, const char* itemColumn, const std::string& idExpr) {
    return std::string("(SELECT COALESCE(json_agg(t.name ORDER BY t.name), '[]'::json) FROM ") +
           joinTable + " jt JOIN tags t ON t.id = jt.tag_id WHERE jt." + itemColumn + " = " +
           idExpr + ")";
}

std::string hasTagSql(const char* joinTable, const char* itemColumn, const std::string& idExpr,
                      int paramIndex) {
    return std::string("EXISTS (SELECT 1 FROM ") + joinTable +
           " jt JOIN tags t ON t.id = jt.tag_id WHERE jt." + itemColumn + " = " + idExpr +
           " AND lower(t.name) = lower(btrim($" + std::to_string(paramIndex) + ")))";
}

} // namespace

SvcResult<std::vector<std::string>> TagService::normalize(const JsonValue& tags, bool strict) {
    using R = SvcResult<std::vector<std::string>>;
    std::vector<std::string> out;
    if (!tags.is_array()) {
        if (strict) return R::err(ServiceError::badRequest("tags must be a list of names"));
        return R::ok(std::move(out));
    }
    std::unordered_set<std::string> seen;
    for (const auto& t : tags) {
        if (!t.is_string()) {
            if (strict) return R::err(ServiceError::badRequest("tags must be a list of names"));
            continue;
        }
        std::string name = trimSpace(t.get<std::string>());
        if (name.empty() || name.size() > MAX_NAME) {
            if (strict) {
                return R::err(ServiceError::badRequest("Each tag must be 1-64 characters"));
            }
            continue;
        }
        if (!seen.insert(asciiLower(name)).second) continue;
        if (out.size() >= MAX_PER_ITEM) {
            if (strict) return R::err(ServiceError::badRequest("At most 32 tags"));
            break;
        }
        out.push_back(std::move(name));
    }
    return R::ok(std::move(out));
}

std::optional<int> TagService::ensureTag(int ownerId, const std::string& name) {
    // DO UPDATE (a no-op) so RETURNING yields the existing row's id too.
    auto row = db_.queryOne(
        "INSERT INTO tags (owner_id, name) VALUES ($1, $2) "
        "ON CONFLICT (owner_id, lower(name)) DO UPDATE SET name = tags.name "
        "RETURNING id",
        {std::to_string(ownerId), name});
    if (!row) return std::nullopt;
    return row->getInt("id");
}

SvcResult<void> TagService::setTags(const char* joinTable, const char* itemColumn, int ownerId,
                                    int itemId, const std::vector<std::string>& names) {
    std::vector<int> ids;
    for (const auto& name : names) {
        auto id = ensureTag(ownerId, name);
        if (!id) {
            Logger::error("tags", "Failed to save tag", {{"owner_id", ownerId}});
            return SvcResult<void>::err(ServiceError::internal("Failed to save tags"));
        }
        ids.push_back(*id);
    }
    const std::string item = std::to_string(itemId);
    db_.execute(std::string("DELETE FROM ") + joinTable + " WHERE " + itemColumn + " = $1", {item});
    for (int id : ids) {
        db_.execute(std::string("INSERT INTO ") + joinTable + " (" + itemColumn +
                        ", tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                    {item, std::to_string(id)});
    }
    pruneUnused(ownerId);
    return SvcResult<void>::ok();
}

SvcResult<void> TagService::setNoteTags(int ownerId, int noteId,
                                        const std::vector<std::string>& names) {
    return setTags("note_tags", "note_id", ownerId, noteId, names);
}

SvcResult<void> TagService::setProjectTags(int ownerId, int projectId,
                                           const std::vector<std::string>& names) {
    return setTags("project_tags", "project_id", ownerId, projectId, names);
}

void TagService::pruneUnused(int ownerId) {
    db_.execute(
        "DELETE FROM tags t WHERE t.owner_id = $1 "
        "AND NOT EXISTS (SELECT 1 FROM note_tags nt WHERE nt.tag_id = t.id) "
        "AND NOT EXISTS (SELECT 1 FROM project_tags pt WHERE pt.tag_id = t.id)",
        {std::to_string(ownerId)});
}

JsonValue TagService::projectTags(int projectId) {
    auto row = db_.queryOne("SELECT " + projectTagsJsonSql("$1::integer") + " AS tags_json",
                            {std::to_string(projectId)});
    if (!row || row->isNull("tags_json")) return JsonValue::array();
    try {
        return Json::parse(row->get("tags_json"));
    } catch (const std::exception&) {
        return JsonValue::array();
    }
}

SvcResult<JsonValue> TagService::listTags(int ownerId, const std::string& cursor, int limit) {
    std::string sql =
        "SELECT t.id, t.name, "
        "  (SELECT count(*) FROM note_tags nt WHERE nt.tag_id = t.id) + "
        "  (SELECT count(*) FROM project_tags pt WHERE pt.tag_id = t.id) AS uses "
        "FROM tags t WHERE t.owner_id = $1";
    std::vector<std::string> params = {std::to_string(ownerId)};
    if (!cursor.empty()) {
        if (cursor.size() > 9 || cursor.find_first_not_of("0123456789") != std::string::npos) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
        }
        // Keyset on (lower(name), id) after the cursor's own tag.
        sql += " AND (lower(t.name), t.id) > (SELECT lower(c.name), c.id FROM tags c "
               "WHERE c.id = $2 AND c.owner_id = $1)";
        params.push_back(cursor);
    }
    sql += " ORDER BY lower(t.name), t.id LIMIT $" + std::to_string(params.size() + 1);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);
    const bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) rows.pop_back();

    JsonValue tags = JsonValue::array();
    for (const auto& row : rows) {
        JsonValue t;
        t["id"] = row.getInt("id");
        t["name"] = row.get("name");
        t["count"] = row.getInt("uses");
        tags.push_back(std::move(t));
    }
    JsonValue result;
    result["tags"] = std::move(tags);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) result["next_cursor"] = std::to_string(rows.back().getInt("id"));
    return SvcResult<JsonValue>::ok(std::move(result));
}

std::string TagService::projectTagsJsonSql(const std::string& idExpr) {
    return tagsJsonSql("project_tags", "project_id", idExpr);
}
std::string TagService::noteTagsJsonSql(const std::string& idExpr) {
    return tagsJsonSql("note_tags", "note_id", idExpr);
}
std::string TagService::projectHasTagSql(const std::string& idExpr, int paramIndex) {
    return hasTagSql("project_tags", "project_id", idExpr, paramIndex);
}
std::string TagService::noteHasTagSql(const std::string& idExpr, int paramIndex) {
    return hasTagSql("note_tags", "note_id", idExpr, paramIndex);
}

} // namespace forge
