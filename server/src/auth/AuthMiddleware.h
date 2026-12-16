#pragma once

#include "../core/Middleware.h"

#include <string>

namespace forge {

class AuthService;
class ApiTokenService;
class RateLimiter;

// What the auth middleware needs to accept API tokens (Forge Hub F-08). With
// tokens == nullptr every API token is refused as unauthorized.
struct ApiTokenAuth {
    ApiTokenService* tokens = nullptr;
    // Failed token tries per client IP (AC-34). Only failures are counted; a
    // client that has spent its bucket is refused before any lookup.
    RateLimiter* failedTries = nullptr;
};

// Factory: captures AuthService ref, returns MiddlewareFn. Login JWTs only:
// a bearer starting with forge_pat_ is refused without being tried as a JWT.
MiddlewareFn makeAuthMiddleware(AuthService& authService);

// Login JWT, or an API token in the Authorization header when `scope` is set
// and the token holds it (D-17). Empty scope = no token can call the route
// (AC-36): a valid token gets 403, an unknown or revoked one 401. API tokens
// are never read from ?token= (AC-33).
MiddlewareFn makeAuthMiddleware(AuthService& authService, ApiTokenAuth tokenAuth,
                                std::string scope = "");

// Audit T2: the only paths a media token (?token=, aud "media") is accepted on,
// GET/HEAD only: /api/v1/files/:id/download, /files/:id/thumbnail, /media/:id/stream,
// /media/:id/cover and /projects/:id/cover. Everywhere else it is refused.
bool mediaTokenAllowedOn(const std::string& path);

// Admin check — must run AFTER auth middleware
MiddlewareFn makeAdminMiddleware();
// Same, and when requireTwoStep is set an admin without two-step login on gets
// 403 "Turn on two-step login..." (config two_step_required_for_admins).
MiddlewareFn makeAdminMiddleware(AuthService& authService, bool requireTwoStep);

} // namespace forge
