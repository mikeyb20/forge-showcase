#include "GitHubService.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"
#include "../util/Pending.h"

#include <nlohmann/json.hpp>
#include <algorithm>
#include <cctype>
#include <optional>

namespace forge {

GitHubService::GitHubService(const std::string& apiToken, int cacheTtlSeconds, HttpGetFn httpGet)
    : httpGet_(std::move(httpGet)), apiToken_(apiToken), cacheTtlSeconds_(cacheTtlSeconds) {
    // Audit A-8: the token is added per request (withAuth), never as a default
    // header, so project README/stats of a member's repo go out without it.
    if (!httpGet_) {
        httpGet_ = [this](const std::string& url,
                          const std::vector<std::pair<std::string, std::string>>& headers,
                          int timeoutSeconds) {
            std::lock_guard<std::mutex> lock(httpMutex_);
            return httpClient_.get(url, headers, timeoutSeconds);
        };
    }
}

bool GitHubService::parseGitHubUrl(const std::string& url, std::string& owner, std::string& repo) {
    // Match patterns:
    //   https://github.com/owner/repo
    //   https://github.com/owner/repo.git
    //   https://github.com/owner/repo/...
    //   http://github.com/owner/repo
    //   github.com/owner/repo
    std::string path = url;

    // Strip protocol
    auto protoEnd = path.find("://");
    if (protoEnd != std::string::npos) {
        path = path.substr(protoEnd + 3);
    }

    // Strip www. prefix
    if (path.substr(0, 4) == "www.") {
        path = path.substr(4);
    }

    // Must start with github.com/
    if (path.substr(0, 11) != "github.com/") {
        return false;
    }
    path = path.substr(11);

    // Remove trailing slash
    while (!path.empty() && path.back() == '/') {
        path.pop_back();
    }

    // Split into segments
    auto slashPos = path.find('/');
    if (slashPos == std::string::npos || slashPos == 0) {
        return false;
    }

    owner = path.substr(0, slashPos);
    std::string rest = path.substr(slashPos + 1);

    // Take only the repo name (up to next slash or end)
    auto nextSlash = rest.find('/');
    if (nextSlash != std::string::npos) {
        repo = rest.substr(0, nextSlash);
    } else {
        repo = rest;
    }

    // Strip .git suffix
    if (repo.size() > 4 && repo.substr(repo.size() - 4) == ".git") {
        repo = repo.substr(0, repo.size() - 4);
    }

    return !owner.empty() && !repo.empty();
}

GitHubService::Headers GitHubService::withAuth(Headers headers, bool useToken) const {
    if (useToken && !apiToken_.empty()) headers.emplace_back("Authorization", "Bearer " + apiToken_);
    return headers;
}

std::string GitHubService::cacheKeyFor(const std::string& owner, const std::string& repo,
                                       bool useToken) {
    // A copy fetched with the token never answers a request that may not use it.
    return (useToken ? "" : "anon|") + owner + "/" + repo;
}

SvcResult<ReadmeResult> GitHubService::fetchReadme(const std::string& githubUrl, bool useToken) {
    if (githubUrl.empty()) {
        return SvcResult<ReadmeResult>::err(ServiceError::internal("No GitHub URL provided"));
    }

    std::string owner, repo;
    if (!parseGitHubUrl(githubUrl, owner, repo)) {
        return SvcResult<ReadmeResult>::err(ServiceError::internal("Invalid GitHub URL"));
    }

    std::string cacheKey = cacheKeyFor(owner, repo, useToken);

    // Check cache
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto it = cache_.find(cacheKey);
        if (it != cache_.end() && it->second.hasReadme && now() < it->second.readmeExpiresAt) {
            ReadmeResult result;
            result.markdown = it->second.readmeMarkdown;
            result.cached = true;
            return SvcResult<ReadmeResult>::ok(std::move(result));
        }
    }

    // Fetch from GitHub API
    std::string apiUrl = apiUrl_ + "/repos/" + owner + "/" + repo + "/readme";
    auto headers = withAuth({{"Accept", "application/vnd.github.raw+json"}}, useToken);

    auto response = httpGet_(apiUrl, headers, kDefaultTimeoutSeconds);

    if (response.statusCode == 403) {
        return SvcResult<ReadmeResult>::err(ServiceError::tooManyRequests("GitHub API rate limited"));
    }
    if (response.statusCode == 404) {
        return SvcResult<ReadmeResult>::err(ServiceError::notFound("README not found"));
    }
    if (response.statusCode == 0 || response.statusCode >= 500) {
        return SvcResult<ReadmeResult>::err(ServiceError::badGateway("Failed to fetch README from GitHub"));
    }
    if (response.statusCode != 200) {
        return SvcResult<ReadmeResult>::err(ServiceError::badGateway("GitHub API error: " + std::to_string(response.statusCode)));
    }

    // Cache the result
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto& entry = cache_[cacheKey];
        entry.readmeMarkdown = response.body;
        entry.hasReadme = true;
        entry.readmeExpiresAt = now() + std::chrono::seconds(cacheTtlSeconds_);
    }

    ReadmeResult result;
    result.markdown = response.body;
    result.cached = false;

    Logger::debug("general", "Fetched README from GitHub",
                  {{"repo", cacheKey}});

    return SvcResult<ReadmeResult>::ok(std::move(result));
}

namespace {

JsonValue readmeOut(const std::string& markdown, bool cached, bool stale) {
    JsonValue j = JsonValue::object();
    j["markdown"] = markdown;
    j["cached"] = cached;
    j["stale"] = stale;
    return j;
}

JsonValue statsOut(const RepoStats& s, bool cached, bool stale) {
    JsonValue j = JsonValue::object();
    j["stars"] = s.stars;
    j["language"] = s.language;
    j["description"] = s.description;
    j["cached"] = cached;
    j["stale"] = stale;
    return j;
}

} // namespace

SvcResult<JsonValue> GitHubService::readmeJson(const std::string& githubUrl, bool useToken) {
    return serveOrQueue(Part::Readme, githubUrl, useToken);
}

SvcResult<JsonValue> GitHubService::repoStatsJson(const std::string& githubUrl, bool useToken) {
    return serveOrQueue(Part::Stats, githubUrl, useToken);
}

SvcResult<JsonValue> GitHubService::serveOrQueue(Part part, const std::string& githubUrl,
                                                 bool useToken) {
    using Res = SvcResult<JsonValue>;
    const bool readme = part == Part::Readme;
    if (!worker_) {
        if (readme) {
            auto r = fetchReadme(githubUrl, useToken);
            if (r.isErr()) return Res::err(r.error());
            return Res::ok(readmeOut(r.value().markdown, r.value().cached, false));
        }
        auto r = fetchRepoStats(githubUrl, useToken);
        if (r.isErr()) return Res::err(r.error());
        return Res::ok(statsOut(r.value(), r.value().cached, false));
    }

    std::string owner, repo;
    if (githubUrl.empty() || !parseGitHubUrl(githubUrl, owner, repo)) {
        return Res::err(ServiceError::internal(githubUrl.empty() ? "No GitHub URL provided"
                                                                 : "Invalid GitHub URL"));
    }
    const std::string cacheKey = cacheKeyFor(owner, repo, useToken);
    const std::string failKey = (readme ? "readme|" : "stats|") + cacheKey;

    std::optional<JsonValue> stale;
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        const auto t = now();
        auto it = cache_.find(cacheKey);
        if (it != cache_.end()) {
            const CacheEntry& e = it->second;
            if (readme && e.hasReadme) {
                if (t < e.readmeExpiresAt) return Res::ok(readmeOut(e.readmeMarkdown, true, false));
                stale = readmeOut(e.readmeMarkdown, true, true);
            } else if (!readme && e.hasStats) {
                if (t < e.statsExpiresAt) return Res::ok(statsOut(e.stats, true, false));
                stale = statsOut(e.stats, true, true);
            }
        }
        // A fetch that just failed is not retried at every page view.
        auto f = failures_.find(failKey);
        if (f != failures_.end() && t < f->second.until) {
            if (stale) return Res::ok(std::move(*stale));
            return Res::err(f->second.error);
        }
    }

    const auto submitted = worker_->submit("github-" + failKey, [this, readme, githubUrl, failKey, useToken] {
        std::optional<ServiceError> error;
        if (readme) {
            auto r = fetchReadme(githubUrl, useToken);
            if (r.isErr()) error = r.error();
        } else {
            auto r = fetchRepoStats(githubUrl, useToken);
            if (r.isErr()) error = r.error();
        }
        std::lock_guard<std::mutex> lock(cacheMutex_);
        if (error) {
            failures_[failKey] = Failure{*error, now() + std::chrono::seconds(kFailureRetrySeconds)};
        } else {
            failures_.erase(failKey);
        }
    });
    if (stale) return Res::ok(std::move(*stale));
    if (submitted == BackgroundWorker::Submit::Full || submitted == BackgroundWorker::Submit::Stopped) {
        return Res::err(ServiceError::serviceUnavailable("Forge is busy; try again in a moment"));
    }
    return Res::ok(pendingJson("fetching"));
}

SvcResult<RepoStats> GitHubService::fetchRepoStats(const std::string& githubUrl, bool useToken) {
    if (githubUrl.empty()) {
        return SvcResult<RepoStats>::err(ServiceError::internal("No GitHub URL provided"));
    }

    std::string owner, repo;
    if (!parseGitHubUrl(githubUrl, owner, repo)) {
        return SvcResult<RepoStats>::err(ServiceError::internal("Invalid GitHub URL"));
    }

    std::string cacheKey = cacheKeyFor(owner, repo, useToken);

    // Check cache
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto it = cache_.find(cacheKey);
        if (it != cache_.end() && it->second.hasStats && now() < it->second.statsExpiresAt) {
            RepoStats result = it->second.stats;
            result.cached = true;
            return SvcResult<RepoStats>::ok(std::move(result));
        }
    }

    // Fetch from GitHub API
    std::string apiUrl = apiUrl_ + "/repos/" + owner + "/" + repo;
    auto headers = withAuth({{"Accept", "application/vnd.github+json"}}, useToken);

    auto response = httpGet_(apiUrl, headers, kDefaultTimeoutSeconds);

    if (response.statusCode == 403) {
        return SvcResult<RepoStats>::err(ServiceError::tooManyRequests("GitHub API rate limited"));
    }
    if (response.statusCode == 404) {
        return SvcResult<RepoStats>::err(ServiceError::notFound("Repository not found"));
    }
    if (response.statusCode == 0 || response.statusCode >= 500) {
        return SvcResult<RepoStats>::err(ServiceError::badGateway("Failed to fetch repo stats from GitHub"));
    }
    if (response.statusCode != 200) {
        return SvcResult<RepoStats>::err(ServiceError::badGateway("GitHub API error: " + std::to_string(response.statusCode)));
    }

    // Parse JSON response
    RepoStats stats;
    try {
        auto j = nlohmann::json::parse(response.body);
        if (j.contains("stargazers_count") && j["stargazers_count"].is_number()) {
            stats.stars = j["stargazers_count"].get<int>();
        }
        if (j.contains("language") && j["language"].is_string()) {
            stats.language = j["language"].get<std::string>();
        }
        if (j.contains("description") && j["description"].is_string()) {
            stats.description = j["description"].get<std::string>();
        }
    } catch (const std::exception& e) {
        return SvcResult<RepoStats>::err(ServiceError::internal("Failed to parse GitHub response"));
    }

    // Cache the result
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto& entry = cache_[cacheKey];
        entry.stats = stats;
        entry.hasStats = true;
        entry.statsExpiresAt = now() + std::chrono::seconds(cacheTtlSeconds_);
    }

    stats.cached = false;

    Logger::debug("general", "Fetched repo stats from GitHub",
                  {{"repo", cacheKey}, {"stars", stats.stars}});

    return SvcResult<RepoStats>::ok(std::move(stats));
}

// ─── Automation import ───────────────────────────────────────

namespace {

bool isSafeRepoName(const std::string& repo) {
    auto slash = repo.find('/');
    if (slash == std::string::npos || slash == 0 || slash + 1 >= repo.size() ||
        repo.find('/', slash + 1) != std::string::npos) {
        return false;
    }
    for (char c : repo) {
        if (!(std::isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_' || c == '.' ||
              c == '/')) {
            return false;
        }
    }
    return repo.find("..") == std::string::npos;
}

bool isSafeRef(const std::string& ref) {
    if (ref.empty() || ref.find("..") != std::string::npos) return false;
    for (char c : ref) {
        if (!(std::isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_' || c == '.' ||
              c == '/')) {
            return false;
        }
    }
    return true;
}

// Path segments may hold letters, digits and - _ . only; no "..", no empty segment.
bool isSafeRepoPath(const std::string& path) {
    if (path.empty() || path.front() == '/' || path.back() == '/' ||
        path.find("..") != std::string::npos || path.find("//") != std::string::npos) {
        return false;
    }
    for (char c : path) {
        if (!(std::isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_' || c == '.' ||
              c == '/')) {
            return false;
        }
    }
    return true;
}

// Plain words for the admin: what failed, and what to check.
ServiceError importStatusError(const HttpClientResponse& r, const std::string& what,
                               const std::string& repo) {
    const std::string where = " (" + what + ")";
    switch (r.statusCode) {
    case 0:
        return ServiceError::badGateway("GitHub unreachable" + where);
    case 401:
        return ServiceError::badGateway(
            "GitHub refused the token (401)" + where +
            ": check FORGE_GITHUB_TOKEN in /etc/forge/forge.env is set and not expired");
    case 403: {
        auto it = r.headers.find("x-ratelimit-remaining");
        if (it != r.headers.end() && it->second == "0") {
            return ServiceError::tooManyRequests("GitHub rate limit reached" + where);
        }
        return ServiceError::badGateway("GitHub denied access (403)" + where +
                                        ": the token needs Contents read on " + repo);
    }
    case 404:
        // GitHub also answers 404 when the token cannot see a private repo.
        return ServiceError::badGateway("GitHub returned 404" + where + ": check that " + repo +
                                        " and the branch exist and the token can read the repo");
    case 429:
        return ServiceError::tooManyRequests("GitHub rate limit reached" + where);
    default:
        return ServiceError::badGateway("GitHub error " + std::to_string(r.statusCode) + where);
    }
}

} // namespace

SvcResult<RepoTree> GitHubService::listTree(const std::string& repo, const std::string& ref,
                                            int timeoutSeconds) {
    if (!isSafeRepoName(repo) || !isSafeRef(ref)) {
        return SvcResult<RepoTree>::err(ServiceError::badRequest("Invalid repo or branch"));
    }
    auto r = httpGet_(apiUrl_ + "/repos/" + repo + "/git/trees/" + ref +
                          "?recursive=1",
                      withAuth({{"Accept", "application/vnd.github+json"}}, true), timeoutSeconds);
    if (r.statusCode != 200) {
        return SvcResult<RepoTree>::err(importStatusError(r, "listing " + repo, repo));
    }
    RepoTree tree;
    try {
        auto j = nlohmann::json::parse(r.body);
        tree.sha = j.value("sha", "");
        tree.truncated = j.value("truncated", false);
        if (!j.contains("tree") || !j["tree"].is_array()) {
            return SvcResult<RepoTree>::err(
                ServiceError::badGateway("GitHub tree reply has no tree (listing " + repo + ")"));
        }
        for (const auto& e : j["tree"]) {
            if (!e.is_object()) continue;
            RepoTreeEntry entry;
            entry.path = e.value("path", "");
            entry.type = e.value("type", "");
            entry.sha = e.value("sha", "");
            if (e.contains("size") && e["size"].is_number_integer()) {
                entry.size = e["size"].get<int64_t>();
            }
            if (entry.path.empty() || entry.sha.empty()) continue;
            tree.entries.push_back(std::move(entry));
        }
    } catch (const std::exception&) {
        return SvcResult<RepoTree>::err(
            ServiceError::badGateway("GitHub tree reply unreadable (listing " + repo + ")"));
    }
    return SvcResult<RepoTree>::ok(std::move(tree));
}

SvcResult<std::string> GitHubService::fetchFileRaw(const std::string& repo,
                                                   const std::string& path,
                                                   const std::string& ref,
                                                   int timeoutSeconds) {
    if (!isSafeRepoName(repo) || !isSafeRef(ref) || !isSafeRepoPath(path)) {
        return SvcResult<std::string>::err(ServiceError::badRequest("Invalid repo, path or branch"));
    }
    auto r = httpGet_(apiUrl_ + "/repos/" + repo + "/contents/" + path +
                          "?ref=" + ref,
                      withAuth({{"Accept", "application/vnd.github.raw+json"}}, true),
                      timeoutSeconds);
    if (r.statusCode != 200) {
        return SvcResult<std::string>::err(importStatusError(r, "reading " + path, repo));
    }
    return SvcResult<std::string>::ok(std::move(r.body));
}

// ─── Add from GitHub (F-21) ──────────────────────────────────

namespace {

// AC-85: every failure says what happened and names the token setting.
ServiceError repoLookupError(const HttpClientResponse& r, const std::string& repo) {
    const std::string token = "FORGE_GITHUB_TOKEN (github_api_token)";
    switch (r.statusCode) {
    case 0:
        return ServiceError::badGateway("GitHub unreachable while looking up " + repo +
                                        ": nothing was added. Check the network, then " + token);
    case 401:
        return ServiceError::badGateway("GitHub refused the token (401): check " + token +
                                        " in /etc/forge/forge.env is set and not expired");
    case 403: {
        auto it = r.headers.find("x-ratelimit-remaining");
        if (it != r.headers.end() && it->second == "0") {
            return ServiceError::tooManyRequests("GitHub rate limit reached (looking up " + repo +
                                                 ")");
        }
        return ServiceError::badGateway("GitHub denied access (403) to " + repo + ": " + token +
                                        " needs Metadata read on all repositories");
    }
    case 404:
        // GitHub also answers 404 when the token cannot see a private repo.
        return ServiceError::notFound("No repo " + repo + " that " + token +
                                      " can read: check the name, and that the token covers "
                                      "all repositories");
    case 429:
        return ServiceError::tooManyRequests("GitHub rate limit reached (looking up " + repo + ")");
    default:
        return ServiceError::badGateway("GitHub error " + std::to_string(r.statusCode) +
                                        " looking up " + repo + " (token: " + token + ")");
    }
}

std::string jsonString(const nlohmann::json& j, const char* key) {
    auto it = j.find(key);
    return it != j.end() && it->is_string() ? it->get<std::string>() : std::string();
}

} // namespace

SvcResult<GithubRepo> GitHubService::fetchRepo(const std::string& owner, const std::string& name,
                                               int timeoutSeconds) {
    const std::string repo = owner + "/" + name;
    if (owner.empty() || name.empty() || !isSafeRepoName(repo)) {
        return SvcResult<GithubRepo>::err(
            ServiceError::badRequest("Type a repo name as name or owner/name"));
    }
    auto r = httpGet_(apiUrl_ + "/repos/" + repo,
                      withAuth({{"Accept", "application/vnd.github+json"}}, true), timeoutSeconds);
    if (r.statusCode != 200) {
        return SvcResult<GithubRepo>::err(repoLookupError(r, repo));
    }
    GithubRepo out;
    try {
        auto j = nlohmann::json::parse(r.body);
        if (!j.is_object()) {
            return SvcResult<GithubRepo>::err(
                ServiceError::badGateway("GitHub reply for " + repo + " unreadable"));
        }
        out.fullName = jsonString(j, "full_name");
        out.name = jsonString(j, "name");
        out.description = jsonString(j, "description");
        auto priv = j.find("private");
        out.isPrivate = priv != j.end() && priv->is_boolean() && priv->get<bool>();
        out.pushedAt = jsonString(j, "pushed_at");
        out.htmlUrl = jsonString(j, "html_url");
    } catch (const std::exception&) {
        return SvcResult<GithubRepo>::err(
            ServiceError::badGateway("GitHub reply for " + repo + " unreadable"));
    }
    if (out.fullName.empty() || out.name.empty() ||
        out.htmlUrl.rfind("https://github.com/", 0) != 0) {
        return SvcResult<GithubRepo>::err(
            ServiceError::badGateway("GitHub reply for " + repo + " is missing its name or link"));
    }
    return SvcResult<GithubRepo>::ok(std::move(out));
}

SvcResult<std::vector<RepoCommit>> GitHubService::fetchRecentCommits(const std::string& owner,
                                                                    const std::string& name,
                                                                    int count, int timeoutSeconds,
                                                                    bool useToken) {
    using Res = SvcResult<std::vector<RepoCommit>>;
    const std::string repo = owner + "/" + name;
    if (owner.empty() || name.empty() || !isSafeRepoName(repo)) {
        return Res::err(ServiceError::badRequest("Invalid repo name"));
    }
    count = std::clamp(count, 1, 20);
    auto r = httpGet_(apiUrl_ + "/repos/" + repo + "/commits?per_page=" + std::to_string(count),
                      withAuth({{"Accept", "application/vnd.github+json"}}, useToken),
                      timeoutSeconds);
    // 409: "Git Repository is empty".
    if (r.statusCode == 409) return Res::ok({});
    if (r.statusCode != 200) return Res::err(repoLookupError(r, repo));
    std::vector<RepoCommit> out;
    try {
        auto j = nlohmann::json::parse(r.body);
        if (!j.is_array()) {
            return Res::err(ServiceError::badGateway("GitHub commit list for " + repo + " unreadable"));
        }
        for (const auto& c : j) {
            if (!c.is_object() || out.size() >= static_cast<size_t>(count)) continue;
            RepoCommit rc;
            rc.sha = jsonString(c, "sha");
            rc.htmlUrl = jsonString(c, "html_url");
            if (rc.sha.empty() || rc.htmlUrl.rfind("https://github.com/", 0) != 0) continue;
            auto commit = c.find("commit");
            if (commit != c.end() && commit->is_object()) {
                std::string msg = jsonString(*commit, "message");
                auto nl = msg.find('\n');
                rc.message = nl == std::string::npos ? msg : msg.substr(0, nl);
                if (!rc.message.empty() && rc.message.back() == '\r') rc.message.pop_back();
                for (const char* who : {"committer", "author"}) {
                    auto w = commit->find(who);
                    if (w != commit->end() && w->is_object()) {
                        if (rc.date.empty()) rc.date = jsonString(*w, "date");
                        if (rc.author.empty() && std::string(who) == "author") {
                            rc.author = jsonString(*w, "name");
                        }
                    }
                }
            }
            auto login = c.find("author");
            if (login != c.end() && login->is_object()) {
                const std::string l = jsonString(*login, "login");
                if (!l.empty()) rc.author = l;
            }
            out.push_back(std::move(rc));
        }
    } catch (const std::exception&) {
        return Res::err(ServiceError::badGateway("GitHub commit list for " + repo + " unreadable"));
    }
    return Res::ok(std::move(out));
}

} // namespace forge
