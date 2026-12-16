#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/Result.h"
#include "../util/ServiceError.h"

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

namespace forge {

// The one tag system (Forge Hub F-03, D-03, migration 022). A tag belongs to
// a user; names are trimmed and compared without case. Notes and projects
// link to tags through note_tags and project_tags. Every tag read goes
// through this class or its SQL helpers; no other code queries the tag tables.
class TagService {
public:
    explicit TagService(Database& db);

    static constexpr std::size_t MAX_NAME = 64;
    static constexpr std::size_t MAX_PER_ITEM = 32;

    // Trim, drop case-insensitive duplicates (first spelling kept). strict:
    // a non-string, empty, over-long or over-count entry is a bad request
    // (notes). Not strict: such entries are skipped, as project tags always were.
    static SvcResult<std::vector<std::string>> normalize(const JsonValue& tags, bool strict);

    // Replace the tags on one note or project. The caller has checked that
    // ownerId owns the item. Tags no longer used by anything are removed.
    SvcResult<void> setNoteTags(int ownerId, int noteId, const std::vector<std::string>& names);
    SvcResult<void> setProjectTags(int ownerId, int projectId, const std::vector<std::string>& names);

    // The project's tag names, sorted as the public pages always showed them.
    JsonValue projectTags(int projectId);

    // GET /api/v1/tags: the user's tags with how many notes and projects use
    // each, sorted by name; cursor = the last tag's id.
    SvcResult<JsonValue> listTags(int ownerId, const std::string& cursor, int limit);

    // SQL that yields a JSON array of tag names for the row whose id is
    // `idExpr` (e.g. "p.id"). Used inside SELECT lists.
    static std::string projectTagsJsonSql(const std::string& idExpr);
    static std::string noteTagsJsonSql(const std::string& idExpr);
    // SQL condition: the item has the tag named by parameter `$n`, any case.
    static std::string projectHasTagSql(const std::string& idExpr, int paramIndex);
    static std::string noteHasTagSql(const std::string& idExpr, int paramIndex);

private:
    // Id of the owner's tag with this name, created if missing.
    std::optional<int> ensureTag(int ownerId, const std::string& name);
    SvcResult<void> setTags(const char* joinTable, const char* itemColumn, int ownerId,
                            int itemId, const std::vector<std::string>& names);
    void pruneUnused(int ownerId);

    Database& db_;
};

} // namespace forge
