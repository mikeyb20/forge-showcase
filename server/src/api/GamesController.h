#pragma once

#include "../core/Middleware.h"

#include <chrono>
#include <functional>
#include <string>
#include <unordered_map>

namespace forge {

class AuthService;
class GamesService;

// Game demos API (fix list 80). Login JWT only (no API token scope).
//   GET  /api/v1/games                               signed in: {games[], next_cursor}
//   GET  /api/v1/games/:slug/manifest                signed in: the live build's manifest
//   POST /api/v1/games/:slug/ticket                  signed in: {url} of a one-use start page
//   GET  /games/:slug/start?ticket=                  (games origin) sets the pass, backs up
//                                                    saves, then opens the build
//   GET  /games/_forge/start.js                      (games origin) that page's script
//   GET  /api/v1/games/:slug/builds                  admin: live, waiting, builds, last log, requests
//   POST /api/v1/games/:slug/rebuild                 admin: 202, queues a request file
//   POST /api/v1/games/:slug/builds/:commit/make-live admin: 202
//   POST /api/v1/games/:slug/rollback                admin: 202
// Forge never builds anything itself; deploy/games/build-games.sh picks the requests up.
class GamesController {
public:
    GamesController(GamesService& games, AuthService& auth);

    void list(RequestContext& ctx);
    void manifest(RequestContext& ctx);
    // Audit S-03: the play page can't set a cookie on the games origin, so it asks for a
    // ticket (one use, kTicketSeconds) and frames the start page; that page's response
    // sets the forge_game_pass cookie on whichever origin serves /games/.
    void ticket(RequestContext& ctx);
    void start(RequestContext& ctx);
    void startScript(RequestContext& ctx);

    // games_origin ("" = /games/ is served by Forge's own origin) and where the start
    // page's script is (frontend_dist_path/games-start.js).
    void setGamesOrigin(std::string origin) { gamesOrigin_ = std::move(origin); }
    void setStartScriptPath(std::string path) { startScriptPath_ = std::move(path); }

    static constexpr int kTicketSeconds = 60;
    static constexpr size_t kMaxTickets = 1000;
    // Tests: a fixed clock.
    using Clock = std::chrono::steady_clock;
    void setClockForTesting(std::function<Clock::time_point()> now) { now_ = std::move(now); }
    void builds(RequestContext& ctx);
    void rebuild(RequestContext& ctx);
    void makeLive(RequestContext& ctx);
    void rollback(RequestContext& ctx);

private:
    void queue(RequestContext& ctx, const char* action, const std::string& commit);

    struct Ticket {
        int userId = 0;
        std::string role;
        std::string slug;
        std::string commit;
        std::string dataName;
        std::string builtAt;
        Clock::time_point expires;
    };

    GamesService& games_;
    AuthService& auth_;
    std::string gamesOrigin_;
    std::string startScriptPath_;
    std::unordered_map<std::string, Ticket> tickets_;  // event loop only
    std::function<Clock::time_point()> now_ = [] { return Clock::now(); };
};

} // namespace forge
