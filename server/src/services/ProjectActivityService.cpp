#include "ProjectActivityService.h"
#include "AutomationStateService.h"
#include "ProjectService.h"
#include "../util/BackgroundWorker.h"
#include "../util/Pending.h"
#include "../util/StringUtil.h"

#include <utility>

namespace forge {

namespace {

JsonValue commitJson(const RepoCommit& c) {
    JsonValue j = JsonValue::object();
    j["sha"] = c.sha;
    j["message"] = c.message;
    j["date"] = c.date.empty() ? JsonValue(nullptr) : JsonValue(c.date);
    j["author"] = c.author.empty() ? JsonValue(nullptr) : JsonValue(c.author);
    j["url"] = c.htmlUrl;
    return j;
}

} // namespace

ProjectActivityService::ProjectActivityService(ProjectService& projects, GitHubService& github,
                                               AutomationStateService* automation, Clock clock)
    : projects_(projects),
      github_(github),
      automation_(automation),
      clock_(clock ? std::move(clock) : Clock([] { return std::chrono::steady_clock::now(); })) {}

void ProjectActivityService::store(const std::string& key, SvcResult<std::vector<RepoCommit>> r) {
    std::lock_guard<std::mutex> lock(mutex_);
    auto& e = cache_[key];
    e.refreshing = false;
    if (r.isErr() && e.result && e.result->isOk()) {
        // Keep the last good copy; try again after a short wait.
        e.expiresAt = clock_() + std::chrono::seconds(kFailureRetrySeconds);
        return;
    }
    const int ttl = r.isOk() ? kCacheTtlSeconds : kFailureRetrySeconds;
    e.result = std::move(r);
    e.expiresAt = clock_() + std::chrono::seconds(ttl);
}

SvcResult<std::optional<std::vector<RepoCommit>>> ProjectActivityService::readCommits(
    const std::string& owner, const std::string& name, bool useToken, bool& stale) {
    using R = SvcResult<std::optional<std::vector<RepoCommit>>>;
    stale = false;
    // Audit A-8: commits fetched with the token are kept apart from the rest.
    const std::string key = (useToken ? "" : "anon|") + StringUtil::toLower(owner + "/" + name);

    if (!worker_) {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            auto it = cache_.find(key);
            if (it != cache_.end() && it->second.result && clock_() < it->second.expiresAt) {
                if (it->second.result->isErr()) return R::err(it->second.result->error());
                return R::ok(it->second.result->value());
            }
        }
        store(key, github_.fetchRecentCommits(owner, name, kCommitCount, kHttpTimeoutSeconds,
                                              useToken));
    }

    bool queue = false;
    R out = R::ok(std::nullopt);
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto& e = cache_[key];
        const bool expired = !e.result || clock_() >= e.expiresAt;
        if (expired && !e.refreshing && worker_) {
            e.refreshing = true;
            queue = true;
        }
        if (e.result) {
            if (e.result->isErr()) {
                // An expired error is asked again (pending); a fresh one is said.
                if (!expired || !worker_) out = R::err(e.result->error());
            } else {
                out = R::ok(e.result->value());
                stale = expired;
            }
        }
    }
    if (queue) {
        const auto submitted = worker_->submit(
            "project-commits|" + key, [this, key, owner, name, useToken] {
                store(key, github_.fetchRecentCommits(owner, name, kCommitCount,
                                                      kHttpTimeoutSeconds, useToken));
            });
        if (submitted == BackgroundWorker::Submit::Full ||
            submitted == BackgroundWorker::Submit::Stopped) {
            std::lock_guard<std::mutex> lock(mutex_);
            cache_[key].refreshing = false;
            if (out.isOk() && !out.value()) {
                return R::err(ServiceError::serviceUnavailable("Forge is busy; try again in a moment"));
            }
        }
    }
    return out;
}

SvcResult<JsonValue> ProjectActivityService::getActivity(int userId, int projectId) {
    using Res = SvcResult<JsonValue>;
    auto project = projects_.getProject(userId, projectId);
    if (project.isErr()) return Res::err(project.error());
    const JsonValue& p = project.value();
    auto ownerIt = p.find("owner_id");
    if (ownerIt == p.end() || !ownerIt->is_number_integer() || ownerIt->get<int>() != userId) {
        return Res::err(ServiceError::forbidden("Only the project's owner can see its activity"));
    }

    std::string owner, name;
    auto gh = p.find("github_url");
    const bool linked = gh != p.end() && gh->is_string() &&
                        GitHubService::parseGitHubUrl(gh->get<std::string>(), owner, name);

    JsonValue out = JsonValue::object();
    out["repo"] = linked ? JsonValue(owner + "/" + name) : JsonValue(nullptr);
    out["commits"] = nullptr;
    out["commits_error"] = nullptr;
    out["commits_stale"] = false;
    out["note"] = nullptr;
    out["note_error"] = nullptr;
    if (!linked) return Res::ok(std::move(out));

    bool pending = false;
    bool stale = false;
    auto commits = readCommits(owner, name, projects_.ownerIsAdmin(projectId), stale);
    if (commits.isErr()) {
        out["commits_error"] = commits.error().message;
    } else if (!commits.value()) {
        pending = true;
    } else {
        JsonValue list = JsonValue::array();
        for (const auto& c : *commits.value()) list.push_back(commitJson(c));
        out["commits"] = std::move(list);
        out["commits_stale"] = stale;
    }

    // The note is the automation owner's own; everyone else's projects have none.
    if (automation_ && automation_->isOwner(userId)) {
        auto note = automation_->getProjectNote(userId, name);
        if (note.isErr()) {
            out["note_error"] = note.error().message;
        } else if (isPending(note.value())) {
            pending = true;
        } else {
            out["note"] = note.value()["note"];
        }
    }

    if (pending) return Res::ok(pendingJson("fetching"));
    return Res::ok(std::move(out));
}

} // namespace forge
