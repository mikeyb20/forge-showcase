#include "GamesController.h"

#include "../auth/AuthService.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../services/GamesService.h"
#include "../util/CookieUtil.h"
#include "../util/Crypto.h"

#include <fstream>
#include <regex>
#include <sstream>

namespace forge {

GamesController::GamesController(GamesService& games, AuthService& auth)
    : games_(games), auth_(auth) {}

void GamesController::list(RequestContext& ctx) {
    auto result = games_.listGames();
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::ok(result.value().dump()));
}

namespace {

// What a ticket asks to open; the start page puts these in data-* attributes, so each is
// held to a plain shape (and escaped anyway).
bool isDataName(const std::string& s) {
    static const std::regex re("^[a-z0-9-]{1,80}$");
    return std::regex_match(s, re);
}
bool isBuiltAt(const std::string& s) {
    static const std::regex re("^[0-9TZ:.+-]{0,40}$");
    return std::regex_match(s, re);
}
std::string htmlAttr(const std::string& s) {
    std::string out;
    for (char c : s) {
        switch (c) {
            case '&': out += "&amp;"; break;
            case '"': out += "&quot;"; break;
            case '<': out += "&lt;"; break;
            case '>': out += "&gt;"; break;
            default: out += c;
        }
    }
    return out;
}
std::string bodyString(const RequestContext& ctx, const char* key) {
    if (!ctx.parsedBody || !ctx.parsedBody->is_object()) return "";
    auto it = ctx.parsedBody->find(key);
    return it != ctx.parsedBody->end() && it->is_string() ? it->get<std::string>() : "";
}

}  // namespace

void GamesController::manifest(RequestContext& ctx) {
    auto slug = parsePathString(ctx, "slug");
    if (!slug) return;
    if (!games_.enabled() || !GamesService::isValidSlug(*slug)) {
        ctx.respond(HttpResponse::notFound("Game not found"));
        return;
    }
    auto result = games_.liveManifest(*slug);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    auto resp = HttpResponse::ok(result.value().dump());
    resp.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(resp));
}

void GamesController::ticket(RequestContext& ctx) {
    auto slug = parsePathString(ctx, "slug");
    if (!slug) return;
    if (!games_.enabled() || !GamesService::isValidSlug(*slug)) {
        ctx.respond(HttpResponse::notFound("Game not found"));
        return;
    }
    Ticket t;
    t.userId = ctx.userId;
    t.role = ctx.userRole;
    t.slug = *slug;
    t.commit = bodyString(ctx, "commit");
    t.dataName = bodyString(ctx, "data");
    t.builtAt = bodyString(ctx, "built_at");
    if (!GamesService::isValidCommit(t.commit) || !isDataName(t.dataName) || !isBuiltAt(t.builtAt)) {
        ctx.respond(HttpResponse::badRequest("commit, data and built_at are required"));
        return;
    }
    const auto now = now_();
    t.expires = now + std::chrono::seconds(kTicketSeconds);
    for (auto it = tickets_.begin(); it != tickets_.end();) {
        it = it->second.expires <= now ? tickets_.erase(it) : std::next(it);
    }
    if (tickets_.size() >= kMaxTickets) {
        ctx.respond(HttpResponse::tooManyRequests(kTicketSeconds, "Too many games starting; try again"));
        return;
    }
    const std::string id = Crypto::randomHex(32);
    tickets_[id] = std::move(t);
    JsonValue body;
    body["url"] = gamesOrigin_ + "/games/" + *slug + "/start?ticket=" + id;
    body["origin"] = gamesOrigin_.empty() ? JsonValue(nullptr) : JsonValue(gamesOrigin_);
    auto resp = HttpResponse::ok(body.dump());
    resp.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(resp));
}

void GamesController::start(RequestContext& ctx) {
    auto slug = parsePathString(ctx, "slug");
    if (!slug) return;
    const std::string id = ctx.queryParam("ticket");
    auto it = id.empty() ? tickets_.end() : tickets_.find(id);
    if (it == tickets_.end() || it->second.slug != *slug || it->second.expires <= now_()) {
        if (it != tickets_.end()) tickets_.erase(it);
        auto resp = HttpResponse::unauthorized("This game link has expired. Start the game again.");
        resp.setHeader("Cache-Control", "no-store");
        ctx.respond(std::move(resp));
        return;
    }
    const Ticket t = it->second;
    tickets_.erase(it);  // one use

    const std::string next = "/games/" + t.slug + "/b/" + t.commit + "/index.html?data=" + t.dataName;
    const std::string html =
        "<!doctype html><html lang=\"en\" data-data=\"" + htmlAttr(t.dataName) + "\" data-commit=\"" +
        htmlAttr(t.commit) + "\" data-built=\"" + htmlAttr(t.builtAt) + "\" data-next=\"" +
        htmlAttr(next) +
        "\"><head><meta charset=\"utf-8\"><title>Starting the game</title>"
        "<script type=\"module\" src=\"/games/_forge/start.js\"></script></head>"
        "<body style=\"background:#000\"><noscript>This game needs JavaScript.</noscript></body></html>";
    auto resp = HttpResponse::fileContent(html, "text/html; charset=utf-8");
    resp.setHeader("Cache-Control", "no-store");
    resp.setHeader("Set-Cookie",
                   CookieUtil::buildGamePassCookie(
                       auth_.createGamePass(t.userId, t.role), AuthService::kGamePassTtlSeconds,
                       CookieUtil::isSecureProto(trustedForwardedProto(ctx))));
    ctx.respond(std::move(resp));
}

void GamesController::startScript(RequestContext& ctx) {
    std::ifstream f;
    if (!startScriptPath_.empty()) f.open(startScriptPath_, std::ios::binary);
    std::ostringstream ss;
    if (f.is_open()) {
        ss << f.rdbuf();
    } else {
        // No script (a dist without it): go straight to the build, no save backup.
        ss.str("const d = document.documentElement.dataset; if (d.next) location.replace(d.next);\n");
    }
    auto resp = HttpResponse::fileContent(ss.str(), "text/javascript; charset=utf-8");
    resp.setHeader("Cache-Control", "no-cache");
    ctx.respond(std::move(resp));
}

void GamesController::builds(RequestContext& ctx) {
    auto slug = parsePathString(ctx, "slug");
    if (!slug) return;
    auto result = games_.builds(*slug);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    auto resp = HttpResponse::ok(result.value().dump());
    resp.setHeader("Cache-Control", "no-store");
    ctx.respond(std::move(resp));
}

void GamesController::queue(RequestContext& ctx, const char* action, const std::string& commit) {
    auto slug = parsePathString(ctx, "slug");
    if (!slug) return;
    auto result = games_.request(*slug, action, commit, ctx.userId);
    if (result.isErr()) {
        ctx.respond(mapServiceError(result.error()));
        return;
    }
    ctx.respond(HttpResponse::accepted(result.value().dump()));
}

void GamesController::rebuild(RequestContext& ctx) {
    queue(ctx, GamesService::kActionRebuild, "");
}

void GamesController::makeLive(RequestContext& ctx) {
    auto commit = parsePathString(ctx, "commit");
    if (!commit) return;
    queue(ctx, GamesService::kActionMakeLive, *commit);
}

void GamesController::rollback(RequestContext& ctx) {
    queue(ctx, GamesService::kActionRollback, "");
}

} // namespace forge
