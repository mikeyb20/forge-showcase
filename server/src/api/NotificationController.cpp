#include "NotificationController.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../services/NotificationService.h"
#include "../util/Constants.h"

namespace forge {

NotificationController::NotificationController(NotificationService& notificationService)
    : notificationService_(notificationService) {}

// ─── Endpoints ──────────────────────────────────────────────

void NotificationController::list(RequestContext& ctx) {
    int limit = ctx.queryParamInt("limit", constants::DEFAULT_LIST_LIMIT);
    if (limit <= 0 || limit > constants::MAX_LIST_LIMIT) {
        limit = constants::DEFAULT_LIST_LIMIT;
    }

    std::string cursor;
    if (ctx.request.queryParams.count("cursor")) {
        cursor = ctx.request.queryParams.at("cursor");
    }

    bool unreadOnly = false;
    if (ctx.request.queryParams.count("unread_only")) {
        unreadOnly = ctx.request.queryParams.at("unread_only") == "true";
    }

    auto result = notificationService_.getNotifications(ctx.userId, limit, cursor, unreadOnly);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NotificationController::count(RequestContext& ctx) {
    auto result = notificationService_.getUnreadCount(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NotificationController::markRead(RequestContext& ctx) {
    auto notifId = parsePathInt(ctx, "id");
    if (!notifId) return;

    auto result = notificationService_.markRead(ctx.userId, *notifId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

void NotificationController::markAllRead(RequestContext& ctx) {
    auto result = notificationService_.markAllRead(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NotificationController::getPreferences(RequestContext& ctx) {
    auto result = notificationService_.getPreferences(ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void NotificationController::updatePreferences(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing request body"));
        return;
    }

    auto result = notificationService_.updatePreferences(ctx.userId, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
