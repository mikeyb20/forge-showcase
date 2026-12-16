#pragma once

#include "../util/Json.h"
#include "../util/ServiceError.h"
#include "GitHubService.h"

#include <chrono>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>

namespace forge {

class BackgroundWorker;
class Database;
class ProjectService;

// Add a project from GitHub by naming the repo (F-21, D-46, D-51). Looks up
// exactly one named repo; never lists repos and never calls a search endpoint.
// importRepo() is called only by the admin endpoint (AC-83).
class GithubImportService {
public:
    // Item 28: GitHub lookups run on the background worker; keep them short anyway.
    static constexpr int kHttpTimeoutSeconds = 5;
    // A finished lookup is reused this long (the preview's lookup serves the Add press).
    static constexpr int kResultKeepSeconds = 60;
    static constexpr size_t kMaxNameLength = 200;

    // defaultOwner: config key github_default_owner, used when the typed name
    // has no "owner/". Empty means the owner must be typed.
    GithubImportService(Database& db, GitHubService& github, ProjectService& projects,
                        std::string defaultOwner);

    // Item 28: GitHub calls run on this worker (AppContext's "upstream" one). With it set,
    // lookup() and importRepo() return pendingJson(state) (util/Pending.h) while GitHub is
    // being asked; the client calls again with the same name. Unset (tests, tools), they
    // ask GitHub on the caller's thread as before.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }

    // GET /api/v1/admin/github/repo?name=: {full_name, name, description,
    // private, pushed_at, html_url, already_imported} for one repo, or pending with
    // state "looking_up".
    SvcResult<JsonValue> lookup(const std::string& name);

    // POST /api/v1/admin/github/repo/import: looks the repo up again (or reuses a lookup
    // from the last kResultKeepSeconds), then creates one private, not-featured, active
    // project owned by userId (AC-81), or pending with state "fetching". Conflict when a
    // project already has that GitHub link (AC-82).
    SvcResult<JsonValue> importRepo(int userId, const std::string& fullName);

    // "name" or "owner/name" (surrounding spaces ignored) -> {owner, name};
    // a bare name takes defaultOwner.
    static SvcResult<std::pair<std::string, std::string>> resolveName(
        const std::string& typed, const std::string& defaultOwner);

private:
    struct Lookup {
        std::optional<SvcResult<GithubRepo>> result;  // empty while the worker asks GitHub
        std::chrono::steady_clock::time_point doneAt;
    };

    SvcResult<GithubRepo> fetch(const std::string& typed);
    // The worker's answer for `typed`: ok(repo), ok(nullopt) = asked, call again, or err.
    SvcResult<std::optional<GithubRepo>> fetchQueued(const std::string& typed);
    bool alreadyImported(const std::string& fullName);

    Database& db_;
    GitHubService& github_;
    ProjectService& projects_;
    std::string defaultOwner_;
    // One check-then-create at a time, so two presses never make two projects.
    std::mutex importMutex_;
    BackgroundWorker* worker_ = nullptr;
    std::mutex lookupsMutex_;
    std::unordered_map<std::string, Lookup> lookups_;  // "owner/name" lower case
};

} // namespace forge
