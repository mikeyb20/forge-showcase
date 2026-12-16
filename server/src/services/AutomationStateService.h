#pragma once

#include "AutomationImportService.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>

namespace forge {

class Database;
class GitHubService;
class BackgroundWorker;

// Read-only views of Michael's automation state files (state/todos.json,
// state/project-focus.json, state/project-notes.json in automation_repo on
// automation_branch) for the dashboard's To-dos and Focus Projects widgets.
// Reuses the briefs import's config and GitHub client. Personal data: only
// the user named by automation_owner_username may read it (403 for everyone
// else, checked here, not just in the controller).
class AutomationStateService {
public:
    static constexpr const char* kTodosPath = "state/todos.json";
    static constexpr const char* kFocusPath = "state/project-focus.json";
    static constexpr const char* kNotesPath = "state/project-notes.json";
    static constexpr int kCacheTtlSeconds = 10 * 60;
    // GitHub calls run on the background worker (item 27); still keep them short.
    static constexpr int kHttpTimeoutSeconds = 4;
    // After a failed refresh, serve the stale copy this long before retrying.
    static constexpr int kFailureRetrySeconds = 60;
    // These are small config snapshots, not tables; a hard cap keeps a
    // runaway file from producing a huge response.
    static constexpr size_t kMaxItems = 100;
    static constexpr int kStaleDays = 7;  // as scripts/todos.py STALE_DAYS

    using Clock = std::function<std::chrono::steady_clock::time_point()>;

    AutomationStateService(Database& db, GitHubService& github, AutomationImportConfig config,
                           Clock clock = nullptr);

    // {items:[{id,text,added,status,scheduled_date?,start?,end?,stale,once,
    //          last_done|null,done_count}],
    //  artifact_url|null, truncated, fetched_at, stale}. Open, proposed and
    // scheduled items only, oldest first. Item 27: with a worker set, never waits on
    // GitHub; nothing cached yet returns pendingJson() (util/Pending.h) and queues a fetch. `today` (YYYY-MM-DD in
    // automation_timezone) is for tests; empty = ask Postgres.
    SvcResult<JsonValue> getTodos(int userId, const std::string& today = "");

    // {projects:[{name,note,next_step,updated_at,status,maturity|null}],
    //  truncated, fetched_at, stale} in focus order. Pending as getTodos.
    SvcResult<JsonValue> getFocusProjects(int userId);

    // Item 42: one repo's note from state/project-notes.json, matched by name, any case:
    // {note:{name,note,next_step,updated_at,status,maturity|null}|null, fetched_at, stale}.
    // Pending as getTodos.
    SvcResult<JsonValue> getProjectNote(int userId, const std::string& repoName);

    // Item 27: GitHub reads run on this worker (AppContext's "upstream" one). Unset
    // (tests, tools), reads fetch on the caller's thread as before.
    void setWorker(BackgroundWorker* worker) { worker_ = worker; }
    // Queue a fetch of all three files (startup), so the first widget read finds them.
    void prefetch();
    // Queue refreshes for files that expire within `ahead` (scheduler warm-up). Returns
    // how many were queued.
    int warm(std::chrono::seconds ahead);

    // True when automation is configured and userId is automation_owner_username
    // (the user whose to-do list is the automation repo's, D-42).
    bool isOwner(int userId);

    // automation_timezone (default America/Toronto): the zone "today" is read in.
    const std::string& timezone() const { return config_.timezone; }

    // The user id of automation_owner_username, nullopt when automation is off or that
    // user doesn't exist (fix list 41: TodoSyncService syncs this user's rows).
    std::optional<int> ownerUserId();

    // Replace the cached state/todos.json with `doc`, fresh as of now. TodoSyncService
    // calls this (from its thread; the cache is locked) after each sync, with the file it
    // just read from the clone, so this copy never lags behind Forge's rows.
    void primeTodos(JsonValue doc);
    // Mark the cached state/todos.json expired, so the next read asks GitHub again (the
    // copy is kept as the stale fallback).
    void expireTodos();
    // state/todos.json straight from GitHub, blocking (TodoSyncService's thread, when the
    // server has no clone). An error when GitHub can't be read now (no stale copy).
    SvcResult<JsonValue> fetchTodosDocNow();

    // Pure shaping of the files, for tests.
    static SvcResult<JsonValue> buildTodos(const JsonValue& todosDoc, const std::string& today);
    static SvcResult<JsonValue> buildFocusProjects(const JsonValue& focusDoc,
                                                   const JsonValue& notesDoc);
    // The note for repoName (case-insensitive key match), or null.
    static JsonValue buildProjectNote(const JsonValue& notesDoc, const std::string& repoName);

private:
    struct FileSnapshot {
        JsonValue doc;
        std::string fetchedAt;  // ISO-8601 UTC of the successful fetch
        bool stale = false;
    };
    struct CacheEntry {
        FileSnapshot snap;
        std::chrono::steady_clock::time_point expiresAt;
    };

    struct Failure {
        ServiceError error;
        std::chrono::steady_clock::time_point retryAt;
    };

    SvcResult<bool> checkAccess(int userId);
    // Cached copy (fresh, or expired while a refresh is queued), nullopt = nothing yet and
    // a fetch is queued, err = the last fetch failed within kFailureRetrySeconds and there
    // is no copy. Without a worker: fetches on the caller's thread, never nullopt.
    SvcResult<std::optional<FileSnapshot>> readFile(const std::string& path);
    // Fetch from GitHub now (blocking) and store the result: ok(fresh), ok(the old copy
    // marked stale) or err. Runs on the worker, or on the caller without one.
    SvcResult<FileSnapshot> refreshNow(const std::string& path);
    void queueRefresh(const std::string& path);

    Database& db_;
    GitHubService& github_;
    AutomationImportConfig config_;
    Clock clock_;
    std::mutex cacheMutex_;
    std::unordered_map<std::string, CacheEntry> cache_;
    std::unordered_map<std::string, Failure> failures_;  // by path, guarded by cacheMutex_
    BackgroundWorker* worker_ = nullptr;
};

} // namespace forge
