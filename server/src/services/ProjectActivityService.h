#pragma once

#include "GitHubService.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace forge {

class AutomationStateService;
class BackgroundWorker;
class ProjectService;

// "Where it's at" for one project page (fix-list item 42): the newest commits of the
// project's GitHub repo, plus, for the automation owner, that repo's note and next step
// from the automation repo's state/project-notes.json. Owner of the project only, since
// a private repo's commit messages must not reach anyone the project is shared with.
//
// GitHub is asked on the background worker only (items 26-28): a first read answers
// pending (202) and the client asks again; later reads serve the cached copy, and an
// expired copy is served (stale) while a refresh is queued.
class ProjectActivityService {
public:
    static constexpr int kCommitCount = 5;
    static constexpr int kCacheTtlSeconds = 10 * 60;
    static constexpr int kFailureRetrySeconds = 60;
    static constexpr int kHttpTimeoutSeconds = 5;

    using Clock = std::function<std::chrono::steady_clock::time_point()>;

    // automation may be null (automation_repo not set): no notes then.
    ProjectActivityService(ProjectService& projects, GitHubService& github,
                           AutomationStateService* automation, Clock clock = nullptr);

    // Unset (tests), GitHub is asked on the caller's thread.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }

    // GET /api/v1/projects/:id/activity:
    // {repo: "owner/name"|null,
    //  commits: [{sha, message, date, author, url}]|null (null: no GitHub link or error),
    //  commits_error: string|null, commits_stale: bool,
    //  note: {name, note, next_step, updated_at, status, maturity|null}|null,
    //  note_error: string|null}
    // or pendingJson() while either part is still being fetched.
    // NotFound / Forbidden as for the project itself; Forbidden for a non-owner.
    SvcResult<JsonValue> getActivity(int userId, int projectId);

private:
    struct CommitsEntry {
        std::optional<SvcResult<std::vector<RepoCommit>>> result;  // empty while fetching
        std::chrono::steady_clock::time_point expiresAt;
        bool refreshing = false;
    };

    // ok(commits), ok(nullopt) = queued, err = the last fetch failed.
    // `stale` is set when an expired copy is served while a refresh runs.
    SvcResult<std::optional<std::vector<RepoCommit>>> readCommits(const std::string& owner,
                                                                  const std::string& name,
                                                                  bool useToken, bool& stale);
    void store(const std::string& key, SvcResult<std::vector<RepoCommit>> r);

    ProjectService& projects_;
    GitHubService& github_;
    AutomationStateService* automation_;
    Clock clock_;
    BackgroundWorker* worker_ = nullptr;
    std::mutex mutex_;
    std::unordered_map<std::string, CommitsEntry> cache_;  // "owner/name" lower case
};

} // namespace forge
