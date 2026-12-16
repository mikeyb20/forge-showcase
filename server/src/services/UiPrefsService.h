#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <cstddef>
#include <string>
#include <vector>

namespace forge {

// Per-user UI preferences (fix list 59, migration 034): one JSON value per user and key, so a
// layout choice follows the user to every browser. Only known keys are accepted, and each
// value is checked and tidied before it is saved.
//
// 'nav_menu' is the left menu: {"folders": [{"id", "name", "items": [path, ...]}]}.
//   - id: 1-40 of [a-z0-9-], unique; name: 1-40 characters after trimming; at most 20 folders.
//   - items: menu page paths. Unknown paths and repeats are dropped, and any menu page the
//     value leaves out is added to the last folder, so every page appears exactly once and a
//     page added to Forge later still shows. A folder may be empty.
class UiPrefsService {
public:
    explicit UiPrefsService(Database& db);

    static constexpr std::size_t MAX_FOLDERS = 20;
    static constexpr std::size_t MAX_NAME = 40;

    // The menu's pages, in the default order (keep in step with the SDK's NAV_ITEMS).
    static const std::vector<std::string>& navPaths();
    static bool knownKey(const std::string& key);

    // Checks and tidies a value for `key`; badRequest with a reason when the shape is wrong.
    static SvcResult<JsonValue> normalize(const std::string& key, const JsonValue& value);

    // {"key", "value" (null when never saved), "updated_at" (null too)}.
    SvcResult<JsonValue> get(int userId, const std::string& key);
    // Saves the tidied value and returns it in the same shape as get().
    SvcResult<JsonValue> put(int userId, const std::string& key, const JsonValue& value);

private:
    Database& db_;
};

} // namespace forge
