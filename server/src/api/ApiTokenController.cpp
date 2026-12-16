#include "ApiTokenController.h"
#include "../auth/ApiTokenService.h"

namespace forge {

ApiTokenController::ApiTokenController(ApiTokenService& service) : service_(service) {}

void ApiTokenController::list(RequestContext& ctx) {
    auto result = service_.list(ctx.userId, ctx.queryParam("cursor"), parseLimit(ctx));
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void ApiTokenController::create(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto result = service_.create(ctx.userId, *ctx.parsedBody);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    auto response = HttpResponse::created(result.value().dump());
    response.setHeader("Cache-Control", "no-store");  // the secret is in this body
    ctx.respond(std::move(response));
}

void ApiTokenController::revoke(RequestContext& ctx) {
    auto id = parsePathInt(ctx, "id");
    if (!id) return;
    auto result = service_.revoke(ctx.userId, *id);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::noContent());
}

} // namespace forge
