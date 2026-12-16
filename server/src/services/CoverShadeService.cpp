#include "CoverShadeService.h"
#include "../util/Logger.h"

#include <array>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

namespace forge {

CoverShadeService::CoverShadeService(Database& db) : db_(db) {}

bool CoverShadeService::validType(const std::string& type) {
    return type == "project" || type == "album" || type == "playlist" || type == "folder";
}

bool CoverShadeService::validKey(const std::string& key) {
    if (key.empty() || key.size() > MAX_KEY_LENGTH) return false;
    for (char ch : key) {
        auto c = static_cast<unsigned char>(ch);
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                  c == '_' || c == '.' || c == ':' || c == '-';
        if (!ok) return false;
    }
    return true;
}

SvcResult<JsonValue> CoverShadeService::getOrAssign(int ownerId, const std::string& type,
                                                    const std::vector<std::string>& keys) {
    using R = SvcResult<JsonValue>;
    if (!validType(type)) {
        return R::err(ServiceError::badRequest("type must be project, album, playlist or folder"));
    }
    std::vector<std::string> wanted;
    std::unordered_set<std::string> seen;
    for (const auto& k : keys) {
        if (!validKey(k)) {
            return R::err(ServiceError::badRequest(
                "Each key must be 1-64 characters of letters, digits, _ . : or -"));
        }
        if (seen.insert(k).second) wanted.push_back(k);
    }
    if (wanted.empty()) return R::err(ServiceError::badRequest("keys is required"));
    if (wanted.size() > MAX_KEYS) return R::err(ServiceError::badRequest("At most 200 keys"));

    const std::string owner = std::to_string(ownerId);
    JsonValue keysJson = JsonValue::array();
    for (const auto& k : wanted) keysJson.push_back(k);

    try {
        auto txResult = db_.beginTransaction();
        if (!txResult) return R::err(ServiceError::internal("Failed to begin transaction"));
        auto tx = txResult.takeValue();

        // One assigner per owner + type at a time, so two pages loading together can't both
        // count the same shade as least used. Readers of already-saved keys wait only for
        // the few milliseconds an assignment takes.
        tx.query("SELECT pg_advisory_xact_lock(hashtext('cover_shades:' || $2), $1::int)",
                 {owner, type});

        std::unordered_map<std::string, int> shades;
        for (const auto& row : tx.query(
                 "SELECT item_key, shade FROM cover_shades "
                 "WHERE owner_id = $1 AND item_type = $2 "
                 "AND item_key IN (SELECT json_array_elements_text($3::json))",
                 {owner, type, keysJson.dump()})) {
            shades[row.get("item_key")] = row.getInt("shade");
        }

        JsonValue fresh = JsonValue::array();
        if (shades.size() < wanted.size()) {
            std::array<long long, SHADE_COUNT> used{};
            for (const auto& row : tx.query(
                     "SELECT shade, count(*)::int AS n FROM cover_shades "
                     "WHERE owner_id = $1 AND item_type = $2 GROUP BY shade",
                     {owner, type})) {
                int s = row.getInt("shade");
                if (s >= 0 && s < SHADE_COUNT) used[static_cast<std::size_t>(s)] = row.getInt("n");
            }
            for (const auto& k : wanted) {
                if (shades.count(k)) continue;
                int best = 0;
                for (int s = 1; s < SHADE_COUNT; ++s) {
                    if (used[static_cast<std::size_t>(s)] < used[static_cast<std::size_t>(best)]) best = s;
                }
                used[static_cast<std::size_t>(best)]++;
                shades[k] = best;
                JsonValue item;
                item["k"] = k;
                item["s"] = best;
                fresh.push_back(std::move(item));
            }
            tx.execute(
                "INSERT INTO cover_shades (owner_id, item_type, item_key, shade) "
                "SELECT $1, $2, x.k, x.s FROM json_to_recordset($3::json) AS x(k text, s smallint) "
                "ON CONFLICT (owner_id, item_type, item_key) DO NOTHING",
                {owner, type, fresh.dump()});
        }

        if (!tx.commit()) return R::err(ServiceError::internal("Failed to save cover shades"));

        JsonValue out;
        out["type"] = type;
        JsonValue map = JsonValue::object();
        for (const auto& k : wanted) map[k] = shades[k];
        out["shades"] = std::move(map);
        return R::ok(std::move(out));
    } catch (const std::exception& e) {
        Logger::error("covers", "Cover shade lookup failed",
                      {{"owner_id", ownerId}, {"error", e.what()}});
        return R::err(ServiceError::internal("Failed to load cover shades"));
    }
}

SvcResult<JsonValue> CoverShadeService::set(int ownerId, const std::string& type,
                                            const std::string& key, int shade) {
    using R = SvcResult<JsonValue>;
    if (!validType(type)) {
        return R::err(ServiceError::badRequest("type must be project, album, playlist or folder"));
    }
    if (!validKey(key)) {
        return R::err(ServiceError::badRequest(
            "key must be 1-64 characters of letters, digits, _ . : or -"));
    }
    if (shade < 0 || shade >= SHADE_COUNT) {
        return R::err(ServiceError::badRequest("shade must be a whole number from 0 to 11"));
    }
    try {
        db_.execute(
            "INSERT INTO cover_shades (owner_id, item_type, item_key, shade) "
            "VALUES ($1, $2, $3, $4) "
            "ON CONFLICT (owner_id, item_type, item_key) DO UPDATE SET shade = EXCLUDED.shade",
            {std::to_string(ownerId), type, key, std::to_string(shade)});
    } catch (const std::exception& e) {
        Logger::error("covers", "Cover shade save failed",
                      {{"owner_id", ownerId}, {"error", e.what()}});
        return R::err(ServiceError::internal("Failed to save the cover shade"));
    }
    JsonValue out;
    out["type"] = type;
    out["key"] = key;
    out["shade"] = shade;
    return R::ok(std::move(out));
}

} // namespace forge
