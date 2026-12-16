// M-26 Assistant skills (F-31, D-68): AC-200 to AC-228. Real Postgres and the real services;
// GitHub and the Bank of Canada are faked (GitHubService's HttpGetFn, a local Valet stub),
// and the model is a scripted fake that records every request it is sent.
#include <catch2/catch_test_macros.hpp>
#include <catch2/catch_approx.hpp>

#include <chrono>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <map>
#include <set>
#include <string>
#include <vector>

#include <unistd.h>

#include "auth/ApiTokenService.h"
#include "auth/AuthService.h"
#include "core/AppContext.h"
#include "core/Connection.h"
#include "core/HttpParser.h"
#include "core/Middleware.h"
#include "core/Router.h"
#include "core/WebSocket.h"
#include "db/Database.h"
#include "services/AssistantService.h"
#include "services/AutomationStateService.h"
#include "services/AutomationTodoBackend.h"
#include "services/TodoSyncService.h"
#include "services/ExchangeRateService.h"
#include "util/BackgroundWorker.h"
#include "services/FileService.h"
#include "services/GitHubService.h"
#include "services/MediaService.h"
#include "services/NoteService.h"
#include "services/ProjectService.h"
#include "services/SystemStatsService.h"
#include "services/TodoService.h"
#include "services/assistant/AssistantSkills.h"
#include "util/Json.h"
#include "util/Logger.h"

#include "http_test_helpers.h"
#include "test_helpers.h"

using namespace forge;
using namespace forge::test;
namespace fs = std::filesystem;

namespace {

constexpr const char* kAlice = "_m26_alice";
constexpr const char* kBob = "_m26_bob";
constexpr const char* kOwner = "_m26_owner";  // admin, automation owner
constexpr const char* kNow = "2026-12-08T09:00";

// Every seeded hub string carries this marker, so a leak into a model request is easy to see.
constexpr const char* kSecret = "ZQX";

const char* kRepoTodos = R"({"next_id": 4, "items": [
  {"id":"t1","text":"ZQX scrap the car","added":"2026-11-22","status":"open","once":true},
  {"id":"t2","text":"ZQX clean garage","added":"2026-11-23","status":"open"},
  {"id":"t3","text":"ZQX old dropped","added":"2026-11-01","status":"dropped","closed":"2026-11-02"}
]})";
const char* kFocus = R"({"focus":["arcane_industry","forge"],"swapped_at":"2026-11-30"})";
const char* kNotes = R"({"notes":{
  "forge":{"note":"ZQX CI landed","next_step":"ZQX widgets","updated_at":"2026-12-01T21:00:00-05:00",
           "status":"active","maturity":"product"},
  "arcane_industry":{"note":"ZQX loop","next_step":"ZQX M4","updated_at":"2026-11-21T21:00:00-05:00",
           "status":"active"}}})";

std::string valet(const std::string& series, const std::string& v, const std::string& d = "2026-12-07") {
    return R"({"observations":[{"d":")" + d + R"(",")" + series + R"(":{"v":")" + v + R"("}}]})";
}

struct FakeGitHub {
    std::map<std::string, std::string> files;
    int status = 200;
    HttpClientResponse handle(const std::string& url) {
        HttpClientResponse r;
        r.statusCode = status;
        if (status != 200) return r;
        auto at = url.find("/contents/");
        std::string path = url.substr(at + 10, url.find('?', at) - at - 10);
        auto it = files.find(path);
        if (it == files.end()) {
            r.statusCode = 404;
            return r;
        }
        r.body = it->second;
        return r;
    }
};

struct NoopRunner : TodoCommandRunner {
    process::RunResult run(const std::vector<std::string>&, std::chrono::milliseconds) override {
        process::RunResult r;
        r.spawned = true;
        r.exitCode = 1;
        r.err = "not in tests";
        return r;
    }
};

// Scripted model: returns `next` and records every request.
class RecordingLlm : public LlmClient {
public:
    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages, const OrderedJson&,
                                          LlmCall& call) override {
        call.provider = "local";
        call.model = "Fake (local)";
        requests.push_back(messages.dump());
        LlmCompletion c;
        c.json = next;
        c.model = "Fake (local)";
        c.provider = "local";
        return SvcResult<LlmCompletion>::ok(std::move(c));
    }
    JsonValue next;
    std::vector<std::string> requests;
};

struct Fixture {
    std::string storage;
    std::string backupFile;
    Database db{makeTestDbConfig(2)};
    FakeGitHub gh;
    GitHubService github{"", 3600,
                         [this](const std::string& url,
                                const std::vector<std::pair<std::string, std::string>>&,
                                int) { return gh.handle(url); }};
    std::map<std::string, std::string> rates;  // series -> Valet body; missing = 404
    int valetStatus = 200;
    StubHttpServer valetStub{[this](const std::string& target) -> StubHttpServer::Reply {
        if (valetStatus != 200) return {valetStatus, ""};
        for (const auto& [series, body] : rates) {
            if (target.find("/" + series + "/") != std::string::npos) return {200, body};
        }
        return {404, R"({"message":"Series not found"})"};
    }};
    int64_t clockSeconds = 0;

    std::unique_ptr<FileService> files;
    std::unique_ptr<MediaService> media;
    std::unique_ptr<NoteService> notes;
    std::unique_ptr<ProjectService> projects;
    std::unique_ptr<ExchangeRateService> fx;
    std::unique_ptr<AutomationStateService> state;
    std::unique_ptr<AutomationTodoBackend> automationTodos;
    std::unique_ptr<TodoSyncService> sync;
    std::unique_ptr<TodoService> todos;
    std::unique_ptr<SystemStatsService> stats;
    SkillRegistry reg;

    int alice = 0, bob = 0, owner = 0;

    Fixture() {
        Logger::setLevel(Logger::Level::ERROR);
        char tmpl[] = "/tmp/forge_m26_XXXXXX";
        storage = mkdtemp(tmpl);
        backupFile = storage + "/last-success";
        cleanup();
        alice = addUser(kAlice, "member");
        bob = addUser(kBob, "member");
        owner = addUser(kOwner, "admin");
        gh.files["state/todos.json"] = kRepoTodos;
        gh.files["state/project-focus.json"] = kFocus;
        gh.files["state/project-notes.json"] = kNotes;
        rates["FXEURCAD"] = valet("FXEURCAD", "1.4624");
        rates["FXUSDCAD"] = valet("FXUSDCAD", "1.4000");

        files = std::make_unique<FileService>(db, storage, nullptr);
        media = std::make_unique<MediaService>(db, *files, storage, nullptr);
        notes = std::make_unique<NoteService>(db);
        projects = std::make_unique<ProjectService>(db, nullptr);
        fx = std::make_unique<ExchangeRateService>(
            valetStub.baseUrl(), ExchangeRateService::kDefaultCacheTtlSeconds,
            [this] { return std::chrono::steady_clock::time_point(std::chrono::seconds(clockSeconds)); });
        AutomationImportConfig c;
        c.repo = "someone/automation";
        c.branch = "main";
        c.ownerUsername = kOwner;
        state = std::make_unique<AutomationStateService>(db, github, c, [this] {
            return std::chrono::steady_clock::time_point(std::chrono::seconds(clockSeconds));
        });
        AutomationTodoConfig tc;
        tc.clonePath = storage + "/clone";
        // Fix list 41: the owner's changes save in the database at once; the sync (never
        // started here) would push them through this runner, which fails.
        automationTodos = std::make_unique<AutomationTodoBackend>(tc, std::make_unique<NoopRunner>());
        sync = std::make_unique<TodoSyncService>(db, *state, automationTodos.get());
        todos = std::make_unique<TodoService>(db, state.get(), sync.get());
        stats = std::make_unique<SystemStatsService>(storage, backupFile);

        AssistantServices svc;
        svc.notes = notes.get();
        svc.media = media.get();
        svc.todos = todos.get();
        svc.rates = fx.get();
        svc.projects = projects.get();
        svc.automation = state.get();
        svc.stats = stats.get();
        svc.db = &db;
        reg = buildAssistantSkills(svc);
    }
    ~Fixture() {
        sync->stop();
        cleanup();
        std::error_code ec;
        fs::remove_all(storage, ec);
        Logger::setLevel(Logger::Level::DEBUG);
    }
    AssistantServices services() {
        AssistantServices svc;
        svc.notes = notes.get();
        svc.media = media.get();
        svc.todos = todos.get();
        svc.rates = fx.get();
        svc.projects = projects.get();
        svc.automation = state.get();
        svc.stats = stats.get();
        svc.db = &db;
        return svc;
    }
    int addUser(const std::string& name, const std::string& role) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role, "
                           "storage_used_bytes, storage_quota_bytes) "
                           "VALUES ($1, $2, 'x', $3, 1500, 10000) RETURNING id",
                           {name, name + "@test.local", role})
            ->getInt("id");
    }
    void cleanup() {
        const std::string who = "(SELECT id FROM users WHERE username LIKE '\\_m26\\_%')";
        db.executeRaw("DELETE FROM playlist_tracks WHERE playlist_id IN "
                      "(SELECT id FROM playlists WHERE owner_id IN " + who + ")");
        db.executeRaw("DELETE FROM playlists WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM notes WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM projects WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM files WHERE owner_id IN " + who);
        db.executeRaw("DELETE FROM users WHERE username LIKE '\\_m26\\_%'");
    }
    // An audio file with tags, added `minutesAgo` minutes ago.
    int addTrack(int user, const std::string& title, const std::string& album,
                 int minutesAgo) {
        int id = db.queryOne("INSERT INTO files (owner_id, filename, filepath, mime_type, size_bytes, "
                             "created_at) VALUES ($1, $2, $3, 'audio/mpeg', 10, "
                             "NOW() - make_interval(mins => $4)) RETURNING id",
                             {std::to_string(user), title + ".mp3", "/tmp/none/" + title,
                              std::to_string(minutesAgo)})
                     ->getInt("id");
        db.execute("INSERT INTO media_metadata (file_id, title, artist, album) VALUES ($1, $2, $3, $4)",
                   {std::to_string(id), title, "ZQX Artist", album});
        return id;
    }
    int addPlaylist(int user, const std::string& name, bool shared, const std::vector<int>& tracks) {
        int id = db.queryOne("INSERT INTO playlists (owner_id, name, is_shared) VALUES ($1, $2, $3) "
                             "RETURNING id",
                             {std::to_string(user), name, shared ? "true" : "false"})
                     ->getInt("id");
        int pos = 0;
        for (int t : tracks) {
            db.execute("INSERT INTO playlist_tracks (playlist_id, file_id, position) VALUES ($1, $2, $3)",
                       {std::to_string(id), std::to_string(t), std::to_string(pos++)});
        }
        return id;
    }
    void addReport(int user, const std::string& createdUtc, const std::string& title) {
        db.execute("INSERT INTO notes (owner_id, title, body_md, kind, state, source, created_at) "
                   "VALUES ($1, $2, 'ZQX brief body', 'report', 'filed', 'automation:brief', $3)",
                   {std::to_string(user), title, createdUtc});
    }
    int addTodo(int user, const std::string& text, int daysAgo = 0, bool once = false) {
        return db.queryOne("INSERT INTO todos (owner_id, text, once, created_at) VALUES "
                           "($1, $2, $3, NOW() - make_interval(days => $4)) RETURNING id",
                           {std::to_string(user), text, once ? "true" : "false",
                            std::to_string(daysAgo)})
            ->getInt("id");
    }
    void addProject(int user, const std::string& title, const std::string& status) {
        db.execute("INSERT INTO projects (owner_id, title, status) VALUES ($1, $2, $3)",
                   {std::to_string(user), title, status});
    }

    SkillCall call(int user, JsonValue args, const std::string& role = "member") const {
        SkillCall c;
        c.userId = user;
        c.userRole = role;
        c.args = std::move(args);
        c.timezone = "America/Toronto";
        c.nowLocal = kNow;
        return c;
    }
    SvcResult<SkillOutput> run(const std::string& skill, int user, JsonValue args = JsonValue::object(),
                               const std::string& role = "member") const {
        const Skill* s = reg.find(skill);
        REQUIRE(s != nullptr);
        REQUIRE_FALSE(SkillRegistry::validateArgs(s->argsSchema, args).has_value());
        return s->run(call(user, std::move(args), role));
    }
    SkillOutput ok(const std::string& skill, int user, JsonValue args = JsonValue::object(),
                   const std::string& role = "member") const {
        auto r = run(skill, user, std::move(args), role);
        if (r.isErr()) FAIL(skill << ": " << r.error().message);
        return r.value();
    }
};

bool hasSecret(const std::string& s) { return s.find(kSecret) != std::string::npos; }

std::vector<std::string> titlesOf(const JsonValue& tracks) {
    std::vector<std::string> out;
    for (const auto& t : tracks) out.push_back(t.value("title", ""));
    return out;
}

} // namespace

// ─── AC-200: one registry ───────────────────────────────────

TEST_CASE("M-26 skills are entries in the one registry, with their tiers (AC-200)",
          "[assistant][m26][db_required]") {
    Fixture f;
    const std::map<std::string, SkillTier> want = {
        {"play_music", SkillTier::Read},     {"music_control", SkillTier::Read},
        {"list_todos", SkillTier::Read},     {"add_todo", SkillTier::Create},
        {"done_todo", SkillTier::Confirm},   {"exchange_rate", SkillTier::Read},
        {"calculate", SkillTier::Read},      {"todays_brief", SkillTier::Read},
        {"project_status", SkillTier::Read}, {"storage_status", SkillTier::Read}};
    for (const auto& [name, tier] : want) {
        const Skill* s = f.reg.find(name);
        REQUIRE(s != nullptr);
        CHECK(s->tier == tier);
    }
    // help, explain, navigate and the three note skills (the services given here) + 10 new.
    // With every service wired (AppContext) that is 14 v1 skills + 10 = 24, and 33 with the
    // fix list 5/6 skills; here 16 + six client actions + widget_data (rates, stats) = 23.
    CHECK(f.reg.skills().size() == 23);
    // The catalog the model reads lists no user data (AC-201).
    CHECK_FALSE(hasSecret(f.reg.catalog()));
    CHECK_FALSE(hasSecret(f.reg.pickSchema().dump()));
}

// ─── Music ──────────────────────────────────────────────────

TEST_CASE("play_music: album tracks in the order added; exact beats partial (AC-204)",
          "[assistant][m26][db_required]") {
    Fixture f;
    f.addTrack(f.alice, "So What", "Kind of Blue", 30);
    f.addTrack(f.alice, "Freddie", "Kind of Blue", 20);
    f.addTrack(f.alice, "Blue in Green", "Kind of Blue", 10);
    f.addTrack(f.alice, "Other", "Kind of Blue ZQX Deluxe", 5);

    auto out = f.ok("play_music", f.alice, {{"what", "album"}, {"query", "kind of blue"}});
    CHECK(out.data["kind"] == "play");
    CHECK(titlesOf(out.data["tracks"]) == std::vector<std::string>{"So What", "Freddie", "Blue in Green"});
    CHECK(out.data["tracks"][0].contains("file_id"));
    CHECK_FALSE(hasSecret(out.message));
    CHECK(out.message.find("kind of blue") != std::string::npos);

    SECTION("a track by its title") {
        auto t = f.ok("play_music", f.alice, {{"what", "track"}, {"query", "FREDDIE"}});
        CHECK(titlesOf(t.data["tracks"]) == std::vector<std::string>{"Freddie"});
    }
}

TEST_CASE("play_music: several equal matches list up to 5 to tap; none says so (AC-205)",
          "[assistant][m26][db_required]") {
    Fixture f;
    for (int i = 0; i < 7; ++i) f.addTrack(f.alice, "Song", "ZQX Album " + std::to_string(i), 10 - i);
    auto out = f.ok("play_music", f.alice, {{"what", "album"}, {"query", "album"}});
    CHECK(out.data["kind"] == "choices");
    CHECK(out.data["action"] == "play");
    CHECK(out.data["choices"].size() == 5);
    CHECK(out.data["total"] == 7);
    CHECK(out.data["choices"][0]["tracks"].size() == 1);
    CHECK_FALSE(hasSecret(out.message));

    auto none = f.run("play_music", f.alice, {{"what", "album"}, {"query", "nothing like it"}});
    REQUIRE(none.isErr());
    CHECK(none.error().code == ErrorCode::NotFound);
}

TEST_CASE("play_music: playlists are the caller's own; another user's never matches (AC-203, AC-205)",
          "[assistant][m26][db_required]") {
    Fixture f;
    int a1 = f.addTrack(f.alice, "A1", "", 3);
    int a2 = f.addTrack(f.alice, "A2", "", 2);
    int b1 = f.addTrack(f.bob, "B1", "Bob Album", 1);
    f.addPlaylist(f.alice, "Road trip", false, {a2, a1});
    f.addPlaylist(f.bob, "Bob private ZQX", false, {b1});
    f.addPlaylist(f.bob, "Bob shared ZQX", true, {b1});

    auto out = f.ok("play_music", f.alice, {{"what", "playlist"}, {"query", "road trip"}});
    CHECK(titlesOf(out.data["tracks"]) == std::vector<std::string>{"A2", "A1"});  // playlist order

    for (const char* q : {"bob private", "bob shared"}) {
        auto r = f.run("play_music", f.alice, {{"what", "playlist"}, {"query", q}});
        CHECK(r.isErr());
    }
    // Bob's tracks and albums are not Alice's either.
    CHECK(f.run("play_music", f.alice, {{"what", "album"}, {"query", "bob album"}}).isErr());
    CHECK(f.run("play_music", f.alice, {{"what", "track"}, {"query", "B1"}}).isErr());
    CHECK(f.run("play_music", f.bob, {{"what", "playlist"}, {"query", "road trip"}}).isErr());
}

TEST_CASE("music_control: a client action; no server player state (AC-206)", "[assistant][m26]") {
    AssistantServices none;
    auto reg = buildAssistantSkills(none);
    const Skill* s = reg.find("music_control");
    REQUIRE(s != nullptr);
    for (const char* action : {"pause", "resume", "next"}) {
        SkillCall c;
        c.userId = 1;
        c.args = {{"action", action}};
        auto r = s->run(c);
        REQUIRE(r.isOk());
        CHECK(r.value().data == JsonValue{{"kind", "player"}, {"action", action}});
    }
}

// ─── To-dos ─────────────────────────────────────────────────

TEST_CASE("list_todos: own open items oldest first, stale marked; two users apart (AC-203, AC-208)",
          "[assistant][m26][db_required]") {
    Fixture f;
    f.addTodo(f.alice, "ZQX newer", 1);
    f.addTodo(f.alice, "ZQX oldest", 10);
    f.addTodo(f.bob, "ZQX bob only", 3);

    auto out = f.ok("list_todos", f.alice);
    REQUIRE(out.data["items"].size() == 2);
    CHECK(out.data["items"][0]["text"] == "ZQX oldest");
    CHECK(out.data["items"][0]["stale"] == true);
    CHECK(out.data["items"][1]["stale"] == false);
    CHECK(out.message == "You have 2 open to-dos (1 stale).");

    auto b = f.ok("list_todos", f.bob);
    REQUIRE(b.data["items"].size() == 1);
    CHECK(b.data["items"][0]["text"] == "ZQX bob only");
}

TEST_CASE("list_todos: the automation owner's list is the repo's; stale when unreachable (AC-208)",
          "[assistant][m26][db_required]") {
    Fixture f;
    // Fix list 41: the owner's rows come from the repo by a sync (here read from GitHub).
    TodoSyncService pull(f.db, *f.state, nullptr);
    TodoService todos(f.db, f.state.get(), &pull);
    AssistantServices svc = f.services();
    svc.todos = &todos;
    f.reg = buildAssistantSkills(svc);
    auto first = f.reg.find("list_todos")->run(f.call(f.owner, JsonValue::object(), "admin"));
    REQUIRE(first.isErr());  // not read in yet: "still loading", never a wait on GitHub
    CHECK(first.error().code == ErrorCode::ServiceUnavailable);
    REQUIRE(pull.syncNow().isOk());
    auto out = f.ok("list_todos", f.owner, JsonValue::object(), "admin");
    REQUIRE(out.data["items"].size() == 2);
    CHECK(out.data["items"][0]["text"] == "ZQX scrap the car");
    CHECK(out.data["source"] == "automation");
    CHECK_FALSE(hasSecret(out.message));

    f.gh.status = 500;
    CHECK(pull.syncNow().isErr());
    auto stale = f.ok("list_todos", f.owner, JsonValue::object(), "admin");
    CHECK(stale.data["stale"] == true);
    CHECK(stale.data["items"].size() == 2);
    CHECK(stale.message.find("could not be reached") != std::string::npos);
}

TEST_CASE("add_todo: runs at once through TodoService, the owner's too (AC-209, fix list 41)",
          "[assistant][m26][db_required]") {
    Fixture f;
    auto out = f.ok("add_todo", f.alice, {{"text", "buy milk"}});
    CHECK(out.data["kind"] == "todo_added");
    CHECK(out.message == "Added \"buy milk\" to your list.");
    auto row = f.db.queryOne("SELECT text FROM todos WHERE owner_id = $1", {std::to_string(f.alice)});
    REQUIRE(row);
    CHECK(row->get("text") == "buy milk");
    CHECK_FALSE(f.db.queryOne("SELECT id FROM todos WHERE owner_id = $1", {std::to_string(f.bob)}));

    // The owner's is saved in Forge at once and queued for the automation repo, even
    // though the repo can't be reached (the fake runner fails every git step).
    auto owned = f.ok("add_todo", f.owner, {{"text", "buy milk"}}, "admin");
    CHECK(owned.data["kind"] == "todo_added");
    CHECK(owned.data["todo"]["text"] == "buy milk");
    auto queued = f.db.queryOne("SELECT verb FROM todo_sync_ops WHERE owner_id = $1",
                                {std::to_string(f.owner)});
    REQUIRE(queued);
    CHECK(queued->get("verb") == "add");
    CHECK(f.sync->syncNow().isErr());
    CHECK(f.db.queryOne("SELECT COUNT(*) AS n FROM todo_sync_ops WHERE owner_id = $1",
                        {std::to_string(f.owner)})->getInt("n") == 1);
}

TEST_CASE("add_todo: a read-only owner list is refused with a plain message (AC-211)",
          "[assistant][m26][db_required]") {
    Fixture f;
    TodoSyncService readOnly(f.db, *f.state, nullptr);  // no clone
    TodoService todos(f.db, f.state.get(), &readOnly);
    AssistantServices svc = f.services();
    svc.todos = &todos;
    auto reg = buildAssistantSkills(svc);
    auto r = reg.find("add_todo")->run(f.call(f.owner, {{"text", "x"}}, "admin"));
    REQUIRE(r.isErr());
    CHECK(r.error().code == ErrorCode::ServiceUnavailable);
}

TEST_CASE("done_todo: Confirm card, then done only after Confirm (AC-210, Q-52)",
          "[assistant][m26][db_required]") {
    Fixture f;
    int milk = f.addTodo(f.alice, "ZQX buy milk", 2);
    int once = f.addTodo(f.alice, "ZQX file taxes", 1, true);
    f.addTodo(f.bob, "ZQX buy milk for bob", 1);

    auto llm = std::make_unique<RecordingLlm>();
    auto* model = llm.get();
    AssistantService assistant(buildAssistantSkills(f.services()), std::move(llm));
    AssistantService::Request req;
    req.userId = f.alice;
    req.userRole = "member";
    req.nowLocal = kNow;
    req.timezone = "America/Toronto";

    SECTION("one match: a card naming the item; done runs on Confirm") {
        model->next = {{"skill", "done_todo"}, {"args", {{"text", "milk"}}}};
        req.message = "mark milk done";
        auto r = assistant.handle(req);
        REQUIRE(r.isOk());
        const auto& reply = r.value();
        CHECK(reply["status"] == "needs_confirmation");
        CHECK(reply["message"] == "Mark the to-do matching \"milk\" done?");
        CHECK(reply["data"]["todo"]["text"] == "ZQX buy milk");
        // Nothing changed yet.
        CHECK(f.db.queryOne("SELECT done_count FROM todos WHERE id = $1", {std::to_string(milk)})
                  ->getInt("done_count") == 0);
        // Another user's tap does nothing.
        CHECK(assistant.confirm(f.bob, "member", reply["confirm_token"]).isErr());

        auto c = assistant.confirm(f.alice, "member", reply["confirm_token"]);
        REQUIRE(c.isOk());
        CHECK(c.value()["status"] == "done");
        CHECK(c.value()["data"]["reopened"] == true);  // reusable: stays open with a count
        CHECK(c.value()["message"] == "Done. It stays on your list (done 1 time).");
        auto row = f.db.queryOne("SELECT status, done_count FROM todos WHERE id = $1",
                                 {std::to_string(milk)});
        CHECK(row->get("status") == "open");
        CHECK(row->getInt("done_count") == 1);
    }

    SECTION("a once item closes; done again says it is already closed") {
        model->next = {{"skill", "done_todo"}, {"args", {{"text", "ZQX file taxes"}}}};
        req.message = "ZQX file taxes is done";
        auto r = assistant.handle(req);
        REQUIRE(r.value()["status"] == "needs_confirmation");
        CHECK(r.value()["message"] == "Mark \"ZQX file taxes\" done?");  // typed exactly
        auto c = assistant.confirm(f.alice, "member", r.value()["confirm_token"]);
        CHECK(c.value()["data"]["reopened"] == false);
        CHECK(f.db.queryOne("SELECT status FROM todos WHERE id = $1", {std::to_string(once)})
                  ->get("status") == "done");
        auto again = assistant.handle(req);
        CHECK(again.value()["status"] == "failed");
        CHECK(again.value()["message"].get<std::string>().find("already done") != std::string::npos);
    }

    SECTION("several matches: no card, up to 5 choices each with its own token") {
        f.addTodo(f.alice, "ZQX buy milk powder", 1);
        model->next = {{"skill", "done_todo"}, {"args", {{"text", "milk"}}}};
        req.message = "mark milk done";
        auto r = assistant.handle(req);
        REQUIRE(r.isOk());
        CHECK(r.value()["status"] == "done");
        CHECK_FALSE(r.value().contains("confirm_token"));
        const auto& choices = r.value()["data"]["choices"];
        REQUIRE(choices.size() == 2);
        CHECK_FALSE(hasSecret(r.value()["message"].get<std::string>()));
        // Tapping one confirms exactly that one.
        auto c = assistant.confirm(f.alice, "member", choices[0]["confirm_token"]);
        REQUIRE(c.isOk());
        CHECK(c.value()["data"]["todo"]["text"] == choices[0]["todo"]["text"]);
    }

    SECTION("no match, and another user's item never matches (AC-203)") {
        model->next = {{"skill", "done_todo"}, {"args", {{"text", "for bob"}}}};
        req.message = "mark milk for bob done";
        auto r = assistant.handle(req);
        CHECK(r.value()["status"] == "failed");
        CHECK(r.value()["message"] == "No open to-do matches \"for bob\".");
    }
}

// ─── Exchange rates ─────────────────────────────────────────

TEST_CASE("exchange_rate: Bank of Canada rate, 2 and 4 decimals, date and source (AC-212)",
          "[assistant][m26][db_required]") {
    Fixture f;
    auto out = f.ok("exchange_rate", f.alice, {{"from", "eur"}, {"amount", 50}});
    CHECK(out.message ==
          "50 EUR = 73.12 CAD (rate 1.4624, 2026-12-07, Bank of Canada).");
    CHECK(out.data["result"].get<double>() == Catch::Approx(73.12));
    CHECK(out.data["source"] == "Bank of Canada");

    SECTION("two non-CAD currencies go through CAD (AC-213)") {
        auto x = f.ok("exchange_rate", f.alice, {{"from", "USD"}, {"to", "EUR"}});
        CHECK(x.data["via_cad"] == true);
        CHECK(x.data["rate"].get<double>() == Catch::Approx(0.9573).margin(0.00005));
        CHECK(x.message.find("worked out through CAD") != std::string::npos);
    }
    SECTION("a currency the Bank does not publish (AC-213)") {
        auto r = f.run("exchange_rate", f.alice, {{"from", "XAU"}});
        REQUIRE(r.isErr());
        CHECK(r.error().message == "The Bank of Canada does not publish a rate for XAU.");
    }
    SECTION("Bank down: cached rate marked stale; nothing cached: unavailable (AC-214)") {
        f.valetStatus = 500;
        f.clockSeconds += 7 * 3600;
        auto stale = f.ok("exchange_rate", f.alice, {{"from", "EUR"}});
        CHECK(stale.data["stale"] == true);
        CHECK(stale.message.find("last rate Forge has") != std::string::npos);
        auto none = f.run("exchange_rate", f.alice, {{"from", "GBP"}});
        REQUIRE(none.isErr());
        CHECK(none.error().message == "The exchange rate is unavailable right now.");
    }
}

TEST_CASE("Item 18: exchange_rate never waits on the Bank; a miss shows the rates card",
          "[assistant][m26][upstream][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    BackgroundWorker worker("test");
    f.fx->setWorker(&worker);
    auto first = f.ok("exchange_rate", f.alice, {{"from", "USD"}, {"to", "EUR"}, {"amount", 20}});
    CHECK(first.data["kind"] == "widget");
    CHECK(first.data["widget"] == "rates");
    CHECK(first.data["pending"] == true);
    CHECK(first.data["series"] == JsonValue::array({"FXUSDCAD", "FXEURCAD"}));
    CHECK(first.message.find("Still fetching") == 0);
    for (int i = 0; i < 3000 && !worker.idle(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(5));
    REQUIRE(worker.idle());
    auto second = f.ok("exchange_rate", f.alice, {{"from", "USD"}, {"to", "EUR"}, {"amount", 20}});
    CHECK(second.data["kind"] == "exchange_rate");
    CHECK(second.data["via_cad"] == true);
    worker.stop();
}

// ─── Calculate ──────────────────────────────────────────────

TEST_CASE("calculate: returns the expression for the client's engine (AC-215)", "[assistant][m26]") {
    auto reg = buildAssistantSkills({});
    SkillCall c;
    c.userId = 1;
    c.args = {{"expression", "sqrt(2)*pi"}};
    auto r = reg.find("calculate")->run(c);
    REQUIRE(r.isOk());
    CHECK(r.value().data["kind"] == "calculate");
    CHECK(r.value().data["expression"] == "sqrt(2)*pi");
    CHECK(r.value().data["angle"] == "rad");
    CHECK(r.value().data["page"]["path"] == "/calculator");
}

// ─── Today's brief ──────────────────────────────────────────

TEST_CASE("todays_brief: opens today's report; else links the latest; else none (AC-217, AC-218)",
          "[assistant][m26][db_required]") {
    Fixture f;
    auto none = f.ok("todays_brief", f.owner, JsonValue::object(), "admin");
    CHECK(none.data["kind"] == "report_none");

    f.addReport(f.owner, "2026-12-07 05:00:00+00", "ZQX Brief Dec 7");
    auto older = f.ok("todays_brief", f.owner, JsonValue::object(), "admin");
    CHECK(older.data["kind"] == "report_latest");
    CHECK(older.message == "No brief yet today. The latest is from Monday, December 7.");

    f.addReport(f.owner, "2026-12-08 05:00:00+00", "ZQX Brief Dec 8");
    auto today = f.ok("todays_brief", f.owner, JsonValue::object(), "admin");
    CHECK(today.data["kind"] == "open_report");
    CHECK(today.data["date"] == "2026-12-08");
    CHECK(today.message == "Opening today's brief (Tuesday, December 8).");
    CHECK(today.data["page"]["path"].get<std::string>().rfind("/notes/", 0) == 0);
    CHECK_FALSE(today.data.dump().find("ZQX brief body") != std::string::npos);

    // Another user never reaches the owner's reports (AC-203).
    CHECK(f.ok("todays_brief", f.alice).data["kind"] == "report_none");
}

// ─── Project status ─────────────────────────────────────────

TEST_CASE("project_status: owner gets focus projects then Forge projects; others only theirs (AC-219, AC-221)",
          "[assistant][m26][db_required]") {
    Fixture f;
    f.addProject(f.owner, "ZQX Owner site", "active");
    f.addProject(f.alice, "ZQX Alice app", "paused");

    auto out = f.ok("project_status", f.owner, JsonValue::object(), "admin");
    REQUIRE(out.data["focus"].size() == 2);
    CHECK(out.data["focus"][0]["name"] == "arcane_industry");  // focus order
    CHECK(out.data["focus"][1]["maturity"] == "product");
    CHECK(out.data["focus"][1]["note_age_days"] == 7);
    REQUIRE(out.data["projects"].size() == 1);
    CHECK(out.data["projects"][0]["status"] == "active");
    CHECK(out.message == "2 focus projects and 1 Forge project.");

    auto alice = f.ok("project_status", f.alice);
    CHECK(alice.data["focus"].empty());
    REQUIRE(alice.data["projects"].size() == 1);
    CHECK(alice.data["projects"][0]["title"] == "ZQX Alice app");
    CHECK(f.ok("project_status", f.bob).data["projects"].empty());

    SECTION("by name, and an unknown name with the names to pick (AC-220)") {
        auto one = f.ok("project_status", f.owner, {{"name", "Forge"}}, "admin");
        CHECK(one.data["focus"].size() == 1);
        CHECK(one.data["projects"].empty());
        auto unknown = f.ok("project_status", f.owner, {{"name", "nope"}}, "admin");
        CHECK(unknown.data["unmatched"] == true);
        CHECK(unknown.data["focus"].size() == 2);
        CHECK(unknown.message == "No project matches \"nope\". Here are the names to pick from.");
    }
    SECTION("GitHub unreachable: last copy marked stale (AC-222)") {
        f.gh.status = 500;
        f.clockSeconds += 3600;
        auto stale = f.ok("project_status", f.owner, JsonValue::object(), "admin");
        CHECK(stale.data["stale"] == true);
        CHECK(stale.data["focus"].size() == 2);
        CHECK(stale.message.find("last copy") != std::string::npos);
    }
}

// ─── Storage and backup facts ───────────────────────────────

TEST_CASE("storage_status: own figures for everyone; drive and backup for admins (AC-223 to AC-225)",
          "[assistant][m26][db_required]") {
    Fixture f;
    auto member = f.ok("storage_status", f.alice);
    CHECK(member.data["own"]["used_bytes"] == 1500);
    CHECK(member.data["own"]["quota_bytes"] == 10000);
    CHECK_FALSE(member.data.contains("drive"));
    CHECK_FALSE(member.data.contains("backup"));
    CHECK(member.message == "Here is your storage.");

    SECTION("no backup recorded") {
        auto admin = f.ok("storage_status", f.owner, JsonValue::object(), "admin");
        CHECK(admin.data["drive"]["total_bytes"].get<uint64_t>() > 0);
        CHECK(admin.data["backup"]["recorded"] == false);
        CHECK(admin.message.find("No backup is recorded") != std::string::npos);
        CHECK(admin.data["pointers"]["library"]["path"] == "/library/");
    }
    SECTION("an old backup is overdue; a fresh one is not") {
        { std::ofstream(f.backupFile) << "2026-01-01T03:00:00-05:00\n"; }
        auto old = f.ok("storage_status", f.owner, JsonValue::object(), "admin");
        CHECK(old.data["backup"]["overdue"] == true);
        std::time_t now = std::time(nullptr) - 3600;
        char buf[40];
        std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S+00:00", std::gmtime(&now));
        { std::ofstream(f.backupFile) << buf << "\n"; }
        auto fresh = f.ok("storage_status", f.owner, JsonValue::object(), "admin");
        CHECK(fresh.data["backup"]["overdue"] == false);
        CHECK(fresh.message == "Here are your storage and backup facts.");
    }
    // AC-225: the skill takes no arguments at all, so it can be pointed at no path.
    CHECK(f.reg.find("storage_status")->argsSchema["properties"].empty());
}

// ─── Note skills on kinds (AC-226, AC-227) ──────────────────

TEST_CASE("list_notes filters by kind and state; create_note saves to the inbox as assistant",
          "[assistant][m26][db_required]") {
    Fixture f;
    f.addReport(f.alice, "2026-12-08 05:00:00+00", "A report");
    auto created = f.ok("create_note", f.alice, {{"title", "Idea one"}, {"body", "b"}, {"kind", "idea"}});
    const int id = created.data["note"]["id"].get<int>();
    auto row = f.db.queryOne("SELECT kind, state, source FROM notes WHERE id = $1", {std::to_string(id)});
    CHECK(row->get("kind") == "idea");
    CHECK(row->get("state") == "inbox");
    CHECK(row->get("source") == "assistant");

    auto plain = f.ok("create_note", f.alice, {{"title", "Plain"}, {"body", ""}});
    CHECK(plain.data["note"]["kind"] == "note");

    auto reports = f.ok("list_notes", f.alice, {{"kind", "report"}});
    REQUIRE(reports.data["notes"]["notes"].size() == 1);
    CHECK(reports.data["notes"]["notes"][0]["title"] == "A report");
    auto inbox = f.ok("list_notes", f.alice, {{"state", "inbox"}});
    CHECK(inbox.data["notes"]["notes"].size() == 2);

    f.db.execute("UPDATE notes SET state = 'archived' WHERE id = $1", {std::to_string(id)});
    CHECK(f.ok("list_notes", f.alice).data["notes"]["notes"].size() == 2);  // archived hidden
    CHECK(f.ok("list_notes", f.alice, {{"state", "archived"}}).data["notes"]["notes"].size() == 1);
    CHECK(f.ok("list_notes", f.bob).data["notes"]["notes"].empty());
}

// ─── AC-201 / AC-202: nothing a skill reads goes to the model ─

TEST_CASE("No hub text reaches the model, even as history (AC-201, AC-202)",
          "[assistant][m26][db_required]") {
    Fixture f;
    f.addTrack(f.owner, "ZQX Track", "Kind of ZQX Blue", 5);
    f.addPlaylist(f.owner, "Road ZQX trip", false, {});
    f.addTodo(f.owner, "unused");  // table row: not the owner's list
    f.addReport(f.owner, "2026-12-08 05:00:00+00", "ZQX Brief");
    f.addProject(f.owner, "ZQX project", "active");
    { std::ofstream(f.backupFile) << "2026-01-01T03:00:00-05:00\n"; }

    auto llm = std::make_unique<RecordingLlm>();
    auto* model = llm.get();
    AssistantService assistant(buildAssistantSkills(f.services()), std::move(llm));

    const std::vector<std::pair<std::string, JsonValue>> picks = {
        {"play_music", {{"what", "album"}, {"query", "kind of"}}},
        {"play_music", {{"what", "playlist"}, {"query", "road"}}},
        {"music_control", {{"action", "pause"}}},
        {"list_todos", JsonValue::object()},
        {"add_todo", {{"text", "buy milk"}}},
        {"done_todo", {{"text", "garage"}}},
        {"exchange_rate", {{"from", "EUR"}, {"amount", 50}}},
        {"calculate", {{"expression", "0.15*80"}}},
        {"todays_brief", JsonValue::object()},
        {"project_status", JsonValue::object()},
        {"project_status", {{"name", "forge"}}},
        {"storage_status", JsonValue::object()},
    };
    JsonValue history = JsonValue::array();
    for (const auto& [skill, args] : picks) {
        INFO(skill);
        model->next = {{"skill", skill}, {"args", args}};
        AssistantService::Request req;
        req.userId = f.owner;
        req.userRole = "admin";
        req.message = "question for " + skill;
        req.timezone = "America/Toronto";
        req.nowLocal = kNow;
        // Clients send the last turns back: the user's words and each reply's message.
        for (size_t i = history.size() > 6 ? history.size() - 6 : 0; i < history.size(); ++i) {
            req.history.push_back(history[i]);
        }
        auto r = assistant.handle(req);
        REQUIRE(r.isOk());
        const std::string message = r.value().value("message", "");
        CHECK_FALSE(hasSecret(message));
        // Storage figures stay off the wire too.
        CHECK(message.find("1500") == std::string::npos);
        history.push_back({{"role", "user"}, {"content", req.message}});
        history.push_back({{"role", "assistant"}, {"content", message}});
    }
    REQUIRE_FALSE(model->requests.empty());
    for (const auto& body : model->requests) CHECK_FALSE(hasSecret(body));
}

// ─── AC-228: API tokens cannot use the Assistant ────────────

namespace {

const char* const kTokStorage = "/tmp/forge_test_m26_tokens_storage";
const char* const kTokNoMigrations = "/tmp/forge_test_m26_tokens_no_migrations";

struct TokenApp {
    Config config;
    AppContext app;
    Router router;
    int userId = 0;
    std::string jwt;
    std::string startedAt;
    TokenApp() {
        ensureCryptoInit();
        Logger::setLevel(Logger::Level::ERROR);
        fs::create_directories(kTokStorage);
        fs::create_directories(kTokNoMigrations);
        config = makeAuthTestConfig("test_jwt_secret_m26");
        config.set("storage_path", kTokStorage);
        config.set("migrations_path", kTokNoMigrations);
        config.set("general_rate_limit_max", "100000");
        config.set("general_rate_limit_refill", "10000");
        config.set("allowed_origin", "http://localhost:3000");
        config.set("assistant_enabled", "true");
        // Never reached: the request is refused before any model call.
        config.set("assistant_llm_url", "http://127.0.0.1:9");
        {
            Database db(makeTestDbConfig());
            cleanup(db);
            startedAt = db.queryOne("SELECT NOW()::text AS t")->get("t");
        }
        app = AppContext::create(config);
        REQUIRE(app.assistantController);
        // AppContext queues its start-up jobs (MP3 backfill, assistant roll-up). Nothing runs
        // them here; leave none behind for the scheduler tests, which run every due job.
        app.db->execute("DELETE FROM scheduled_jobs WHERE status = 'pending' AND job_type IN "
                        "('media_duration_backfill', 'assistant_usage_rollup') "
                        "AND created_at >= $1::timestamptz",
                        {startedAt});
        app.wsManager = std::make_unique<WebSocketManager>(
            [](int) -> Connection* { return nullptr; }, [](int) {}, [](int) {}, *app.authService);
        registerRoutes(router, config, app);
        app.db->execute("INSERT INTO users (username, email, password_hash, role) VALUES "
                        "('_m26tok_user', '_m26tok_user@test.com', 'x', 'admin')");
        userId = app.db->queryOne("SELECT id FROM users WHERE username = '_m26tok_user'")->getInt("id");
        jwt = app.authService->createAccessToken(userId, "admin");
    }
    ~TokenApp() {
        if (app.db) {
            cleanup(*app.db);
            // Enabling the assistant queued its daily roll-up; leave no due job behind for
            // the scheduler tests.
            app.db->execute("DELETE FROM scheduled_jobs WHERE job_type = 'assistant_usage_rollup' "
                            "AND created_at >= $1::timestamptz",
                            {startedAt});
        }
        fs::remove_all(kTokStorage);
        fs::remove_all(kTokNoMigrations);
        Logger::setLevel(Logger::Level::DEBUG);
    }
    static void cleanup(Database& db) {
        db.executeRaw("DELETE FROM users WHERE username LIKE '\\_m26tok%'");
    }
    int call(const std::string& method, const std::string& path, const std::string& bearer,
             const std::string& body = "") {
        std::string raw = method + " " + path + " HTTP/1.1\r\nHost: localhost\r\n";
        raw += "Authorization: Bearer " + bearer + "\r\n";
        if (!body.empty()) {
            raw += "Content-Type: application/json\r\nContent-Length: " +
                   std::to_string(body.size()) + "\r\n";
        }
        raw += "\r\n" + body;
        HttpParser parser;
        parser.feed({raw.data(), raw.size()});
        Connection conn(-1);
        conn.clientIp = "10.0.26.1";
        RequestContext ctx{parser.request(), conn};
        ctx.requestId = "test";
        router.dispatch(ctx);
        return ctx.responseStatus;
    }
};

TokenApp* g_tokApp = nullptr;
struct TokenAppCleanup {
    ~TokenAppCleanup() { delete g_tokApp; }
} g_tokAppCleanup;

} // namespace

TEST_CASE("Assistant routes refuse API tokens whatever their scopes (AC-228)",
          "[assistant][m26][db_required]") {
    if (!g_tokApp) g_tokApp = new TokenApp();
    TokenApp& t = *g_tokApp;
    JsonValue body;
    body["name"] = "m26 all scopes";
    body["scopes"] = ApiTokenService::knownScopes();
    auto made = t.app.apiTokenService->create(t.userId, body);
    REQUIRE(made.isOk());
    const std::string secret = made.value()["secret"].get<std::string>();

    CHECK(t.call("POST", "/api/v1/assistant", secret, R"({"message":"list my to-dos"})") == 403);
    CHECK(t.call("GET", "/api/v1/assistant/jobs/abc", secret) == 403);
    CHECK(t.call("POST", "/api/v1/assistant/confirm", secret, R"({"token":"abc"})") == 403);
    // The same user's login still gets through to the route (404: no such job).
    CHECK(t.call("GET", "/api/v1/assistant/jobs/abc", t.jwt) == 404);
}
