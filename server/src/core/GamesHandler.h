#pragma once

#include "Middleware.h"

#include <string>

namespace forge {

class AuthService;
class GamesService;

// Game demo builds under /games/ (fix list 80). The play page shows them in a
// same-origin iframe, which can't send a Bearer header, so every request needs
// the forge_game_pass cookie (POST /api/v1/games/:slug/pass). Serves:
//   GET /games/<slug>/manifest.json         the live build's manifest, never cached
//   GET /games/<slug>/b/<commit>/<file>     a file of one build, cached for a year
//                                           (the URL names the build, so it never changes)
// Range requests and ETags as for any Forge file. CSP and framing for /games/*
// are set by SecurityHeadersMiddleware.
class GamesHandler {
public:
    static constexpr const char* kBuildCacheControl = "private, max-age=31536000, immutable";

    static void serveManifest(RequestContext& ctx, const GamesService& games, AuthService& auth,
                              const std::string& slug);
    static void serveBuildFile(RequestContext& ctx, const GamesService& games, AuthService& auth,
                               const std::string& slug, const std::string& commit,
                               const std::string& file);

private:
    // Valid pass: sets ctx.userId/userRole and returns true. Otherwise answers 401.
    static bool requirePass(RequestContext& ctx, AuthService& auth);
};

} // namespace forge
