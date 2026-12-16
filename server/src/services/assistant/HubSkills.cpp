// M-26 Assistant skills (F-31, D-68, AC-200 to AC-225): music, to-dos, exchange rates,
// calculate, today's brief, project status, storage and backup facts.
//
// Rules every skill here keeps:
//  - It runs as the caller through the service the matching REST route uses (AC-200).
//  - Its one-line `message` holds fixed words, counts, dates, public rates and only text the
//    user typed (the skill's own args); anything it reads from the hub goes in `data`
//    (AC-201, AC-202). Clients send `message` back to the model as history.
//  - Arguments are free text matched here, inside Forge; nothing read is sent to a model.

#include "AssistantSkills.h"
#include "SkillHelpers.h"

#include "../AutomationStateService.h"
#include "../ExchangeRateService.h"
#include "../MediaService.h"
#include "../NoteService.h"
#include "../ProjectService.h"
#include "../SystemStatsService.h"
#include "../TodoService.h"
#include "../../db/Database.h"
#include "../../db/SqlTime.h"
#include "../../util/Logger.h"
#include "../../util/Pending.h"
#include "../../util/Quota.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <ctime>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace forge {

namespace {

using namespace skills;

constexpr size_t kMaxChoices = 5;        // AC-205, AC-210: up to 5 to tap
constexpr size_t kMaxQueue = 500;        // tracks handed to the player at once
constexpr int kTrackPage = 200;
constexpr int kMaxTrackPages = 25;       // 5000 tracks scanned at most
constexpr int kTodoPage = 100;
constexpr int kMaxTodoPages = 5;
constexpr int64_t kBackupOverdueSeconds = 26 * 3600;  // BackupAlertService::kStaleAfterSeconds

std::string quoted(const std::string& s) { return "\"" + s + "\""; }

std::string plural(size_t n, const std::string& one, const std::string& many) {
    return std::to_string(n) + " " + (n == 1 ? one : many);
}

std::string jsonStr(const JsonValue& j, const char* key) {
    if (!j.contains(key) || !j[key].is_string()) return "";
    return j[key].get<std::string>();
}

// ─── Dates ──────────────────────────────────────────────────

constexpr const char* kWeekdays[] = {"Sunday", "Monday", "Tuesday", "Wednesday",
                                     "Thursday", "Friday", "Saturday"};
constexpr const char* kMonths[] = {"January", "February", "March", "April", "May", "June",
                                   "July", "August", "September", "October", "November",
                                   "December"};

std::optional<std::time_t> civilDate(const std::string& ymd) {
    int y = 0, m = 0, d = 0;
    if (ymd.size() < 10 || std::sscanf(ymd.c_str(), "%4d-%2d-%2d", &y, &m, &d) != 3) {
        return std::nullopt;
    }
    if (m < 1 || m > 12 || d < 1 || d > 31) return std::nullopt;
    std::tm tm{};
    tm.tm_year = y - 1900;
    tm.tm_mon = m - 1;
    tm.tm_mday = d;
    tm.tm_hour = 12;
    return timegm(&tm);
}

// "Tuesday, December 8"; the raw text if it is not a date.
std::string longDate(const std::string& ymd) {
    auto t = civilDate(ymd);
    if (!t) return ymd;
    std::tm tm{};
    gmtime_r(&*t, &tm);
    return std::string(kWeekdays[tm.tm_wday]) + ", " + kMonths[tm.tm_mon] + " " +
           std::to_string(tm.tm_mday);
}

// Whole days from `from` to `to` (both YYYY-MM-DD...); nullopt if either is not a date.
std::optional<int> daysBetween(const std::string& from, const std::string& to) {
    auto a = civilDate(from), b = civilDate(to);
    if (!a || !b) return std::nullopt;
    return static_cast<int>(std::llround(std::difftime(*b, *a) / 86400.0));
}

// The day a report belongs to (AC-58): its created_at is 00:00 of the file's date in the
// import zone, so 12 hours later in UTC is still that date for any zone UTC-12..UTC+11.
// Same rule as reportDay() in @forge/sdk.
std::string reportDay(const std::string& createdAt) {
    auto epoch = pgToEpochSeconds(createdAt);
    if (!epoch) return "";
    std::time_t t = static_cast<std::time_t>(*epoch + 12 * 3600);
    std::tm tm{};
    gmtime_r(&t, &tm);
    char buf[16];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d", &tm);
    return buf;
}

// ─── Matching ───────────────────────────────────────────────

// Case-insensitive: every exact name match if any, else every partial one (AC-204).
template <typename T, typename NameFn>
std::vector<const T*> matchName(const std::vector<T>& items, const std::string& want,
                                NameFn name) {
    std::vector<const T*> exact, partial;
    const std::string w = lowerCase(want);
    for (const auto& it : items) {
        const std::string n = lowerCase(name(it));
        if (n.empty()) continue;
        if (n == w) exact.push_back(&it);
        else if (n.find(w) != std::string::npos) partial.push_back(&it);
    }
    return exact.empty() ? partial : exact;
}

// ─── Music ──────────────────────────────────────────────────

// The player needs only these fields; the same shape from tracks and playlists.
JsonValue trackJson(const JsonValue& t) {
    JsonValue out = JsonValue::object();
    for (const char* k : {"file_id", "filename", "title", "artist", "album", "duration_seconds",
                          "cover_art_url"}) {
        out[k] = t.contains(k) ? t[k] : JsonValue(nullptr);
    }
    return out;
}

std::string trackName(const JsonValue& t) {
    std::string title = jsonStr(t, "title");
    return title.empty() ? jsonStr(t, "filename") : title;
}

// The caller's own audio files, in the order they were added (oldest first).
SvcResult<std::vector<JsonValue>> allTracks(MediaService& media, int userId) {
    std::vector<JsonValue> out;
    std::string cursorAt, cursorId;
    for (int pageNo = 0; pageNo < kMaxTrackPages; ++pageNo) {
        auto res = media.listTracks(userId, cursorAt, cursorId, kTrackPage);
        if (res.isErr()) return SvcResult<std::vector<JsonValue>>::err(res.error());
        const auto& v = res.value();
        for (const auto& t : v.value("tracks", JsonValue::array())) out.push_back(t);
        if (!v.value("has_more", false) || !v.contains("next_cursor")) break;
        const auto& nc = v["next_cursor"];
        cursorAt = jsonStr(nc, "created_at");
        cursorId = nc.contains("id") && nc["id"].is_number()
                       ? std::to_string(nc["id"].get<long long>())
                       : jsonStr(nc, "id");
        if (cursorAt.empty() || cursorId.empty()) break;
    }
    std::reverse(out.begin(), out.end());
    return SvcResult<std::vector<JsonValue>>::ok(std::move(out));
}

struct MusicMatch {
    std::string name;      // hub text: data only
    std::string subtitle;  // hub text: data only
    JsonValue tracks = JsonValue::array();
    int playlistId = 0;    // playlists: tracks are read once chosen
};

JsonValue capQueue(const JsonValue& tracks) {
    JsonValue out = JsonValue::array();
    for (const auto& t : tracks) {
        if (out.size() >= kMaxQueue) break;
        out.push_back(trackJson(t));
    }
    return out;
}

SvcResult<JsonValue> playlistTracks(MediaService& media, int playlistId, int userId) {
    auto res = media.getPlaylistWithTracks(playlistId, userId);
    if (res.isErr()) return SvcResult<JsonValue>::err(res.error());
    return SvcResult<JsonValue>::ok(res.value().value("tracks", JsonValue::array()));
}

Out playMusic(MediaService& media, const SkillCall& c) {
    const std::string what = c.args["what"].get<std::string>();
    const std::string query = c.args["query"].get<std::string>();

    std::vector<MusicMatch> candidates;
    if (what == "playlist") {
        // The caller's own playlists, through the same call as GET /media/playlists. Another
        // user's playlist never matches (AC-205).
        auto res = media.listPlaylists(c.userId);
        if (res.isErr()) return Out::err(res.error());
        const auto& v = res.value();
        const JsonValue& list = v.is_array() ? v : v.value("playlists", JsonValue::array());
        for (const auto& p : list) {
            MusicMatch m;
            m.name = jsonStr(p, "name");
            m.playlistId = p.value("id", 0);
            m.subtitle = plural(static_cast<size_t>(p.value("track_count", 0)), "track", "tracks");
            candidates.push_back(std::move(m));
        }
    } else {
        auto tracks = allTracks(media, c.userId);
        if (tracks.isErr()) return Out::err(tracks.error());
        if (what == "album") {
            for (const auto& t : tracks.value()) {
                const std::string album = jsonStr(t, "album");
                if (album.empty()) continue;
                auto it = std::find_if(candidates.begin(), candidates.end(),
                                       [&](const MusicMatch& m) { return m.name == album; });
                if (it == candidates.end()) {
                    MusicMatch m;
                    m.name = album;
                    m.subtitle = jsonStr(t, "artist");
                    candidates.push_back(std::move(m));
                    it = std::prev(candidates.end());
                }
                it->tracks.push_back(t);
            }
        } else {
            for (const auto& t : tracks.value()) {
                MusicMatch m;
                m.name = trackName(t);
                m.subtitle = jsonStr(t, "artist");
                m.tracks.push_back(t);
                candidates.push_back(std::move(m));
            }
        }
    }

    auto found = matchName(candidates, query, [](const MusicMatch& m) { return m.name; });
    const std::string noun = what == "album" ? "album" : what == "playlist" ? "playlist" : "track";
    if (found.empty()) {
        return Out::err(ServiceError::notFound("No " + noun + " in your music matches " +
                                               quoted(query) + "."));
    }
    auto tracksOf = [&](const MusicMatch& m) -> SvcResult<JsonValue> {
        if (m.playlistId > 0) return playlistTracks(media, m.playlistId, c.userId);
        return SvcResult<JsonValue>::ok(m.tracks);
    };

    if (found.size() > 1) {
        // Nothing plays; the user taps one (AC-205). Each choice carries its queue, so the tap
        // plays it on the device without another question.
        JsonValue choices = JsonValue::array();
        for (size_t i = 0; i < found.size() && i < kMaxChoices; ++i) {
            auto tracks = tracksOf(*found[i]);
            if (tracks.isErr()) continue;
            choices.push_back({{"label", found[i]->name},
                               {"subtitle", found[i]->subtitle},
                               {"tracks", capQueue(tracks.value())}});
        }
        return done({{"kind", "choices"}, {"action", "play"}, {"what", what},
                     {"total", found.size()}, {"choices", std::move(choices)},
                     {"page", page("music", "/music", "Music")}},
                    "Several " + noun + "s match " + quoted(query) + ". Tap the one to play.");
    }

    auto tracks = tracksOf(*found[0]);
    if (tracks.isErr()) return Out::err(tracks.error());
    JsonValue queue = capQueue(tracks.value());
    if (queue.empty()) {
        return Out::err(ServiceError::notFound("That " + noun + " has no tracks."));
    }
    const size_t n = queue.size();
    return done({{"kind", "play"}, {"what", what}, {"name", found[0]->name},
                 {"tracks", std::move(queue)}, {"page", page("music", "/music", "Music")}},
                "Playing the " + noun + " " + quoted(query) +
                    (n > 1 ? " (" + plural(n, "track", "tracks") + ")." : "."));
}

// ─── To-dos ─────────────────────────────────────────────────

struct TodoList {
    std::vector<JsonValue> items;  // oldest first
    bool stale = false;
    JsonValue fetchedAt = nullptr;
    std::string source;
};

long long todoIdNumber(const JsonValue& item) {
    std::string id = jsonStr(item, "id");
    std::string digits;
    for (char ch : id) {
        if (ch >= '0' && ch <= '9') digits += ch;
    }
    if (digits.empty() || digits.size() > 15) return 0;
    return std::stoll(digits);
}

// The caller's own list through TodoService (the table, or the automation list for its
// owner), every page, oldest first (AC-208).
SvcResult<TodoList> readTodos(TodoService& todos, int userId, const std::string& status) {
    TodoList out;
    TodoListQuery q;
    q.status = status;
    q.limit = kTodoPage;
    for (int pageNo = 0; pageNo < kMaxTodoPages; ++pageNo) {
        auto res = todos.list(userId, q);
        if (res.isErr()) return SvcResult<TodoList>::err(res.error());
        const auto& v = res.value();
        // Item 27: skills never wait on GitHub; the first read only queues the fetch.
        if (isPending(v)) {
            return SvcResult<TodoList>::err(ServiceError::serviceUnavailable(
                "Your to-do list is still loading from GitHub. Ask again in a moment."));
        }
        for (const auto& it : v.value("items", JsonValue::array())) out.items.push_back(it);
        if (pageNo == 0) {
            out.stale = v.value("stale", false);
            out.fetchedAt = v.contains("fetched_at") ? v["fetched_at"] : JsonValue(nullptr);
            out.source = jsonStr(v, "source");
        }
        if (!v.value("has_more", false)) break;
        q.cursor = jsonStr(v, "next_cursor");
        if (q.cursor.empty()) break;
    }
    std::stable_sort(out.items.begin(), out.items.end(), [](const JsonValue& a, const JsonValue& b) {
        const std::string ca = jsonStr(a, "created_at"), cb = jsonStr(b, "created_at");
        if (ca != cb) return ca < cb;
        return todoIdNumber(a) < todoIdNumber(b);
    });
    return SvcResult<TodoList>::ok(std::move(out));
}

JsonValue todoItem(const JsonValue& t) {
    return {{"id", t.value("id", "")}, {"text", t.value("text", "")},
            {"stale", t.value("stale", false)}, {"once", t.value("once", false)},
            {"done_count", t.value("done_count", 0)}, {"created_at", t.value("created_at", "")}};
}

// Before fix list 41 the automation owner's changes were queued jobs (AC-209) the client
// polled on GET /api/v1/todos/jobs/:id. Every change is saved at once now; this stays
// for a backend that queues again.
JsonValue jobData(const char* kind, const JsonValue& body) {
    return {{"kind", kind}, {"job_id", body.value("job_id", "")},
            {"poll_after_ms", body.value("poll_after_ms", 500)},
            {"page", page("home", "/", "Dashboard")}};
}

Out listTodos(TodoService& todos, const SkillCall& c) {
    auto list = readTodos(todos, c.userId, "open");
    if (list.isErr()) return Out::err(list.error());
    const auto& l = list.value();
    JsonValue items = JsonValue::array();
    size_t stale = 0;
    for (const auto& t : l.items) {
        if (t.value("stale", false)) ++stale;
        items.push_back(todoItem(t));
    }
    std::string msg = l.items.empty()
                          ? "Your to-do list is empty."
                          : "You have " + plural(l.items.size(), "open to-do", "open to-dos") +
                                (stale > 0 ? " (" + std::to_string(stale) + " stale)." : ".");
    if (l.stale) {
        // Fix list 41: the list and every change are in Forge; only the sync is behind.
        std::string at = l.fetchedAt.is_string() ? l.fetchedAt.get<std::string>() : "";
        msg += " The automation repo could not be reached" +
               (at.empty() ? std::string() : " since " + at) +
               ", so changes made there since then may be missing; changes made here will sync "
               "when it is back.";
    }
    return done({{"kind", "todos"}, {"items", std::move(items)}, {"stale", l.stale},
                 {"fetched_at", l.fetchedAt}, {"source", l.source},
                 {"page", page("home", "/", "Dashboard")}},
                msg);
}

Out addTodo(TodoService& todos, const SkillCall& c) {
    const std::string text = c.args["text"].get<std::string>();
    auto res = todos.add(c.userId, text, false);
    if (res.isErr()) return Out::err(res.error());  // nothing half-written (AC-119, AC-211)
    const auto& r = res.value();
    if (r.queued) {
        return done(jobData("todo_job", r.body), "Saving " + quoted(text) + " to your list.");
    }
    return done({{"kind", "todo_added"}, {"todo", todoItem(r.body)},
                 {"page", page("home", "/", "Dashboard")}},
                "Added " + quoted(text) + " to your list.");
}

Prep prepareDoneTodo(TodoService& todos, const SkillCall& c) {
    const std::string text = c.args["text"].get<std::string>();
    auto open = readTodos(todos, c.userId, "open");
    if (open.isErr()) return Prep::err(open.error());
    auto found = matchName(open.value().items, text,
                           [](const JsonValue& t) { return jsonStr(t, "text"); });
    if (found.empty()) {
        // Already closed? (the table keeps closed items; todos.py prunes them)
        for (const char* status : {"done", "dropped"}) {
            auto closed = readTodos(todos, c.userId, status);
            if (closed.isErr()) continue;
            auto hit = matchName(closed.value().items, text,
                                 [](const JsonValue& t) { return jsonStr(t, "text"); });
            if (!hit.empty()) {
                return Prep::err(ServiceError::conflict(
                    "The to-do matching " + quoted(text) + " is already " + status + "."));
            }
        }
        return Prep::err(ServiceError::notFound("No open to-do matches " + quoted(text) + "."));
    }
    if (found.size() > 1) {
        // No card: each choice gets its own token and tapping it confirms that one (AC-210).
        PreparedAction p;
        p.summary = "Several to-dos match " + quoted(text) + ". Tap the one that is done.";
        p.data = {{"kind", "choices"}, {"action", "todo_done"}, {"total", found.size()}};
        for (size_t i = 0; i < found.size() && i < kMaxChoices; ++i) {
            const JsonValue& t = *found[i];
            p.choices.push_back({{{"todo_id", t.value("id", "")}},
                                 {{"label", t.value("text", "")}, {"todo", todoItem(t)}}});
        }
        return Prep::ok(std::move(p));
    }
    const JsonValue& t = *found[0];
    PreparedAction p;
    p.resolvedArgs = {{"todo_id", t.value("id", "")}};
    // The card names the item from data; the message keeps only the user's words (AC-202).
    p.summary = lowerCase(jsonStr(t, "text")) == lowerCase(text)
                    ? "Mark " + quoted(text) + " done?"
                    : "Mark the to-do matching " + quoted(text) + " done?";
    p.data = {{"kind", "todo_confirm"}, {"todo", todoItem(t)}};
    return Prep::ok(std::move(p));
}

Out runDoneTodo(TodoService& todos, const SkillCall& c) {
    auto res = todos.done(c.userId, c.args["todo_id"].get<std::string>());
    if (res.isErr()) return Out::err(res.error());
    const auto& r = res.value();
    if (r.queued) return done(jobData("todo_job", r.body), "Marking it done.");
    const JsonValue& item = r.body;
    if (item.value("status", "") == "open") {
        // Reusable: done records a completion and keeps it on the list (AC-120).
        const int n = item.value("done_count", 0);
        return done({{"kind", "todo_done"}, {"todo", todoItem(item)}, {"reopened", true}},
                    "Done. It stays on your list (done " + plural(static_cast<size_t>(n), "time", "times") + ").");
    }
    return done({{"kind", "todo_done"}, {"todo", todoItem(item)}, {"reopened", false}},
                "Done. It is off your list.");
}

// ─── Exchange rates ─────────────────────────────────────────

std::string upper(std::string s) {
    for (auto& ch : s) ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
    return s;
}

bool isCurrencyCode(const std::string& s) {
    if (s.size() != 3) return false;
    return std::all_of(s.begin(), s.end(), [](char ch) { return ch >= 'A' && ch <= 'Z'; });
}

std::string fixed(double v, int places) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", places, v);
    return buf;
}

struct CadRate {
    double rate = 1.0;  // CAD per unit
    std::string date;
    bool stale = false;
    bool pending = false;  // not cached yet; the background worker is fetching it (item 18)
};

SvcResult<CadRate> cadRate(ExchangeRateService& rates, const std::string& code) {
    if (code == "CAD") return SvcResult<CadRate>::ok(CadRate{});
    // Skills run on the event loop: cache only, never a wait on the Bank (item 18).
    auto peeked = rates.peekRate("FX" + code + "CAD");
    if (peeked.isOk() && !peeked.value()) {
        CadRate pending;
        pending.pending = true;
        return SvcResult<CadRate>::ok(pending);
    }
    auto res = peeked.isErr() ? SvcResult<JsonValue>::err(peeked.error())
                              : SvcResult<JsonValue>::ok(*peeked.value());
    if (res.isErr()) {
        if (res.error().code == ErrorCode::NotFound || res.error().code == ErrorCode::BadRequest) {
            return SvcResult<CadRate>::err(ServiceError::notFound(
                "The Bank of Canada does not publish a rate for " + code + "."));
        }
        return SvcResult<CadRate>::err(
            ServiceError::badGateway("The exchange rate is unavailable right now."));
    }
    const auto& v = res.value();
    CadRate r;
    r.rate = v.contains("rate") && v["rate"].is_number() ? v["rate"].get<double>() : 0.0;
    r.date = jsonStr(v, "date");
    r.stale = v.value("stale", false);
    if (!(r.rate > 0)) {
        return SvcResult<CadRate>::err(
            ServiceError::badGateway("The exchange rate is unavailable right now."));
    }
    return SvcResult<CadRate>::ok(r);
}

Out exchangeRate(ExchangeRateService& rates, const SkillCall& c) {
    const std::string from = upper(c.args["from"].get<std::string>());
    const std::string to = upper(c.args.value("to", std::string("CAD")));
    const double amount = c.args.contains("amount") ? c.args["amount"].get<double>() : 1.0;
    for (const auto& code : {from, to}) {
        if (!isCurrencyCode(code)) {
            return Out::err(ServiceError::badRequest(quoted(code) + " is not a currency code."));
        }
    }
    auto a = cadRate(rates, from);
    if (a.isErr()) return Out::err(a.error());
    auto b = cadRate(rates, to);
    if (b.isErr()) return Out::err(b.error());
    if (a.value().pending || b.value().pending) {
        // The reply card shows the rates widget for these series, which asks the dashboard
        // route until the rate is in.
        JsonValue series = JsonValue::array();
        for (const auto& code : {from, to}) {
            if (code != "CAD") series.push_back("FX" + code + "CAD");
        }
        return done({{"kind", "widget"}, {"widget", "rates"}, {"pending", true},
                     {"series", std::move(series)}, {"from", from}, {"to", to},
                     {"amount", amount}, {"source", "Bank of Canada"}},
                    "Still fetching the Bank of Canada rate; it shows here in a moment. "
                    "Ask again for the converted amount.");
    }

    // Through CAD when neither side is CAD (AC-213): from→CAD→to.
    const double rate = a.value().rate / b.value().rate;
    const bool viaCad = from != "CAD" && to != "CAD" && from != to;
    std::string date = a.value().date;
    if (date.empty() || (!b.value().date.empty() && b.value().date < date)) date = b.value().date;
    const bool stale = a.value().stale || b.value().stale;
    const bool sameDay = !viaCad || a.value().date == b.value().date;

    const std::string amountText =
        std::floor(amount) == amount && amount < 1e15 ? fixed(amount, 0) : fixed(amount, 2);
    std::string msg = amountText + " " + from + " = " + fixed(amount * rate, 2) + " " + to +
                      " (rate " + fixed(rate, 4) + (date.empty() ? "" : ", " + date) +
                      ", Bank of Canada";
    if (viaCad) msg += ", worked out through CAD";
    if (!sameDay) msg += " from the latest rate of each";
    msg += ")";
    if (stale) msg += ". The Bank could not be reached; this is the last rate Forge has";
    msg += ".";
    return done({{"kind", "exchange_rate"}, {"from", from}, {"to", to}, {"amount", amount},
                 {"result", std::round(amount * rate * 100.0) / 100.0},
                 {"rate", std::round(rate * 10000.0) / 10000.0}, {"date", date},
                 {"via_cad", viaCad}, {"stale", stale}, {"source", "Bank of Canada"}},
                msg);
}

// ─── Today's brief ──────────────────────────────────────────

Out todaysBrief(NoteService& notes, const SkillCall& c) {
    NoteListFilter filter;
    filter.kind = "report";
    auto res = notes.listNotes(c.userId, "", 1, filter);
    if (res.isErr()) return Out::err(res.error());
    const auto list = res.value().value("notes", JsonValue::array());
    if (list.empty()) return done({{"kind", "report_none"}}, "You have no briefs yet.");

    // Same rule as the Today's brief card (AC-58): the newest report, if it is for today in
    // the caller's own time zone (now_local from the client).
    const JsonValue& latest = list[0];
    const int id = latest.value("id", 0);
    const std::string day = reportDay(jsonStr(latest, "created_at"));
    const std::string today = c.nowLocal.substr(0, 10);
    JsonValue data = {{"note_id", id}, {"date", day},
                      {"page", page("brief", "/notes/" + std::to_string(id) + "?kind=report",
                                    "Brief")}};
    if (!day.empty() && day == today) {
        // Opened in the reader; the text is not sent to the model or summarised (Q-51).
        data["kind"] = "open_report";
        return done(std::move(data), "Opening today's brief (" + longDate(day) + ").");
    }
    data["kind"] = "report_latest";
    return done(std::move(data),
                "No brief yet today. The latest is from " + longDate(day) + ".");
}

// ─── Project status ─────────────────────────────────────────

Out projectStatus(ProjectService* projects, AutomationStateService* automation,
                  const SkillCall& c) {
    const std::string name = c.args.value("name", std::string());
    const std::string today = c.nowLocal.substr(0, 10);

    // Focus projects: the automation owner only (AC-219, AC-221).
    JsonValue focus = JsonValue::array();
    bool stale = false;
    JsonValue fetchedAt = nullptr;
    bool focusUnavailable = false;
    bool focusPending = false;
    if (automation && automation->isOwner(c.userId)) {
        auto res = automation->getFocusProjects(c.userId);
        if (res.isOk() && isPending(res.value())) {
            focusPending = true;  // item 27: the fetch is queued, not waited on
        } else if (res.isOk()) {
            const auto& v = res.value();
            stale = v.value("stale", false);
            fetchedAt = v.contains("fetched_at") ? v["fetched_at"] : JsonValue(nullptr);
            for (const auto& p : v.value("projects", JsonValue::array())) {
                JsonValue f = {{"name", p.value("name", "")}, {"status", p.value("status", JsonValue(nullptr))},
                               {"maturity", p.contains("maturity") ? p["maturity"] : JsonValue(nullptr)},
                               {"next_step", p.contains("next_step") ? p["next_step"] : JsonValue(nullptr)},
                               {"updated_at", p.contains("updated_at") ? p["updated_at"] : JsonValue(nullptr)},
                               {"note_age_days", nullptr}};
                if (p.contains("updated_at") && p["updated_at"].is_string()) {
                    if (auto d = daysBetween(p["updated_at"].get<std::string>(), today)) {
                        f["note_age_days"] = *d;
                    }
                }
                focus.push_back(std::move(f));
            }
        } else {
            focusUnavailable = true;
        }
    }

    // The caller's own Forge projects (owner filter), as GET /api/v1/projects?owner=me.
    JsonValue own = JsonValue::array();
    if (projects) {
        auto res = projects->listProjects(c.userId, "", 100, "", c.userId, false);
        if (res.isErr()) return Out::err(res.error());
        for (const auto& p : res.value().value("projects", JsonValue::array())) {
            if (p.value("owner_id", c.userId) != c.userId) continue;
            own.push_back({{"id", p.value("id", 0)}, {"title", p.value("title", "")},
                           {"status", p.contains("status") ? p["status"] : JsonValue(nullptr)},
                           {"area", p.contains("area") ? p["area"] : JsonValue(nullptr)}});
        }
    }

    bool unmatched = false;
    if (!name.empty()) {
        const std::string w = lowerCase(name);
        auto pick = [&](const JsonValue& arr, const char* key) {
            JsonValue exact = JsonValue::array(), partial = JsonValue::array();
            for (const auto& p : arr) {
                const std::string n = lowerCase(jsonStr(p, key));
                if (n == w) exact.push_back(p);
                else if (n.find(w) != std::string::npos) partial.push_back(p);
            }
            return std::make_pair(exact, partial);
        };
        auto [fe, fp] = pick(focus, "name");
        auto [oe, op] = pick(own, "title");
        if (!fe.empty() || !oe.empty()) {
            focus = fe;
            own = oe;
        } else if (!fp.empty() || !op.empty()) {
            focus = fp;
            own = op;
        } else {
            unmatched = true;  // keep every project: the names to pick (AC-220)
        }
    }

    JsonValue data = {{"kind", "projects"}, {"focus", focus}, {"projects", own},
                      {"stale", stale}, {"fetched_at", fetchedAt},
                      {"focus_unavailable", focusUnavailable}, {"focus_pending", focusPending},
                      {"unmatched", unmatched},
                      {"page", page("projects", "/projects", "Projects")}};
    std::string msg;
    if (unmatched) {
        msg = "No project matches " + quoted(name) + ". Here are the names to pick from.";
    } else {
        const size_t total = focus.size() + own.size();
        if (total == 0) msg = name.empty() ? "You have no projects yet." : "No project matches.";
        else if (!focus.empty()) msg = plural(focus.size(), "focus project", "focus projects") +
                                       " and " + plural(own.size(), "Forge project", "Forge projects") + ".";
        else msg = plural(own.size(), "project", "projects") + ".";
    }
    if (stale) {
        std::string at = fetchedAt.is_string() ? fetchedAt.get<std::string>() : "";
        msg += " Focus projects are the last copy" + (at.empty() ? std::string() : " from " + at) +
               "; GitHub could not be reached.";
    }
    if (focusUnavailable) msg += " Focus projects are unavailable right now.";
    if (focusPending) msg += " Focus projects are still loading from GitHub; ask again in a moment.";
    return done(std::move(data), msg);
}

// ─── Storage and backup facts ───────────────────────────────

Out storageStatus(Database* db, SystemStatsService* stats, const SkillCall& c) {
    // Reads only the caller's users row, SystemStatsService and the backup timestamp file;
    // no path argument, nothing in the library, models, backups or /mnt/storage (AC-225).
    JsonValue data = {{"kind", "storage"}};
    if (db) {
        auto row = db->queryOne(
            "SELECT storage_used_bytes, storage_quota_bytes, role FROM users WHERE id = $1",
            {std::to_string(c.userId)});
        if (!row) return Out::err(ServiceError::notFound("User not found"));
        data["own"] = {{"used_bytes", row->getInt64("storage_used_bytes")},
                       {"quota_bytes", effectiveQuotaBytes(row->get("role"),
                                                           row->getInt64("storage_quota_bytes"))}};
    }
    // Storage figures are not counts the user typed: they stay in data (AC-201).
    std::string msg = "Here is your storage.";
    if (c.userRole == "admin" && stats) {
        StatsSnapshot snap = stats->current();
        if (snap.diskTotalBytes == 0) snap = stats->collect();
        data["drive"] = {{"used_bytes", snap.diskUsedBytes},
                         {"total_bytes", snap.diskTotalBytes},
                         {"percent", std::round(snap.diskPercent * 10.0) / 10.0}};
        data["backup"] = backupFacts(*stats);
        // Fixed pointers only: where things live, never what is in them.
        data["pointers"] = {
            {"library", page("library", "/library/", "Library")},
            {"backups", "Backup copies are on the 4 TB drive in forge-backup."}};
        msg = data["backup"]["recorded"].get<bool>()
                  ? (data["backup"]["overdue"].get<bool>()
                         ? "Here are your storage and backup facts. The backup is overdue."
                         : "Here are your storage and backup facts.")
                  : "Here are your storage and backup facts. No backup is recorded.";
    }
    return done(std::move(data), msg);
}

} // namespace

namespace skills {

JsonValue backupFacts(SystemStatsService& stats) {
    JsonValue backup = {{"last_success", nullptr}, {"overdue", true}, {"recorded", false}};
    if (auto last = stats.lastBackupAt()) {
        backup["last_success"] = *last;
        backup["recorded"] = true;
        if (auto at = pgToEpochSeconds(*last)) {
            const int64_t now = static_cast<int64_t>(std::time(nullptr));
            backup["overdue"] = now - *at > kBackupOverdueSeconds;
            backup["age_hours"] = (now - *at) / 3600;
        }
    }
    return backup;
}

} // namespace skills

void addHubSkills(SkillRegistry& reg, const AssistantServices& svc) {
    // ─── Music (AC-204 to AC-207) ───────────────────────────
    if (svc.media) {
        auto* media = svc.media;
        reg.add(makeSkill("play_music",
                 "Play the user's music: a track, an album or a playlist, found by name.",
                 SkillTier::Read,
                 objectSchema({{"what", enumOf({"track", "album", "playlist"})},
                               {"query", str(200)}},
                              {"what", "query"}),
                 [media](const SkillCall& c) { return playMusic(*media, c); }));
    }
    // The device's own player acts; the server keeps no player state and sends nothing over
    // WebSocket (AC-206, D-19).
    reg.add(makeSkill("music_control", "Pause, resume or skip to the next song in the player.",
             SkillTier::Read, objectSchema({{"action", enumOf({"pause", "resume", "next"})}}, {"action"}),
             [](const SkillCall& c) -> Out {
                 const std::string action = c.args["action"].get<std::string>();
                 const char* msg = action == "pause"    ? "Pausing."
                                   : action == "resume" ? "Resuming."
                                                        : "Skipping to the next song.";
                 return done({{"kind", "player"}, {"action", action}}, msg);
             }));

    // ─── To-dos (AC-208 to AC-211) ──────────────────────────
    if (svc.todos) {
        auto* todos = svc.todos;
        reg.add(makeSkill("list_todos", "Show the user's open to-do list.", SkillTier::Read,
                 objectSchema(OrderedJson::object()),
                 [todos](const SkillCall& c) { return listTodos(*todos, c); }));
        reg.add(makeSkill("add_todo", "Add an item to the user's to-do list (text: the item).",
                 SkillTier::Create, objectSchema({{"text", str(500)}}, {"text"}),
                 [todos](const SkillCall& c) { return addTodo(*todos, c); }));
        reg.add(makeSkill("done_todo",
                 "Mark one of the user's to-dos done, found by its text.", SkillTier::Confirm,
                 objectSchema({{"text", str(500)}}, {"text"}),
                 [todos](const SkillCall& c) { return runDoneTodo(*todos, c); },
                 [todos](const SkillCall& c) { return prepareDoneTodo(*todos, c); }));
    }

    // ─── Exchange rate (AC-212 to AC-214) ───────────────────
    if (svc.rates) {
        auto* rates = svc.rates;
        reg.add(makeSkill("exchange_rate",
                 "Convert money between currencies with the Bank of Canada daily rate. from and "
                 "to are 3-letter codes (to defaults to CAD); amount defaults to 1.",
                 SkillTier::Read,
                 objectSchema({{"from", str(3, 3)}, {"to", str(3, 3)},
                               {"amount", {{"type", "number"}, {"minimum", 0}, {"maximum", 1e12}}}},
                              {"from"}),
                 [rates](const SkillCall& c) { return exchangeRate(*rates, c); }));
    }

    // ─── Calculate (AC-215, AC-216) ─────────────────────────
    // Forge has no server-side evaluator and none is added: the client works the expression
    // out with the @forge/sdk calculate() entry point (F-22, AC-162) and shows it with the
    // answer. The description is a fixed string (cached tool list): it names the language's
    // features, not every function, since C++ cannot call the TS calculatorFunctions().
    reg.add(makeSkill("calculate",
             "Work out a maths question. Write it as one expression in calculator syntax "
             "(e.g. 0.15*80, sqrt(2)*pi, sin(30)). angle is deg only when the question says "
             "degrees. The language also has lists [1,2,3], matrices [[1,2],[3,4]], "
             "statistics (distributions like tcdf/invt, tests like ttest returning [stat, df, p], "
             "intervals like tinterval, anova), regressions, sum/deriv/integral/solve, "
             "odesolve(f, x, y, x0, y0, x1) for y' = f(x, y), "
             "finance (tvmpmt(N, I%, PV, FV, P/Y) and the other tvm*, npv, irr, bal, eff, "
             "nom; money paid out is negative), exact algebra (factor, "
             "limit, taylor, partfrac, integrate(expr, x)), units (60 mph to km/h, "
             "20 °C to °F), constants with a leading underscore (_c, _G), if and "
             "comparisons, and ; to join lines (x = 3; x^2). Answers in chat; to draw, plot or "
             "open it in the Calculator use calculator_open.",
             SkillTier::Read,
             objectSchema({{"expression", str(300)}, {"angle", enumOf({"rad", "deg"})}},
                          {"expression"}),
             [](const SkillCall& c) -> Out {
                 const std::string expr = c.args["expression"].get<std::string>();
                 const std::string angle = c.args.value("angle", std::string("rad"));
                 return done({{"kind", "calculate"}, {"expression", expr}, {"angle", angle},
                              {"page", page("calculator", "/calculator", "Calculator")}},
                             "Working out " + expr + ".");
             }));

    // ─── Today's brief (AC-217, AC-218) ─────────────────────
    if (svc.notes) {
        auto* notes = svc.notes;
        reg.add(makeSkill("todays_brief", "Open today's brief (the daily report) in the reader.",
                 SkillTier::Read, objectSchema(OrderedJson::object()),
                 [notes](const SkillCall& c) { return todaysBrief(*notes, c); }));
    }

    // ─── Project status (AC-219 to AC-222) ──────────────────
    if (svc.projects || svc.automation) {
        auto* projects = svc.projects;
        auto* automation = svc.automation;
        reg.add(makeSkill("project_status",
                 "Show the status and next step of the user's projects, or of one project by "
                 "name.",
                 SkillTier::Read, objectSchema({{"name", str(100)}}),
                 [projects, automation](const SkillCall& c) {
                     return projectStatus(projects, automation, c);
                 }));
    }

    // ─── Storage and backup facts (AC-223 to AC-225) ────────
    if (svc.db || svc.stats) {
        auto* db = svc.db;
        auto* stats = svc.stats;
        reg.add(makeSkill("storage_status",
                 "Show the user's storage use; for admins also the server drive and backups.",
                 SkillTier::Read, objectSchema(OrderedJson::object()),
                 [db, stats](const SkillCall& c) { return storageStatus(db, stats, c); }));
    }
}

} // namespace forge
