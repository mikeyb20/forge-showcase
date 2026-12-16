#include "NoteService.h"
#include "../db/SqlTime.h"

#include <cctype>
#include <optional>
#include <string>

namespace forge {

NoteService::NoteService(Database& db) : db_(db), tags_(db) {}

namespace {

// Every read returns the same columns, so noteToJson sees the same row shape.
const std::string kNoteColumns =
    "id, owner_id, title, body_md, kind, state, url, source, project_id, created_at, updated_at, " +
    TagService::noteTagsJsonSql("notes.id") + " AS tags_json";

struct UpdatableField {
    const char* key;     // JSON key
    const char* column;  // SQL column
    std::size_t maxLen;
    bool allowEmpty;
};

// Validate a provided string field's length; returns an error if out of range, else nullopt.
std::optional<ServiceError> validateUpdatableField(const std::string& value,
                                                   const UpdatableField& field) {
    if ((!field.allowEmpty && value.empty()) || value.size() > field.maxLen) {
        return ServiceError::badRequest(std::string(field.key) + " is invalid");
    }
    return std::nullopt;
}

bool isValidState(const std::string& state) {
    return state == "inbox" || state == "filed" || state == "archived";
}

// http(s) with something after the scheme, no spaces or control characters.
bool isHttpUrl(const std::string& url) {
    std::string lower;
    lower.reserve(url.size());
    for (char c : url) {
        if (static_cast<unsigned char>(c) <= 0x20 || c == 0x7f) return false;
        lower.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(c))));
    }
    for (const char* scheme : {"http://", "https://"}) {
        const std::size_t n = std::char_traits<char>::length(scheme);
        if (lower.size() > n && lower.compare(0, n, scheme) == 0 && lower[n] != '/') return true;
    }
    return false;
}

// The hub fields a create or update may set. A field present in the body is
// "given"; url and project_id may be given as null to clear them.
struct HubFields {
    std::optional<std::string> kind;
    std::optional<std::string> state;
    bool urlGiven = false;
    std::optional<std::string> url;
    bool projectGiven = false;
    std::optional<int> projectId;
};

std::optional<ServiceError> readHubFields(const JsonValue& body, HubFields& out) {
    if (body.contains("kind")) {
        if (!body["kind"].is_string() || !NoteService::isValidKind(body["kind"].get<std::string>())) {
            return ServiceError::badRequest(
                "kind must be one of note, idea, bookmark, howto, config, report");
        }
        out.kind = body["kind"].get<std::string>();
    }
    if (body.contains("state")) {
        if (!body["state"].is_string() || !isValidState(body["state"].get<std::string>())) {
            return ServiceError::badRequest("state must be one of inbox, filed, archived");
        }
        out.state = body["state"].get<std::string>();
    }
    if (body.contains("url")) {
        out.urlGiven = true;
        if (body["url"].is_null()) {
            out.url.reset();
        } else if (!body["url"].is_string()) {
            return ServiceError::badRequest("url must be a string or null");
        } else {
            std::string url = body["url"].get<std::string>();
            if (url.empty()) {
                out.url.reset();
            } else if (url.size() > NoteService::MAX_URL || !isHttpUrl(url)) {
                return ServiceError::badRequest(
                    "url must be an http or https link of at most 2048 characters");
            } else {
                out.url = url;
            }
        }
    }
    if (body.contains("project_id")) {
        out.projectGiven = true;
        if (body["project_id"].is_null()) {
            out.projectId.reset();
        } else if (!body["project_id"].is_number_integer()) {
            return ServiceError::badRequest("project_id must be a number or null");
        } else {
            out.projectId = body["project_id"].get<int>();
        }
    }
    return std::nullopt;
}

} // namespace

// ─── Helpers ─────────────────────────────────────────────────

// Bookmarks need a link (AC-03); a project must be the caller's own (F-04).
std::optional<ServiceError> NoteService::checkHubRules(int userId, const std::string& kind,
                                                       const std::optional<std::string>& url,
                                                       const std::optional<int>& projectId) {
    if (kind == "bookmark" && !url) {
        return ServiceError::badRequest("A bookmark needs an http or https link");
    }
    if (projectId) {
        auto row = db_.queryOne("SELECT 1 FROM projects WHERE id = $1 AND owner_id = $2",
                                {std::to_string(*projectId), std::to_string(userId)});
        if (!row) return ServiceError::badRequest("Project not found");
    }
    return std::nullopt;
}

SvcResult<void> NoteService::verifyOwnership(int userId, int noteId) {
    auto row = db_.queryOne("SELECT owner_id FROM notes WHERE id = $1", {std::to_string(noteId)});
    if (!row) {
        return SvcResult<void>::err(ServiceError::notFound("Note not found"));
    }
    // Another user's note answers exactly like a missing one (AC-09).
    if (row->getInt("owner_id") != userId) {
        return SvcResult<void>::err(ServiceError::notFound("Note not found"));
    }
    return SvcResult<void>::ok();
}

JsonValue NoteService::noteToJson(const Row& row) {
    JsonValue j;
    j["id"] = row.getInt("id");
    j["owner_id"] = row.getInt("owner_id");
    j["title"] = row.get("title");
    j["body_md"] = row.get("body_md");
    j["kind"] = row.get("kind");
    j["state"] = row.get("state");
    j["url"] = row.isNull("url") ? JsonValue(nullptr) : JsonValue(row.get("url"));
    j["source"] = row.isNull("source") ? JsonValue(nullptr) : JsonValue(row.get("source"));
    j["project_id"] = row.isNull("project_id") ? JsonValue(nullptr) : JsonValue(row.getInt("project_id"));
    j["tags"] = JsonValue::array();
    if (row.columns.count("tags_json") != 0 && !row.isNull("tags_json")) {
        try {
            j["tags"] = Json::parse(row.get("tags_json"));
        } catch (const std::exception&) {
        }
    }
    j["created_at"] = pgToIso(row.get("created_at"));
    j["updated_at"] = pgToIso(row.get("updated_at"));
    return j;
}

// ─── CRUD ────────────────────────────────────────────────────

SvcResult<JsonValue> NoteService::createNote(int userId, const JsonValue& body,
                                             const std::string& serverSource) {
    if (!body.contains("title") || !body["title"].is_string()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Missing 'title' field"));
    }
    std::string title = body["title"].get<std::string>();
    if (title.empty() || title.size() > MAX_TITLE) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Title must be 1-255 characters"));
    }

    std::string bodyMd;
    if (body.contains("body_md") && body["body_md"].is_string()) {
        bodyMd = body["body_md"].get<std::string>();
    }
    if (bodyMd.size() > MAX_BODY) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Body too large"));
    }

    HubFields hub;
    if (auto bad = readHubFields(body, hub)) return SvcResult<JsonValue>::err(*bad);
    // No kind = note (AC-02); no state = filed, as before the hub. Capture
    // paths pass state inbox themselves.
    const std::string kind = hub.kind.value_or("note");
    const std::string state = hub.state.value_or("filed");
    if (auto bad = checkHubRules(userId, kind, hub.url, hub.projectId)) {
        return SvcResult<JsonValue>::err(*bad);
    }
    std::optional<std::vector<std::string>> tagNames;
    if (body.contains("tags")) {
        auto names = TagService::normalize(body["tags"], /*strict=*/true);
        if (names.isErr()) return SvcResult<JsonValue>::err(names.error());
        tagNames = names.value();
    }
    // Where a signed-in capture came from (D-58): the phone share sheet or the
    // web. Other sources (automation, tokens) are set by the server only.
    std::string source = serverSource;
    if (source.empty() && body.contains("source") && !body["source"].is_null()) {
        if (!body["source"].is_string() ||
            (body["source"] != "share" && body["source"] != "web")) {
            return SvcResult<JsonValue>::err(
                ServiceError::badRequest("source must be 'share' or 'web'"));
        }
        source = body["source"].get<std::string>();
    }

    auto row = db_.queryOne(
        "INSERT INTO notes (owner_id, title, body_md, kind, state, url, project_id, source) "
        "VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), NULLIF($7, '')::integer, NULLIF($8, '')) "
        "RETURNING " + kNoteColumns,
        {std::to_string(userId), title, bodyMd, kind, state, hub.url.value_or(""),
         hub.projectId ? std::to_string(*hub.projectId) : std::string(), source});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to create note"));
    }
    if (tagNames && !tagNames->empty()) {
        const int id = row->getInt("id");
        auto saved = tags_.setNoteTags(userId, id, *tagNames);
        if (saved.isErr()) return SvcResult<JsonValue>::err(saved.error());
        return getNote(userId, id);
    }
    return SvcResult<JsonValue>::ok(noteToJson(*row));
}

SvcResult<JsonValue> NoteService::getNote(int userId, int noteId) {
    auto row = db_.queryOne(
        "SELECT " + kNoteColumns + " FROM notes WHERE id = $1",
        {std::to_string(noteId)});

    if (!row) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Note not found"));
    }
    if (row->getInt("owner_id") != userId) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Note not found"));
    }
    return SvcResult<JsonValue>::ok(noteToJson(*row));
}

std::optional<ServiceError> NoteService::appendFilterSql(const NoteListFilter& filter,
                                                        const std::string& table,
                                                        std::string& sql,
                                                        std::vector<std::string>& params,
                                                        int& paramIdx) {
    const std::string col = table + ".";
    if (!filter.kind.empty()) {
        if (!isValidKind(filter.kind)) return ServiceError::badRequest("Unknown kind");
        sql += " AND " + col + "kind = $" + std::to_string(paramIdx++);
        params.push_back(filter.kind);
    }
    if (!filter.state.empty()) {
        if (!isValidState(filter.state)) return ServiceError::badRequest("Unknown state");
        sql += " AND " + col + "state = $" + std::to_string(paramIdx++);
        params.push_back(filter.state);
    } else if (!filter.includeArchived) {
        // Archived notes are hidden unless asked for (AC-08).
        sql += " AND " + col + "state <> 'archived'";
    }
    if (filter.projectId) {
        sql += " AND " + col + "project_id = $" + std::to_string(paramIdx++);
        params.push_back(std::to_string(*filter.projectId));
    }
    if (filter.tags.size() > TagService::MAX_PER_ITEM) {
        return ServiceError::badRequest("Too many tags");
    }
    for (const auto& tag : filter.tags) {
        sql += " AND " + TagService::noteHasTagSql(col + "id", paramIdx++);
        params.push_back(tag);
    }
    return std::nullopt;
}

bool NoteService::isValidKind(const std::string& kind) {
    static const char* const kKinds[] = {"note", "idea", "bookmark", "howto", "config", "report"};
    for (const char* k : kKinds) {
        if (kind == k) return true;
    }
    return false;
}

SvcResult<JsonValue> NoteService::listNotes(int userId, const std::string& cursor, int limit,
                                            const NoteListFilter& filter) {
    std::string sql =
        "SELECT " + kNoteColumns + " FROM notes WHERE owner_id = $1";
    std::vector<std::string> params = {std::to_string(userId)};
    int paramIdx = 2;

    if (auto bad = appendFilterSql(filter, "notes", sql, params, paramIdx)) {
        return SvcResult<JsonValue>::err(*bad);
    }

    // Cursor-based pagination: cursor format is "created_at,id".
    if (!cursor.empty()) {
        auto commaPos = cursor.find(',');
        if (commaPos == std::string::npos) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
        }
        std::string cursorTs = cursor.substr(0, commaPos);
        std::string cursorId = cursor.substr(commaPos + 1);
        sql += " AND (created_at < $" + std::to_string(paramIdx)
             + " OR (created_at = $" + std::to_string(paramIdx)
             + " AND id < $" + std::to_string(paramIdx + 1) + "))";
        params.push_back(cursorTs);
        params.push_back(cursorId);
        paramIdx += 2;
    }

    sql += " ORDER BY created_at DESC, id DESC LIMIT $" + std::to_string(paramIdx);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);

    bool hasMore = static_cast<int>(rows.size()) > limit;
    if (hasMore) {
        rows.pop_back();
    }

    JsonValue notes = JsonValue::array();
    for (const auto& row : rows) {
        notes.push_back(noteToJson(row));
    }

    JsonValue result;
    result["notes"] = std::move(notes);
    result["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        const auto& last = rows.back();
        // Replace spaces with 'T' for a URL-safe cursor (raw created_at, NOT pgToIso — ms
        // truncation would move the keyset boundary).
        std::string ts = last.get("created_at");
        for (auto& c : ts) {
            if (c == ' ') c = 'T';
        }
        result["next_cursor"] = ts + "," + std::to_string(last.getInt("id"));
    }

    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> NoteService::inboxCount(int userId) {
    auto row = db_.queryOne(
        "SELECT COUNT(*)::integer AS n FROM notes WHERE owner_id = $1 AND state = 'inbox'",
        {std::to_string(userId)});
    JsonValue j;
    j["count"] = row ? row->getInt("n") : 0;
    return SvcResult<JsonValue>::ok(std::move(j));
}

SvcResult<JsonValue> NoteService::updateNote(int userId, int noteId, const JsonValue& body) {
    auto current = db_.queryOne("SELECT owner_id, kind, url, project_id FROM notes WHERE id = $1",
                                {std::to_string(noteId)});
    if (!current || current->getInt("owner_id") != userId) {
        return SvcResult<JsonValue>::err(ServiceError::notFound("Note not found"));
    }

    static const UpdatableField kFields[] = {
        {"title", "title", MAX_TITLE, false},
        {"body_md", "body_md", MAX_BODY, true},
    };

    std::string sql = "UPDATE notes SET updated_at = NOW()";
    std::vector<std::string> params;
    int paramIdx = 1;

    for (const auto& field : kFields) {
        if (!body.contains(field.key) || !body[field.key].is_string()) {
            continue;
        }
        std::string value = body[field.key].get<std::string>();
        auto invalid = validateUpdatableField(value, field);
        if (invalid) {
            return SvcResult<JsonValue>::err(*invalid);
        }
        sql += ", " + std::string(field.column) + " = $" + std::to_string(paramIdx);
        params.push_back(value);
        paramIdx++;
    }

    HubFields hub;
    if (auto bad = readHubFields(body, hub)) return SvcResult<JsonValue>::err(*bad);
    // Check the note as it will be after the change.
    const std::string kind = hub.kind.value_or(current->get("kind"));
    std::optional<std::string> url = hub.urlGiven ? hub.url
                                     : current->isNull("url") ? std::nullopt
                                                              : std::optional(current->get("url"));
    // Only a project that is being set is checked; an existing link stays valid.
    if (auto bad = checkHubRules(userId, kind, url, hub.projectGiven ? hub.projectId : std::nullopt)) {
        return SvcResult<JsonValue>::err(*bad);
    }
    auto addParam = [&](const char* column, const std::string& value, const char* cast = "") {
        sql += std::string(", ") + column + " = $" + std::to_string(paramIdx) + cast;
        params.push_back(value);
        paramIdx++;
    };
    if (hub.kind) addParam("kind", *hub.kind);
    if (hub.state) addParam("state", *hub.state);
    bool cleared = false;
    if (hub.urlGiven) {
        if (hub.url) addParam("url", *hub.url);
        else { sql += ", url = NULL"; cleared = true; }
    }
    if (hub.projectGiven) {
        if (hub.projectId) addParam("project_id", std::to_string(*hub.projectId), "::integer");
        else { sql += ", project_id = NULL"; cleared = true; }
    }

    std::optional<std::vector<std::string>> tagNames;
    if (body.contains("tags")) {
        auto names = TagService::normalize(body["tags"], /*strict=*/true);
        if (names.isErr()) return SvcResult<JsonValue>::err(names.error());
        tagNames = names.value();
    }

    // E14: the updated_at the client loaded. Absent = last save wins (old phone APK).
    std::optional<std::string> base;
    if (body.contains("base_updated_at")) {
        const auto& b = body["base_updated_at"];
        if (!b.is_string() || !isPgTimestamp(b.get<std::string>())) {
            return SvcResult<JsonValue>::err(
                ServiceError::badRequest("base_updated_at must be a timestamp"));
        }
        base = b.get<std::string>();
    }

    if (params.empty() && !cleared && !tagNames) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("No updatable fields"));
    }

    sql += " WHERE id = $" + std::to_string(paramIdx);
    // Changing only tags still bumps updated_at and returns the note.
    params.push_back(std::to_string(noteId));
    paramIdx++;
    if (base) {
        // Responses carry updated_at at millisecond precision (pgToIso); the column
        // keeps microseconds, so compare at the precision the client saw.
        sql += " AND date_trunc('milliseconds', updated_at) = $" + std::to_string(paramIdx) +
               "::timestamptz";
        params.push_back(*base);
        paramIdx++;
    }
    sql += " RETURNING " + kNoteColumns;

    // The guarded UPDATE runs before the tags are touched, so a conflict writes nothing.
    auto row = db_.queryOne(sql, params);
    if (!row) {
        if (base) {
            return SvcResult<JsonValue>::err(
                ServiceError::conflict("Changed on another device"));
        }
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to update note"));
    }
    if (!tagNames) return SvcResult<JsonValue>::ok(noteToJson(*row));

    auto saved = tags_.setNoteTags(userId, noteId, *tagNames);
    if (saved.isErr()) return SvcResult<JsonValue>::err(saved.error());
    // Re-read so the response carries the new tags (same updated_at as the UPDATE).
    return getNote(userId, noteId);
}

SvcResult<ExternalUpsertOutcome> NoteService::upsertExternal(const ExternalNote& n) {
    if (n.externalKey.empty() || n.externalKey.size() > 255 || n.externalRev.empty() ||
        n.externalRev.size() > 64 || n.title.empty() || n.title.size() > MAX_TITLE ||
        n.bodyMd.size() > MAX_BODY) {
        return SvcResult<ExternalUpsertOutcome>::err(
            ServiceError::badRequest("Invalid external note"));
    }
    // xmax = 0 only on a freshly inserted row. The WHERE on the update makes an
    // unchanged rev return no row at all, so nothing is written.
    auto row = db_.queryOne(
        "INSERT INTO notes (owner_id, title, body_md, kind, state, source, external_key, "
        "                   external_rev, created_at, updated_at) "
        "VALUES ($1, $2, $3, $4, 'filed', $5, $6, $7, "
        "        ($8::date)::timestamp AT TIME ZONE $9, NOW()) "
        "ON CONFLICT (owner_id, external_key) WHERE external_key IS NOT NULL "
        "DO UPDATE SET title = EXCLUDED.title, body_md = EXCLUDED.body_md, "
        "              external_rev = EXCLUDED.external_rev, updated_at = NOW() "
        "  WHERE notes.external_rev IS DISTINCT FROM EXCLUDED.external_rev "
        "RETURNING (xmax = 0) AS inserted",
        {std::to_string(n.ownerId), n.title, n.bodyMd, n.kind, n.source, n.externalKey,
         n.externalRev, n.createdDate, n.createdTz});
    if (!row) return SvcResult<ExternalUpsertOutcome>::ok(ExternalUpsertOutcome::Unchanged);
    return SvcResult<ExternalUpsertOutcome>::ok(row->getBool("inserted")
                                                    ? ExternalUpsertOutcome::Created
                                                    : ExternalUpsertOutcome::Updated);
}

SvcResult<void> NoteService::deleteNote(int userId, int noteId) {
    auto ownership = verifyOwnership(userId, noteId);
    if (ownership.isErr()) {
        return ownership;
    }
    db_.execute("DELETE FROM notes WHERE id = $1", {std::to_string(noteId)});
    return SvcResult<void>::ok();
}

} // namespace forge
