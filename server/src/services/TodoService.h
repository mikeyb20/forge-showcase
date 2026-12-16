#pragma once

#include "../db/Database.h"
#include "../util/Json.h"
#include "../util/ServiceError.h"

#include <functional>
#include <optional>
#include <vector>
#include <string>

namespace forge {

class AutomationStateService;
class Database;
class TodoSyncService;

// GET /api/v1/todos query, already checked by TodoService.
struct TodoListQuery {
    std::string status = "open";  // open | done | dropped
    std::string cursor;           // opaque, from the previous page's next_cursor
    int limit = 50;
};

// A booking: day YYYY-MM-DD, start and end HH:MM (24 h), end after start.
struct TodoSlot {
    std::string date;
    std::string start;
    std::string end;
};

// What a change returns: the changed item now (201/200). `queued` (202 {job_id,
// poll_after_ms}) was the automation owner's answer before fix list 41; no backend
// queues any more, but the controller and the SDK still understand it.
struct TodoWriteResult {
    JsonValue body;
    bool queued = false;
};

// One user's to-do list (F-27, D-42). Ids are the row id as a string ("12"). Every
// item: {id, text, status, once, created_at, updated_at|null, done_at|null, done_count,
// stale, source, repo_id?}. Lists: {items, has_more, next_cursor?, source, read_only,
// stale, fetched_at|null, truncated}, plus `sync` and `artifact_url` for the automation
// owner (see TodoService::list).
class TodoBackend {
public:
    virtual ~TodoBackend() = default;
    virtual SvcResult<JsonValue> list(int userId, const TodoListQuery& query) = 0;
    // `text` is already normalised (TodoService::normalizeText).
    virtual SvcResult<TodoWriteResult> add(int userId, const std::string& text, bool once) = 0;
    virtual SvcResult<TodoWriteResult> done(int userId, const std::string& id) = 0;
    virtual SvcResult<TodoWriteResult> drop(int userId, const std::string& id) = 0;
    // A done (once) or dropped item back to open, same id (fix list 2). Conflict
    // when it is not closed or the same text is already open.
    virtual SvcResult<TodoWriteResult> restore(int userId, const std::string& id) = 0;
    // Take back the latest tick (fix list 33): a reusable item loses one completion and
    // done_at goes back to the tick before; a done once item reopens like restore.
    // Conflict when there is nothing to take back or the item was dropped.
    virtual SvcResult<TodoWriteResult> undone(int userId, const std::string& id) = 0;
    // Book on a day (fix list 33, Calendar page): `slot` is already checked by
    // TodoService::checkSlot. An open or booked item; booking again moves it.
    virtual SvcResult<TodoWriteResult> schedule(int userId, const std::string& id,
                                                const TodoSlot& slot) = 0;
    // A booked item back to the open list. Conflict when it is not booked.
    virtual SvcResult<TodoWriteResult> unschedule(int userId, const std::string& id) = 0;
};

// Rows in `todos` (migration 024), owner scoped in every query. Same lifecycle as
// scripts/todos.py: done on a reusable item records done_at + done_count and reopens it;
// a `once` item closes as done. Done or drop on a closed item is a conflict.
//
// Fix list 41: the automation owner's list is rows here too, in a backend made with
// `syncOwner`. Its every change also records a todo_sync_ops row in the same SQL
// statement (so a change is never lost between the two), which TodoSyncService sends to
// the automation repo; its items carry `repo_id` (todos.py's "t12", once synced) and
// source "automation"; "t12" is accepted as an id too; and an add whose text is already
// open is a conflict, as in todos.py.
class TableTodoBackend : public TodoBackend {
public:
    explicit TableTodoBackend(Database& db, bool syncOwner = false)
        : db_(db), sync_(syncOwner) {}

    SvcResult<JsonValue> list(int userId, const TodoListQuery& query) override;
    SvcResult<TodoWriteResult> add(int userId, const std::string& text, bool once) override;
    SvcResult<TodoWriteResult> done(int userId, const std::string& id) override;
    SvcResult<TodoWriteResult> drop(int userId, const std::string& id) override;
    SvcResult<TodoWriteResult> restore(int userId, const std::string& id) override;
    SvcResult<TodoWriteResult> undone(int userId, const std::string& id) override;
    SvcResult<TodoWriteResult> schedule(int userId, const std::string& id,
                                        const TodoSlot& slot) override;
    SvcResult<TodoWriteResult> unschedule(int userId, const std::string& id) override;

private:
    SvcResult<TodoWriteResult> close(int userId, const std::string& id, bool done);
    // The row id for `id` ("12", or "t12" on the owner's list), nullopt = not found.
    std::optional<std::string> resolve(int userId, const std::string& id);
    // Runs `core` (an INSERT or UPDATE without RETURNING) and returns the row in API
    // columns; with sync_, records `verb` + `args` in todo_sync_ops in the same statement.
    std::optional<Row> writeRow(const std::string& core, std::vector<std::string> params,
                                const char* verb, const JsonValue& args);
    Database& db_;
    bool sync_;
};

// Picks the backend per user: the automation owner (automation_owner_username, only
// while automation_repo is set) gets the synced rows (fix list 41); every other user
// gets the plain table.
class TodoService {
public:
    static constexpr size_t kMaxTextChars = 500;
    static constexpr int kStaleDays = 7;  // as scripts/todos.py STALE_DAYS

    // `state` and `sync` are null while automation_repo is not set.
    TodoService(Database& db, AutomationStateService* state, TodoSyncService* sync);

    SvcResult<JsonValue> list(int userId, const TodoListQuery& query);
    SvcResult<TodoWriteResult> add(int userId, const std::string& text, bool once);
    SvcResult<TodoWriteResult> done(int userId, const std::string& id);
    SvcResult<TodoWriteResult> drop(int userId, const std::string& id);
    SvcResult<TodoWriteResult> restore(int userId, const std::string& id);
    SvcResult<TodoWriteResult> undone(int userId, const std::string& id);
    SvcResult<TodoWriteResult> schedule(int userId, const std::string& id, const TodoSlot& slot);
    SvcResult<TodoWriteResult> unschedule(int userId, const std::string& id);
    // GET /todos/jobs/:id from clients older than fix list 41. No change is queued any
    // more (the owner's changes are saved at once), so every id is "Job not found".
    SvcResult<std::optional<JsonValue>> job(int userId, const std::string& jobId);

    // Trimmed text, 1 to 500 characters (UTF-8 code points), no control
    // characters (so no newlines or tabs). badRequest otherwise.
    static SvcResult<std::string> normalizeText(const std::string& text);
    // A real calendar day (YYYY-MM-DD), times HH:MM 24 h, end after start
    // (same rules as todos.py slot()). badRequest otherwise.
    static std::optional<ServiceError> checkSlot(const TodoSlot& slot);
    // E8: badRequest "That day has passed" when slot.date is before today in
    // automation_timezone. User route only; the automation batch sync never asks.
    std::optional<ServiceError> checkNotPast(const TodoSlot& slot);

private:
    bool isOwner(int userId);
    // The owner's change: refused while the server has no clone (read-only, as
    // before), else saved and the sync woken.
    SvcResult<TodoWriteResult> write(int userId,
                                     const std::function<SvcResult<TodoWriteResult>(TodoBackend&)>& f);

    Database& db_;
    TableTodoBackend table_;
    TableTodoBackend owner_;
    AutomationStateService* state_;
    TodoSyncService* sync_;
};

} // namespace forge
