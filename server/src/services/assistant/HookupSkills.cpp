// Fix list 5 and 6 skills: the Library, notes search, appearance, widget data, the storage
// map and the calculator handoff. Same rules as HubSkills.cpp:
//  - Each runs as the caller, through the service its REST route or widget uses.
//  - Its one-line `message` holds fixed words, counts and only text the user typed (its own
//    args); anything read from the hub (note titles, paths, weather) stays in `data`.
//  - Client actions (library, appearance, now playing, calculator) are only described here;
//    the web app performs them once, for a fresh reply (never for a stored one).

#include "AppearanceNames.h"
#include "AssistantSkills.h"
#include "SkillHelpers.h"
#include "StorageMap.h"

#include "../DashboardService.h"
#include "../ExchangeRateService.h"
#include "../SearchService.h"
#include "../SystemStatsService.h"
#include "../WeatherService.h"
#include "../../util/StringUtil.h"

#include <algorithm>
#include <array>
#include <string>
#include <vector>

namespace forge {

namespace {

using namespace skills;

constexpr int kMaxNoteResults = 10;
constexpr std::size_t kMaxCalcLines = 6;
constexpr int kMaxCalcLineChars = 200;
const std::vector<std::string> kDefaultFx = {"USD", "EUR", "GBP", "CHF", "JPY", "CNY", "AUD"};

std::string inQuotes(const std::string& s) { return "\"" + s + "\""; }

template <std::size_t N>
std::vector<std::string> namesOf(const std::array<appearance::NamedChoice, N>& list) {
    std::vector<std::string> out;
    for (const auto& c : list) out.emplace_back(c.name);
    return out;
}

template <std::size_t N>
const char* labelOf(const std::array<appearance::NamedChoice, N>& list, const std::string& name) {
    for (const auto& c : list) {
        if (name == c.name) return c.label;
    }
    return nullptr;
}

// "m-blachford (Navy & Copper), night-forge (Night Forge), ...": the model maps what the
// user says ("the copper one") to a stored name.
template <std::size_t N>
std::string choicesText(const std::array<appearance::NamedChoice, N>& list) {
    std::string out;
    for (const auto& c : list) {
        if (!out.empty()) out += ", ";
        out += std::string(c.name) + " (" + c.label + ")";
    }
    return out;
}

// ─── Library ────────────────────────────────────────────────

// The Library page's search: /library?q= (every English book) or one book's own search.
// The book is the user's hint ("wikipedia"); the web app matches it against the catalogue,
// since only the browser talks to kiwix-serve.
std::string librarySearchPath(const std::string& query) {
    return "/library?q=" + StringUtil::urlEncode(query);
}

Out librarySearch(const SkillCall& c) {
    const std::string query = c.args["query"].get<std::string>();
    JsonValue data = {{"kind", "library_search"}, {"query", query},
                      {"page", page("library", librarySearchPath(query), "Library")}};
    std::string msg = "Searching the Library for " + inQuotes(query);
    if (c.args.contains("book")) {
        data["book"] = c.args["book"];
        msg += " in " + c.args["book"].get<std::string>();
    }
    return done(std::move(data), msg + ".");
}

Out openArticle(const SkillCall& c) {
    const std::string title = c.args["title"].get<std::string>();
    JsonValue data = {{"kind", "open_article"}, {"title", title},
                      {"page", page("library", librarySearchPath(title), "Library")}};
    if (c.args.contains("book")) data["book"] = c.args["book"];
    return done(std::move(data), "Opening " + inQuotes(title) + " in the Library.");
}

// ─── Notes search ───────────────────────────────────────────

Out searchNotes(SearchService& search, const SkillCall& c) {
    const std::string query = c.args["query"].get<std::string>();
    NoteListFilter filter;
    if (c.args.contains("kind")) filter.kind = c.args["kind"].get<std::string>();
    // The same owner-scoped full-text search as GET /api/v1/search?type=notes.
    auto res = search.search(c.userId, query, "notes", kMaxNoteResults, filter);
    if (res.isErr()) return Out::err(res.error());
    JsonValue notes = JsonValue::array();
    for (const auto& n : res.value().value("notes", JsonValue::array())) {
        notes.push_back({{"id", n.value("id", 0)}, {"title", n.value("title", "")},
                         {"kind", n.value("kind", "note")},
                         {"url", n.contains("url") ? n["url"] : JsonValue(nullptr)},
                         {"snippet", n.value("snippet", "")}});
    }
    const std::string what = filter.kind == "bookmark" ? "bookmark"
                              : filter.kind.empty()     ? "note"
                                                        : filter.kind;
    const std::size_t n = notes.size();
    std::string msg = n == 0 ? "No " + what + "s match " + inQuotes(query) + "."
                             : std::to_string(n) + " " + (n == 1 ? what : what + "s") +
                                   " match " + inQuotes(query) + ".";
    JsonValue data = {{"kind", "note_search"}, {"query", query}, {"notes", std::move(notes)},
                      {"page", page("notes", "/notes", "Notes")}};
    if (!filter.kind.empty()) data["note_kind"] = filter.kind;
    return done(std::move(data), msg);
}

// ─── Appearance ─────────────────────────────────────────────

Out setTheme(const SkillCall& c) {
    const bool hasTheme = c.args.contains("theme");
    const bool hasMode = c.args.contains("mode");
    if (!hasTheme && !hasMode) {
        return Out::err(ServiceError::badRequest("Say a theme or light, dark or system mode."));
    }
    JsonValue data = {{"kind", "appearance"}};
    std::string msg = "Switching to";
    if (hasTheme) {
        const std::string theme = c.args["theme"].get<std::string>();
        const char* label = labelOf(appearance::kThemes, theme);
        if (!label) return Out::err(ServiceError::badRequest("Unknown theme"));
        data["theme"] = theme;
        msg += std::string(" the ") + label + " theme";
    }
    if (hasMode) {
        const std::string mode = c.args["mode"].get<std::string>();
        data["mode"] = mode;
        msg += hasTheme ? " in " : " ";
        msg += mode == "system" ? "the device's light or dark mode" : mode + " mode";
    }
    return done(std::move(data), msg + ".");
}

Out setFont(const SkillCall& c) {
    const std::string font = c.args["font"].get<std::string>();
    const char* label = labelOf(appearance::kFonts, font);
    if (!label) return Out::err(ServiceError::badRequest("Unknown font"));
    return done({{"kind", "appearance"}, {"font", font}},
                std::string("Switching the font to ") + label + ".");
}

// ─── Widget data ────────────────────────────────────────────

// The caller's own widget of this type (its config), or an empty object.
JsonValue widgetConfig(DashboardService* dashboard, int userId, const std::string& type) {
    if (!dashboard) return JsonValue::object();
    auto res = dashboard->getWidgets(userId);
    if (res.isErr()) return JsonValue::object();
    for (const auto& w : res.value().value("widgets", JsonValue::array())) {
        if (w.value("widget_type", "") == type && w.contains("config") && w["config"].is_object()) {
            return w["config"];
        }
    }
    return JsonValue::object();
}

// The FX widget's currency list, read as fxRate.ts currenciesFromConfig does.
std::vector<std::string> fxCurrencies(const JsonValue& config) {
    auto code = [](const std::string& s) {
        return s.size() == 3 && std::all_of(s.begin(), s.end(), [](char ch) { return ch >= 'A' && ch <= 'Z'; });
    };
    if (config.contains("currencies") && config["currencies"].is_array()) {
        std::vector<std::string> out;
        for (const auto& c : config["currencies"]) {
            if (!c.is_string() || !code(c.get<std::string>())) continue;
            if (std::find(out.begin(), out.end(), c.get<std::string>()) == out.end()) {
                out.push_back(c.get<std::string>());
            }
            if (out.size() >= ExchangeRateService::kMaxBatchSeries) break;
        }
        return out;
    }
    if (config.contains("series") && config["series"].is_string()) {
        const std::string s = config["series"].get<std::string>();
        if (s.size() == 8 && s.rfind("FX", 0) == 0 && s.substr(5) == "CAD" && code(s.substr(2, 3))) {
            return {s.substr(2, 3)};
        }
    }
    return kDefaultFx;
}

struct WidgetServices {
    WeatherService* weather = nullptr;
    DashboardService* dashboard = nullptr;
    ExchangeRateService* rates = nullptr;
    SystemStatsService* stats = nullptr;
};

Out widgetData(const WidgetServices& svc, const SkillCall& c) {
    const std::string widget = c.args["widget"].get<std::string>();
    const auto unavailable = [](const char* what) {
        return Out::err(ServiceError::serviceUnavailable(std::string(what) + " is not available."));
    };
    const JsonValue home = page("home", "/", "Dashboard");

    if (widget == "weather") {
        if (!svc.weather) return unavailable("Weather");
        // The user's place, else the one on their weather widget (GET /dashboard/weather).
        const JsonValue cfg = widgetConfig(svc.dashboard, c.userId, "weather");
        const bool typed = c.args.contains("location");
        std::string location = typed ? c.args["location"].get<std::string>()
                                     : (cfg.contains("location") && cfg["location"].is_string()
                                            ? cfg["location"].get<std::string>() : "");
        std::string units = cfg.contains("units") && cfg["units"] == "imperial" ? "imperial" : "metric";
        if (location.empty()) {
            return Out::err(ServiceError::badRequest(
                "Say a place, or set one on the dashboard's weather widget."));
        }
        // Skills run on the event loop: cache only (item 18). Not cached yet, the reply card
        // asks the dashboard route itself until the worker has it.
        auto res = svc.weather->peek(location, units);
        if (res.isErr()) return Out::err(res.error());
        if (!res.value()) {
            return done({{"kind", "widget"}, {"widget", "weather"}, {"units", units},
                         {"pending", true}, {"location", location}, {"page", home}},
                        "Still fetching the weather for " + inQuotes(location) +
                            "; it shows here in a moment.");
        }
        return done({{"kind", "widget"}, {"widget", "weather"}, {"units", units},
                     {"weather", *res.value()}, {"page", home}},
                    typed ? "Here is the weather for " + inQuotes(location) + "."
                          : "Here is the weather for your widget's place.");
    }
    if (widget == "rates") {
        if (!svc.rates) return unavailable("Exchange rates");
        std::vector<std::string> series;
        for (const auto& code : fxCurrencies(widgetConfig(svc.dashboard, c.userId, "fx_rate"))) {
            series.push_back("FX" + code + "CAD");
        }
        if (series.empty()) {
            return done({{"kind", "widget"}, {"widget", "rates"}, {"rates", JsonValue::array()},
                         {"page", home}},
                        "Your exchange rate widget has no currencies.");
        }
        bool pending = false;
        JsonValue rates = svc.rates->peekRates(series, pending);
        if (pending) {
            return done({{"kind", "widget"}, {"widget", "rates"}, {"pending", true},
                         {"series", series}, {"source", "Bank of Canada"}, {"page", home}},
                        "Still fetching your exchange rates; they show here in a moment.");
        }
        return done({{"kind", "widget"}, {"widget", "rates"}, {"rates", std::move(rates)},
                     {"source", "Bank of Canada"}, {"page", home}},
                    "Here are your exchange rates in CAD (Bank of Canada).");
    }
    if (widget == "system") {
        if (!svc.stats) return unavailable("System stats");
        // Server load and disk are admin-only, as GET /dashboard/stats (audit, from L4).
        if (c.userRole != "admin") {
            return Out::err(ServiceError::forbidden("Server stats are for admins."));
        }
        StatsSnapshot snap = svc.stats->current();
        if (snap.timestamp.empty()) snap = svc.stats->collect();
        return done({{"kind", "widget"}, {"widget", "system"},
                     {"stats", SystemStatsService::toJson(snap)}, {"page", home}},
                    "Here are the server's stats.");
    }
    // backup: admins only (AC-224, as storage_status).
    if (c.userRole != "admin") {
        return Out::err(ServiceError::forbidden("Backup status is for admins."));
    }
    if (!svc.stats) return unavailable("Backup status");
    JsonValue backup = backupFacts(*svc.stats);
    const std::string msg = !backup["recorded"].get<bool>() ? "No backup is recorded."
                            : backup["overdue"].get<bool>() ? "The backup is overdue."
                                                            : "The backup is on time.";
    return done({{"kind", "widget"}, {"widget", "backup"}, {"backup", std::move(backup)},
                 {"page", home}},
                msg);
}

// ─── Storage map ────────────────────────────────────────────

Out whereIs(StorageMapStore& store, const SkillCall& c) {
    const std::string thing = c.args["thing"].get<std::string>();
    // Members never see admin-only entries; nothing inside any path is read.
    const auto visible = StorageMap::visibleTo(store.load(), c.userRole);
    if (visible.empty()) {
        return done({{"kind", "storage_map"}, {"thing", thing}, {"entries", JsonValue::array()},
                     {"matched", false}},
                    "No storage locations are written down yet. An admin can add them in the "
                    "Assistant settings.");
    }
    auto hits = StorageMap::match(visible, thing);
    const bool matched = !hits.empty();
    // No match: the whole list the caller may see, so they can pick.
    JsonValue entries = JsonValue::array();
    for (const auto& e : matched ? hits : visible) {
        entries.push_back({{"name", e.name}, {"path", e.path}, {"note", e.note}});
    }
    return done({{"kind", "storage_map"}, {"thing", thing}, {"entries", std::move(entries)},
                 {"matched", matched}},
                matched ? "Here is where " + inQuotes(thing) + " lives."
                        : "Nothing on the storage map matches " + inQuotes(thing) +
                              ". Here is everything on it.");
}

// ─── Calculator handoff ─────────────────────────────────────

Out calculatorOpen(const SkillCall& c) {
    const std::string mode = c.args["mode"].get<std::string>();
    JsonValue lines = JsonValue::array();
    for (const auto& e : c.args["expressions"]) {
        std::string s = StringUtil::trim(e.get<std::string>());
        if (!s.empty()) lines.push_back(std::move(s));
    }
    if (lines.empty()) return Out::err(ServiceError::badRequest("Give at least one line."));
    // The web app checks each line with the SDK parser before it fills it in (and says which
    // failed); the server has no math engine (see calculate).
    std::string path = "/calculator?mode=" + mode;
    for (const auto& l : lines) path += "&expr=" + StringUtil::urlEncode(l.get<std::string>());
    const std::size_t n = lines.size();
    return done({{"kind", "calculator_open"}, {"mode", mode}, {"expressions", std::move(lines)},
                 {"page", page("calculator", path, "Calculator")}},
                std::string(mode == "graph" ? "Plotting " : "Opening the calculator with ") +
                    std::to_string(n) + (n == 1 ? " line" : " lines") +
                    (mode == "graph" ? " on the graph." : "."));
}

} // namespace

void addHookupSkills(SkillRegistry& reg, const AssistantServices& svc) {
    // ─── Library (client actions; the browser talks to kiwix-serve) ─────
    reg.add(makeSkill("library_search",
             "Search the offline Library (Wikipedia and other books) for a topic. book: a "
             "book's name if the user names one (e.g. wikipedia).",
             SkillTier::Read,
             objectSchema({{"query", str(200)}, {"book", str(100)}}, {"query"}), librarySearch));
    reg.add(makeSkill("open_article",
             "Open one Library article by its title (e.g. Photosynthesis). book: as in "
             "library_search; default Wikipedia.",
             SkillTier::Read,
             objectSchema({{"title", str(200)}, {"book", str(100)}}, {"title"}), openArticle));

    // ─── Notes and bookmarks search ─────────────────────────
    if (svc.search) {
        auto* search = svc.search;
        reg.add(makeSkill("search_notes",
                 "Search the user's notes by words, optionally one kind (bookmark = saved links).",
                 SkillTier::Read,
                 objectSchema({{"query", str(100)},
                               {"kind", enumOf({"note", "idea", "bookmark", "howto", "config",
                                                "report"})}},
                              {"query"}),
                 [search](const SkillCall& c) { return searchNotes(*search, c); }));
    }

    // ─── Appearance (applied by the web app, as the Settings page does) ─
    reg.add(makeSkill("set_theme",
             "Change the colour theme and/or light/dark mode. Themes: " +
                 choicesText(appearance::kThemes) + ".",
             SkillTier::Read,
             objectSchema({{"theme", enumOf(namesOf(appearance::kThemes))},
                           {"mode", enumOf(std::vector<std::string>(appearance::kModes.begin(), appearance::kModes.end()))}}),
             setTheme));
    reg.add(makeSkill("set_font",
             "Change the font. Fonts: " + choicesText(appearance::kFonts) + ".",
             SkillTier::Read, objectSchema({{"font", enumOf(namesOf(appearance::kFonts))}}, {"font"}),
             setFont));

    // ─── Dashboard widgets ──────────────────────────────────
    WidgetServices widgets{svc.weather, svc.dashboard, svc.rates, svc.stats};
    if (widgets.weather || widgets.rates || widgets.stats) {
        reg.add(makeSkill("widget_data",
                 "Read a dashboard widget: weather (location optional, else the widget's), "
                 "system (server CPU, memory, disk), rates (the widget's currencies in CAD), "
                 "backup (last backup; admins).",
                 SkillTier::Read,
                 objectSchema({{"widget", enumOf({"weather", "system", "rates", "backup"})},
                               {"location", str(100)}},
                              {"widget"}),
                 [widgets](const SkillCall& c) { return widgetData(widgets, c); }));
    }
    // The device's own player answers; the server keeps no player state (AC-206).
    reg.add(makeSkill("now_playing", "Say what song is playing in the player now.",
             SkillTier::Read, objectSchema(OrderedJson::object()),
             [](const SkillCall&) -> Out {
                 return done({{"kind", "now_playing"}}, "Checking the player.");
             }));

    // ─── Storage map ────────────────────────────────────────
    if (svc.storageMap) {
        auto* store = svc.storageMap;
        Skill whereIsSkill = makeSkill("where_is",
                 "Say where something is kept on the server (a folder), from the admins' "
                 "storage map, e.g. library packs, backups, models.",
                 SkillTier::Read, objectSchema({{"thing", str(100)}}, {"thing"}),
                 [store](const SkillCall& c) { return whereIs(*store, c); });
        // Server paths are for admins only once Forge has guests (lane L4).
        whereIsSkill.adminOnly = true;
        reg.add(std::move(whereIsSkill));
    }

    // ─── Calculator handoff ─────────────────────────────────
    reg.add(makeSkill("calculator_open",
             "Open the Calculator with up to 6 lines filled in: graph mode plots them "
             "(y = x^2, sin(x), x^2 + y^2 = 4), scientific mode runs them. Use when the user "
             "wants to see, draw, plot or keep working on it.",
             SkillTier::Read,
             objectSchema({{"mode", enumOf({"scientific", "graph"})},
                           {"expressions", {{"type", "array"},
                                            {"items", str(kMaxCalcLineChars)},
                                            {"minItems", 1},
                                            {"maxItems", kMaxCalcLines}}}},
                          {"mode", "expressions"}),
             calculatorOpen));
}

} // namespace forge
