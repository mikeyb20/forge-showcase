#pragma once

#include "../core/Middleware.h"
#include "../db/Database.h"

#include <functional>
#include <string>

namespace forge {

struct ActivityConditions {
    std::vector<std::string> conditions;
    std::vector<std::string> params;
    int nextParamIndex;
};

class ActivityController {
public:
    explicit ActivityController(Database& db);

    // Fire-and-forget activity logging
    void logActivity(int userId, const std::string& actionType,
                     const std::string& targetType, int targetId,
                     const std::string& metadataJson = "{}");

    // GET /api/v1/users/:id/activity (own activity; admins may read any user's)
    void getUserActivity(RequestContext& ctx);

    // GET /api/v1/activity (member: own activity only; admin: everyone's)
    void getGlobalActivity(RequestContext& ctx);

    // Live push hook. actorUserId is the user the activity belongs to; the
    // receiver uses it to target delivery (actor + admins only).
    using ActivityCallback = std::function<void(int actorUserId, const std::string& jsonMsg)>;
    void setActivityBroadcast(ActivityCallback cb);

private:
    static ActivityConditions buildFilterConditions(
        const std::string& typeFilter, const std::string& cursorCreatedAt,
        const std::string& cursorId, const std::string& from, const std::string& to,
        const std::string& colPrefix, int startParamIndex);
    // F-25: `from` / `to` query params (timestamps, from inclusive, to exclusive). Responds 400
    // and returns false on a malformed value or from after to.
    static bool readRange(RequestContext& ctx, std::string& from, std::string& to);
    static JsonValue activityRowToJson(const Row& row);

    Database& db_;
    ActivityCallback activityBroadcast_;
};

} // namespace forge
