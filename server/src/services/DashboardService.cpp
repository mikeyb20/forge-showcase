#include "DashboardService.h"
#include "AutomationImportService.h"
#include "BackupAlertService.h"
#include "SecurityAlertService.h"
#include "TodoSyncService.h"
#include "assistant/LlmSettings.h"
#include "assistant/SpendLedger.h"
#include "assistant/StorageMap.h"
#include "../util/Logger.h"

#include <unordered_set>

namespace forge {

static const std::unordered_set<std::string> ALLOWED_WIDGET_TYPES = {
    "weather", "rss_feed", "calendar", "system_stats", "recent_activity", "storage_usage",
    "now_playing", "quick_notes", "clock", "fx_rate", "todos", "focus_projects",
    "todays_brief", "assistant_usage"
};

static JsonValue widgetRowToJson(const Row& row) {
    JsonValue obj = JsonValue::object();
    obj["id"] = row.getInt("id");
    obj["widget_type"] = row.get("widget_type");
    obj["position_x"] = row.getInt("position_x");
    obj["position_y"] = row.getInt("position_y");
    obj["width"] = row.getInt("width");
    obj["height"] = row.getInt("height");

    std::string configStr = row.get("config_json");
    if (!configStr.empty() && configStr != "null") {
        try {
            obj["config"] = Json::parse(configStr);
        } catch (...) {
            obj["config"] = JsonValue::object();
        }
    } else {
        obj["config"] = JsonValue::object();
    }
    return obj;
}

DashboardService::DashboardService(Database& db) : db_(db) {}

// ─── Widgets ──────────────────────────────────────────────────

SvcResult<JsonValue> DashboardService::getWidgets(int userId) {
    auto rows = db_.query(
        "SELECT id, widget_type, position_x, position_y, width, height, config_json "
        "FROM widget_configs WHERE user_id = $1 ORDER BY id",
        {std::to_string(userId)});

    JsonValue widgets = JsonValue::array();
    for (const auto& row : rows) {
        widgets.push_back(widgetRowToJson(row));
    }

    JsonValue result = JsonValue::object();
    result["widgets"] = std::move(widgets);
    return SvcResult<JsonValue>::ok(std::move(result));
}

SvcResult<JsonValue> DashboardService::saveWidgets(int userId, const JsonValue& body) {
    if (!body.contains("widgets") || !body["widgets"].is_array()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Missing or invalid 'widgets' array"));
    }

    const auto& widgetsArr = body["widgets"];

    for (size_t i = 0; i < widgetsArr.size(); i++) {
        const auto& w = widgetsArr[i];
        if (!w.is_object()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Widget at index " + std::to_string(i) + " is not an object"));
        }
        if (!w.contains("widget_type") || !w["widget_type"].is_string()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Missing or invalid 'widget_type' at index " + std::to_string(i)));
        }
        const std::string wtype = w["widget_type"].get<std::string>();
        if (ALLOWED_WIDGET_TYPES.find(wtype) == ALLOWED_WIDGET_TYPES.end()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Unknown widget_type: " + wtype));
        }
        if (!w.contains("position_x") || !w["position_x"].is_number_integer()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Missing or invalid 'position_x' at index " + std::to_string(i)));
        }
        if (!w.contains("position_y") || !w["position_y"].is_number_integer()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Missing or invalid 'position_y' at index " + std::to_string(i)));
        }
        if (!w.contains("width") || !w["width"].is_number_integer()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Missing or invalid 'width' at index " + std::to_string(i)));
        }
        if (!w.contains("height") || !w["height"].is_number_integer()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Missing or invalid 'height' at index " + std::to_string(i)));
        }
    }

    std::string userIdStr = std::to_string(userId);

    auto txnResult = db_.beginTransaction();
    if (txnResult.isErr()) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to start transaction"));
    }
    auto txn = txnResult.takeValue();

    txn.execute("DELETE FROM widget_configs WHERE user_id = $1", {userIdStr});

    for (size_t i = 0; i < widgetsArr.size(); i++) {
        const auto& w = widgetsArr[i];
        std::string configJson = "{}";
        if (w.contains("config") && w["config"].is_object()) {
            configJson = w["config"].dump();
        }

        txn.execute(
            "INSERT INTO widget_configs (user_id, widget_type, position_x, position_y, width, height, config_json) "
            "VALUES ($1, $2, $3, $4, $5, $6, $7)",
            {userIdStr,
             w["widget_type"].get<std::string>(),
             std::to_string(w["position_x"].get<int>()),
             std::to_string(w["position_y"].get<int>()),
             std::to_string(w["width"].get<int>()),
             std::to_string(w["height"].get<int>()),
             configJson});
    }

    auto commitResult = txn.commit();
    if (commitResult.isErr()) {
        return SvcResult<JsonValue>::err(ServiceError::internal("Failed to save widget layout"));
    }

    Logger::debug("http", "Widget layout saved", {{"user_id", userIdStr}});

    auto rows = db_.query(
        "SELECT id, widget_type, position_x, position_y, width, height, config_json "
        "FROM widget_configs WHERE user_id = $1 ORDER BY id",
        {userIdStr});

    JsonValue widgets = JsonValue::array();
    for (const auto& row : rows) {
        widgets.push_back(widgetRowToJson(row));
    }

    JsonValue result = JsonValue::object();
    result["widgets"] = std::move(widgets);
    return SvcResult<JsonValue>::ok(std::move(result));
}

// ─── Admin Config ─────────────────────────────────────────────

SvcResult<JsonValue> DashboardService::getConfig() {
    auto rows = db_.query("SELECT key, value FROM runtime_config ORDER BY key", {});

    JsonValue config = JsonValue::object();
    for (const auto& row : rows) {
        config[row.get("key")] = row.get("value");
    }

    JsonValue result = JsonValue::object();
    result["config"] = std::move(config);
    return SvcResult<JsonValue>::ok(std::move(result));
}

const std::set<std::string>& DashboardService::editableConfigKeys() {
    static const std::set<std::string> keys{};
    return keys;
}

const std::set<std::string>& DashboardService::internalConfigKeys() {
    static const std::set<std::string> keys{
        SpendLedger::kRuntimeKey,             // assistant_claude_spend: the Claude spend cap
        LlmSettings::kRuntimeKey,             // assistant_llm_settings: validated on its page
        StorageMap::kRuntimeKey,              // assistant_storage_map: its own page
        SecurityAlertService::kStateKey,      // security_alert_state
        BackupAlertService::kStateKey,        // backup_alert_state
        AutomationImportService::kStatusKey,  // automation_import_status
        TodoSyncService::kApprovedKey,        // the trusted todos.py versions (S-01)
        TodoSyncService::kReviewKey,
    };
    return keys;
}

SvcResult<JsonValue> DashboardService::updateConfig(int userId, const JsonValue& body) {
    if (!body.is_object() || body.empty()) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Expected a non-empty JSON object"));
    }

    std::string userIdStr = std::to_string(userId);

    // Every key and value is checked before any write, so a refused body changes nothing.
    // Audit S-01: the trusted todos.py list is changed only through its own route
    // (password + two-step code), never through this generic one.
    for (auto it = body.begin(); it != body.end(); ++it) {
        if (it.key().rfind("todo_sync_", 0) == 0) {
            return SvcResult<JsonValue>::err(ServiceError::forbidden(
                "Key '" + it.key() + "' can only be changed from its own Settings card"));
        }
    }
    // Audit S-08: only allow-listed keys; internal state (spend cap, LLM settings, alert
    // state) is never writable here.
    for (auto it = body.begin(); it != body.end(); ++it) {
        const std::string& key = it.key();
        if (key.size() > 128) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest("Key too long"));
        }
        if (internalConfigKeys().count(key)) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Key '" + key + "' is kept by the server and can't be changed here"));
        }
        if (!editableConfigKeys().count(key)) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Key '" + key + "' is not a setting this page can change"));
        }
        if (!it.value().is_string()) {
            return SvcResult<JsonValue>::err(ServiceError::badRequest(
                "Value for key '" + key + "' must be a string"));
        }
    }

    for (auto it = body.begin(); it != body.end(); ++it) {
        db_.execute(
            "INSERT INTO runtime_config (key, value, updated_at, updated_by) "
            "VALUES ($1, $2, NOW(), $3) "
            "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = $3",
            {it.key(), it.value().get<std::string>(), userIdStr});
    }

    return getConfig();
}

} // namespace forge
