#include "AuthMiddleware.h"
#include "ApiTokenService.h"
#include "AuthService.h"
#include "../core/Connection.h"
#include "../core/HttpParser.h"
#include "../core/HttpResponse.h"
#include "../core/RateLimiter.h"
#include "../util/Constants.h"
#include "../util/Logger.h"

#include <algorithm>
#include <cctype>

namespace forge {

namespace {

std::string clientIpOf(const RequestContext& ctx) {
    return ctx.clientIp.empty() ? ctx.connection.clientIp : ctx.clientIp;
}

// A failed API-token try: counted per client IP; 429 once the bucket is spent.
void refuseToken(RequestContext& ctx, const ApiTokenAuth& tokenAuth, const std::string& message) {
    if (tokenAuth.failedTries && !tokenAuth.failedTries->allow(clientIpOf(ctx))) {
        ctx.respond(HttpResponse::tooManyRequests(tokenAuth.failedTries->retryAfterSeconds()));
        return;
    }
    ctx.respond(HttpResponse::unauthorized(message));
}

// Bearer value starts with forge_pat_: an API token, never tried as a JWT.
// Logs carry the token id and prefix only, never the secret (NF-02).
void authenticateApiToken(RequestContext& ctx, MiddlewareNext& next, const ApiTokenAuth& tokenAuth,
                          const std::string& scope, const std::string& secret) {
    const std::string prefix = ApiTokenService::prefixOf(secret);
    if (tokenAuth.failedTries && !tokenAuth.failedTries->wouldAllow(clientIpOf(ctx))) {
        Logger::warn("tokens", "API token refused: too many failed tries",
                     {{"request_id", ctx.requestId}, {"client_ip", clientIpOf(ctx)}});
        ctx.respond(HttpResponse::tooManyRequests(tokenAuth.failedTries->retryAfterSeconds()));
        return;
    }
    if (!tokenAuth.tokens) {
        Logger::debug("tokens", "API token refused: tokens not enabled",
                      {{"request_id", ctx.requestId}, {"prefix", prefix}});
        refuseToken(ctx, tokenAuth, "Invalid or expired token");
        return;
    }
    auto identity = tokenAuth.tokens->authenticate(secret);
    if (identity.isErr()) {
        Logger::info("tokens", "API token refused: unknown or revoked",
                     {{"request_id", ctx.requestId}, {"prefix", prefix},
                      {"client_ip", clientIpOf(ctx)}});
        refuseToken(ctx, tokenAuth, identity.error().message);
        return;
    }
    const auto& id = identity.value();
    if (scope.empty() ||
        std::find(id.scopes.begin(), id.scopes.end(), scope) == id.scopes.end()) {
        Logger::info("tokens", "API token refused: route scope not held",
                     {{"request_id", ctx.requestId}, {"token_id", id.tokenId},
                      {"prefix", prefix}, {"scope", scope.empty() ? "none" : scope}});
        ctx.respond(HttpResponse::forbidden(scope.empty()
                                                ? "API tokens cannot call this route"
                                                : "API token lacks scope " + scope));
        return;
    }
    ctx.userId = id.userId;
    ctx.userRole = id.userRole;
    ctx.tokenId = id.tokenId;
    ctx.tokenScopes = id.scopes;
    ctx.tokenName = id.name;
    next(ctx);
}

} // namespace

bool mediaTokenAllowedOn(const std::string& path) {
    static const std::string kPrefix = "/api/v1/";
    if (path.compare(0, kPrefix.size(), kPrefix) != 0) return false;
    // <collection>/<id>/<leaf>: exactly three segments, a non-empty id without dots.
    const std::string rest = path.substr(kPrefix.size());
    const size_t a = rest.find('/');
    if (a == std::string::npos) return false;
    const size_t b = rest.find('/', a + 1);
    if (b == std::string::npos || b == a + 1) return false;
    if (rest.find('/', b + 1) != std::string::npos) return false;
    const std::string collection = rest.substr(0, a);
    const std::string id = rest.substr(a + 1, b - a - 1);
    const std::string leaf = rest.substr(b + 1);
    if (!std::all_of(id.begin(), id.end(), [](unsigned char c) { return std::isdigit(c); })) {
        return false;
    }
    if (collection == "files") return leaf == "download" || leaf == "thumbnail";
    if (collection == "media") return leaf == "stream" || leaf == "cover";
    if (collection == "projects") return leaf == "cover";
    return false;
}

MiddlewareFn makeAuthMiddleware(AuthService& authService) {
    return makeAuthMiddleware(authService, ApiTokenAuth{}, "");
}

MiddlewareFn makeAuthMiddleware(AuthService& authService, ApiTokenAuth tokenAuth,
                                std::string scope) {
    return [&authService, tokenAuth, scope = std::move(scope)](RequestContext& ctx,
                                                               MiddlewareNext next) {
        std::string authHeader = ctx.request.getHeader("authorization");
        if (authHeader.size() <= constants::BEARER_PREFIX_LENGTH ||
            authHeader.substr(0, constants::BEARER_PREFIX_LENGTH) != constants::BEARER_PREFIX) {
            // Fall back to ?token= (needed for <audio>/<img> src attributes).
            auto it = ctx.request.queryParams.find("token");
            if (it == ctx.request.queryParams.end() || it->second.empty()) {
                Logger::debug("auth", "Auth rejected: missing or invalid header",
                              {{"request_id", ctx.requestId}});
                ctx.respond(HttpResponse::unauthorized("Missing or invalid Authorization header"));
                return;
            }
            const std::string& queryToken = it->second;
            // API tokens are read from the Authorization header only (AC-33).
            if (ApiTokenService::looksLikeApiToken(queryToken)) {
                Logger::info("tokens", "API token refused: sent in the query string",
                             {{"request_id", ctx.requestId},
                              {"prefix", ApiTokenService::prefixOf(queryToken)}});
                refuseToken(ctx, tokenAuth,
                            "API tokens must be sent in the Authorization header");
                return;
            }
            // A media token: read-only, so GET/HEAD only, and only on the five media
            // routes (audit T2). It never works in a header.
            const bool readOnly = ctx.request.method == "GET" || ctx.request.method == "HEAD";
            if (readOnly && mediaTokenAllowedOn(ctx.request.path)) {
                if (auto media = authService.validateMediaToken(queryToken)) {
                    ctx.userId = media->userId;
                    ctx.userRole = media->role;
                    next(ctx);
                    return;
                }
            }
            // Clients from before the media token put the full access token here.
            if (!authService.allowQueryAccessToken()) {
                Logger::debug("auth", "Auth rejected: query token is not a media token",
                              {{"request_id", ctx.requestId}});
                ctx.respond(HttpResponse::unauthorized("Invalid or expired token"));
                return;
            }
            authHeader = constants::BEARER_PREFIX + queryToken;
        }

        std::string token = authHeader.substr(constants::BEARER_PREFIX_LENGTH);
        if (ApiTokenService::looksLikeApiToken(token)) {
            authenticateApiToken(ctx, next, tokenAuth, scope, token);
            return;
        }
        auto claims = authService.validateAccessToken(token);
        if (!claims) {
            Logger::debug("auth", "Auth rejected: invalid token",
                          {{"request_id", ctx.requestId}});
            ctx.respond(HttpResponse::unauthorized("Invalid or expired token"));
            return;
        }

        ctx.userId = claims->userId;
        ctx.userRole = claims->role;
        next(ctx);
    };
}

MiddlewareFn makeAdminMiddleware() {
    return [](RequestContext& ctx, MiddlewareNext next) {
        if (ctx.userRole != "admin") {
            Logger::debug("auth", "Admin check failed",
                          {{"request_id", ctx.requestId}, {"user_id", ctx.userId}});
            ctx.respond(HttpResponse::forbidden("Admin access required"));
            return;
        }
        next(ctx);
    };
}

MiddlewareFn makeAdminMiddleware(AuthService& authService, bool requireTwoStep) {
    if (!requireTwoStep) return makeAdminMiddleware();
    return [&authService](RequestContext& ctx, MiddlewareNext next) {
        if (ctx.userRole != "admin") {
            Logger::debug("auth", "Admin check failed",
                          {{"request_id", ctx.requestId}, {"user_id", ctx.userId}});
            ctx.respond(HttpResponse::forbidden("Admin access required"));
            return;
        }
        // Public-Forge L3: admin pages need two-step login on (one indexed lookup).
        if (!authService.twoStep().isEnabled(ctx.userId)) {
            Logger::info("auth", "Admin refused: two-step login off",
                         {{"request_id", ctx.requestId}, {"user_id", ctx.userId}});
            ctx.respond(HttpResponse::forbidden(
                "Turn on two-step login in Settings > Account to use admin pages"));
            return;
        }
        next(ctx);
    };
}

} // namespace forge
