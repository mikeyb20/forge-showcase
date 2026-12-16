#pragma once

#include "../util/HttpClient.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <cstdint>
#include <functional>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace forge {

struct ReadmeResult {
    std::string markdown;
    bool cached = false;
};

struct RepoStats {
    int stars = 0;
    std::string language;
    std::string description;
    bool cached = false;
};

// One blob or tree in a repository listing (Git Trees API).
struct RepoTreeEntry {
    std::string path;   // relative to the repo root, e.g. "outputs/brief-2026-12-07.md"
    std::string type;   // "blob" or "tree"
    std::string sha;
    int64_t size = 0;   // blobs only
};

struct RepoTree {
    std::string sha;    // root tree SHA
    bool truncated = false;
    std::vector<RepoTreeEntry> entries;
};

// One repository as GET /repos/{owner}/{name} describes it (F-21, D-46).
struct GithubRepo {
    std::string fullName;     // "owner/name" as GitHub spells it
    std::string name;
    std::string description;  // empty when the repo has none
    bool isPrivate = false;
    std::string pushedAt;     // RFC 3339; empty when never pushed
    std::string htmlUrl;      // https://github.com/owner/name
};

// One commit on a repository's default branch (fix-list item 42, project activity).
struct RepoCommit {
    std::string sha;      // full SHA
    std::string message;  // first line only
    std::string date;     // committer date, RFC 3339
    std::string author;   // GitHub login, else the commit's author name
    std::string htmlUrl;  // https://github.com/owner/name/commit/sha
};

class BackgroundWorker;

class GitHubService {
public:
    // Sends a GET to the GitHub API with a timeout in seconds. Tests pass one
    // to fake GitHub's replies.
    using HttpGetFn = std::function<HttpClientResponse(
        const std::string& url, const std::vector<std::pair<std::string, std::string>>& headers,
        int timeoutSeconds)>;
    static constexpr int kDefaultTimeoutSeconds = 10;
    static constexpr const char* kDefaultApiUrl = "https://api.github.com";

    // config github_api_url: only for tests and benchmarks (a local stand-in for GitHub).
    // No trailing slash. Set before any request.
    void setApiUrl(std::string url) { apiUrl_ = std::move(url); }

    explicit GitHubService(const std::string& apiToken = "", int cacheTtlSeconds = 3600,
                           HttpGetFn httpGet = nullptr);

    // NotFound (GitHub answered 404: README or repository not found),
    // TooManyRequests (GitHub rate limit), BadGateway (GitHub unreachable or
    // unexpected status), Internal otherwise: bad/missing URL, unparseable reply.
    // These ask GitHub on the caller's thread when the cached copy is missing or expired.
    // Audit A-8: useToken = false asks GitHub without the server's token (a project whose
    // owner is not an admin), so a member can't read a private repo the token can see.
    // Copies fetched with and without the token are cached apart.
    SvcResult<ReadmeResult> fetchReadme(const std::string& githubUrl, bool useToken = true);
    SvcResult<RepoStats> fetchRepoStats(const std::string& githubUrl, bool useToken = true);

    // Fix list 32: the Projects page's README and repo stats without waiting on GitHub.
    // With a worker set, GitHub is asked only there: a cache miss answers pendingJson()
    // (the route says 202 and the client asks again), an expired copy is served with
    // "stale": true while one refresh is queued, and a failed fetch is said for
    // kFailureRetrySeconds before GitHub is asked again. Without a worker (tests) these
    // fetch on the caller's thread, as before.
    //   readme: {markdown, cached, stale}   stats: {stars, language, description, cached, stale}
    static constexpr int kFailureRetrySeconds = 60;
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }
    SvcResult<JsonValue> readmeJson(const std::string& githubUrl, bool useToken = true);
    SvcResult<JsonValue> repoStatsJson(const std::string& githubUrl, bool useToken = true);

    // Tests: move the cache clock.
    using Clock = std::function<std::chrono::steady_clock::time_point()>;
    void setClock(Clock clock) { clock_ = std::move(clock); }

    // Automation import (docs/spec/03-technical.md, "Automation import"). Never
    // cached. Every failure is BadGateway with a message that names the cause
    // (bad token, no access, not found, unreachable), except TooManyRequests for
    // a GitHub rate limit. `repo` is "owner/name".
    SvcResult<RepoTree> listTree(const std::string& repo, const std::string& ref,
                                 int timeoutSeconds = kDefaultTimeoutSeconds);
    SvcResult<std::string> fetchFileRaw(const std::string& repo, const std::string& path,
                                        const std::string& ref,
                                        int timeoutSeconds = kDefaultTimeoutSeconds);

    // Add from GitHub (F-21, D-46): one named repo, never a list. Not cached.
    // NotFound when GitHub answers 404 (no such repo, or the token cannot see
    // it); BadGateway naming the token setting when GitHub is unreachable or
    // refuses the token; TooManyRequests for a rate limit; BadRequest for a
    // name that is not owner/name.
    SvcResult<GithubRepo> fetchRepo(const std::string& owner, const std::string& name,
                                    int timeoutSeconds = kDefaultTimeoutSeconds);

    // github.com/owner/repo links (http or https, .git, trailing path) -> owner, repo.
    static bool parseGitHubUrl(const std::string& url, std::string& owner, std::string& repo);

    // Item 42: the newest `count` (1-20) commits on the default branch, newest first.
    // Not cached (ProjectActivityService caches). Errors as fetchRepo; 409 (empty
    // repo) is ok with no commits.
    SvcResult<std::vector<RepoCommit>> fetchRecentCommits(const std::string& owner,
                                                          const std::string& name, int count,
                                                          int timeoutSeconds = kDefaultTimeoutSeconds,
                                                          bool useToken = true);

private:
    using Headers = std::vector<std::pair<std::string, std::string>>;
    Headers withAuth(Headers headers, bool useToken) const;
    static std::string cacheKeyFor(const std::string& owner, const std::string& repo, bool useToken);
    // README and stats expire on their own (a README fetch must not make old stats
    // look fresh). Entries are kept after they expire, so the copy can be served stale.
    struct CacheEntry {
        std::string readmeMarkdown;
        RepoStats stats;
        std::chrono::steady_clock::time_point readmeExpiresAt;
        std::chrono::steady_clock::time_point statsExpiresAt;
        bool hasReadme = false;
        bool hasStats = false;
    };
    struct Failure {
        ServiceError error;
        std::chrono::steady_clock::time_point until;
    };
    enum class Part { Readme, Stats };
    SvcResult<JsonValue> serveOrQueue(Part part, const std::string& githubUrl, bool useToken);
    std::chrono::steady_clock::time_point now() const {
        return clock_ ? clock_() : std::chrono::steady_clock::now();
    }

    HttpClient httpClient_;
    // The default httpGet_ shares one curl handle, and the importer calls it from
    // the scheduler worker while README fetches run on the event loop.
    std::mutex httpMutex_;
    HttpGetFn httpGet_;
    std::string apiToken_;
    std::string apiUrl_ = kDefaultApiUrl;
    int cacheTtlSeconds_;
    mutable std::mutex cacheMutex_;
    std::unordered_map<std::string, CacheEntry> cache_;
    std::unordered_map<std::string, Failure> failures_;  // "readme|owner/repo", guarded by cacheMutex_
    BackgroundWorker* worker_ = nullptr;
    Clock clock_;
};

} // namespace forge
