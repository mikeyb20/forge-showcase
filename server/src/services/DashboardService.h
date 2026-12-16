#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <set>
#include <string>

namespace forge {

class DashboardService {
public:
    explicit DashboardService(Database& db);

    SvcResult<JsonValue> getWidgets(int userId);
    SvcResult<JsonValue> saveWidgets(int userId, const JsonValue& body);

    SvcResult<JsonValue> getConfig();
    // Audit S-08: writes only keys on editableConfigKeys(); any other key refuses the whole
    // body before a write (400; a todo_sync_* key 403, audit S-01).
    SvcResult<JsonValue> updateConfig(int userId, const JsonValue& body);

    // Keys PUT /api/v1/admin/config may write. Must equal ADMIN_CONFIG_EDITABLE_KEYS in
    // packages/forge-sdk/src/api/adminConfig.ts (a test checks). Empty today: every
    // runtime_config key the server reads is state owned by one service and changed only
    // through that service's own route. Add a key here only when the server reads it as a
    // plain admin setting.
    static const std::set<std::string>& editableConfigKeys();
    // runtime_config keys owned by a service (state, settings with their own validation).
    static const std::set<std::string>& internalConfigKeys();

private:
    Database& db_;
};

} // namespace forge
