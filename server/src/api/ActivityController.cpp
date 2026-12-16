#include "ActivityController.h"
#include "../core/HttpResponse.h"
#include "../core/Middleware.h"
#include "../util/Constants.h"
#include "../db/SqlTime.h"
#include "../util/Json.h"
#include "../util/Logger.h"

namespace forge {

ActivityController::ActivityController(Database& db) : db_(db) {}

void ActivityController::logActivity(int userId, const std::string& actionType,
                                     const std::string& targetType, int targetId,
                                     const std::string& metadataJson) {
    try {
        db_.execute(
            "INSERT INTO activity_log (user_id, action_type, target_type, target_id, metadata_json) "
            "VALUES ($1, $2, $3, $4, $5::jsonb)",
            {std::to_string(userId), actionType, targetType,
             std::to_string(targetId), metadataJson});

        // Push activity to connected WS clients. Delivery is targeted by the
        // callback (actor's own connections + admins) — see
        // WebSocketManager::broadcastActivity for the privacy rule.
        if (activityBroadcast_) {
            try {
                auto rows = db_.query(
                    "SELECT a.id, a.user_id, a.action_type, a.target_type, a.target_id, "
                    "a.metadata_json::text AS metadata_text, a.created_at, "
                    "u.username, u.display_name, u.avatar_path "
                    "FROM activity_log a JOIN users u ON a.user_id = u.id "
                    "WHERE a.user_id = $1 ORDER BY a.id DESC LIMIT 1",
                    {std::to_string(userId)});

                if (!rows.empty()) {
                    auto activity = activityRowToJson(rows[0]);
                    JsonValue user;
                    user["id"] = rows[0].getInt("user_id");
                    user["username"] = rows[0].get("username");
                    user["display_name"] = rows[0].getAsJson("display_name");
                    user["avatar_path"] = rows[0].getAsJson("avatar_path");
                    activity["user"] = std::move(user);

                    JsonValue msg;
                    msg["type"] = "activity:new";
                    msg["activity"] = std::move(activity);
                    activityBroadcast_(userId, Json::serialize(msg));
                }
            } catch (const std::exception& e) {
                Logger::warn("general", "Failed to broadcast activity",
                             {{"error", std::string(e.what())}});
            }
        }
    } catch (const std::exception& e) {
        Logger::warn("general", "Failed to log activity", {{"error", std::string(e.what())}});
    }
}

// ─── Private helpers ────────────────────────────────────────

ActivityConditions ActivityController::buildFilterConditions(
    const std::string& typeFilter, const std::string& cursorCreatedAt,
    const std::string& cursorId, const std::string& from, const std::string& to,
    const std::string& colPrefix, int startParamIndex) {

    ActivityConditions ac;
    ac.nextParamIndex = startParamIndex;

    // Date range (F-25): from inclusive, to exclusive. Uses the created_at indexes from 001.
    if (!from.empty()) {
        ac.conditions.push_back(colPrefix + "created_at >= $" +
                                std::to_string(ac.nextParamIndex++) + "::timestamptz");
        ac.params.push_back(from);
    }
    if (!to.empty()) {
        ac.conditions.push_back(colPrefix + "created_at < $" +
                                std::to_string(ac.nextParamIndex++) + "::timestamptz");
        ac.params.push_back(to);
    }

    if (!typeFilter.empty()) {
        ac.conditions.push_back(colPrefix + "action_type = $" + std::to_string(ac.nextParamIndex++));
        ac.params.push_back(typeFilter);
    }

    if (!cursorCreatedAt.empty() && !cursorId.empty()) {
        std::string pi1 = std::to_string(ac.nextParamIndex++);
        std::string pi2 = std::to_string(ac.nextParamIndex++);
        ac.conditions.push_back(
            "(" + colPrefix + "created_at, " + colPrefix + "id) < ($" +
            pi1 + "::timestamptz, $" + pi2 + "::int)");
        ac.params.push_back(cursorCreatedAt);
        ac.params.push_back(cursorId);
    }

    return ac;
}

bool ActivityController::readRange(RequestContext& ctx, std::string& from, std::string& to) {
    from = ctx.queryParam("from");
    to = ctx.queryParam("to");
    for (const std::string* v : {&from, &to}) {
        if (!v->empty() && !isPgTimestamp(*v)) {
            ctx.respond(HttpResponse::badRequest("from and to must be timestamps"));
            return false;
        }
    }
    if (!from.empty() && !to.empty()) {
        auto f = pgToEpochSeconds(from);
        auto t = pgToEpochSeconds(to);
        if (!f || !t || *f > *t) {
            ctx.respond(HttpResponse::badRequest("from must not be after to"));
            return false;
        }
    }
    return true;
}

JsonValue ActivityController::activityRowToJson(const Row& row) {
    JsonValue activity;
    activity["id"] = row.getInt("id");
    activity["user_id"] = row.getInt("user_id");
    activity["action"] = row.get("action_type");
    activity["entity_type"] = row.get("target_type");
    activity["entity_id"] = row.getIntAsJson("target_id");
    std::string metaStr = row.get("metadata_text");
    if (!metaStr.empty()) {
        try {
            activity["metadata"] = JsonValue::parse(metaStr);
        } catch (const std::exception& e) {
            Logger::warn("general", "Failed to parse activity metadata",
                         {{"row_id", row.getInt("id")}, {"error", std::string(e.what())}});
            activity["metadata"] = JsonValue::object();
        }
    } else {
        activity["metadata"] = JsonValue::object();
    }
    activity["created_at"] = pgToIso(row.get("created_at"));
    return activity;
}

// ─── Endpoints ──────────────────────────────────────────────

void ActivityController::getUserActivity(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    // Privacy rule: a member reads only their own activity; an admin may read anyone's.
    if (*id != ctx.userId && ctx.userRole != "admin") {
        ctx.respond(HttpResponse::forbidden("You can only view your own activity"));
        return;
    }

    int limit = parseLimit(ctx);
    std::string from, to;
    if (!readRange(ctx, from, to)) return;

    // user_id condition first, then shared type/range/cursor filters
    std::vector<std::string> conditions = {"user_id = $1"};
    std::vector<std::string> params = {std::to_string(*id)};

    auto ac = buildFilterConditions(
        ctx.queryParam("type"), ctx.queryParam("cursor_created_at"),
        ctx.queryParam("cursor_id"), from, to, "", 2);
    conditions.insert(conditions.end(), ac.conditions.begin(), ac.conditions.end());
    params.insert(params.end(), ac.params.begin(), ac.params.end());

    std::string sql = "SELECT id, user_id, action_type, target_type, target_id, "
        "metadata_json::text AS metadata_text, created_at "
        "FROM activity_log WHERE ";
    for (size_t i = 0; i < conditions.size(); i++) {
        if (i > 0) sql += " AND ";
        sql += conditions[i];
    }
    sql += " ORDER BY created_at DESC, id DESC LIMIT $" + std::to_string(ac.nextParamIndex);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);
    auto result = buildPaginatedResponse(rows, limit);

    JsonValue activities = JsonValue::array();
    for (const auto& row : rows) {
        activities.push_back(activityRowToJson(row));
    }
    result["activities"] = std::move(activities);
    ctx.respond(HttpResponse::ok(result.dump()));
}

void ActivityController::getGlobalActivity(RequestContext& ctx) {
    int limit = parseLimit(ctx);
    std::string from, to;
    if (!readRange(ctx, from, to)) return;

    // Privacy rule: a member sees only their own activity; an admin sees everyone's.
    // The role comes from the access-token claims (ctx.userRole, set by the auth
    // middleware), same as makeAdminMiddleware().
    const bool isAdmin = ctx.userRole == "admin";

    std::vector<std::string> conditions;
    std::vector<std::string> params;
    int nextParam = 1;
    if (!isAdmin) {
        conditions.push_back("a.user_id = $" + std::to_string(nextParam++) + "::int");
        params.push_back(std::to_string(ctx.userId));
    }

    auto ac = buildFilterConditions(
        ctx.queryParam("type"), ctx.queryParam("cursor_created_at"),
        ctx.queryParam("cursor_id"), from, to, "a.", nextParam);
    conditions.insert(conditions.end(), ac.conditions.begin(), ac.conditions.end());
    params.insert(params.end(), ac.params.begin(), ac.params.end());

    std::string sql = "SELECT a.id, a.user_id, a.action_type, a.target_type, a.target_id, "
        "a.metadata_json::text AS metadata_text, a.created_at, "
        "u.username, u.display_name, u.avatar_path "
        "FROM activity_log a "
        "JOIN users u ON a.user_id = u.id";
    if (!conditions.empty()) {
        sql += " WHERE ";
        for (size_t i = 0; i < conditions.size(); i++) {
            if (i > 0) sql += " AND ";
            sql += conditions[i];
        }
    }
    sql += " ORDER BY a.created_at DESC, a.id DESC LIMIT $" + std::to_string(ac.nextParamIndex);
    params.push_back(std::to_string(limit + 1));

    auto rows = db_.query(sql, params);
    auto result = buildPaginatedResponse(rows, limit);

    JsonValue activities = JsonValue::array();
    for (const auto& row : rows) {
        auto activity = activityRowToJson(row);
        JsonValue user;
        user["id"] = row.getInt("user_id");
        user["username"] = row.get("username");
        user["display_name"] = row.getAsJson("display_name");
        user["avatar_path"] = row.getAsJson("avatar_path");
        activity["user"] = std::move(user);
        activities.push_back(std::move(activity));
    }
    result["activities"] = std::move(activities);
    ctx.respond(HttpResponse::ok(result.dump()));
}

void ActivityController::setActivityBroadcast(ActivityCallback cb) {
    activityBroadcast_ = std::move(cb);
}

} // namespace forge
