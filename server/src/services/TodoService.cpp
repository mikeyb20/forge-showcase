#include "TodoService.h"

#include "AutomationStateService.h"
#include "TodoSyncService.h"
#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/Logger.h"
#include "../util/Pending.h"
#include "../util/StringUtil.h"

#include <exception>
#include <utility>

namespace forge {

namespace {

constexpr const char* kLog = "todos";
constexpr const char* kColumns =
    "id, text, status, once, created_at, updated_at, done_at, done_count, "
    "COALESCE(scheduled_date::text, '') AS scheduled_date, COALESCE(start_time, '') AS start_time, "
    "COALESCE(end_time, '') AS end_time, COALESCE(repo_id, '') AS repo_id, "
    "(status = 'open' AND COALESCE(done_at, created_at) <= NOW() - make_interval(days => 7))"
    " AS stale";

JsonValue rowToJson(const Row& row, bool owner) {
    JsonValue t = JsonValue::object();
    t["id"] = std::to_string(row.getInt("id"));
    t["text"] = row.get("text");
    // A booked item is still 'open' in the table; the API says 'scheduled' like todos.py.
    const std::string date = row.get("scheduled_date");
    const bool booked = row.get("status") == "open" && !date.empty();
    t["status"] = booked ? std::string("scheduled") : row.get("status");
    if (booked) {
        t["scheduled_date"] = date;
        t["start"] = row.get("start_time");
        t["end"] = row.get("end_time");
    }
    t["once"] = row.getBool("once");
    t["created_at"] = pgToIso(row.get("created_at"));
    t["updated_at"] = pgToIso(row.get("updated_at"));
    t["done_at"] = pgToIsoJson(row, "done_at");
    t["done_count"] = row.getInt("done_count");
    t["stale"] = row.getBool("stale");
    t["source"] = owner ? "automation" : "forge";
    if (const std::string repoId = row.get("repo_id"); !repoId.empty()) t["repo_id"] = repoId;
    return t;
}

// Table ids are positive ints; anything else cannot be one of the caller's rows.
std::optional<std::string> tableId(const std::string& id) {
    auto n = StringUtil::toInt(id);
    if (!n || *n <= 0 || std::to_string(*n) != id) return std::nullopt;
    return id;
}

ServiceError notFound() { return ServiceError::notFound("To-do not found"); }

// Cursor "created_at,id" from the previous page (raw created_at with 'T').
bool cursorTimestampOk(const std::string& ts) {
    if (ts.size() < 19 || ts.size() > 40) return false;
    return ts.find_first_not_of("0123456789-:.+T") == std::string::npos;
}

} // namespace

// ─── TableTodoBackend ───────────────────────────────────────

std::optional<std::string> TableTodoBackend::resolve(int userId, const std::string& id) {
    if (auto row = tableId(id)) return row;
    // The owner's items may also be named by todos.py's id (the assistant, old clients).
    if (!sync_ || id.size() < 2 || id[0] != 't' ||
        id.find_first_not_of("0123456789", 1) != std::string::npos) {
        return std::nullopt;
    }
    auto row = db_.queryOne("SELECT id FROM todos WHERE owner_id = $1 AND repo_id = $2",
                            {std::to_string(userId), id});
    if (!row) return std::nullopt;
    return row->get("id");
}

std::optional<Row> TableTodoBackend::writeRow(const std::string& core, std::vector<std::string> params,
                                              const char* verb, const JsonValue& args) {
    std::string sql = "WITH w AS (" + core + " RETURNING *)";
    if (sync_) {
        // Same statement: the change and its outbox row commit together or not at all.
        const size_t n = params.size();
        sql += ", o AS (INSERT INTO todo_sync_ops (owner_id, todo_id, verb, args) "
               "SELECT owner_id, id, $" + std::to_string(n + 1) + ", $" + std::to_string(n + 2) +
               "::jsonb FROM w)";
        params.push_back(verb);
        params.push_back(args.dump());
    }
    sql += std::string(" SELECT ") + kColumns + " FROM w";
    return db_.queryOne(sql, params);
}

SvcResult<JsonValue> TableTodoBackend::list(int userId, const TodoListQuery& q) {
    using Res = SvcResult<JsonValue>;
    std::string sql = std::string("SELECT ") + kColumns +
                      " FROM todos WHERE owner_id = $1 AND status = $2";
    std::vector<std::string> params = {std::to_string(userId), q.status};
    if (!q.cursor.empty()) {
        auto comma = q.cursor.rfind(',');
        if (comma == std::string::npos) return Res::err(ServiceError::badRequest("Invalid cursor"));
        std::string ts = q.cursor.substr(0, comma);
        auto id = tableId(q.cursor.substr(comma + 1));
        if (!id || !cursorTimestampOk(ts)) {
            return Res::err(ServiceError::badRequest("Invalid cursor"));
        }
        sql += " AND (created_at < $3::timestamptz OR (created_at = $3::timestamptz AND id < $4))";
        params.push_back(ts);
        params.push_back(*id);
    }
    sql += " ORDER BY created_at DESC, id DESC LIMIT $" + std::to_string(params.size() + 1);
    params.push_back(std::to_string(q.limit + 1));

    std::vector<Row> rows;
    try {
        rows = db_.query(sql, params);
    } catch (const std::exception& e) {
        Logger::warn(kLog, "To-do list query failed", {{"error", std::string(e.what())}});
        return Res::err(q.cursor.empty() ? ServiceError::internal("Could not read the to-do list")
                                         : ServiceError::badRequest("Invalid cursor"));
    }

    const bool hasMore = static_cast<int>(rows.size()) > q.limit;
    if (hasMore) rows.pop_back();

    JsonValue out = JsonValue::object();
    out["items"] = JsonValue::array();
    for (const auto& r : rows) out["items"].push_back(rowToJson(r, sync_));
    out["has_more"] = hasMore;
    if (hasMore && !rows.empty()) {
        // Raw created_at, not pgToIso: ms truncation would move the keyset boundary.
        std::string ts = rows.back().get("created_at");
        for (auto& c : ts) {
            if (c == ' ') c = 'T';
        }
        out["next_cursor"] = ts + "," + std::to_string(rows.back().getInt("id"));
    }
    out["source"] = sync_ ? "automation" : "forge";
    out["read_only"] = false;
    out["stale"] = false;
    out["fetched_at"] = nullptr;
    out["truncated"] = false;
    return Res::ok(std::move(out));
}

SvcResult<TodoWriteResult> TableTodoBackend::add(int userId, const std::string& text, bool once) {
    if (sync_) {
        // todos.py refuses the same text twice on the list; say so now, not at sync time.
        auto dupe = db_.queryOne("SELECT id FROM todos WHERE owner_id = $1 AND status = 'open' "
                                 "AND lower(text) = lower($2) LIMIT 1",
                                 {std::to_string(userId), text});
        if (dupe) {
            return SvcResult<TodoWriteResult>::err(
                ServiceError::conflict("That is already on the list (" + dupe->get("id") + ")"));
        }
    }
    JsonValue args = {{"text", text}, {"once", once}};
    auto row = writeRow("INSERT INTO todos (owner_id, text, once) VALUES ($1, $2, $3)",
                        {std::to_string(userId), text, once ? "true" : "false"}, "add", args);
    if (!row) return SvcResult<TodoWriteResult>::err(ServiceError::internal("Could not add the to-do"));
    Logger::info(kLog, "To-do added", {{"user_id", userId}, {"todo_id", row->getInt("id")}});
    return SvcResult<TodoWriteResult>::ok(TodoWriteResult{rowToJson(*row, sync_), false});
}

SvcResult<TodoWriteResult> TableTodoBackend::done(int userId, const std::string& id) {
    return close(userId, id, true);
}

SvcResult<TodoWriteResult> TableTodoBackend::drop(int userId, const std::string& id) {
    return close(userId, id, false);
}

SvcResult<TodoWriteResult> TableTodoBackend::close(int userId, const std::string& idIn, bool done) {
    using Res = SvcResult<TodoWriteResult>;
    auto id = resolve(userId, idIn);
    if (!id) return Res::err(notFound());
    // owner_id in the WHERE: another user's id is indistinguishable from a missing one.
    auto current = db_.queryOne("SELECT status FROM todos WHERE id = $1 AND owner_id = $2",
                                {*id, std::to_string(userId)});
    if (!current) return Res::err(notFound());
    if (current->get("status") != "open") {
        return Res::err(ServiceError::conflict("This to-do is already " + current->get("status")));
    }
    // done: a reusable item records the completion and stays open; a once
    // item closes (todos.py mark_done). drop always closes.
    const std::string sql =
        done ? std::string("UPDATE todos SET status = CASE WHEN once THEN 'done' ELSE 'open' END, "
                           "done_history = CASE WHEN cardinality(done_history) = 0 AND done_at IS NOT NULL "
                           "THEN ARRAY[done_at, NOW()] ELSE (array_append(done_history, NOW()))"
                           "[GREATEST(1, cardinality(done_history) - 58):] END, "
                           "done_at = NOW(), done_count = done_count + 1, updated_at = NOW(), "
                           "scheduled_date = NULL, start_time = NULL, end_time = NULL "
                           "WHERE id = $1 AND owner_id = $2 AND status = 'open'")
             : std::string("UPDATE todos SET status = 'dropped', updated_at = NOW(), "
                           "scheduled_date = NULL, start_time = NULL, end_time = NULL "
                           "WHERE id = $1 AND owner_id = $2 AND status = 'open'");
    auto row = writeRow(sql, {*id, std::to_string(userId)}, done ? "done" : "drop", JsonValue::object());
    if (!row) return Res::err(ServiceError::conflict("This to-do changed; reload the list"));
    Logger::info(kLog, done ? "To-do done" : "To-do dropped",
                 {{"user_id", userId}, {"todo_id", row->getInt("id")}});
    return Res::ok(TodoWriteResult{rowToJson(*row, sync_), false});
}

SvcResult<TodoWriteResult> TableTodoBackend::restore(int userId, const std::string& idIn) {
    using Res = SvcResult<TodoWriteResult>;
    auto id = resolve(userId, idIn);
    if (!id) return Res::err(notFound());
    auto current = db_.queryOne("SELECT status, text FROM todos WHERE id = $1 AND owner_id = $2",
                                {*id, std::to_string(userId)});
    if (!current) return Res::err(notFound());
    if (current->get("status") == "open") {
        return Res::err(ServiceError::conflict("This to-do is already open"));
    }
    // Same rule as todos.py restore: an open item with the same text wins.
    auto dupe = db_.queryOne("SELECT id FROM todos WHERE owner_id = $1 AND status = 'open' "
                             "AND lower(text) = lower($2) AND id <> $3 LIMIT 1",
                             {std::to_string(userId), current->get("text"), *id});
    if (dupe) {
        return Res::err(ServiceError::conflict("That is already on the list (" + dupe->get("id") + ")"));
    }
    auto row = writeRow("UPDATE todos SET status = 'open', updated_at = NOW() "
                        "WHERE id = $1 AND owner_id = $2 AND status <> 'open'",
                        {*id, std::to_string(userId)}, "restore", JsonValue::object());
    if (!row) return Res::err(ServiceError::conflict("This to-do changed; reload the list"));
    Logger::info(kLog, "To-do restored", {{"user_id", userId}, {"todo_id", row->getInt("id")}});
    return Res::ok(TodoWriteResult{rowToJson(*row, sync_), false});
}

SvcResult<TodoWriteResult> TableTodoBackend::undone(int userId, const std::string& idIn) {
    using Res = SvcResult<TodoWriteResult>;
    auto id = resolve(userId, idIn);
    if (!id) return Res::err(notFound());
    auto current = db_.queryOne("SELECT status, done_count FROM todos WHERE id = $1 AND owner_id = $2",
                                {*id, std::to_string(userId)});
    if (!current) return Res::err(notFound());
    const std::string status = current->get("status");
    if (status == "dropped") {
        return Res::err(ServiceError::conflict("This to-do was cleared; restore it instead"));
    }
    if (status == "done") return restore(userId, *id);  // a done once item reopens
    if (current->getInt("done_count") <= 0) {
        return Res::err(ServiceError::conflict("This to-do has no tick to take back"));
    }
    // Same as todos.py undone: one completion less, done_at back to the tick
    // before; an item ticked before done_history existed keeps done_at until 0.
    auto row = writeRow(
        "UPDATE todos SET done_count = done_count - 1, "
        "done_at = CASE WHEN done_count = 1 THEN NULL "
        "WHEN cardinality(done_history) >= 2 THEN done_history[cardinality(done_history) - 1] "
        "ELSE done_at END, "
        "done_history = CASE WHEN done_count = 1 THEN '{}'::timestamptz[] "
        "ELSE done_history[1:GREATEST(cardinality(done_history) - 1, 0)] END, "
        "updated_at = NOW() "
        "WHERE id = $1 AND owner_id = $2 AND status = 'open' AND done_count > 0",
        {*id, std::to_string(userId)}, "undone", JsonValue::object());
    if (!row) return Res::err(ServiceError::conflict("This to-do changed; reload the list"));
    Logger::info(kLog, "To-do tick taken back", {{"user_id", userId}, {"todo_id", row->getInt("id")}});
    return Res::ok(TodoWriteResult{rowToJson(*row, sync_), false});
}

SvcResult<TodoWriteResult> TableTodoBackend::schedule(int userId, const std::string& idIn,
                                                      const TodoSlot& slot) {
    using Res = SvcResult<TodoWriteResult>;
    auto id = resolve(userId, idIn);
    if (!id) return Res::err(notFound());
    auto row = writeRow("UPDATE todos SET scheduled_date = $3::date, start_time = $4, "
                        "end_time = $5, updated_at = NOW() "
                        "WHERE id = $1 AND owner_id = $2 AND status = 'open'",
                        {*id, std::to_string(userId), slot.date, slot.start, slot.end}, "schedule",
                        {{"date", slot.date}, {"start", slot.start}, {"end", slot.end}});
    if (!row) {
        auto current = db_.queryOne("SELECT status FROM todos WHERE id = $1 AND owner_id = $2",
                                    {*id, std::to_string(userId)});
        if (!current) return Res::err(notFound());
        return Res::err(ServiceError::conflict("This to-do is already " + current->get("status")));
    }
    Logger::info(kLog, "To-do booked", {{"user_id", userId}, {"todo_id", row->getInt("id")}});
    return Res::ok(TodoWriteResult{rowToJson(*row, sync_), false});
}

SvcResult<TodoWriteResult> TableTodoBackend::unschedule(int userId, const std::string& idIn) {
    using Res = SvcResult<TodoWriteResult>;
    auto id = resolve(userId, idIn);
    if (!id) return Res::err(notFound());
    auto row = writeRow("UPDATE todos SET scheduled_date = NULL, start_time = NULL, "
                        "end_time = NULL, updated_at = NOW() "
                        "WHERE id = $1 AND owner_id = $2 AND status = 'open' "
                        "AND scheduled_date IS NOT NULL",
                        {*id, std::to_string(userId)}, "unschedule", JsonValue::object());
    if (!row) {
        auto current = db_.queryOne("SELECT status FROM todos WHERE id = $1 AND owner_id = $2",
                                    {*id, std::to_string(userId)});
        if (!current) return Res::err(notFound());
        return Res::err(ServiceError::conflict("This to-do is not booked"));
    }
    Logger::info(kLog, "To-do unbooked", {{"user_id", userId}, {"todo_id", row->getInt("id")}});
    return Res::ok(TodoWriteResult{rowToJson(*row, sync_), false});
}

// ─── TodoService ────────────────────────────────────────────

TodoService::TodoService(Database& db, AutomationStateService* state, TodoSyncService* sync)
    : db_(db), table_(db), owner_(db, true), state_(state), sync_(sync) {}

bool TodoService::isOwner(int userId) { return state_ && sync_ && state_->isOwner(userId); }

SvcResult<TodoWriteResult> TodoService::write(
    int userId, const std::function<SvcResult<TodoWriteResult>(TodoBackend&)>& f) {
    if (!isOwner(userId)) return f(table_);
    // Without a clone nothing could reach the repo, and the next read would put the
    // repo's version back: read-only, as before fix list 41.
    if (!sync_->writable()) {
        return SvcResult<TodoWriteResult>::err(
            ServiceError::serviceUnavailable(TodoSyncService::kReadOnlyMessage));
    }
    auto res = f(owner_);
    if (res.isOk()) sync_->changed();
    return res;
}

SvcResult<std::string> TodoService::normalizeText(const std::string& in) {
    using Res = SvcResult<std::string>;
    const std::string text = StringUtil::trim(in);
    if (text.empty()) return Res::err(ServiceError::badRequest("Text is required"));
    size_t chars = 0;
    for (size_t i = 0; i < text.size();) {
        const auto c = static_cast<unsigned char>(text[i]);
        size_t len = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xE ? 3 : (c >> 3) == 0x1E ? 4 : 0;
        if (len == 0 || i + len > text.size()) {
            return Res::err(ServiceError::badRequest("Text must be valid UTF-8"));
        }
        for (size_t k = 1; k < len; ++k) {
            if ((static_cast<unsigned char>(text[i + k]) & 0xC0) != 0x80) {
                return Res::err(ServiceError::badRequest("Text must be valid UTF-8"));
            }
        }
        // C0 controls and DEL, and C1 controls (U+0080..U+009F = C2 80..C2 9F).
        const bool control = (len == 1 && (c < 0x20 || c == 0x7F)) ||
                             (len == 2 && c == 0xC2 &&
                              static_cast<unsigned char>(text[i + 1]) <= 0x9F);
        if (control) {
            return Res::err(ServiceError::badRequest("Text must be one line with no control characters"));
        }
        i += len;
        if (++chars > kMaxTextChars) {
            return Res::err(ServiceError::badRequest("Text must be at most 500 characters"));
        }
    }
    return Res::ok(text);
}

SvcResult<JsonValue> TodoService::list(int userId, const TodoListQuery& query) {
    if (query.status != "open" && query.status != "done" && query.status != "dropped") {
        return SvcResult<JsonValue>::err(
            ServiceError::badRequest("status must be open, done or dropped"));
    }
    if (query.cursor.size() > 64) {
        return SvcResult<JsonValue>::err(ServiceError::badRequest("Invalid cursor"));
    }
    if (!isOwner(userId)) return table_.list(userId, query);

    // Fix list 41: the owner's rows, filled from the repo by the first sync. Until that
    // has run once, answer "pending" (the client asks again), or the sync's error.
    auto status = sync_->status(userId);
    if (!status.imported) {
        sync_->requestPull(true);
        if (!status.lastError.empty()) {
            return SvcResult<JsonValue>::err(ServiceError::badGateway(status.lastError));
        }
        return SvcResult<JsonValue>::ok(pendingJson("importing"));
    }
    sync_->requestPull();  // only wakes it when the last sync is a while ago
    auto res = owner_.list(userId, query);
    if (res.isErr()) return res;
    JsonValue out = res.takeValue();
    out["read_only"] = !sync_->writable();
    out["stale"] = !status.lastError.empty();
    out["fetched_at"] = status.syncedAt.empty() ? JsonValue(nullptr) : JsonValue(status.syncedAt);
    if (!status.artifactUrl.empty()) out["artifact_url"] = status.artifactUrl;
    out["sync"] = status.toJson(sync_->writable());
    return SvcResult<JsonValue>::ok(std::move(out));
}

SvcResult<TodoWriteResult> TodoService::add(int userId, const std::string& text, bool once) {
    auto clean = normalizeText(text);
    if (clean.isErr()) return SvcResult<TodoWriteResult>::err(clean.error());
    return write(userId, [&](TodoBackend& b) { return b.add(userId, clean.value(), once); });
}

SvcResult<TodoWriteResult> TodoService::done(int userId, const std::string& id) {
    if (id.empty() || id.size() > 32) return SvcResult<TodoWriteResult>::err(notFound());
    return write(userId, [&](TodoBackend& b) { return b.done(userId, id); });
}

SvcResult<TodoWriteResult> TodoService::drop(int userId, const std::string& id) {
    if (id.empty() || id.size() > 32) return SvcResult<TodoWriteResult>::err(notFound());
    return write(userId, [&](TodoBackend& b) { return b.drop(userId, id); });
}

SvcResult<TodoWriteResult> TodoService::restore(int userId, const std::string& id) {
    if (id.empty() || id.size() > 32) return SvcResult<TodoWriteResult>::err(notFound());
    return write(userId, [&](TodoBackend& b) { return b.restore(userId, id); });
}

SvcResult<TodoWriteResult> TodoService::undone(int userId, const std::string& id) {
    if (id.empty() || id.size() > 32) return SvcResult<TodoWriteResult>::err(notFound());
    return write(userId, [&](TodoBackend& b) { return b.undone(userId, id); });
}

std::optional<ServiceError> TodoService::checkSlot(const TodoSlot& slot) {
    const std::string& d = slot.date;
    auto digits = [](const std::string& s, size_t from, size_t n) {
        for (size_t i = from; i < from + n; ++i) {
            if (i >= s.size() || s[i] < '0' || s[i] > '9') return false;
        }
        return true;
    };
    if (d.size() != 10 || d[4] != '-' || d[7] != '-' || !digits(d, 0, 4) || !digits(d, 5, 2) ||
        !digits(d, 8, 2)) {
        return ServiceError::badRequest("date must be YYYY-MM-DD");
    }
    const int y = std::stoi(d.substr(0, 4)), m = std::stoi(d.substr(5, 2)), day = std::stoi(d.substr(8, 2));
    static constexpr int kDays[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    const bool leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || day < 1 ||
        day > kDays[m - 1] + ((m == 2 && leap) ? 1 : 0)) {
        return ServiceError::badRequest("date is not a real day");
    }
    auto timeOk = [&](const std::string& t) {
        return t.size() == 5 && t[2] == ':' && digits(t, 0, 2) && digits(t, 3, 2) &&
               std::stoi(t.substr(0, 2)) < 24 && std::stoi(t.substr(3, 2)) < 60;
    };
    if (!timeOk(slot.start) || !timeOk(slot.end)) {
        return ServiceError::badRequest("start and end must be HH:MM (24 h)");
    }
    if (slot.end <= slot.start) return ServiceError::badRequest("end must be after start");
    return std::nullopt;
}

std::optional<ServiceError> TodoService::checkNotPast(const TodoSlot& slot) {
    // Same zone as the automation side's "today"; the default when automation is off.
    const std::string tz = state_ ? state_->timezone() : AutomationImportConfig{}.timezone;
    std::optional<Row> row;
    try {
        // slot.date is already a real YYYY-MM-DD (checkSlot).
        row = db_.queryOne("SELECT ($1::date < (NOW() AT TIME ZONE $2)::date) AS past",
                           {slot.date, tz});
    } catch (const std::exception& e) {
        Logger::warn(kLog, "Could not read today's date", {{"error", std::string(e.what())}});
    }
    // An unknown zone or a DB hiccup must not block booking: the date is still valid.
    if (!row) {
        Logger::warn(kLog, "Past-date check skipped", {{"timezone", tz}});
        return std::nullopt;
    }
    if (row->getBool("past")) return ServiceError::badRequest("That day has passed");
    return std::nullopt;
}

SvcResult<TodoWriteResult> TodoService::schedule(int userId, const std::string& id, const TodoSlot& slot) {
    if (id.empty() || id.size() > 32) return SvcResult<TodoWriteResult>::err(notFound());
    if (auto e = checkSlot(slot)) return SvcResult<TodoWriteResult>::err(*e);
    if (auto e = checkNotPast(slot)) return SvcResult<TodoWriteResult>::err(*e);
    return write(userId, [&](TodoBackend& b) { return b.schedule(userId, id, slot); });
}

SvcResult<TodoWriteResult> TodoService::unschedule(int userId, const std::string& id) {
    if (id.empty() || id.size() > 32) return SvcResult<TodoWriteResult>::err(notFound());
    return write(userId, [&](TodoBackend& b) { return b.unschedule(userId, id); });
}

SvcResult<std::optional<JsonValue>> TodoService::job(int, const std::string&) {
    return SvcResult<std::optional<JsonValue>>::err(ServiceError::notFound("Job not found"));
}

} // namespace forge
