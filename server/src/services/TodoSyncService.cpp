#include "TodoSyncService.h"

#include "AutomationStateService.h"
#include "../db/Database.h"
#include "../db/SqlTime.h"
#include "../util/Logger.h"

#include <algorithm>
#include <ctime>
#include <cctype>
#include <stdexcept>
#include <set>
#include <unordered_map>
#include <utility>

namespace forge {

namespace {

constexpr const char* kLog = "todos";
// todos.py dates are days in America/Toronto; Forge keeps them as that day's noon.
constexpr const char* kZone = " 12:00:00 America/Toronto";

std::string str(const JsonValue& obj, const char* key) {
    auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

bool isDay(const std::string& s) {
    if (s.size() != 10 || s[4] != '-' || s[7] != '-') return false;
    for (size_t i : {0u, 1u, 2u, 3u, 5u, 6u, 8u, 9u}) {
        if (s[i] < '0' || s[i] > '9') return false;
    }
    return true;
}

bool isTime(const std::string& s) {
    return s.size() == 5 && s[2] == ':' && std::isdigit(static_cast<unsigned char>(s[0])) &&
           std::isdigit(static_cast<unsigned char>(s[1])) &&
           std::isdigit(static_cast<unsigned char>(s[3])) &&
           std::isdigit(static_cast<unsigned char>(s[4]));
}

bool isRepoId(const std::string& id) {
    return id.size() >= 2 && id.size() <= 20 && id[0] == 't' &&
           id.find_first_not_of("0123456789", 1) == std::string::npos;
}

// An ISO-8601 instant with an offset, as todos.py writes updated_at (no quotes or braces,
// so it is safe inside a parameter).
bool isInstant(const std::string& s) {
    return s.size() >= 19 && s.size() <= 40 &&
           s.find_first_not_of("0123456789-:.+TZ") == std::string::npos;
}

std::string noon(const std::string& day) { return day + kZone; }

// Text Forge's todos table accepts (1..500 code points; the CHECK counts characters).
bool textFits(const std::string& t) {
    if (t.empty()) return false;
    size_t chars = 0;
    for (const char raw : t) {
        const auto c = static_cast<unsigned char>(raw);
        if ((c & 0xC0) != 0x80) ++chars;
    }
    return chars <= 500;
}

// One repo item as the columns of a todos row. nullopt = an item Forge can't hold.
struct RepoRow {
    std::string repoId, text, status, once, createdAt, doneAt, doneCount, doneHistory,
        date, start, end, updatedAt;
};

std::optional<RepoRow> fromRepo(const JsonValue& it) {
    if (!it.is_object()) return std::nullopt;
    RepoRow r;
    r.repoId = str(it, "id");
    r.text = str(it, "text");
    const std::string status = str(it, "status");
    if (!isRepoId(r.repoId) || !textFits(r.text)) return std::nullopt;
    if (status == "open" || status == "proposed" || status == "scheduled") {
        r.status = "open";
    } else if (status == "done" || status == "dropped") {
        r.status = status;
    } else {
        return std::nullopt;
    }
    auto once = it.find("once");
    r.once = (once != it.end() && once->is_boolean() && once->get<bool>()) ? "true" : "false";
    const std::string added = str(it, "added");
    r.createdAt = isDay(added) ? noon(added) : "";
    // A done once item carries `closed`; a reusable one `last_done`.
    const std::string doneDay = status == "done" ? str(it, "closed") : str(it, "last_done");
    r.doneAt = isDay(doneDay) ? noon(doneDay) : "";
    int count = 0;
    if (auto c = it.find("done_count"); c != it.end() && c->is_number_integer()) {
        count = std::max(0, c->get<int>());
    } else if (status == "done") {
        count = 1;
    }
    r.doneCount = std::to_string(count);
    std::string hist = "{";
    if (auto d = it.find("done_dates"); d != it.end() && d->is_array()) {
        bool first = true;
        for (const auto& day : *d) {
            if (!day.is_string() || !isDay(day.get<std::string>())) continue;
            if (!first) hist += ",";
            hist += "\"" + noon(day.get<std::string>()) + "\"";
            first = false;
        }
    }
    r.doneHistory = hist + "}";
    if (status == "scheduled") {
        auto slot = it.find("scheduled");
        if (slot != it.end() && slot->is_object() && isDay(str(*slot, "date")) &&
            isTime(str(*slot, "start")) && isTime(str(*slot, "end"))) {
            r.date = str(*slot, "date");
            r.start = str(*slot, "start");
            r.end = str(*slot, "end");
        }
    }
    const std::string updated = str(it, "updated_at");
    r.updatedAt = isInstant(updated) ? updated : "";
    return r;
}

std::vector<std::string> params(const std::string& first, const RepoRow& r) {
    return {first,       r.text,     r.status, r.once,  r.createdAt, r.doneAt, r.doneCount,
            r.doneHistory, r.date,   r.start,  r.end,   r.updatedAt, r.repoId};
}

// $1 = row id (update) or owner id (insert); $2.. as params() above.
constexpr const char* kUpdateRow =
    "UPDATE todos SET text = $2, status = $3, once = $4::boolean, "
    "created_at = COALESCE(NULLIF($5, '')::timestamptz, created_at), "
    "done_at = NULLIF($6, '')::timestamptz, done_count = $7::int, "
    "done_history = $8::timestamptz[], scheduled_date = NULLIF($9, '')::date, "
    "start_time = NULLIF($10, ''), end_time = NULLIF($11, ''), "
    "updated_at = COALESCE(NULLIF($12, '')::timestamptz, updated_at) "
    "WHERE id = $1::int AND repo_id = $13";
constexpr const char* kInsertRow =
    "INSERT INTO todos (owner_id, text, status, once, created_at, done_at, done_count, "
    "done_history, scheduled_date, start_time, end_time, updated_at, repo_id) VALUES "
    "($1::int, $2, $3, $4::boolean, COALESCE(NULLIF($5, '')::timestamptz, NOW()), "
    "NULLIF($6, '')::timestamptz, $7::int, $8::timestamptz[], NULLIF($9, '')::date, "
    "NULLIF($10, ''), NULLIF($11, ''), COALESCE(NULLIF($12, '')::timestamptz, NOW()), $13)";

} // namespace

// ─── Status ─────────────────────────────────────────────────

JsonValue TodoSyncService::Status::toJson(bool writable) const {
    JsonValue j = JsonValue::object();
    j["state"] = !writable                ? "off"
                 : !reviewSha256.empty() ? "needs_review"
                 : !lastError.empty()    ? "offline"
                 : pending > 0           ? "pending"
                                         : "synced";
    j["synced_at"] = syncedAt.empty() ? JsonValue(nullptr) : JsonValue(syncedAt);
    j["pending"] = pending;
    j["error"] = lastError.empty() ? JsonValue(nullptr) : JsonValue(lastError);
    if (writable && !reviewSha256.empty()) {
        j["review"] = {{"sha256", reviewSha256},
                       {"commit", reviewCommit.empty() ? JsonValue(nullptr) : JsonValue(reviewCommit)}};
    } else {
        j["review"] = nullptr;
    }
    return j;
}

TodoSyncService::TodoSyncService(Database& db, AutomationStateService& state,
                                 AutomationTodoBackend* git)
    : db_(db), state_(state), git_(git) {}

TodoSyncService::~TodoSyncService() { stop(); }

std::optional<int> TodoSyncService::ownerId() { return state_.ownerUserId(); }

TodoSyncService::Status TodoSyncService::status(int ownerId) {
    Status s;
    auto row = db_.queryOne(
        "SELECT (st.imported_at IS NOT NULL) AS imported, st.synced_at, "
        "COALESCE(st.last_error, '') AS last_error, st.error_at, "
        "COALESCE(st.artifact_url, '') AS artifact_url, "
        "(SELECT COUNT(*) FROM todo_sync_ops WHERE owner_id = $1::int) AS pending "
        "FROM (SELECT 1) x LEFT JOIN todo_sync_state st ON st.owner_id = $1::int",
        {std::to_string(ownerId)});
    if (!row) return s;
    s.imported = row->getBool("imported");
    if (!row->isNull("synced_at")) s.syncedAt = pgToIso(row->get("synced_at"));
    s.lastError = row->get("last_error");
    if (!row->isNull("error_at")) s.errorAt = pgToIso(row->get("error_at"));
    s.artifactUrl = row->get("artifact_url");
    s.pending = row->getInt("pending");
    if (auto review = pendingReview()) {
        s.reviewSha256 = review->sha256;
        s.reviewCommit = review->commit;
    }
    return s;
}

// ─── Waking the thread ──────────────────────────────────────

void TodoSyncService::changed() {
    {
        std::lock_guard<std::mutex> lk(mutex_);
        // The first change of a burst sets the time; later ones ride along in the same batch.
        if (!dueAt_) dueAt_ = Clock::now() + std::chrono::milliseconds(kDebounceMs);
    }
    cv_.notify_all();
}

void TodoSyncService::requestPull(bool now) {
    {
        std::lock_guard<std::mutex> lk(mutex_);
        if (dueAt_ || (!now && Clock::now() - lastRun_ < std::chrono::seconds(kPullOnReadSeconds))) return;
        dueAt_ = Clock::now();
    }
    cv_.notify_all();
}

void TodoSyncService::start() {
    std::lock_guard<std::mutex> lk(mutex_);
    if (started_ || stopping_) return;
    started_ = true;
    thread_ = std::thread([this] { loop(); });
}

void TodoSyncService::stop() {
    {
        std::lock_guard<std::mutex> lk(mutex_);
        stopping_ = true;
    }
    cv_.notify_all();
    if (thread_.joinable()) thread_.join();
}

void TodoSyncService::loop() {
    std::unique_lock<std::mutex> lk(mutex_);
    while (!stopping_) {
        auto next = lastRun_ + std::chrono::seconds(kPullEverySeconds);
        if (dueAt_) next = std::min(next, *dueAt_);
        if (failures_ > 0) {
            // GitHub down: retry on a backoff (5 s, 10 s, 20 s ... 5 min) and nothing
            // sooner, however many changes come in meanwhile (they wait in the queue).
            const int wait = std::min(kRetryMaxSeconds, kRetryMinSeconds << std::min(failures_ - 1, 10));
            next = lastRun_ + std::chrono::seconds(wait);
        }
        if (Clock::now() < next) {
            cv_.wait_until(lk, next);
            continue;
        }
        dueAt_.reset();
        lk.unlock();
        bool ok = false;
        try {
            ok = syncNow().isOk();
        } catch (const std::exception& e) {
            Logger::error(kLog, "To-do sync threw", {{"error", std::string(e.what())}});
        }
        lk.lock();
        lastRun_ = Clock::now();
        failures_ = ok ? 0 : failures_ + 1;
    }
}

// ─── One sync ───────────────────────────────────────────────

SvcResult<bool> TodoSyncService::syncNow() {
    std::lock_guard<std::mutex> lk(syncMutex_);
    auto owner = ownerId();
    if (!owner) return SvcResult<bool>::ok(false);
    return syncOnce(*owner);
}

SvcResult<bool> TodoSyncService::syncOnce(int ownerId) {
    using Res = SvcResult<bool>;
    // Changes not yet in the repo, oldest first, as todos.py apply ops.
    auto rows = db_.query(
        "SELECT o.op_key, o.verb, o.args::text AS args, o.todo_id, COALESCE(t.repo_id, '') AS repo_id, "
        "to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at "
        "FROM todo_sync_ops o JOIN todos t ON t.id = o.todo_id "
        "WHERE o.owner_id = $1::int ORDER BY o.id LIMIT $2::int",
        {std::to_string(ownerId), std::to_string(kMaxBatch)});
    JsonValue ops = JsonValue::array();
    for (const auto& r : rows) {
        JsonValue op = JsonValue::object();
        try {
            JsonValue args = JsonValue::parse(r.get("args"));
            if (args.is_object()) op = args;
        } catch (...) {
        }
        op["op_id"] = r.get("op_key");
        op["op"] = r.get("verb");
        op["ref"] = "r" + r.get("todo_id");
        op["at"] = r.get("at");
        if (!r.get("repo_id").empty()) op["id"] = r.get("repo_id");
        ops.push_back(std::move(op));
    }

    JsonValue doc;
    JsonValue results = JsonValue::array();
    bool paused = false;
    if (writable()) {
        auto out = git_->sync(ops, approvedScripts());
        if (out.isErr()) {
            recordFailure(ownerId, out.error().message);
            return Res::err(out.error());
        }
        noteScript(out.value());
        // Audit S-01: an untrusted todos.py ran nothing; the changes stay queued.
        paused = !out.value().scriptTrusted && !ops.empty();
        doc = std::move(out.value().doc);
        results = std::move(out.value().results);
    } else {
        // No clone: read-only, so nothing is queued; just read the repo's list.
        auto fetched = state_.fetchTodosDocNow();
        if (fetched.isErr()) {
            recordFailure(ownerId, "Could not read your to-do list from GitHub. Showing the last copy.");
            return Res::err(fetched.error());
        }
        doc = fetched.takeValue();
        ops = JsonValue::array();
    }
    if (!doc.is_object() || !doc.contains("items") || !doc["items"].is_array()) {
        const std::string msg = "The automation repo's to-do file is not readable.";
        recordFailure(ownerId, msg);
        return Res::err(ServiceError::badGateway(msg));
    }
    try {
        applyResults(ownerId, ops, results);
        reconcile(ownerId, doc);
    } catch (const std::exception& e) {
        Logger::error(kLog, "To-do sync could not update the database", {{"error", std::string(e.what())}});
        recordFailure(ownerId, "Could not save the synced list. Trying again shortly.");
        return Res::err(ServiceError::internal("To-do sync failed"));
    }
    recordSuccess(ownerId, doc);
    state_.primeTodos(doc);
    if (paused) {
        recordFailure(ownerId, kReviewMessage);
        return Res::err(ServiceError::conflict(kReviewMessage));
    }
    if (!ops.empty()) {
        Logger::info(kLog, "To-dos synced", {{"sent", static_cast<int>(ops.size())}});
    }
    return Res::ok(true);
}

void TodoSyncService::applyResults(int ownerId, const JsonValue& sent, const JsonValue& results) {
    const std::string owner = std::to_string(ownerId);
    for (size_t i = 0; i < results.size() && i < sent.size(); ++i) {
        const JsonValue& res = results[i];
        const JsonValue& op = sent[i];
        const std::string key = str(op, "op_id");
        const std::string row = str(op, "ref").substr(1);
        const std::string status = str(res, "status");
        const std::string id = str(res, "id");
        if (status == "stale" || status == "refused" || str(res, "was") == "stale" ||
            str(res, "was") == "refused") {
            // Newest wins / no longer fits: the repo's version stands (reconcile shows it).
            Logger::info(kLog, "A to-do change from Forge was not applied",
                         {{"verb", str(op, "op")}, {"status", status},
                          {"error", str(res, "error")}});
        }
        if (isRepoId(id)) {
            auto other = db_.queryOne(
                "SELECT id FROM todos WHERE owner_id = $1::int AND repo_id = $2 AND id <> $3::int",
                {owner, id, row});
            if (other) {
                // An add that turned out to be on the list already (duplicate): fold this
                // row into that one, with any later changes made to it.
                db_.execute("UPDATE todo_sync_ops SET todo_id = $1::int WHERE todo_id = $2::int",
                            {other->get("id"), row});
                db_.execute("DELETE FROM todos WHERE id = $1::int AND owner_id = $2::int AND repo_id IS NULL",
                            {row, owner});
            } else {
                db_.execute("UPDATE todos SET repo_id = $1 WHERE id = $2::int AND owner_id = $3::int "
                            "AND repo_id IS NULL",
                            {id, row, owner});
            }
        } else if (str(op, "op") == "add") {
            // An add todos.py refused outright: it can't exist in the repo.
            Logger::warn(kLog, "A to-do added in Forge was refused by the repo; removing it",
                         {{"error", str(res, "error")}});
            db_.execute("DELETE FROM todos WHERE id = $1::int AND owner_id = $2::int AND repo_id IS NULL",
                        {row, owner});
        }
        db_.execute("DELETE FROM todo_sync_ops WHERE op_key = $1", {key});
    }
}

void TodoSyncService::reconcile(int ownerId, const JsonValue& doc) {
    const std::string owner = std::to_string(ownerId);
    auto txr = db_.beginTransaction();
    if (!txr.isOk()) throw std::runtime_error("no transaction: " + txr.error());
    Transaction tx = txr.takeValue();
    // Lock the owner's rows: a change saved meanwhile waits for this, and one saved just
    // before is seen below (its todo_sync_ops row commits with it).
    auto rows = tx.query("SELECT id, COALESCE(repo_id, '') AS repo_id FROM todos "
                         "WHERE owner_id = $1::int FOR UPDATE",
                         {owner});
    std::set<std::string> busy;
    for (const auto& r : tx.query("SELECT DISTINCT todo_id FROM todo_sync_ops WHERE owner_id = $1::int",
                                  {owner})) {
        busy.insert(r.get("todo_id"));
    }
    std::unordered_map<std::string, std::string> byRepoId;  // repo_id -> row id
    for (const auto& r : rows) {
        if (!r.get("repo_id").empty()) byRepoId[r.get("repo_id")] = r.get("id");
    }
    std::set<std::string> seen;
    int added = 0, updated = 0, removed = 0, skipped = 0;
    for (const auto& item : doc["items"]) {
        auto r = fromRepo(item);
        if (!r) {
            ++skipped;
            continue;
        }
        if (!seen.insert(r->repoId).second) continue;
        auto at = byRepoId.find(r->repoId);
        if (at == byRepoId.end()) {
            tx.execute(kInsertRow, params(owner, *r));
            ++added;
        } else if (!busy.count(at->second)) {
            // Forge has no unsent change for it: the repo's version is the newest.
            tx.execute(kUpdateRow, params(at->second, *r));
            ++updated;
        }
    }
    for (const auto& [repoId, rowId] : byRepoId) {
        if (seen.count(repoId) || busy.count(rowId)) continue;
        // Pruned by todos.py (closed for 30 days) or removed by hand.
        tx.execute("DELETE FROM todos WHERE id = $1::int AND owner_id = $2::int", {rowId, owner});
        ++removed;
    }
    auto c = tx.commit();
    if (!c.isOk()) throw std::runtime_error("commit failed: " + c.error());
    if (added || removed || skipped) {
        Logger::info(kLog, "To-do list read from the repo",
                     {{"added", added}, {"updated", updated}, {"removed", removed}, {"skipped", skipped}});
    }
}

void TodoSyncService::recordSuccess(int ownerId, const JsonValue& doc) {
    const std::string url = str(doc, "artifact_url");
    db_.execute(
        "INSERT INTO todo_sync_state (owner_id, imported_at, synced_at, artifact_url) "
        "VALUES ($1::int, NOW(), NOW(), NULLIF($2, '')) "
        "ON CONFLICT (owner_id) DO UPDATE SET imported_at = COALESCE(todo_sync_state.imported_at, NOW()), "
        "synced_at = NOW(), last_error = NULL, error_at = NULL, artifact_url = NULLIF($2, '')",
        {std::to_string(ownerId), url});
}

// ─── Trusted todos.py (audit S-01) ──────────────────────────

namespace {

std::optional<JsonValue> readRuntimeJson(Database& db, const char* key) {
    auto row = db.queryOne("SELECT value FROM runtime_config WHERE key = $1", {key});
    if (!row) return std::nullopt;
    try {
        return JsonValue::parse(row->get("value"));
    } catch (...) {
        return std::nullopt;
    }
}

// updated_by stays empty: it references users(id) with no ON DELETE, so naming the admin
// there would block deleting that account. Who approved is in the JSON.
void writeRuntimeJson(Database& db, const char* key, const JsonValue& value) {
    db.execute(
        "INSERT INTO runtime_config (key, value, updated_at) VALUES ($1, $2, NOW()) "
        "ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = NULL",
        {key, value.dump()});
}

std::string nowIso() {
    const auto t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[32];
    std::strftime(buf, sizeof buf, "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buf;
}

}  // namespace

std::vector<std::string> TodoSyncService::approvedScripts() {
    std::vector<std::string> out;
    auto j = readRuntimeJson(db_, kApprovedKey);
    if (!j || !j->is_array()) return out;
    for (const auto& e : *j) {
        if (e.is_object() && e.contains("sha256") && e["sha256"].is_string()) {
            out.push_back(e["sha256"].get<std::string>());
        }
    }
    return out;
}

std::optional<TodoSyncService::ScriptReview> TodoSyncService::pendingReview() {
    auto j = readRuntimeJson(db_, kReviewKey);
    if (!j || !j->is_object()) return std::nullopt;
    ScriptReview r;
    r.sha256 = str(*j, "sha256");
    r.commit = str(*j, "commit");
    r.seenAt = str(*j, "seen_at");
    if (r.sha256.empty()) return std::nullopt;
    return r;
}

void TodoSyncService::noteScript(const AutomationTodoBackend::SyncOutcome& out) {
    auto current = pendingReview();
    if (out.scriptTrusted) {
        // Trusted again (approved, or the repo went back): nothing waits.
        if (current) db_.execute("DELETE FROM runtime_config WHERE key = $1", {kReviewKey});
        return;
    }
    // A missing script hashes to "": still a review, so sending stays paused.
    const std::string sha = out.scriptSha256.empty() ? "missing" : out.scriptSha256;
    if (current && current->sha256 == sha) return;  // already announced
    writeRuntimeJson(db_, kReviewKey,
                     {{"sha256", sha}, {"commit", out.commit}, {"seen_at", nowIso()}});
    Logger::warn(kLog, "The automation repo's todos.py is a new version; to-do sync paused",
                 {{"sha256", sha}, {"commit", out.commit}});
    if (alert_) {
        const std::string shortCommit = out.commit.substr(0, 7);
        alert_("Forge: to-do sync paused",
               "The automation repo's scripts/todos.py changed" +
                   (shortCommit.empty() ? std::string() : " (commit " + shortCommit + ")") +
                   ". Forge will not run it until an admin approves it in Settings.");
    }
}

SvcResult<void> TodoSyncService::approveScript(int adminId, const std::string& sha256) {
    auto review = pendingReview();
    if (!review || review->sha256 != sha256 || sha256.size() != 64) {
        return SvcResult<void>::err(ServiceError::conflict(
            "That version is not the one waiting for review. Reload and try again."));
    }
    JsonValue list = JsonValue::array();
    if (auto j = readRuntimeJson(db_, kApprovedKey); j && j->is_array()) list = *j;
    list.push_back({{"sha256", sha256}, {"commit", review->commit},
                    {"approved_at", nowIso()}, {"approved_by", adminId}});
    while (list.size() > kMaxApproved) list.erase(list.begin());
    writeRuntimeJson(db_, kApprovedKey, list);
    db_.execute("DELETE FROM runtime_config WHERE key = $1", {kReviewKey});
    Logger::warn(kLog, "An admin approved a new todos.py version",
                 {{"admin_id", adminId}, {"sha256", sha256}, {"commit", review->commit}});
    {
        // Sync at once: the paused syncs counted as failures, so drop their backoff.
        std::lock_guard<std::mutex> lk(mutex_);
        failures_ = 0;
        dueAt_ = Clock::now();
    }
    cv_.notify_all();
    return SvcResult<void>::ok();
}

void TodoSyncService::recordFailure(int ownerId, const std::string& message) {
    db_.execute(
        "INSERT INTO todo_sync_state (owner_id, last_error, error_at) VALUES ($1::int, $2, NOW()) "
        "ON CONFLICT (owner_id) DO UPDATE SET last_error = $2, error_at = NOW()",
        {std::to_string(ownerId), message});
}

} // namespace forge
