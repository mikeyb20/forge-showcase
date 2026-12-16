#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <cstddef>
#include <string>
#include <vector>

namespace forge {

// Saved placeholder-cover shades (fix list 54, migration 033). An item without a real image
// shows the hat art + initials on one of SHADE_COUNT brand shades (the colours live in the
// SDK's design/covers.ts; the server only stores the index). The first time an item is asked
// for, it takes the least-used shade among the owner's items of that type (ties: the lowest
// index), so twelve new items get twelve different shades and neighbours rarely match. The
// shade is then saved and only changes when the user repicks it.
class CoverShadeService {
public:
    explicit CoverShadeService(Database& db);

    static constexpr int SHADE_COUNT = 12;
    static constexpr std::size_t MAX_KEYS = 200;
    static constexpr std::size_t MAX_KEY_LENGTH = 64;

    static bool validType(const std::string& type);
    // 1-64 chars of [A-Za-z0-9_.:-]: path-safe, so a key can sit in the PUT URL.
    static bool validKey(const std::string& key);

    // Shades for `keys` (deduped, 1..MAX_KEYS), assigning and saving any not seen before, in
    // the order given, in one transaction. {"type": ..., "shades": {key: shade}}.
    SvcResult<JsonValue> getOrAssign(int ownerId, const std::string& type,
                                     const std::vector<std::string>& keys);

    // The user's repick. {"type": ..., "key": ..., "shade": n}.
    SvcResult<JsonValue> set(int ownerId, const std::string& type, const std::string& key,
                             int shade);

private:
    Database& db_;
};

} // namespace forge
