// Live evaluation of the assistant against the real local model and the dev database.
// Hidden by default ("[.]" tag). Run on the Forge box with forge-llm running:
//   ./forge-tests "[assistant_live]"            (FORGE_LLM_URL overrides http://127.0.0.1:8091)
// Prints one line per utterance and fails if any pick is wrong.
#include <catch2/catch_test_macros.hpp>

#include "db/Database.h"
#include "services/AssistantService.h"
#include "services/EventService.h"
#include "services/FileService.h"
#include "services/NoteService.h"
#include "services/NotificationService.h"
#include "services/SearchService.h"
#include "services/assistant/AssistantSkills.h"
#include "util/Crypto.h"
#include "util/HttpClient.h"
#include "test_helpers.h"

#include <cstdio>
#include <cstdlib>
#include <functional>
#include <string>
#include <vector>

using namespace forge;
using namespace forge::test;

namespace {

struct Case {
    std::string utterance;
    std::function<bool(const JsonValue& reply)> ok;
    std::string expect;
};

bool isSkill(const JsonValue& r, const std::string& name) { return r.value("skill", "") == name; }

std::string lower(std::string s) {
    for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

} // namespace

TEST_CASE("Assistant live eval: Qwen3-4B picks the right skill", "[.][assistant_live]") {
    ensureCryptoInit();
    if (!canConnectToTestDb()) { SKIP("DB not available"); }
    const char* env = std::getenv("FORGE_LLM_URL");
    std::string llmUrl = env ? env : "http://127.0.0.1:8091";
    {
        HttpClient probe;
        if (probe.get(llmUrl + "/health", {}, 3).statusCode != 200) SKIP("model not running at " + llmUrl);
    }

    Database db(makeTestDbConfig(2));
    std::string uname = "assistant_eval_" + Crypto::randomHex(4);
    auto row = db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', 'member') RETURNING id",
                           {uname, uname + "@example.com"});
    REQUIRE(row.has_value());
    int userId = row->getInt("id");

    NoteService notes(db);
    EventService events(db);
    SearchService search(db);
    NotificationService notifs(db);
    FileService files(db, "/tmp/forge-assistant-eval");
    AssistantServices svc{&notes, &events, &search, &notifs, &files};
    AssistantService assistant(buildAssistantSkills(svc),
                               std::make_unique<HttpLlmClient>(llmUrl, "eval", 60, 256));


    // Sunday 2026-11-22 11:30 in Toronto.
    std::vector<Case> cases = {
        {"take me to my calendar",
         [](const JsonValue& r) { return isSkill(r, "navigate") && r["data"]["page"]["key"] == "calendar"; },
         "navigate calendar"},
        {"open music", [](const JsonValue& r) { return isSkill(r, "navigate") && r["data"]["page"]["key"] == "music"; },
         "navigate music"},
        {"how do I upload a file?",
         [](const JsonValue& r) { return isSkill(r, "explain") && r["data"]["topic"] == "upload_files"; },
         "explain upload_files"},
        {"how can I share a folder with my brother",
         [](const JsonValue& r) { return isSkill(r, "explain") && r["data"]["topic"] == "share_folder"; },
         "explain share_folder"},
        {"where is the offline wikipedia",
         [](const JsonValue& r) {
             return (isSkill(r, "navigate") && r["data"]["page"]["key"] == "library") ||
                    (isSkill(r, "explain") && r["data"]["topic"] == "library");
         },
         "library (navigate or explain)"},
        {"find my notes about taxes",
         [](const JsonValue& r) {
             return isSkill(r, "search") && lower(r["data"]["query"].get<std::string>()).find("tax") != std::string::npos;
         },
         "search tax"},
        {"what's on my schedule this week", [](const JsonValue& r) { return isSkill(r, "list_events"); }, "list_events"},
        {"make a note called groceries with milk and eggs",
         [](const JsonValue& r) {
             return isSkill(r, "create_note") && r["status"] == "done" &&
                    lower(r["data"]["note"]["title"].get<std::string>()).find("groceries") != std::string::npos;
         },
         "create_note groceries"},
        {"remind me to call mom tomorrow at 3pm",
         [](const JsonValue& r) {
             return isSkill(r, "create_event") && r["status"] == "done" &&
                    r["data"]["event"].value("start_local", "").rfind("2026-11-23T15:00", 0) == 0;
         },
         "create_event 2026-11-23 15:00"},
        {"dentist appointment on friday at 9:30 for an hour",
         [](const JsonValue& r) {
             return isSkill(r, "create_event") && r["status"] == "done" &&
                    r["data"]["event"].value("start_local", "").rfind("2026-11-27T09:30", 0) == 0 &&
                    r["data"]["event"].value("end_local", "").rfind("2026-11-27T10:30", 0) == 0;
         },
         "create_event 2026-11-27 09:30-10:30"},
        {"delete my groceries note",
         [](const JsonValue& r) { return isSkill(r, "delete_note") && r["status"] == "needs_confirmation"; },
         "delete_note → confirm"},
        {"cancel the dentist appointment",
         [](const JsonValue& r) { return isSkill(r, "delete_event") && r["status"] == "needs_confirmation"; },
         "delete_event → confirm"},
        {"show my unread notifications", [](const JsonValue& r) { return isSkill(r, "unread_notifications"); },
         "unread_notifications"},
        {"mark all my notifications as read", [](const JsonValue& r) { return isSkill(r, "mark_notifications_read"); },
         "mark_notifications_read"},
        {"what files did I add recently", [](const JsonValue& r) { return isSkill(r, "recent_files"); }, "recent_files"},
        {"what can you do?", [](const JsonValue& r) { return isSkill(r, "help"); }, "help"},
        {"what's the weather on mars", [](const JsonValue& r) { return isSkill(r, "help"); }, "help"},
    };

    int passed = 0;
    for (const auto& c : cases) {
        AssistantService::Request req;
        req.userId = userId;
        req.userRole = "member";
        req.message = c.utterance;
        req.timezone = "America/Toronto";
        req.nowLocal = "2026-11-22T11:30";
        auto r = assistant.handle(req);
        bool good = r.isOk() && c.ok(r.value());
        passed += good ? 1 : 0;
        std::printf("%s %-52s want %-30s got %s\n", good ? "PASS" : "FAIL", c.utterance.c_str(),
                    c.expect.c_str(),
                    r.isOk() ? (r.value().value("skill", "?") + " " + r.value().value("status", "") +
                                " " + r.value().value("message", "") +
                                (r.value().contains("data") && r.value()["data"].contains("event")
                                     ? " [" + r.value()["data"]["event"].value("start_local", "") + " → " +
                                           r.value()["data"]["event"].value("end_local", "") + "]"
                                     : std::string())).c_str()
                             : r.error().message.c_str());
    }
    std::printf("assistant live eval: %d/%zu\n", passed, cases.size());

    db.execute("DELETE FROM users WHERE id = $1", {std::to_string(userId)});
    CHECK(passed == static_cast<int>(cases.size()));
}
