// Saved assistant conversations (migration 027, docs/assistant.md "Conversations"): owner
// scoping, paging, auto-titles, history from stored turns, no stored confirm tokens, cascade.
// Postgres is real; the model is a FakeLlm (the pattern in test_assistant.cpp).
#include <catch2/catch_test_macros.hpp>

#include "db/Database.h"
#include "services/AssistantService.h"
#include "services/ConversationService.h"
#include "util/Logger.h"

#include "test_helpers.h"

#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

using namespace forge;
using namespace forge::test;

namespace {

constexpr const char* kAlice = "_conv_alice";
constexpr const char* kBob = "_conv_bob";

// Returns a scripted pick and records the messages it was sent.
class FakeLlm : public LlmClient {
public:
    explicit FakeLlm(JsonValue answer) : answer_(std::move(answer)) {}
    using LlmClient::completeJson;
    SvcResult<LlmCompletion> completeJson(const JsonValue& messages, const OrderedJson&,
                                          LlmCall& call) override {
        call.provider = "local";
        call.model = "Fake (local)";
        {
            std::lock_guard<std::mutex> lk(mutex);
            lastMessages = messages;
        }
        ++calls;
        if (fail) return SvcResult<LlmCompletion>::err(ServiceError::serviceUnavailable("model down"));
        LlmCompletion c;
        {
            std::lock_guard<std::mutex> lk(mutex);
            c.json = answer_;
        }
        c.model = "Fake (local)";
        c.provider = "local";
        return SvcResult<LlmCompletion>::ok(std::move(c));
    }
    void setAnswer(JsonValue a) {
        std::lock_guard<std::mutex> lk(mutex);
        answer_ = std::move(a);
    }
    JsonValue messages() {
        std::lock_guard<std::mutex> lk(mutex);
        return lastMessages;
    }
    std::mutex mutex;
    JsonValue answer_;
    JsonValue lastMessages;
    std::atomic<int> calls{0};
    std::atomic<bool> fail{false};
};

OrderedJson objSchema(OrderedJson props, OrderedJson required) {
    return {{"type", "object"}, {"properties", std::move(props)}, {"required", std::move(required)},
            {"additionalProperties", false}};
}

// echo (read, {text}) and remove (confirm, {title}).
SkillRegistry registry() {
    SkillRegistry reg;
    Skill echo;
    echo.name = "echo";
    echo.description = "test skill";
    echo.tier = SkillTier::Read;
    echo.argsSchema = objSchema({{"text", {{"type", "string"}}}}, {"text"});
    echo.run = [](const SkillCall& c) {
        SkillOutput o;
        o.data = {{"kind", "answer"}, {"text", c.args["text"]}};
        o.message = "echo: " + c.args["text"].get<std::string>();
        return SvcResult<SkillOutput>::ok(o);
    };
    reg.add(std::move(echo));
    Skill rm;
    rm.name = "remove";
    rm.description = "test skill";
    rm.tier = SkillTier::Confirm;
    rm.argsSchema = objSchema({{"title", {{"type", "string"}}}}, {"title"});
    rm.run = [](const SkillCall&) {
        SkillOutput o;
        o.data = {{"kind", "deleted"}};
        o.message = "Deleted";
        return SvcResult<SkillOutput>::ok(o);
    };
    rm.prepare = [](const SkillCall&) {
        PreparedAction a;
        a.resolvedArgs = {{"id", 7}};
        a.summary = "Delete \"x\"?";
        a.data = {{"kind", "note"}, {"title", "x"}};
        return SvcResult<PreparedAction>::ok(a);
    };
    reg.add(std::move(rm));
    return reg;
}

struct Fixture {
    Database db{makeTestDbConfig(2)};
    ConversationService conv{db};
    FakeLlm* llm = nullptr;
    std::unique_ptr<AssistantService> assistant;
    int alice = 0, bob = 0;

    Fixture() {
        Logger::setLevel(Logger::Level::ERROR);
        cleanup();
        alice = addUser(kAlice);
        bob = addUser(kBob);
        auto fake = std::make_unique<FakeLlm>(JsonValue{{"skill", "echo"}, {"args", {{"text", "hi"}}}});
        llm = fake.get();
        assistant = std::make_unique<AssistantService>(registry(), std::move(fake));
        assistant->setReplySink([this](const AssistantService::Request& req,
                                       const SvcResult<JsonValue>& reply) {
            conv.recordReply(req, reply);
        });
    }
    ~Fixture() {
        assistant.reset();
        cleanup();
        Logger::setLevel(Logger::Level::DEBUG);
    }
    int addUser(const std::string& name) {
        return db.queryOne("INSERT INTO users (username, email, password_hash, role) "
                           "VALUES ($1, $2, 'x', 'member') RETURNING id",
                           {name, name + "@test.local"})
            ->getInt("id");
    }
    void cleanup() {
        // Conversations and messages go with their users (ON DELETE CASCADE).
        db.execute("DELETE FROM users WHERE username IN ($1, $2)", {kAlice, kBob});
    }
    int create(int user, const std::string& title = "") {
        auto r = conv.create(user, title);
        REQUIRE(r.isOk());
        return r.value()["id"].get<int>();
    }
    void addTurn(int user, int id, const std::string& role, const std::string& text,
                 JsonValue reply = nullptr) {
        REQUIRE(conv.append(user, id, role, text, reply, "").isOk());
    }
    AssistantService::Request request(int user, int id, std::string message) {
        AssistantService::Request r;
        r.userId = user;
        r.userRole = "member";
        r.message = std::move(message);
        r.timezone = "America/Toronto";
        r.nowLocal = "2026-12-08T09:30";
        r.conversationId = id;
        return r;
    }
    // Submit through the conversation and poll until the reply (the sink stores it).
    JsonValue ask(int user, int id, const std::string& message, JsonValue clientHistory = nullptr) {
        auto req = request(user, id, message);
        req.history = std::move(clientHistory);
        auto sub = conv.submitTurn(*assistant, req);
        REQUIRE(sub.isOk());
        const std::string job = sub.value()["job_id"].get<std::string>();
        for (int i = 0; i < 1000; ++i) {
            auto p = assistant->poll(user, job);
            if (p.isErr()) return JsonValue{{"error", p.error().message}};
            if (p.value()) return *p.value();
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        FAIL("the assistant never answered");
        return nullptr;
    }
    JsonValue allMessages(int user, int id) {
        MessageListQuery q;
        q.limit = 100;
        auto r = conv.messages(user, id, q);
        REQUIRE(r.isOk());
        return r.value()["items"];
    }
};

} // namespace

TEST_CASE("Fix 3: a conversation is its owner's only; another user's id is a missing one",
          "[assistant][conversations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int id = f.create(f.alice, "Garden plans");
    f.addTurn(f.alice, id, "user", "plan the garden");

    // Bob's list is empty, and every call on Alice's id is 404 for him.
    ConversationListQuery q;
    CHECK(f.conv.list(f.bob, q).value()["items"].empty());
    CHECK(f.conv.list(f.alice, q).value()["items"].size() == 1);
    CHECK(f.conv.get(f.bob, id).error().code == ErrorCode::NotFound);
    CHECK(f.conv.update(f.bob, id, std::string("Mine"), std::nullopt).error().code == ErrorCode::NotFound);
    CHECK(f.conv.messages(f.bob, id, {}).error().code == ErrorCode::NotFound);
    CHECK(f.conv.history(f.bob, id, 6).error().code == ErrorCode::NotFound);
    CHECK(f.conv.append(f.bob, id, "user", "hi", nullptr, "").error().code == ErrorCode::NotFound);
    CHECK(f.conv.remove(f.bob, id).error().code == ErrorCode::NotFound);
    // A turn through Bob's request never reaches the model.
    auto sub = f.conv.submitTurn(*f.assistant, f.request(f.bob, id, "hello"));
    REQUIRE(sub.isErr());
    CHECK(sub.error().code == ErrorCode::NotFound);
    CHECK(f.llm->calls == 0);

    // Nothing of Alice's changed.
    auto mine = f.conv.get(f.alice, id).value();
    CHECK(mine["title"] == "Garden plans");
    CHECK(f.allMessages(f.alice, id).size() == 1);

    // Rename and archive by the owner; archived chats leave the default list.
    CHECK(f.conv.update(f.alice, id, std::string("  Spring garden "), std::nullopt).value()["title"] ==
          "Spring garden");
    CHECK(f.conv.update(f.alice, id, std::string("   "), std::nullopt).error().code == ErrorCode::BadRequest);
    CHECK(f.conv.update(f.alice, id, std::string(121, 'a'), std::nullopt).error().code ==
          ErrorCode::BadRequest);
    CHECK(f.conv.update(f.alice, id, std::nullopt, true).value()["archived"] == true);
    CHECK(f.conv.list(f.alice, q).value()["items"].empty());
    q.archived = true;
    CHECK(f.conv.list(f.alice, q).value()["items"].size() == 1);
}

TEST_CASE("Fix 3: conversations page newest updated first with a cursor; search by title",
          "[assistant][conversations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    std::vector<int> ids;
    for (int i = 0; i < 5; ++i) ids.push_back(f.create(f.alice, "Chat " + std::to_string(i)));
    // A new message moves a chat to the top.
    f.addTurn(f.alice, ids[1], "user", "bump");
    // "50%_off" must match literally, not as a pattern.
    const int odd = f.create(f.alice, "Deal 50%_off");

    ConversationListQuery q;
    q.limit = 2;
    std::vector<int> seen;
    std::string cursor;
    for (int page = 0; page < 10; ++page) {
        q.cursor = cursor;
        auto r = f.conv.list(f.alice, q);
        REQUIRE(r.isOk());
        for (const auto& c : r.value()["items"]) seen.push_back(c["id"].get<int>());
        if (!r.value()["has_more"].get<bool>()) {
            CHECK_FALSE(r.value().contains("next_cursor"));
            break;
        }
        cursor = r.value()["next_cursor"].get<std::string>();
    }
    REQUIRE(seen.size() == 6);
    CHECK(seen == std::vector<int>{odd, ids[1], ids[4], ids[3], ids[2], ids[0]});

    q.cursor = "nope";
    CHECK(f.conv.list(f.alice, q).error().code == ErrorCode::BadRequest);

    ConversationListQuery search;
    search.q = "chat 3";
    auto found = f.conv.list(f.alice, search).value()["items"];
    REQUIRE(found.size() == 1);
    CHECK(found[0]["id"] == ids[3]);
    search.q = "%";
    CHECK(f.conv.list(f.alice, search).value()["items"].size() == 1);  // only "Deal 50%_off"
    search.q = "_";
    CHECK(f.conv.list(f.alice, search).value()["items"].size() == 1);

    // Messages: the newest page first, oldest→newest inside it; the cursor goes back.
    const int chat = f.create(f.alice);
    for (int i = 0; i < 5; ++i) f.addTurn(f.alice, chat, i % 2 ? "assistant" : "user", "m" + std::to_string(i));
    MessageListQuery mq;
    mq.limit = 2;
    auto p1 = f.conv.messages(f.alice, chat, mq).value();
    CHECK(p1["items"][0]["content"] == "m3");
    CHECK(p1["items"][1]["content"] == "m4");
    REQUIRE(p1["has_more"] == true);
    mq.cursor = p1["next_cursor"].get<std::string>();
    auto p2 = f.conv.messages(f.alice, chat, mq).value();
    CHECK(p2["items"][0]["content"] == "m1");
    CHECK(p2["items"][1]["content"] == "m2");
    mq.cursor = p2["next_cursor"].get<std::string>();
    auto p3 = f.conv.messages(f.alice, chat, mq).value();
    REQUIRE(p3["items"].size() == 1);
    CHECK(p3["items"][0]["content"] == "m0");
    CHECK(p3["has_more"] == false);
    // The list's preview is the last message.
    CHECK(f.conv.get(f.alice, chat).value()["preview"] == "m4");
}

TEST_CASE("Fix 3: the first user message names an untitled conversation",
          "[assistant][conversations][db_required]") {
    CHECK(ConversationService::autoTitle("  What's   on\nmy list?  ") == "What's on my list?");
    const std::string longMsg =
        "Please help me plan a vegetable garden for the spring with tomatoes, beans and kale";
    const std::string t = ConversationService::autoTitle(longMsg);
    CHECK(t == "Please help me plan a vegetable garden for the spring with\xE2\x80\xA6");
    CHECK(t.size() <= 64);
    // No space far enough in: a hard cut at 60 characters (code points, not bytes).
    std::string word;
    for (int i = 0; i < 70; ++i) word += "\xC3\xA9";  // é
    const std::string hard = ConversationService::autoTitle(word);
    CHECK(hard.size() == 60 * 2 + 3);

    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int untitled = f.create(f.alice);
    CHECK(f.conv.get(f.alice, untitled).value()["title"] == "");
    f.ask(f.alice, untitled, longMsg);
    CHECK(f.conv.get(f.alice, untitled).value()["title"] == t);
    // Later messages don't rename it.
    f.ask(f.alice, untitled, "And roses");
    CHECK(f.conv.get(f.alice, untitled).value()["title"] == t);

    // A titled one keeps its title.
    const int titled = f.create(f.alice, "Mine");
    f.ask(f.alice, titled, "hello there");
    CHECK(f.conv.get(f.alice, titled).value()["title"] == "Mine");
}

TEST_CASE("Fix 3: a conversation turn sends the stored turns as history, not the client's",
          "[assistant][conversations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int id = f.create(f.alice);
    for (int i = 0; i < 4; ++i) {
        f.addTurn(f.alice, id, "user", "q" + std::to_string(i));
        f.addTurn(f.alice, id, "assistant", "a" + std::to_string(i),
                  JsonValue{{"status", "done"}, {"skill", "echo"}, {"message", "a" + std::to_string(i)}});
    }
    // A failed request stays visible but never reaches the model.
    f.addTurn(f.alice, id, "assistant", "model down", JsonValue{{"status", "error"}, {"message", "model down"}});

    JsonValue fakeHistory = JsonValue::array();
    fakeHistory.push_back({{"role", "user"}, {"content", "INJECTED"}});
    auto reply = f.ask(f.alice, id, "and now?", fakeHistory);
    CHECK(reply["status"] == "done");

    // system + the last 6 stored turns (no error row, no client history) + the new message.
    JsonValue sent = f.llm->messages();
    REQUIRE(sent.size() == 1 + AssistantService::MAX_HISTORY + 1);
    CHECK(sent[0]["role"] == "system");
    std::vector<std::string> contents;
    for (std::size_t i = 1; i < sent.size(); ++i) contents.push_back(sent[i]["content"].get<std::string>());
    CHECK(contents == std::vector<std::string>{"q1", "a1", "q2", "a2", "q3", "a3", "and now?"});
    CHECK(sent.dump().find("INJECTED") == std::string::npos);

    // Both turns stored, the reply whole (to re-render), once even if polled again.
    auto all = f.allMessages(f.alice, id);
    REQUIRE(all.size() == 11);
    CHECK(all[9]["role"] == "user");
    CHECK(all[9]["content"] == "and now?");
    CHECK(all[10]["role"] == "assistant");
    CHECK(all[10]["content"] == "echo: hi");
    CHECK(all[10]["reply"]["skill"] == "echo");
    CHECK(all[10]["reply"]["data"]["kind"] == "answer");
    CHECK(all[10]["reply"]["model"] == "Fake (local)");
    CHECK(all[10]["request_id"] == reply["request_id"]);

    // A model failure is stored as an error turn.
    f.llm->fail = true;
    auto failed = f.ask(f.alice, id, "again");
    CHECK(failed.contains("error"));
    all = f.allMessages(f.alice, id);
    REQUIRE(all.size() == 13);
    CHECK(all[12]["reply"]["status"] == "error");

    // Without a conversation nothing is stored and the client's history is used.
    f.llm->fail = false;
    auto plain = f.request(f.alice, 0, "plain");
    plain.history = fakeHistory;
    REQUIRE(f.assistant->handle(plain).isOk());
    CHECK(f.llm->messages().dump().find("INJECTED") != std::string::npos);
    CHECK(f.allMessages(f.alice, id).size() == 13);
}

TEST_CASE("Fix 3: confirm tokens are never stored with a reply",
          "[assistant][conversations][db_required]") {
    JsonValue withChoices = {
        {"status", "done"}, {"confirm_token", "t0"}, {"expires_in", 300},
        {"data", {{"kind", "choices"}, {"choices", {{{"label", "a"}, {"confirm_token", "t1"}},
                                                    {{"label", "b"}, {"confirm_token", "t2"}}}}}}};
    const auto clean = ConversationService::storableReply(withChoices);
    CHECK(clean.dump().find("confirm_token") == std::string::npos);
    CHECK_FALSE(clean.contains("expires_in"));
    CHECK(clean["data"]["choices"][1]["label"] == "b");

    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    f.llm->setAnswer({{"skill", "remove"}, {"args", {{"title", "x"}}}});
    const int id = f.create(f.alice);
    auto reply = f.ask(f.alice, id, "delete x");
    REQUIRE(reply["status"] == "needs_confirmation");
    const std::string token = reply["confirm_token"].get<std::string>();
    CHECK_FALSE(token.empty());

    auto all = f.allMessages(f.alice, id);
    REQUIRE(all.size() == 2);
    CHECK(all[1]["reply"]["status"] == "needs_confirmation");
    CHECK(all[1]["reply"]["data"]["title"] == "x");
    CHECK_FALSE(all[1]["reply"].contains("confirm_token"));
    auto raw = f.db.queryOne("SELECT count(*)::int AS n FROM assistant_messages WHERE conversation_id = $1 "
                             "AND (reply::text LIKE '%confirm_token%' OR reply::text LIKE '%' || $2 || '%')",
                             {std::to_string(id), token});
    CHECK(raw->getInt("n") == 0);

    // The live token still works (it lives in server memory only).
    CHECK(f.assistant->confirm(f.alice, "member", token).isOk());
}

TEST_CASE("Fix 3: deleting a conversation deletes its messages; a deleted user's chats go too",
          "[assistant][conversations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int id = f.create(f.alice, "Doomed");
    const int keep = f.create(f.alice, "Kept");
    f.addTurn(f.alice, id, "user", "one");
    f.addTurn(f.alice, id, "assistant", "two", JsonValue{{"status", "done"}});
    f.addTurn(f.alice, keep, "user", "three");
    auto count = [&](int conv) {
        return f.db.queryOne("SELECT count(*)::int AS n FROM assistant_messages WHERE conversation_id = $1",
                             {std::to_string(conv)})->getInt("n");
    };
    CHECK(count(id) == 2);

    REQUIRE(f.conv.remove(f.alice, id).isOk());
    CHECK(count(id) == 0);
    CHECK(count(keep) == 1);
    CHECK(f.conv.get(f.alice, id).error().code == ErrorCode::NotFound);
    CHECK(f.conv.remove(f.alice, id).error().code == ErrorCode::NotFound);

    // A reply arriving for a deleted conversation is dropped quietly.
    AssistantService::Request late;
    late.userId = f.alice;
    late.conversationId = id;
    f.conv.recordReply(late, SvcResult<JsonValue>::ok(JsonValue{{"status", "done"}, {"message", "late"}}));
    CHECK(count(id) == 0);

    f.db.execute("DELETE FROM users WHERE id = $1", {std::to_string(f.alice)});
    CHECK(f.db.queryOne("SELECT count(*)::int AS n FROM assistant_conversations WHERE id = $1",
                        {std::to_string(keep)})->getInt("n") == 0);
    CHECK(count(keep) == 0);
}

TEST_CASE("Fix 3: a saved turn's reply is stored even when nobody polls for it",
          "[assistant][conversations][db_required]") {
    if (!canConnectToTestDb()) { SKIP("PostgreSQL not available"); }
    Fixture f;
    const int id = f.create(f.alice);
    // Alice sends twice and walks away without polling (switched chats, closed the page).
    for (const char* text : {"first", "second"}) {
        auto sub = f.conv.submitTurn(*f.assistant, f.request(f.alice, id, text));
        REQUIRE(sub.isOk());
        CHECK(sub.value()["conversation"]["id"] == id);
    }
    for (int i = 0; i < 1000 && f.llm->calls < 2; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    REQUIRE(f.llm->calls == 2);
    std::this_thread::sleep_for(std::chrono::milliseconds(50));  // the workers hand the picks over

    // Her answered turns don't block a third request (2 per user at a time) ...
    auto third = f.conv.submitTurn(*f.assistant, f.request(f.alice, id, "third"));
    REQUIRE(third.isOk());
    // ... because the next event-loop call finished and stored them, before the history.
    auto all = f.allMessages(f.alice, id);
    // (The first reply may land before "second": the second submit settles it if it's in.)
    REQUIRE(all.size() == 5);
    int replies = 0;
    for (const auto& m : all) replies += m["role"] == "assistant";
    CHECK(replies == 2);
    CHECK(all[0]["content"] == "first");
    CHECK(all[4]["content"] == "third");
    auto past = f.conv.history(f.alice, id, AssistantService::MAX_HISTORY).value();
    CHECK(past.size() == 5);

    // A turn without a conversation still waits for its owner's poll (nothing to store).
    auto plain = f.assistant->submit(f.request(f.bob, 0, "unsaved"));
    REQUIRE(plain.isOk());
}

TEST_CASE("Fix list 36: saved replies come back with the caller's own thumbs",
          "[assistant][conversations][db_required]") {
    Fixture f;
    auto clearUsage = [&] {
        f.db.execute("DELETE FROM assistant_usage WHERE request_id LIKE '_fix36_%'");
    };
    clearUsage();
    auto usage = [&](int user, const std::string& req, const std::string& stage, const std::string& rating) {
        f.db.execute(
            "INSERT INTO assistant_usage (user_id, provider, model, skill, ok, request_id, stage, rating) "
            "VALUES ($1::int, 'local', 'Fake', 'echo', TRUE, $2, $3, NULLIF($4, '')::smallint)",
            {std::to_string(user), req, stage, rating});
    };
    const int chat = f.create(f.alice);
    f.addTurn(f.alice, chat, "user", "q1");
    REQUIRE(f.conv.append(f.alice, chat, "assistant", "a1", nullptr, "_fix36_up").isOk());
    REQUIRE(f.conv.append(f.alice, chat, "assistant", "a2", nullptr, "_fix36_down").isOk());
    REQUIRE(f.conv.append(f.alice, chat, "assistant", "a3", nullptr, "_fix36_none").isOk());
    REQUIRE(f.conv.append(f.alice, chat, "assistant", "a4", nullptr, "_fix36_bobs").isOk());
    usage(f.alice, "_fix36_up", "pick", "1");
    usage(f.alice, "_fix36_up", "router", "-1");  // the router row never carries the thumbs
    usage(f.alice, "_fix36_down", "pick", "-1");
    usage(f.alice, "_fix36_none", "pick", "");
    usage(f.bob, "_fix36_bobs", "pick", "1");     // someone else's row with that id: not shown

    auto items = f.conv.messages(f.alice, chat, {}).value()["items"];
    REQUIRE(items.size() == 5);
    CHECK(items[0]["rating"].is_null());  // the user turn
    CHECK(items[1]["rating"] == 1);
    CHECK(items[2]["rating"] == -1);
    CHECK(items[3]["rating"].is_null());
    CHECK(items[4]["rating"].is_null());

    // Paging with a cursor still works with the join (columns are qualified).
    MessageListQuery mq;
    mq.limit = 2;
    auto p1 = f.conv.messages(f.alice, chat, mq).value();
    REQUIRE(p1["has_more"] == true);
    mq.cursor = p1["next_cursor"].get<std::string>();
    auto p2 = f.conv.messages(f.alice, chat, mq).value();
    REQUIRE(p2["items"].size() == 2);
    CHECK(p2["items"][1]["rating"] == -1);

    // A just-stored message carries rating null.
    auto stored = f.conv.append(f.alice, chat, "assistant", "a5", nullptr, "_fix36_new");
    REQUIRE(stored.isOk());
    CHECK(stored.value()["rating"].is_null());
    clearUsage();
}
