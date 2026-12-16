#include "CoverController.h"
#include "../services/CoverShadeService.h"

#include <string>
#include <vector>

namespace forge {

CoverController::CoverController(CoverShadeService& svc) : svc_(svc) {}

void CoverController::get(RequestContext& ctx) {
    // Keys never hold a comma (CoverShadeService::validKey), so "keys=a,b" and repeated
    // "keys=a&keys=b" both work. An empty piece is skipped.
    std::vector<std::string> keys;
    for (const auto& value : ctx.queryParamAll("keys")) {
        std::size_t start = 0;
        while (start <= value.size()) {
            auto comma = value.find(',', start);
            if (comma == std::string::npos) comma = value.size();
            if (comma > start) keys.push_back(value.substr(start, comma - start));
            start = comma + 1;
        }
        if (keys.size() > CoverShadeService::MAX_KEYS) break;
    }
    auto result = svc_.getOrAssign(ctx.userId, ctx.queryParam("type"), keys);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

void CoverController::set(RequestContext& ctx) {
    if (!requireJsonBody(ctx)) return;
    auto type = parsePathString(ctx, "type");
    if (!type) return;
    auto key = parsePathString(ctx, "key");
    if (!key) return;
    const auto& body = *ctx.parsedBody;
    if (!body.is_object() || !body.contains("shade") || !body["shade"].is_number_integer()) {
        ctx.respond(HttpResponse::badRequest("shade must be a whole number from 0 to 11"));
        return;
    }
    auto shade = body["shade"].get<long long>();
    if (shade < 0 || shade >= CoverShadeService::SHADE_COUNT) {
        ctx.respond(HttpResponse::badRequest("shade must be a whole number from 0 to 11"));
        return;
    }
    auto result = svc_.set(ctx.userId, *type, *key, static_cast<int>(shade));
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

} // namespace forge
