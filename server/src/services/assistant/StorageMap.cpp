#include "StorageMap.h"
#include "SkillHelpers.h"

#include "../../db/Database.h"
#include "../../util/Logger.h"
#include "../../util/StringUtil.h"

#include <algorithm>
#include <set>

namespace forge {

namespace {

// Characters, not bytes: an accented name is not "longer" than it looks.
std::size_t utf8Length(const std::string& s) {
    std::size_t n = 0;
    for (const char ch : s) n += (static_cast<unsigned char>(ch) & 0xC0) != 0x80 ? 1 : 0;
    return n;
}

bool hasControl(const std::string& s) {
    return std::any_of(s.begin(), s.end(), [](char ch) {
        const auto c = static_cast<unsigned char>(ch);
        return c < 0x20 || c == 0x7F;
    });
}

// Absolute, no ".." segment (the Rules: reject paths containing ".."), no null byte.
bool goodPath(const std::string& p) {
    if (p.empty() || p[0] != '/') return false;
    if (p.find('\0') != std::string::npos || hasControl(p)) return false;
    return p.find("..") == std::string::npos;
}

std::string entryLabel(std::size_t i) { return "entries[" + std::to_string(i) + "]"; }

// Lower-case words of 2+ letters/digits; a plural "s" dropped from longer words.
std::vector<std::string> words(const std::string& text) {
    static const std::set<std::string> skip = {"the", "my", "our", "is", "are", "where", "a",
                                               "an", "of", "do", "we", "keep", "kept", "stored",
                                               "live", "lives", "go", "goes", "what", "on", "in",
                                               "find", "i", "can", "thing", "stuff", "file", "folder",
                                               "dir", "directory", "path", "server", "box"};
    std::vector<std::string> out;
    std::string cur;
    auto flush = [&] {
        if (cur.size() > 3 && cur.back() == 's') cur.pop_back();
        if (cur.size() >= 2 && !skip.count(cur)) out.push_back(cur);
        cur.clear();
    };
    for (char ch : skills::lowerCase(text)) {
        const auto c = static_cast<unsigned char>(ch);
        if (std::isalnum(c) || c >= 0x80) cur += ch;
        else flush();
    }
    flush();
    return out;
}

} // namespace

SvcResult<std::vector<StorageMapEntry>> StorageMap::parse(const JsonValue& entries) {
    using R = SvcResult<std::vector<StorageMapEntry>>;
    if (!entries.is_array()) return R::err(ServiceError::badRequest("entries must be an array"));
    if (entries.size() > kMaxEntries) {
        return R::err(ServiceError::badRequest("At most " + std::to_string(kMaxEntries) +
                                               " entries"));
    }
    std::vector<StorageMapEntry> out;
    std::set<std::string> names;
    for (std::size_t i = 0; i < entries.size(); ++i) {
        const auto& e = entries[i];
        const std::string at = entryLabel(i);
        if (!e.is_object()) return R::err(ServiceError::badRequest(at + " must be an object"));
        for (auto it = e.begin(); it != e.end(); ++it) {
            const auto& k = it.key();
            if (k != "name" && k != "path" && k != "note" && k != "admin_only") {
                return R::err(ServiceError::badRequest(at + "." + k + " is not allowed"));
            }
        }
        StorageMapEntry entry;
        if (!e.contains("name") || !e["name"].is_string()) {
            return R::err(ServiceError::badRequest(at + ".name is required"));
        }
        entry.name = StringUtil::trim(e["name"].get<std::string>());
        if (entry.name.empty()) return R::err(ServiceError::badRequest(at + ".name is empty"));
        if (utf8Length(entry.name) > kMaxName || hasControl(entry.name)) {
            return R::err(ServiceError::badRequest(at + ".name must be at most " +
                                                   std::to_string(kMaxName) + " characters"));
        }
        if (!names.insert(skills::lowerCase(entry.name)).second) {
            return R::err(ServiceError::badRequest(at + ".name is used twice"));
        }
        if (!e.contains("path") || !e["path"].is_string()) {
            return R::err(ServiceError::badRequest(at + ".path is required"));
        }
        entry.path = StringUtil::trim(e["path"].get<std::string>());
        if (utf8Length(entry.path) > kMaxPath) {
            return R::err(ServiceError::badRequest(at + ".path must be at most " +
                                                   std::to_string(kMaxPath) + " characters"));
        }
        if (!goodPath(entry.path)) {
            return R::err(ServiceError::badRequest(
                at + ".path must be an absolute path (starting with /) without \"..\""));
        }
        if (e.contains("note") && !e["note"].is_null()) {
            if (!e["note"].is_string()) return R::err(ServiceError::badRequest(at + ".note must be text"));
            entry.note = StringUtil::trim(e["note"].get<std::string>());
            if (utf8Length(entry.note) > kMaxNote || entry.note.find('\0') != std::string::npos) {
                return R::err(ServiceError::badRequest(at + ".note must be at most " +
                                                       std::to_string(kMaxNote) + " characters"));
            }
        }
        if (e.contains("admin_only")) {
            if (!e["admin_only"].is_boolean()) {
                return R::err(ServiceError::badRequest(at + ".admin_only must be true or false"));
            }
            entry.adminOnly = e["admin_only"].get<bool>();
        }
        out.push_back(std::move(entry));
    }
    return R::ok(std::move(out));
}

JsonValue StorageMap::toJson(const std::vector<StorageMapEntry>& entries) {
    JsonValue out = JsonValue::array();
    for (const auto& e : entries) {
        out.push_back({{"name", e.name}, {"path", e.path}, {"note", e.note},
                       {"admin_only", e.adminOnly}});
    }
    return out;
}

JsonValue StorageMap::limits() {
    return {{"max_entries", kMaxEntries}, {"max_name", kMaxName}, {"max_path", kMaxPath},
            {"max_note", kMaxNote}};
}

std::vector<StorageMapEntry> StorageMap::visibleTo(const std::vector<StorageMapEntry>& entries,
                                                   const std::string& role) {
    if (role == "admin") return entries;
    std::vector<StorageMapEntry> out;
    for (const auto& e : entries) {
        if (!e.adminOnly) out.push_back(e);
    }
    return out;
}

std::vector<StorageMapEntry> StorageMap::match(const std::vector<StorageMapEntry>& entries,
                                               const std::string& thing, std::size_t limit) {
    const std::string want = skills::lowerCase(StringUtil::trim(thing));
    const auto wanted = words(thing);
    struct Scored { int score; std::size_t index; };
    std::vector<Scored> scored;
    for (std::size_t i = 0; i < entries.size(); ++i) {
        const auto& e = entries[i];
        const std::string name = skills::lowerCase(e.name);
        int score = 0;
        if (!want.empty() && name == want) score += 100;
        else if (!want.empty() && (name.find(want) != std::string::npos ||
                                   want.find(name) != std::string::npos)) score += 50;
        const std::string note = skills::lowerCase(e.note);
        const std::string path = skills::lowerCase(e.path);
        for (const auto& w : wanted) {
            if (name.find(w) != std::string::npos) score += 10;
            else if (note.find(w) != std::string::npos) score += 3;
            else if (path.find(w) != std::string::npos) score += 2;
        }
        if (score > 0) scored.push_back({score, i});
    }
    std::stable_sort(scored.begin(), scored.end(),
                     [](const Scored& a, const Scored& b) { return a.score > b.score; });
    std::vector<StorageMapEntry> out;
    for (const auto& s : scored) {
        if (out.size() >= limit) break;
        out.push_back(entries[s.index]);
    }
    return out;
}

std::vector<StorageMapEntry> StorageMapStore::load() const {
    try {
        auto row = db_.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                                {StorageMap::kRuntimeKey});
        if (!row) return {};
        auto parsed = StorageMap::parse(Json::parse(row->get("value")));
        if (parsed.isErr()) {
            Logger::warn("assistant", "Saved storage map is invalid; ignoring it",
                         {{"error", parsed.error().message}});
            return {};
        }
        return parsed.takeValue();
    } catch (const std::exception& e) {
        Logger::warn("assistant", "Saved storage map unreadable; ignoring it",
                     {{"error", std::string(e.what())}});
        return {};
    }
}

SvcResult<std::vector<StorageMapEntry>> StorageMapStore::save(const JsonValue& entries, int userId) {
    using R = SvcResult<std::vector<StorageMapEntry>>;
    auto parsed = StorageMap::parse(entries);
    if (parsed.isErr()) return parsed;
    try {
        db_.execute(
            "INSERT INTO runtime_config (key, value, updated_at, updated_by) "
            "VALUES ($1, $2, NOW(), (SELECT id FROM users WHERE id = $3::int)) "
            "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), "
            "  updated_by = (SELECT id FROM users WHERE id = $3::int)",
            {StorageMap::kRuntimeKey, Json::serialize(StorageMap::toJson(parsed.value())),
             std::to_string(userId)});
    } catch (const std::exception& e) {
        Logger::error("assistant", "Storage map not saved", {{"error", std::string(e.what())}});
        return R::err(ServiceError::internal("Could not save the storage map"));
    }
    Logger::info("assistant", "Storage map changed",
                 {{"user_id", userId}, {"entries", parsed.value().size()}});
    return parsed;
}

} // namespace forge
