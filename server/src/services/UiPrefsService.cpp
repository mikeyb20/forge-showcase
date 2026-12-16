#include "UiPrefsService.h"
#include "../util/Logger.h"

#include <algorithm>
#include <unordered_set>

namespace forge {

namespace {

std::string trim(const std::string& s) {
    auto start = s.find_first_not_of(" \t\r\n");
    if (start == std::string::npos) return "";
    auto end = s.find_last_not_of(" \t\r\n");
    return s.substr(start, end - start + 1);
}

bool validFolderId(const std::string& id) {
    if (id.empty() || id.size() > UiPrefsService::MAX_NAME) return false;
    return std::all_of(id.begin(), id.end(), [](char ch) {
        auto c = static_cast<unsigned char>(ch);
        return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
    });
}

// Characters in a UTF-8 string (continuation bytes don't count), for the name limit.
std::size_t utf8Length(const std::string& s) {
    return static_cast<std::size_t>(std::count_if(s.begin(), s.end(), [](char ch) {
        return (static_cast<unsigned char>(ch) & 0xC0) != 0x80;
    }));
}

SvcResult<JsonValue> normalizeNavMenu(const JsonValue& value) {
    using R = SvcResult<JsonValue>;
    if (!value.is_object() || !value.contains("folders") || !value["folders"].is_array()) {
        return R::err(ServiceError::badRequest("nav_menu must be {\"folders\": [...]}"));
    }
    const auto& folders = value["folders"];
    if (folders.empty()) return R::err(ServiceError::badRequest("nav_menu needs at least one folder"));
    if (folders.size() > UiPrefsService::MAX_FOLDERS) {
        return R::err(ServiceError::badRequest("At most 20 folders"));
    }

    const auto& paths = UiPrefsService::navPaths();
    const std::unordered_set<std::string> known(paths.begin(), paths.end());
    std::unordered_set<std::string> ids;
    std::unordered_set<std::string> placed;
    JsonValue outFolders = JsonValue::array();

    for (const auto& f : folders) {
        if (!f.is_object() || !f.contains("id") || !f["id"].is_string() || !f.contains("name") ||
            !f["name"].is_string() || !f.contains("items") || !f["items"].is_array()) {
            return R::err(ServiceError::badRequest("Each folder needs an id, a name and items"));
        }
        auto id = f["id"].get<std::string>();
        if (!validFolderId(id)) {
            return R::err(ServiceError::badRequest("A folder id is 1-40 of a-z, 0-9 and -"));
        }
        if (!ids.insert(id).second) return R::err(ServiceError::badRequest("Folder ids must be unique"));
        auto name = trim(f["name"].get<std::string>());
        if (name.empty() || utf8Length(name) > UiPrefsService::MAX_NAME) {
            return R::err(ServiceError::badRequest("A folder name is 1-40 characters"));
        }
        JsonValue items = JsonValue::array();
        for (const auto& item : f["items"]) {
            if (!item.is_string()) return R::err(ServiceError::badRequest("Menu items are page paths"));
            auto path = item.get<std::string>();
            // Unknown paths (a page that no longer exists) and repeats are dropped.
            if (known.count(path) && placed.insert(path).second) items.push_back(path);
        }
        JsonValue folder;
        folder["id"] = id;
        folder["name"] = name;
        folder["items"] = std::move(items);
        outFolders.push_back(std::move(folder));
    }
    // Pages the value leaves out go to the end of the last folder, in menu order.
    auto& last = outFolders.back()["items"];
    for (const auto& p : paths) {
        if (!placed.count(p)) last.push_back(p);
    }
    JsonValue out;
    out["folders"] = std::move(outFolders);
    return R::ok(std::move(out));
}

JsonValue shape(const std::string& key, JsonValue value, JsonValue updatedAt) {
    JsonValue out;
    out["key"] = key;
    out["value"] = std::move(value);
    out["updated_at"] = std::move(updatedAt);
    return out;
}

} // namespace

UiPrefsService::UiPrefsService(Database& db) : db_(db) {}

const std::vector<std::string>& UiPrefsService::navPaths() {
    static const std::vector<std::string> paths = {
        "/",        "/notes",    "/calendar",   "/assistant", "/files", "/photos",
        "/music",   "/library",  "/projects",   "/calculator", "/chat",  "/activity",
    };
    return paths;
}

bool UiPrefsService::knownKey(const std::string& key) { return key == "nav_menu"; }

SvcResult<JsonValue> UiPrefsService::normalize(const std::string& key, const JsonValue& value) {
    if (key == "nav_menu") return normalizeNavMenu(value);
    return SvcResult<JsonValue>::err(ServiceError::notFound("Unknown preference"));
}

SvcResult<JsonValue> UiPrefsService::get(int userId, const std::string& key) {
    using R = SvcResult<JsonValue>;
    if (!knownKey(key)) return R::err(ServiceError::notFound("Unknown preference"));
    try {
        auto row = db_.queryOne(
            "SELECT value::text AS value, "
            "to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS updated_at "
            "FROM user_ui_prefs WHERE user_id = $1 AND key = $2",
            {std::to_string(userId), key});
        if (!row) return R::ok(shape(key, nullptr, nullptr));
        return R::ok(shape(key, Json::parse(row->get("value")), row->get("updated_at")));
    } catch (const std::exception& e) {
        Logger::error("ui_prefs", "UI preference read failed",
                      {{"user_id", userId}, {"key", key}, {"error", e.what()}});
        return R::err(ServiceError::internal("Failed to load the preference"));
    }
}

SvcResult<JsonValue> UiPrefsService::put(int userId, const std::string& key, const JsonValue& value) {
    using R = SvcResult<JsonValue>;
    if (!knownKey(key)) return R::err(ServiceError::notFound("Unknown preference"));
    auto tidy = normalize(key, value);
    if (tidy.isErr()) return tidy;
    const auto saved = tidy.value();
    try {
        auto row = db_.queryOne(
            "INSERT INTO user_ui_prefs (user_id, key, value) VALUES ($1, $2, $3::jsonb) "
            "ON CONFLICT (user_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() "
            "RETURNING to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS updated_at",
            {std::to_string(userId), key, saved.dump()});
        return R::ok(shape(key, saved, row ? JsonValue(row->get("updated_at")) : JsonValue(nullptr)));
    } catch (const std::exception& e) {
        Logger::error("ui_prefs", "UI preference save failed",
                      {{"user_id", userId}, {"key", key}, {"error", e.what()}});
        return R::err(ServiceError::internal("Failed to save the preference"));
    }
}

} // namespace forge
