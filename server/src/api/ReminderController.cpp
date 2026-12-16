#include "ReminderController.h"
#include "../services/ReminderService.h"

namespace forge {

ReminderController::ReminderController(ReminderService& svc) : svc_(svc) {}

void ReminderController::get(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = svc_.getReminders(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ReminderController::set(RequestContext& ctx) {
    if (!ctx.parsedBody) {
        ctx.respond(HttpResponse::badRequest("Missing JSON body"));
        return;
    }
    auto id = parsePathInt(ctx, "id");
    if (!id) return;

    auto result = svc_.setReminders(ctx.userId, *id, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
