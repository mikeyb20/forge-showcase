// Fix list 5 ("more hookups") and 6 ("Assistant drives the calculator"): the Library, notes
// search, appearance, widget data, storage map and calculator_open skills. Real Postgres and
// the real services; Open-Meteo and the Bank of Canada are local stubs.
#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <set>
#include <string>

#include <unistd.h>

#include "db/Database.h"
#include "services/DashboardService.h"
#include "services/ExchangeRateService.h"
#include "services/NoteService.h"
#include "services/SearchService.h"
#include "services/SystemStatsService.h"
#include "services/WeatherService.h"
#include "util/BackgroundWorker.h"
#include "services/assistant/AppearanceNames.h"
#include "services/assistant/AssistantSkills.h"
#include "services/assistant/SkillGroups.h"
#include "services/assistant/StorageMap.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "http_test_helpers.h"
#include "test_helpers.h"

using namespace forge;
using namespace forge::test;
namespace fs = std::filesystem;

namespace {

constexpr const char* kAlice = "_fx5_alice";
constexpr const char* kBob = "_fx5_bob";
constexpr const char* kAdmin = "_fx5_admin";

const char* kGeo = R"({"results":[{"name":"Toronto","latitude":43.7,"longitude":-79.4,
  "country":"Canada","admin1":"Ontario"}]})";
const char* kForecast = R"({"current":{"time":"2026-12-08T09:00","temperature_2m":-3.4,
  "relative_humidity_2m":81,"apparent_temperature":-8.1,"weather_code":2,"is_day":1},
  "daily":{"time":["2026-12-08"],"weather_code":[0],"temperature_2m_max":[1.0],
  "temperature_2m_min":[-5.0]}})";

std::string valet(const std::string& series, const std::string& v) {
    return R"({"observations":[{"d":"2026-12-07",")" + series + R"(":{"v":")" + v + R"("}}]})";
}

struct Fixture {
    std::string storage;
    Database db{makeTestDbConfig(2)};
    std::vector<std::string> weatherTargets;
    StubHttpServer weatherStub{[this](const std::string& target) -> StubHttpServer::Reply {
        weatherTargets.push_back(target);
        if (target.rfind("/v1/search", 0) == 0) return {200, kGeo};
        if (target.rfind("/v1/forecast", 0) == 0) return {200, kForecast};
        return {404, "{}"};
    }};
    StubHttpServer valetStub{[](const std::string& target) -> StubHttpServer::Reply {
        for (const char* s : {"FXUSDCAD", "FXEURCAD", "FXJPYCAD"}) {
            if (target.find(std::string("/") + s + "/") != std::string::npos) {
                return {200, valet(s, std::string(s) == "FXJPYCAD" ? "0.0093" : "1.4000")};
            }
        }
        return {404, R"({"message":"Series not found"})"};
    }};

    std::unique_ptr<NoteService> notes;
    std::unique_ptr<SearchService> search;
    std::unique_ptr<DashboardService> dashboard;
    std::unique_ptr<WeatherService> weather;
    std::unique_ptr<ExchangeRateService> fx;
    std::unique_ptr<SystemStatsService> stats;
    std::unique_ptr<StorageMapStore> storageMap;
    std::string savedMap;  // the dev box's own storage map, put back afterwards
    bool hadMap = false;
    SkillRegistry reg;
    int alice = 0, bob = 0, admin = 0;

    Fixture() {
        Logger::setLevel(Logger::Level::ERROR);
        char tmpl[] = "/tmp/forge_fx5_XXXXXX";
        storage = mkdtemp(tmpl);
        cleanup();
        if (auto row = db.queryOne("SELECT value FROM runtime_config WHERE key = $1",
                                   {StorageMap::kRuntimeKey})) {
            hadMap = true;
            savedMap = row->get("value");
        }
        db.execute("DELETE FROM runtime_config WHERE key = $1", {StorageMap::kRuntimeKey});
        alice = addUser(kAlice, "member");
        bob = addUser(kBob, "member");
        admin = addUser(kAdmin, "admin");
        notes = std::make_unique<NoteService>(db);
        search = std::make_unique<SearchService>(db);
        dashboard = std::make_unique<DashboardService>(db);
        weather = std::make_unique<WeatherService>(1800, weatherStub.baseUrl() + "/v1/forecast",
                                                   weatherStub.baseUrl() + "/v1/search");
        fx = std::make_unique<ExchangeRateService>(valetStub.baseUrl());
        stats = std::make_unique<SystemStatsService>(storage, storage + "/last-success");
        storageMap = std::make_unique<StorageMapStore>(db);
        reg = buildAssistantSkills(services());
    }
    ~Fixture() {
        cleanup();
        db.execute("DELETE FROM runtime_config WHERE key = $1", {StorageMap::kRuntimeKey});
        if (hadMap) {
            db.execute("INSERT INTO runtime_config (key, value, updated_at) VALUES ($1, $2, NOW())",
                       {StorageMap::kRuntimeKey, savedMap});
        }
        std::error_code ec;
        fs::remove_all(storage, ec);
        Logger::setLevel(Logger::Level::DEBUG);
    }
    AssistantServices services() {
        AssistantServices svc;
        svc.notes = notes.get();
        svc.search = search.get();
        svc.dashboard = dashboard.get();
        svc.weather = weather.get();
        svc.rates = fx.get();
        svc.stats = stats.get();
        svc.storageMap = storageMap.get();
        svc.db = &db;
        return svc;
    }
    int addUser(const std::string& name, const std::string& role) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', $3) RETURNING id",
                           {name, name + "@test.local", role})
            ->getInt("id");
    }
    void cleanup() {
        const std::string who = "(SELECT id FROM users WHERE username LIKE '\\_fx5\\_%')";
        db.executeRaw("DELETE FROM notes WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM widget_configs WHERE user_id IN " + who);
        db.executeRaw("DELETE FROM users WHERE username LIKE '\\_fx5\\_%'");
    }
    int addNote(int user, const std::string& title, const std::string& body,
                const std::string& kind = "note", const std::string& url = "") {
        JsonValue b = {{"title", title}, {"body_md", body}, {"kind", kind}};
        if (!url.empty()) b["url"] = url;
        auto res = notes->createNote(user, b);
        REQUIRE(res.isOk());
        return res.value()["id"].get<int>();
    }
    void addWidget(int user, const std::string& type, const JsonValue& config) {
        db.execute("INSERT INTO widget_configs (user_id, widget_type, position_x, position_y, "
                   "width, height, config_json) VALUES ($1, $2, 0, 0, 2, 2, $3)",
                   {std::to_string(user), type, config.dump()});
    }

    SkillCall call(int user, JsonValue args, const std::string& role) const {
        SkillCall c;
        c.userId = user;
        c.userRole = role;
        c.args = std::move(args);
        c.timezone = "America/Toronto";
        c.nowLocal = "2026-12-08T09:00";
        return c;
    }
    SvcResult<SkillOutput> run(const std::string& skill, int user, JsonValue args = JsonValue::object(),
                               const std::string& role = "member") const {
        const Skill* s = reg.find(skill);
        REQUIRE(s != nullptr);
        auto bad = SkillRegistry::validateArgs(s->argsSchema, args);
        if (bad) FAIL(skill << ": " << *bad);
        return s->run(call(user, std::move(args), role));
    }
    SkillOutput ok(const std::string& skill, int user, JsonValue args = JsonValue::object(),
                   const std::string& role = "member") const {
        auto r = run(skill, user, std::move(args), role);
        if (r.isErr()) FAIL(skill << ": " << r.error().message);
        return r.value();
    }
    std::optional<std::string> invalid(const std::string& skill, const JsonValue& args) const {
        const Skill* s = reg.find(skill);
        REQUIRE(s != nullptr);
        return SkillRegistry::validateArgs(s->argsSchema, args);
    }
};

std::set<std::string> namesIn(const JsonValue& arr, const char* key = "name") {
    std::set<std::string> out;
    for (const auto& e : arr) out.insert(e.value(key, ""));
    return out;
}

JsonValue sampleMap() {
    return Json::parse(R"J([
      {"name":"Library packs","path":"/mnt/storage/library","note":"Kiwix ZIM files"},
      {"name":"Backups","path":"/var/backups/forge","note":"Nightly copies","admin_only":true},
      {"name":"Models","path":"/srv/models","note":"LLM weights (GGUF)"}
    ])J");
}

} // namespace

// ─── Groups and schemas ─────────────────────────────────────

TEST_CASE("Fix 5: the new skills sit in their own small groups", "[assistant][fix5]") {
    alignas(64) static unsigned char dummy[64];
    void* p = dummy;
    AssistantServices all;
    all.search = static_cast<SearchService*>(p);
    all.weather = static_cast<WeatherService*>(p);
    all.dashboard = static_cast<DashboardService*>(p);
    all.rates = static_cast<ExchangeRateService*>(p);
    all.stats = static_cast<SystemStatsService*>(p);
    all.storageMap = static_cast<StorageMapStore*>(p);
    auto reg = buildAssistantSkills(all);
    const std::map<std::string, std::string> want = {
        {"library_search", "library"}, {"open_article", "library"},
        {"search_notes", "notes"},     {"set_theme", "appearance"},
        {"set_font", "appearance"},    {"widget_data", "dashboard"},
        {"now_playing", "music"},      {"where_is", "files"},
        {"calculator_open", "numbers"}};
    for (const auto& [name, group] : want) {
        INFO(name);
        const Skill* s = reg.find(name);
        REQUIRE(s != nullptr);
        CHECK(s->group == group);
        CHECK(s->tier == SkillTier::Read);
        // Short descriptions: they only grow their own group's requests.
        CHECK(s->description.size() <= 260);
    }
    for (const char* g : {"library", "appearance", "dashboard"}) {
        INFO(g);
        CHECK(isSkillGroup(g));
    }
    // The navigate description no longer carries the Library.
    CHECK(reg.find("navigate")->description.find("library") == std::string::npos);
    // calculate says when to draw instead.
    CHECK(reg.find("calculate")->description.find("calculator_open") != std::string::npos);
}

TEST_CASE("L4: where_is (server paths) is admin-only, the rest of files is not",
          "[assistant][l4]") {
    alignas(64) static unsigned char dummy[64];
    void* p = dummy;
    AssistantServices all;
    all.storageMap = static_cast<StorageMapStore*>(p);
    auto reg = buildAssistantSkills(all);
    REQUIRE(reg.find("where_is") != nullptr);
    CHECK(reg.find("where_is")->adminOnly);
    for (const auto& s : reg.skills()) {
        INFO(s.name);
        if (s.name != "where_is") CHECK_FALSE(s.adminOnly);
    }
}

TEST_CASE("Fix 5: theme and font enums are the web app's names", "[assistant][fix5]") {
    // The SDK test (design/appearanceNames.test.ts) checks AppearanceNames.h against
    // THEME_NAMES / FONT_NAMES; here the skills must offer exactly that list.
    SkillRegistry reg = buildAssistantSkills({});
    const auto& theme = reg.find("set_theme")->argsSchema["properties"]["theme"]["enum"];
    const auto& font = reg.find("set_font")->argsSchema["properties"]["font"]["enum"];
    const auto& mode = reg.find("set_theme")->argsSchema["properties"]["mode"]["enum"];
    REQUIRE(theme.size() == appearance::kThemes.size());
    for (std::size_t i = 0; i < theme.size(); ++i) CHECK(theme[i] == appearance::kThemes[i].name);
    REQUIRE(font.size() == appearance::kFonts.size());
    for (std::size_t i = 0; i < font.size(); ++i) CHECK(font[i] == appearance::kFonts[i].name);
    CHECK(mode.dump() == R"(["light","dark","system"])");
    // The catalog line spells the labels out, so "the copper one" maps to a name.
    CHECK(reg.find("set_theme")->description.find("m-blachford (Navy & Copper)") != std::string::npos);
}

// ─── Library ────────────────────────────────────────────────

TEST_CASE("Fix 5: library_search and open_article describe a client action", "[assistant][fix5]") {
    SkillRegistry reg = buildAssistantSkills({});
    auto run = [&](const std::string& name, JsonValue args) {
        const Skill* s = reg.find(name);
        REQUIRE(s != nullptr);
        REQUIRE_FALSE(SkillRegistry::validateArgs(s->argsSchema, args));
        SkillCall c;
        c.userId = 1;
        c.args = std::move(args);
        auto r = s->run(c);
        REQUIRE(r.isOk());
        return r.value();
    };
    auto s = run("library_search", {{"query", "black holes & stars"}});
    CHECK(s.data["kind"] == "library_search");
    CHECK(s.data["query"] == "black holes & stars");
    CHECK_FALSE(s.data.contains("book"));
    CHECK(s.data["page"]["path"] == "/library?q=black%20holes%20%26%20stars");
    CHECK(s.message == "Searching the Library for \"black holes & stars\".");

    auto b = run("library_search", {{"query", "basil"}, {"book", "cooking"}});
    CHECK(b.data["book"] == "cooking");
    CHECK(b.message == "Searching the Library for \"basil\" in cooking.");

    auto a = run("open_article", {{"title", "Photosynthesis"}});
    CHECK(a.data["kind"] == "open_article");
    CHECK(a.data["title"] == "Photosynthesis");
    // The fallback the client uses when no title matches (and a stored reply's button).
    CHECK(a.data["page"]["path"] == "/library?q=Photosynthesis");

    // Args are bounded.
    const Skill* os = reg.find("open_article");
    CHECK(SkillRegistry::validateArgs(os->argsSchema, JsonValue{{"title", ""}}));
    CHECK(SkillRegistry::validateArgs(os->argsSchema, JsonValue{{"title", std::string(201, 'a')}}));
    CHECK(SkillRegistry::validateArgs(os->argsSchema, JsonValue{{"title", "x"}, {"path", "/etc"}}));
}

// ─── Notes search ───────────────────────────────────────────

TEST_CASE("Fix 5: search_notes finds only the caller's notes, by kind, with bookmark URLs",
          "[assistant][fix5][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    f.addNote(f.alice, "Sourdough starter", "feed the sourdough twice a day", "howto");
    const int mark = f.addNote(f.alice, "Sourdough guide", "a sourdough bookmark", "bookmark",
                               "https://example.com/sourdough");
    f.addNote(f.bob, "Bob sourdough", "bob's sourdough notes");

    auto all = f.ok("search_notes", f.alice, {{"query", "sourdough"}});
    CHECK(all.data["kind"] == "note_search");
    CHECK(namesIn(all.data["notes"], "title") ==
          std::set<std::string>{"Sourdough starter", "Sourdough guide"});
    CHECK(all.message == "2 notes match \"sourdough\".");
    // Hub text stays in data.
    CHECK(all.message.find("starter") == std::string::npos);

    auto marks = f.ok("search_notes", f.alice, {{"query", "sourdough"}, {"kind", "bookmark"}});
    REQUIRE(marks.data["notes"].size() == 1);
    CHECK(marks.data["notes"][0]["id"] == mark);
    CHECK(marks.data["notes"][0]["url"] == "https://example.com/sourdough");
    CHECK(marks.data["note_kind"] == "bookmark");
    CHECK(marks.message == "1 bookmark match \"sourdough\".");

    auto none = f.ok("search_notes", f.bob, {{"query", "starter"}});
    CHECK(none.data["notes"].empty());
    CHECK(none.message == "No notes match \"starter\".");

    CHECK(f.invalid("search_notes", {{"query", "x"}, {"kind", "secret"}}));
    CHECK(f.invalid("search_notes", {{"kind", "note"}}));
}

// ─── Appearance ─────────────────────────────────────────────

TEST_CASE("Fix 5: set_theme and set_font validate and describe the change", "[assistant][fix5]") {
    SkillRegistry reg = buildAssistantSkills({});
    auto run = [&](const std::string& name, JsonValue args) {
        const Skill* s = reg.find(name);
        REQUIRE(s != nullptr);
        SkillCall c;
        c.userId = 1;
        c.args = std::move(args);
        return s->run(c);
    };
    const auto& themeSchema = reg.find("set_theme")->argsSchema;
    CHECK_FALSE(SkillRegistry::validateArgs(themeSchema, {{"theme", "night-forge"}}));
    CHECK(SkillRegistry::validateArgs(themeSchema, {{"theme", "Night Forge"}}));
    CHECK(SkillRegistry::validateArgs(themeSchema, {{"mode", "sepia"}}));

    auto both = run("set_theme", {{"theme", "night-forge"}, {"mode", "dark"}});
    REQUIRE(both.isOk());
    CHECK(both.value().data == JsonValue{{"kind", "appearance"}, {"theme", "night-forge"}, {"mode", "dark"}});
    CHECK(both.value().message == "Switching to the Night Forge theme in dark mode.");

    auto mode = run("set_theme", {{"mode", "system"}});
    REQUIRE(mode.isOk());
    CHECK_FALSE(mode.value().data.contains("theme"));
    CHECK(mode.value().message == "Switching to the device's light or dark mode.");

    auto neither = run("set_theme", JsonValue::object());
    REQUIRE(neither.isErr());
    CHECK(neither.error().code == ErrorCode::BadRequest);

    auto font = run("set_font", {{"font", "atkinson"}});
    REQUIRE(font.isOk());
    CHECK(font.value().data == JsonValue{{"kind", "appearance"}, {"font", "atkinson"}});
    CHECK(font.value().message == "Switching the font to Atkinson Hyperlegible.");
    CHECK(SkillRegistry::validateArgs(reg.find("set_font")->argsSchema, {{"font", "comic-sans"}}));
}

// ─── Widget data ────────────────────────────────────────────

TEST_CASE("Fix 5: widget_data weather uses the typed place or the caller's own widget",
          "[assistant][fix5][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    // No place and no widget: say how to set one.
    auto none = f.run("widget_data", f.alice, {{"widget", "weather"}});
    REQUIRE(none.isErr());
    CHECK(none.error().code == ErrorCode::BadRequest);

    auto typed = f.ok("widget_data", f.alice, {{"widget", "weather"}, {"location", "Toronto"}});
    CHECK(typed.data["widget"] == "weather");
    CHECK(typed.data["weather"]["current"]["temp"] == -3.4);
    CHECK(typed.message == "Here is the weather for \"Toronto\".");

    // Bob's widget place is his; Alice never gets it.
    f.addWidget(f.bob, "weather", {{"location", "Ottawa"}, {"units", "imperial"}});
    auto fromWidget = f.ok("widget_data", f.bob, {{"widget", "weather"}});
    CHECK(fromWidget.data["units"] == "imperial");
    CHECK(fromWidget.message == "Here is the weather for your widget's place.");
    CHECK(fromWidget.message.find("Ottawa") == std::string::npos);
    bool askedOttawa = false;
    for (const auto& t : f.weatherTargets) askedOttawa = askedOttawa || t.find("Ottawa") != std::string::npos;
    CHECK(askedOttawa);
    CHECK(f.run("widget_data", f.alice, {{"widget", "weather"}}).isErr());
}

TEST_CASE("Fix 5: widget_data rates follow the caller's FX widget, else the defaults",
          "[assistant][fix5][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    auto defaults = f.ok("widget_data", f.alice, {{"widget", "rates"}});
    CHECK(defaults.data["rates"].size() == 7);  // DEFAULT_FX_CURRENCIES
    CHECK(defaults.data["rates"][0]["series"] == "FXUSDCAD");

    f.addWidget(f.bob, "fx_rate", {{"currencies", {"JPY", "EUR", "bad", "JPY"}}});
    auto own = f.ok("widget_data", f.bob, {{"widget", "rates"}});
    REQUIRE(own.data["rates"].size() == 2);
    CHECK(own.data["rates"][0]["series"] == "FXJPYCAD");
    CHECK(own.data["rates"][1]["series"] == "FXEURCAD");
    CHECK(own.data["source"] == "Bank of Canada");

    f.addWidget(f.admin, "fx_rate", {{"currencies", JsonValue::array()}});
    auto empty = f.ok("widget_data", f.admin, {{"widget", "rates"}}, "admin");
    CHECK(empty.data["rates"].empty());
}

TEST_CASE("Item 18: widget_data never waits on the upstream; a miss says it is fetching",
          "[assistant][fix5][upstream][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    BackgroundWorker worker("test");
    f.weather->setWorker(&worker);
    f.fx->setWorker(&worker);
    auto waitIdle = [&] {
        for (int i = 0; i < 3000 && !worker.idle(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(5));
        return worker.idle();
    };

    auto first = f.ok("widget_data", f.alice, {{"widget", "weather"}, {"location", "Toronto"}});
    CHECK(first.data["pending"] == true);
    CHECK(first.data["widget"] == "weather");
    CHECK(first.data["location"] == "Toronto");
    CHECK_FALSE(first.data.contains("weather"));
    CHECK(first.message == "Still fetching the weather for \"Toronto\"; it shows here in a moment.");
    REQUIRE(waitIdle());
    auto second = f.ok("widget_data", f.alice, {{"widget", "weather"}, {"location", "Toronto"}});
    CHECK_FALSE(second.data.contains("pending"));
    CHECK(second.data["weather"]["current"]["temp"] == -3.4);

    auto rates = f.ok("widget_data", f.alice, {{"widget", "rates"}});
    CHECK(rates.data["pending"] == true);
    CHECK(rates.data["series"].size() == 7);
    CHECK(rates.data["series"][0] == "FXUSDCAD");
    CHECK_FALSE(rates.data.contains("rates"));
    REQUIRE(waitIdle());
    auto ratesAgain = f.ok("widget_data", f.alice, {{"widget", "rates"}});
    CHECK_FALSE(ratesAgain.data.contains("pending"));
    CHECK(ratesAgain.data["rates"].size() == 7);
    worker.stop();
}

TEST_CASE("Fix 5: widget_data system and backup are for admins only",
          "[assistant][fix5][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    auto memberSys = f.run("widget_data", f.alice, {{"widget", "system"}});  // audit, from L4
    REQUIRE(memberSys.isErr());
    CHECK(memberSys.error().code == ErrorCode::Forbidden);
    auto sys = f.ok("widget_data", f.admin, {{"widget", "system"}}, "admin");
    CHECK(sys.data["widget"] == "system");
    CHECK(sys.data["stats"].contains("cpu_percent"));
    CHECK_FALSE(sys.data.contains("backup"));

    auto member = f.run("widget_data", f.alice, {{"widget", "backup"}});
    REQUIRE(member.isErr());
    CHECK(member.error().code == ErrorCode::Forbidden);

    auto never = f.ok("widget_data", f.admin, {{"widget", "backup"}}, "admin");
    CHECK(never.data["backup"]["recorded"] == false);
    CHECK(never.message == "No backup is recorded.");
    {
        std::ofstream out(f.storage + "/last-success");
        out << "2020-01-01T00:00:00+00:00\n";
    }
    auto old = f.ok("widget_data", f.admin, {{"widget", "backup"}}, "admin");
    CHECK(old.data["backup"]["overdue"] == true);
    CHECK(old.message == "The backup is overdue.");
    CHECK(f.invalid("widget_data", {{"widget", "todos"}}));
}

TEST_CASE("Fix 5: now_playing is a client action with no server state", "[assistant][fix5]") {
    SkillRegistry reg = buildAssistantSkills({});
    SkillCall c;
    c.userId = 1;
    c.args = JsonValue::object();
    auto r = reg.find("now_playing")->run(c);
    REQUIRE(r.isOk());
    CHECK(r.value().data == JsonValue{{"kind", "now_playing"}});
}

// ─── Storage map ────────────────────────────────────────────

TEST_CASE("Fix 5: the storage map validates entries", "[assistant][fix5]") {
    auto okMap = StorageMap::parse(sampleMap());
    REQUIRE(okMap.isOk());
    CHECK(okMap.value().size() == 3);
    CHECK(okMap.value()[1].adminOnly);
    CHECK_FALSE(okMap.value()[0].adminOnly);

    auto bad = [](const std::string& json) {
        auto r = StorageMap::parse(Json::parse(json));
        REQUIRE(r.isErr());
        CHECK(r.error().code == ErrorCode::BadRequest);
        return r.error().message;
    };
    CHECK(bad(R"({"name":"x"})").find("array") != std::string::npos);
    CHECK(bad(R"([{"path":"/a"}])") == "entries[0].name is required");
    CHECK(bad(R"([{"name":"  ","path":"/a"}])") == "entries[0].name is empty");
    CHECK(bad(R"([{"name":")" + std::string(61, 'n') + R"(","path":"/a"}])").find("60") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"relative/dir"}])").find("absolute") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"/srv/../etc"}])").find("..") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"/srv/\u0000x"}])").find("absolute") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"/)" + std::string(200, 'p') + R"("}])").find("200") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"/a","note":")" + std::string(201, 'n') + R"("}])").find("200") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"/a","admin_only":"yes"}])").find("admin_only") != std::string::npos);
    CHECK(bad(R"([{"name":"a","path":"/a","owner":"me"}])") == "entries[0].owner is not allowed");
    CHECK(bad(R"([{"name":"Models","path":"/a"},{"name":"models","path":"/b"}])") ==
          "entries[1].name is used twice");
    JsonValue many = JsonValue::array();
    for (int i = 0; i < 51; ++i) many.push_back({{"name", "n" + std::to_string(i)}, {"path", "/p"}});
    CHECK(StorageMap::parse(many).isErr());
    many.erase(many.size() - 1);
    CHECK(StorageMap::parse(many).isOk());
    // 60 characters, not bytes.
    std::string accented;
    for (int i = 0; i < 60; ++i) accented += "\xC3\xA9";
    CHECK(StorageMap::parse(JsonValue::array({{{"name", accented}, {"path", "/a"}}})).isOk());
}

TEST_CASE("Fix 5: where_is points at the map's paths; members never see admin-only entries",
          "[assistant][fix5][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    auto empty = f.ok("where_is", f.alice, {{"thing", "library packs"}});
    CHECK(empty.data["entries"].empty());
    CHECK(empty.message.find("admin") != std::string::npos);

    REQUIRE(f.storageMap->save(sampleMap(), f.admin).isOk());
    // Read back from runtime_config.
    CHECK(f.storageMap->load().size() == 3);

    auto lib = f.ok("where_is", f.alice, {{"thing", "where are the library packs"}});
    REQUIRE(lib.data["matched"] == true);
    CHECK(lib.data["entries"][0]["path"] == "/mnt/storage/library");
    CHECK(lib.message == "Here is where \"where are the library packs\" lives.");
    CHECK(lib.message.find("/mnt") == std::string::npos);  // paths stay in data

    // Admin-only: a member gets no match and the list without it.
    auto memberBackups = f.ok("where_is", f.alice, {{"thing", "backups"}});
    CHECK(memberBackups.data["matched"] == false);
    CHECK(namesIn(memberBackups.data["entries"]) == std::set<std::string>{"Library packs", "Models"});
    CHECK(memberBackups.data.dump().find("/var/backups") == std::string::npos);

    auto adminBackups = f.ok("where_is", f.admin, {{"thing", "backups"}}, "admin");
    REQUIRE(adminBackups.data["matched"] == true);
    CHECK(adminBackups.data["entries"][0]["path"] == "/var/backups/forge");
    // Pointers only: the entry is name, path and note; nothing is read inside the folder.
    CHECK(adminBackups.data["entries"][0].size() == 3);

    // Words in the note count too ("gguf" is only in the Models note).
    auto gguf = f.ok("where_is", f.alice, {{"thing", "GGUF files"}});
    CHECK(gguf.data["entries"][0]["name"] == "Models");
}

TEST_CASE("Fix 5: StorageMap::match ranks name over note over path", "[assistant][fix5]") {
    auto entries = StorageMap::parse(sampleMap()).takeValue();
    CHECK(StorageMap::match(entries, "Models").at(0).name == "Models");
    CHECK(StorageMap::match(entries, "kiwix").at(0).name == "Library packs");
    CHECK(StorageMap::match(entries, "storage").at(0).name == "Library packs");  // path only
    CHECK(StorageMap::match(entries, "photos").empty());
    CHECK(StorageMap::visibleTo(entries, "member").size() == 2);
    CHECK(StorageMap::visibleTo(entries, "admin").size() == 3);
}

// ─── Calculator handoff (fix list 6) ────────────────────────

TEST_CASE("Fix 4: calculator_open takes up to 6 lines and builds the handoff route",
          "[assistant][fix4]") {
    SkillRegistry reg = buildAssistantSkills({});
    const Skill* s = reg.find("calculator_open");
    REQUIRE(s != nullptr);
    CHECK(s->group == "numbers");
    const auto& schema = s->argsSchema;
    auto args = [](const std::string& mode, std::vector<std::string> lines) {
        return JsonValue{{"mode", mode}, {"expressions", lines}};
    };
    CHECK_FALSE(SkillRegistry::validateArgs(schema, args("graph", {"y = x^2"})));
    CHECK(SkillRegistry::validateArgs(schema, args("graph", {})));                  // ≥1
    CHECK(SkillRegistry::validateArgs(schema, args("graph", std::vector<std::string>(7, "x"))));
    CHECK(SkillRegistry::validateArgs(schema, args("graph", {std::string(201, '1')})));
    CHECK(SkillRegistry::validateArgs(schema, args("basic", {"1+1"})));
    CHECK(SkillRegistry::validateArgs(schema, JsonValue{{"mode", "graph"}, {"expressions", "x^2"}}));
    CHECK(*SkillRegistry::validateArgs(schema, JsonValue{{"mode", "graph"}, {"expressions", {"x", 2}}}) ==
          "args.expressions[1] must be string");

    SkillCall c;
    c.userId = 1;
    c.args = args("graph", {"y = x^2", "  ", "sin(x) & 1"});
    auto r = s->run(c);
    REQUIRE(r.isOk());
    const auto& d = r.value().data;
    CHECK(d["kind"] == "calculator_open");
    CHECK(d["mode"] == "graph");
    CHECK(d["expressions"] == JsonValue({"y = x^2", "sin(x) & 1"}));  // blank lines dropped
    CHECK(d["page"]["path"] == "/calculator?mode=graph&expr=y%20%3D%20x%5E2&expr=sin%28x%29%20%26%201");
    CHECK(r.value().message == "Plotting 2 lines on the graph.");

    c.args = args("scientific", {"2+2"});
    CHECK(s->run(c).value().message == "Opening the calculator with 1 line.");
    c.args = args("scientific", {" "});
    CHECK(s->run(c).isErr());
}
