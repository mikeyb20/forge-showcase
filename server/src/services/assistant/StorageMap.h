#pragma once

#include "../../util/Json.h"
#include "../../util/ServiceError.h"

#include <cstddef>
#include <string>
#include <vector>

namespace forge {

class Database;

// One place on the box, as an admin describes it ("Library packs → /mnt/storage/library").
// The where_is skill points at it; nothing ever reads inside the path.
struct StorageMapEntry {
    std::string name;
    std::string path;
    std::string note;
    bool adminOnly = false;  // members never see it
};

// The admin-maintained storage map (docs/assistant.md "Storage map"): a JSON array in
// runtime_config under kRuntimeKey, edited on /assistant/settings.
class StorageMap {
public:
    static constexpr const char* kRuntimeKey = "assistant_storage_map";
    static constexpr std::size_t kMaxEntries = 50;
    static constexpr std::size_t kMaxName = 60;
    static constexpr std::size_t kMaxPath = 200;
    static constexpr std::size_t kMaxNote = 200;

    // A JSON array of {name, path, note?, admin_only?}. Names are trimmed and must be unique
    // (any case); paths must be absolute, with no ".." segment, no null byte and no control
    // character. badRequest names the first bad entry.
    static SvcResult<std::vector<StorageMapEntry>> parse(const JsonValue& entries);
    static JsonValue toJson(const std::vector<StorageMapEntry>& entries);
    // {"max_entries", "max_name", "max_path", "max_note"} for the settings page.
    static JsonValue limits();

    // The entries `role` may see: every one for admins, the others without admin-only ones.
    static std::vector<StorageMapEntry> visibleTo(const std::vector<StorageMapEntry>& entries,
                                                  const std::string& role);
    // Entries matching `thing` (name first, then the note and path), best first, at most
    // `limit`. Empty when nothing matches.
    static std::vector<StorageMapEntry> match(const std::vector<StorageMapEntry>& entries,
                                              const std::string& thing, std::size_t limit = 5);
};

// Reads and writes the map (event loop only, like every other runtime_config user).
class StorageMapStore {
public:
    explicit StorageMapStore(Database& db) : db_(db) {}

    // The saved map; empty when nothing is saved. A row that no longer validates is logged
    // and read as empty.
    std::vector<StorageMapEntry> load() const;
    // Validates and saves the whole list (replaces it); returns what was saved.
    SvcResult<std::vector<StorageMapEntry>> save(const JsonValue& entries, int userId);

private:
    Database& db_;
};

} // namespace forge
