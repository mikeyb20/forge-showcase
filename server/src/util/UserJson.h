#pragma once

#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "Json.h"
#include "Quota.h"

namespace forge {

inline JsonValue publicUserToJson(const Row& row) {
    JsonValue user;
    user["id"] = row.getInt("id");
    user["username"] = row.get("username");
    user["display_name"] = row.getAsJson("display_name");
    user["bio"] = row.getAsJson("bio");
    user["avatar_path"] = row.getAsJson("avatar_path");
    user["created_at"] = pgToIso(row.get("created_at"));
    return user;
}

// Shared full-user JSON serialization — used by both AuthService and UserController
inline JsonValue fullUserToJson(const Row& row) {
    JsonValue user = publicUserToJson(row);
    user["email"] = row.get("email");
    user["role"] = row.get("role");
    user["theme_pref"] = row.get("theme_pref");
    user["storage_used_bytes"] = row.getInt64("storage_used_bytes");
    // The quota that is enforced (admin floor included, T4), not the raw column.
    user["storage_quota_bytes"] =
        effectiveQuotaBytes(row.get("role"), row.getInt64("storage_quota_bytes"));
    user["last_active"] = pgToIsoJson(row, "last_active");
    user["invited_by"] = row.getIntAsJson("invited_by");
    // Two-step login on (migration 035); false when the query didn't select the column.
    user["two_step_enabled"] =
        row.columns.count("totp_enabled_at") > 0 && !row.isNull("totp_enabled_at");
    return user;
}

} // namespace forge
