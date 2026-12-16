#include "UiPrefsController.h"
#include "../services/UiPrefsService.h"

namespace forge {

UiPrefsController::UiPrefsController(UiPrefsService& svc) : svc_(svc) {}

void UiPrefsController::get(RequestContext& ctx) {
    auto key = parsePathString(ctx, "key");
    if (!key) return;
    auto result = svc_.get(ctx.userId, *key);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void UiPrefsController::put(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto key = parsePathString(ctx, "key");
    if (!key) return;
    const auto& body = *ctx.parsedBody;
    if (!body.is_object() || !body.contains("value")) {
        ctx.respond(HttpResponse::badRequest("Body must be {\"value\": ...}"));
        return;
    }
    auto result = svc_.put(ctx.userId, *key, body["value"]);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
