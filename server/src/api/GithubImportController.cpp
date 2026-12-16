#include "GithubImportController.h"
#include "../services/GithubImportService.h"
#include "../util/Pending.h"

namespace forge {

GithubImportController::GithubImportController(GithubImportService& service)
    : service_(service) {}

void GithubImportController::lookup(RequestContext& ctx) {
    auto result = service_.lookup(ctx.queryParam("name"));
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    // Item 28: GitHub is being asked on the background worker; ask again shortly.
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void GithubImportController::add(RequestContext& ctx) {
    if (!ctx.parsedBody || !ctx.parsedBody->is_object() || !ctx.parsedBody->contains("full_name") ||
        !(*ctx.parsedBody)["full_name"].is_string()) {
        ctx.respond(HttpResponse::badRequest("Missing 'full_name' (owner/name)"));
        return;
    }
    // The one caller of importRepo (AC-83).
    auto result = service_.importRepo(ctx.userId, (*ctx.parsedBody)["full_name"].get<std::string>());
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    if (isPending(result.value())) {
        ctx.respond(HttpResponse::accepted(result.value().dump()));
        return;
    }
    ctx.respond(HttpResponse::created(result.value().dump()));
}

} // namespace forge
