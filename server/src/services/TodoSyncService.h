#pragma once

#include "AutomationTodoBackend.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <chrono>
#include <condition_variable>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

namespace forge {

class AutomationStateService;
class Database;

// Fix list 41 (Michael's option 3): the automation owner's to-dos live in Forge's
// database, and this keeps them in step with state/todos.json in the automation repo,
// both ways, in the background.
//
// - A change in Forge is one SQL statement (TableTodoBackend with syncOwner) that also
//   writes a todo_sync_ops row. changed() wakes the sync after kDebounceMs, so ten quick
//   ticks become one batch, one todos.py apply and one commit.
// - Every sync, even with nothing to send, reads state/todos.json back (the clone after
//   the push, or GitHub when the server has no clone): each item Forge has no unsent
//   change for takes the repo's version (a project-chat edit, the 8:15 PM rollover), new
//   items are added, items todos.py pruned are removed. Rows are matched by repo_id
//   (todos.py's "t12"); an item added in Forge gets its repo_id from the batch result.
// - Newest wins per item: todos.py apply skips a Forge change older than the item's last
//   change in the repo; that change's queued row is dropped and the repo's version
//   shown. A refused change (the item was cleared or pruned meanwhile) is dropped too.
// - GitHub down: changes stay queued (the list says so) and are retried with backoff;
//   nothing in Forge waits on it. A batch sent twice never counts twice (op_id).
// - Without changes it still pulls every kPullEverySeconds, and when a list read finds
//   the last sync older than kPullOnReadSeconds.
//
// Threading: its own thread runs every sync (git through AutomationTodoBackend, then the
// database; the pool is thread-safe, as for SchedulerService's handlers). Not the shared
// "upstream" worker: that one must not touch the database, and a ~2.5 s push would hold
// up weather, rates and RSS behind it. syncNow() runs one on the caller (tests).
//
// Audit S-01 (layer 4): scripts/todos.py comes from GitHub and runs here as Forge, so
// only a trusted version runs (AutomationTodoBackend checks its sha256 against
// automation_todos_sha256 plus the versions an admin approved, kept in runtime_config
// kApprovedKey). A new version pauses sending: the list still reads in, changes stay
// queued, the sync state says needs_review, admins get one notification per version,
// and an admin approves it in Settings with password + two-step code (approveScript).
class TodoSyncService {
public:
    static constexpr int kDebounceMs = 800;
    static constexpr int kPullEverySeconds = 120;
    static constexpr int kPullOnReadSeconds = 30;
    static constexpr int kMaxBatch = 200;  // changes per sync; more go in the next one
    static constexpr int kRetryMinSeconds = 5;
    static constexpr int kRetryMaxSeconds = 300;
    // Audit S-01: runtime_config keys the generic admin config route may not write
    // (DashboardService::updateConfig refuses the todo_sync_ prefix).
    static constexpr const char* kApprovedKey = "todo_sync_approved_sha256";  // JSON array
    static constexpr const char* kReviewKey = "todo_sync_review";  // {sha256, commit, seen_at}
    static constexpr size_t kMaxApproved = 5;
    static constexpr const char* kReviewMessage =
        "To-do sync is paused: the automation repo's to-do script changed. An admin must "
        "review and approve it in Settings. Your changes are saved in Forge.";
    static constexpr const char* kReadOnlyMessage =
        "Your to-do list is read-only here: automation_clone_path is not set on the server.";

    // `git` is null when the server has no clone (then the list is read-only and pulled
    // from GitHub through `state`).
    TodoSyncService(Database& db, AutomationStateService& state, AutomationTodoBackend* git);
    ~TodoSyncService();  // calls stop()
    TodoSyncService(const TodoSyncService&) = delete;
    TodoSyncService& operator=(const TodoSyncService&) = delete;

    bool writable() const { return git_ != nullptr && git_->config().writable(); }

    // What the list shows about the sync (todo_sync_state + the queue).
    struct Status {
        bool imported = false;
        std::string syncedAt;    // ISO-8601 UTC, empty = never
        std::string lastError;   // the last sync's failure, empty after a good one
        std::string errorAt;
        std::string artifactUrl;
        int pending = 0;         // changes not yet in the repo
        std::string reviewSha256;  // a todos.py version waiting for an admin (audit S-01)
        std::string reviewCommit;
        // {state: synced|pending|offline|needs_review|off, synced_at|null, pending,
        //  error|null, review: {sha256, commit|null}|null}
        JsonValue toJson(bool writable) const;
    };
    Status status(int ownerId);

    // A change was saved: sync soon (after kDebounceMs, so a burst is one batch).
    void changed();
    // A list was read: pull if the last sync is older than kPullOnReadSeconds, or at once
    // with `now` (the list has never been read in; still subject to the failure backoff).
    void requestPull(bool now = false);

    // Start the thread (AppContext; tests call syncNow instead). Idempotent.
    void start();
    // Finish the running sync, then end the thread. Idempotent.
    void stop();

    // One sync now, on the caller's thread. ok(true) = synced, ok(false) = no owner.
    SvcResult<bool> syncNow();

    // Audit S-01: the todos.py version waiting for review, if any.
    struct ScriptReview {
        std::string sha256;
        std::string commit;  // may be empty
        std::string seenAt;  // ISO-8601 UTC
    };
    std::optional<ScriptReview> pendingReview();
    // An admin (password + two-step code already checked by the caller) approves the
    // version waiting for review. `sha256` must be that version: Conflict otherwise (it
    // changed again meanwhile, or nothing waits). Keeps the last kMaxApproved approvals,
    // clears the review and asks for a sync.
    SvcResult<void> approveScript(int adminId, const std::string& sha256);
    // How admins are told about a new version (AppContext: a notification to each admin).
    void setAlert(std::function<void(const std::string& title, const std::string& body)> alert) {
        alert_ = std::move(alert);
    }

    // Tests: the owner's user id (automation_owner_username), nullopt when unset/missing.
    std::optional<int> ownerId();

private:
    using Clock = std::chrono::steady_clock;
    SvcResult<bool> syncOnce(int ownerId);
    // Results of todos.py apply → repo_ids, merged duplicates, sent changes off the queue.
    void applyResults(int ownerId, const JsonValue& sent, const JsonValue& results);
    // The repo's list → the owner's rows (in one transaction, owner rows locked).
    void reconcile(int ownerId, const JsonValue& doc);
    void recordSuccess(int ownerId, const JsonValue& doc);
    void recordFailure(int ownerId, const std::string& message);
    std::vector<std::string> approvedScripts();
    // After a sync: keep (and announce once) or clear the review.
    void noteScript(const AutomationTodoBackend::SyncOutcome& out);
    void loop();

    Database& db_;
    AutomationStateService& state_;
    AutomationTodoBackend* git_;
    std::function<void(const std::string&, const std::string&)> alert_;

    std::mutex syncMutex_;  // one sync at a time (thread and syncNow)

    std::mutex mutex_;
    std::condition_variable cv_;
    std::optional<Clock::time_point> dueAt_;  // a sync asked for, not before this
    Clock::time_point lastRun_{};
    bool lastOk_ = false;
    int failures_ = 0;
    bool stopping_ = false;
    bool started_ = false;
    std::thread thread_;
};

} // namespace forge
