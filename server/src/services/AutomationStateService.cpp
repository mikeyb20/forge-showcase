#include "AutomationStateService.h"

#include "GitHubService.h"
#include "../db/Database.h"
#include "../util/BackgroundWorker.h"
#include "../util/Logger.h"
#include "../util/Pending.h"
#include "../util/StringUtil.h"

#include <algorithm>
#include <cctype>
#include <ctime>
#include <optional>
#include <utility>
#include <vector>

namespace forge {

namespace {

constexpr const char* kLog = "automation";

std::string isoUtcNow() {
    std::time_t t = std::time(nullptr);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buf;
}

std::string str(const JsonValue& obj, const char* key) {
    auto it = obj.find(key);
    return (it != obj.end() && it->is_string()) ? it->get<std::string>() : std::string();
}

// "YYYY-MM-DD" → days since the epoch, or nullopt when it is not a real date.
std::optional<int> dayNumber(const std::string& d) {
    if (d.size() != 10 || d[4] != '-' || d[7] != '-') return std::nullopt;
    for (size_t i : {0u, 1u, 2u, 3u, 5u, 6u, 8u, 9u}) {
        if (!std::isdigit(static_cast<unsigned char>(d[i]))) return std::nullopt;
    }
    std::chrono::year_month_day ymd{std::chrono::year{std::stoi(d.substr(0, 4))},
                                    std::chrono::month{static_cast<unsigned>(std::stoi(d.substr(5, 2)))},
                                    std::chrono::day{static_cast<unsigned>(std::stoi(d.substr(8, 2)))}};
    if (!ymd.ok()) return std::nullopt;
    return static_cast<int>(std::chrono::sys_days{ymd}.time_since_epoch().count());
}

bool isHttpUrl(const std::string& u) {
    return u.rfind("https://", 0) == 0 || u.rfind("http://", 0) == 0;
}

ServiceError badFile(const char* path) {
    return ServiceError::badGateway(std::string("Unexpected format in ") + path);
}

} // namespace

AutomationStateService::AutomationStateService(Database& db, GitHubService& github,
                                               AutomationImportConfig config, Clock clock)
    : db_(db),
      github_(github),
      config_(std::move(config)),
      clock_(clock ? std::move(clock) : Clock([] { return std::chrono::steady_clock::now(); })) {}

bool AutomationStateService::isOwner(int userId) {
    return config_.enabled() && !config_.ownerUsername.empty() &&
           db_.queryOne("SELECT 1 AS ok FROM users WHERE id = $1 AND username = $2",
                        {std::to_string(userId), config_.ownerUsername});
}

std::optional<int> AutomationStateService::ownerUserId() {
    if (!config_.enabled() || config_.ownerUsername.empty()) return std::nullopt;
    auto row = db_.queryOne("SELECT id FROM users WHERE username = $1", {config_.ownerUsername});
    if (!row) return std::nullopt;
    return row->getInt("id");
}

SvcResult<JsonValue> AutomationStateService::fetchTodosDocNow() {
    auto snap = refreshNow(kTodosPath);
    if (snap.isErr()) return SvcResult<JsonValue>::err(snap.error());
    if (snap.value().stale) {
        return SvcResult<JsonValue>::err(ServiceError::badGateway("Could not read the to-do list from GitHub"));
    }
    return SvcResult<JsonValue>::ok(snap.value().doc);
}

void AutomationStateService::primeTodos(JsonValue doc) {
    std::lock_guard<std::mutex> lock(cacheMutex_);
    cache_[kTodosPath] = {FileSnapshot{std::move(doc), isoUtcNow(), false},
                          clock_() + std::chrono::seconds(kCacheTtlSeconds)};
    failures_.erase(kTodosPath);
}

void AutomationStateService::expireTodos() {
    std::lock_guard<std::mutex> lock(cacheMutex_);
    auto it = cache_.find(kTodosPath);
    if (it != cache_.end()) it->second.expiresAt = clock_();
}

SvcResult<bool> AutomationStateService::checkAccess(int userId) {
    if (!config_.enabled()) {
        return SvcResult<bool>::err(ServiceError::serviceUnavailable("Automation repo not set"));
    }
    if (!isOwner(userId)) {
        return SvcResult<bool>::err(
            ServiceError::forbidden("Only the automation owner can see this"));
    }
    return SvcResult<bool>::ok(true);
}

SvcResult<AutomationStateService::FileSnapshot> AutomationStateService::refreshNow(
    const std::string& path) {
    using Res = SvcResult<FileSnapshot>;
    SvcResult<FileSnapshot> fresh = Res::err(badFile(path.c_str()));
    auto raw = github_.fetchFileRaw(config_.repo, path, config_.branch, kHttpTimeoutSeconds);
    if (raw.isErr()) {
        fresh = Res::err(raw.error());
    } else {
        try {
            JsonValue doc = JsonValue::parse(raw.value());
            if (doc.is_object()) fresh = Res::ok(FileSnapshot{std::move(doc), isoUtcNow(), false});
        } catch (...) {
        }
    }

    std::lock_guard<std::mutex> lock(cacheMutex_);
    if (fresh.isOk()) {
        cache_[path] = {fresh.value(), clock_() + std::chrono::seconds(kCacheTtlSeconds)};
        failures_.erase(path);
        return fresh;
    }
    Logger::warn(kLog, "Automation state read failed",
                 {{"repo", config_.repo}, {"path", path}, {"error", fresh.error().message}});
    const auto retryAt = clock_() + std::chrono::seconds(kFailureRetrySeconds);
    failures_.insert_or_assign(path, Failure{fresh.error(), retryAt});
    auto it = cache_.find(path);
    if (it == cache_.end()) return fresh;
    // Keep serving the last good copy, marked stale, and wait before asking GitHub again.
    it->second.snap.stale = true;
    it->second.expiresAt = retryAt;
    return Res::ok(it->second.snap);
}

void AutomationStateService::queueRefresh(const std::string& path) {
    if (!worker_) return;
    worker_->submit("automation|" + path, [this, path] { (void)refreshNow(path); });
}

SvcResult<std::optional<AutomationStateService::FileSnapshot>> AutomationStateService::readFile(
    const std::string& path) {
    using Res = SvcResult<std::optional<FileSnapshot>>;
    std::optional<FileSnapshot> cached;
    bool wait = false;  // a recent failure: don't ask GitHub again yet
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        auto it = cache_.find(path);
        if (it != cache_.end()) {
            if (clock_() < it->second.expiresAt) return Res::ok(it->second.snap);
            cached = it->second.snap;
        } else {
            auto f = failures_.find(path);
            wait = f != failures_.end() && clock_() < f->second.retryAt;
            if (wait && worker_) return Res::err(f->second.error);
        }
    }

    if (!worker_) {
        // Tests and tools: fetch on the caller's thread, as before item 27.
        auto r = refreshNow(path);
        if (r.isErr()) return Res::err(r.error());
        return Res::ok(std::optional<FileSnapshot>(r.takeValue()));
    }
    // Item 27: never wait on GitHub here. An expired copy is served as is while the
    // worker fetches a new one; nothing cached means "pending, ask again".
    queueRefresh(path);
    return Res::ok(std::move(cached));
}

void AutomationStateService::prefetch() {
    if (!config_.enabled() || !worker_) return;
    for (const char* path : {kTodosPath, kFocusPath, kNotesPath}) queueRefresh(path);
}

int AutomationStateService::warm(std::chrono::seconds ahead) {
    if (!config_.enabled() || !worker_) return 0;
    std::vector<std::string> paths;
    {
        std::lock_guard<std::mutex> lock(cacheMutex_);
        const auto soon = clock_() + ahead;
        for (const auto& [path, entry] : cache_) {
            if (entry.expiresAt <= soon) paths.push_back(path);
        }
    }
    int queued = 0;
    for (const auto& path : paths) {
        if (worker_->busy("automation|" + path)) continue;
        queueRefresh(path);
        ++queued;
    }
    return queued;
}

SvcResult<JsonValue> AutomationStateService::buildTodos(const JsonValue& doc,
                                                        const std::string& today) {
    using Res = SvcResult<JsonValue>;
    auto items = doc.find("items");
    if (!doc.is_object() || items == doc.end() || !items->is_array()) {
        return Res::err(badFile(kTodosPath));
    }
    const auto todayNum = dayNumber(today);

    struct TodoRow {
        std::string added;
        size_t order;
        JsonValue json;
    };
    std::vector<TodoRow> rows;
    std::vector<TodoRow> closed;  // done/dropped, kept by todos.py for 30 days
    for (const auto& it : *items) {
        if (!it.is_object()) continue;
        const std::string id = str(it, "id"), text = str(it, "text"), status = str(it, "status");
        if (id.empty() || text.empty()) continue;
        if (status == "done" || status == "dropped") {
            JsonValue row = JsonValue::object();
            row["id"] = id;
            row["text"] = text;
            row["added"] = str(it, "added");
            row["status"] = status;
            row["closed"] = str(it, "closed");
            auto once = it.find("once");
            row["once"] = once != it.end() && once->is_boolean() && once->get<bool>();
            const std::string lastDone = str(it, "last_done");
            row["last_done"] = lastDone.empty() ? JsonValue(nullptr) : JsonValue(lastDone);
            auto count = it.find("done_count");
            row["done_count"] = count != it.end() && count->is_number_integer() ? count->get<int>() : 0;
            row["stale"] = false;
            closed.push_back({str(it, "closed"), closed.size(), std::move(row)});
            continue;
        }
        if (status != "open" && status != "proposed" && status != "scheduled") continue;
        const std::string added = str(it, "added");

        JsonValue row = JsonValue::object();
        row["id"] = id;
        row["text"] = text;
        row["added"] = added;
        row["status"] = status;
        bool stale = false;
        if (status == "scheduled") {
            auto slot = it.find("scheduled");
            if (slot != it.end() && slot->is_object()) {
                if (auto d = str(*slot, "date"); !d.empty()) row["scheduled_date"] = d;
                if (auto s = str(*slot, "start"); !s.empty()) row["start"] = s;
                if (auto e = str(*slot, "end"); !e.empty()) row["end"] = e;
            }
        } else {
            // Same rule as scripts/todos.py view: age counts from the last
            // time a reusable item was done, else from when it was added.
            std::string since = str(it, "last_done");
            if (since.empty()) since = added;
            auto sinceNum = dayNumber(since);
            stale = todayNum && sinceNum && (*todayNum - *sinceNum) >= kStaleDays;
        }
        row["stale"] = stale;
        auto once = it.find("once");
        row["once"] = once != it.end() && once->is_boolean() && once->get<bool>();
        const std::string lastDone = str(it, "last_done");
        row["last_done"] = lastDone.empty() ? JsonValue(nullptr) : JsonValue(lastDone);
        auto count = it.find("done_count");
        row["done_count"] = count != it.end() && count->is_number_integer()
                                ? count->get<int>() : 0;
        rows.push_back({added, rows.size(), std::move(row)});
    }
    std::stable_sort(rows.begin(), rows.end(),
                     [](const TodoRow& a, const TodoRow& b) { return a.added < b.added; });

    JsonValue out = JsonValue::object();
    out["items"] = JsonValue::array();
    for (size_t i = 0; i < rows.size() && i < kMaxItems; ++i) out["items"].push_back(rows[i].json);
    out["truncated"] = rows.size() > kMaxItems;
    // Recently closed, newest first (fix list 2). A separate field, so readers of
    // `items` see exactly what they did before.
    std::stable_sort(closed.begin(), closed.end(),
                     [](const TodoRow& a, const TodoRow& b) { return a.added > b.added; });
    out["closed"] = JsonValue::array();
    for (size_t i = 0; i < closed.size() && i < kMaxItems; ++i) out["closed"].push_back(closed[i].json);
    const std::string artifact = str(doc, "artifact_url");
    out["artifact_url"] = isHttpUrl(artifact) ? JsonValue(artifact) : JsonValue(nullptr);
    return Res::ok(std::move(out));
}

namespace {

// One project-notes.json entry as the widgets and project pages show it.
JsonValue noteJson(const std::string& name, const JsonValue& note) {
    JsonValue p = JsonValue::object();
    p["name"] = name;
    p["note"] = str(note, "note");
    p["next_step"] = str(note, "next_step");
    p["updated_at"] = str(note, "updated_at");
    p["status"] = str(note, "status");
    const std::string maturity = str(note, "maturity");
    p["maturity"] = maturity.empty() ? JsonValue(nullptr) : JsonValue(maturity);
    return p;
}

} // namespace

SvcResult<JsonValue> AutomationStateService::buildFocusProjects(const JsonValue& focusDoc,
                                                                const JsonValue& notesDoc) {
    using Res = SvcResult<JsonValue>;
    auto focus = focusDoc.find("focus");
    if (!focusDoc.is_object() || focus == focusDoc.end() || !focus->is_array()) {
        return Res::err(badFile(kFocusPath));
    }
    const JsonValue empty = JsonValue::object();
    const JsonValue* notes = &empty;
    if (notesDoc.is_object()) {
        auto n = notesDoc.find("notes");
        if (n != notesDoc.end() && n->is_object()) notes = &*n;
    }

    JsonValue projects = JsonValue::array();
    size_t total = 0;
    for (const auto& f : *focus) {
        if (!f.is_string() || f.get<std::string>().empty()) continue;
        if (++total > kMaxItems) continue;
        const std::string name = f.get<std::string>();
        auto n = notes->find(name);
        const JsonValue& note = (n != notes->end() && n->is_object()) ? *n : empty;
        projects.push_back(noteJson(name, note));
    }
    JsonValue out = JsonValue::object();
    out["projects"] = std::move(projects);
    out["truncated"] = total > kMaxItems;
    return Res::ok(std::move(out));
}

SvcResult<JsonValue> AutomationStateService::getTodos(int userId, const std::string& todayIn) {
    using Res = SvcResult<JsonValue>;
    auto access = checkAccess(userId);
    if (access.isErr()) return Res::err(access.error());

    auto read = readFile(kTodosPath);
    if (read.isErr()) return Res::err(read.error());
    if (!read.value()) return Res::ok(pendingJson("fetching"));
    const FileSnapshot& file = *read.value();

    std::string today = todayIn;
    if (today.empty()) {
        try {
            auto row = db_.queryOne(
                "SELECT to_char((NOW() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS d",
                {config_.timezone});
            if (row) today = row->get("d");
        } catch (const std::exception& e) {
            Logger::warn(kLog, "Could not read today's date", {{"error", std::string(e.what())}});
        }
        if (today.empty()) return Res::err(ServiceError::internal("Could not read today's date"));
    }

    auto built = buildTodos(file.doc, today);
    if (built.isErr()) return built;
    JsonValue out = built.takeValue();
    out["fetched_at"] = file.fetchedAt;
    out["stale"] = file.stale;
    return Res::ok(std::move(out));
}

SvcResult<JsonValue> AutomationStateService::getFocusProjects(int userId) {
    using Res = SvcResult<JsonValue>;
    auto access = checkAccess(userId);
    if (access.isErr()) return Res::err(access.error());

    // Both reads first, so one call queues both fetches.
    auto focusRead = readFile(kFocusPath);
    auto notesRead = readFile(kNotesPath);
    if (focusRead.isErr()) return Res::err(focusRead.error());
    if (notesRead.isErr()) return Res::err(notesRead.error());
    if (!focusRead.value() || !notesRead.value()) return Res::ok(pendingJson("fetching"));
    const FileSnapshot& focus = *focusRead.value();
    const FileSnapshot& notes = *notesRead.value();

    auto built = buildFocusProjects(focus.doc, notes.doc);
    if (built.isErr()) return built;
    JsonValue out = built.takeValue();
    out["fetched_at"] = std::min(focus.fetchedAt, notes.fetchedAt);
    out["stale"] = focus.stale || notes.stale;
    return Res::ok(std::move(out));
}

JsonValue AutomationStateService::buildProjectNote(const JsonValue& notesDoc,
                                                  const std::string& repoName) {
    if (repoName.empty() || !notesDoc.is_object()) return JsonValue(nullptr);
    auto n = notesDoc.find("notes");
    if (n == notesDoc.end() || !n->is_object()) return JsonValue(nullptr);
    const std::string want = StringUtil::toLower(repoName);
    for (auto it = n->begin(); it != n->end(); ++it) {
        if (StringUtil::toLower(it.key()) == want && it.value().is_object()) {
            return noteJson(it.key(), it.value());
        }
    }
    return JsonValue(nullptr);
}

SvcResult<JsonValue> AutomationStateService::getProjectNote(int userId,
                                                            const std::string& repoName) {
    using Res = SvcResult<JsonValue>;
    auto access = checkAccess(userId);
    if (access.isErr()) return Res::err(access.error());
    auto read = readFile(kNotesPath);
    if (read.isErr()) return Res::err(read.error());
    if (!read.value()) return Res::ok(pendingJson("fetching"));
    const FileSnapshot& file = *read.value();
    JsonValue out = JsonValue::object();
    out["note"] = buildProjectNote(file.doc, repoName);
    out["fetched_at"] = file.fetchedAt;
    out["stale"] = file.stale;
    return Res::ok(std::move(out));
}

} // namespace forge
