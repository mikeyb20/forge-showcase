#pragma once

#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <mutex>
#include <optional>
#include <string>

namespace forge {

// Game demo builds on disk (fix list 80). Forge only reads them; builds are made
// and switched by deploy/games/build-games.sh (user forge-build). Layout under
// games_path (written by the build script, see docs/games.md):
//   <slug>/manifest.json                the live build's manifest (missing = none yet)
//   <slug>/builds/<commit>/             checked builds: index.html, .js, .wasm, .data,
//                                       manifest.json (dot-folders = unfinished)
//   <slug>/status.json                  last build {at, ok, commit, step, log_tail, waiting}
//   requests/<id>.json                  admin requests; the only thing Forge writes
// No database: build state lives in these files.
class GamesService {
public:
    explicit GamesService(std::string gamesPath);

    // games_path empty = the feature is off and every route answers 404.
    bool enabled() const { return !gamesPath_.empty(); }

    // [a-z0-9][a-z0-9_-]{0,63}: the game repo's name, e.g. arcane_bastion.
    static bool isValidSlug(const std::string& slug);
    // 7-40 lowercase hex (the build script uses 12).
    static bool isValidCommit(const std::string& commit);
    // A plain file name inside one build folder: no '/', no "..", no leading dot.
    static bool isValidFileName(const std::string& name);

    // {games:[{slug,title,repo,live,waiting}], next_cursor:null}. A game shows
    // once it has a live or a waiting build. Never a hard error: an unreadable
    // game folder is skipped.
    SvcResult<JsonValue> listGames() const;

    // The live manifest of one game. NotFound when there is none.
    SvcResult<JsonValue> liveManifest(const std::string& slug) const;

    // Admin view: {live, waiting, builds[], last_build, requests[], next_cursor:null}.
    SvcResult<JsonValue> builds(const std::string& slug) const;

    // Queue an admin request for the build script. action = rebuild | make-live |
    // rollback; commit only for make-live. Returns {request:{...}}.
    // NotFound (no such game or build), Conflict (same action already pending,
    // nothing to roll back to), BadRequest, Internal (requests folder not writable).
    SvcResult<JsonValue> request(const std::string& slug, const std::string& action,
                                 const std::string& commit, int userId);

    // Absolute path of a file in a build folder, or "" when the names are unsafe,
    // the file is missing, or it resolves outside that build folder.
    std::string buildFilePath(const std::string& slug, const std::string& commit,
                              const std::string& file) const;

    static constexpr const char* kActionRebuild = "rebuild";
    static constexpr const char* kActionMakeLive = "make-live";
    static constexpr const char* kActionRollback = "rollback";
    static constexpr size_t kMaxLogTailBytes = 8 * 1024;
    static constexpr size_t kMaxRecentRequests = 10;

private:
    std::string gameDir(const std::string& slug) const;
    std::string requestsDir() const;
    std::optional<JsonValue> readManifest(const std::string& path, const std::string& slug,
                                          bool live) const;
    std::optional<JsonValue> waitingManifest(const std::string& slug,
                                             const std::optional<JsonValue>& status) const;
    JsonValue scanBuilds(const std::string& slug, const std::string& liveCommit) const;
    JsonValue requestsFor(const std::string& slug, const std::optional<JsonValue>& status) const;

    std::string gamesPath_;
    std::mutex requestMutex_;
};

} // namespace forge
