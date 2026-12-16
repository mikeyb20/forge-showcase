#include "GithubImportService.h"
#include "ProjectService.h"
#include "../db/Database.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"
#include "../util/Pending.h"
#include "../util/StringUtil.h"

namespace forge {

namespace {

std::string trimSpaces(const std::string& s) {
    const char* ws = " \t\r\n";
    auto b = s.find_first_not_of(ws);
    if (b == std::string::npos) return "";
    auto e = s.find_last_not_of(ws);
    return s.substr(b, e - b + 1);
}

JsonValue previewJson(const GithubRepo& repo, bool alreadyImported) {
    JsonValue j = JsonValue::object();
    j["full_name"] = repo.fullName;
    j["name"] = repo.name;
    j["description"] = repo.description.empty() ? JsonValue(nullptr) : JsonValue(repo.description);
    j["private"] = repo.isPrivate;
    j["pushed_at"] = repo.pushedAt.empty() ? JsonValue(nullptr) : JsonValue(repo.pushedAt);
    j["html_url"] = repo.htmlUrl;
    j["already_imported"] = alreadyImported;
    return j;
}

} // namespace

GithubImportService::GithubImportService(Database& db, GitHubService& github,
                                         ProjectService& projects, std::string defaultOwner)
    : db_(db), github_(github), projects_(projects), defaultOwner_(trimSpaces(defaultOwner)) {}

SvcResult<std::pair<std::string, std::string>> GithubImportService::resolveName(
    const std::string& typed, const std::string& defaultOwnerIn) {
    const std::string defaultOwner = trimSpaces(defaultOwnerIn);
    using R = SvcResult<std::pair<std::string, std::string>>;
    const std::string name = trimSpaces(typed);
    if (name.empty()) {
        return R::err(ServiceError::badRequest("Type a repo name (name or owner/name)"));
    }
    if (name.size() > kMaxNameLength) {
        return R::err(ServiceError::badRequest("Repo name is too long"));
    }
    auto slash = name.find('/');
    if (slash == std::string::npos) {
        if (defaultOwner.empty()) {
            return R::err(ServiceError::badRequest(
                "Type owner/name: no default owner is set (github_default_owner in server.conf)"));
        }
        return R::ok({defaultOwner, name});
    }
    if (name.find('/', slash + 1) != std::string::npos || slash == 0 || slash + 1 == name.size()) {
        return R::err(ServiceError::badRequest("Type a repo name as name or owner/name"));
    }
    return R::ok({name.substr(0, slash), name.substr(slash + 1)});
}

SvcResult<GithubRepo> GithubImportService::fetch(const std::string& typed) {
    auto parts = resolveName(typed, defaultOwner_);
    if (parts.isErr()) return SvcResult<GithubRepo>::err(parts.error());
    return github_.fetchRepo(parts.value().first, parts.value().second, kHttpTimeoutSeconds);
}

// Matches projects.github_url however it was typed: http or https, with or
// without www., a trailing slash or ".git", any letter case.
bool GithubImportService::alreadyImported(const std::string& fullName) {
    auto row = db_.queryOne(
        "SELECT id FROM projects WHERE github_url IS NOT NULL AND "
        "lower(regexp_replace(regexp_replace(btrim(github_url), '^https?://(www\\.)?', '', 'i'), "
        "'(\\.git)?/*$', '')) = lower($1) LIMIT 1",
        {"github.com/" + fullName});
    return row.has_value();
}

SvcResult<std::optional<GithubRepo>> GithubImportService::fetchQueued(const std::string& typed) {
    using R = SvcResult<std::optional<GithubRepo>>;
    auto parts = resolveName(typed, defaultOwner_);
    if (parts.isErr()) return R::err(parts.error());
    const auto [owner, name] = parts.value();
    const std::string key = StringUtil::toLower(owner + "/" + name);

    {
        std::lock_guard<std::mutex> lock(lookupsMutex_);
        const auto now = std::chrono::steady_clock::now();
        for (auto it = lookups_.begin(); it != lookups_.end();) {
            const bool expired = it->second.result &&
                now - it->second.doneAt > std::chrono::seconds(kResultKeepSeconds);
            it = expired ? lookups_.erase(it) : std::next(it);
        }
        auto it = lookups_.find(key);
        if (it != lookups_.end()) {
            if (!it->second.result) return R::ok(std::nullopt);
            if (it->second.result->isOk()) return R::ok(it->second.result->value());
            // An error is said once; the next try asks GitHub again.
            ServiceError error = it->second.result->error();
            lookups_.erase(it);
            return R::err(std::move(error));
        }
        lookups_[key] = Lookup{};
    }

    const auto queued = worker_->submit(
        "github-repo|" + key, [this, key, owner = owner, name = name] {
            auto r = github_.fetchRepo(owner, name, kHttpTimeoutSeconds);
            std::lock_guard<std::mutex> lock(lookupsMutex_);
            auto it = lookups_.find(key);
            if (it == lookups_.end()) return;
            it->second.result = std::move(r);
            it->second.doneAt = std::chrono::steady_clock::now();
        });
    if (queued == BackgroundWorker::Submit::Full || queued == BackgroundWorker::Submit::Stopped) {
        std::lock_guard<std::mutex> lock(lookupsMutex_);
        lookups_.erase(key);
        return R::err(ServiceError::serviceUnavailable("Forge is busy; try again in a moment"));
    }
    return R::ok(std::nullopt);
}

SvcResult<JsonValue> GithubImportService::lookup(const std::string& name) {
    if (worker_) {
        auto queued = fetchQueued(name);
        if (queued.isErr()) return SvcResult<JsonValue>::err(queued.error());
        if (!queued.value()) return SvcResult<JsonValue>::ok(pendingJson("looking_up"));
        const GithubRepo& repo = *queued.value();
        return SvcResult<JsonValue>::ok(previewJson(repo, alreadyImported(repo.fullName)));
    }
    auto repo = fetch(name);
    if (repo.isErr()) return SvcResult<JsonValue>::err(repo.error());
    return SvcResult<JsonValue>::ok(
        previewJson(repo.value(), alreadyImported(repo.value().fullName)));
}

SvcResult<JsonValue> GithubImportService::importRepo(int userId, const std::string& fullName) {
    if (fullName.find('/') == std::string::npos) {
        return SvcResult<JsonValue>::err(
            ServiceError::badRequest("full_name must be owner/name, as the preview shows it"));
    }
    GithubRepo repo;
    if (worker_) {
        auto queued = fetchQueued(fullName);
        if (queued.isErr()) return SvcResult<JsonValue>::err(queued.error());
        if (!queued.value()) return SvcResult<JsonValue>::ok(pendingJson("fetching"));
        repo = *queued.value();
    } else {
        auto fetched = fetch(fullName);
        if (fetched.isErr()) return SvcResult<JsonValue>::err(fetched.error());
        repo = fetched.value();
    }

    std::lock_guard<std::mutex> lock(importMutex_);
    if (alreadyImported(repo.fullName)) {
        return SvcResult<JsonValue>::err(ServiceError::conflict(
            repo.fullName + " is already a Forge project; nothing was added"));
    }
    // AC-81: title, description, GitHub link, status active, private, not featured
    // (is_featured defaults to false and createProject never sets it).
    JsonValue body = JsonValue::object();
    body["title"] = repo.name;
    body["description_md"] = repo.description;
    body["github_url"] = repo.htmlUrl;
    body["status"] = "active";
    body["is_public"] = false;
    auto created = projects_.createProject(userId, body);
    if (created.isOk()) {
        Logger::info("general", "Project added from GitHub", {{"repo", repo.fullName}});
    }
    return created;
}

} // namespace forge
