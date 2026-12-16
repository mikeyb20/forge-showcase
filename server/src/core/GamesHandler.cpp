#include "GamesHandler.h"

#include "HttpParser.h"
#include "HttpResponse.h"
#include "../auth/AuthService.h"
#include "../services/GamesService.h"
#include "../util/CookieUtil.h"
#include "../util/FileUtil.h"

namespace forge {

bool GamesHandler::requirePass(RequestContext& ctx, AuthService& auth) {
    std::string token = CookieUtil::extractCookie(ctx.request.getHeader("cookie"),
                                                  CookieUtil::kGamePassCookie);
    auto claims = token.empty() ? std::nullopt : auth.validateGamePass(token);
    if (!claims) {
        auto resp = HttpResponse::unauthorized("Games pass missing or expired");
        resp.setHeader("Cache-Control", "no-store");
        ctx.respond(std::move(resp));
        return false;
    }
    ctx.userId = claims->userId;
    ctx.userRole = claims->role;
    return true;
}

void GamesHandler::serveManifest(RequestContext& ctx, const GamesService& games,
                                 AuthService& auth, const std::string& slug) {
    if (!games.enabled()) {
        ctx.respond(HttpResponse::notFound());
        return;
    }
    if (!requirePass(ctx, auth)) return;
    auto result = games.liveManifest(slug);
    if (result.isErr()) {
        auto resp = mapServiceError(result.error());
        resp.setHeader("Cache-Control", "no-store");
        ctx.respond(std::move(resp));
        return;
    }
    auto resp = HttpResponse::ok(result.value().dump());
    resp.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(resp));
}

void GamesHandler::serveBuildFile(RequestContext& ctx, const GamesService& games,
                                  AuthService& auth, const std::string& slug,
                                  const std::string& commit, const std::string& file) {
    if (!games.enabled()) {
        ctx.respond(HttpResponse::notFound());
        return;
    }
    if (!requirePass(ctx, auth)) return;
    std::string path = games.buildFilePath(slug, commit, file);
    if (path.empty()) {
        ctx.respond(HttpResponse::notFound());
        return;
    }
    ServeFileOptions opts;
    opts.filepath = path;
    opts.filename = file;
    opts.mimeType = FileUtil::getMimeType(file);
    opts.rangeHeader = ctx.request.getHeader("range");
    opts.disposition = "inline";
    serveFile(ctx, opts, kBuildCacheControl);
}

} // namespace forge
